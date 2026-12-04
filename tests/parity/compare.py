"""Compare the port's results with the original server's results.

    python compare.py <port results json> <original results json>
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import scenarios  # noqa: E402


def first_difference(a, b, path='', *, float_tolerance: float = 0.0):
    """Describe the first difference between two JSON values, or return None.

    float_tolerance is relative; it is only needed when comparing runs on
    different platforms, whose math libraries differ in the last digit.
    """
    if float_tolerance and isinstance(a, float) and isinstance(b, float):
        if abs(a - b) <= float_tolerance * max(abs(a), abs(b), 1.0):
            return None
    if type(a) is not type(b):
        return f'{path}: type {type(a).__name__} != {type(b).__name__}'
    if isinstance(a, dict):
        for key in sorted(set(a) | set(b)):
            if key not in a or key not in b:
                return f'{path}.{key}: only in {"port" if key in a else "original"}'
            if diff := first_difference(a[key], b[key], f'{path}.{key}', float_tolerance=float_tolerance):
                return diff
        return None
    if isinstance(a, list):
        if len(a) != len(b):
            return f'{path}: length {len(a)} != {len(b)}'
        for i, (x, y) in enumerate(zip(a, b)):
            if diff := first_difference(x, y, f'{path}[{i}]', float_tolerance=float_tolerance):
                return diff
        return None
    if a != b:
        return f'{path}: {str(a)[:120]!r} != {str(b)[:120]!r}'
    return None


def main() -> int:
    port = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
    original = json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'))
    failures = 0
    for relation_id, description in scenarios.RELATIONS:
        p, o = port[str(relation_id)], original[str(relation_id)]
        for name in sorted(set(p) | set(o)):
            diff = first_difference(
                scenarios.normalize(name, p.get(name)), scenarios.normalize(name, o.get(name)), name
            )
            note = ''
            if diff is None and isinstance(p.get(name), dict) and 'error' in p[name]:
                note = f'  (both fail: {p[name]["error"][:70]})'
            print(f'{"ok  " if diff is None else "DIFF"} {relation_id} {description:28} {name:11}{note}')
            if diff:
                failures += 1
                print(f'       {diff}')
    print(f'\n{failures} difference(s)')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
