"""Scenario definitions shared by the port and original-server runners.

Standard library only: this file is imported under both environments.
"""

import gzip
import hashlib
import json
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

FIXTURES = Path(__file__).resolve().parent.parent / 'fixtures'

# PTv2 routes used as test data: (relation id, description)
RELATIONS = (
    (6752443, 'bus, Seattle'),
    (6833791, 'bus, Seattle, short'),
    (5145486, 'bus, Seattle, long'),
    (1621889, 'bus, Krakow'),
    (4748655, 'tram, Seattle'),
    (4566679, 'tram, Portland, roundtrip'),
)


def overpass_key(query: str) -> str:
    return 'overpass:' + hashlib.sha256(query.encode()).hexdigest()


def osm_key(method: str, path: str, params: dict | None) -> str:
    parts = sorted((k, ','.join(sorted(str(v).split(',')))) for k, v in (params or {}).items())
    return f'osm:{method} {path}?' + '&'.join(f'{k}={v}' for k, v in parts)


def osm_key_from_url(method: str, url: str) -> str:
    split = urlsplit(url)
    path = split.path.removeprefix('/api')
    params = {k: v[0] for k, v in parse_qs(split.query).items()}
    return osm_key(method, path, params)


def load_fixture(relation_id: int) -> dict:
    with gzip.open(FIXTURES / f'{relation_id}.json.gz', 'rt', encoding='utf-8') as f:
        return json.load(f)


def save_fixture(relation_id: int, data: dict) -> None:
    FIXTURES.mkdir(exist_ok=True)
    with gzip.open(FIXTURES / f'{relation_id}.json.gz', 'wt', encoding='utf-8', compresslevel=9) as f:
        json.dump(data, f, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def calc_input(
    relation_id: int,
    query_result: dict,
    *,
    deselect: frozenset[str] = frozenset(),
    stop_way: str | None = None,
) -> dict:
    """Build the route calculation request the way the frontend does (waysRoute.js)."""
    all_ways = {
        way_id: ({**way, 'member': False} if way_id in deselect else way)
        for way_id, way in query_result['ways'].items()
    }

    ways = {}
    member_prefixes = set()
    for way in all_ways.values():
        if not way['member']:
            continue
        ways[way['id']] = way
        if '_' in way['id']:
            member_prefixes.add(way['id'].split('_')[0])

    for way in all_ways.values():
        if way['member']:
            continue
        if '_' in way['id'] and way['id'].split('_')[0] in member_prefixes:
            ways[way['id']] = way

    start_id = query_result['startWay']['id']
    stop_id = stop_way or query_result['stopWay']['id']
    ways.setdefault(start_id, all_ways[start_id])
    ways.setdefault(stop_id, all_ways[stop_id])

    bus_stops = [
        c
        for c in query_result['busStops']
        if (c['platform'] and c['platform']['member']) or (c['stop'] and c['stop']['member'])
    ]

    return {
        'relationId': relation_id,
        'startWay': start_id,
        'stopWay': stop_id,
        'ways': ways,
        'busStops': bus_stops,
        'tags': query_result['tags'],
    }


def pick_truncation(calc_result: dict) -> tuple[str, frozenset[str]] | None:
    """Shorten the route so that it ends part-way along an OSM way.

    Returns (new stop way id, way ids to deselect). The generated change then
    has to split that way and update the other relations it belongs to.
    """
    path = [w['way']['id'] for w in calc_result['ways']]
    for k in range(len(path) * 2 // 3, len(path) - 1):
        current, following = path[k], path[k + 1]
        if '_' not in current or current.split('_')[0] != following.split('_')[0]:
            continue
        kept = set(path[: k + 1])
        dropped = frozenset(way_id for way_id in path[k + 1 :] if way_id not in kept)
        if following in dropped:
            return current, dropped
    return None


def pick_merge_targets(query_result: dict) -> list[dict] | None:
    triggers = query_result['downloadTriggers']
    if not triggers:
        return None
    return triggers[sorted(triggers)[0]]


def _sort_connected(way: dict) -> dict:
    # connectedTo is built from a set of strings, so its order changes from one
    # Python process to the next (hash randomisation).
    return {**way, 'connectedTo': sorted(way['connectedTo'])}


def normalize(name: str, value):
    """Remove differences that are expected between implementations and runs."""
    if not isinstance(value, dict) and not isinstance(value, str):
        return value
    if isinstance(value, dict) and 'error' in value and len(value) == 1:
        return value
    if name.startswith(('query', 'merge')):
        value = dict(value)
        value.pop('dataSource', None)  # added by the port
        value.pop('overpassTimestamp', None)  # added by the port
        value.pop('relationVersion', None)  # added by the port
        # the session is random, and cells come out of a set
        value['downloadHistory'] = {
            'history': [sorted(cells, key=lambda c: (c['x'], c['y'])) for cells in value['downloadHistory']['history']]
        }
        value['busStops'] = sorted(
            value['busStops'],
            key=lambda c: (
                (c['platform'] or {}).get('type', ''),
                (c['platform'] or {}).get('id', ''),
                (c['stop'] or {}).get('type', ''),
                (c['stop'] or {}).get('id', ''),
            ),
        )
        value['ways'] = {k: _sort_connected(w) for k, w in value['ways'].items()}
        value['startWay'] = _sort_connected(value['startWay'])
        value['stopWay'] = _sort_connected(value['stopWay'])
        value['downloadTriggers'] = {
            k: sorted(v, key=lambda c: (c['x'], c['y'])) for k, v in value['downloadTriggers'].items()
        }
        return value
    if name.startswith('calc'):
        value = dict(value)
        value['ways'] = [{**w, 'way': _sort_connected(w['way'])} for w in value['ways']]
        value['extraWaysToUpdate'] = [_sort_connected(w) for w in value['extraWaysToUpdate']]
        value['warnings'] = [{**w, 'extra': sorted(w['extra'])} for w in value['warnings']]
        return value
    if name.startswith('osc'):
        import re

        return re.sub(r'generator="[^"]*"', 'generator="X"', value)
    return value
