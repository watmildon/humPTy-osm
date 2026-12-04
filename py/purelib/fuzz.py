"""Pure-Python replacements for the parts of rapidfuzz the application uses:
fuzz.token_ratio and process.extract."""


def _lcs_length(s1: str, s2: str) -> int:
    if len(s1) < len(s2):
        s1, s2 = s2, s1
    if not s2:
        return 0
    previous = [0] * (len(s2) + 1)
    for c1 in s1:
        current = [0]
        append = current.append
        for j, c2 in enumerate(s2):
            if c1 == c2:
                append(previous[j] + 1)
            else:
                a = previous[j + 1]
                b = current[j]
                append(a if a > b else b)
        previous = current
    return previous[-1]


def _indel_distance(s1: str, s2: str) -> int:
    return len(s1) + len(s2) - 2 * _lcs_length(s1, s2)


def _norm_distance(dist: int, lensum: int) -> float:
    return (100 - 100 * dist / lensum) if lensum else 100.0


def ratio(s1: str, s2: str) -> float:
    return _norm_distance(_indel_distance(s1, s2), len(s1) + len(s2))


def token_sort_ratio(s1: str, s2: str) -> float:
    return ratio(' '.join(sorted(s1.split())), ' '.join(sorted(s2.split())))


def token_set_ratio(s1: str, s2: str) -> float:
    tokens_a = set(s1.split())
    tokens_b = set(s2.split())
    if not tokens_a or not tokens_b:
        return 0.0

    intersect = tokens_a & tokens_b
    diff_ab = tokens_a - tokens_b
    diff_ba = tokens_b - tokens_a

    # one sentence is part of the other one
    if intersect and (not diff_ab or not diff_ba):
        return 100.0

    diff_ab_joined = ' '.join(sorted(diff_ab))
    diff_ba_joined = ' '.join(sorted(diff_ba))
    ab_len = len(diff_ab_joined)
    ba_len = len(diff_ba_joined)
    sect_len = len(' '.join(intersect))

    sect_ab_len = sect_len + (sect_len != 0) + ab_len
    sect_ba_len = sect_len + (sect_len != 0) + ba_len

    result = _norm_distance(_indel_distance(diff_ab_joined, diff_ba_joined), sect_ab_len + sect_ba_len)
    if not sect_len:
        return result

    sect_ab_ratio = _norm_distance((sect_len != 0) + ab_len, sect_len + sect_ab_len)
    sect_ba_ratio = _norm_distance((sect_len != 0) + ba_len, sect_len + sect_ba_len)
    return max(result, sect_ab_ratio, sect_ba_ratio)


def token_ratio(s1: str, s2: str) -> float:
    return max(token_set_ratio(s1, s2), token_sort_ratio(s1, s2))


def extract(query: str, choices, *, scorer=token_ratio, score_cutoff: float = 0, limit: int | None = 5):
    """Return [(choice, score, index)] with score >= score_cutoff, best first."""
    results = []
    for index, choice in enumerate(choices):
        score = scorer(query, choice)
        if score >= score_cutoff:
            results.append((choice, score, index))
    results.sort(key=lambda t: (-t[1], t[2]))
    return results if limit is None else results[:limit]
