"""Minimal async TTL cache, replacing asyncache + cachetools.TTLCache."""

import time
from functools import wraps

_ALL_CACHES: list[dict] = []


def async_ttl_cache(*, maxsize: int, ttl: float):
    def decorator(func):
        cache: dict = {}
        _ALL_CACHES.append(cache)

        @wraps(func)
        async def wrapper(*args, **kwargs):
            key = (args, tuple(sorted(kwargs.items())))
            now = time.monotonic()
            hit = cache.get(key)
            if hit is not None and hit[0] > now:
                return hit[1]

            value = await func(*args, **kwargs)

            for k in [k for k, (expires, _) in cache.items() if expires <= now]:
                del cache[k]
            while len(cache) >= maxsize:
                del cache[next(iter(cache))]
            cache[key] = (time.monotonic() + ttl, value)
            return value

        return wrapper

    return decorator


def clear_all_caches() -> None:
    for cache in _ALL_CACHES:
        cache.clear()
