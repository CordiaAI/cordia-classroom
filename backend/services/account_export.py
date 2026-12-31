"""Download my data (Settings › Account): the student's own data as one JSON file.

Every section is read with the student's id (the backend uses the service role, so the filter here
is what keeps it to their rows), with named columns so internal fields (search indexes, moderation
notes, sync state) stay out. Large tables are read in pages. A section that can't be read (a table
not created yet, say) is listed under "unavailable" instead of failing the whole download.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from services.saved_chats import DELETED_KEEP_DAYS, is_missing_schema

logger = logging.getLogger(__name__)

FORMAT = "cordia-classroom-export/1"
PAGE = 1000

# (section, table, columns, the column that holds the student's id, many rows?)
SECTIONS = (
    ("profile", "user_profiles", "id, email, name, display_name, username, university, major, education_level, timezone, "
     "birth_month, created_at, profile_visibility, show_real_name, show_school, show_streak, allow_follows, "
     "allow_friend_requests, find_by_classmates, leaderboard_opt_in, honor_code_accepted_at, acquisition", "id", False),
    ("learning_preferences", "learning_preferences", "style, explain_preference, updated_at", "user_id", False),
    ("folders", "folders", "id, name, class_id, created_at", "user_id", True),
    ("study_guides", "study_guides", "id, folder_id, title, notes, study_guide, flashcards, quiz_questions, source_type, "
     "source_title, source_url, visibility, attribution, flashcard_progress, created_at", "user_id", True),
    ("notes", "smart_notes", "id, folder_id, title, content, created_at, updated_at", "user_id", True),
    ("lectures", "lectures", "id, folder_id, title, lecture_date, duration_ms, transcript, analysis, created_at", "user_id", True),
    ("quiz_attempts", "quiz_attempts", "id, guide_id, score, total_questions, correct_answers, answers, completed_at", "user_id", True),
    ("study_sessions", "study_sessions", "id, guide_id, session_type, started_at, ended_at, duration_seconds", "user_id", True),
    # The Tutor: the chat in progress, the saved chats, and what it remembers about the student.
    ("tutor_current_chat", "tutor_sessions", "messages, active_guide_id, updated_at", "user_id", False),
    ("tutor_chats", "tutor_chats", "id, guide_id, title, messages, created_at, updated_at", "user_id", True),
    ("tutor_memory", "student_memory", "id, source, category, value, created_at, updated_at", "user_id", True),
    ("streaks", "user_streaks", "*", "user_id", False),
)

# Every other table that holds the student's own rows, read whole (columns "*") so a column added later is
# included without a code change. (section, table, columns that identify the student, sort columns, columns left out).
# The columns left out are secrets or short-lived links: nothing in a section is a key, token or sign-in link.
OWN_ROWS = (
    ("subscription", "user_subscriptions", ("user_id",), ("user_id",), ()),
    ("monthly_usage", "monthly_usage", ("user_id",), ("id",), ()),
    ("usage_ledger", "usage_ledger", ("user_id",), ("id",), ()),
    ("free_plan_usage", "free_plan_usage", ("user_id",), ("user_id",), ()),
    ("ai_usage", "usage_events", ("user_id",), ("id",), ("cost_microusd",)),  # cost_microusd: what the call cost Cordia
    ("recording_minutes", "lecture_audio_charges", ("user_id",), ("recording",), ()),
    ("learner_settings", "learner_settings", ("user_id",), ("user_id",), ()),
    ("learning_events", "learning_events", ("user_id",), ("id",), ()),
    ("decision_events", "decision_events", ("user_id",), ("id",), ()),
    ("decision_outcomes", "decision_outcomes", ("user_id",), ("id",), ()),
    ("experiment_assignments", "experiment_assignments", ("user_id",), ("experiment",), ()),
    ("onboarding_answers", "onboarding_answers", ("user_id",), ("question_id",), ()),
    ("onboarding_progress", "onboarding_progress", ("user_id",), ("step",), ()),
    ("lecture_todos", "lecture_todos", ("user_id",), ("id",), ()),
    ("study_aids", "study_aids", ("user_id",), ("id",), ()),
    ("study_days", "study_days", ("user_id",), ("day",), ()),
    ("guide_progress", "guide_progress", ("user_id",), ("guide_id",), ()),
    ("guide_saves", "guide_saves", ("user_id",), ("guide_id",), ()),
    ("retain_misses", "retain_misses", ("user_id",), ("guide_id",), ()),
    ("guide_visuals", "guide_visuals", ("user_id",), ("id",), ()),
    ("guide_sources", "guide_sources", ("user_id",), ("guide_id",), ()),  # the text of each page or slide a guide was made from
    ("note_covers", "note_covers", ("user_id",), ("note_id",), ()),
    ("guide_duplicate_checks", "guide_duplicate_checks", ("user_id",), ("guide_a", "guide_b"), ()),
    ("guide_merge_backups", "guide_merge_backups", ("user_id",), ("id",), ()),
    ("generation_jobs", "generation_jobs", ("user_id",), ("id",), ()),
    ("feedback", "feedback", ("user_id",), ("id",), ("relay_links", "reviewed_by")),  # relay_links: 3-day links for the team's own accounts; reviewed_by: a staff id
    ("notifications", "notifications", ("user_id",), ("id",), ()),
    ("canvas_connection", "canvas_connections", ("user_id",), ("user_id",), ()),  # the token itself is in canvas_tokens (excluded)
    ("canvas_courses", "canvas_courses", ("user_id",), ("canvas_course_id",), ()),
    ("canvas_assignments", "canvas_assignments", ("user_id",), ("canvas_assignment_id",), ()),
    ("canvas_announcements", "canvas_announcements", ("user_id",), ("canvas_announcement_id",), ()),
    ("canvas_activity", "canvas_activity", ("user_id",), ("id",), ()),
    ("class_memberships", "class_memberships", ("user_id",), ("class_term_id",), ()),
    ("class_share_defaults", "class_share_defaults", ("user_id",), ("class_id",), ()),
    ("sharing_settings", "sharing_settings", ("user_id",), ("user_id",), ()),
    ("shared_sets", "shared_sets", ("owner_id",), ("id",), ()),
    ("shared_set_studying", "shared_set_studiers", ("user_id",), ("set_id",), ()),
    ("shared_set_reports", "shared_set_reports", ("reporter_id",), ("id",), ()),
    ("classrooms_owned", "classrooms", ("owner_id",), ("id",), ()),
    ("classroom_memberships", "classroom_members", ("user_id",), ("classroom_id",), ()),
    ("classroom_invites_received", "classroom_invites", ("invitee_id",), ("id",), ("token", "short_code")),  # join secrets left out
    ("follows", "follows", ("follower_id", "followee_id"), ("follower_id", "followee_id"), ()),
    ("friendships", "friendships", ("user_a", "user_b"), ("user_a", "user_b"), ()),
    ("blocked_users", "user_blocks", ("blocker_id",), ("blocked_id",), ()),
    ("username_history", "username_history", ("user_id",), ("old_username",), ()),
    ("connector_settings", "connector_settings", ("user_id",), ("connector",), ()),
    ("connector_links", "connector_links", ("user_id",), ("connector", "kind", "cordia_id"), ()),
    ("assistant_link", "assistant_links", ("user_id",), ("user_id",), ()),
    ("assistant_subscription", "assistant_subscriptions", ("user_id",), ("user_id",), ()),
    ("assignment_plans", "assignment_plans", ("user_id",), ("item_key",), ()),
    ("assignment_steps", "assignment_steps", ("user_id",), ("id",), ()),
    ("study_blocks", "study_blocks", ("user_id",), ("id",), ()),
    ("deadline_marks", "deadline_marks", ("user_id",), ("item_key",), ()),
    ("deadline_changes", "deadline_changes", ("user_id",), ("id",), ()),
    ("connected_ai_app_activity", "mcp_connection_activity", ("user_id",), ("client_id",), ()),
    ("connected_ai_app_requests", "mcp_tool_calls", ("user_id",), ("id",), ()),
    ("instructor_requests", "instructor_requests", ("user_id",), ("id",), ()),
)

# Tables keyed by the student that are NOT in the download, and why. tests/test_privacy_coverage.py fails when
# a user-owned table is in neither list, so a new table has to be put in one of them.
EXCLUDED = {
    "canvas_tokens": "the encrypted Canvas access token: a secret, not your data (delete it in Canvas)",
    "canvas_calendar_connections": "your private calendar feed link: a secret we never send back to a browser",
    "assistant_link_codes": "one-time codes for linking the Cordia Assistant, deleted when used or expired",
    "app_admins": "staff roles; not held for students",
    "account_reviews": "whether an account is a real student or one of Cordia's own test accounts, for private totals; no activity or content",
    "mcp_rate_counters": "request counters that keep a connected app within its limits; no content, reset every minute",
    "mcp_answer_receipts": "30-day receipts that stop a recorded answer being counted twice; the answers themselves are in learning_events",
    "social_rate_events": "counters that limit follow and friend requests; no content",
    "ai_spend_months": "one running total per month worked out from ai_usage, which is included",
    "ai_spend_holds": "what the student has running right now, removed when it finishes",
    "ai_spend_daily": "Cordia's daily cost totals worked out from ai_usage, which is included",
    "ai_rate_events": "timestamps that keep AI requests within the per-minute limit; no content, only the route name",
    "visual_cache": "a cache of drawings made for text; the drawings you use are listed under guide_visuals and files",
}

# Stored files: the private buckets give a signed link that works for FILE_LINK_HOURS, the public ones their address.
# bucket -> (is public, what it holds)
FILE_BUCKETS = {
    "lecture-audio": (False, "lecture recordings"),
    "card-images": (True, "photos on flashcards"),
    "wallpapers": (False, "your own background"),
    "feedback-attachments": (False, "screenshots sent with feedback"),
}
FILE_LINK_HOURS = 24
MAX_FILES = 2000

# Saved chats the student deleted stay in the export until they are purged. `deleted_at` only exists after
# the saved-chats migration (20261130120000), so it is asked for on top of the columns above, and a
# database without it is read exactly as before.
DELETED_CHATS_NOTE = (
    "A Tutor chat with \"deleted\": true was deleted by the student and is kept only so the deletion can be undone. "
    "\"deleted_at\" is when it was deleted; \"purge_on\" is the date it is permanently deleted "
    f"({DELETED_KEEP_DAYS} days after deletion). A clean-up that runs once a day removes it, so the chat is gone "
    "within a day of that date. Chats without these fields are not deleted."
)


def _when(value):
    try:
        when = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return when if when.tzinfo else when.replace(tzinfo=timezone.utc)


def _mark_deleted(chat: dict) -> dict:
    """A live chat loses the helper column (it looks exactly as before); a deleted one says so and when it goes."""
    deleted_at = chat.pop("deleted_at", None)
    if deleted_at:
        when = _when(deleted_at)
        chat["deleted"] = True
        chat["deleted_at"] = deleted_at
        chat["purge_on"] = (when + timedelta(days=DELETED_KEEP_DAYS)).isoformat() if when else None
    return chat


def _rows(db, table: str, columns: str, owner: str, user_id: str) -> list:
    rows, start = [], 0
    while True:
        page = (db.table(table).select(columns).eq(owner, user_id).order("id")
                .range(start, start + PAGE - 1).execute().data or [])
        rows.extend(page)
        if len(page) < PAGE:
            return rows
        start += PAGE


def _tutor_chats(db, table: str, columns: str, owner: str, user_id: str) -> list:
    try:
        rows = _rows(db, table, columns + ", deleted_at", owner, user_id)
    except Exception as error:
        if not is_missing_schema(error):
            raise
        return _rows(db, table, columns, owner, user_id)  # before the migration: nothing can be deleted yet
    return [_mark_deleted(row) for row in rows]


def _own_rows(db, table: str, owners: tuple, order: tuple, drop: tuple, user_id: str) -> list:
    """Whole rows for the student, paged. A table with two student columns (a follow has a follower and a
    followee) is read once per column and merged."""
    seen, rows = set(), []
    for owner in owners:
        start = 0
        while True:
            query = db.table(table).select("*").eq(owner, user_id)
            for column in order:
                query = query.order(column)
            page = query.range(start, start + PAGE - 1).execute().data or []
            for row in page:
                key = tuple(str(row.get(column)) for column in order) + (row.get("id"),)
                if key not in seen:
                    seen.add(key)
                    rows.append({k: v for k, v in row.items() if k not in drop})
            if len(page) < PAGE:
                break
            start += PAGE
    return rows


# Sections that hold another student's id next to the caller's: the other party is exported as a username.
OTHER_PARTY = {"follows": ("follower_id", "followee_id"), "friendships": ("user_a", "user_b"),
               "blocked_users": ("blocked_id",), "classroom_invites_received": ("created_by",)}
CHUNK = 100


def _usernames(db, ids: list) -> dict:
    found = {}
    for start in range(0, len(ids), CHUNK):
        for row in db.table("user_profiles").select("id, username").in_("id", ids[start:start + CHUNK]).execute().data or []:
            found[row.get("id")] = row.get("username")
    return found


def _name_other_party(db, rows: list, columns: tuple, user_id: str) -> list:
    """Keeps the caller's own id; another student's raw id is replaced by their username (None when they have none)."""
    others = sorted({row[c] for row in rows for c in columns if row.get(c) and row[c] != user_id})
    names = _usernames(db, others) if others else {}
    for row in rows:
        for column in columns:
            if column in row and row[column] != user_id:
                row[column.replace("_id", "") + "_username"] = names.get(row.pop(column))
    return rows


def _special_other_party(db, section: str, rows: list, user_id: str) -> list:
    """Columns that hold another student's id only sometimes, or inside a JSON payload."""
    if section == "friendships":  # who sent the request: a flag, never the other student's id
        for row in rows:
            if "requested_by" in row:
                row["requested_by_me"] = row.pop("requested_by") == user_id
    elif section == "shared_set_reports":  # a report can target a profile (another student); a guide or class id is not a person
        people = [row for row in rows if row.get("target_type") == "profile" and row.get("target_id")]
        ids = sorted({row["target_id"] for row in people if row["target_id"] != user_id})
        names = _usernames(db, ids) if ids else {}
        for row in people:
            target = row.pop("target_id")
            row["target_username"] = None if target == user_id else names.get(target)
    elif section == "notifications":  # payload.actor_id is whoever caused it; payload.token is a join secret
        actors = sorted({(r.get("payload") or {}).get("actor_id") for r in rows
                         if isinstance(r.get("payload"), dict) and (r["payload"].get("actor_id") or "") not in ("", user_id)})
        names = _usernames(db, actors) if actors else {}
        for row in rows:
            payload = row.get("payload")
            if isinstance(payload, dict):
                payload = dict(payload)
                payload.pop("token", None)
                if "actor_id" in payload:
                    actor = payload.pop("actor_id")
                    payload["actor_username"] = None if actor == user_id else names.get(actor)
                row["payload"] = payload
    return rows


def _guide_versions(db, guide_ids: list) -> list:
    """Older versions of the student's own shared guides (keyed by guide, not by student, so read by guide id)."""
    rows = []
    for start in range(0, len(guide_ids), CHUNK):
        ids = guide_ids[start:start + CHUNK]
        offset = 0
        while True:
            page = (db.table("guide_versions").select("guide_id, version, title, cards, quiz, qa, created_at").in_("guide_id", ids)
                    .order("guide_id").order("version").range(offset, offset + PAGE - 1).execute().data or [])
            rows.extend(page)
            if len(page) < PAGE:
                break
            offset += PAGE
    return rows


def _list_all(bucket, path: str) -> list:
    """Every entry in one folder: storage lists 100 at a time by default, so page through."""
    entries, offset = [], 0
    while len(entries) < MAX_FILES:
        page = bucket.list(path, {"limit": 1000, "offset": offset}) or []
        entries.extend(page)
        if len(page) < 1000:
            break
        offset += len(page)
    return entries


def _list_files(bucket, user_id: str) -> list:
    """Paths under <user>/ one or two folders deep (lecture audio is <user>/<recording>/<chunk>)."""
    paths = []
    for item in _list_all(bucket, user_id):
        if len(paths) >= MAX_FILES:
            break
        prefix = f"{user_id}/{item['name']}"
        if item.get("id"):
            paths.append(prefix)
            continue
        paths.extend(f"{prefix}/{inner['name']}" for inner in _list_all(bucket, prefix) if inner.get("id"))
    return paths[:MAX_FILES]


def _file_links(db, user_id: str) -> dict:
    """Your stored files with a link to each. Private ones get a link that stops working after FILE_LINK_HOURS."""
    out = {"note": f"Links to private files stop working after {FILE_LINK_HOURS} hours, and until then work for anyone who has the link; "
                   "download your data again to get fresh ones. Flashcard photos and diagrams have an address anyone with the link can open.",
           "files": [], "unavailable": []}
    for name, (public, what) in FILE_BUCKETS.items():
        try:
            bucket = db.storage.from_(name)
            paths = _list_files(bucket, user_id)
            if public:
                urls = {path: bucket.get_public_url(path) for path in paths}
            else:
                signed = bucket.create_signed_urls(paths, FILE_LINK_HOURS * 3600) if paths else []
                urls = {entry.get("path"): entry.get("signedURL") or entry.get("signedUrl") for entry in signed or []}
            out["files"].extend({"bucket": name, "holds": what, "path": path, "url": urls.get(path)} for path in paths)
        except Exception:
            logger.warning("Data export: files in %s unavailable", name, exc_info=True)
            out["unavailable"].append(name)
    return out


def build(db, user_id: str) -> dict:
    out = {"format": FORMAT, "exported_at": datetime.now(timezone.utc).isoformat(), "unavailable": []}
    for section, table, columns, owner, many in SECTIONS:
        try:
            if section == "tutor_chats":
                out[section] = _tutor_chats(db, table, columns, owner, user_id)
                if any(chat.get("deleted") for chat in out[section]):
                    out["deleted_chats_note"] = DELETED_CHATS_NOTE  # not "notes": that is the student's notes section
            elif many:
                out[section] = _rows(db, table, columns, owner, user_id)
            else:
                found = db.table(table).select(columns).eq(owner, user_id).limit(1).execute().data or []
                out[section] = found[0] if found else None
        except Exception:
            logger.warning("Data export: %s unavailable", section, exc_info=True)
            out[section] = [] if many else None
            out["unavailable"].append(section)
    for section, table, owners, order, drop in OWN_ROWS:
        try:
            out[section] = _own_rows(db, table, owners, order, drop, user_id)
            if section in OTHER_PARTY:
                out[section] = _name_other_party(db, out[section], OTHER_PARTY[section], user_id)
            out[section] = _special_other_party(db, section, out[section], user_id)
        except Exception:
            logger.warning("Data export: %s unavailable", section, exc_info=True)
            out[section] = []
            out["unavailable"].append(section)
    try:
        out["guide_versions"] = _guide_versions(db, [g["id"] for g in out.get("study_guides") or [] if g.get("id")])
    except Exception:
        logger.warning("Data export: guide_versions unavailable", exc_info=True)
        out["guide_versions"] = []
        out["unavailable"].append("guide_versions")
    out["stored_files"] = _file_links(db, user_id)
    out["not_included"] = dict(EXCLUDED)
    return out
