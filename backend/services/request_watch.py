"""Makes a hung request visible (O1, 2026-12-09).

12-09 23:46 to 02:19 UTC production answered "Couldn't reach Classroom" and left no trace: a request that never
finishes never reaches the request-id middleware's log line. This module adds, all in the log (Fly keeps only a
short window, see docs/ops/LOGS.md):

  * one line when a request STARTS (every POST, plus /chat and /tutor/status):
      Request start request_id=... method=POST path=/chat user=ab12cd34ef56
    (user is a short hash of the token's subject when the Authorization header carries a readable token, else "-";
    it is read WITHOUT checking the signature and only ever hashed for this line. No body, no token.)
  * a watchdog thread that every WATCH_INTERVAL seconds (15) logs each request running longer than SLOW_AFTER
    seconds (90) with its id, path, age and its current stack (frames only, never local variables):
      Request still running request_id=... method=POST path=/chat age=93.1s
      ...stack lines...
  * every STATS_INTERVAL seconds (60): Requests in flight=N threadpool=borrowed/total crisis_screen_errors=M
    (anyio's default thread limiter, the pool the sync routes run in; M is how many times the Tutor's crisis screen
    failed on this machine since the last line, L1b: normally 0).

A request is a pure-ASGI wrapper so it sees every request, including ones the framework never answers. Sync routes
run in anyio worker threads, so anyio.to_thread.run_sync is wrapped to note which thread is working for the
request; an async route that is stuck on an await is reported from its task's coroutine frames.
"""
import asyncio
import base64
import contextvars
import json
import logging
import sys
import threading
import time
import traceback
from hashlib import sha256
from uuid import uuid4
from typing import Dict, List, Optional

import anyio.to_thread

logger = logging.getLogger("request_watch")

SLOW_AFTER = 90.0
WATCH_INTERVAL = 15.0
STATS_INTERVAL = 60.0
MAX_STACK_FRAMES = 25

_lock = threading.Lock()
_in_flight: Dict[str, "_Request"] = {}
_limiter = None  # anyio's default thread limiter, captured on the event loop by the first request
_started = False
_patched = False


class _Request:
    __slots__ = ("request_id", "method", "path", "started", "task", "loop", "threads", "reported")

    def __init__(self, request_id: str, method: str, path: str, task, loop=None):
        self.request_id = request_id
        self.method = method
        self.path = path
        self.started = time.monotonic()
        self.task = task
        self.loop = loop
        self.reported = False  # the full stack is logged once; later reports are one line
        self.threads: set = set()


_current: "contextvars.ContextVar[Optional[_Request]]" = contextvars.ContextVar("request_watch_current", default=None)


def user_hash(authorization: str) -> str:
    """A short hash of the token's subject, for the start line. The token is NOT verified here and is never logged."""
    try:
        if not authorization.lower().startswith("bearer "):
            return "-"
        parts = authorization[7:].strip().split(".")
        if len(parts) != 3:
            return "-"
        payload = parts[1] + "=" * (-len(parts[1]) % 4)
        subject = json.loads(base64.urlsafe_b64decode(payload)).get("sub")
        return sha256(str(subject).encode()).hexdigest()[:12] if subject else "-"
    except Exception:
        return "-"


def safe(text: str) -> str:
    """A value for a log line with control characters (a newline in a path could forge a log line) written as \\xNN."""
    return "".join(c if " " <= c != "\x7f" else "\\x%02x" % ord(c) for c in str(text))


def _wanted(method: str, path: str) -> bool:
    return method == "POST" or path in ("/chat", "/tutor/status")


def _patch_threadpool() -> None:
    """Note which worker thread runs a sync route for a watched request (idempotent)."""
    global _patched
    if _patched:
        return
    original = anyio.to_thread.run_sync

    async def run_sync(func, *args, **kwargs):
        record = _current.get()
        if record is None:
            return await original(func, *args, **kwargs)

        def tracked(*a):
            ident = threading.get_ident()
            record.threads.add(ident)
            try:
                return func(*a)
            finally:
                record.threads.discard(ident)

        return await original(tracked, *args, **kwargs)

    anyio.to_thread.run_sync = run_sync
    _patched = True


class RequestWatchMiddleware:
    """Pure ASGI: registers each HTTP request while it runs, logs its start, and never alters the response."""

    def __init__(self, app):
        self.app = app
        _patch_threadpool()

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        global _limiter
        try:
            _limiter = anyio.to_thread.current_default_thread_limiter()  # one per event loop; cheap
        except Exception:
            pass
        method, path = scope.get("method", ""), safe(scope.get("path", ""))
        headers = dict(scope.get("headers") or [])
        # The id the client sees (X-Request-ID, set by main.py's middleware from scope["state"]) is made here so the
        # start line, the slow-request report and the failure line all carry the same one.
        request_id = uuid4().hex[:12]
        scope.setdefault("state", {})["request_id"] = request_id
        try:
            task, loop = asyncio.current_task(), asyncio.get_running_loop()
        except RuntimeError:
            task = loop = None
        record = _Request(request_id, method, path, task, loop)
        token = _current.set(record)
        with _lock:
            _in_flight[request_id] = record
        if _wanted(method, path):
            logger.info("Request start request_id=%s method=%s path=%s user=%s", request_id, method, path,
                        user_hash(headers.get(b"authorization", b"").decode("latin-1")))
        try:
            await self.app(scope, receive, send)
        finally:
            _current.reset(token)
            with _lock:
                _in_flight.pop(request_id, None)


def current_record() -> Optional[_Request]:
    """The watched request this code is running for (also inside its worker thread), or None."""
    return _current.get()


def stack_lines(record: _Request) -> List[str]:
    return _stack_of(record)


def _stack_of(record: _Request) -> List[str]:
    """Frames only: file, line, function and source line. Never locals."""
    frames = sys._current_frames()
    lines: List[str] = []
    for ident in list(record.threads):
        frame = frames.get(ident)
        if frame is not None:
            lines.append(f"  thread {ident}:")
            lines.extend(_format(traceback.extract_stack(frame)))
    if not lines and record.task is not None and not record.task.done():
        coroutine_frames = _await_chain(_working_task(record))
        if coroutine_frames:
            lines.append("  awaiting on the event loop:")
            for frame in coroutine_frames:
                lines.extend(_format(traceback.extract_stack(frame, limit=1)))
    return lines or ["  (no stack: not in a worker thread or a coroutine)"]


def _working_task(record: _Request):
    """The task actually running the route. Starlette's BaseHTTPMiddleware runs the app in a child task (one per
    middleware layer) that inherits this request's context, so find the tasks carrying our record and take the one
    whose await chain has the most frames outside site-packages (the route's own code); else the request's own task."""
    try:
        candidates = [t for t in (asyncio.all_tasks(record.loop) if record.loop else ())
                      if t is not record.task and not t.done() and t.get_context().get(_current) is record]
        if candidates:
            def own_frames(task):
                return sum(1 for f in _await_chain(task) if "site-packages" not in f.f_code.co_filename)
            return max(candidates, key=own_frames)
    except Exception:  # the task set changed under us (another thread) or Python < 3.12 (no get_context): outer task
        pass
    return record.task


def _await_chain(task) -> list:
    """The frames of the coroutine the task is suspended in, outermost first (task.get_stack gives only the top one)."""
    frames = []
    try:
        awaited = task.get_coro()
        while awaited is not None and len(frames) < MAX_STACK_FRAMES:
            frame = getattr(awaited, "cr_frame", None) or getattr(awaited, "gi_frame", None) \
                or getattr(awaited, "ag_frame", None)
            if frame is not None:
                frames.append(frame)
            awaited = getattr(awaited, "cr_await", None) or getattr(awaited, "gi_yieldfrom", None)
    except Exception:
        pass
    return frames


def _format(summary) -> List[str]:
    out = []
    for item in list(summary)[-MAX_STACK_FRAMES:]:
        out.append(f"    {item.filename}:{item.lineno} in {item.name}")
        if item.line:
            out.append(f"      {item.line.strip()}")
    return out


def report_slow(now: Optional[float] = None, slow_after: Optional[float] = None) -> int:
    """Logs every request older than slow_after (default SLOW_AFTER), with its stack. Returns how many."""
    now = time.monotonic() if now is None else now
    limit = SLOW_AFTER if slow_after is None else slow_after
    with _lock:
        slow = [r for r in _in_flight.values() if now - r.started > limit]
    for record in slow:
        if record.reported:
            logger.warning("Request still running request_id=%s method=%s path=%s age=%.1fs (stack: see the first report)",
                           record.request_id, record.method, record.path, now - record.started)
            continue
        record.reported = True
        logger.warning("Request still running request_id=%s method=%s path=%s age=%.1fs\n%s", record.request_id,
                       record.method, record.path, now - record.started, "\n".join(_stack_of(record)))
    return len(slow)


def pool_usage() -> str:
    limiter = _limiter
    if limiter is None:
        return "?/?"
    try:
        return f"{int(limiter.borrowed_tokens)}/{int(limiter.total_tokens)}"
    except Exception:
        return "?/?"


_counts: Dict[str, int] = {}


def count_event(name: str) -> None:
    """Counts one event of a kind (L1b: "crisis_screen_error") in this machine's tracing. The next stats line reports
    how many happened since the last one, so a spike shows in the log; the database row (services/tutor_crisis) is
    what is counted across machines."""
    with _lock:
        _counts[name] = _counts.get(name, 0) + 1


def take_counts() -> Dict[str, int]:
    """The counts since the last call, reset to zero."""
    with _lock:
        taken = dict(_counts)
        _counts.clear()
    return taken


def log_stats() -> None:
    with _lock:
        count = len(_in_flight)
    logger.info("Requests in flight=%d threadpool=%s crisis_screen_errors=%d", count, pool_usage(),
                take_counts().get("crisis_screen_error", 0))


_stop = threading.Event()


def stop() -> None:
    """Stops the watchdog thread (tests)."""
    global _started
    _stop.set()
    _started = False


def _loop(watch_interval: float, stats_interval: float, slow_after: float) -> None:
    last_stats = time.monotonic()
    while not _stop.wait(watch_interval):
        try:
            report_slow(slow_after=slow_after)
            if time.monotonic() - last_stats >= stats_interval:
                last_stats = time.monotonic()
                log_stats()
        except Exception:
            logger.exception("Request watchdog failed")


def start(watch_interval: float = WATCH_INTERVAL, stats_interval: float = STATS_INTERVAL,
          slow_after: float = SLOW_AFTER) -> None:
    """Starts the watchdog thread once per process."""
    global _started
    if _started:
        return
    _started = True
    _stop.clear()
    threading.Thread(target=_loop, args=(watch_interval, stats_interval, slow_after), name="request-watch",
                     daemon=True).start()
