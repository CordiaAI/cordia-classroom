"""What the Tutor reads for itself: any guide, lecture or note of the student's, in parts, and their recent chats.

The Tutor's prompt lists the student's library by id (services/library_index) but holds only the text of what is
selected. read() is how it opens anything else on that list; recent_chats() and read_chat() are its view of earlier
conversations. Every query is by the caller's own user_id, so an id that is not theirs reads as not found. Read-only.

A chat with a crisis message or the supportive crisis reply in it is never listed and never read: what a student said
at such a moment is not brought up again by a study tool. That holds when the supportive reply could not be saved: a
message that may be a crisis and has no reply after it counts as one.
"""
from __future__ import annotations

import logging
from typing import Optional

from database import get_supabase
from ids import is_uuid
from services import chat_history
from services.text_processing import html_to_text, without_import_lines

logger = logging.getLogger(__name__)

PART_CHARS = 14_000  # about 4,000 tokens: a chapter or two, and a step that reads two of them stays quick
RECENT_CHATS = 6
RECENT_ROWS = 10  # read, so a few left out (the open one, a crisis one) still leave RECENT_CHATS
CHAT_CHARS = 10_000
ASKED_CHARS = 140
MISSING = "That id is not one of the student's guides, lectures or notes. Copy an id from the library list."


def split_parts(text: str, size: int = PART_CHARS) -> list:
    """The text in parts of at most `size` characters, cut at a line where there is one, and nothing left out."""
    text, parts = str(text or "").strip(), []
    while len(text) > size:
        cut = text.rfind("\n", size // 2, size)
        cut = cut if cut > 0 else size
        parts.append(text[:cut].rstrip())
        text = text[cut:].lstrip("\n")
    return [*parts, text] if text else parts


def _headings(text: str) -> str:
    """What a part covers, for the list of the other parts: its headings, or its first words when it has none."""
    found = [line.strip().lstrip("#").strip(" *_-")[:70] for line in text.splitlines() if line.strip().startswith("#")]
    return "; ".join(found[:8]) if found else " ".join(text.split())[:100]


def lecture_text(row: dict) -> str:
    """A lecture as the Tutor reads it: its summary, what to watch for, terms and outline, the student's notes, then the
    transcript. The analysis is what web/lib/server/lectureLibrary.mjs cleanAnalysis saves."""
    analysis = row.get("analysis") if isinstance(row.get("analysis"), dict) else {}

    def bullets(items) -> str:
        lines = []
        for item in items if isinstance(items, list) else []:
            if isinstance(item, dict):
                item = ": ".join(str(item[key]) for key in ("term", "point", "definition", "why", "title", "text") if item.get(key))
            if str(item).strip():
                lines.append(f"- {item}")
        return "\n".join(lines)

    def points(items) -> str:
        """The outline as headings with their points: what the lecture page shows when there is no written outline."""
        return "\n".join(f"## {item.get('heading')}\n{bullets(item.get('points'))}" for item in items if isinstance(item, dict)
                         ) if isinstance(items, list) else ""

    sections = (("Summary", bullets(analysis.get("summary"))), ("What to watch for", bullets(analysis.get("watch_for"))),
                ("Terms", bullets(analysis.get("terms"))), ("Outline", str(analysis.get("outline_md") or "").strip() or points(analysis.get("outline"))),
                ("The student's notes", html_to_text(str(analysis.get("my_notes") or "")).strip()),
                ("Transcript", str(row.get("transcript") or "").strip()))
    return "\n\n".join(f"# {name}\n{body}" for name, body in sections if body)


def guide_text(row: dict) -> str:
    """A guide's questions and answers, then its outline (the student's notes), which can say more than the questions do."""
    questions = str(row.get("study_guide") or "").strip()
    notes = html_to_text(without_import_lines(row.get("notes") or "", row)).strip()
    if questions and notes:
        return f"# Questions and answers\n{questions}\n\n# Outline and notes\n{notes}"
    return questions or notes


# kind -> (table, columns, the name used when it has no title, how it reads as text), in the order an id is looked up
KINDS = {
    "study_guide": ("study_guides", "id,title,folder_id,study_guide,notes,source_url,external_source_id,created_at", "Study guide", guide_text),
    "lecture": ("lectures", "id,title,folder_id,transcript,analysis", "Lecture", lecture_text),
    "smartnote": ("smart_notes", "id,title,folder_id,content", "Notes", lambda row: html_to_text(row.get("content") or "")),
}


def find(user_id: str, item_id) -> Optional[dict]:
    """{"type", "id", "title", "folder_id", "text"} for one of this student's guides, lectures or notes, else None."""
    if not isinstance(item_id, str) or not is_uuid(item_id):
        return None
    for kind, (table, columns, untitled, read_text) in KINDS.items():
        rows = get_supabase().table(table).select(columns).eq("id", item_id).eq("user_id", user_id).limit(1).execute().data or []
        if rows:
            row = rows[0]
            return {"type": kind, "id": row["id"], "title": row.get("title") or untitled, "folder_id": row.get("folder_id"),
                    "text": read_text(row)}
    return None


def page(item: dict, number: int = 1) -> str:
    """One part of what find() returned, with what the other parts cover so the model can go straight to the right one."""
    parts = split_parts(item["text"])
    if not parts:
        return f"\"{item['title']}\" has no readable text yet."
    number = max(1, min(int(number or 1), len(parts)))
    lines = [f"\"{item['title']}\", part {number} of {len(parts)}."]
    if len(parts) > 1:
        lines.append("The other parts: " + " | ".join(f"part {index}: {_headings(part)}" for index, part in enumerate(parts, 1) if index != number)[:1500])
    return "\n".join(lines) + "\n\n" + parts[number - 1]


# ---- recent chats ----

def _messages(row: dict) -> list:
    return [message for message in (row.get("messages") or []) if isinstance(message, dict) and str(message.get("text") or "").strip()]


def _private(row: dict, messages: list) -> bool:
    """A crisis message, or the supportive reply to one, is in this chat, or it carries the neutral title such a chat gets.
    A message screened as a crisis stays saved when its reply could not be: possibly one, and unanswered, is enough here."""
    from services import chat_titles, tutor_crisis
    if row.get("title") == chat_titles.NEUTRAL_TITLE:
        return True
    for message, after in zip(messages, [*messages[1:], {}]):
        text = str(message.get("text"))
        if message.get("crisis") or text.strip() == tutor_crisis.CRISIS_TEXT.strip():
            return True
        if message.get("role") == "user" and (chat_titles.is_crisis(text) or (after.get("role") != "ai" and tutor_crisis.owner_soft_hit(text))):
            return True
    return False


def _chat_rows(user_id: str):
    # Before the saved-chats migration there is no deleted_at: the query fails and the Tutor goes without recent chats.
    return get_supabase().table("tutor_chats").select("id,title,messages,updated_at").eq("user_id", user_id).is_("deleted_at", "null")


def _title(row: dict, messages: list) -> str:
    first = next((str(message["text"]) for message in messages if message.get("role") == "user"), "")
    return " ".join(str(row.get("title") or first or "Chat").split())[:80]


def recent_chats(user_id: str, open_chat: Optional[str] = None) -> list:
    """The student's newest other chats as ["<id> | <title> | <date> | last asked: ..."]; [] when they can't be read. Read
    fresh on every turn: a chat that was deleted, or had a crisis message, a moment ago must not still be listed."""
    try:
        rows = _chat_rows(user_id).order("updated_at", desc=True).limit(RECENT_ROWS).execute().data or []
    except Exception:
        logger.warning("Recent chats unavailable", exc_info=True)
        return []
    lines = []
    for row in rows:
        messages = _messages(row)
        asked = [str(message["text"]) for message in messages if message.get("role") == "user"]
        if row.get("id") == open_chat or not asked or _private(row, messages):
            continue
        lines.append(f"- {row['id']} | {_title(row, messages)} | {str(row.get('updated_at') or '')[:10]} | last asked: "
                     + " ".join(asked[-1].split())[:ASKED_CHARS])
    return lines[:RECENT_CHATS]


def read_chat(user_id: str, chat_id) -> Optional[str]:
    """The end of one of the student's earlier chats as text, or None when it isn't theirs, is deleted or is private."""
    if not isinstance(chat_id, str) or not is_uuid(chat_id):
        return None
    rows = _chat_rows(user_id).eq("id", chat_id).limit(1).execute().data or []
    messages = _messages(rows[0]) if rows else []
    if not messages or _private(rows[0], messages):
        return None
    lines, used = [], 0
    for message in reversed(messages):
        line = ("Student: " if message.get("role") == "user" else "Tutor: ") + chat_history.shorten(message["text"], chat_history.HISTORY_CHARS)
        if used + len(line) > CHAT_CHARS:
            break
        lines.append(line)
        used += len(line)
    return f"\"{_title(rows[0], messages)}\", its latest messages:\n\n" + "\n\n".join(reversed(lines))
