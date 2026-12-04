"""Run the scenarios through the original osm-relatify server code.

    python run_original.py <path to osm-relatify checkout> <port results json> <output json>

Needs the original's dependencies installed. Network access is replaced by the
recorded fixtures. Inputs to the later steps are taken from the port's results,
so each step is compared on identical input.
"""

import asyncio
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from itertools import chain
from pathlib import Path

HERE = Path(__file__).resolve().parent
ORIGINAL = Path(sys.argv[1]).resolve()

import certifi  # noqa: E402

os.environ.setdefault('SSL_CERT_FILE', certifi.where())
os.environ['TEST_ENV'] = '1'
os.chdir(ORIGINAL)  # config.py reads the git HEAD of the working directory
sys.path.insert(0, str(ORIGINAL))
sys.path.insert(1, str(HERE))

import orjson  # noqa: E402
from dacite import Config, from_dict  # noqa: E402

import overpass as overpass_module  # noqa: E402
import scenarios  # noqa: E402
from cython_lib.route import calc_bus_route  # noqa: E402
from models.download_history import Cell, DownloadHistory  # noqa: E402
from models.element_id import ElementId  # noqa: E402
from models.fetch_relation import (  # noqa: E402
    FetchRelation,
    FetchRelationBusStopCollection,
    FetchRelationElement,
    PublicTransport,
    assign_none_members,
    find_start_stop_ways,
)
from models.final_route import FinalRoute, WarningSeverity  # noqa: E402
from openstreetmap import OpenStreetMap  # noqa: E402
from overpass import Overpass  # noqa: E402
from relation_builder import build_osm_change, get_relation_members, sort_and_upgrade_members  # noqa: E402
from route_warnings import check_for_issues  # noqa: E402


class FakeResponse:
    status_code = 200
    is_success = True

    def __init__(self, text: str):
        self.text = text

    def json(self):
        return json.loads(self.text)

    def raise_for_status(self):
        pass


class FakeOverpassHttp:
    def __init__(self, fixture):
        self.fixture = fixture

    async def post(self, url, data=None, timeout=None):  # noqa: ARG002
        return FakeResponse(self.fixture[scenarios.overpass_key(data['data'])])


class FakeOsmHttp:
    def __init__(self, fixture):
        self.fixture = fixture

    async def get(self, path, params=None):
        return FakeResponse(self.fixture[scenarios.osm_key('GET', path, params)])


EXECUTOR = ThreadPoolExecutor(1)


# The two definitions below are copied from the original main.py. Importing
# main itself would pull in the web framework, which is not needed here.
@dataclass(frozen=True, kw_only=True, slots=True)
class PostCalcBusRouteModel:
    relationId: int
    startWay: ElementId
    stopWay: ElementId
    ways: dict[ElementId | str, FetchRelationElement]
    busStops: list[FetchRelationBusStopCollection]
    tags: dict[str, str]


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


async def query(osm, overpass, relation_id, download_history=None, download_targets=None):
    # mirrors post_query in the original main.py
    if download_history is not None:
        download_hist = from_dict(DownloadHistory, download_history, Config(cast=[tuple], strict=True))
        download_targets = tuple(from_dict(Cell, t, Config(cast=[], strict=True)) for t in download_targets)
    else:
        download_hist = None
        download_targets = None

    relation = await osm.get_relation(relation_id)
    relation_tags = relation.get('tags', {})
    route_type = get_route_type(relation_tags)
    assert route_type is not None

    bounds, download_hist, download_triggers, ways, id_map, bus_stop_collections = await overpass.query_relation(
        relation_id=relation_id,
        download_hist=download_hist,
        download_targets=download_targets,
        route_type=route_type,
    )
    start_way, stop_way = find_start_stop_ways(ways, id_map, relation)
    bus_stop_collections = assign_none_members(bus_stop_collections, relation)

    return FetchRelation(
        fetchMerge=len(download_hist.history) > 1,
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


async def calc(osm, payload: dict):
    # mirrors post_calc_bus_route in the original main.py
    model = from_dict(
        PostCalcBusRouteModel, payload, Config(cast=[ElementId, tuple, PublicTransport], strict=True)
    )
    ways_members = {way_id: way for way_id, way in model.ways.items() if way.member}
    ways_non_members = {way_id: way for way_id, way in model.ways.items() if not way.member}

    relation = await osm.get_relation(model.relationId)
    route = await calc_bus_route(
        ways_members, model.startWay, model.stopWay, model.busStops, model.tags, EXECUTOR, n_processes=1
    )
    relation_members = get_relation_members(relation)
    route = replace(route, extraWaysToUpdate=tuple(ways_non_members.values()))
    route = sort_and_upgrade_members(route, relation_members)
    return check_for_issues(
        route=route,
        ways=ways_members,
        start_way=model.startWay,
        end_way=model.stopWay,
        bus_stop_collections=model.busStops,
        relation_members=relation_members,
    )


async def osc(osm, overpass, relation_id: int, route: dict) -> str:
    final_route = from_dict(
        FinalRoute, route, Config(cast=[ElementId, tuple, PublicTransport, WarningSeverity], strict=True)
    )
    return await build_osm_change(relation_id, final_route, include_changeset_id=False, overpass=overpass, osm=osm)


async def guarded(coro):
    try:
        value = await coro
    except Exception as e:  # noqa: BLE001
        return {'error': f'{type(e).__name__}: {e}'}
    if isinstance(value, str):
        return value
    return orjson.loads(orjson.dumps(value, option=orjson.OPT_STRICT_INTEGER))


async def run_relation(relation_id: int, port: dict) -> dict:
    fixture = scenarios.load_fixture(relation_id)
    overpass_module.HTTP = FakeOverpassHttp(fixture)
    osm = OpenStreetMap()
    osm._http = FakeOsmHttp(fixture)  # noqa: SLF001
    overpass = Overpass()

    out = {'query': await guarded(query(osm, overpass, relation_id))}
    q = port['query']  # later steps use the port's data as input

    if 'calc' in port:
        out['calc'] = await guarded(calc(osm, scenarios.calc_input(relation_id, q)))
    if 'osc' in port:
        out['osc'] = await guarded(osc(osm, overpass, relation_id, port['calc']))

    if 'calc_split' in port:
        stop_way, deselect = scenarios.pick_truncation(port['calc'])
        out['calc_split'] = await guarded(
            calc(osm, scenarios.calc_input(relation_id, q, deselect=deselect, stop_way=stop_way))
        )
    if 'osc_split' in port:
        out['osc_split'] = await guarded(osc(osm, overpass, relation_id, port['calc_split']))

    if 'merge' in port:
        out['merge'] = await guarded(
            query(osm, overpass, relation_id, q['downloadHistory'], scenarios.pick_merge_targets(q))
        )
    return out


async def run() -> None:
    port_results = json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'))
    results = {}
    for relation_id, _ in scenarios.RELATIONS:
        results[str(relation_id)] = await run_relation(relation_id, port_results[str(relation_id)])
    Path(sys.argv[3]).write_text(json.dumps(results, ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    asyncio.run(run())
