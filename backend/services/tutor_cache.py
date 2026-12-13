"""The Tutor snapshot's cache (services/tutor_snapshot), on its own so code that changes a student's data can drop it
(forget) without importing the snapshot and what it reads. Keyed (kind, user_id, ...), kept per process."""
import threading
import time

_CACHE: dict = {}
_CACHE_GUARD = threading.Lock()
_CACHE_LIMIT = 2_000
STALE_SECONDS = 300


def cached(key, seconds: int, build):
    now = time.monotonic()
    with _CACHE_GUARD:
        hit = _CACHE.get(key)
        if hit and now - hit[0] < seconds:
            return hit[1]
    value = build()
    with _CACHE_GUARD:
        if len(_CACHE) >= _CACHE_LIMIT:
            for stale in [k for k, (at, _v) in _CACHE.items() if now - at >= STALE_SECONDS]:
                _CACHE.pop(stale, None)
            if len(_CACHE) >= _CACHE_LIMIT:
                _CACHE.clear()
        _CACHE[key] = (now, value)
    return value


def forget(user_id: str) -> None:
    """Drop a student's cached snapshot and calendar: their quiz results, learning events, deadlines, grades or memory
    just changed (TU2 review L4)."""
    with _CACHE_GUARD:
        for key in [key for key in _CACHE if len(key) > 1 and key[1] == user_id]:
            _CACHE.pop(key, None)


def clear() -> None:
    with _CACHE_GUARD:
        _CACHE.clear()
