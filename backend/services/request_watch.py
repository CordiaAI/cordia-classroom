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

  * one line when a request ENDS (O2, 2026-12-11), for the same requests plus a failed or slow Tutor read:
      Request end request_id=... method=POST path=/chat status=200 duration_ms=34512 model_ms=33901 model_calls=3 server_ms=611 db_calls=14 db_ms=980
    (see "The end line" below; model calls are timed from services.llm_calls.chat through model_call()).

  * one line for every other request (C-01B: uvicorn's access log is off, because it records raw addresses):
      Request served request_id=... method=GET path=/guides/{guide_id} status=200 duration_ms=41
    (all but the health check at / and CORS preflights).

path= is always the ROUTE TEMPLATE (route_template), never the address: an address can hold a guide's id, a username or
a private calendar link. One that matches no route is "unmatched", because it can hold anything.

The end line (O2). Written exactly once per request, for: every request that got a start line (all POSTs, /chat,
/tutor/status), any request that ends 5xx, and a Tutor read (/chat*, /chats*, /tutor/*; the polls) only when it takes
3 s or more or fails with a 5xx. It says how the request ended:
  * status is the response's status; a client that left before the last byte is status=499; an exception that reached
    this layer is status=500 with error=<exception class name> (the message is never logged); the 60 s Tutor cap is the
    504 it sends. A streamed reply is timed to its LAST byte (the final http.response.body), not to the headers.
  * duration_ms is from the request's arrival here to that last byte. model_ms is the wall-clock time during which at
    least one model call was running for this request, counted as a UNION: two calls that overlap in threads count
    their overlap once, so model_ms never exceeds duration_ms. model_calls counts every call started. server_ms is
    duration_ms - model_ms: everything that was not waiting on a model (database, our code, queueing). db_calls counts
    the request's database round trips and db_ms sums their time (SCALE1; parallel queries each count, so db_ms can
    exceed server_ms).
  * the calls are those made through services.llm_calls.chat, found by the request's context variable, so worker
    threads started with copy_context() (title, memory, status lines, guide batches) count. A model call that is
    still running (or starts) after the last byte is not in the end line; when it finishes it writes its own line:
      Background done request_id=... feature=tutor_title model_ms=1900 after_end_ms=1200
  * nothing from the request's body, headers or the exception message is ever in these lines.

A request is a pure-ASGI wrapper so it sees every request, including ones the framework never answers. Sync routes
run in anyio worker threads, so anyio.to_thread.run_sync is wrapped to note which thread is working for the
request; an async route that is stuck on an await is reported from its task's coroutine frames.
"""
import asyncio
import base64
import contextlib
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
SLOW_READ_MS = 3000  # a Tutor GET (a poll) gets an end line only when it fails with a 5xx or takes this long
CLIENT_GONE = 499  # nginx's code for "the client closed the connection first"; the line says status=499

_lock = threading.Lock()
_in_flight: Dict[str, "_Request"] = {}
_limiter = None  # anyio's default thread limiter, captured on the event loop by the first request
_started = False
_patched = False


class _Request:
    __slots__ = ("request_id", "method", "path", "started", "task", "loop", "threads", "reported", "model_lock",
                 "model_active", "model_since", "model_total", "model_calls", "db_calls", "db_total", "status",
                 "disconnected", "ended_at", "end_logged")

    def __init__(self, request_id: str, method: str, path: str, task, loop=None):
        self.request_id = request_id
        self.method = method
        self.path = path
        self.started = time.monotonic()
        self.task = task
        self.loop = loop
        self.reported = False  # the full stack is logged once; later reports are one line
        self.threads: set = set()
        # The end line (O2). model_* is guarded by model_lock because model calls run in worker threads.
        self.model_lock = threading.Lock()
        self.model_active = 0  # model calls running right now, in any thread of this request
        self.model_since = 0.0  # when model_active went from 0 to 1
        self.model_total = 0.0  # seconds with at least one model call running (the UNION: overlapping calls count once)
        self.model_calls = 0  # calls started
        self.db_calls = 0  # database round trips (PostgREST/RPC over HTTP), counted in database.RetryOnceTransport
        self.db_total = 0.0  # their summed seconds (a sum, not a union: parallel queries each count)
        self.status: Optional[int] = None  # from the response start
        self.disconnected = False  # the server told us the client left (http.disconnect)
        self.ended_at: Optional[float] = None  # set once, when the end line is decided
        self.end_logged = False  # an end line was written: only then are late model calls reported as Background done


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


UNMATCHED = "unmatched"
_METHODS = {"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"}


def method_of(scope) -> str:
    """The request's method for a log line. A client can send any word there, so an unknown one is not repeated."""
    method = scope.get("method")
    return method if method in _METHODS else "OTHER"


def _leaf_routes(routes):
    for route in routes:
        inner = getattr(route, "original_router", None)  # FastAPI keeps an included router as one nested entry
        if inner is not None:
            yield from _leaf_routes(inner.routes)
        else:
            yield route


def route_template(scope) -> str:
    """The route a request is for as it is written in the code ("/guides/{guide_id}"), or UNMATCHED. This is the only
    form of an address that may be logged. Worked out before routing, so the start line has it too, and kept on the
    request. The first route that takes the method wins, as in the router; else one that takes only the path (a 405)."""
    state = scope.setdefault("state", {})
    if "route_template" in state:
        return state["route_template"]
    template = UNMATCHED
    try:
        for route in _leaf_routes(scope["app"].routes):
            regex = getattr(route, "path_regex", None)
            if regex is None or not regex.match(scope.get("path", "")):
                continue
            if not getattr(route, "methods", None) or scope.get("method") in route.methods:
                template = route.path_format
                break
            if template == UNMATCHED:
                template = route.path_format
    except Exception:  # never fail a request over its log line
        template = UNMATCHED
    state["route_template"] = template
    return template


def _wanted(method: str, path: str) -> bool:
    return method == "POST" or path in ("/chat", "/tutor/status")


def _tutor_path(path: str) -> bool:
    return path == "/chat" or path.startswith("/chat/") or path == "/chats" or path.startswith("/chats/") \
        or path.startswith("/tutor/")


def _end_wanted(method: str, path: str, status: int, duration_ms: int) -> bool:
    """Which requests get an end line: every one that got a start line (so a start with no end is a request that never
    finished), any request that ends 5xx, and a Tutor read (a poll such as GET /tutor/session) only when it is slow."""
    return _wanted(method, path) or status >= 500 or (_tutor_path(path) and duration_ms >= SLOW_READ_MS)


@contextlib.contextmanager
def model_call(feature: str):
    """Wrap one model call (services.llm_calls.chat does). Adds its wall time to the request it runs for, found through
    the context variable: worker threads started with copy_context() (the title, memory, status and guide-batch threads)
    carry the same record. Outside a request it does nothing. Costs two clock reads and a lock round trip per call."""
    record = _current.get()
    if record is None:
        yield
        return
    began = time.monotonic()
    with record.model_lock:
        record.model_calls += 1
        if record.model_active == 0:
            record.model_since = began
        record.model_active += 1
    try:
        yield
    finally:
        done = time.monotonic()
        with record.model_lock:
            record.model_active -= 1
            if record.model_active == 0:
                record.model_total += done - record.model_since
            late = record.ended_at is not None and record.end_logged
        if late:
            # The request already has its end line (this call outlived the response, or started after it): own line.
            logger.info("Background done request_id=%s feature=%s model_ms=%d after_end_ms=%d", record.request_id,
                        safe(feature), round((done - began) * 1000), max(0, round((done - record.ended_at) * 1000)))


def db_call(seconds: float) -> None:
    """Note one database round trip of `seconds` for the request this code runs for (SCALE1). Outside a request it does
    nothing. db_calls and db_ms on the end line say how much of server_ms is waiting on the database, which is what the
    distance between the API and the database multiplies."""
    record = _current.get()
    if record is None:
        return
    with record.model_lock:
        record.db_calls += 1
        record.db_total += seconds


def _finish(record: _Request, status: Optional[int], error: str = "") -> None:
    """Decides the end line, once per request. status None means the app returned without answering (a 500)."""
    now = time.monotonic()
    with record.model_lock:
        if record.ended_at is not None:
            return
        record.ended_at = now
        calls = record.model_calls
        db_calls, db_ms = record.db_calls, round(record.db_total * 1000)
        model_s = record.model_total + (now - record.model_since if record.model_active else 0.0)
    if record.disconnected:
        status = CLIENT_GONE
    elif status is None:
        status, error = 500, error or "NoResponse"
    duration_ms = round((now - record.started) * 1000)
    model_ms = min(round(model_s * 1000), duration_ms)  # a union of intervals inside the request: never more
    if not _end_wanted(record.method, record.path, status, duration_ms):
        if record.path != "/" and record.method != "OPTIONS":
            logger.info("Request served request_id=%s method=%s path=%s status=%d duration_ms=%d", record.request_id,
                        record.method, record.path, status, duration_ms)
        return
    record.end_logged = True
    logger.info("Request end request_id=%s method=%s path=%s status=%d duration_ms=%d model_ms=%d model_calls=%d "
                "server_ms=%d db_calls=%d db_ms=%d%s", record.request_id, record.method, record.path, status,
                duration_ms, model_ms, calls, duration_ms - model_ms, db_calls, db_ms, f" error={safe(error)}" if error else "")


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
        method, path = method_of(scope), route_template(scope)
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
        async def watched_receive():
            message = await receive()
            if message["type"] == "http.disconnect":
                record.disconnected = True
            return message

        async def watched_send(message):
            kind = message["type"]
            if kind == "http.response.start":
                record.status = message["status"]
            await send(message)
            if kind == "http.response.body" and not message.get("more_body"):
                _finish(record, record.status)  # the last byte is with the server: a streamed reply is timed to here

        try:
            await self.app(scope, watched_receive, watched_send)
            _finish(record, record.status)  # returned without sending the last byte (a stream cut short, or no reply)
        except asyncio.CancelledError:
            _finish(record, CLIENT_GONE)  # the server cancelled the request: the client left
            raise
        except BaseException as error:
            _finish(record, 500, type(error).__name__)  # only the exception's class name, never its message
            raise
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
