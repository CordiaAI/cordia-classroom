"""Where a new student came from, saved once with sign-up (web/lib/attribution.mjs sends it with POST /auth/age).

Fixed labels only: the channel and source name of the first and the latest known landing, the page each landed on and
the day of the first. The browser makes the labels; this file checks every one against the lists below and drops the
whole note when a channel isn't one of them, so nothing typed into a link, no guide id, invite token, address or
referring site's name can reach the database, whatever a client sends. web/tests/ai-attribution.test.mjs fails when
these lists and the browser's differ.

`direct_or_unknown` is an honest "we don't know": reports count it apart from the known channels.

Saving needs user_profiles.acquisition (migration 20261129120000_user_profiles_acquisition.sql) and ACQUISITION_TRACKING.
A saved note is never overwritten, and a failed write never fails sign-up.
"""
import logging
import os
from datetime import date, datetime, timedelta, timezone
from typing import Optional

logger = logging.getLogger(__name__)

VERSION = 2
UNKNOWN = "direct_or_unknown"
KEPT_DAYS = 30  # FIRST_TOUCH_DAYS in the browser

CHANNELS = {
    "shared_guide": (),
    "classroom_invite": (),
    "paid": ("google", "bing", "instagram", "facebook", "tiktok", "reddit", "linkedin", "x", "youtube"),
    "chrome_web_store": ("chrome_web_store",),
    "ai_assistant": ("chatgpt", "perplexity", "gemini", "copilot", "claude", "grok", "meta_ai"),
    "organic_search": ("google", "bing", "duckduckgo", "yahoo", "ecosia", "brave", "startpage", "baidu", "yandex"),
    "social": ("instagram", "facebook", "tiktok", "reddit", "linkedin", "x", "youtube", "discord", "groupme", "snapchat",
               "threads", "whatsapp", "pinterest"),
    "school_system": ("canvas", "blackboard", "moodle", "brightspace", "google_classroom"),
    "cordia_site": (),
    "other_referral": ("email", "newsletter", "flyer", "producthunt"),
    UNKNOWN: (),
}
SHARED = ("shared_guide", "classroom_invite")
# The public pages (web/lib/publicPages.mjs), plus the two shared kinds. Add a new public page here too.
LANDINGS = (
    *SHARED,
    "/",
    "/pricing",
    "/mission",
    "/ai-study-guide-generator",
    "/canvas-study-tool",
    "/ai-quiz-generator",
    "/ai-flashcard-maker",
    "/install-extension",
    "/best-ai-study-platforms-canvas-integration",
    "/guides",
    "/guides/ai-study-help-college",
    "/guides/how-to-study-for-finals",
    "/guides/source-grounded-ai-tutoring",
    "/guides/are-ai-tutors-safe-for-students",
    "/connect/claude",
    "/instructors",
    "/honor-code",
    "/copyright",
    "/privacy",
    "/terms",
    "/login",
    "/signup",
)


def enabled() -> bool:
    """Saving where a student came from (needs migration 20261129120000)."""
    return os.getenv("ACQUISITION_TRACKING", "").strip().lower() in ("1", "true", "yes", "on")


def _label(value, allowed) -> Optional[str]:
    return value if isinstance(value, str) and value in allowed else None


def _touch(raw: dict, which: str) -> Optional[dict]:
    """The channel, source and landing of one touch ("first" or "signup"); None when the channel isn't one of ours or
    contradicts its landing (a shared guide is always a shared-guide landing, and the other way round)."""
    channel = _label(raw.get(f"{which}_channel"), CHANNELS)
    if not channel:
        return None
    landing = _label(raw.get(f"{which}_landing"), LANDINGS)
    if (channel in SHARED or landing in SHARED) and channel != landing:
        return None
    return {f"{which}_channel": channel, f"{which}_source": _label(raw.get(f"{which}_source"), CHANNELS[channel]),
            f"{which}_landing": landing}


def _day(value, today: date) -> Optional[str]:
    """The first landing's day, when it's one the browser could still hold (a day of slack for time zones)."""
    try:
        day = date.fromisoformat(value) if isinstance(value, str) and len(value) == 10 else None
    except ValueError:
        return None
    return day.isoformat() if day and today - timedelta(days=KEPT_DAYS + 1) <= day <= today + timedelta(days=1) else None


def parse(raw, today: Optional[date] = None) -> Optional[dict]:
    """The note as stored, or None. A note from a page loaded before the labels (version 1: a referring host, campaign
    text) is not read: the browser turns a kept one into labels as soon as the new page loads."""
    if not isinstance(raw, dict) or raw.get("v") != VERSION:
        return None
    first, signup = _touch(raw, "first"), _touch(raw, "signup")
    if not first or not signup or (signup["signup_channel"] == UNKNOWN and first["first_channel"] != UNKNOWN):
        return None
    note = {**first, **signup, "first_seen": _day(raw.get("first_seen"), today or datetime.now(timezone.utc).date())}
    return {"v": VERSION, **{key: value for key, value in note.items() if value}}


def save(supabase, user_id: str, raw) -> bool:
    """Keeps the note on the student's profile once. True if a row was written."""
    if not enabled():
        return False
    data = parse(raw)
    if not data:
        return False
    try:
        result = (
            supabase.table("user_profiles").update({"acquisition": data})
            .eq("id", user_id).is_("acquisition", "null").execute()
        )
        return bool(result.data)
    except Exception:
        # Before the migration (or any other write problem): sign-up carries on without it.
        logger.warning("Acquisition labels not saved", exc_info=True)
        return False
