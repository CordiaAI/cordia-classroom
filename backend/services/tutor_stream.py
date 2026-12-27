"""The Tutor's answer as it is written (roadmap TU1): POST /chat with Accept: text/event-stream.

Off unless TUTOR_STREAMING is set: "all" for everyone, or a comma-separated list of user ids to try it on a few accounts.
Off, POST /chat answers exactly as it always has.

What is sent early is a preview of the agent's own text. The reply the turn returns and saves is the one the student
keeps: it comes last, in one `done` event, and the web app swaps the preview for it.

Nothing is sent before the first words of an answer: until then the request waits, and a turn that ends without any (the
crisis reply, a limit, a pressed button, a build, a short answer, the 60 s cap) is answered with the same plain JSON and
status as without streaming. The crisis screen (routers/chat._chat) comes before the first model step, so no word can
be sent ahead of it, and its reply never travels in a stream.

A reply about a crisis that the MODEL writes (the screen let the message through) is kept whole too:
  * a message with one of the screen's soft phrases is never streamed;
  * the first LEAD_CHARS are read before anything is sent: a lifeline in them, and the answer is not streamed;
  * one that comes later sends `whole`: no Stop from there, a Stop already pressed is dropped, and the rest arrives at once.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import queue
import re
import threading
import time
from contextvars import ContextVar, copy_context
from typing import Callable, Optional

from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder
from fastapi.responses import StreamingResponse

from services import ai_budget, request_watch, tutor_deadline

logger = logging.getLogger(__name__)

STREAMED_FEATURES = {"tutor_agent"}  # the agent's own steps: never a match check, a build or a side call
LEAD_CHARS = 240  # read before the first word is sent: about a third of a second of the model's writing
TICK_SECONDS = 0.04  # how often waiting text is sent: pieces that came in between go together
PING_SECONDS = 10.0  # a comment line while a tool runs, so nothing closes a quiet stream and the web can tell it is alive
# Words of a reply that points someone to help. Broad on purpose: a study answer that mentions one only arrives in one piece.
HELP_WORDS = re.compile(
    r"\b(?:988|911|999|112|(?<![\d.,])000|13 11 14|741[- ]?741|116[- ]?123|1-800-273)\b|lifeline|hotline|helpline|samaritans|crisis|suicid"
    r"|self[-\u2010\u2011 ]harm|counsel|emergenc|(?:hurt|harm|kill)(?:ing)? yourself|end(?:ing)? your life|\balone\b|on your own"
    r"|you trust|\btrusted\b|therap|psychiatr|psicólog|mental health|health cent|salud mental|your doctor|reach(?:ing)? out|talk to someone"
    r"|by yourself|your own life|warmline|psycholog|professional|línea|consejer|estás sol", re.IGNORECASE)


def enabled(user_id: str) -> bool:
    setting = os.getenv("TUTOR_STREAMING", "").strip()
    return setting.lower() == "all" or user_id in {part.strip() for part in setting.split(",") if part.strip()}


class Live:
    """One turn's answer on its way out. Written by the turn's thread, read by the response, stopped by POST /tutor/stop."""

    def __init__(self, key: tuple = ()):
        self.key = key  # (user_id, session_id)
        self.events: queue.Queue = queue.Queue()
        self.over = threading.Event()  # the turn has ended
        self.lock = threading.Lock()
        self.text = ""  # what the current model step has written
        self.sent = 0  # how much of it the student has been sent
        self.resets = 0  # how often the words on screen gave way to a new step's: Stop is for the ones it was pressed on
        self.running = False  # POST /tutor/stop can find it
        self.held = False  # nothing more of this turn is sent before its reply
        self.whole = False  # it points to help: never cut
        self.kept: Optional[str] = None  # what the student had when they pressed Stop
        self.closed = False  # too late for Stop: this text is the answer, or the action after it has begun

    def begin_step(self) -> None:
        """A new model step: what the last one wrote was not the answer."""
        with self.lock:
            if self.sent and self.kept is None:
                self.events.put(("reset", {}))
                self.resets += 1
            self.text, self.sent, self.closed = "", 0, False

    def write(self, piece: str) -> None:
        with self.lock:
            self.text += piece
            if not self.whole and HELP_WORDS.search(self.text, max(0, len(self.text) - len(piece) - 40)):
                self.whole = self.held = True
                self.kept = None
                if self.running:  # also when it opens a later step: the page then scrolls to it
                    self.events.put(("whole", {}))
            if self.held or self.kept is not None:
                return
            # Whole words only, so a word HELP_WORDS looks for is never half sent.
            end = max(self.text.rfind(" "), self.text.rfind("\n")) + 1
            if end <= self.sent or (not self.sent and len(self.text) < LEAD_CHARS):
                return
            if not self.running:  # only now: a turn refused before its first words (another tab's 409) never takes Stop from this one
                self.running = True
                with _running_lock:
                    _running[self.key] = self
            self.events.put(("delta", {"text": self.text[self.sent:end]}))
            self.sent = end

    def hold(self) -> None:
        with self.lock:
            self.held = True

    def stop(self, length: int, step: int = 0) -> bool:
        """Keep the first `length` characters the student was sent as the answer. False when there is nothing to stop."""
        with self.lock:
            if self.whole or self.closed or not self.sent or step != self.resets:
                return False
            if self.kept is None:
                self.kept = tidy(self.text[:min(self.sent, max(1, length))])
            return True

    def settle(self) -> Optional[str]:
        """The step is written: what the student kept, or None, and from here Stop answers that there is nothing to stop."""
        with self.lock:
            self.closed = self.kept is None
            return self.kept

    def reopen(self) -> None:
        with self.lock:
            self.closed = False


def tidy(text: str) -> str:
    """A cut answer without its half word, and with nothing left open that would change how it is drawn (a diagram that was
    never finished goes: it was not shown while it was written)."""
    cut = text[:max(text.rfind(" "), text.rfind("\n")) + 1].rstrip() or text.rstrip()
    if cut.count("```") % 2:
        opened = cut.rfind("```")
        cut = cut[:opened].rstrip() if cut.startswith("```mermaid", opened) and opened else f"{cut}\n```"
    if cut.rsplit("\n", 1)[-1].count("**") % 2:
        cut = f"{cut}**"
    return cut


_live: ContextVar[Optional[Live]] = ContextVar("tutor_stream_live", default=None)
_running: dict = {}  # (user_id, session_id) -> Live, on this machine
_running_lock = threading.Lock()


def current(feature: str) -> Optional[Live]:
    return _live.get() if feature in STREAMED_FEATURES else None


def forward(live: Live, event) -> None:
    """One event of Claude's stream."""
    if getattr(event, "type", "") == "content_block_delta" and getattr(event.delta, "type", "") == "text_delta":
        live.write(event.delta.text)


def hold() -> None:
    """The reply may be changed after the model wrote it (an action that could not be done): nothing more is sent early."""
    live = _live.get()
    if live:
        live.hold()


def stopped_text() -> Optional[str]:
    """What the student kept, when they pressed Stop during this turn. The model's step is always read to its end first, so
    its usage is counted as ever."""
    live = _live.get()
    return live.kept if live else None


def settle() -> Optional[str]:
    """stopped_text(), once a step is written; after a None, Stop comes too late (until reopen, or the next step)."""
    live = _live.get()
    return live.settle() if live else None


def reopen() -> None:
    """The step only looked something up: Stop works again while it reads."""
    live = _live.get()
    if live:
        live.reopen()


def machine() -> str:
    """This Fly machine. The stream names it, so that a Stop which reaches another one is passed on (routers/tutor)."""
    return os.getenv("FLY_MACHINE_ID", "")


def stop(user_id: str, session_id: str, length: int, step: int = 0) -> bool:
    with _running_lock:
        live = _running.get((user_id, session_id))
    return bool(live and live.stop(length, step))


def wanted(accept: str, user_id: str, session_id: Optional[str]) -> bool:
    return bool(session_id) and "text/event-stream" in (accept or "") and enabled(user_id)


def answer(run: Callable[[], object], user_id: str, session_id: str):
    """`run` (the turn, crisis screen first) in its own thread, which finishes and saves whether or not anyone is still
    listening. Returns run's reply, or raises its refusal, when it ended before any word was sent; otherwise the stream."""
    live = Live((user_id, session_id))
    context = copy_context()
    record = request_watch.current_record()

    def turn():
        _live.set(live)
        if record:
            record.threads.add(threading.get_ident())  # the slow and 504 log lines show where this thread is
        try:
            with ai_budget.scope():  # its own: the request's ends with the connection, the turn may not
                live.events.put(("done", run()))
        except BaseException as error:
            live.events.put(("failed", error))
        finally:
            live.over.set()
            if record:
                record.threads.discard(threading.get_ident())
            with _running_lock:
                if _running.get(live.key) is live:
                    del _running[live.key]

    try:
        threading.Thread(target=context.run, args=(turn,), name="tutor-stream", daemon=True).start()
    except RuntimeError:  # no thread to be had: answered whole, right here (a crisis message above all)
        logger.error("Tutor stream thread could not start: answering without streaming", exc_info=True)
        return run()
    first = live.events.get()
    if first[0] == "done":
        return first[1]
    if first[0] == "failed":
        raise first[1]
    return StreamingResponse(_events(live, first, tutor_deadline.current()), media_type="text/event-stream",
                             headers={"X-Accel-Buffering": "no"})


def _line(name: str, data: dict) -> str:
    return f"event: {name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _final(name: str, value) -> str:
    if name == "done":
        return _line("done", {"status": 200, "body": jsonable_encoder(value)})
    if isinstance(value, HTTPException):
        return _line("done", {"status": value.status_code, "body": jsonable_encoder({"detail": value.detail})})
    logger.error("Tutor stream turn failed (%s)", type(value).__name__, exc_info=value)
    return _line("done", {"status": 500, "body": {"detail": "Unexpected server error"}})


async def _events(live: Live, first: tuple, deadline):
    try:
        async for line in _lines(live, first, deadline):
            yield line
    finally:
        # The student's connection went first: the turn goes on and saves its answer, still within the cap.
        if deadline is not None and not live.over.is_set() and not deadline.expired.is_set():
            threading.Thread(target=_keep_cap, args=(live, deadline), name="tutor-cap", daemon=True).start()


def _keep_cap(live: Live, deadline) -> None:
    while not live.over.wait(0.5):
        if tutor_deadline.expire_if_passed(deadline):
            tutor_deadline.release(deadline)
            return


async def _lines(live: Live, first: tuple, deadline):
    waiting, quiet_since = first, time.monotonic()
    if machine():
        yield _line("machine", {"id": machine()})
    while True:
        text = ""
        while waiting:
            name, value = waiting
            if name == "delta":
                text += value["text"]
            else:
                if text:
                    yield _line("delta", {"text": text})
                    text = ""
                if name in {"done", "failed"}:
                    yield _final(name, value)
                    return
                yield _line(name, value)
            quiet_since = time.monotonic()
            waiting = _next(live)
        if text:
            yield _line("delta", {"text": text})
        # The middleware can't answer 504 once a response has started, so the cap is kept here.
        if deadline is not None and tutor_deadline.expire_if_passed(deadline):
            threading.Thread(target=tutor_deadline.release, args=(deadline,), name="tutor-release", daemon=True).start()
            yield _line("done", {"status": 504, "body": {"detail": tutor_deadline.DETAIL}})
            return
        if time.monotonic() - quiet_since >= PING_SECONDS:
            quiet_since = time.monotonic()
            yield ": ping\n\n"
        await asyncio.sleep(TICK_SECONDS)
        waiting = _next(live)


def _next(live: Live) -> Optional[tuple]:
    try:
        return live.events.get_nowait()
    except queue.Empty:
        return None
