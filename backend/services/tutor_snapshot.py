"""The student snapshot the Tutor reads every turn (TU2 item 2, CC2), and the read-only lookups its tools share.

Built server-side from the student's own rows, with no model call: exams and quizzes in the next 14 days with how
ready Learn says they are, deadlines in the next 7, grade estimates and recent drops (worded as estimates), the 5
weakest ideas and the ideas missed this week (from learning events, which TU0 turned on; quiz results where an
environment has none), recent study sessions and the explanation preference. About 300 words. Every query is
filtered to the caller's user_id, and every part fails on its own: a missing table or column (an environment before
TU0's migrations), an unreachable calendar or an empty account gives that part no lines and no heading, never an
error.

The text is kept for SNAPSHOT_SECONDS per student and day, and the Tutor sends it as its own prompt-cache block, so a
conversation reads it from the cache until the data changes (new text, new cache entry).
"""
from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from database import get_supabase
from services import tutor_cache

logger = logging.getLogger(__name__)

EXAM_DAYS = 14
DEADLINE_DAYS = 7
WEAKEST = 5
SESSIONS = 5
DROP_POINTS = 3.0  # a grade estimate that fell this many points over the last week is a "recent drop"
SNAPSHOT_SECONDS = 120
CALENDAR_SECONDS = 300  # a calendar link is a download: read it at most every 5 minutes per student
CLIP = 140
MAX_WORDS = 300

_CACHE = tutor_cache._CACHE  # the store itself (tests clear it)
_cached = tutor_cache.cached
forget = tutor_cache.forget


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


GREETING_HOURS = 48  # a greeting may mention one thing, and only if it is due this soon (Jude, TU2 round 5)


def _due_at(value, zone=timezone.utc) -> Optional[datetime]:
    """A calendar item's due time; a date alone is due at the end of that day in the student's zone (review 5, L1)."""
    text = str(value or "").strip()
    try:
        if len(text) <= 10:
            return datetime.combine(date.fromisoformat(text), datetime.max.time().replace(microsecond=0), zone)
        when = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return when if when.tzinfo else when.replace(tzinfo=timezone.utc)


def due_soon(user_id: str, now: datetime, hours: int = GREETING_HOURS, zone=timezone.utc) -> Optional[dict]:
    """The one not-done calendar item due soonest within `hours` from now, or None: {title, course, due}."""
    soonest = None
    for item in calendar_items(user_id):
        due = _due_at(item.get("due_at"), zone)
        if item.get("done") or not due or not (now <= due <= now + timedelta(hours=hours)):
            continue
        if soonest is None or due < soonest["due"]:
            soonest = {"title": _clip(item.get("title") or "Untitled", 100), "course": item.get("course") or "", "due": due}
    return soonest


def greeting_snapshot(user_id: str, now: datetime, zone=timezone.utc) -> str:
    """What a greeting's reply may use from the snapshot: one item due within 48 hours, or that nothing is. The day and
    time are the student's own (zone: routers.plans._zone, the browser's zone or the one saved with sync)."""
    soon = due_soon(user_id, now, zone=zone)
    if not soon:
        return f"Nothing is due in the next {GREETING_HOURS} hours, so a greeting gets no snapshot line."
    course = f" ({soon['course']})" if soon["course"] else ""
    local = soon["due"].astimezone(zone)
    name = getattr(zone, "key", None) or "UTC"
    return (f"Due within {GREETING_HOURS} hours, the one snapshot line a greeting may mention: {soon['title']}{course}, "
            f"due {local.strftime('%A %H:%M')} the student's time ({name}).")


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


MISSED = {"wrong", "again"}  # learning_events.outcome values that are a miss ("partly" counts half)
EVENTS_LIMIT = 1000
RECENT_DAYS = 7


def _questions_by_print(user_id: str, guide_ids: list) -> dict:
    """{(guide_id, fingerprint): question text} for the caller's own guides: Learn's questions, cards and pairs."""
    from routers.quiz import _parse_qa_pairs
    from services.learning_events import fingerprint
    if not guide_ids:
        return {}
    rows = get_supabase().table("study_guides").select("id,title,quiz_questions,flashcards,study_guide") \
        .eq("user_id", user_id).in_("id", guide_ids[:200]).execute().data or []
    found = {}
    for row in rows:
        texts = [q.get("question") for q in row.get("quiz_questions") or [] if isinstance(q, dict)]
        texts += [c.get("front") for c in row.get("flashcards") or [] if isinstance(c, dict)]
        texts += [pair["question"] for pair in _parse_qa_pairs(row.get("study_guide") or "")]
        for text in filter(None, texts):
            found.setdefault((row["id"], fingerprint(text)), (text, row.get("title") or "Untitled guide"))
    return found


def _event_ideas(user_id: str, since: Optional[str] = None) -> list:
    """Every idea the student answered in Learn, Flashcards or Quiz (public.learning_events, TU0), with how often it was
    missed: [{idea, guide, guide_id, missed, answered, last_missed}]. Raises when the table or a column is missing, so
    the caller falls back to quiz results."""
    query = get_supabase().table("learning_events").select("item_id,guide_id,outcome,occurred_at").eq("user_id", user_id)
    if since:
        query = query.gte("occurred_at", since)
    events = query.order("occurred_at", desc=True).limit(EVENTS_LIMIT).execute().data or []
    tally: dict = {}
    for event in events:
        guide_id, _, print_ = str(event.get("item_id") or "").partition(":")
        if not guide_id or not print_:
            continue
        row = tally.setdefault((guide_id, print_), {"missed": 0.0, "answered": 0, "last_missed": ""})
        row["answered"] += 1
        if event.get("outcome") in MISSED or event.get("outcome") == "partly":
            row["missed"] += 1.0 if event.get("outcome") in MISSED else 0.5
            row["last_missed"] = max(row["last_missed"], str(event.get("occurred_at") or ""))
    texts = _questions_by_print(user_id, sorted({key[0] for key in tally}))
    ideas = []
    for key, row in tally.items():
        if key not in texts:  # another student's guide, or an idea since edited away: not named
            continue
        text, title = texts[key]
        ideas.append({"idea": _clip(text), "guide": title, "guide_id": key[0], "missed": row["missed"], "answered": row["answered"],
                      "last_missed": row["last_missed"]})
    return ideas


def _quiz_ideas(user_id: str) -> list:
    """The same, from quiz attempts (routers/stats._student_results): an older environment without learning events."""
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
            missed, answered = tally.get((attempt["guide_id"], index), (0, 0))
            tally[(attempt["guide_id"], index)] = (missed + (0 if answer.get("is_correct") else 1), answered + 1)
    ids = sorted({key[0] for key in tally})
    titles = {row["id"]: row.get("title") for row in (get_supabase().table("study_guides").select("id,title")
                                                     .eq("user_id", user_id).in_("id", ids).execute().data or [])} if ids else {}
    return [{"idea": _clip(data["questions"][key[0]][key[1]].get("question")), "guide": titles.get(key[0]) or "a shared guide",
             "guide_id": key[0], "missed": missed, "answered": answered, "last_missed": ""} for key, (missed, answered) in tally.items()]


def _answered_ideas(user_id: str) -> tuple[list, str]:
    """(ideas, where from): learning events when the student has any, else quiz results. A missing table or column
    (an environment before TU0's migrations) falls back too, without an error."""
    try:
        ideas = _event_ideas(user_id)
        if ideas:
            return ideas, "learning events"
    except Exception:
        logger.info("Tutor snapshot: learning events unavailable; using quiz results", exc_info=True)
    return _quiz_ideas(user_id), "quiz results"


def _number(value) -> str:
    return str(int(value)) if float(value).is_integer() else f"{value:.1f}"


def weak_ideas(user_id: str, limit: int = WEAKEST) -> list:
    """The ideas the student misses most (learning events, else quiz results): {idea, guide, missed, answered},
    most missed first, each missed at least once."""
    ideas, _source = _answered_ideas(user_id)
    ranked = sorted((idea for idea in ideas if idea["missed"]), key=lambda idea: (-idea["missed"] / idea["answered"], -idea["missed"]))
    whole = lambda value: int(value) if float(value).is_integer() else round(value, 1)
    return [{**idea, "missed": whole(idea["missed"])} for idea in ranked[:limit]]


def recent_misses(user_id: str, today: date, limit: int = WEAKEST) -> list:
    """Ideas missed in the last RECENT_DAYS days (learning events only; [] without them), newest first."""
    since = (today - timedelta(days=RECENT_DAYS)).isoformat()
    try:
        ideas = _event_ideas(user_id, since)
    except Exception:
        return []
    missed = sorted((idea for idea in ideas if idea["last_missed"]), key=lambda idea: idea["last_missed"], reverse=True)
    return missed[:limit]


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
        .neq("session_type", "browse").order("started_at", desc=True).limit(limit).execute().data or []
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
    ideas, source = _answered_ideas(user_id)
    ranked = sorted((idea for idea in ideas if idea["missed"]), key=lambda idea: (-idea["missed"] / idea["answered"], -idea["missed"]))
    if not ranked:
        return []
    return [f"Weakest ideas (most missed, from {source}):"] + [
        f"- {item['idea']} ({item['guide']}; missed {_number(item['missed'])} of {item['answered']})" for item in ranked[:WEAKEST]]


def _recent_lines(user_id: str, today: date) -> list:
    missed = recent_misses(user_id, today)
    if not missed:
        return []
    return [f"Missed in the last {RECENT_DAYS} days:"] + [f"- {item['idea']} ({item['guide']}, {item['last_missed'][:10]})" for item in missed]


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
    _part(lines, "recent misses", lambda: _recent_lines(user_id, today))
    _part(lines, "sessions", lambda: _session_lines(user_id))
    _part(lines, "explanation preference", lambda: [f"How to explain things to them: {style}"] if (style := _style(user_id)) else [])
    # About 300 words at most (review L4): the least urgent parts (the end) go first, never leaving a bare heading.
    while lines and len(" ".join(lines).split()) > MAX_WORDS:
        lines.pop()
        while lines and lines[-1].endswith(":"):
            lines.pop()
    return "\n".join(lines) if lines else "Nothing on record yet: no upcoming exams or deadlines, quiz results or study sessions."


def snapshot(user_id: str, today: Optional[date] = None) -> str:
    today = today or datetime.now(timezone.utc).date()
    return _cached(("snapshot", user_id, today.isoformat()), SNAPSHOT_SECONDS, lambda: build_snapshot(user_id, today))


PROGRESS_DAYS = 30


def progress_facts(user_id: str, today: date) -> dict:
    """The student's own figures for the Tutor's get_progress (and a visual of their progress): the streak, study
    time and sessions and quizzes over the last PROGRESS_DAYS days, how many guides they made, and grade estimates.
    Each part is counted from the student's rows, as the Progress page counts them; a part that can't be read is
    left out, never guessed."""
    from routers.stats import activity_rows, build_activity, streak_summary
    db = get_supabase()
    facts: dict = {"window": f"figures ending in _30d cover the last {PROGRESS_DAYS} days, through {today.isoformat()}; the rest are all time"}
    offset = 0
    try:
        rows = db.table("user_profiles").select("timezone").eq("id", user_id).limit(1).execute().data or []
        if rows and rows[0].get("timezone"):
            from zoneinfo import ZoneInfo
            offset = int(datetime.now(ZoneInfo(rows[0]["timezone"])).utcoffset().total_seconds() // 60)
    except Exception:
        offset = 0
    try:
        streak = streak_summary(db, user_id, offset)
        facts["current_streak_days"] = int(streak.get("current_streak") or 0)
        facts["longest_streak_days"] = int(streak.get("longest_streak") or 0)
    except Exception:
        logger.warning("progress_facts: streak unavailable", exc_info=True)
    try:
        sessions, attempts, guides = activity_rows(db, user_id, attempts_limit=500)
        since = today - timedelta(days=PROGRESS_DAYS - 1)
        days = [day for day in build_activity(sessions, [], guides, {}, today, offset)["days"] if day["date"] >= str(since)]
        facts["study_minutes_30d"] = sum(day["minutes"] for day in days)
        facts["days_studied_30d"] = sum(1 for day in days if day["minutes"] > 0)
        recent = [row for row in attempts if (_day(row.get("completed_at")) or date.min) >= since and isinstance(row.get("score"), (int, float))]
        facts["quizzes_taken_30d"] = len(recent)
        if recent:
            facts["average_quiz_score_percent_30d"] = round(sum(row["score"] for row in recent) / len(recent))
    except Exception:
        logger.warning("progress_facts: activity unavailable", exc_info=True)
    try:
        made = db.table("study_guides").select("id", count="exact").eq("user_id", user_id).limit(1).execute()
        if isinstance(made.count, int):
            facts["guides_made_all_time"] = made.count
    except Exception:
        logger.warning("progress_facts: guide count unavailable", exc_info=True)
    try:
        grades = grade_estimates(user_id, today)
        if grades:
            facts["grade_estimates"] = [{"course": str(item["course"])[:40], "percent": item["estimate"]} for item in grades]
    except Exception:
        logger.warning("progress_facts: grades unavailable", exc_info=True)
    return facts


def progress_card(facts: dict, today: date) -> Optional[dict]:
    """A share card of the student's own figures, built here from progress_facts with no model: every number on it is
    one the server read (study time is shown in hours). None when fewer than two figures could be read."""
    items = []
    if isinstance(facts.get("current_streak_days"), int):
        longest = facts.get("longest_streak_days")
        items.append({"value": str(facts["current_streak_days"]), "unit": "days", "label": "Study streak",
                      **({"detail": f"Longest {longest} days"} if isinstance(longest, int) and longest else {})})
    if isinstance(facts.get("study_minutes_30d"), int):
        days = facts.get("days_studied_30d")
        items.append({"value": f"{facts['study_minutes_30d'] / 60:.1f}".rstrip("0").rstrip("."), "unit": "hours", "label": "Time studied",
                      **({"detail": f"On {days} of {PROGRESS_DAYS} days"} if isinstance(days, int) else {})})
    if isinstance(facts.get("average_quiz_score_percent_30d"), int):
        taken = facts.get("quizzes_taken_30d")
        items.append({"value": f"{facts['average_quiz_score_percent_30d']}%", "label": "Average quiz score",
                      **({"detail": f"Across {taken} quizzes"} if isinstance(taken, int) else {})})
    if isinstance(facts.get("guides_made_all_time"), int):
        items.append({"value": str(facts["guides_made_all_time"]), "unit": "guides", "label": "Study guides made"})
    for grade in (facts.get("grade_estimates") or [])[:1]:
        if isinstance(grade.get("percent"), (int, float)):
            items.append({"value": f"{round(grade['percent'])}%", "label": f"{grade.get('course') or 'Class'} grade estimate"[:40]})
    if isinstance(facts.get("quizzes_taken_30d"), int):
        items.append({"value": str(facts["quizzes_taken_30d"]), "unit": "quizzes", "label": "Quizzes taken"})
    items = items[:6]
    if len(items) < 2:
        return None
    start = today - timedelta(days=PROGRESS_DAYS - 1)
    title = f"My last {PROGRESS_DAYS} days on Cordia"
    note = f"{start:%b} {start.day} to {today:%b} {today.day}, {today.year}, from my Cordia study log"
    return {"kind": "stats", "title": title, "alt": f"{title}: " + "; ".join(f"{item['label']} {item['value']}{(' ' + item['unit']) if item.get('unit') else ''}" for item in items),
            "stats": {"headline": title, "items": items, "note": note}}
