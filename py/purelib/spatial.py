"""Pure-Python replacements for sklearn.neighbors.BallTree(metric='haversine').

Only the two operations the application needs are provided: nearest neighbour
and fixed-radius search. Points are (lat, lon) tuples in radians, and distances
are great-circle angles in radians, as with BallTree.
"""

from math import asin, cos, floor, inf, pi, sin, sqrt

_EARTH_RADIUS = 6_371_000
_MAX_ABS_LAT = pi / 2 - 1e-6


def _hav(lat1: float, cos_lat1: float, lon1: float, lat2: float, cos_lat2: float, lon2: float) -> float:
    s1 = sin((lat2 - lat1) / 2)
    s2 = sin((lon2 - lon1) / 2)
    return s1 * s1 + cos_lat1 * cos_lat2 * s2 * s2


def _hav_to_angle(a: float) -> float:
    return 2 * asin(sqrt(min(1.0, a)))


class HaversineIndex:
    def __init__(self, points_rad, *, cell_meters: float = 150):
        self._points = tuple(points_rad)
        if not self._points:
            raise ValueError('HaversineIndex requires at least one point')

        self._cos = tuple(cos(p[0]) for p in self._points)
        self._cell = cell = cell_meters / _EARTH_RADIUS

        lons = [p[1] for p in self._points]
        # The grid does not wrap around the antimeridian, so fall back to
        # scanning everything for the (very rare) datasets that span it.
        self._brute = (max(lons) - min(lons)) > pi

        buckets: dict[tuple[int, int], list[int]] = {}
        for i, (lat, lon) in enumerate(self._points):
            buckets.setdefault((floor(lat / cell), floor(lon / cell)), []).append(i)
        self._buckets = buckets

        ys = [k[0] for k in buckets]
        xs = [k[1] for k in buckets]
        self._min_y, self._max_y = min(ys), max(ys)
        self._min_x, self._max_x = min(xs), max(xs)

    def _scan(self, indices, lat, cos_lat, lon, best_a, best_i):
        points = self._points
        coss = self._cos
        for i in indices:
            p = points[i]
            a = _hav(lat, cos_lat, lon, p[0], coss[i], p[1])
            # On exact ties prefer the highest index: callers that map
            # coordinates back to their source keep the last writer.
            if a < best_a or (a == best_a and i > best_i):
                best_a = a
                best_i = i
        return best_a, best_i

    def nearest(self, point_rad: tuple[float, float]) -> tuple[float, int]:
        """Return (distance in radians, index) of the closest point."""
        lat, lon = point_rad
        cos_lat = cos(lat)

        if self._brute:
            best_a, best_i = self._scan(range(len(self._points)), lat, cos_lat, lon, inf, -1)
            return _hav_to_angle(best_a), best_i

        cell = self._cell
        buckets = self._buckets
        cy = floor(lat / cell)
        cx = floor(lon / cell)
        max_r = max(cy - self._min_y, self._max_y - cy, cx - self._min_x, self._max_x - cx, 0)

        best_a = inf
        best_i = -1
        r = 0
        while r <= max_r:
            if r == 0:
                bucket = buckets.get((cy, cx))
                if bucket:
                    best_a, best_i = self._scan(bucket, lat, cos_lat, lon, best_a, best_i)
            else:
                y_lo = cy - r
                y_hi = cy + r
                x_lo = cx - r
                x_hi = cx + r
                for x in range(x_lo, x_hi + 1):
                    bucket = buckets.get((y_lo, x))
                    if bucket:
                        best_a, best_i = self._scan(bucket, lat, cos_lat, lon, best_a, best_i)
                    bucket = buckets.get((y_hi, x))
                    if bucket:
                        best_a, best_i = self._scan(bucket, lat, cos_lat, lon, best_a, best_i)
                for y in range(y_lo + 1, y_hi):
                    bucket = buckets.get((y, x_lo))
                    if bucket:
                        best_a, best_i = self._scan(bucket, lat, cos_lat, lon, best_a, best_i)
                    bucket = buckets.get((y, x_hi))
                    if bucket:
                        best_a, best_i = self._scan(bucket, lat, cos_lat, lon, best_a, best_i)

            if best_i >= 0:
                # Every point not scanned yet is at least r cells away in
                # latitude or in longitude. Longitude cells shrink towards the
                # poles, hence the cosine; 0.9 covers the small-angle error.
                best_d = _hav_to_angle(best_a)
                bound = 0.9 * r * cell * cos(min(abs(lat) + best_d, _MAX_ABS_LAT))
                if best_d <= bound:
                    break
            r += 1

        return _hav_to_angle(best_a), best_i

    def within(self, point_rad: tuple[float, float], radius_rad: float) -> list[int]:
        """Return indices of all points within radius_rad (inclusive), nearest first."""
        lat, lon = point_rad
        cos_lat = cos(lat)
        points = self._points
        coss = self._cos

        if self._brute:
            candidates = range(len(points))
        else:
            cell = self._cell
            buckets = self._buckets
            cy = floor(lat / cell)
            cx = floor(lon / cell)
            ry = int(radius_rad / cell) + 1
            cos_bound = cos(min(abs(lat) + radius_rad, _MAX_ABS_LAT))
            rx = int(1.1 * radius_rad / (cell * cos_bound)) + 1
            candidates = []
            for y in range(max(cy - ry, self._min_y), min(cy + ry, self._max_y) + 1):
                for x in range(max(cx - rx, self._min_x), min(cx + rx, self._max_x) + 1):
                    bucket = buckets.get((y, x))
                    if bucket:
                        candidates.extend(bucket)

        result = []
        for i in candidates:
            p = points[i]
            d = _hav_to_angle(_hav(lat, cos_lat, lon, p[0], coss[i], p[1]))
            if d <= radius_rad:
                result.append((d, i))
        result.sort()
        return [i for _, i in result]


def connected_components(n: int, groups) -> list[set[int]]:
    """Connected components of the graph in which every group is a clique.

    This deliberately mirrors what the original server does with networkx
    (self-loops first, then one clique per group, then breadth-first search),
    and returns real sets. Code downstream iterates over a component, and its
    result depends on that order, so reproducing the traversal keeps the port's
    output identical to the server's.
    """
    adjacency: list[dict[int, None]] = [{i: None} for i in range(n)]
    for group in groups:
        for position, i in enumerate(group):
            for j in group[position + 1 :]:
                adjacency[i][j] = None
                adjacency[j][i] = None

    seen_total = 0
    visited = [False] * n
    components: list[set[int]] = []
    for source in range(n):
        if visited[source]:
            continue
        limit = n - seen_total
        seen = {source}
        next_level = [source]
        while next_level and len(seen) != limit:
            this_level = next_level
            next_level = []
            for v in this_level:
                for w in adjacency[v]:
                    if w not in seen:
                        seen.add(w)
                        next_level.append(w)
                if len(seen) == limit:
                    break
        for i in seen:
            visited[i] = True
        seen_total += len(seen)
        components.append(seen)
    return components
