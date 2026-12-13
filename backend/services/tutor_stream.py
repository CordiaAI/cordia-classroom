"""The Tutor's answer as it is written (POST /chat/stream): the agent's text pieces, sent to the student while the model
writes them. A ContextVar holds the request's sink, so only a turn that asked to stream sends anything; every other
call (POST /chat, the extension, a guide build) has no sink and nothing here runs.

What is sent is a preview. The reply the turn returns (and saves) is the one the student keeps: the web app swaps the
preview for it when the turn ends, so a check that changes our own text after the model (routers/chat) still wins.
Only the agent's own steps stream (llm_calls.agent_call, feature "tutor_agent"): never a match check or a build.
"""
from __future__ import annotations

import json
import logging
import queue
import threading
import time
from contextvars import ContextVar, copy_context
from typing import Callable, Optional

from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder
from fastapi.responses import StreamingResponse

from services import tutor_deadline

logger = logging.getLogger(__name__)

STREAMED_FEATURES = {"tutor_agent"}

_sink: ContextVar[Optional[Callable[[dict], None]]] = ContextVar("tutor_stream_sink", default=None)


def attach(sink: Callable[[dict], None]):
    """Send this context's events to `sink` (called from the turn's worker thread). Returns the reset token."""
    return _sink.set(sink)


def detach(token) -> None:
    _sink.reset(token)


def streaming(feature: str) -> bool:
    return feature in STREAMED_FEATURES and _sink.get() is not None


def delta(text: str) -> None:
    """A piece of the answer the model is writing now."""
    sink = _sink.get()
    if sink and text:
        sink({"event": "delta", "text": text})


def reset() -> None:
    """The step that was writing turned to a tool: what it wrote so far is not the answer (the next step writes it)."""
    sink = _sink.get()
    if sink:
        sink({"event": "reset"})


# ---- POST /chat with Accept: text/event-stream ----

PING_SECONDS = 10.0  # a comment line while tools run, so no proxy between here and the browser closes a quiet stream
WAIT_SLICE_SECONDS = 0.2  # how often the stream looks at the turn's deadline (its cap can rise: a build, a crisis reply)


def wants_stream(accept: str) -> bool:
    return "text/event-stream" in (accept or "")


def _event(name: str, data: dict) -> str:
    return f"event: {name}\ndata: {json.dumps(data, ensure_ascii=False, default=str)}\n\n"


def response(run: Callable[[], object], request_id: str = "") -> StreamingResponse:
    """The turn `run` (the same function POST /chat runs, crisis screen first) in its own thread, its text sent as
    `delta`/`reset` events while it runs and its reply as one `done` event ({"status": 200, "body": the ChatResponse}).
    A refusal (an HTTPException: a limit, a stale chat) is an `error` event with the status and body POST /chat would have
    sent. The 60 s cap (services/tutor_deadline) is kept here: once this response has started, the middleware can no longer
    answer 504, so past the cap this sends the same 504 itself, releases the turn, and the late thread writes nothing."""
    events: queue.Queue = queue.Queue()
    deadline = tutor_deadline.current()
    context = copy_context()

    def work():
        token = attach(events.put)
        try:
            reply = run()
            events.put({"event": "done", "status": 200, "body": jsonable_encoder(reply)})
        except HTTPException as error:
            events.put({"event": "error", "status": error.status_code, "body": {"detail": error.detail}})
        except Exception:
            logger.error("Tutor stream turn failed request_id=%s", request_id, exc_info=True)
            events.put({"event": "error", "status": 500, "body": {"detail": "Unexpected server error"}})
        finally:
            detach(token)

    def stream():
        threading.Thread(target=context.run, args=(work,), name="tutor-stream", daemon=True).start()
        quiet_since = time.monotonic()
        while True:
            if deadline is not None and tutor_deadline.expire_if_passed(deadline):
                threading.Thread(target=tutor_deadline.release, args=(deadline,), name="tutor-release", daemon=True).start()
                yield _event("error", {"status": 504, "body": {"detail": tutor_deadline.DETAIL}})
                return
            try:
                item = events.get(timeout=WAIT_SLICE_SECONDS)
            except queue.Empty:
                if time.monotonic() - quiet_since >= PING_SECONDS:
                    quiet_since = time.monotonic()
                    yield ": ping\n\n"
                continue
            quiet_since = time.monotonic()
            name = item.pop("event")
            yield _event(name, item)
            if name in {"done", "error"}:
                return

    return StreamingResponse(stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})
