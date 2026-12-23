"""Single source of truth for CordiaClassroom plans, limits and usage.

Tiers:        free, pro (Classroom Pro $4.99), weapon (Academic Weapon $9.99)
Entitlement:  Stripe -> webhook -> user_subscriptions -> tier_for()
Usage:        one usage_ledger row per successful AI action -> counts per month
Enforcement:  reserve() before the AI call (atomic, released on failure); older paths: require() before, record() after.
AI spend:     both also start the student's monthly AI budget for the request (services/ai_budget.py).

The published extension reads only `plan` ("classroom_plus" = paid, "free"), so that field
keeps its old meaning for every paid tier; `tier` says which paid tier it is.
"""

import json
import logging
import os
import time
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import HTTPException

from database import get_supabase
from services import ai_budget

logger = logging.getLogger(__name__)

PRO = "classroom_plus"  # the `plan` value every paid tier reports (extension compatibility)
TIERS = ("free", "pro", "weapon")
PAID_TIERS = ("pro", "weapon")
TIER_NAMES = {"free": "Free", "pro": "Classroom Pro", "weapon": "Academic Weapon"}
# user_subscriptions.plan value per paid tier. "pro" and "classroom_plus" are rows from the old
# single $9.99 plan, which had every feature, so they resolve to Academic Weapon.
STORED_PLAN = {"pro": "classroom_pro", "weapon": "academic_weapon"}
PLAN_TIER = {"classroom_pro": "pro", "academic_weapon": "weapon", "pro": "weapon", "classroom_plus": "weapon"}
ACTIVE_STATUSES = {"active", "trialing"}
# Stripe keeps a subscription past_due while it retries a failed payment, then cancels it
# (Dashboard > Billing > Revenue recovery). A paid tier lasts exactly as long as Stripe says.
PRO_STATUSES = ACTIVE_STATUSES | {"past_due"}
TRIAL_DAYS = 7
TRIAL_TIER = "weapon"  # the trial shows everything, then drops to Free (owner plan 2026-11-03)
# Cordia Assistant (assistant.cordiaai.io): included with Academic Weapon, or bought on its own from the Assistant
# (an active, past_due or trialing public.assistant_subscriptions row). The one rule both apps read is the SQL function
# public.has_cordia_assistant (supabase/migrations/20261221120000_assistant_entitlement.sql);
# assistant_included() below is the same rule in Python, kept equal by tests/test_assistant_entitlement.py.
ASSISTANT_TIER = "weapon"
ASSISTANT_ADDON_STATUSES = {"active", "trialing", "past_due"}  # past_due: Stripe is retrying a failed card, like Academic Weapon

# Monthly limits. "guide" is shared by every creation path: web create, extension,
# tutor-built guide and SmartNote -> guide (3 total, not 3 each).
LIMITS = {
    "free": {
        "guide": 3,
        "tutor": 10,
        "learn_my_way": 5,
        "practice": 1,
        "ai_quiz": 1,
        "nclex": 1,
        "retain_types": 1,
        "light": 30,
        # Lecture recording, counted in minutes of audio transcribed.
        "lecture_minute": 30,
        # Visuals (Claude), made and stored by the web app's /api/visual route.
        "visual": 10,
        # Tutor voice mode's cloud voice (POST /tutor/speak), counted in characters spoken. Free hears the
        # browser's own voice, which costs nothing.
        "voice_characters": 0,
    },
    # The study loop: cheap features stay generous, expensive ones are capped.
    "pro": {
        "guide": 15,
        "tutor": 300,
        "learn_my_way": 300,
        "practice": 15,
        "ai_quiz": 200,
        "nclex": 50,
        "retain_types": 300,
        "light": 500,
        "lecture_minute": 150,
        "visual": 10,
        "voice_characters": 150_000,
    },
    # Automation and the expensive features.
    "weapon": {
        "guide": 100,
        "tutor": 1000,
        "learn_my_way": 300,
        "practice": 75,
        "ai_quiz": 200,
        "nclex": 50,
        "retain_types": 300,
        "light": 500,
        "lecture_minute": 1200,
        "visual": 200,
        "voice_characters": 150_000,
    },
}
FEATURES = tuple(LIMITS["free"])

FEATURE_LABELS = {
    "guide": "study guides",
    "tutor": "tutor prompts",
    "learn_my_way": "Explain views",
    "practice": "practice sets",
    "ai_quiz": "AI quizzes",
    "nclex": "NCLEX sets",
    "retain_types": "Pro quiz sessions",
    "light": "AI reading actions",
    "lecture_minute": "recording minutes",
    "visual": "visuals",
    "voice_characters": "Tutor voice characters",
}
FEATURE_SINGULAR = {
    "guide": "study guide",
    "tutor": "tutor prompt",
    "learn_my_way": "Explain view",
    "practice": "practice set",
    "ai_quiz": "AI quiz",
    "nclex": "NCLEX set",
    "retain_types": "Pro quiz session",
    "light": "AI reading action",
    "lecture_minute": "recording minute",
    "visual": "visual",
    "voice_characters": "Tutor voice character",
}


# Features counted in an amount (characters spoken), not in uses: each use is one usage_events row whose
# prompt_tokens column holds the amount, under its own feature name. usage_ledger counts one row per use,
# so these never go there. feature -> usage_events feature.
MEASURED = {"voice_characters": "tutor_voice"}
MEASURED_PAGE = 1000  # PostgREST returns at most this many rows per request


def limit_message(feature: str, limit: int) -> str:
    if limit == 0:
        return f"{FEATURE_LABELS[feature][:1].upper()}{FEATURE_LABELS[feature][1:]} come with a paid plan."
    if limit == 1:
        return f"You've used your free {FEATURE_SINGULAR.get(feature, FEATURE_LABELS[feature])}."
    return f"You've used all {limit} {FEATURE_LABELS[feature]} this month."


def _now() -> datetime:
    return datetime.now(timezone.utc)


def current_month(now: Optional[datetime] = None) -> str:
    return (now or _now()).strftime("%Y-%m")


def next_reset(now: Optional[datetime] = None) -> str:
    now = now or _now()
    year, month = (now.year + 1, 1) if now.month == 12 else (now.year, now.month + 1)
    return datetime(year, month, 1, tzinfo=timezone.utc).isoformat()


def _ts(value) -> Optional[datetime]:
    if not value:
        return None
    if isinstance(value, datetime):
        return value
    return datetime.fromisoformat(str(value).replace("Z", "+00:00"))


def _unlimited_ids() -> set:
    return {v.strip() for v in os.getenv("UNLIMITED_USER_IDS", "").split(",") if v.strip()}


def subscription_row(user_id: str) -> Optional[dict]:
    rows = get_supabase().table("user_subscriptions").select("*").eq("user_id", user_id).execute()
    return rows.data[0] if rows.data else None


def tier_for(row: Optional[dict]) -> str:
    """'free', 'pro' or 'weapon'. Paid, promo, trial and manual grants all resolve here."""
    tier = PLAN_TIER.get((row or {}).get("plan"))
    if not tier or row.get("status") not in PRO_STATUSES:
        return "free"
    # A no-card trial ends at pro_trial_ends_at even if Stripe's end-of-trial webhook
    # is late or missed: never keep a paid tier past the trial end, and never charge.
    if row.get("status") == "trialing" and row.get("pro_trial_started_at"):
        trial_ends = _ts(row.get("pro_trial_ends_at"))
        if trial_ends and trial_ends <= _now():
            return "free"
    # A manual grant with an end date (a comped month) ends on it; one without stays on.
    if row.get("source") == "manual" and not row.get("stripe_subscription_id"):
        grant_ends = _ts(row.get("current_period_end"))
        if grant_ends and grant_ends <= _now():
            return "free"
    return tier


def plan_for(row: Optional[dict]) -> str:
    """'pro' for any paid tier, otherwise 'free'."""
    return "free" if tier_for(row) == "free" else "pro"


def assistant_included(row: Optional[dict], addon: Optional[dict] = None) -> bool:
    """True when the student has Cordia Assistant: Academic Weapon, or an active, past_due or trialing add-on row.
    Mirrors public.has_cordia_assistant; the backend reads the SQL function and uses this only as its fallback."""
    if tier_for(row) == ASSISTANT_TIER:
        return True
    status = (addon or {}).get("status")
    if status not in ASSISTANT_ADDON_STATUSES:
        return False
    # An add-on trial ends at trial_ends_at even if the Assistant's Stripe webhook is late.
    if status == "trialing":
        trial_ends = _ts((addon or {}).get("trial_ends_at"))
        if trial_ends and trial_ends <= _now():
            return False
    return True


_assistant_fn_missing_until = 0.0


def assistant_access(user_id: str, tier: str) -> dict:
    """{"included": bool, "via": "plan" | "addon" | None} for the plan screens. Asks the shared SQL function;
    until that migration is applied (or if the read fails) only Academic Weapon counts."""
    global _assistant_fn_missing_until
    included = tier == ASSISTANT_TIER
    if time.monotonic() >= _assistant_fn_missing_until:
        try:
            result = get_supabase().rpc("has_cordia_assistant", {"p_user_id": user_id}).execute()
            if isinstance(result.data, bool):
                included = result.data
        except Exception as error:
            # Before the migration is applied (or while the database is unreachable) ask again in 10 minutes,
            # so /billing/status isn't slowed by a failing call every time. Shows in `fly logs`; never the student's id.
            _assistant_fn_missing_until = time.monotonic() + 600
            logger.warning("has_cordia_assistant unavailable (%s); Academic Weapon only for 10 minutes", type(error).__name__)
    via = ("plan" if tier == ASSISTANT_TIER else "addon") if included else None
    return {"included": included, "via": via}


def measured_usage(user_id: str, feature: str, month: Optional[str] = None) -> int:
    """The amount of a measured feature (MEASURED) used this month: the sum of its usage_events rows.
    0 when usage_events can't be read, so a reading problem never blocks the student."""
    month = month or current_month()
    year, number = (int(part) for part in month.split("-"))
    start = datetime(year, number, 1, tzinfo=timezone.utc)
    end = datetime(year + 1, 1, 1, tzinfo=timezone.utc) if number == 12 else datetime(year, number + 1, 1, tzinfo=timezone.utc)
    total, offset = 0, 0
    try:
        while True:
            rows = (get_supabase().table("usage_events").select("prompt_tokens")
                    .eq("user_id", user_id).eq("feature", MEASURED[feature])
                    .gte("created_at", start.isoformat()).lt("created_at", end.isoformat())
                    .order("id").range(offset, offset + MEASURED_PAGE - 1).execute().data or [])
            total += sum(int(row.get("prompt_tokens") or 0) for row in rows)
            if len(rows) < MEASURED_PAGE:
                return total
            offset += MEASURED_PAGE
    except Exception as error:
        # Shows in `fly logs`. Only the feature and the kind of error: never the student's id or anything they said.
        logger.warning("usage_events could not be read for %s (%s); counting the %s used so far", MEASURED[feature], type(error).__name__, total)
        return total


def usage_counts(user_id: str, month: Optional[str] = None, measured: bool = True) -> dict:
    """Uses per feature this month (usage_ledger), and the amount used of each measured feature
    (usage_events) unless measured is False."""
    result = get_supabase().rpc(
        "feature_usage_counts", {"p_user_id": user_id, "p_month": month or current_month()}
    ).execute()
    counts = {feature: 0 for feature in FEATURES}
    for item in result.data or []:
        if item.get("feature") in counts and item["feature"] not in MEASURED:
            counts[item["feature"]] = int(item.get("used") or 0)
    if measured:
        for feature in MEASURED:
            counts[feature] = measured_usage(user_id, feature, month)
    return counts


def _used(user_id: str, feature: str) -> int:
    if feature in MEASURED:
        return measured_usage(user_id, feature)
    return usage_counts(user_id, measured=False)[feature]


def entitlement(user_id: str) -> dict:
    """Everything the UI needs: plan, trial state, and per-feature remaining counts."""
    now = _now()
    row = subscription_row(user_id) or {}
    tier = tier_for(row)
    plan = "free" if tier == "free" else "pro"
    unlimited = user_id in _unlimited_ids()
    limits = LIMITS[tier]
    used = usage_counts(user_id)
    trial_started = _ts(row.get("pro_trial_started_at"))
    trial_ends = _ts(row.get("pro_trial_ends_at"))
    on_trial = plan == "pro" and row.get("status") == "trialing" and trial_started is not None
    return {
        "plan": PRO if plan == "pro" else "free",
        "tier": tier,
        "tier_name": TIER_NAMES[tier],
        "status": row.get("status") or "none",
        "source": row.get("source") or ("stripe" if row else None),
        "billing_interval": None if on_trial else row.get("billing_interval"),
        "period_end": row.get("current_period_end"),
        "cancel_at_period_end": bool(row.get("cancel_at_period_end")) and not on_trial,
        "past_due": row.get("status") == "past_due",
        "on_trial": on_trial,
        "trial_ends_at": trial_ends.isoformat() if trial_ends else None,
        "trial_available": plan == "free" and trial_started is None,
        "trial_ended_prompt": bool(
            plan == "free" and trial_ends and trial_ends <= now and not row.get("trial_end_prompted_at")
        ),
        "unlimited": unlimited,
        "assistant": assistant_access(user_id, tier),
        "resets_at": next_reset(now),
        # full, saver (lighter models until the reset) or stop (AI paused until the reset): the app's AI limit notice.
        "ai_budget": ai_budget.FULL if unlimited else ai_budget.status(user_id, ai_budget.budget_tier(row, tier)),
        "features": {
            feature: {
                "used": used[feature],
                "limit": limits[feature],
                "remaining": max(0, limits[feature] - used[feature]),
            }
            for feature in FEATURES
        },
    }


def upgrade_tier(tier: str, feature: str, limit: Optional[int] = None) -> Optional[str]:
    """The cheapest tier above `tier` that raises this feature's limit, or None at the top."""
    limit = LIMITS[tier][feature] if limit is None else limit
    higher = [t for t in TIERS[TIERS.index(tier) + 1:] if LIMITS[t][feature] > limit]
    return higher[0] if higher else None


class LimitReached(HTTPException):
    def __init__(self, feature: str, used: int, limit: int, tier: str):
        super().__init__(
            status_code=402,
            detail={
                "code": "limit_reached",
                "feature": feature,
                "label": FEATURE_LABELS[feature],
                "used": used,
                "limit": limit,
                "plan": "free" if tier == "free" else PRO,
                "tier": tier,
                # The cheapest tier that raises this limit, or None at the top.
                "upgrade_tier": upgrade_tier(tier, feature, limit),
                "resets_at": next_reset(),
                "message": limit_message(feature, limit),
                "upgrade_url": "/settings?section=subscription",
            },
        )


class BudgetReached(LimitReached):
    """The month's AI budget is used up: the same 402 as a plan limit, so every client already handles it. The amount
    is Cordia's cost, never shown."""

    def __init__(self, tier: str):
        plan = "weapon" if tier == "trial" else tier
        HTTPException.__init__(self, status_code=402, detail={
            "code": "limit_reached",
            "feature": "ai_budget",
            "label": "AI",
            "plan": "free" if plan == "free" else PRO,
            "tier": plan,
            "upgrade_tier": {"free": "pro", "trial": "weapon", "pro": "weapon"}.get(tier),
            "resets_at": next_reset(),
            "message": "You've hit this month's AI limit.",
            "upgrade_url": "/settings?section=subscription",
        })


def remaining(user_id: str, feature: str) -> int:
    if user_id in _unlimited_ids():
        return 10**6
    tier = tier_for(subscription_row(user_id))
    return max(0, LIMITS[tier][feature] - _used(user_id, feature))


def require(user_id: str, feature: str, amount: int = 1, chars: int = 0, images: int = 0) -> None:
    """Raise a 402 before any AI spend if the user has nothing left for this feature. A measured feature
    (MEASURED) needs room for the whole amount about to be used. chars and images: the length of the source, and the
    pages or pictures a vision model reads, for the AI budget's estimate."""
    if feature not in FEATURES:
        raise ValueError(f"Unknown feature: {feature}")
    if user_id in _unlimited_ids():
        return
    row = subscription_row(user_id)
    tier = tier_for(row)
    used = _used(user_id, feature)
    limit = LIMITS[tier][feature]
    if used + (max(1, int(amount)) if feature in MEASURED else 1) > limit:
        raise LimitReached(feature, used, limit, tier)
    ai_budget.start(user_id, ai_budget.budget_tier(row, tier), feature, amount if feature in MEASURED else chars, images)


def record(user_id: str, feature: str, request_key: Optional[str] = None, amount: int = 1, model: str = "",
           usage_feature: str = "") -> None:
    """Charge one use after success. A repeated request_key is never charged twice. A measured feature
    is charged its amount as one usage_events row (prompt_tokens = amount, model = who served it); usage_feature: another
    name for that row, which then doesn't count toward the plan's limit."""
    if feature not in FEATURES:
        raise ValueError(f"Unknown feature: {feature}")
    if feature in MEASURED:
        get_supabase().table("usage_events").insert({
            "user_id": user_id, "feature": usage_feature or MEASURED[feature], "model": model or "unknown",
            "prompt_tokens": max(0, int(amount)), "completion_tokens": 0, "cached_tokens": 0,
        }).execute()
        return
    get_supabase().rpc(
        "record_feature_usage",
        {
            "p_user_id": user_id,
            "p_feature": feature,
            "p_month": current_month(),
            "p_request_key": (request_key or None) and f"{feature}:{request_key}"[:120],
        },
    ).execute()


def function_missing(error: Exception) -> bool:
    """True when the SQL function that was called isn't in the database yet (migration not applied)."""
    codes = ("PGRST202", "42883")
    if str(getattr(error, "code", "") or "") in codes:
        return True
    # postgrest's APIError carries the JSON body as its first argument; match its code field only, never free text
    for part in (*getattr(error, "args", ()), str(error)):
        if isinstance(part, dict) and str(part.get("code", "")) in codes:
            return True
        if isinstance(part, str) and part.lstrip().startswith("{"):
            try:
                parsed = json.loads(part)
            except ValueError:
                continue
            if isinstance(parsed, dict) and str(parsed.get("code", "")) in codes:
                return True
    return False


def reserve(user_id: str, feature: str, key: Optional[str] = None, chars: int = 0, images: int = 0) -> Optional[str]:
    """Charge one use BEFORE the AI call, atomically: the count and the insert happen under one lock in the
    database, so parallel requests can't all pass the check and overshoot the limit. Raises the plan's 402 when
    nothing is left. Returns the server-made key to hand to release() if the call fails (None: nothing to give
    back, for unlimited accounts and measured features). The key is made here, never taken from the client, so
    a repeated client request id can't turn a request into a free one.

    Until the migration with reserve_feature_usage is applied this falls back to require() then a charge under
    the same server key: the same protection against reused ids, without the lock.

    `key` is for work that can run twice under one identity of the server's own (a generation job that is put
    back in the queue after its worker died): the same key is never charged a second time. Pass only keys the
    server derives (such as the job id), never a value the client sends."""
    if feature not in FEATURES:
        raise ValueError(f"Unknown feature: {feature}")
    if user_id in _unlimited_ids():
        return None
    if feature in MEASURED:
        require(user_id, feature)
        return None
    row = subscription_row(user_id)
    tier = tier_for(row)
    limit = LIMITS[tier][feature]
    key = (key or f"{feature}:{uuid.uuid4().hex}")[:120]
    try:
        result = get_supabase().rpc(
            "reserve_feature_usage",
            {"p_user_id": user_id, "p_feature": feature, "p_month": current_month(), "p_request_key": key, "p_limit": limit},
        ).execute()
    except Exception as error:
        if not function_missing(error):
            raise
        logger.warning("reserve_feature_usage is not in the database yet; using check-then-charge for %s", feature)
        require(user_id, feature, chars=chars, images=images)
        record(user_id, feature, key[len(feature) + 1:])
        return key
    if result.data is False:
        raise LimitReached(feature, _used(user_id, feature), limit, tier)
    if result.data is not True:
        raise RuntimeError("reserve_feature_usage returned an unexpected answer")
    try:
        ai_budget.start(user_id, ai_budget.budget_tier(row, tier), feature, chars, images)
    except BudgetReached:
        release(user_id, key)
        raise
    return key


def release(user_id: str, key: Optional[str]) -> None:
    """Give back a reserve() whose AI call failed. Never raises: a failure to refund must not hide the real error."""
    if not key:
        return
    try:
        get_supabase().rpc("release_feature_usage", {"p_user_id": user_id, "p_request_key": key[:120]}).execute()
    except Exception as error:
        logger.warning("could not release a reserved %s use (%s)", key.split(":", 1)[0], type(error).__name__)
