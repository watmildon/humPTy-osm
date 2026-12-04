import asyncio
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Literal

import xmltodict

import net
from config import (
    CHANGESET_ID_PLACEHOLDER,
    OSM_API_URL,
    OSM_MULTI_FETCH_CONCURRENCY,
    OSM_MULTI_FETCH_SIZE,
    TAG_MAX_LENGTH,
)
from purelib.ttl_cache import async_ttl_cache
from utils import ensure_list

_SERVICE = 'OpenStreetMap'


async def gather_limited(calls: list) -> list:
    """Like asyncio.gather() for zero-argument coroutine functions, with at most
    OSM_MULTI_FETCH_CONCURRENCY of them running at a time."""
    results = [None] * len(calls)
    queue = iter(enumerate(calls))

    async def worker() -> None:
        for i, call in queue:
            results[i] = await call()

    workers = [asyncio.ensure_future(worker()) for _ in range(min(OSM_MULTI_FETCH_CONCURRENCY, len(calls)))]
    try:
        await asyncio.gather(*workers)
    except BaseException:
        for w in workers:
            w.cancel()
        raise
    return results


@dataclass(frozen=True, kw_only=True, slots=True)
class UploadResult:
    ok: bool
    error_code: int | None
    error_message: str | None
    changeset_id: int | None


class OpenStreetMap:
    def __init__(self, *, access_token: str | None = None):
        self._headers = {'Authorization': f'Bearer {access_token}'} if access_token else {}

    async def _request(self, method: str, path: str, **kwargs) -> net.Response:
        headers = {**self._headers, **kwargs.pop('headers', {})}
        return await net.request(_SERVICE, method, OSM_API_URL + path, headers=headers, **kwargs)

    async def get_relation(self, relation_id: str | int, *, json: bool = True) -> dict:
        return (await self._get_elements('relations', (relation_id,), json=json))[0]

    async def get_ways(self, way_ids: Iterable[str | int], *, json: bool = True) -> list[dict]:
        return await self._get_elements('ways', tuple(way_ids), json=json)

    @async_ttl_cache(maxsize=1024, ttl=60)
    async def _get_elements(
        self,
        elements_type: Literal['nodes', 'ways', 'relations'],
        element_ids: tuple[str | int, ...],
        json: bool,
    ) -> list[dict]:
        r = await self._request(
            'GET',
            f'/0.6/{elements_type}{".json" if json else ""}',
            params={elements_type: ','.join(map(str, element_ids))},
        )
        r.raise_for_status()
        if json:
            return r.json()['elements']
        else:
            return ensure_list(xmltodict.parse(r.text)['osm'][elements_type[:-1]])

    # --- bulk reads, used by the Postpass download mode ---

    async def _fetch_batch(self, elements_type: str, element_ids: list[int]) -> list[dict]:
        r = await self._request(
            'GET',
            f'/0.6/{elements_type}.json',
            params={elements_type: ','.join(map(str, element_ids))},
            timeout=60,
        )
        if r.status_code == 404:
            # One unknown id fails the whole call: narrow it down and drop that id.
            if len(element_ids) == 1:
                return []
            middle = len(element_ids) // 2
            return [
                *await self._fetch_batch(elements_type, element_ids[:middle]),
                *await self._fetch_batch(elements_type, element_ids[middle:]),
            ]
        r.raise_for_status()
        return r.json()['elements']

    async def fetch_elements(
        self,
        elements_type: Literal['nodes', 'ways', 'relations'],
        element_ids: Iterable[int],
    ) -> dict[int, dict]:
        """Current versions of many elements, by id. Deleted and unknown ids are left out."""
        ids = sorted(set(element_ids))
        batches = [ids[i : i + OSM_MULTI_FETCH_SIZE] for i in range(0, len(ids), OSM_MULTI_FETCH_SIZE)]
        results = await gather_limited([lambda batch=batch: self._fetch_batch(elements_type, batch) for batch in batches])
        return {e['id']: e for elements in results for e in elements if e.get('visible', True)}

    async def get_relation_full(self, relation_id: int) -> list[dict] | None:
        """A relation with its members and the nodes of its member ways; None if it is gone."""
        r = await self._request('GET', f'/0.6/relation/{relation_id}/full.json', timeout=60)
        if r.status_code in (404, 410):
            return None
        r.raise_for_status()
        return r.json()['elements']

    async def get_way_relations_xml(self, way_id: int) -> str:
        """The relations a way is a member of, as OSM XML."""
        r = await self._request('GET', f'/0.6/way/{way_id}/relations')
        r.raise_for_status()
        return r.text

    async def get_ways_xml(self, way_ids: Iterable[int]) -> str | None:
        """Ways as OSM XML; None if any of them does not exist."""
        r = await self._request('GET', '/0.6/ways', params={'ways': ','.join(map(str, way_ids))})
        if r.status_code == 404:
            return None
        r.raise_for_status()
        return r.text

    async def get_authorized_user(self) -> dict:
        r = await self._request('GET', '/0.6/user/details.json')
        r.raise_for_status()
        return r.json()['user']

    async def upload_osm_change(self, osm_change: str, tags: dict[str, str]) -> UploadResult:
        assert 'comment' in tags, 'You must provide a comment'

        for key, value in tuple(tags.items()):
            # remove empty tags
            if not value:
                del tags[key]
                continue

            # stringify the value
            if not isinstance(value, str):
                value = str(value)
                tags[key] = value

            # trim value if too long
            if len(value) > TAG_MAX_LENGTH:
                print(f'🚧 Warning: Trimming {key} value because it exceeds {TAG_MAX_LENGTH} characters: {value}')
                tags[key] = value[: TAG_MAX_LENGTH - 1] + '…'

        changeset_dict = {'osm': {'changeset': {'tag': [{'@k': k, '@v': v} for k, v in tags.items()]}}}
        changeset = xmltodict.unparse(changeset_dict)

        r = await self._request(
            'PUT',
            '/0.6/changeset/create',
            content=changeset,
            headers={'Content-Type': 'text/xml; charset=utf-8'},
        )
        r.raise_for_status()
        changeset_id_raw = r.text
        changeset_id = int(changeset_id_raw)

        osm_change = osm_change.replace(CHANGESET_ID_PLACEHOLDER, changeset_id_raw)
        upload_resp = await self._request(
            'POST',
            f'/0.6/changeset/{changeset_id_raw}/upload',
            content=osm_change,
            headers={'Content-Type': 'text/xml; charset=utf-8'},
            timeout=150,
        )

        r = await self._request('PUT', f'/0.6/changeset/{changeset_id_raw}/close')
        r.raise_for_status()

        if not upload_resp.is_success:
            return UploadResult(
                ok=False,
                error_code=upload_resp.status_code,
                error_message=upload_resp.text,
                changeset_id=changeset_id,
            )

        return UploadResult(
            ok=True,
            error_code=None,
            error_message=None,
            changeset_id=changeset_id,
        )
