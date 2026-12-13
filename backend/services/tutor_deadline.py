"""A hard cap on every Tutor request (O1, Jude 2026-12-09: "nothing can hang forever").

Applies to POST /chat and every /tutor/* route. When one passes the cap (60 s, TUTOR_REQUEST_CAP_SECONDS) the
student gets a clean 504 JSON error with the request id (and CORS headers: this middleware sits inside CORSMiddleware),
and everything the request held is released:

  * the student's Tutor session goes back to idle (the claimed turn is failed with a clear detail), so the next message
    isn't refused as "already working";
  * services.tutor_status's per-request steps are ended;
  * usage is only ever charged after success (routers/chat.record), and a late finish no longer charges.

A sync route's worker thread cannot be killed. It keeps running, but the deadline is shared with it through a
ContextVar (the threadpool copies the context): routers/chat checks it before saving a reply or charging a use, so a
late finish writes nothing and never overwrites the failed turn. The stack of the stuck work is logged (frames only).
"""
import asyncio
import contextvars
import logging
import os
import threading
import time
from typing import Optional

from fastapi.responses import JSONResponse

from services import request_watch

logger = logging.getLogger("tutor_deadline")

DETAIL = "Cordia took too long to answer. Please try again."
DEFAULT_CAP_SECONDS = 60.0
DEFAULT_BUILD_CAP_SECONDS = 240.0  # a guide or practice build is a long model call by design
RELEASE_WAIT_SECONDS = 5.0


def cap_seconds() -> float:
    """Read on every request so a test (or an env change on restart) can set it small."""
    try:
        return float(os.environ.get("TUTOR_REQUEST_CAP_SECONDS") or DEFAULT_CAP_SECONDS)
    except ValueError:
        return DEFAULT_CAP_SECONDS


def build_cap_seconds() -> float:
    try:
        return float(os.environ.get("TUTOR_BUILD_CAP_SECONDS") or DEFAULT_BUILD_CAP_SECONDS)
    except ValueError:
        return DEFAULT_BUILD_CAP_SECONDS


def capped(path: str) -> bool:
    return path == "/chat" or path.startswith("/tutor/")


class DeadlineExpired(Exception):
    """Raised inside late work so it stops before it writes anything."""


class Deadline:
    def __init__(self):
        self.expired = threading.Event()
        self.lock = threading.Lock()
        self.turn: Optional[tuple] = None  # (user_id, claimed turn)
        self.status_key: Optional[tuple] = None  # (user_id, session_id)
        self.released = False
        self.cap = cap_seconds()
        self.started = time.monotonic()


_current: "contextvars.ContextVar[Optional[Deadline]]" = contextvars.ContextVar("tutor_deadline", default=None)


def current() -> Optional[Deadline]:
    """This request's deadline (None outside a capped request)."""
    return _current.get()


def expire_if_passed(deadline: Deadline) -> bool:
    """For a response that has already started (POST /chat streaming, services/tutor_stream), which this middleware can no
    longer answer with a 504: True once, the moment the cap has passed (checked again under the lock, as the middleware
    does, so a crisis exempted at the last instant is never cut off); late work then writes nothing."""
    if deadline.expired.is_set() or deadline.cap - (time.monotonic() - deadline.started) > 0:
        return False
    with deadline.lock:
        if deadline.expired.is_set() or deadline.cap - (time.monotonic() - deadline.started) > 0:
            return False
        deadline.expired.set()
    logger.error("Tutor stream passed the %.0fs cap: answering 504 in the stream", deadline.cap)
    return True


def expired() -> bool:
    deadline = _current.get()
    return bool(deadline and deadline.expired.is_set())


def raise_if_expired() -> None:
    if expired():
        raise DeadlineExpired()


def allow_build() -> None:
    """A guide or practice build starts: this request may run up to the build cap (TUTOR_BUILD_CAP_SECONDS)."""
    deadline = _current.get()
    if deadline:
        deadline.cap = max(deadline.cap, build_cap_seconds())


def exempt() -> None:
    """A crisis message is never answered with a 504: its reply is the 988 text, and the work around it is bounded
    separately (routers/chat._crisis_bounded)."""
    deadline = _current.get()
    if deadline:
        with deadline.lock:  # the middleware re-checks the cap under this lock before it sets the deadline
            deadline.cap = float("inf")


def note_status(user_id: str, session_id: Optional[str]) -> None:
    deadline = _current.get()
    if deadline and session_id:
        deadline.status_key = (user_id, session_id)


def note_turn(user_id: str, turn: Optional[dict]) -> None:
    """The request claimed a turn. If the deadline already passed while it was claiming, release it right now."""
    deadline = _current.get()
    if deadline is None or not turn:
        return
    deadline.turn = (user_id, turn)
    if deadline.expired.is_set():
        release(deadline)
        raise DeadlineExpired()


def release(deadline: Deadline) -> None:
    """Once: fail the claimed turn (the session goes idle) and end the request's status steps."""
    with deadline.lock:
        if deadline.released and deadline.turn is None:
            return
        turn, deadline.turn = deadline.turn, None
        deadline.released = True
        key = deadline.status_key
    if turn:
        try:
            from services.tutor_sessions import fail_tutor_turn
            fail_tutor_turn(turn[0], turn[1], DETAIL)
        except Exception:
            logger.exception("Tutor turn could not be released after the deadline")
    if key:
        try:
            from services import tutor_status
            tutor_status.release(*key)
        except Exception:
            logger.exception("Tutor status could not be released after the deadline")


class TutorDeadlineMiddleware:
    """Pure ASGI. Runs the app as a task; if it has not answered by the cap, answers 504 itself."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("method") == "OPTIONS" or not capped(scope.get("path", "")):
            await self.app(scope, receive, send)
            return
        deadline = Deadline()
        token = _current.set(deadline)
        started = False

        async def guarded_send(message):
            nonlocal started
            if deadline.expired.is_set() and not started:
                return  # late: the student already has the 504 (a started stream sends its own, services/tutor_stream)
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            task = asyncio.ensure_future(self.app(scope, receive, guarded_send))
        finally:
            _current.reset(token)  # the task has its own copy of the context
        # The cap can be raised while the request runs (allow_build, exempt): look again in short slices, and once
        # more under the lock the moment it looks passed, so a crisis exempted at the last instant is never cut off.
        while True:
            if task.done():
                task.result()
                return
            remaining = deadline.cap - (time.monotonic() - deadline.started)
            if remaining <= 0:
                with deadline.lock:
                    if deadline.cap - (time.monotonic() - deadline.started) <= 0:
                        if not started:
                            deadline.expired.set()
                        break
                continue
            done, _ = await asyncio.wait({task}, timeout=min(remaining, 0.2))
            if done:
                task.result()
                return
        cap = deadline.cap
        if started:  # the answer is already flowing: let it finish
            await task
            return
        record = request_watch.current_record()
        request_id = (scope.get("state") or {}).get("request_id") or (record.request_id if record else "-")
        logger.error("Tutor request passed the %.0fs cap request_id=%s method=%s path=%s: answering 504\n%s", cap,
                     request_id, scope.get("method"), request_watch.safe(scope.get("path", "")),
                     "\n".join(request_watch.stack_lines(record)) if record else "  (no stack)")
        # Release off the event loop and off the (possibly exhausted) threadpool: a plain thread, waited on briefly.
        releaser = threading.Thread(target=release, args=(deadline,), name="tutor-release", daemon=True)
        releaser.start()
        waited = time.monotonic()
        while releaser.is_alive() and time.monotonic() - waited < RELEASE_WAIT_SECONDS:
            await asyncio.sleep(0.01)
        task.add_done_callback(lambda t: t.cancelled() or t.exception())  # a late failure is not an unhandled error
        task.cancel()  # an async route stops; a sync route's thread can only be told (deadline) and will stop writing
        response = JSONResponse(status_code=504, content={"detail": DETAIL},
                                headers={"X-Request-ID": request_id, "Cache-Control": "no-store"})
        await response(scope, receive, send)
