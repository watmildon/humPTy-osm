"""Postpass as the download source, in place of Overpass.

Postpass (https://github.com/woodpeck/postpass) answers SQL queries against an
osm2pgsql database. It lags behind OpenStreetMap by a few minutes and keeps no
object versions, so it is only asked *which* objects are of interest. The
objects themselves are then downloaded from the OpenStreetMap API, and filtered
again on their current tags. What comes out has the same shape as the Overpass
result, so everything after the download is shared with overpass.py.

Known differences from the Overpass download:
- Objects created after the Postpass timestamp are missing until it catches up.
- A stop area is found through its members that are tagged as public transport
  or railway objects. One with no such node or way inside the downloaded area
  is not found.
- Roads mapped as areas are not looked up; is_routable() rejects them anyway.
"""

import json
from collections import defaultdict
from collections.abc import Iterable, Sequence

import xmltodict

import net
from config import DEFAULT_POSTPASS_API_INTERPRETER, OSM_MULTI_FETCH_SIZE
from errors import ApiError, HttpStatusError
from models.bounding_box import BoundingBox
from openstreetmap import OpenStreetMap, gather_limited
from overpass import (
    NON_ROUTABLE_SERVICE,
    ROUTABLE_HIGHWAY,
    ROUTABLE_HIGHWAY_DESIGNATED,
    Overpass,
    QueryParentsResult,
    is_routable,
)
from purelib.ttl_cache import async_ttl_cache
from xmltodict_postprocessor import postprocessor

_SERVICE = 'Postpass'
_TYPES = {'N': 'node', 'W': 'way', 'R': 'relation'}

# Tags that put an object on the list of possible stops and platforms. This is
# deliberately wider than what is shown: the exact rules are applied to the
# current tags in _is_stop(), and the wider set also leads to the stop areas.
_STOP_CANDIDATE_TAGS = (
    ('public_transport', 'platform'),
    ('public_transport', 'stop_position'),
    ('highway', 'bus_stop'),
    ('highway', 'platform'),
    ('railway', 'platform'),
    ('railway', 'tram_stop'),
)
_BUS_ACCESS_KEYS = ('bus', 'psv', 'bus:conditional')
# Any of these keys makes an object a possible member of a stop area.
_STOP_AREA_MEMBER_KEYS = ('public_transport', 'railway', 'disused:public_transport', 'disused:railway')


def _sql_list(values: Iterable[str]) -> str:
    return ','.join("'" + v.replace("'", "''") + "'" for v in sorted(values))


def _sql_area(bbs: Sequence[BoundingBox]) -> str:
    return (
        '('
        + ' OR '.join(
            f'ST_Intersects(geom,ST_MakeEnvelope({bb.minlon:.7f},{bb.minlat:.7f},{bb.maxlon:.7f},{bb.maxlat:.7f},4326))'
            for bb in bbs
        )
        + ')'
    )


def build_roads_sql(cell_bbs: Sequence[BoundingBox], route_type: str) -> str:
    """Ids of the ways that can carry the route. A superset of is_routable()."""
    if route_type == 'bus':
        designated = f'tags ?| ARRAY[{_sql_list(_BUS_ACCESS_KEYS)}]'
        tags = (
            f"(tags->>'highway' IN ({_sql_list(ROUTABLE_HIGHWAY)})"
            f" OR (tags->>'highway' IN ({_sql_list(ROUTABLE_HIGHWAY_DESIGNATED)}) AND {designated}))"
            " AND NOT tags ? 'footway'"
            f" AND (COALESCE(tags->>'service','') NOT IN ({_sql_list(NON_ROUTABLE_SERVICE)}) OR {designated})"
        )
    elif route_type == 'tram':
        tags = """tags @> '{"railway":"tram"}'"""
    else:
        raise NotImplementedError(f'Unsupported route type {route_type!r}')

    return f"SELECT osm_id FROM postpass_line WHERE osm_type='W' AND {tags} AND {_sql_area(cell_bbs)}"


def build_stops_sql(cell_bbs_expanded: Sequence[BoundingBox]) -> str:
    """Ids of everything that may be a stop or a platform."""
    tags = ' OR '.join(f"tags @> '{json.dumps({k: v}, separators=(',', ':'))}'" for k, v in _STOP_CANDIDATE_TAGS)
    return f'SELECT osm_type, osm_id FROM postpass_pointlinepolygon WHERE ({tags}) AND {_sql_area(cell_bbs_expanded)}'


def build_stop_areas_sql(cell_bbs_expanded: Sequence[BoundingBox]) -> str:
    """Ids of the stop_area relations with a member in the area.

    Relations of this kind have no geometry in the database, so they are found
    through their members: anything in the area that looks like public
    transport. One branch per member type, with the ids as an array from a
    sub-select: this is the form for which the database uses its member indexes.
    """
    tags = ' OR '.join((
        f'tags ?| ARRAY[{_sql_list(_STOP_AREA_MEMBER_KEYS)}]',
        *(f"tags @> '{json.dumps({k: v}, separators=(',', ':'))}'" for k, v in _STOP_CANDIDATE_TAGS),
    ))
    return (
        'WITH c AS (SELECT osm_type, osm_id FROM postpass_pointlinepolygon'
        f' WHERE ({tags}) AND {_sql_area(cell_bbs_expanded)}) '
        + ' UNION ALL '.join(
            'SELECT id AS osm_id FROM planet_osm_rels'
            f" WHERE planet_osm_member_ids(members,'{member_type}'::character(1))"
            f" && (SELECT array_agg(osm_id) FROM c WHERE osm_type='{member_type}')"
            """ AND tags @> '{"public_transport":"stop_area"}'"""
            for member_type in ('N', 'W')
        )
    )


def _is_road(way: dict, route_type: str) -> bool:
    """The Overpass road filter and is_routable(), on the way's current tags."""
    tags = way.get('tags', {})
    if not way.get('nodes'):
        return False
    if route_type == 'bus':
        return 'highway' in tags and 'footway' not in tags and is_routable(tags, route_type)
    if route_type == 'tram':
        return tags.get('railway') == 'tram'
    raise NotImplementedError(f'Unsupported route type {route_type!r}')


def _is_stop(element: dict, route_type: str) -> bool:
    """The Overpass stop and platform filters of build_query(), on the current tags."""
    tags = element.get('tags', {})
    is_node = element['type'] == 'node'
    public_transport = tags.get('public_transport')
    named = 'name' in tags
    labelled = named or 'ref' in tags

    if route_type == 'bus':
        if public_transport == 'platform':
            return (is_node and tags.get('highway') == 'bus_stop' and named) or (
                tags.get('highway') == 'platform' and labelled
            )
        return is_node and public_transport == 'stop_position' and named

    if route_type == 'tram':
        if public_transport == 'platform':
            return (tags.get('railway') == 'platform' and labelled) or ('tram' in tags and named)
        return is_node and public_transport == 'stop_position' and tags.get('railway') == 'tram_stop' and named

    raise NotImplementedError(f'Unsupported route type {route_type!r}')


def _contains(bbs: Sequence[BoundingBox], node: dict) -> bool:
    lat, lon = node['lat'], node['lon']
    return any(bb.minlat <= lat <= bb.maxlat and bb.minlon <= lon <= bb.maxlon for bb in bbs)


def _center(nodes: Iterable[dict]) -> tuple[float, float] | None:
    """Center of the bounding box, as Overpass computes "out center"."""
    lats = []
    lons = []
    for node in nodes:
        lats.append(node['lat'])
        lons.append(node['lon'])
    if not lats:
        return None
    # 7 decimals, like every other coordinate in OpenStreetMap
    return round((min(lats) + max(lats)) / 2, 7), round((min(lons) + max(lons)) / 2, 7)


def _point(element: dict, lat: float, lon: float) -> dict:
    return {
        'type': element['type'],
        'id': element['id'],
        'lat': lat,
        'lon': lon,
        'tags': dict(element.get('tags', {})),
    }


class Postpass(Overpass):
    name = 'Postpass'

    def __init__(self, osm: OpenStreetMap):
        super().__init__()
        self._osm = osm
        self.url = DEFAULT_POSTPASS_API_INTERPRETER

    def set_url(self, url: str | None) -> None:
        url = (url or '').strip() or DEFAULT_POSTPASS_API_INTERPRETER
        if not url.startswith(('https://', 'http://')):
            raise ApiError(400, 'The Postpass URL must start with https:// or http://')
        self.url = url

    async def _sql(self, sql: str, timeout: float = 120) -> list[dict]:
        # A form-encoded POST without extra headers is a "simple" cross-origin
        # request. The server does not answer preflight requests, so keep it so.
        r = await net.request(
            _SERVICE, 'POST', self.url, form={'data': sql, 'options[geojson]': 'false'}, timeout=timeout
        )
        r.raise_for_status()
        try:
            data = r.json()
            rows = data['result']
        except (ValueError, KeyError, TypeError):
            raise HttpStatusError(_SERVICE, 502) from None
        self.last_timestamp = (data.get('postpass_properties') or {}).get('timestamp') or None
        return rows

    async def _query_relation_way_bounds(self, relation_id: int) -> list[dict]:
        # No index needed for this: the relation's own ways come from the OSM API.
        elements = await self._osm.get_relation_full(relation_id) or ()
        nodes = {e['id']: e for e in elements if e['type'] == 'node'}
        result = []
        for way in (e for e in elements if e['type'] == 'way'):
            way_nodes = [nodes[n] for n in way.get('nodes', ()) if n in nodes]
            if not way_nodes:
                continue
            result.append({
                'type': 'way',
                'id': way['id'],
                'bounds': {
                    'minlat': min(n['lat'] for n in way_nodes),
                    'minlon': min(n['lon'] for n in way_nodes),
                    'maxlat': max(n['lat'] for n in way_nodes),
                    'maxlon': max(n['lon'] for n in way_nodes),
                },
            })
        return result

    @async_ttl_cache(maxsize=1024, ttl=7200)  # 2 hours
    async def _download_cells(
        self,
        session: str,  # cache busting  # noqa: ARG002
        cell_bbs: Sequence[BoundingBox],
        cell_bbs_expand: Sequence[BoundingBox],
        route_type: str,
    ) -> list[list[dict]]:
        osm = self._osm

        # 1. Postpass: which objects? One query at a time, to go easy on the server.
        road_ids = {row['osm_id'] for row in await self._sql(build_roads_sql(cell_bbs, route_type))}
        candidate_ids: dict[str, set[int]] = {'node': set(), 'way': set(), 'relation': set()}
        for row in await self._sql(build_stops_sql(cell_bbs_expand)):
            candidate_ids[_TYPES[row['osm_type']]].add(row['osm_id'])
        stop_area_ids = {row['osm_id'] for row in await self._sql(build_stop_areas_sql(cell_bbs_expand))}
        print(
            f'[POSTPASS] {len(road_ids)} ways, {sum(map(len, candidate_ids.values()))} possible stops, '
            f'{len(stop_area_ids)} stop areas'
        )

        # 2. OpenStreetMap API: the current version of each of them.
        ways = await osm.fetch_elements('ways', road_ids | candidate_ids['way'])
        relations = await osm.fetch_elements('relations', stop_area_ids)

        stop_areas = sorted(
            (r for r in relations.values() if r.get('tags', {}).get('public_transport') == 'stop_area'),
            key=lambda r: r['id'],
        )
        for relation in stop_areas:
            relation.setdefault('members', [])
        platform_refs = {
            (m['type'], m['ref']) for r in stop_areas for m in r['members'] if m['role'] == 'platform'
        }
        stop_refs = {m['ref'] for r in stop_areas for m in r['members'] if m['role'] == 'stop' and m['type'] == 'node'}

        missing_ways = {ref for t, ref in platform_refs if t == 'way'} - ways.keys()
        if missing_ways:
            ways.update(await osm.fetch_elements('ways', missing_ways))

        roads = [way for way_id in sorted(road_ids) if (way := ways.get(way_id)) and _is_road(way, route_type)]
        # ways that are shown as a point: possible platforms and stop area members
        point_ways = [
            way
            for way_id in sorted(candidate_ids['way'] | {ref for t, ref in platform_refs if t == 'way'})
            if (way := ways.get(way_id))
        ]

        nodes = await osm.fetch_elements(
            'nodes',
            {n for way in roads for n in way['nodes']}
            | {n for way in point_ways for n in way.get('nodes', ())}
            | candidate_ids['node']
            | {ref for t, ref in platform_refs if t == 'node'}
            | stop_refs,
        )

        # relations shown as a point (multipolygon platforms); rare, so one call each
        point_relation_ids = sorted(candidate_ids['relation'] | {ref for t, ref in platform_refs if t == 'relation'})
        fulls = await gather_limited([lambda i=i: osm.get_relation_full(i) for i in point_relation_ids])

        # 3. The same lists as the Overpass query produces.
        points: dict[tuple[str, int], dict] = {}
        for node in nodes.values():
            points['node', node['id']] = _point(node, node['lat'], node['lon'])
        for way in point_ways:
            center = _center(nodes[n] for n in way.get('nodes', ()) if n in nodes)
            if center is not None:
                points['way', way['id']] = _point(way, *center)
        for relation_id, full in zip(point_relation_ids, fulls, strict=True):
            relation = next((e for e in full or () if e['type'] == 'relation' and e['id'] == relation_id), None)
            center = _center(e for e in full or () if e['type'] == 'node')
            if relation is not None and center is not None:
                points['relation', relation_id] = _point(relation, *center)

        road_elements = []
        road_node_ids: dict[int, None] = {}
        for way in roads:
            if any(n not in nodes for n in way['nodes']):
                print(f'🚧 Warning: Way {way["id"]} changed during the download, skipping')
                continue
            road_elements.append({'type': 'way', 'id': way['id'], 'nodes': way['nodes'], 'tags': way['tags']})
            road_node_ids.update(dict.fromkeys(way['nodes']))

        node_elements = [{'type': 'node', 'id': n, 'lat': nodes[n]['lat'], 'lon': nodes[n]['lon']} for n in road_node_ids]
        turn_in_place_elements = [
            dict(points['node', n])
            for n in road_node_ids
            if nodes[n].get('tags', {}).get('highway') == 'turning_circle' and _contains(cell_bbs, nodes[n])
        ]

        # Each list gets its own copies: the stop area tags are merged into them later.
        candidate_keys = sorted((t, i) for t, ids in candidate_ids.items() for i in ids)
        stop_elements = [
            dict(point)
            for key in candidate_keys
            if (point := points.get(key)) is not None
            and _is_stop(point, route_type)
            and (key[0] != 'node' or _contains(cell_bbs_expand, point))
        ]
        stop_area_platform_elements = [dict(points[key]) for key in sorted(platform_refs) if key in points]
        stop_area_stop_elements = [dict(points['node', ref]) for ref in sorted(stop_refs) if ('node', ref) in points]

        return [
            road_elements,
            node_elements,
            turn_in_place_elements,
            stop_elements,
            stop_areas,
            stop_area_platform_elements,
            stop_area_stop_elements,
        ]

    @async_ttl_cache(maxsize=128, ttl=60)
    async def query_parents(self, way_ids_set: frozenset[int]) -> QueryParentsResult:
        """Relations of the given ways, and the ways next to them in those relations.

        These relations are about to be edited, so this does not go through
        Postpass at all: the OSM API lists the relations of a way directly.
        """
        force_list = ('relation', 'way', 'member', 'tag', 'nd')
        osm = self._osm

        texts = await gather_limited([lambda w=w: osm.get_way_relations_xml(w) for w in sorted(way_ids_set)])
        relations: dict[int, dict] = {}
        for text in texts:
            data = xmltodict.parse(text, postprocessor=postprocessor, force_list=force_list)['osm']
            for relation in data.get('relation', []):
                relation.pop('@visible', None)
                relations[relation['@id']] = relation

        id_relations_map = defaultdict(list)
        neighbour_ids: set[int] = set()

        for relation in relations.values():
            members = relation['member'] = relation.get('member', [])

            if len(members) <= 1:
                continue

            for i, member in enumerate(members):
                if member['@type'] == 'way' and member['@ref'] in way_ids_set:
                    id_relations_map[member['@ref']].append(relation)
                    neighbour_ids.update(
                        members[j]['@ref'] for j in (i - 1, i + 1) if 0 <= j < len(members) and members[j]['@type'] == 'way'
                    )

        # unique relations
        for way_id, way_relations in id_relations_map.items():
            id_relations_map[way_id] = list({r['@id']: r for r in way_relations}.values())

        # Only the neighbours are looked at (to orient the split parts), so only they are fetched.
        ways_map: dict[int, dict] = {}
        ids = sorted(neighbour_ids)
        batches = [ids[i : i + OSM_MULTI_FETCH_SIZE] for i in range(0, len(ids), OSM_MULTI_FETCH_SIZE)]
        for text in await gather_limited([lambda batch=batch: osm.get_ways_xml(batch) for batch in batches]):
            if text is None:
                continue
            data = xmltodict.parse(text, postprocessor=postprocessor, force_list=force_list)['osm']
            ways_map.update((w['@id'], w) for w in data.get('way', []))

        return QueryParentsResult(
            id_relations_map=id_relations_map,
            ways_map=ways_map,
        )
