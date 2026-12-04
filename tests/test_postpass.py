"""Tests for the Postpass download mode with a fake network: Postpass is only
asked for ids, the objects come from the OpenStreetMap API and are filtered
again on their current tags.

    python -m unittest discover -s tests
"""

import asyncio
import json
import sys
import unittest
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'py'))

import api  # noqa: E402
import net  # noqa: E402
import postpass  # noqa: E402
from models.bounding_box import BoundingBox  # noqa: E402
from overpass import is_routable  # noqa: E402
from purelib.ttl_cache import clear_all_caches  # noqa: E402

OSM = 'https://api.openstreetmap.org/api'
POSTPASS = 'https://pp.example/api/interpreter'
TIMESTAMP = '2026-01-01T00:00:00Z'

ROUTE_TAGS = {'type': 'route', 'route': 'bus', 'public_transport:version': '2', 'name': 'Bus 1', 'ref': '1'}
RELATIONS = {
    1: {'type': 'relation', 'id': 1, 'members': [{'type': 'way', 'ref': 10, 'role': ''}], 'tags': ROUTE_TAGS},
    # stop area: gives its name to an untagged platform node
    50: {
        'type': 'relation',
        'id': 50,
        'members': [{'type': 'node', 'ref': 203, 'role': 'platform'}, {'type': 'node', 'ref': 201, 'role': 'stop'}],
        'tags': {'type': 'public_transport', 'public_transport': 'stop_area', 'name': 'Area Stop'},
    },
    # no longer a stop area
    51: {
        'type': 'relation',
        'id': 51,
        'members': [{'type': 'node', 'ref': 204, 'role': 'platform'}],
        'tags': {'type': 'site', 'name': 'Former Stop Area'},
    },
}
WAYS = {
    10: {'type': 'way', 'id': 10, 'nodes': [100, 101, 102], 'tags': {'highway': 'residential'}},
    11: {'type': 'way', 'id': 11, 'nodes': [102, 103], 'tags': {'highway': 'tertiary'}},
    # was a road when Postpass saw it, is a footpath now
    12: {'type': 'way', 'id': 12, 'nodes': [103, 104], 'tags': {'highway': 'footway'}},
    # deleted since
    13: {'type': 'way', 'id': 13, 'visible': False},
    # platform mapped as a way
    20: {
        'type': 'way',
        'id': 20,
        'nodes': [300, 301],
        'tags': {'highway': 'platform', 'public_transport': 'platform', 'ref': 'P20'},
    },
}
NODES = {
    100: {'lat': 47.6001, 'lon': -122.3301},
    101: {'lat': 47.6002, 'lon': -122.3302},
    102: {'lat': 47.6003, 'lon': -122.3303, 'tags': {'highway': 'turning_circle'}},
    103: {'lat': 47.6004, 'lon': -122.3304},
    104: {'lat': 47.6005, 'lon': -122.3305},
    200: {
        'lat': 47.6002,
        'lon': -122.3303,
        'tags': {'highway': 'bus_stop', 'public_transport': 'platform', 'name': 'First Stop'},
    },
    201: {'lat': 47.6003, 'lon': -122.3304, 'tags': {'public_transport': 'stop_position', 'name': 'Second Stop'}},
    # lost its name since Postpass saw it: no longer shown
    202: {'lat': 47.6004, 'lon': -122.3305, 'tags': {'highway': 'bus_stop', 'public_transport': 'platform'}},
    203: {'lat': 47.6003, 'lon': -122.3302},
    204: {'lat': 47.6001, 'lon': -122.3302},
    300: {'lat': 47.6001, 'lon': -122.3300},
    301: {'lat': 47.6003, 'lon': -122.3304},
}
PARENTS_XML = (
    '<osm version="0.6">'
    '<relation id="1" visible="true" version="3" changeset="5" timestamp="2026-01-01T00:00:00Z" user="u" uid="7">'
    '<member type="way" ref="9" role=""/><member type="way" ref="10" role=""/><member type="node" ref="200" role=""/>'
    '<tag k="type" v="route"/></relation>'
    '<relation id="2" visible="true" version="1" changeset="5" timestamp="2026-01-01T00:00:00Z" user="u" uid="7">'
    '<member type="way" ref="10" role=""/></relation>'
    '</osm>'
)
NEIGHBOUR_XML = (
    '<osm version="0.6"><way id="9" visible="true" version="1"><nd ref="99"/><nd ref="100"/></way></osm>'
)


def call(method: str, model: dict) -> dict:
    return json.loads(asyncio.run(api.dispatch(method, json.dumps(model))))


class PostpassTest(unittest.TestCase):
    def setUp(self):
        self.requests = []
        self.postpass_response = None
        self.unknown_way_ids = set()
        clear_all_caches()
        net.transport = self.transport
        asyncio.run(
            api.configure({
                'overpassUrls': ['https://overpass.example/api/interpreter'],
                'usePostpass': True,
                'postpassUrl': POSTPASS,
                'website': 'W',
            })
        )

    def tearDown(self):
        asyncio.run(api.configure({'usePostpass': False}))

    async def transport(self, method, url, body, headers, timeout):  # noqa: ARG002
        self.requests.append((method, url, body, headers))

        if url == POSTPASS:
            if self.postpass_response == 'unreachable':
                raise OSError(f'cannot connect to {url}')
            if self.postpass_response is not None:
                return self.postpass_response
            sql = parse_qs(body)['data'][0]
            if 'planet_osm_rels' in sql:
                rows = [{'osm_id': 50}, {'osm_id': 51}]
            elif 'postpass_line' in sql:
                rows = [{'osm_id': i} for i in (10, 11, 12, 13)]
            else:
                rows = [{'osm_type': 'N', 'osm_id': i} for i in (200, 201, 202)] + [{'osm_type': 'W', 'osm_id': 20}]
            return 200, json.dumps({'postpass_properties': {'timestamp': TIMESTAMP}, 'result': rows})

        if not url.startswith(OSM):
            raise AssertionError('unexpected request to a server other than Postpass and OpenStreetMap')

        split = urlsplit(url)
        path = split.path.removeprefix('/api')
        query = {k: v[0] for k, v in parse_qs(split.query).items()}

        if path == '/0.6/relation/1/full.json':
            nodes = [{'type': 'node', 'id': i, **NODES[i]} for i in WAYS[10]['nodes']]
            return 200, json.dumps({'elements': [*nodes, WAYS[10], RELATIONS[1]]})
        if path == '/0.6/way/10/relations':
            return 200, PARENTS_XML
        if path == '/0.6/ways':
            return 200, NEIGHBOUR_XML
        for kind, known in (('relations', RELATIONS), ('ways', WAYS), ('nodes', NODES)):
            if path == f'/0.6/{kind}.json':
                ids = [int(i) for i in query[kind].split(',')]
                if any(i not in known or (kind == 'ways' and i in self.unknown_way_ids) for i in ids):
                    return 404, ''
                return 200, json.dumps({'elements': [{'type': kind[:-1], 'id': i, **known[i]} for i in ids]})
        return 404, 'Not found'

    def postpass_requests(self):
        return [(body, headers) for _, url, body, headers in self.requests if url == POSTPASS]

    @staticmethod
    def stop_ids(result: dict) -> set[tuple[str, str]]:
        return {
            (stop['type'], stop['id'])
            for collection in result['busStops']
            for stop in (collection['platform'], collection['stop'])
            if stop
        }

    def test_query_downloads_current_objects(self):
        result = call('query', {'relationId': 1})['result']

        self.assertEqual(result['dataSource'], 'Postpass')
        self.assertEqual(result['overpassTimestamp'], TIMESTAMP)

        # 12 is no longer a road and 13 was deleted
        self.assertEqual(sorted(result['ways']), ['10', '11'])
        self.assertTrue(result['ways']['10']['member'])
        self.assertFalse(result['ways']['11']['member'])
        self.assertEqual(result['ways']['10']['latLngs'][0], [47.6001, -122.3301])
        self.assertEqual(result['ways']['10']['connectedTo'], ['11'])
        self.assertTrue(result['ways']['10']['turn_in_place_end'])

        # 202 lost its name; 203 gets its name and kind from the stop area; 204's relation is not a stop area now
        self.assertEqual(self.stop_ids(result), {('node', '200'), ('node', '201'), ('way', '20'), ('node', '203')})
        stops = {
            stop['id']: stop
            for collection in result['busStops']
            for stop in (collection['platform'], collection['stop'])
            if stop
        }
        self.assertEqual(stops['203']['name'], 'Area Stop')
        self.assertEqual(stops['203']['public_transport'], 'platform')
        # a way is placed at the center of its bounding box
        self.assertEqual(stops['20']['latLng'], [47.6002, -122.3302])

    def test_postpass_is_only_asked_for_ids(self):
        call('query', {'relationId': 1})
        requests = self.postpass_requests()
        self.assertEqual(len(requests), 3)
        for body, headers in requests:
            form = parse_qs(body)
            self.assertEqual(form['options[geojson]'], ['false'])
            self.assertRegex(form['data'][0], r'^(WITH c AS \()?SELECT (osm_type, )?osm_id FROM ')
            self.assertNotIn('geom,', form['data'][0].split(' FROM ')[0])
            # anything but a plain form post would need a preflight request, which the server does not answer
            self.assertEqual(list(headers), ['Content-Type'])
            self.assertTrue(headers['Content-Type'].startswith('application/x-www-form-urlencoded'))

    def test_unknown_id_does_not_fail_the_download(self):
        self.unknown_way_ids = {13}
        result = call('query', {'relationId': 1})['result']
        self.assertEqual(sorted(result['ways']), ['10', '11'])

    def test_switching_back_to_overpass(self):
        call('configure', {'overpassUrls': ['https://overpass.example/api/interpreter'], 'usePostpass': False})
        result = call('query', {'relationId': 1})
        # the fake network refuses anything that is not Postpass or OpenStreetMap
        self.assertEqual(result['error']['status'], 0)
        self.assertIn('Could not reach Overpass', result['error']['detail'])
        self.assertEqual(self.postpass_requests(), [])

    def test_errors_are_explained_without_urls(self):
        cases = {
            (400, 'pq: boom\npq: boom'): (400, 'rejected the query (400). pq: boom. Try again'),
            (503, '<html>busy</html>'): (503, 'overloaded or unavailable (503)'),
            (200, '<html>not json</html>'): (502, 'overloaded or unavailable (502)'),
            'unreachable': (0, 'Could not reach Postpass'),
        }
        for response, (status, expected) in cases.items():
            with self.subTest(response=response):
                clear_all_caches()
                self.postpass_response = response
                error = call('query', {'relationId': 1})['error']
                self.assertEqual(error['status'], status)
                self.assertIn(expected, error['detail'])
                self.assertIn('set "Download from" to Overpass in Settings', error['detail'])
                self.assertNotIn('example', error['detail'])

    def test_invalid_postpass_url_is_rejected(self):
        result = call('configure', {'usePostpass': True, 'postpassUrl': 'ftp://pp.example/api'})
        self.assertEqual(result['error']['status'], 400)

    def test_parents_come_from_openstreetmap(self):
        self.requests.clear()
        parents = asyncio.run(api._source().query_parents(frozenset({10})))

        # relation 2 has a single member, so splitting the way cannot break it
        self.assertEqual([r['@id'] for r in parents.id_relations_map[10]], [1])
        relation = parents.id_relations_map[10][0]
        self.assertEqual(relation['@version'], 3)
        self.assertNotIn('@visible', relation)
        self.assertEqual(relation['member'][1], {'@type': 'way', '@ref': 10, '@role': ''})
        # only the way next to it in the relation is needed
        self.assertEqual(list(parents.ways_map), [9])
        self.assertEqual(parents.ways_map[9]['nd'], [{'@ref': 99}, {'@ref': 100}])

        urls = [url.removeprefix(OSM) for _, url, _, _ in self.requests]
        self.assertEqual(urls, ['/0.6/way/10/relations', '/0.6/ways?ways=9'])


class PostpassSqlTest(unittest.TestCase):
    BBS = (BoundingBox(47.6, -122.34, 47.61, -122.33),)

    def test_road_filter_is_not_narrower_than_is_routable(self):
        """Every tag the SQL filter looks at is one is_routable() also decides on."""
        sql = postpass.build_roads_sql(self.BBS, 'bus')
        for highway in ('residential', 'busway', 'motorway_link', 'pedestrian'):
            self.assertIn(f"'{highway}'", sql)
        # values the SQL leaves out must be ones is_routable() rejects too
        for tags in (
            {'highway': 'footway'},
            {'highway': 'pedestrian'},
            {'highway': 'service', 'service': 'driveway'},
        ):
            self.assertFalse(is_routable(tags, 'bus'), tags)
        # and the exceptions it makes are the ones is_routable() makes
        self.assertTrue(is_routable({'highway': 'pedestrian', 'bus': 'yes'}, 'bus'))
        self.assertTrue(is_routable({'highway': 'service', 'service': 'driveway', 'psv': 'yes'}, 'bus'))
        self.assertIn("tags ?| ARRAY['bus','bus:conditional','psv']", sql)

    def test_area_is_part_of_every_query(self):
        envelope = 'ST_MakeEnvelope(-122.3400000,47.6000000,-122.3300000,47.6100000,4326)'
        for sql in (
            postpass.build_roads_sql(self.BBS, 'bus'),
            postpass.build_roads_sql(self.BBS, 'tram'),
            postpass.build_stops_sql(self.BBS),
            postpass.build_stop_areas_sql(self.BBS),
        ):
            self.assertIn(envelope, sql)

    def test_unsupported_route_type(self):
        with self.assertRaises(NotImplementedError):
            postpass.build_roads_sql(self.BBS, 'ferry')


if __name__ == '__main__':
    unittest.main()
