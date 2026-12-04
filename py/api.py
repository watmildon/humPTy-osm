"""Entry points called from JavaScript. This is the browser-side counterpart of
the original server's main.py: the same four operations, without HTTP routing,
sessions or the process pool."""

import json
import traceback
from dataclasses import replace
from itertools import chain

import config
from errors import ApiError, HttpStatusError, NetworkError
from models.fetch_relation import FetchRelation, assign_none_members, find_start_stop_ways
from openstreetmap import OpenStreetMap
from overpass import Overpass
from postpass import Postpass
from purelib.ttl_cache import clear_all_caches
from relation_builder import build_osm_change, get_relation_members, sort_and_upgrade_members
from route_warnings import check_for_issues
from routing.route import calc_bus_route
from serialize import (
    bus_stop_collection_from_dict,
    cell_from_dict,
    download_history_from_dict,
    final_route_from_dict,
    to_jsonable,
    way_from_dict,
)
from utils import print_run_time

_OSM = OpenStreetMap()
_OVERPASS = Overpass()
_POSTPASS = Postpass(_OSM)
_SETTINGS = {'website': '', 'usePostpass': False}


def _source() -> Overpass:
    """Where map data is downloaded from: the "Download from" choice in Settings."""
    return _POSTPASS if _SETTINGS['usePostpass'] else _OVERPASS


def get_route_type(tags: dict[str, str]) -> str | None:
    if tags.get('public_transport:version') != '2':
        return None
    type = tags.get('type')
    if type not in {'route', 'disused:route', 'was:route'}:
        return None
    type_specifier = tags.get(type)
    if type_specifier == 'trolleybus':
        return 'bus'
    if type_specifier not in {'bus', 'tram'}:
        return None
    return type_specifier


async def configure(model: dict) -> dict:
    urls = model.get('overpassUrls') or ()
    if tuple(u.strip() for u in urls if u and u.strip()) != _OVERPASS.urls:
        _OVERPASS.set_urls(urls)
        clear_all_caches()

    use_postpass = bool(model.get('usePostpass', False))
    postpass_url = _POSTPASS.url
    _POSTPASS.set_url(model.get('postpassUrl'))
    if use_postpass != _SETTINGS['usePostpass'] or postpass_url != _POSTPASS.url:
        _SETTINGS['usePostpass'] = use_postpass
        clear_all_caches()

    _SETTINGS['website'] = model.get('website') or ''
    return {
        'overpassEndpoints': len(_OVERPASS.urls),
        'dataSource': _source().name,
        'createdBy': config.CREATED_BY,
    }


async def query(model: dict) -> dict:
    fetch_relation, relation_version = await _query(model)
    result = to_jsonable(fetch_relation)
    # Not part of the original response: lets the page warn about stale data.
    result['overpassTimestamp'] = _source().last_timestamp
    result['dataSource'] = _source().name
    # Not part of the original response: saved drafts record it, so the page
    # can tell when the relation was changed on OpenStreetMap after a draft.
    result['relationVersion'] = relation_version
    return result


async def _query(model: dict) -> tuple[FetchRelation, int | None]:
    relation_id = int(model['relationId'])
    reload = bool(model.get('reload', False))
    print(f'🔍 Querying relation ({relation_id})')

    if model.get('downloadHistory') is not None:
        assert model.get('downloadTargets') is not None
        download_hist = download_history_from_dict(model['downloadHistory'])
        download_targets = tuple(cell_from_dict(t) for t in model['downloadTargets'])

        if reload:
            from models.download_history import DownloadHistory

            download_hist = replace(
                download_hist,
                session=DownloadHistory.make_session(),
                history=(tuple(chain.from_iterable(download_hist.history)),),
            )
    else:
        download_hist = None
        download_targets = None

    with print_run_time('Querying relation data'):
        try:
            relation = await _OSM.get_relation(relation_id)
        except HttpStatusError as e:
            if e.status_code == 404:
                raise ApiError(404, 'Relation not found') from e
            if e.status_code == 410:
                raise ApiError(410, 'Relation has been deleted') from e
            raise

        relation_tags = relation.get('tags', {})
        route_type = get_route_type(relation_tags)
        if route_type is None:
            raise ApiError(400, 'Relation must be a PTv2 bus/tram/trolleybus route')

        bounds, download_hist, download_triggers, ways, id_map, bus_stop_collections = await _source().query_relation(
            relation_id=relation_id,
            download_hist=download_hist,
            download_targets=download_targets,
            route_type=route_type,
        )

    with print_run_time('Finding start/stop ways'):
        start_way, stop_way = find_start_stop_ways(ways, id_map, relation)

    with print_run_time('Assigning members for stops'):
        bus_stop_collections = assign_none_members(bus_stop_collections, relation)

    fetch_relation = FetchRelation(
        fetchMerge=len(download_hist.history) > 1 or reload,
        nameOrRef=relation_tags.get('name', relation_tags.get('ref', '')).strip(),
        bounds=bounds,
        downloadHistory=download_hist,
        downloadTriggers=download_triggers,
        tags=relation['tags'],
        startWay=start_way,
        stopWay=stop_way,
        ways=ways,
        busStops=bus_stop_collections,
    )
    return fetch_relation, relation.get('version')


async def calc_route(model: dict):
    relation_id = int(model['relationId'])
    start_way = str(model['startWay'])
    stop_way = str(model['stopWay'])
    ways = {str(way_id): way_from_dict(way) for way_id, way in model['ways'].items()}
    bus_stops = [bus_stop_collection_from_dict(c) for c in model['busStops']]
    tags = model['tags']

    print(f'🛣️ Calculating bus route ({relation_id})')
    assert start_way in ways, 'Start way not in ways'
    assert stop_way in ways, 'Stop way not in ways'
    assert all(way_id == way.id for way_id, way in ways.items()), 'Way ids must match'

    ways_members = {way_id: way for way_id, way in ways.items() if way.member}
    ways_non_members = {way_id: way for way_id, way in ways.items() if not way.member}

    assert ways_members, 'No ways are members of the relation'

    assert all(collection.platform.member for collection in bus_stops if collection.platform), (
        'All bus platforms must be members of the relation'
    )
    assert all(collection.stop.member for collection in bus_stops if collection.stop), (
        'All bus stops must be members of the relation'
    )

    relation = await _OSM.get_relation(relation_id)
    relation_members = get_relation_members(relation)

    try:
        route = calc_bus_route(ways_members, start_way, stop_way, bus_stops, tags)
    except TimeoutError as e:
        raise ApiError(408, 'Route calculation timed out') from e

    route = replace(route, extraWaysToUpdate=tuple(ways_non_members.values()))
    route = sort_and_upgrade_members(route, relation_members)

    return check_for_issues(
        route=route,
        ways=ways_members,
        start_way=start_way,
        end_way=stop_way,
        bus_stop_collections=bus_stops,
        relation_members=relation_members,
    )


def make_comment(relation_id: int, tags: dict[str, str]) -> str:
    tags_name = tags.get('name', '')
    tags_ref = tags.get('ref', '')

    # only include ref if it's not already in the name
    if tags_ref and tags_ref in tags_name:
        tags_ref = None

    if tags_name and tags_ref:
        return f'Updated route: {tags_ref} {tags_name}, #{relation_id}'
    elif tags_name:
        return f'Updated route: {tags_name}, #{relation_id}'
    elif tags_ref:
        return f'Updated route: {tags_ref}, #{relation_id}'
    else:
        return f'Updated route #{relation_id}'


async def download_osm_change(model: dict) -> str:
    relation_id = int(model['relationId'])
    print(f'💾 Downloading OSM change ({relation_id})')
    route = final_route_from_dict(model['route'])

    with print_run_time('Building OSM change'):
        return await build_osm_change(relation_id, route, include_changeset_id=False, overpass=_source(), osm=_OSM)


async def upload_osm(model: dict):
    relation_id = int(model['relationId'])
    access_token = model.get('accessToken')
    if not access_token:
        raise ApiError(401, 'You need to log in with OpenStreetMap to upload')

    print(f'🌐 Uploading OSM change ({relation_id})')
    route = final_route_from_dict(model['route'])

    with print_run_time('Building OSM change'):
        osm_change = await build_osm_change(
            relation_id, route, include_changeset_id=True, overpass=_source(), osm=_OSM
        )

    osm = OpenStreetMap(access_token=access_token)
    try:
        osm_user = await osm.get_authorized_user()
    except HttpStatusError as e:
        if e.status_code in (401, 403):
            raise ApiError(401, 'Your OpenStreetMap login is no longer valid. Log in again.') from e
        raise

    user_edits = osm_user['changesets']['count']
    tags = {
        'changesets_count': user_edits + 1,
        'comment': make_comment(relation_id, model['tags']),
        'created_by': config.CREATED_BY,
        'host': _SETTINGS['website'],
    }
    upload_result = await osm.upload_osm_change(osm_change, tags)

    if upload_result.ok:
        print(f'✅ Changeset upload success: #{upload_result.changeset_id}')
    else:
        print(f'🚩 Changeset upload failure: {upload_result}')

    return upload_result


_METHODS = {
    'configure': configure,
    'query': query,
    'calc_route': calc_route,
    'download_osm_change': download_osm_change,
    'upload_osm': upload_osm,
}


def _describe_http_error(e: HttpStatusError) -> str:
    if e.service == 'Overpass':
        if e.status_code == 429:
            return (
                'The Overpass server is rate limiting requests (429). '
                'Wait a minute and try again, or set a different Overpass endpoint in Settings.'
            )
        if e.status_code >= 500 or e.status_code == 408:
            return (
                f'The Overpass server is overloaded or unavailable ({e.status_code}). '
                'Try again later, or set a different Overpass endpoint in Settings.'
            )
        return f'The Overpass server rejected the request ({e.status_code}).'
    if e.service == 'Postpass':
        turn_off = 'Try again later, or set "Download from" to Overpass in Settings.'
        if e.status_code == 400:
            # the database's own message; the server sometimes sends it twice
            reason = ' '.join(dict.fromkeys(line.strip() for line in e.text.splitlines() if line.strip()))[:300]
            return 'The Postpass server rejected the query (400).' + (f' {reason}.' if reason else '') + f' {turn_off}'
        return f'The Postpass server is overloaded or unavailable ({e.status_code}). {turn_off}'
    detail = e.text.strip()[:500]
    return f'{e.service} responded with status {e.status_code}.' + (f' {detail}' if detail else '')


def _describe_network_error(e: NetworkError) -> str:
    message = f'Could not reach {e.service} ({e.reason}). Check your connection.'
    if e.service == 'Overpass':
        message += (
            ' If you set a custom Overpass endpoint, check the URL, that it allows cross-origin requests,'
            ' and that it is served over https when this page is.'
        )
    if e.service == 'Postpass':
        message += (
            ' If you set a custom Postpass endpoint, check the URL and that it allows cross-origin requests.'
            ' Or set "Download from" to Overpass in Settings.'
        )
    return message


async def dispatch(method: str, payload: str) -> str:
    """Call an API method with a JSON payload; always returns a JSON envelope."""
    try:
        func = _METHODS[method]
        result = await func(json.loads(payload))
        return json.dumps({'ok': True, 'result': to_jsonable(result)}, ensure_ascii=False, separators=(',', ':'))
    except ApiError as e:
        error = {'status': e.status, 'detail': e.detail}
    except HttpStatusError as e:
        error = {'status': e.status_code, 'detail': _describe_http_error(e)}
    except NetworkError as e:
        error = {'status': 0, 'detail': _describe_network_error(e)}
    except AssertionError as e:
        traceback.print_exc()
        error = {'status': 400, 'detail': str(e) or 'Assertion failed'}
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        error = {'status': 500, 'detail': f'{type(e).__name__}: {e}'}
    return json.dumps({'ok': False, 'error': error}, ensure_ascii=False)
