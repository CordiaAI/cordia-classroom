"""The student's library as the Tutor reads it (H2 hotfix; TU3 reuses this module).

One compact, read-only picture of the student's OWN rows: each class and its guides (id, title, which study tools are
ready on it), then the guides that are in no class. The Tutor model is given it in its prompt, so a request like
"quiz me on music appreciation" is matched to a guide by meaning (by the model, never by word patterns here), and it
names that guide by id. Whatever id a model names is checked again against the student's rows (owned_guide) before
anything is offered. Nothing here opens, builds or changes anything.

Cost: two small queries (classes; guides without their text) cached per student for TTL_SECONDS, plus one query for the
readiness of the guides actually shown (their study guide, cards, quiz and practice columns), cached with the index.
Rendered text is cut to MAX_TOKENS (about 2,000 tokens), most recently changed first, and says how many it left out.
invalidate(user_id) drops the cache where a guide or class is created, deleted, moved or renamed.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Optional

from database import get_supabase
from services import tutor_cache

logger = logging.getLogger(__name__)

TTL_SECONDS = 60
MAX_TOKENS = 2000
CHARS_PER_TOKEN = 3.5
MAX_CLASSES = 60
READING_ROWS = 300  # lectures and notes looked through (no text), so a picked class's older ones are found
MAX_GUIDES = 300  # the guides read for the index, newest first
CLASS_VIEW_GUIDES = 40  # a picked class's guides shown (the whole class, in practice)
ALL_VIEW_GUIDES_PER_CLASS = 12  # under All classes, one class never takes more than this many lines
UNFILED_GUIDES = 10
TITLE_CHARS = 70
SEARCH_ROWS = 8  # of guides, of lectures and of notes, one search returns
READING_ITEMS = 12  # lectures, and notes, listed for the Tutor to read: the newest of each
TOOLS = ("learn", "flashcards", "quiz", "practice")
PROBLEMS_PER_SET = 10  # routers/practice.PROBLEMS_PER_SET: the practice board opens only a whole saved set
READINESS_COLUMNS = "id,study_guide,flashcards,quiz_questions,practice_state"


def tools_ready(row: Optional[dict]) -> list:
    """The study tools that open on this guide row with nothing generated or spent (the one rule routers/chat.guide_opens
    uses too): Flashcards needs its cards or the question-and-answer pairs they are made from; Practice a saved set of
    ten; Quiz its saved questions; Learn those and a study guide."""
    from routers.quiz import _parse_qa_pairs
    row = row or {}
    problems = (row.get("practice_state") or {}).get("problems")
    ready = {
        "flashcards": bool(row.get("flashcards")) or bool(_parse_qa_pairs(row.get("study_guide") or "")),
        "practice": isinstance(problems, list) and len(problems) == PROBLEMS_PER_SET,
        "quiz": bool(row.get("quiz_questions")),
    }
    ready["learn"] = ready["quiz"] and bool(str(row.get("study_guide") or "").strip())
    return [tool for tool in TOOLS if ready[tool]]


@dataclass
class Library:
    classes: list = field(default_factory=list)  # [{"id", "name"}], in the order the database gave
    guides: list = field(default_factory=list)  # [{"id", "title", "folder_id", "updated_at"}], newest first
    ready: dict = field(default_factory=dict)  # guide id -> tools ready; filled for the guides a view shows


def _read(user_id: str) -> Library:
    db = get_supabase()
    classes = db.table("folders").select("id,name").eq("user_id", user_id).limit(MAX_CLASSES).execute().data or []
    guides = db.table("study_guides").select("id,title,folder_id,updated_at").eq("user_id", user_id) \
        .order("updated_at", desc=True).limit(MAX_GUIDES).execute().data or []
    return Library(classes=list(classes), guides=list(guides))


def load(user_id: str) -> Library:
    """The student's library, kept for TTL_SECONDS. A failure of either query gives an empty library (the Tutor then
    answers without one): the index is help for the model, never a reason a turn fails."""
    def build() -> Library:
        try:
            return _read(user_id)
        except Exception:
            logger.warning("Library index unavailable", exc_info=True)
            return Library()
    return tutor_cache.cached(("library", user_id), TTL_SECONDS, build)


def invalidate(user_id: str) -> None:
    """A guide or class of this student was created, deleted, moved or renamed: the next turn reads the library again."""
    with tutor_cache._CACHE_GUARD:
        tutor_cache._CACHE.pop(("library", user_id), None)


def _ensure_ready(user_id: str, library: Library, ids: list) -> None:
    """Fill library.ready for these guides (one query for the ones not known yet); a failed read leaves them unknown."""
    missing = [guide_id for guide_id in ids if guide_id not in library.ready]
    if not missing:
        return
    try:
        rows = get_supabase().table("study_guides").select(READINESS_COLUMNS).eq("user_id", user_id).in_("id", missing).execute().data or []
    except Exception:
        logger.warning("Library readiness unavailable", exc_info=True)
        return
    for row in rows:
        library.ready[row["id"]] = tools_ready(row)


def _title(guide: dict) -> str:
    return " ".join(str(guide.get("title") or "Untitled guide").split())[:TITLE_CHARS]


def _line(guide: dict, library: Library) -> str:
    tools = library.ready.get(guide["id"])
    state = "ready: " + (", ".join(tools) if tools else "none yet") if tools is not None else "ready: unknown"
    return f"- {guide['id']} | {_title(guide)} | {state}"


def render(user_id: str, library: Library, class_id: Optional[str] = None, max_tokens: int = MAX_TOKENS) -> str:
    """The library as text for the Tutor's prompt, at most max_tokens, newest first, each guide on one line
    "- <id> | <title> | ready: quiz, flashcards". A picked class (class_id, the student's own) lists that class's guides
    first and in full, then the other classes by name and size; with no class, every class and its guides, then the
    unfiled ones. Anything left out is counted in a closing line, never silently. "" for a student with no guides."""
    if not library.guides and not library.classes:
        return ""
    names = {row["id"]: " ".join(str(row.get("name") or "Untitled class").split())[:60] for row in library.classes}
    by_class: dict = {}
    for guide in library.guides:
        by_class.setdefault(guide.get("folder_id") if guide.get("folder_id") in names else None, []).append(guide)
    picked = class_id if class_id in names else None
    budget = int(max_tokens * CHARS_PER_TOKEN)
    lines: list = []
    used = 0
    left_out = 0

    def add(text: str) -> bool:
        nonlocal used
        if used + len(text) + 1 > budget:
            return False
        lines.append(text)
        used += len(text) + 1
        return True

    def section(header: str, guides: list, limit: int) -> None:
        nonlocal left_out
        shown = guides[:limit]
        _ensure_ready(user_id, library, [guide["id"] for guide in shown])
        if not add(header):
            left_out += len(guides)
            return
        for guide in shown:
            if not add(_line(guide, library)):
                left_out += 1
        left_out += len(guides) - len(shown)

    # The closing line is reserved first, so truncation can always say what it cut.
    budget -= 90
    if picked:
        section(f"The picked class, {names[picked]}:", by_class.get(picked, []), CLASS_VIEW_GUIDES)
        others = [f"{names[row['id']]} ({len(by_class.get(row['id'], []))})" for row in library.classes if row["id"] != picked]
        if others:
            add("Other classes (guides): " + "; ".join(others))
        unfiled = by_class.get(None, [])
        if unfiled:
            add(f"Guides in no class: {len(unfiled)}")
    else:
        order = sorted(library.classes, key=lambda row: max((str(g.get("updated_at") or "") for g in by_class.get(row["id"], [])), default=""),
                       reverse=True)
        for row in order:
            if by_class.get(row["id"]):
                section(f"Class {names[row['id']]}:", by_class[row["id"]], ALL_VIEW_GUIDES_PER_CLASS)
        if by_class.get(None):
            section("Guides in no class:", by_class[None], UNFILED_GUIDES)
    if left_out:
        lines.append(f"({left_out} more guides not listed here: use list_guides to search them.)")
    return "\n".join(lines)


def readings(user_id: str) -> dict:
    """{"Lectures": rows, "Notes": rows}: the newest, without their text; a table that can't be read is left out."""
    def build() -> dict:
        rows = {}
        for name, newest in (
                ("Lectures", lambda db: db.table("lectures").select("id,title,folder_id,lecture_date").eq("user_id", user_id).order("lecture_date", desc=True)),
                ("Notes", lambda db: db.table("smart_notes").select("id,title,folder_id,updated_at").eq("user_id", user_id).order("updated_at", desc=True))):
            try:
                rows[name] = newest(get_supabase()).limit(READING_ROWS).execute().data or []
            except Exception:
                logger.warning("Library %s unavailable", name.lower(), exc_info=True)
        return rows
    return tutor_cache.cached(("library_reading", user_id), TTL_SECONDS, build)


def search(user_id: str, words, class_id: Optional[str] = None) -> dict:
    """{"Guides": rows, "Lectures": rows, "Notes": rows}: the student's own whose title or text has all these words
    (class_id: only that class's), newest first (search_doc: Postgres full-text, so word endings don't matter). A title often doesn't name what is inside. A
    table that can't be searched is left out."""
    words, found = " ".join(str(words or "").split())[:200], {}
    if not words:
        return found
    def matching(query, newest: str) -> list:
        query = query.eq("folder_id", class_id) if class_id else query
        return query.eq("user_id", user_id).text_search("search_doc", words, {"type": "web_search", "config": "english"}) \
            .order(newest, desc=True).limit(SEARCH_ROWS).execute().data or []

    for name, read in (
            ("Guides", lambda db: matching(db.table("study_guides").select("id,title,folder_id,updated_at"), "updated_at")),
            ("Lectures", lambda db: matching(db.table("lectures").select("id,title,folder_id,lecture_date"), "lecture_date")),
            ("Notes", lambda db: matching(db.table("smart_notes").select("id,title,folder_id,updated_at"), "updated_at"))):
        try:
            rows = read(get_supabase())
        except Exception:
            logger.warning("Library search of %s unavailable", name.lower(), exc_info=True)
            continue
        if rows:
            found[name] = rows
    return found


def reading_line(row: dict, names: dict) -> str:
    """A lecture or note as "<id> | <title> | <class> | <date>". names: class id -> class name."""
    return (f"{row['id']} | {_title({'title': row.get('title') or 'Untitled'})} | {names.get(row.get('folder_id')) or 'no class'} | "
            f"{str(row.get('lecture_date') or row.get('updated_at') or '')[:10]}")


def render_reading(user_id: str, library: Library, class_id: Optional[str] = None) -> str:
    """The student's newest lectures and notes, a line each, a picked class's first, and how many more there are: what the
    web Tutor can read (services/tutor_reading) besides guides. No study tool opens on them. "" when there are none."""
    names = {row["id"]: " ".join(str(row.get("name") or "Untitled class").split())[:60] for row in library.classes}
    lines = []
    for name, rows in readings(user_id).items():
        shown = sorted(rows, key=lambda row: not (class_id and row.get("folder_id") == class_id))[:READING_ITEMS]
        if shown:
            lines.append(f"{name} (to read; study tools open on guides only):")
            lines += [f"- {reading_line(row, names)}" for row in shown]
        if len(rows) > len(shown):
            lines.append(f"- and {len(rows) - len(shown)} more {name.lower()}: list_guides finds them by class or by words in the title")
    return "\n".join(lines)


def owned_guide(user_id: str, guide_id) -> Optional[dict]:
    """The guide row ({"id", "title", "folder_id"}) when this id is one of this student's guides, else None. The only way
    a guide a model named becomes a button."""
    from ids import is_uuid
    if not isinstance(guide_id, str) or not is_uuid(guide_id):
        return None
    try:
        rows = get_supabase().table("study_guides").select("id,title,folder_id").eq("id", guide_id).eq("user_id", user_id).limit(1).execute().data or []
    except Exception:
        logger.warning("Library guide check failed", exc_info=True)
        return None
    return rows[0] if rows else None
