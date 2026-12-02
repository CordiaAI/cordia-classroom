"""The student's own material that a "Help me remember" trick can link to (feedback item 6).

Looks across the student's other study guides (ones they already know well first), their lecture
transcripts and their Tutor chats for passages that share the question's key words, and returns
the top few as short snippets. Every query is filtered to the student's own rows; anything that
fails or finds nothing gives an empty list, and the trick is written without context.
"""

from __future__ import annotations

import logging
import re

from services.text_processing import without_import_lines

logger = logging.getLogger(__name__)

MAX_LINKS = 3
_SNIPPET = 240
_STOP = {
    "about", "after", "also", "among", "and", "because", "been", "before", "being", "between", "both",
    "called", "could", "does", "during", "each", "from", "have", "into", "many", "more", "most", "much",
    "only", "other", "over", "same", "some", "such", "than", "that", "their", "them", "then", "there",
    "these", "they", "this", "those", "through", "under", "until", "used", "very", "were", "what",
    "when", "where", "which", "while", "whose", "will", "with", "would", "your", "years", "year",
}


def key_terms(question: str, answer: str, limit: int = 6) -> list:
    """Distinctive words from the question and answer, longest first (names and terms beat filler)."""
    seen, terms = set(), []
    for word in re.findall(r"[A-Za-z][A-Za-z'\-]{3,}", f"{question} {answer}"):
        low = word.lower().strip("'-")
        if low in _STOP or low in seen:
            continue
        seen.add(low)
        terms.append(low)
    return sorted(terms, key=len, reverse=True)[:limit]


_SEARCHED = 20000  # the part of a saved text that is read for a sentence
_MARKUP_ROOM = 4 * _SEARCHED  # read before markup is removed, so tags and image markers do not eat into _SEARCHED
# Neither alternative can run past another "<" or "[": a run of "<" or "[IMG:" is one short failed
# attempt per character. (<[^>]+> and \[IMG:[^\]]*\] rescan the rest of the text from each one.)
_MARKUP = re.compile(r"<[^<>]+>|\[IMG:[^\]\[]*\]")


def _snippet(text: str, terms: list) -> tuple:
    """(hits, the sentence that shares the most key words), from plain text."""
    best, best_hits = "", 0
    for sentence in re.split(r"(?<=[.!?])\s+|\n+", _MARKUP.sub(" ", (text or "")[:_MARKUP_ROOM])[:_SEARCHED]):
        low = sentence.lower()
        hits = sum(1 for term in terms if term in low)
        if hits > best_hits:
            best, best_hits = sentence.strip(), hits
    return best_hits, best[:_SNIPPET]


def _familiar(entry) -> bool:
    """An idea at Familiar or Mastered, read the way classroom_study.level_of reads it (not imported:
    that module reaches class and LMS code, which the MCP routes that load this must never reach)."""
    if not isinstance(entry, dict) or entry.get("archived"):
        return False
    level = entry.get("l")
    return level >= 2 if isinstance(level, int) else entry.get("known") is True


def _known_well(db, user_id: str, guide_ids: list) -> dict:
    """Per guide, how many of its ideas the student has at Familiar or Mastered."""
    if not guide_ids:
        return {}
    try:
        rows = db.table("guide_progress").select("guide_id, progress").eq("user_id", user_id).in_("guide_id", guide_ids).execute().data or []
    except Exception:
        return {}
    return {
        row["guide_id"]: sum(1 for entry in (row.get("progress") or {}).values() if _familiar(entry))
        for row in rows if isinstance(row.get("progress"), dict)
    }


def _search(db, table: str, columns: str, user_id: str, terms: list, exclude: str = ""):
    query = (db.table(table).select(columns).eq("user_id", user_id)
             .text_search("search_doc", " or ".join(terms), options={"type": "websearch", "config": "english"}))
    if exclude:
        query = query.neq("id", exclude)
    return query.limit(6).execute().data or []


def related_material(db, user_id: str, guide_id: str, question: str, answer: str) -> list:
    """Up to three [{kind, id, title, snippet}] from the student's other material, best first, then up
    to two things they shared about themselves (kind 'memory')."""
    terms = key_terms(question, answer)
    if not terms:
        return []
    found = []
    try:
        guides = _search(db, "study_guides", "id, title, notes, study_guide, external_source_id, created_at", user_id, terms, exclude=guide_id)
        known = _known_well(db, user_id, [g["id"] for g in guides])
        for guide in guides:
            hits, text = _snippet(without_import_lines(guide.get("notes") or "", guide) or guide.get("study_guide") or "", terms)
            if hits:
                # A guide the student already knows well is the better anchor: one bonus hit.
                found.append({"kind": "guide", "id": guide["id"], "title": guide.get("title") or "Study guide",
                              "snippet": text, "_score": hits + (1 if known.get(guide["id"]) else 0)})
    except Exception:
        logger.warning("Memory context: guides unavailable", exc_info=True)
    try:
        for lecture in _search(db, "lectures", "id, title, transcript", user_id, terms):
            hits, text = _snippet(lecture.get("transcript") or "", terms)
            if hits:
                found.append({"kind": "lecture", "id": lecture["id"], "title": lecture.get("title") or "Lecture",
                              "snippet": text, "_score": hits})
    except Exception:
        logger.warning("Memory context: lectures unavailable", exc_info=True)
    try:
        def saved(columns, live_only):
            query = db.table("tutor_chats").select(columns).eq("user_id", user_id)
            if live_only:
                query = query.is_("deleted_at", "null")  # before the 20 newest are taken: deleted chats must not crowd out live ones
            return query.order("updated_at", desc=True).limit(20).execute().data or []
        try:
            chats = saved("id, title, messages", True)
        except Exception as error:
            from services.tutor_sessions import is_missing_saved_chats_schema  # here: no LMS or class code
            if not is_missing_saved_chats_schema(error):
                raise  # logged below; the trick goes without Tutor chats this time
            chats = saved("id, title, messages", False)  # before migration 20261130120000 there is no deleted_at
        for chat in chats:
            messages = [m for m in (chat.get("messages") or []) if isinstance(m, dict)]
            said = " ".join(str(m.get("text") or m.get("content") or "") for m in messages)
            hits, text = _snippet(said, terms)
            if hits >= 2:  # a passing word in a long chat is not a link
                # Chats saved since T5 keep no title until the student names one: the first question is it.
                first = next((str(m.get("text") or "") for m in messages if m.get("role") == "user" and m.get("text")), "")
                found.append({"kind": "tutor", "id": chat["id"], "title": chat.get("title") or " ".join(first.split())[:80] or "Tutor chat",
                              "snippet": text, "_score": hits})
    except Exception:
        logger.warning("Memory context: Tutor chats unavailable", exc_info=True)
    found.sort(key=lambda item: item["_score"], reverse=True)
    picked = [{key: value for key, value in item.items() if key != "_score"} for item in found[:MAX_LINKS]]
    return picked + _about_you(db, user_id, terms)


_ABOUT_TITLES = {"tutor": "What you told the Tutor", "assistant": "What you told your Assistant"}


def _about_you(db, user_id: str, terms: list) -> list:
    """Up to two things the student shared about themselves (public.student_memory, written by the
    Tutor and mirrored from the Assistant): ones that share a key word first, then interests and goals.
    The trick may use one as an anchor only when it fits."""
    try:
        rows = (db.table("student_memory").select("id, source, category, value").eq("user_id", user_id)
                .order("updated_at", desc=True).limit(50).execute().data or [])
    except Exception:
        return []  # before migration 20261121130000
    def rank(row):
        low = str(row.get("value") or "").lower()
        return (sum(1 for term in terms if term in low), row.get("category") in ("interest", "goal"))
    rows = sorted(rows, key=rank, reverse=True)
    return [{"kind": "memory", "id": row["id"], "title": _ABOUT_TITLES.get(row.get("source"), "About you"),
             "snippet": str(row.get("value") or "")[:_SNIPPET]}
            for row in rows[:2] if row.get("value") and (rank(row)[0] or rank(row)[1])]
