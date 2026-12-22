"""A student's monthly AI budget: what their AI calls cost against what their plan can carry.

Prices, caps and running totals live in the database (supabase/migrations/*_ai_budget.sql), where a trigger prices every
usage_events row, so changing a cap or a price needs no deploy. This module decides how one request runs:

  full   the normal models
  saver  past the plan's cap: every model call uses the light model, and the cloud voice gives way to the browser's
  stop   past the plan's stop line: a 402 with the reset date, before any model is called

entitlements.require() and reserve() call start() for every feature that spends on AI, so a route needs nothing of its
own. The student's messages are screened for a crisis before those are called, and the crisis check itself is never
looked up here (EXEMPT), so no budget state, and no failure to read one, can touch a crisis reply.

If the budget can't be read the request runs in saver mode: never blocked, never at full cost. Before the migration is
applied everything runs as it did.
"""

import contextlib
import logging
import threading
import time
import uuid
from contextvars import ContextVar
from typing import Optional

logger = logging.getLogger(__name__)

FULL, SAVER, STOP = "full", "saver", "stop"
EXEMPT = {"tutor_crisis_check"}

# What one use may cost, in millionths of a dollar, held while it runs so requests in parallel can't all start under the
# same last cent: (normal models, light models). Set above the usual measured cost. A feature not listed calls no model.
ESTIMATES = {
    "guide": (60_000, 4_000),
    "practice": (60_000, 4_000),
    "nclex": (120_000, 8_000),
    "ai_quiz": (4_000, 4_000),
    "tutor": (2_000, 2_000),
    "learn_my_way": (1_000, 1_000),
    "light": (15_000, 1_000),
}
# Guides grow with their source (one call per 8,000 characters): this much more per character.
PER_CHAR = {"guide": (4, 0.2), "practice": (1, 0.05)}
# Each page or picture a vision model reads.
PER_IMAGE = (20_000, 1_000)
VOICE_PER_CHAR = 40  # ElevenLabs, $0.04 per 1,000 characters

STATUS_SECONDS = 60
MISSING_SECONDS = 600


class _Scope:
    """One request (or one background job): the way it runs and what it holds. Shared by the threads it starts."""

    def __init__(self):
        self.mode: Optional[str] = None
        self.keys: list = []
        self.ended = False


_scope: ContextVar[Optional[_Scope]] = ContextVar("ai_budget_scope", default=None)
_exempt: ContextVar[bool] = ContextVar("ai_budget_exempt", default=False)
_status: dict = {}  # user id -> (mode, tier, read at)
_status_lock = threading.Lock()
_missing_until = 0.0


def _rpc(name: str, params: dict):
    """The function's answer; None when the migration isn't applied (asked again every 10 minutes)."""
    global _missing_until
    from database import get_supabase
    from services.entitlements import function_missing
    if time.monotonic() < _missing_until:
        return None
    try:
        return get_supabase().rpc(name, params).execute().data
    except Exception as error:
        if function_missing(error):
            _missing_until = time.monotonic() + MISSING_SECONDS
            logger.warning("the AI budget functions are not in the database yet; nothing is capped")
            return None
        raise


def _estimate(feature: str, chars: int, images: int = 0) -> Optional[tuple]:
    if feature == "voice_characters":
        return chars * VOICE_PER_CHAR, chars * VOICE_PER_CHAR
    if feature not in ESTIMATES:
        return None
    full, saver = ESTIMATES[feature]
    more_full, more_saver = PER_CHAR.get(feature, (0, 0))
    return int(full + chars * more_full + images * PER_IMAGE[0]), int(saver + chars * more_saver + images * PER_IMAGE[1])


def budget_tier(row: Optional[dict], tier: str) -> str:
    """The budget a subscription row gets: its tier, or 'trial' while nothing has been paid yet."""
    return "trial" if tier != "free" and (row or {}).get("status") == "trialing" else tier


def start(user_id: str, tier: str, feature: str, chars: int = 0, images: int = 0) -> str:
    """Before a feature's AI call: how it runs, with its estimated cost held until the request ends. Raises the 402
    past the stop line. tier: from budget_tier()."""
    estimate = _estimate(feature, max(0, int(chars)), images)
    if estimate is None or _exempt.get():
        return FULL
    current_scope = _scope.get()
    key = uuid.uuid4().hex
    if current_scope is not None:
        current_scope.keys.append(key)  # before the call, so a hold whose answer is lost is still given back
    try:
        answer = _rpc("ai_budget_start", {"p_user_id": user_id, "p_tier": tier, "p_key": key,
                                          "p_full": estimate[0], "p_saver": estimate[1]})
        mode = FULL if answer is None else answer["mode"]
        if mode not in (FULL, SAVER, STOP):
            raise ValueError("unexpected mode")
    except Exception as error:
        logger.warning("the AI budget could not be read (%s); using the light models", type(error).__name__)
        answer, mode = None, SAVER
    if mode == STOP:
        from services.entitlements import BudgetReached
        raise BudgetReached(tier)
    if current_scope is not None:
        current_scope.mode = mode
    if answer and (current_scope is None or current_scope.ended):  # nothing will release it later (a script, a request already answered)
        _finish([key])
    return mode


def status(user_id: str, tier: str) -> str:
    """Where the student stands now, holding nothing."""
    try:
        return _rpc("ai_budget_status", {"p_user_id": user_id, "p_tier": tier}) or FULL
    except Exception as error:
        logger.warning("the AI budget status could not be read (%s)", type(error).__name__)
        return SAVER


def exempt() -> None:
    """The rest of this request is a crisis reply (its text spoken aloud): never capped."""
    _exempt.set(True)


def current() -> str:
    """How this request runs, as start() decided."""
    decided = _scope.get()
    return (decided.mode if decided else None) or FULL


def _standing(user_id: str) -> tuple:
    """(status(), tier), remembered for a minute, for model calls no plan limit counts (titles, status lines, warm-ups)."""
    now = time.monotonic()
    with _status_lock:
        known = _status.get(user_id)
        if known and now - known[2] < STATUS_SECONDS:
            return known[:2]
    from services import entitlements
    tier = "free"
    try:
        if user_id in entitlements._unlimited_ids():
            mode = FULL
        else:
            row = entitlements.subscription_row(user_id)
            tier = budget_tier(row, entitlements.tier_for(row))
            mode = status(user_id, tier)
    except Exception as error:
        logger.warning("the AI budget standing could not be read (%s)", type(error).__name__)
        mode = SAVER
    with _status_lock:
        if len(_status) > 5000:
            _status.clear()
        _status[user_id] = (mode, tier, now)
    return mode, tier


def light_only(feature: str, user_id: Optional[str]) -> bool:
    """Whether this model call must use the light model (services.llm_calls asks before every call). A call no plan
    limit counted, for a student past the stop line, gets the same 402: its caller treats it as a failed call."""
    if feature in EXEMPT or _exempt.get():
        return False
    decided = _scope.get()
    mode = decided.mode if decided else None
    if mode is None:
        if not user_id:
            return False
        mode, tier = _standing(user_id)
        if mode == STOP:
            from services.entitlements import BudgetReached
            raise BudgetReached(tier)
    return mode != FULL


def _finish(keys: list) -> None:
    for key in keys:
        try:
            _rpc("ai_budget_finish", {"p_key": key})
        except Exception as error:  # the hold runs out by itself after 20 minutes
            logger.warning("an AI budget hold was not released (%s)", type(error).__name__)


@contextlib.contextmanager
def scope():
    """One request or job: what start() decides inside applies until it ends, and its holds end with it."""
    opened = _Scope()
    token = _scope.set(opened)
    try:
        yield opened
    finally:
        _scope.reset(token)
        opened.ended = True
        _finish(opened.keys)


class BudgetMiddleware:
    """Pure ASGI: opens a scope for each request. The holds are released off the event loop, after the answer is sent."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, asgi_scope, receive, send):
        if asgi_scope["type"] != "http":
            await self.app(asgi_scope, receive, send)
            return
        opened = _Scope()
        token = _scope.set(opened)
        try:
            await self.app(asgi_scope, receive, send)
        finally:
            _scope.reset(token)
            opened.ended = True
            if opened.keys:
                threading.Thread(target=_finish, args=(opened.keys,), daemon=True).start()
