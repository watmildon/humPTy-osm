"""Tests for the pure-Python replacements of the scientific libraries.

The self-contained tests always run. The parity tests compare against the
libraries the original server uses and are skipped when those are not installed.

    python -m unittest discover -s tests
"""

import random
import sys
import unittest
from math import asin, cos, radians, sin, sqrt
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'py'))

from purelib.assignment import linear_sum_assignment  # noqa: E402
from purelib.fuzz import extract, token_ratio  # noqa: E402
from purelib.spatial import HaversineIndex, connected_components  # noqa: E402

try:
    import numpy as np
    import rapidfuzz
    import scipy.optimize
    from sklearn.neighbors import BallTree

    HAVE_REFERENCE = True
except ImportError:
    HAVE_REFERENCE = False


def angle(p, q):
    a = sin((q[0] - p[0]) / 2) ** 2 + cos(p[0]) * cos(q[0]) * sin((q[1] - p[1]) / 2) ** 2
    return 2 * asin(sqrt(min(1.0, a)))


def random_points(rng, n, lat0, lon0, spread_deg):
    return [
        (radians(lat0 + rng.uniform(-spread_deg, spread_deg)), radians(lon0 + rng.uniform(-spread_deg, spread_deg)))
        for _ in range(n)
    ]


# city scale, a wide area, high latitude, and across the antimeridian
SCENARIOS = [(47.6, -122.3, 0.05), (52.2, 21.0, 2.0), (78.2, 15.6, 0.3), (-17.7, 179.95, 0.2), (0.0, 0.0, 0.01)]


class SpatialTest(unittest.TestCase):
    def test_nearest_matches_brute_force(self):
        rng = random.Random(1)
        for lat0, lon0, spread in SCENARIOS:
            for n in (1, 2, 50, 400):
                points = random_points(rng, n, lat0, lon0, spread)
                index = HaversineIndex(points)
                for q in random_points(rng, 40, lat0, lon0, spread * 1.5):
                    d, i = index.nearest(q)
                    expected = min(angle(q, p) for p in points)
                    self.assertAlmostEqual(d, expected, delta=1e-12)
                    self.assertAlmostEqual(angle(q, points[i]), expected, delta=1e-12)

    def test_nearest_far_query(self):
        points = random_points(random.Random(2), 200, 47.6, -122.3, 0.02)
        index = HaversineIndex(points)
        q = (radians(48.9), radians(-120.0))
        d, _ = index.nearest(q)
        self.assertAlmostEqual(d, min(angle(q, p) for p in points), delta=1e-12)

    def test_nearest_tie_prefers_highest_index(self):
        p = (radians(10.0), radians(20.0))
        other = (radians(10.001), radians(20.0))
        index = HaversineIndex([p, other, p, other])
        self.assertEqual(index.nearest(p), (0.0, 2))

    def test_within_matches_brute_force(self):
        rng = random.Random(3)
        for lat0, lon0, spread in SCENARIOS:
            points = random_points(rng, 400, lat0, lon0, spread)
            for radius_m in (50, 500, 5000):
                r = radius_m / 6_371_000
                index = HaversineIndex(points, cell_meters=50)
                for q in points[:40]:
                    expected = [i for i, p in enumerate(points) if angle(q, p) <= r]
                    got = index.within(q, r)
                    self.assertEqual(sorted(got), expected)
                    distances = [angle(q, points[i]) for i in got]
                    self.assertEqual(distances, sorted(distances))

    def test_connected_components(self):
        self.assertEqual(connected_components(6, [[0, 1], [1, 2], [4], [5, 3]]), [{0, 1, 2}, {3, 5}, {4}])
        self.assertEqual(connected_components(2, []), [{0}, {1}])

    @unittest.skipUnless(HAVE_REFERENCE, 'networkx not installed')
    def test_parity_with_networkx_iteration_order(self):
        from itertools import combinations

        import networkx as nx

        rng = random.Random(8)
        for _ in range(200):
            n = rng.randint(1, 400)
            groups = [rng.sample(range(n), rng.randint(1, min(n, 6))) for _ in range(rng.randint(0, n))]

            graph = nx.Graph()
            for i in range(n):
                graph.add_edge(i, i)
            for group in groups:
                for i, j in combinations(group, 2):
                    graph.add_edge(i, j)

            expected = [list(c) for c in nx.connected_components(graph)]
            self.assertEqual([list(c) for c in connected_components(n, groups)], expected)

    @unittest.skipUnless(HAVE_REFERENCE, 'scikit-learn not installed')
    def test_parity_with_balltree(self):
        rng = random.Random(4)
        for lat0, lon0, spread in SCENARIOS:
            points = random_points(rng, 600, lat0, lon0, spread)
            queries = random_points(rng, 100, lat0, lon0, spread * 1.5)
            tree = BallTree(points, metric='haversine')
            index = HaversineIndex(points)

            distances, indices = tree.query(queries, k=1)
            for q, d_ref, i_ref in zip(queries, distances[:, 0], indices[:, 0]):
                d, i = index.nearest(q)
                self.assertAlmostEqual(d, d_ref, delta=1e-10)
                self.assertEqual(i, i_ref)

            r = 300 / 6_371_000
            groups = tree.query_radius(points, r=r)
            small = HaversineIndex(points, cell_meters=50)
            groups, _ = tree.query_radius(points, r=r, return_distance=True, sort_results=True)
            for p, group in zip(points, groups):
                self.assertEqual(small.within(p, r), [int(i) for i in group])


class AssignmentTest(unittest.TestCase):
    def brute_force(self, cost):
        from itertools import permutations

        n, m = len(cost), len(cost[0])
        return min(sum(cost[i][p[i]] for i in range(n)) for p in permutations(range(m), n))

    def test_matches_brute_force(self):
        rng = random.Random(5)
        for _ in range(300):
            n = rng.randint(1, 5)
            m = rng.randint(n, 6)
            cost = [[rng.uniform(0, 100) for _ in range(m)] for _ in range(n)]
            rows, cols = linear_sum_assignment(cost)
            self.assertEqual(rows, list(range(n)))
            self.assertEqual(len(set(cols)), n)
            self.assertAlmostEqual(sum(cost[i][j] for i, j in zip(rows, cols)), self.brute_force(cost), places=7)

    @unittest.skipUnless(HAVE_REFERENCE, 'scipy not installed')
    def test_parity_with_scipy(self):
        rng = random.Random(6)
        for _ in range(300):
            n = rng.randint(1, 12)
            m = rng.randint(n, 14)
            cost = [[rng.uniform(0, 1000) for _ in range(m)] for _ in range(n)]
            rows, cols = linear_sum_assignment(cost)
            ref_rows, ref_cols = scipy.optimize.linear_sum_assignment(np.array(cost))
            self.assertEqual(rows, [int(i) for i in ref_rows])
            self.assertEqual(cols, [int(j) for j in ref_cols])


WORDS = ['main', 'street', 'st', 'station', 'north', 'n', '001', '002', '12', 'plac', 'rynek', 'dworzec', 'główny']


def random_name(rng):
    return ' '.join(rng.choice(WORDS) for _ in range(rng.randint(0, 4)))


class FuzzTest(unittest.TestCase):
    def test_basics(self):
        self.assertEqual(token_ratio('main street', 'street main'), 100)
        self.assertEqual(token_ratio('main street', 'main street 001'), 100)
        self.assertLess(token_ratio('main street', 'rynek'), 50)

    def test_extract_orders_by_score_then_position(self):
        result = extract('main street', ['rynek', 'street main', 'main street', 'main'], score_cutoff=89)
        self.assertEqual([(c, i) for c, _, i in result], [('street main', 1), ('main street', 2), ('main', 3)])

    @unittest.skipUnless(HAVE_REFERENCE, 'rapidfuzz not installed')
    def test_parity_with_rapidfuzz(self):
        rng = random.Random(7)
        names = sorted({random_name(rng) for _ in range(400)} | {'', ' ', 'a', 'ab ab'})
        for a in names[:120]:
            for b in names[:120]:
                self.assertAlmostEqual(token_ratio(a, b), rapidfuzz.fuzz.token_ratio(a, b), places=9, msg=repr((a, b)))

        for _ in range(200):
            choices = rng.sample(names, rng.randint(2, 9))
            query = rng.choice(choices)
            ref = rapidfuzz.process.extract(query, choices, scorer=rapidfuzz.fuzz.token_ratio, score_cutoff=89)
            got = extract(query, choices, scorer=token_ratio, score_cutoff=89)
            self.assertEqual([(c, i) for c, _, i in got], [(c, i) for c, _, i in ref], msg=repr((query, choices)))
            for (_, s, _), (_, s_ref, _) in zip(got, ref):
                self.assertAlmostEqual(s, s_ref, places=9)


if __name__ == '__main__':
    unittest.main()
