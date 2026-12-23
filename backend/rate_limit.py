"""Per-student request limits for routes that spend AI tokens.

Used as a FastAPI dependency so route functions stay plain (and directly callable in
tests). Counts live in this process, so each Fly machine keeps its own window, unless
SHARED_RATE_LIMITS=1: then the per-student and per-route counts are kept in the database
(public.rate_take, supabase/migrations/20261223210000_shared_rate_limits.sql) so every machine
shares one window. If the database can't be reached the count falls back to this process for a
short while, so a database problem never refuses a request that the local count would allow.
The per-address @limiter.limit counts stay in this process either way.

The crisis screen's allowances (LOCAL_ONLY) are never shared. A route that screens typed text for
a crisis counts its limit inside the route, after its screen (route_limit), so a crisis message is
never refused by a limit and never waits on the database. The shared window is fixed (it restarts on the
minute), where the local one slides, so across a window's edge a student can briefly get up to
twice the limit.
"""
import logging
import os
from contextvars import ContextVar
import threading
import time
from collections import defaultdict, deque
from concurrent.futures import ThreadPoolExecutor

from fastapi import HTTPException, Request
from slowapi import Limiter


def client_ip(request: Request) -> str:
    """The student's address. On Fly every request arrives from Fly's proxy, so the socket
    address is the same for everyone; Fly puts the real one in Fly-Client-IP (and replaces
    any value a client sends)."""
    return request.headers.get("fly-client-ip") or (request.client.host if request.client else "unknown")


_lock = threading.Lock()
_hits = defaultdict(deque)
_user_hits = defaultdict(deque)


class _Limiter(Limiter):
    def reset(self) -> None:
        """Forget every count: the per-IP windows, and the per-student ones below (for tests)."""
        global _shared_down_until
        super().reset()
        _shared_down_until = 0.0
        with _lock:
            _hits.clear()
            _user_hits.clear()


# Per-IP limits declared with @limiter.limit on a route; main.py attaches it to the app.
limiter = _Limiter(key_func=client_ip)


logger = logging.getLogger(__name__)

# Allowances that stay in this process even when SHARED_RATE_LIMITS=1: the crisis screen's and the crisis reply's
# (routers/crisis_screen.py, routers/chat.py OVERSIZED_ALLOWANCE, routers/voice_quiz.py SCREEN_ALLOWANCE, paid_check below,
# services/tutor_crisis.py event_allowed, and the chip screen allowance). tests/test_shared_rate_limits.py checks the names.
LOCAL_ONLY = frozenset({"crisis_screen", "chat_oversized_crisis", "voice_quiz_screen", "crisis_check", "crisis_event", "chip_screen"})
FALLBACK_SECONDS = 30  # after a failed shared count, count in this process for this long before trying the database again
SHARED_WAIT_SECONDS = 0.75  # a shared count that takes longer than this counts locally instead
_shared_down_until = 0.0
_shared_pool = ThreadPoolExecutor(max_workers=32, thread_name_prefix="rate-take")


def shared_enabled() -> bool:
    return os.getenv("SHARED_RATE_LIMITS", "").strip() == "1"


def _rate_take(key: str, limit: int, window: int, cost: int):
    from database import get_supabase  # here, so this module loads without the database client

    return get_supabase().rpc("rate_take", {"p_key": key, "p_window_seconds": window, "p_limit": limit, "p_cost": cost}).execute().data


def _shared_take(key: str, limit: int, window_seconds: float, cost: int) -> bool | None:
    """The database's answer for one count, or None when it can't be had in SHARED_WAIT_SECONDS (then the caller
    counts locally). Arguments outside what public.rate_take accepts are counted locally, never sent."""
    global _shared_down_until
    window, limit, cost = int(window_seconds), int(limit), int(cost)
    if not shared_enabled() or time.monotonic() < _shared_down_until:
        return None
    if not (1 <= window <= 86400 and limit >= 1 and 1 <= cost <= 1000 and 1 <= len(key) <= 200):
        return None
    try:
        answer = _shared_pool.submit(_rate_take, key, limit, window, cost).result(timeout=SHARED_WAIT_SECONDS)
    except Exception as error:  # noqa: BLE001 - any failure or a slow answer (WaitTimeout) means "count locally"
        _shared_down_until = time.monotonic() + FALLBACK_SECONDS
        logger.warning("Shared rate limit unavailable, counting in this process for %ds: %s", FALLBACK_SECONDS,
                       type(error).__name__)
        return None
    if not isinstance(answer, bool):  # anything but a real yes or no: count locally, and leave the database alone a while
        _shared_down_until = time.monotonic() + FALLBACK_SECONDS
        return None
    return answer


def user_allowance(user_id: str, name: str, limit: int, window_seconds: float, cost: int = 1) -> bool:
    """Count `cost` against a student's own allowance called `name` (so a school sharing one address
    doesn't share it): True while they are within `limit` in the last `window_seconds`, False (and
    nothing counted) when they would go over. Shared across machines when SHARED_RATE_LIMITS=1, except
    the LOCAL_ONLY names; otherwise each Fly machine keeps its own window."""
    if name not in LOCAL_ONLY:
        shared = _shared_take(f"u:{name}:{user_id}", limit, window_seconds, cost)
        if shared is not None:
            return shared
    now = time.monotonic()
    with _lock:
        hits = _user_hits[(name, user_id)]
        while hits and now - hits[0] > window_seconds:
            hits.popleft()
        if len(hits) + cost > limit:
            return False
        hits.extend([now] * cost)
        if len(_user_hits) > 50_000:
            _user_hits.clear()
    return True


def user_rate_limit(user_id: str, name: str, limit: int, window_seconds: float = 60) -> None:
    """Raise a 429 when the student has made `limit` calls to `name` in the window."""
    if not user_allowance(user_id, name, limit, window_seconds):
        raise HTTPException(status_code=429, detail="Too many requests. Wait a moment and try again.")


def caller_key(request: Request) -> str:
    """The signed-in student when the token checks out, else the address. Keying on the raw header
    let anyone get a fresh window per request by sending a made-up token (and fill the table until
    it was cleared for everyone); a token that doesn't verify now counts against its address."""
    from auth_utils import verified_user_id  # here: auth_utils imports the database client

    auth = request.headers.get("authorization", "")
    if auth.startswith("Bearer "):
        user_id = verified_user_id(auth[7:].strip())
        if user_id:
            return "user:" + user_id
    return "ip:" + client_ip(request)


CRISIS_CHECK_LIMIT = 30  # paid crisis checks a minute, per student


CRISIS_CHECK_IP_LIMIT = 120  # paid light checks a minute from one address, across all its accounts (a school shares one)
CHIP_SCREEN_LIMIT = 120  # whole-chip screens a minute per student; over it each chip is screened in windows instead
SIGN_IN_FAILURES = 30  # failed sign-ins a minute from one address on the routes that count after their crisis screen


caller_ip: ContextVar = ContextVar("caller_ip", default=None)  # set by a route that screens below its own function


def paid_check(user_id: str, request: Request = None):
    """For tutor_crisis.screen(light=...): asked only when a soft phrase needs the paid light check. True while the student
    is within CRISIS_CHECK_LIMIT a minute and their address within CRISIS_CHECK_IP_LIMIT (both in this process, never the
    database); over either the screen answers with the crisis reply without a model call (fail safe), so the check's cost
    stays bounded and a crisis message still gets 988."""
    def allowed() -> bool:
        if not user_allowance(user_id, "crisis_check", CRISIS_CHECK_LIMIT, 60):
            return False
        address = client_ip(request) if request is not None else caller_ip.get()
        return address is None or user_allowance(f"ip:{address}", "crisis_check", CRISIS_CHECK_IP_LIMIT, 60)
    return allowed


def chip_allowance(user_id: str) -> bool:
    """Whether this student's pasted chips may be screened whole. Never raises: on any error the chips are screened in
    windows (still screened, just cheaper), so a chip's crisis still gets the reply."""
    try:
        return user_allowance(user_id, "chip_screen", CHIP_SCREEN_LIMIT, 60)
    except Exception:
        logger.warning("chip screen allowance failed; screening chips in windows", exc_info=True)
        return False


def _expired(request: Request) -> bool:
    """Whether the caller's token is a well-formed one past its expiry (read without checking the signature, only to
    decide between 401 and 429; it never signs anyone in)."""
    import jwt

    token = request.headers.get("authorization", "").removeprefix("Bearer ").strip()
    try:
        exp = jwt.decode(token, options={"verify_signature": False}).get("exp")
    except Exception:
        return False
    return isinstance(exp, (int, float)) and exp < time.time()


def failed_sign_in(request: Request, error: HTTPException) -> HTTPException:
    """For a route whose limit counts after its crisis screen (so after sign-in): a 401 is counted against the caller's
    address, and over SIGN_IN_FAILURES a minute the caller gets a 429 instead. Only failed sign-ins count, so a signed-in
    student on a shared address is never refused before the screen. Use: `except HTTPException as e: raise failed_sign_in(request, e)`."""
    if error.status_code != 401 or request is None or _expired(request):
        return error  # an expired token keeps its 401, so the web app refreshes it and the message goes through
    try:
        _count_route(f"sign-in:{client_ip(request)}", SIGN_IN_FAILURES, 60, False)
    except HTTPException as over:
        return over
    return error


def route_limit(request: Request, max_calls: int = 10, window_seconds: int = 60, shared: bool = True) -> None:
    """ai_rate_limit's count, called inside a route AFTER its crisis screen (so a crisis message is never refused by it).
    FastAPI always passes the request; None only when a test calls the route function directly."""
    if request is None:
        return
    route = request.scope.get("route")
    _count_route(f"{getattr(route, 'path', request.url.path)}:{caller_key(request)}", max_calls, window_seconds, shared)


def ai_rate_limit(max_calls: int = 10, window_seconds: int = 60, shared: bool = True):
    """A per-route limit on the caller (caller_key), as a dependency, so it runs BEFORE the route. A route that screens for a
    crisis uses route_limit inside the route instead, after its screen (tests/test_screen_before_limits.py)."""
    def dependency(request: Request):
        route_limit(request, max_calls, window_seconds, shared)
    return dependency


def _count_route(key: str, max_calls: int, window_seconds: int, shared: bool) -> None:
    answer = _shared_take(f"r:{key}", max_calls, window_seconds, 1) if shared else None
    if answer is False:
        raise HTTPException(status_code=429, detail="Too many requests. Wait a moment and try again.")
    if answer:
        return
    now = time.monotonic()
    with _lock:
        hits = _hits[key]
        while hits and now - hits[0] > window_seconds:
            hits.popleft()
        if len(hits) >= max_calls:
            raise HTTPException(status_code=429, detail="Too many requests. Wait a moment and try again.")
        hits.append(now)
        if len(_hits) > 50_000:
            _hits.clear()
