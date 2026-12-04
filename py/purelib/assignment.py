"""Pure-Python replacement for scipy.optimize.linear_sum_assignment."""

from math import inf


def linear_sum_assignment(cost: list[list[float]]) -> tuple[list[int], list[int]]:
    """Minimum-cost assignment of every row to a distinct column.

    Requires len(rows) <= len(columns). Returns (row_indices, col_indices) with
    rows in ascending order, like scipy.
    """
    n = len(cost)
    if n == 0:
        return [], []
    m = len(cost[0])
    if n > m:
        raise ValueError('linear_sum_assignment requires rows <= columns')

    # Shortest augmenting path with potentials, 1-indexed.
    u = [0.0] * (n + 1)
    v = [0.0] * (m + 1)
    match = [0] * (m + 1)  # match[j] = row assigned to column j
    way = [0] * (m + 1)

    for i in range(1, n + 1):
        match[0] = i
        j0 = 0
        minv = [inf] * (m + 1)
        used = [False] * (m + 1)
        while True:
            used[j0] = True
            i0 = match[j0]
            row = cost[i0 - 1]
            delta = inf
            j1 = 0
            for j in range(1, m + 1):
                if used[j]:
                    continue
                cur = row[j - 1] - u[i0] - v[j]
                if cur < minv[j]:
                    minv[j] = cur
                    way[j] = j0
                if minv[j] < delta:
                    delta = minv[j]
                    j1 = j
            for j in range(m + 1):
                if used[j]:
                    u[match[j]] += delta
                    v[j] -= delta
                else:
                    minv[j] -= delta
            j0 = j1
            if match[j0] == 0:
                break
        while True:
            j1 = way[j0]
            match[j0] = match[j1]
            j0 = j1
            if j0 == 0:
                break

    pairs = sorted((match[j] - 1, j - 1) for j in range(1, m + 1) if match[j])
    return [p[0] for p in pairs], [p[1] for p in pairs]
