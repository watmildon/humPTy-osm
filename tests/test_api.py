"""Tests for the API layer with a fake network: Overpass failover and error
messages, and the changeset upload sequence.

    python -m unittest discover -s tests
"""

import asyncio
import json
import sys
import unittest
from pathlib import Path
from urllib.parse import parse_qs

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'py'))

import api  # noqa: E402
import net  # noqa: E402
from config import CHANGESET_ID_PLACEHOLDER  # noqa: E402
from purelib.ttl_cache import clear_all_caches  # noqa: E402

RELATION_JSON = json.dumps({
    'elements': [
        {
            'type': 'relation',
            'id': 1,
            'members': [{'type': 'way', 'ref': 10, 'role': ''}],
            'tags': {'type': 'route', 'route': 'bus', 'public_transport:version': '2', 'name': 'Bus 1', 'ref': '1'},
        }
    ]
})
RELATION_XML = (
    '<osm version="0.6"><relation id="1" version="3" changeset="5" timestamp="2026-01-01T00:00:00Z" user="u" uid="7">'
    '<member type="way" ref="10" role=""/><tag k="type" v="route"/></relation></osm>'
)
ROUTE = {
    'ways': [],
    'latLngs': [],
    'busStops': [],
    'tags': {'name': 'Bus 1', 'ref': '1'},
    'extraWaysToUpdate': [],
    'members': [{'id': '10', 'type': 'way', 'role': ''}, {'id': '11', 'type': 'way', 'role': ''}],
    'warnings': [],
}


def call(method: str, model: dict) -> dict:
    return json.loads(asyncio.run(api.dispatch(method, json.dumps(model))))


class ApiTest(unittest.TestCase):
    def setUp(self):
        self.requests = []
        self.overpass_status = {}
        clear_all_caches()
        net.transport = self.transport
        asyncio.run(api.configure({'overpassUrls': ['https://a.example/api', 'https://b.example/api'], 'website': 'W'}))

    async def transport(self, method, url, body, headers, timeout):  # noqa: ARG002
        self.requests.append((method, url, body, headers))

        if url.startswith('https://api.openstreetmap.org/api'):
            path = url.removeprefix('https://api.openstreetmap.org/api')
            if path.startswith('/0.6/relations.json'):
                return 200, RELATION_JSON
            if path.startswith('/0.6/relations'):
                return 200, RELATION_XML
            if path == '/0.6/user/details.json':
                if headers.get('Authorization') != 'Bearer good-token':
                    return 401, 'Unauthorized'
                return 200, json.dumps({'user': {'display_name': 'u', 'changesets': {'count': 41}}})
            if path == '/0.6/changeset/create':
                return 200, '123'
            if path == '/0.6/changeset/123/upload':
                return 200, '<diffResult/>'
            if path == '/0.6/changeset/123/close':
                return 200, ''
            return 404, 'Not found'

        status = self.overpass_status.get(url, 200)
        if status == 'unreachable':
            raise OSError(f'cannot connect to {url}')
        if status == 'remark':
            return 200, json.dumps({'elements': [], 'remark': 'runtime error: Query timed out'})
        if status != 200:
            return status, 'error page'
        return 200, json.dumps({'osm3s': {'timestamp_osm_base': '2026-01-01T00:00:00Z'}, 'elements': []})

    def overpass_requests(self):
        return [url for _, url, body, _ in self.requests if body and body.startswith('data=')]

    def test_overpass_uses_first_endpoint_when_healthy(self):
        result = call('query', {'relationId': 1})
        # an empty relation is the fake server's (valid) answer
        self.assertEqual(result['error'], {'status': 400, 'detail': 'Relation is empty, which is not supported'})
        self.assertEqual(self.overpass_requests(), ['https://a.example/api'])

    def test_overpass_falls_back_to_next_endpoint(self):
        for failure in (429, 502, 504, 'unreachable', 'remark'):
            with self.subTest(failure=failure):
                self.requests.clear()
                clear_all_caches()
                self.overpass_status = {'https://a.example/api': failure}
                result = call('query', {'relationId': 1})
                self.assertEqual(result['error']['status'], 400)
                self.assertEqual(self.overpass_requests(), ['https://a.example/api', 'https://b.example/api'])

    def test_overpass_errors_are_explained_without_urls(self):
        cases = {429: 'rate limiting', 504: 'overloaded or unavailable', 'unreachable': 'Could not reach Overpass'}
        for failure, expected in cases.items():
            with self.subTest(failure=failure):
                clear_all_caches()
                self.overpass_status = {'https://a.example/api': failure, 'https://b.example/api': failure}
                error = call('query', {'relationId': 1})['error']
                self.assertIn(expected, error['detail'])
                self.assertNotIn('example', error['detail'])
                self.assertEqual(error['status'], 0 if failure == 'unreachable' else failure)

    def test_overpass_query_is_sent_as_form_field(self):
        call('query', {'relationId': 1})
        _, _, body, headers = next(r for r in self.requests if r[2] and r[2].startswith('data='))
        self.assertEqual(parse_qs(body)['data'], ['[out:json][timeout:60];rel(1);way(r);out ids bb qt;'])
        self.assertTrue(headers['Content-Type'].startswith('application/x-www-form-urlencoded'))

    def test_invalid_overpass_url_is_rejected(self):
        result = call('configure', {'overpassUrls': ['ftp://a.example/api']})
        self.assertEqual(result['error']['status'], 400)

    def test_download_osm_change(self):
        result = call('download_osm_change', {'relationId': 1, 'route': ROUTE, 'tags': ROUTE['tags']})
        osc = result['result']
        self.assertIn('<relation id="1" version="3">', osc)
        self.assertEqual(osc.count('<member '), 2)
        self.assertNotIn('changeset=', osc)
        self.assertNotIn('timestamp=', osc)

    def test_upload_requires_login(self):
        result = call('upload_osm', {'relationId': 1, 'route': ROUTE, 'tags': ROUTE['tags']})
        self.assertEqual(result['error']['status'], 401)
        self.assertFalse(any(method == 'PUT' for method, *_ in self.requests))

    def test_upload_with_rejected_token(self):
        result = call('upload_osm', {'relationId': 1, 'route': ROUTE, 'tags': ROUTE['tags'], 'accessToken': 'bad'})
        self.assertEqual(result['error']['status'], 401)
        self.assertFalse(any(method == 'PUT' for method, *_ in self.requests))

    def test_upload_sequence(self):
        result = call(
            'upload_osm', {'relationId': 1, 'route': ROUTE, 'tags': ROUTE['tags'], 'accessToken': 'good-token'}
        )
        self.assertEqual(result['result'], {'ok': True, 'error_code': None, 'error_message': None, 'changeset_id': 123})

        writes = [(m, u.removeprefix('https://api.openstreetmap.org/api'), b, h) for m, u, b, h in self.requests if m != 'GET']
        self.assertEqual(
            [(m, p) for m, p, _, _ in writes],
            [('PUT', '/0.6/changeset/create'), ('POST', '/0.6/changeset/123/upload'), ('PUT', '/0.6/changeset/123/close')],
        )
        for _, _, _, headers in writes:
            self.assertEqual(headers['Authorization'], 'Bearer good-token')

        changeset = writes[0][2]
        self.assertIn('k="comment" v="Updated route: Bus 1, #1"', changeset)
        self.assertIn('k="created_by" v="osm-relatify-js ', changeset)
        self.assertIn('k="changesets_count" v="42"', changeset)
        self.assertIn('k="host" v="W"', changeset)

        upload = writes[1][2]
        self.assertIn('changeset="123"', upload)
        self.assertNotIn(CHANGESET_ID_PLACEHOLDER, upload)


if __name__ == '__main__':
    unittest.main()
