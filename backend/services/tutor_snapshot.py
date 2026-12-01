"""The student snapshot the Tutor reads every turn (TU2 item 2, CC2), and the read-only lookups its tools share.

Built server-side from the student's own rows, with no model call: exams and quizzes in the next 14 days with how
ready Learn says they are, deadlines in the next 7, grade estimates and recent drops (worded as estimates), the 5
weakest ideas, recent study sessions and the learning-style preference. About 300 words. Every query is filtered to
the caller's user_id, and every part fails on its own: a missing table or column (learning events and
student_memory before TU0's migrations), an unreachable calendar or an empty account gives that part no lines, never
an error.

The text is kept for SNAPSHOT_SECONDS per student and day, and the Tutor sends it as its own prompt-cache block, so a
conversation reads it from the cache until the data changes (new text, new cache entry).
"""
from __future__ import annotations

import logging
import threading
import time
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from database import get_supabase

logger = logging.getLogger(__name__)

EXAM_DAYS = 14
DEADLINE_DAYS = 7
WEAKEST = 5
SESSIONS = 5
DROP_POINTS = 3.0  # a grade estimate that fell this many points over the last week is a "recent drop"
SNAPSHOT_SECONDS = 120
CALENDAR_SECONDS = 300  # a calendar link is a download: read it at most every 5 minutes per student
CLIP = 140

_CACHE: dict = {}
_CACHE_GUARD = threading.Lock()
_CACHE_LIMIT = 2_000


def _cached(key, seconds: int, build):
    now = time.monotonic()
    with _CACHE_GUARD:
        hit = _CACHE.get(key)
        if hit and now - hit[0] < seconds:
            return hit[1]
    value = build()
    with _CACHE_GUARD:
        if len(_CACHE) >= _CACHE_LIMIT:
            for stale in [k for k, (at, _v) in _CACHE.items() if now - at >= CALENDAR_SECONDS]:
                _CACHE.pop(stale, None)
            if len(_CACHE) >= _CACHE_LIMIT:
                _CACHE.clear()
        _CACHE[key] = (now, value)
    return value


def forget(user_id: str) -> None:
    """Drop a student's cached snapshot and calendar (after the Tutor changed something of theirs)."""
    with _CACHE_GUARD:
        for key in [key for key in _CACHE if key[1] == user_id]:
            _CACHE.pop(key, None)


def _clip(text, limit: int = CLIP) -> str:
    text = " ".join(str(text or "").split())
    return text if len(text) <= limit else text[: limit - 1].rsplit(" ", 1)[0] + "…"


def _day(value) -> Optional[date]:
    try:
        return date.fromisoformat(str(value or "")[:10])
    except ValueError:
        return None


# ---- the lookups (the Tutor's read-only tools use these too) ----

def calendar_items(user_id: str) -> list:
    """The student's deadlines (routers/calendar.calendar_for), [] when none is connected or it can't be read."""
    def read():
        from routers.calendar import calendar_for
        try:
            return list((calendar_for(user_id) or {}).get("items") or [])
        except Exception:
            logger.warning("Tutor snapshot: calendar unavailable", exc_info=True)
            return []
    return _cached(("calendar", user_id), CALENDAR_SECONDS, read)


def upcoming(user_id: str, today: date, days: int, kinds: Optional[set] = None) -> list:
    """Items not done, due from today through `days` ahead, soonest first: {title, type, due, course}."""
    found = []
    for item in calendar_items(user_id):
        due = _day(item.get("due_at"))
        if item.get("done") or not due or not (today <= due <= today + timedelta(days=days)):
            continue
        if kinds and item.get("type") not in kinds:
            continue
        found.append({"title": _clip(item.get("title") or "Untitled", 100), "type": item.get("type") or "event",
                      "due": due.isoformat(), "course": item.get("course") or None})
    return sorted(found, key=lambda item: item["due"])


def _learn_readiness(guide: dict) -> Optional[int]:
    """Learn's readiness for a guide from its saved levels (web/lib/learnEngine.mjs readiness): mastered counts fully,
    familiar half, learning a little. None when it has no questions."""
    from routers.quiz import _parse_qa_pairs
    questions = guide.get("quiz_questions") if isinstance(guide.get("quiz_questions"), list) else []
    total = len(questions) or len(_parse_qa_pairs(guide.get("study_guide") or ""))
    if not total:
        return None
    levels = ((guide.get("flashcard_progress") or {}).get("learn") or {}).get("levels") or {}
    weights = {1: 0.15, 2: 0.5, 3: 1.0}
    score = sum(weights.get(int(entry.get("l") or 0), 0) for entry in levels.values() if isinstance(entry, dict)
                and str(entry.get("l") or "0").isdigit())
    return max(0, min(100, round(100 * score / total)))


def exams_with_readiness(user_id: str, today: date) -> list:
    """Exams and quizzes in the next 14 days, each with its review set's Learn readiness when it has one (the exam's
    "<exam>: review" guide, or a guide Learn was given that test date)."""
    exams = upcoming(user_id, today, EXAM_DAYS, {"exam", "quiz"})
    if not exams:
        return []
    guides = get_supabase().table("study_guides").select("id,title,study_guide,quiz_questions,flashcard_progress") \
        .eq("user_id", user_id).order("updated_at", desc=True).limit(300).execute().data or []
    for exam in exams:
        review = f"{exam['title'].strip()}: review".lower()
        guide = next((g for g in guides if str(g.get("title") or "").strip().lower() == review), None) or next(
            (g for g in guides if (((g.get("flashcard_progress") or {}).get("learn") or {}).get("test_date") or "")[:10] == exam["due"]), None)
        if guide:
            exam["guide"] = {"id": guide["id"], "title": guide.get("title") or "Untitled guide"}
            exam["readiness"] = _learn_readiness(guide)
    return exams


def quiz_scores(user_id: str, guide_id: Optional[str] = None, limit: int = 5) -> list:
    """The latest quiz and Retain scores: {guide_id, guide, score, date}."""
    db = get_supabase()
    query = db.table("quiz_attempts").select("guide_id,score,completed_at").eq("user_id", user_id)
    if guide_id:
        query = query.eq("guide_id", guide_id)
    attempts = query.order("completed_at", desc=True).limit(limit).execute().data or []
    ids = sorted({row["guide_id"] for row in attempts if row.get("guide_id")})
    titles = {row["id"]: row.get("title") for row in (db.table("study_guides").select("id,title").eq("user_id", user_id)
                                                     .in_("id", ids).execute().data or [])} if ids else {}
    return [{"guide_id": row.get("guide_id"), "guide": titles.get(row.get("guide_id")) or "a shared guide",
             "score": row.get("score"), "date": str(row.get("completed_at") or "")[:10]} for row in attempts]


def weak_ideas(user_id: str, limit: int = WEAKEST) -> list:
    """The ideas the student misses most in their quizzes (routers/stats._student_results): {idea, guide, missed,
    answered}, most missed first, each missed at least once."""
    from routers.stats import _student_results
    data = _student_results(user_id)
    tally: dict = {}
    for attempt in data["attempts"]:
        questions = data["questions"].get(attempt.get("guide_id"))
        if not isinstance(questions, list):
            continue
        for answer in attempt.get("answers") or []:
            index = answer.get("question_index") if isinstance(answer, dict) else None
            if not isinstance(index, int) or not (0 <= index < len(questions)) or not isinstance(questions[index], dict):
                continue
            key = (attempt["guide_id"], index)
            missed, answered = tally.get(key, (0, 0))
            tally[key] = (missed + (0 if answer.get("is_correct") else 1), answered + 1)
    ranked = sorted(((m, a, key) for key, (m, a) in tally.items() if m), key=lambda row: (-row[0] / row[1], -row[0]))[:limit]
    ids = sorted({key[0] for _m, _a, key in ranked})
    titles = {row["id"]: row.get("title") for row in (get_supabase().table("study_guides").select("id,title")
                                                     .eq("user_id", user_id).in_("id", ids).execute().data or [])} if ids else {}
    return [{"idea": _clip(data["questions"][key[0]][key[1]].get("question")), "guide": titles.get(key[0]) or "a shared guide",
             "guide_id": key[0], "missed": missed, "answered": answered} for missed, answered, key in ranked]


def grade_estimates(user_id: str, today: date) -> list:
    """A rough current grade per Canvas course from its graded work (points earned over points possible, no group
    weights), and how it moved over the last week: {course, estimate, week_ago}. [] without Canvas."""
    db = get_supabase()
    rows = db.table("canvas_assignments").select("canvas_course_id,score,points_possible,canvas_updated_at") \
        .eq("user_id", user_id).not_.is_("score", "null").limit(1000).execute().data or []
    if not rows:
        return []
    names = {row["canvas_course_id"]: row.get("course_code") or row.get("name") or "a course"
             for row in db.table("canvas_courses").select("canvas_course_id,name,course_code").eq("user_id", user_id).execute().data or []}
    week_ago = today - timedelta(days=7)
    by_course: dict = {}
    for row in rows:
        points = row.get("points_possible")
        if not isinstance(points, (int, float)) or points <= 0 or not isinstance(row.get("score"), (int, float)):
            continue
        course = by_course.setdefault(row["canvas_course_id"], [0.0, 0.0, 0.0, 0.0])
        course[0] += row["score"]
        course[1] += points
        updated = _day(row.get("canvas_updated_at"))
        if not updated or updated <= week_ago:
            course[2] += row["score"]
            course[3] += points
    found = []
    for course_id, (earned, possible, earned_before, possible_before) in by_course.items():
        found.append({"course": names.get(course_id, "a course"), "estimate": round(100 * earned / possible),
                      "week_ago": round(100 * earned_before / possible_before) if possible_before else None})
    return sorted(found, key=lambda item: item["course"])


def recent_sessions(user_id: str, limit: int = SESSIONS) -> list:
    db = get_supabase()
    rows = db.table("study_sessions").select("session_type,started_at,duration_seconds,guide_id").eq("user_id", user_id) \
        .order("started_at", desc=True).limit(limit).execute().data or []
    ids = sorted({row["guide_id"] for row in rows if row.get("guide_id")})
    titles = {row["id"]: row.get("title") for row in (db.table("study_guides").select("id,title").eq("user_id", user_id)
                                                     .in_("id", ids).execute().data or [])} if ids else {}
    return [{"kind": row.get("session_type") or "study", "date": str(row.get("started_at") or "")[:10],
             "minutes": round((row.get("duration_seconds") or 0) / 60), "guide": titles.get(row.get("guide_id"))} for row in rows]


def _style(user_id: str) -> str:
    from services.guidance import style_instruction
    return _clip(style_instruction(user_id), 300)


# ---- the snapshot ----

def _part(lines: list, name: str, build) -> None:
    try:
        lines.extend(build())
    except Exception:  # one missing table or column never takes the rest down
        logger.warning("Tutor snapshot: %s unavailable", name, exc_info=True)


def _exam_lines(user_id: str, today: date) -> list:
    exams = exams_with_readiness(user_id, today)
    if not exams:
        return []
    out = [f"Exams and quizzes in the next {EXAM_DAYS} days:"]
    for exam in exams[:5]:
        days = (date.fromisoformat(exam["due"]) - today).days
        when = "today" if days == 0 else "tomorrow" if days == 1 else f"in {days} days ({exam['due']})"
        ready = (f"; Learn readiness about {exam['readiness']}% on {exam['guide']['title']}" if exam.get("readiness") is not None
                 else "; no review set in Learn yet")
        out.append(f"- {exam['title']}" + (f" ({exam['course']})" if exam.get("course") else "") + f", {when}{ready}")
    return out


def _deadline_lines(user_id: str, today: date) -> list:
    due = [item for item in upcoming(user_id, today, DEADLINE_DAYS) if item["type"] not in {"exam", "quiz"}]
    if not due:
        return []
    return [f"Deadlines in the next {DEADLINE_DAYS} days:"] + [
        f"- {item['title']}" + (f" ({item['course']})" if item.get("course") else "") + f", due {item['due']}" for item in due[:6]]


def _grade_lines(user_id: str, today: date) -> list:
    grades = grade_estimates(user_id, today)
    if not grades:
        return []
    out = ["Grade estimates (rough, from graded Canvas work; not official grades):"]
    for item in grades[:6]:
        drop = (f"; down about {item['week_ago'] - item['estimate']} points this week"
                if item.get("week_ago") is not None and item["week_ago"] - item["estimate"] >= DROP_POINTS else "")
        out.append(f"- {item['course']}: about {item['estimate']}%{drop}")
    return out


def _weak_lines(user_id: str) -> list:
    weak = weak_ideas(user_id)
    if not weak:
        return []
    return ["Weakest ideas (most missed in quizzes):"] + [
        f"- {item['idea']} ({item['guide']}; missed {item['missed']} of {item['answered']})" for item in weak]


def _session_lines(user_id: str) -> list:
    sessions = recent_sessions(user_id)
    if not sessions:
        return []
    return ["Recent study sessions:"] + [
        f"- {item['date']}: {item['kind']}" + (f" on {item['guide']}" if item.get("guide") else "") + (f", {item['minutes']} min" if item["minutes"] else "")
        for item in sessions]


def build_snapshot(user_id: str, today: date) -> str:
    lines: list = []
    _part(lines, "exams", lambda: _exam_lines(user_id, today))
    _part(lines, "deadlines", lambda: _deadline_lines(user_id, today))
    _part(lines, "grades", lambda: _grade_lines(user_id, today))
    _part(lines, "weak ideas", lambda: _weak_lines(user_id))
    _part(lines, "sessions", lambda: _session_lines(user_id))
    _part(lines, "learning style", lambda: [f"Learning-style preference: {style}"] if (style := _style(user_id)) else [])
    return "\n".join(lines) if lines else "Nothing on record yet: no upcoming exams or deadlines, quiz results or study sessions."


def snapshot(user_id: str, today: Optional[date] = None) -> str:
    today = today or datetime.now(timezone.utc).date()
    return _cached(("snapshot", user_id, today.isoformat()), SNAPSHOT_SECONDS, lambda: build_snapshot(user_id, today))
