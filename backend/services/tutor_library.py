"""The student's library as the Tutor reads it (TB1): classes, guides and recent lectures in one compact block.

The model gets this block every turn (about 2,000 tokens at most), so a request like "quiz me on music appreciation" is
matched to a guide by meaning, by the model, never by word patterns here. Each row has a short handle (c1 for a class,
g7 for a guide, l2 for a lecture) that the model passes to its tools: a uuid costs about 20 tokens, a handle two. The
handle map is part of the cached object, loaded once per turn with the text, so a handle never shifts inside a turn.

Everything here is read-only and the caller's own rows. What a model names is checked again, against the database, by
the tools (routers/chat.py TurnTools.guide_row and the others): a handle or a uuid that is not the caller's resolves to
nothing, and nothing opens, builds or changes.

Cost (D4): three small queries kept per student for TTL_SECONDS: classes (id, name); guides without their text (id,
title, class, updated_at; the newest MAX_GUIDES); and ONE bounded query for the one-line summaries, the study guide of
the newest SUMMARY_GUIDES guides only (id and study_guide, nothing else, cut to a heading or a sentence here). The study
guide text of the rest is never fetched. Recent lectures are id, title, date and class only.
"""
from __future__ import annotations

import logging
import re
import weakref
from dataclasses import dataclass, field
from datetime import date
from typing import Optional

from database import get_supabase
from ids import is_uuid
from services import tutor_cache

logger = logging.getLogger(__name__)

TTL_SECONDS = 60
MAX_TOKENS = 2000
CHARS_PER_TOKEN = 3.0  # the tighter of the two estimates in the design note: the budget holds at 3.0
MAX_CHARS = int(MAX_TOKENS * CHARS_PER_TOKEN)
MAX_CLASSES = 60
MAX_GUIDES = 300  # the guides read for the index (newest first); search_library reaches all of them
SUMMARY_GUIDES = 100  # the guides whose study guide is read for a one-line summary (D4: the newest 100 only)
MAX_LECTURES = 5
CLASS_VIEW_GUIDES = 40  # a picked class's guides shown
TITLE_CHARS = 70
SUMMARY_CHARS = 90
MORE_LINE_CHARS = 56  # room kept for a "+N more" line


def _one_line(text, limit: int) -> str:
    text = " ".join(str(text or "").replace('"', "'").split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


_MARKDOWN = re.compile(r"[#*_`>|]+|^\s*(?:[-+]|\d+[.)])\s+")
_SENTENCE = re.compile(r"(.+?[.!?])(?:\s|$)")


def summary_of(study_guide: str, title: str = "") -> str:
    """One line on what a guide covers: its first heading that is not just its title, else its first sentence. Taken from
    the text with no model call. "" when the guide has no study guide text."""
    lines = [line.strip() for line in str(study_guide or "").splitlines() if line.strip()]
    wanted = " ".join(str(title or "").casefold().split())
    for line in lines:
        if line.startswith("#"):
            heading = " ".join(_MARKDOWN.sub(" ", line).split())
            if heading and heading.casefold() != wanted:
                return _one_line(heading, SUMMARY_CHARS)
    for line in lines:
        if not line.startswith("#"):
            plain = " ".join(_MARKDOWN.sub(" ", line).split())
            if plain:
                found = _SENTENCE.match(plain)
                return _one_line(found.group(1) if found else plain, SUMMARY_CHARS)
    return ""


@dataclass
class Library:
    classes: list = field(default_factory=list)  # [{"id", "name", "handle"}], by name
    guides: list = field(default_factory=list)  # [{"id", "title", "folder_id", "updated_at", "summary", "handle"}]: by class, newest first
    lectures: list = field(default_factory=list)  # [{"id", "title", "lecture_date", "folder_id", "handle"}], newest first
    handles: dict = field(default_factory=dict)  # handle -> row id, all three kinds

    def class_name(self, folder_id) -> str:
        return next((row["name"] for row in self.classes if row["id"] == folder_id), "")

    def guide(self, ref) -> Optional[dict]:
        """The row a handle or an id names in this library, or None (the tools check the database too)."""
        key = str(ref or "").strip()
        wanted = self.handles.get(key.lower(), key) if re.fullmatch(r"[cgl]\d{1,4}", key.lower()) else key
        return next((row for row in self.guides if row["id"] == wanted), None)


def _read(user_id: str, db) -> Library:
    classes = db.table("folders").select("id,name").eq("user_id", user_id).limit(MAX_CLASSES).execute().data or []
    classes = sorted(({"id": row["id"], "name": _one_line(row.get("name") or "Untitled class", TITLE_CHARS)} for row in classes),
                     key=lambda row: (row["name"].casefold(), row["id"]))
    guides = db.table("study_guides").select("id,title,folder_id,updated_at").eq("user_id", user_id) \
        .order("updated_at", desc=True).limit(MAX_GUIDES).execute().data or []
    summaries: dict = {}
    if guides:
        try:
            text = db.table("study_guides").select("id,study_guide").eq("user_id", user_id) \
                .order("updated_at", desc=True).limit(SUMMARY_GUIDES).execute().data or []
            summaries = {row["id"]: str(row.get("study_guide") or "") for row in text}
        except Exception:
            logger.warning("Tutor library summaries unavailable", exc_info=True)
    try:
        lectures = db.table("lectures").select("id,title,lecture_date,folder_id").eq("user_id", user_id) \
            .order("lecture_date", desc=True).limit(MAX_LECTURES).execute().data or []
    except Exception:  # before the lectures table exists, or any error: the library is the guides alone
        lectures = []
    order = {row["id"]: number for number, row in enumerate(classes)}
    unfiled = len(classes)
    rows = [{"id": row["id"], "title": _one_line(row.get("title") or "Untitled guide", TITLE_CHARS), "folder_id": row.get("folder_id"),
             "updated_at": str(row.get("updated_at") or ""), "summary": summary_of(summaries.get(row["id"], ""), row.get("title") or "")}
            for row in guides]
    # Deterministic: class order (by name), unfiled last, newest first inside each, id last so ties never move.
    rows.sort(key=lambda row: row["id"])
    rows.sort(key=lambda row: row["updated_at"], reverse=True)
    rows.sort(key=lambda row: order.get(row["folder_id"], unfiled))  # stable: newest first inside each class
    library = Library(classes=classes, guides=rows)
    for prefix, items in (("c", library.classes), ("g", library.guides)):
        for number, row in enumerate(items, 1):
            row["handle"] = f"{prefix}{number}"
            library.handles[row["handle"]] = row["id"]
    for number, row in enumerate(lectures, 1):
        library.lectures.append({"id": row["id"], "title": _one_line(row.get("title") or "Lecture", TITLE_CHARS),
                                 "lecture_date": str(row.get("lecture_date") or "")[:10], "folder_id": row.get("folder_id"),
                                 "handle": f"l{number}"})
        library.handles[f"l{number}"] = row["id"]
    return library


def load(user_id: str, db=None) -> Library:
    """The student's library, kept for TTL_SECONDS. A failure gives an empty library (the Tutor then answers without
    one): the index is help for the model, never a reason a turn fails. `db` is the client to read (default: the app's);
    a cached library is used only for the client it was read with."""
    db = db if db is not None else get_supabase()

    def build():
        try:
            library = _read(user_id, db)
        except Exception:
            logger.warning("Tutor library unavailable", exc_info=True)
            library = Library()
        return weakref.ref(db), library
    owner, library = tutor_cache.cached(("tutor_library", user_id), TTL_SECONDS, build)
    if owner() is not db:
        return build()[1]
    return library


def invalidate(user_id: str) -> None:
    tutor_cache.forget(user_id)


# ---- rendering ----

def _guide_line(row: dict, selected: bool) -> str:
    summary = f": {row['summary']}" if row.get("summary") else ""
    return f'  {row["handle"]} "{row["title"]}"{summary}{" (selected)" if selected else ""}'


def _fill(groups: list, room: int, cap: int) -> list:
    """Which of each group's guide lines fit, as a list of counts. Round by round: every group takes one more line in
    turn, until a line does not fit (so no class starves another), at most `cap` a group. Deterministic."""
    shown = [0] * len(groups)
    used = 0
    for rank in range(cap):
        grew = False
        for number, (_header, lines) in enumerate(groups):
            if rank < len(lines) and shown[number] == rank:
                cost = len(lines[rank]) + 1
                if used + cost > room:
                    return shown
                used += cost
                shown[number] += 1
                grew = True
        if not grew:
            break
    return shown


def _count(rows: list) -> str:
    return f"({len(rows)} guide{'' if len(rows) == 1 else 's'})"


def render(library: Library, class_id: Optional[str] = None, guide_id: Optional[str] = None) -> str:
    """The <library> text for one chat's scope. All classes (neither given): every class with its newest guides first.
    A class picked: that class's guides in full (up to CLASS_VIEW_GUIDES), the other classes as one line each. A guide
    picked: its class as a class picked, the guide marked (selected). Never more than MAX_CHARS."""
    if not library.classes and not library.guides:
        return "The student has no classes or guides yet."
    known = {row["id"] for row in library.classes}
    selected = library.guide(guide_id) if guide_id else None
    members: dict = {}
    for row in library.guides:
        members.setdefault(row["folder_id"] if row["folder_id"] in known else None, []).append(row)
    heads = [(row["id"], f'{row["handle"]} {row["name"]}', members.get(row["id"], [])) for row in library.classes]
    if members.get(None):
        heads.append((None, "No class", members[None]))
    # The class in view: the one picked, else the picked guide's (or "No class" for an unfiled one), else none (All classes).
    view = class_id if class_id in known else (None if selected is None else (selected["folder_id"] if selected["folder_id"] in known else ""))
    focus = next((entry for entry in heads if view is not None and (entry[0] == view or (view == "" and entry[0] is None))), None)
    out = ["Classes and guides: handle, title, what it covers. Dates are YYYY-MM-DD."]
    lectures = _lectures_text(library)
    room = MAX_CHARS - len(out[0]) - 1 - (len(lectures) + 1 if lectures else 0)
    if focus is None:
        groups = [(f"{head} {_count(rows)}", [_guide_line(row, False) for row in rows]) for _cid, head, rows in heads]
        room -= sum(len(header) + 1 + MORE_LINE_CHARS for header, _lines in groups)
        shown = _fill(groups, room, len(library.guides))
        for (header, lines), count, (_cid, head, _rows) in zip(groups, shown, heads):
            out.append(header)
            out.extend(lines[:count])
            if count < len(lines):
                out.append(f'  +{len(lines) - count} more in {head.split(" ", 1)[0]}: use search_library')
    else:
        cid, head, rows = focus
        header = f"{head} {_count(rows)}"
        lines = [_guide_line(row, bool(selected) and row["id"] == selected["id"]) for row in rows]
        others = [f"{h} {_count(r)}" for c, h, r in heads if c != cid]
        room -= sum(len(line) + 1 for line in others) + len(header) + 1 + MORE_LINE_CHARS
        count = _fill([(header, lines)], room, CLASS_VIEW_GUIDES)[0]
        out.append(header)
        out.extend(lines[:count])
        if count < len(lines):
            out.append(f'  +{len(lines) - count} more in {head.split(" ", 1)[0]}: use search_library')
        out.extend(others)
    if lectures:
        out.append(lectures)
    return "\n".join(out)


def _lectures_text(library: Library) -> str:
    if not library.lectures:
        return ""
    parts = []
    for row in library.lectures:
        where = library.class_name(row["folder_id"])
        parts.append(f'{row["handle"]} "{row["title"]}" {row["lecture_date"]}{f" ({where})" if where else ""}')
    return "Recent lectures: " + "; ".join(parts)


# ---- lookups the tools use ----

def search(library: Library, query: str = "", class_id: Optional[str] = None, limit: int = 15) -> list:
    """Guides of this library whose title or summary holds every word of the query (a lookup for the model to read, never
    a decision), optionally in one class: [{"handle", "title", "class", "covers"}], newest first, at most `limit`."""
    words = [word for word in re.findall(r"[\w']+", str(query or "").casefold()) if word]
    found = []
    for row in library.guides:
        if class_id and row["folder_id"] != class_id:
            continue
        text = f'{row["title"]} {row.get("summary") or ""}'.casefold()
        if all(word in text for word in words):
            found.append({"handle": row["handle"], "title": row["title"], "class": library.class_name(row["folder_id"]) or None,
                          "covers": row.get("summary") or ""})
    return found[:limit]


def handle_for(library: Library, row_id: str) -> str:
    return next((handle for handle, value in library.handles.items() if value == row_id), "")


def resolve(library: Library, ref, kind: str) -> Optional[str]:
    """The id a handle (g7) or an id names, if it is of this kind and in this library; None otherwise (a title never
    resolves). `kind` is "c", "g" or "l". The caller still reads the row from the database before using it."""
    key = str(ref or "").strip()
    if not key:
        return None
    lowered = key.lower()
    if re.fullmatch(r"[cgl]\d{1,4}", lowered):
        return library.handles.get(lowered) if lowered.startswith(kind) else None
    return key if is_uuid(key) else None
