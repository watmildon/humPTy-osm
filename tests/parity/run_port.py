"""Run the scenarios through the browser port (under CPython).

    python run_port.py record   # query live servers and store fixtures
    python run_port.py replay   # replay fixtures, print results as JSON
"""

import asyncio
import json
import sys
from pathlib import Path
from urllib.parse import parse_qs

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent / 'py'))
sys.path.insert(0, str(HERE))

import api  # noqa: E402
import net  # noqa: E402
import scenarios  # noqa: E402
from purelib.ttl_cache import clear_all_caches  # noqa: E402


def request_key(method: str, url: str, body) -> str:
    if body is not None and body.startswith('data='):
        return scenarios.overpass_key(parse_qs(body)['data'][0])
    return scenarios.osm_key_from_url(method, url)


def install_transport(mode: str, fixture: dict) -> None:
    live = net._default_transport

    async def transport(method, url, body, headers, timeout):
        key = request_key(method, url, body)
        if mode == 'replay':
            return 200, fixture[key]
        status, text = await live(method, url, body, headers, timeout)
        if status == 200:
            fixture[key] = text
        return status, text

    net.transport = transport


async def call(method: str, model: dict):
    envelope = json.loads(await api.dispatch(method, json.dumps(model)))
    if envelope['ok']:
        return envelope['result']
    return {'error': f'{envelope["error"]["status"]}: {envelope["error"]["detail"]}'}


async def run_relation(relation_id: int) -> dict:
    out = {}
    q = out['query'] = await call('query', {'relationId': relation_id})
    if 'error' in q:
        return out

    out['calc'] = await call('calc_route', scenarios.calc_input(relation_id, q))
    if 'error' not in out['calc']:
        out['osc'] = await call(
            'download_osm_change', {'relationId': relation_id, 'route': out['calc'], 'tags': q['tags']}
        )

    truncation = scenarios.pick_truncation(out['calc']) if 'error' not in out['calc'] else None
    if truncation:
        stop_way, deselect = truncation
        out['calc_split'] = await call(
            'calc_route', scenarios.calc_input(relation_id, q, deselect=deselect, stop_way=stop_way)
        )
        if 'error' not in out['calc_split']:
            out['osc_split'] = await call(
                'download_osm_change', {'relationId': relation_id, 'route': out['calc_split'], 'tags': q['tags']}
            )

    targets = scenarios.pick_merge_targets(q)
    if targets:
        out['merge'] = await call(
            'query',
            {'relationId': relation_id, 'downloadHistory': q['downloadHistory'], 'downloadTargets': targets},
        )
    return out


async def main(mode: str, out_path: str | None) -> None:
    if mode == 'record':
        from endpoints import overpass_urls

        await api.configure({'overpassUrls': overpass_urls()})

    results = {}
    for relation_id, description in scenarios.RELATIONS:
        fixture = {} if mode == 'record' else scenarios.load_fixture(relation_id)
        install_transport(mode, fixture)
        clear_all_caches()
        results[str(relation_id)] = await run_relation(relation_id)
        if mode == 'record':
            scenarios.save_fixture(relation_id, fixture)
            print(f'recorded {relation_id} ({description}): {len(fixture)} responses', file=sys.stderr)

    if out_path:
        Path(out_path).write_text(json.dumps(results, ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    asyncio.run(main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None))
