"""Keeps private data out of every log line, whoever wrote the line.

Logs leave this machine and are kept (docs/ops/LOGS.md), so nothing that names a student or opens their things may
reach them: ids, emails, search words, private links, tokens, or the text of an error (a database, parser or model
error can quote what the student typed). install() runs at startup and does four things:

  * an exception is written as its class, a few safe fields (describe_error) and its frames. Never its message.
  * ids, emails, web addresses and credentials are replaced in the finished line. This is the backstop: new code
    should log a count, a status or a route template and never rely on it (tests/test_log_privacy.py checks).
  * the loggers that write raw addresses are off: uvicorn's access log (services/request_watch.py logs each request by
    its route template instead) and the info lines of the HTTP and Stripe clients (each database query's address).
  * an exception nothing caught, also in a background thread, goes through the same filter instead of raw to stderr.
"""
import logging
import re
import sys
import threading
import traceback
from collections.abc import Mapping

REDACTED = "[redacted]"
MAX_FRAMES = 50
_UUID = r"[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}"
_PATTERNS = [
    # Order matters: whole addresses go first, so no part of one is left behind.
    (re.compile(r"(?i)\b([a-z][a-z0-9+.-]{1,15}://)(?:[^\s/@\"'<>]{1,300}@)?([a-z0-9.\[\]:-]{1,255})[/?#][^\s\"'<>]*"), r"\1\2/" + REDACTED),
    (re.compile(r"(?i)/calendar-feed/(?!\{token\})[^\s\"'<>]+"), "/calendar-feed/" + REDACTED),
    (re.compile(r"(/[^\s?\"'<>]{0,500})\?[^\s\"'<>]+"), r"\1?" + REDACTED),
    (re.compile(r"\b\d{1,8}~[A-Za-z0-9]{16,}\b"), REDACTED),  # a Canvas access token
    (re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._~+/=-]{8,}"), r"\1" + REDACTED),
    (re.compile(r"(?i)\b((?:access_|refresh_|id_)?token|api_?key|password|secret|signature)=[^&\s]+"), r"\1=" + REDACTED),
    (re.compile(r"\beyJ[\w-]{5,}\.[\w-]+(?:\.[\w-]*)?"), REDACTED),  # a signed token (JWT)
    (re.compile(r"\b(?:sk|pk|rk|whsec|gsk|xox[a-z]|sb_secret|gh[a-z])[-_][A-Za-z0-9_-]{12,}"), REDACTED),
    (re.compile(r"\b(?:cus|sub|cs|si|pi|pm|in|ch|seti)_[A-Za-z0-9_]{8,}"), "[billing-id]"),
    (re.compile(r"[\w.+%-]{1,64}(?:@|%40)[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}"), "[email]"),
    (re.compile(_UUID + r"(?:\.[0-9a-fA-F]{8,})?(?:\.ics)?"), "[id]"),
    (re.compile(r"\b[0-9a-fA-F]{32,}\b"), "[id]"),
    (re.compile(r"\b(?!127\.|0\.0\.0\.0)(?:\d{1,3}\.){3}\d{1,3}\b"), "[ip]"),
    (re.compile(r"(?<![\w:])(?:[0-9a-fA-F]{1,4}:){4,7}[0-9a-fA-F]{0,4}|(?<![\w:])(?:[0-9a-fA-F]{1,4}:){1,6}:(?:[0-9a-fA-F]{1,4}:?){1,6}"), "[ip]"),
]
# These write a full address at INFO for every call: httpx each database query (its filters hold ids and search words),
# stripe each request, urllib3 each retry (at WARNING).
_QUIET = {"httpx": logging.WARNING, "httpcore": logging.WARNING, "stripe": logging.WARNING, "urllib3": logging.ERROR}
_known = set()
_lock = threading.Lock()


def register_secret(value: str) -> None:
    if value and len(value) >= 8:
        with _lock:
            if len(_known) > 10_000:
                _known.clear()
            _known.add(value)


def forget_secret(value: str) -> None:
    with _lock:
        _known.discard(value)


def scrub(text: str) -> str:
    if not text:
        return text
    with _lock:
        known = list(_known)
    for secret in known:
        if secret in text:
            text = text.replace(secret, REDACTED)
    for pattern, replacement in _PATTERNS:
        text = pattern.sub(replacement, text)
    return text


def describe_error(error: BaseException) -> str:
    """An exception as a log line may show it: its class and the fields that say what went wrong without quoting any
    data. The message is left out: "duplicate key (email)=(...)" and "Expecting value: <what the student typed>" are
    ordinary messages."""
    parts = [type(error).__name__]
    status = getattr(error, "status_code", None) or getattr(error, "http_status", None)
    if isinstance(status, int):
        parts.append(f"status={status}")
    if isinstance(error, OSError) and isinstance(error.errno, int):
        parts.append(f"errno={error.errno}")
    # code: PostgREST and Postgres ("PGRST205", "23505"), Stripe and OpenAI ("resource_missing"). type: Anthropic.
    for name in ("code", "type"):
        value = getattr(error, name, None)
        if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9]{1,12}|[a-z]{1,20}(?:_[a-z]{1,20}){1,5}", value):
            parts.append(f"{name}={value}")
    # The name in the code that is missing ('NoneType' has no attribute <name>), never a value.
    if isinstance(error, (AttributeError, NameError, ImportError)):
        value = getattr(error, "name", None)
        if isinstance(value, str) and re.fullmatch(r"[A-Za-z_][\w.]{0,60}", value):
            parts.append(f"name={value}")
    return " ".join(parts)


def format_error(error: BaseException) -> str:
    """The traceback, causes included, with describe_error in place of every message: files, lines, functions and
    source lines are our own code."""
    lines, seen, pending = [], set(), [error]
    while pending:
        current = pending.pop()
        if id(current) in seen:
            continue
        seen.add(id(current))
        block = ["Traceback (most recent call last):"]
        for frame in traceback.extract_tb(current.__traceback__)[-MAX_FRAMES:]:
            block.append(f'  File "{frame.filename}", line {frame.lineno}, in {frame.name}')
            if frame.line:
                block.append(f"    {frame.line}")
        block.append(describe_error(current))
        lines = block + (["", "The above led to:", ""] + lines if lines else [])
        if isinstance(current, BaseExceptionGroup):
            pending.extend(current.exceptions)
        cause = current.__cause__ or (None if current.__suppress_context__ else current.__context__)
        if cause is not None:
            pending.append(cause)
    return "\n".join(lines)


def _safe_value(value):
    return describe_error(value) if isinstance(value, BaseException) else value


class ScrubFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if record.name == "uvicorn.access":
            return False  # the raw address of every request, whoever turned this log back on
        try:
            if isinstance(record.args, tuple):
                record.args = tuple(_safe_value(arg) for arg in record.args)
            elif isinstance(record.args, Mapping):
                record.args = {key: _safe_value(value) for key, value in record.args.items()}
            message = str(_safe_value(record.msg)) if not record.args else record.getMessage()
        except Exception:
            # logging would print the raw arguments to stderr when it can't format a line.
            message = f"A log line could not be formatted ({record.module}:{record.lineno})"
        if record.name.startswith("uvicorn") and '"WebSocket ' in message:
            message = "WebSocket request (nothing here serves one; its address is not logged)"
        if record.name == "asyncio" and record.levelno >= logging.WARNING:
            # Its lines hold repr()s of the task and its error. The traceback, when there is one, is written below.
            known = re.match(r"(?:Task|Future) (?:exception was never retrieved|was destroyed but it is pending!)", message)
            message = known.group(0) if known else "An asyncio callback failed"
        if record.name == "py.warnings":
            # "file:line: SomeWarning: text": the text can quote a value (Pydantic's does).
            where = re.match(r"\S{1,300}:\d+: \w+(?=:)", message)
            message = where.group(0) if where else "A Python warning"
        if record.name == "slowapi" and isinstance(record.args, tuple) and len(record.args) == 3:
            # Its line names the caller's address and the raw path. The 429's own "Request failed" line has the route.
            message = f"Rate limit reached ({record.args[0]})"
        record.msg, record.args = scrub(message), None
        if record.exc_info:
            if record.exc_info[1] is not None:
                record.exc_text = scrub(format_error(record.exc_info[1]))
            record.exc_info = None
        if record.stack_info:
            record.stack_info = scrub(record.stack_info)
        return True


def _install_hooks() -> None:
    """Python prints an exception nothing caught straight to stderr, message included. Log it instead."""
    logger = logging.getLogger("uncaught")

    def uncaught(kind, error, trace):
        if issubclass(kind, KeyboardInterrupt):
            return sys.__excepthook__(kind, error, trace)
        logger.critical("Uncaught error", exc_info=(kind, error, trace))

    def in_thread(args):
        if args.exc_type is not SystemExit:
            logger.error("Uncaught error in a background thread", exc_info=(args.exc_type, args.exc_value, args.exc_traceback))

    def unraisable(args):
        logger.error("Error while an object was being cleaned up", exc_info=(args.exc_type, args.exc_value, args.exc_traceback))

    sys.excepthook, threading.excepthook, sys.unraisablehook = uncaught, in_thread, unraisable


def install() -> None:
    """Attach the filter to every existing handler (root and uvicorn) and quiet the loggers that write addresses."""
    scrubber = ScrubFilter()
    for name in ("", "uvicorn", "uvicorn.error", "uvicorn.access", "fastapi"):
        logger = logging.getLogger(name)
        for target in (*logger.handlers, logger):
            if not any(isinstance(f, ScrubFilter) for f in target.filters):
                target.addFilter(scrubber)
    for name, level in _QUIET.items():
        logging.getLogger(name).setLevel(level)
    logging.captureWarnings(True)  # else Python writes them raw to stderr
    _install_hooks()
