"""POST /chat: every Tutor message, from the web app and the extension side panel.

In the web app's Tutor (a session) one agent decides every message (TU2, services/tutor_agent): a Claude Haiku tool-use
loop with every action as a tool, at most eight steps a turn. The tools below are thin wrappers over the routers they
call, each scoped to the caller's own rows: read-only lookups (their results go back to the model), opening a study
tool, guide, class or page, the visual, outline-edit and study-plan actions, the app actions, a choice question, and
F6b's build offers. No word pattern routes a message before the model does.

F6b's rules hold: the Tutor model decides when the student is asking for a Learn set or practice problems (its
build_guide or practice tool), and the Tutor offers one button that names the tool and the selected material
(tool_reply). It never builds on its own: only a pressed button (ChatRequest.tool) runs _run_tool, without asking the
model, starting with one line naming what it is making and the material it is making it from.

The extension's side panel (no session) keeps its single grounded answer with the practice tool, so its /chat contract
is unchanged; a browser command (capture / find material), an explicit Organize, Edit outline or build mode, and a
Retain explanation run as before.
"""
import hashlib
import secrets
import logging
import os
import re
from difflib import SequenceMatcher
import threading
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Optional
from urllib.parse import urlencode

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from auth_utils import get_user_id
from ids import is_uuid, require_uuid
from database import get_supabase
from rate_limit import limiter, user_allowance
from routers import connectors, folders, guides, practice, quiz, smart_notes
from routers.quiz import _parse_qa_pairs, start_quiz_warmup
from schemas import ChatRequest, ChatResponse
from services import tutor_deadline
from services.entitlements import record as _record_use, require
from services.guidance import learning_guidance, style_instruction
from services.llm import (
    OUTLINE_EDIT_TIMEOUT, RICH_TEXT_FORMAT, TUTOR_TOOL_TIMEOUT, TUTOR_TOOLS, ToolRequest, answer_question, edit_outline, explain_retain_answer, generate_practice_guide,
    generate_study_guide, write_visual_text, study_guide_is_complete, study_guide_to_flashcards,
)
from services import crisis_events, saved_chats, study_helper, tutor_agent, tutor_crisis, tutor_library, tutor_snapshot, tutor_status
from services.text_processing import chunk_text, clean_text, html_to_text, without_import_lines
from services.tutor_voice import plain_opening
from services.tutor_sessions import (
    DEFAULT_SKILL, TUTOR_SAFETY_POLICY, claim_tutor_turn, complete_tutor_turn, fail_tutor_turn,
    public_tutor_session, queue_browser_command, tutor_skill_instruction, wait_for_browser_result,
)

router = APIRouter(tags=["tutor"])
logger = logging.getLogger(__name__)

MAX_CONTENT_LENGTH = 500_000
TUTOR_CONTEXT_TOKENS = int(os.getenv("CLASSROOM_TUTOR_CONTEXT_TOKENS", "128000"))
TUTOR_RESERVED_TOKENS = 6_000
CONTEXT_FULL = "context_window_full"
# The source on a general answer (no material selected), shown instead of "Based on <material>".
GENERAL_SOURCE = {"type": "general", "title": "General knowledge, not your study material"}
PAGES = {
    "dashboard": ("/dashboard", "Dashboard"), "library": ("/library", "Library"), "calendar": ("/calendar", "Calendar"),
    "progress": ("/progress", "Progress"), "settings": ("/settings", "Settings"), "canvas": ("/canvas", "Canvas"),
    "assistant": ("/assistant", "Assistant"),
}
GUIDE_TABS = {"flashcards": "/flashcards/study?guideId={id}", "quiz": "/quiz/{id}", "practice": "/practice/{id}"}
WEEK_LINK = {"href": "/week", "label": "Plan my week"}


def _pane(tool: str, guide: Optional[dict] = None) -> dict:
    """The study tool a reply opens, which the web chat shows in a pane beside the conversation
    (ChatResponse.pane): learn, flashcards, quiz, practice, outline (a guide opened with no tab) or week,
    with the guide it opens on and that guide's title and class for the pane's header. The reply's link
    stays as it was, so a client without panes opens the tool's page as before."""
    pane = {"tool": tool}
    if guide:
        pane.update({"guide_id": guide["id"], "title": guide.get("title") or "Untitled guide", "class_id": guide.get("folder_id")})
    return pane


BROWSER_SKILLS = {
    "capture": ("capture_current_page", "Working in the browser side panel now. Keep it open while I read the current page."),
    "find_material": ("find_material_current_page", "Looking for relevant study material linked from the current page."),
}


@dataclass
class Material:
    """What the student asked about: an owned guide or note, an attached file or page, or nothing."""
    content: str
    source: Optional[dict] = None
    guide: Optional[dict] = None
    note: Optional[dict] = None

    @property
    def owned(self) -> dict:
        return self.guide or self.note or {}

    @property
    def title(self) -> str:
        return (self.source or {}).get("title") or "Study Material"


# A guide read as material: where it came from too, so lines an import wrote about itself stay out (without_import_lines).
GUIDE_MATERIAL_COLUMNS = "id,title,folder_id,study_guide,notes,source_url,external_source_id,created_at"


def _owned_row(table: str, columns: str, row_id: str, user_id: str, kind: str) -> dict:
    require_uuid(row_id, f"{kind} ID")
    result = get_supabase().table(table).select(columns).eq("id", row_id).eq("user_id", user_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail=f"{kind.capitalize()} not found")
    return result.data[0]


def _assignment_text(user_id: str, key: str) -> tuple[str, Optional[dict]]:
    """The assignment's instructions and rubric, so the Tutor can check work against each criterion."""
    from routers.plans import canvas_detail
    detail = canvas_detail(user_id, key)
    if not detail:
        return "", None
    criteria = "\n".join(
        f"{index}. {c.get('description') or ''} ({c.get('points') or 0} pts)" + (f": {c['long_description']}" if c.get("long_description") else "")
        for index, c in enumerate(detail.get("rubric") or [], 1))
    from services import docs_sync, github_sync
    try:
        draft = docs_sync.draft_text(user_id, key)
    except HTTPException:
        draft = ""  # Docs unreachable: the Tutor still has the instructions and rubric.
    try:
        code = github_sync.repo_text(user_id, key)
    except HTTPException:
        code = ""  # GitHub unreachable: same.
    text = "\n\n".join(filter(None, [
        f"ASSIGNMENT: {detail.get('title') or 'Assignment'}" + (f" ({detail['points_possible']} points)" if detail.get("points_possible") else ""),
        f"INSTRUCTIONS:\n{detail['description']}" if detail.get("description") else "",
        f"RUBRIC CRITERIA (numbered):\n{criteria}" if criteria else "",
        f"THE STUDENT'S DRAFT (linked Google Doc):\n{draft[:60000]}" if draft.strip() else "",
        f"THE STUDENT'S CODE (linked GitHub repo):\n{code}" if code.strip() else "",
    ]))
    return text, {"type": "assignment", "id": key, "title": detail.get("title") or "Assignment"}


def _load_material(body: ChatRequest, user_id: str) -> Material:
    """A saved guide or note is read from the database; the client's copy is only a fallback."""
    material = _load_owned_material(body, user_id)
    if not body.assignment_key:
        return material
    tutor_status.note_step("Checking Canvas for your assignment")
    text, source = _assignment_text(user_id, body.assignment_key)
    if not text:
        return material
    # The assignment comes first; anything else the student picked (a draft, guide or file) follows it.
    work = f"\n\nALSO SELECTED BY THE STUDENT:\n{material.content}" if material.content.strip() else ""
    return Material((text + work)[:MAX_CONTENT_LENGTH], material.source or source, guide=material.guide, note=material.note)


def _load_owned_material(body: ChatRequest, user_id: str) -> Material:
    sent = (body.content or "")[:MAX_CONTENT_LENGTH]
    if body.guide_id:
        guide = _owned_row("study_guides", GUIDE_MATERIAL_COLUMNS, body.guide_id, user_id, "guide")
        text = guide.get("study_guide") or without_import_lines(guide.get("notes") or "", guide) or sent
        source = {"type": "study_guide", "id": guide["id"], "title": guide.get("title") or "Study Guide"}
        return Material(text[:MAX_CONTENT_LENGTH], source, guide=guide)
    if body.note_id:
        note = _owned_row("smart_notes", "id,title,folder_id,content", body.note_id, user_id, "note")
        text = html_to_text(note.get("content") or sent)
        source = {"type": "smartnote", "id": note["id"], "title": note.get("title") or "Untitled Notes"}
        return Material(text[:MAX_CONTENT_LENGTH], source, note=note)
    if body.context_title and sent:
        source = {"type": "browser" if body.context_url else "file", "title": body.context_title.strip() or "Attached file"}
        if body.context_url:
            source["url"] = body.context_url
        return Material(sent, source)
    return Material(sent)


def record(user_id: str, feature: str, *args, **kwargs) -> None:
    """Charge one use after success: never for a request that passed its 60 s cap (services/tutor_deadline)."""
    if tutor_deadline.expired():
        logger.warning("Late Tutor finish: not charged")
        return
    _record_use(user_id, feature, *args, **kwargs)


def _finish(user_id: str, turn: Optional[dict], response: ChatResponse) -> ChatResponse:
    """Save the reply to the Tutor session (when there is one) and return it with the updated session."""
    if not turn:
        return response
    tutor_deadline.raise_if_expired()  # a late finish must not overwrite the turn the deadline already failed
    row = complete_tutor_turn(user_id, turn, response.model_dump(exclude_none=True))
    return response.model_copy(update={"skill": turn["active_skill"], "session": public_tutor_session(row)})


def _run_browser_skill(user_id: str, turn: Optional[dict], skill: str, question: str) -> ChatResponse:
    if not turn or not public_tutor_session(turn)["browser_available"]:
        return _finish(user_id, turn, ChatResponse(
            answer="Open the Cordia Classroom browser side panel, then try the browser request again.",
            action="browser_unavailable",
        ))
    command, answer = BROWSER_SKILLS[skill]
    queue_browser_command(user_id, turn, command, question)
    row = wait_for_browser_result(user_id, turn, answer)
    return ChatResponse(answer=answer, action="browser_command_queued", skill=skill, session=public_tutor_session(row))


def _unshared_note(moved) -> str:
    """The sentence a move adds when the guide stopped being shared with its old class (move_guide's unshared_from)."""
    old_class = moved.get("unshared_from") if isinstance(moved, dict) else None
    return f" No longer shared with {old_class}." if isinstance(old_class, str) and old_class.strip() else ""


def _organize(material: Material, class_id: Optional[str], authorization: str) -> ChatResponse:
    if not material.owned:
        return ChatResponse(answer="Choose a study guide or note to organize.")
    if not class_id:
        return ChatResponse(answer="Choose the destination class before organizing this material.")
    moved = None
    if material.guide:
        moved = guides.move_guide(material.guide["id"], guides.MoveGuideRequest(folder_id=class_id), authorization)
    else:
        smart_notes.update_note(material.note["id"], smart_notes.UpdateNoteRequest(folder_id=class_id), authorization)
    return ChatResponse(
        answer=f"Moved {(material.source or {}).get('title') or 'the material'} to the selected class.{_unshared_note(moved)}",
        action="organized_material",
    )  # S1b: no "Based on" chip: moving a guide reads none of its text


def _build_practice(user_id: str, material: Material, focus: str = "") -> tuple:
    practice = generate_practice_guide(material.content, learning_guidance(user_id), focus=focus)
    if not practice:
        raise HTTPException(status_code=502, detail="Cordia could not create practice problems from this material")
    cards = study_guide_to_flashcards(practice)
    if not cards or not study_guide_is_complete(practice):
        raise HTTPException(status_code=502, detail="Cordia received incomplete practice problems. Please try again.")
    return practice, cards


def _build_guide(user_id: str, material: Material, focus: str = "") -> tuple:
    """A guide asks about everything its material teaches (one question per concept), so a focus never narrows it."""
    guide = generate_study_guide(chunk_text(clean_text(material.content)), learning_guidance=learning_guidance(user_id))
    cards = study_guide_to_flashcards(guide or "")
    if not guide or not cards or not study_guide_is_complete(guide):
        raise HTTPException(status_code=502, detail="Cordia could not build a complete guide from this material")
    return guide, cards


# feature -> (title suffix, name used when saving fails, builder)
GUIDE_KINDS = {
    "practice": ("Practice Problems", "Practice guide", _build_practice),
    "guide": ("Study Guide", "Study guide", _build_guide),
}


def _check_picked_class(user_id: str, body: ChatRequest) -> None:
    """A class the student picked must be theirs (one inherited from the material already is)."""
    if body.class_id:
        guides.require_own_folder(get_supabase(), user_id, body.class_id)


def _create_guide(user_id: str, material: Material, class_id: Optional[str], feature: str, step: str = "",
                  focus: str = "") -> ChatResponse:
    """Build a guide or practice set from the selected material and save it beside its source.
    step: what the student is shown while it builds (a tool's confirm line). focus: the topic practice is on."""
    tutor_deadline.allow_build()  # a build may run to the longer build cap (services/tutor_deadline)
    require(user_id, feature)
    suffix, saved_name, build = GUIDE_KINDS[feature]
    tutor_status.note_step(step or ("Building your study guide" if feature == "guide" else "Building your practice set"))
    study_guide, flashcards = build(user_id, material, focus)
    source = material.source or {}
    payload = {
        "user_id": user_id,
        "folder_id": class_id,
        "title": f"{material.title} — {suffix}",
        "study_guide": study_guide,
        "flashcards": flashcards,
        "source_type": source.get("type"),
        "source_title": material.title,
        "source_id": source.get("id"),
        "source_url": source.get("url") or (material.guide or {}).get("source_url"),
    }
    if material.guide:
        payload["source_guide_id"] = material.guide["id"]
    tutor_deadline.raise_if_expired()  # past the cap: the student has the 504, so nothing is saved or charged
    created = get_supabase().table("study_guides").insert(payload).execute()
    if not created.data:
        raise HTTPException(status_code=500, detail=f"{saved_name} could not be saved")
    tutor_deadline.raise_if_expired()
    record(user_id, feature)
    saved = created.data[0]
    start_quiz_warmup(saved, user_id)
    location = " in the same class" if saved.get("folder_id") else " in Study Guides"
    return ChatResponse(
        answer=f"Created {saved['title']}{location}.",
        action="created_guide",
        guide={"id": saved["id"], "title": saved["title"], "folder_id": saved.get("folder_id")},
        # New practice problems open on the Practice board beside the chat.
        pane=_pane("practice", saved) if feature == "practice" else None,
        source=material.source,
    )


def _visual(user_id: str, question: str, material: Material, timeout: float = TUTOR_TOOL_TIMEOUT, retries: int = 1) -> Optional[ChatResponse]:
    """A visual the student described: the Tutor writes its text and the app draws it (web /api/visual)."""
    tutor_status.note_step("Drawing a diagram")
    written = write_visual_text(question, material.content, timeout=timeout, retries=retries)
    if not written:
        tutor_status.retract_step("Drawing a diagram")  # nothing was drawn: the answer carries on as text
        return None
    record(user_id, "tutor")
    return ChatResponse(
        answer=f"Here's a visual: {written['title']}." if written["title"] else "Here's a visual.",
        action="visual",
        visual=written,
        source=material.source,
    )


# ---- The Tutor as a study helper (services/study_helper): a test to study for gets a plan with buttons ----

BUILD_WINDOW = timedelta(minutes=15)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _student_zone(user_id: str, time_zone: Optional[str]):
    """The student's zone as the study-plan routes find it (routers.plans._zone: the browser's, else the one saved with
    sync, else UTC); an unknown name is UTC here rather than an error."""
    from routers.plans import _zone
    try:
        return _zone(user_id, time_zone or None)
    except Exception:
        return timezone.utc


def _today(body: ChatRequest) -> date:
    if body.local_date:
        try:
            return date.fromisoformat(body.local_date)
        except ValueError:
            pass
    return datetime.now(timezone.utc).date()


def _upcoming_exams(user_id: str, today: date) -> tuple[list, bool]:
    """The student's own exams and quizzes still ahead (from their calendar) and whether one is connected."""
    from routers.calendar import calendar_for
    try:
        calendar = calendar_for(user_id) or {}
    except Exception:  # an unreachable calendar never blocks the plan
        return [], False
    exams = [item for item in calendar.get("items") or []
             if item.get("type") in {"exam", "quiz"} and not item.get("done") and str(item.get("due_at") or "")[:10] >= today.isoformat()]
    return sorted(exams, key=lambda item: str(item.get("due_at"))), bool(calendar.get("connected"))


def _last_plan(turn: Optional[dict]) -> Optional[dict]:
    """The study plan in the Tutor's latest reply, so a follow-up ("it's on Friday", "make a Learn for it") continues it."""
    for message in reversed(((turn or {}).get("messages") or [])[:-1]):
        if message.get("role") in {"ai", "assistant"}:
            return message.get("study_plan")
    return None


def _owned_guide(user_id: str, guide_id: str, columns: str = "id,title,folder_id") -> Optional[dict]:
    try:
        return _owned_row("study_guides", columns, guide_id, user_id, "guide")
    except HTTPException:
        return None


def _saved_test_date(user_id: str, guide_id: str, today: date) -> Optional[date]:
    """The test date already set in Learn for this guide, when it's still ahead."""
    row = _owned_guide(user_id, guide_id, "id,flashcard_progress") or {}
    saved = str(((row.get("flashcard_progress") or {}).get("learn") or {}).get("test_date") or "")
    try:
        when = date.fromisoformat(saved)
    except ValueError:
        return None
    return when if when >= today else None


def _study_plan(body: ChatRequest, user_id: str, question: str, material: Material, carried: Optional[dict] = None) -> ChatResponse:
    """A short plan for a test with real buttons: start the check-in in Learn, or build the set first."""
    today = _today(body)
    when = study_helper.parse_test_date(question, today)
    exams, connected = _upcoming_exams(user_id, today)
    carried = carried or {}
    exam = next((item for item in exams if item.get("id") == (carried.get("exam") or {}).get("key")), None) \
        or study_helper.match_exam(question, exams, when)
    # The Tutor's picker usually has something selected; it counts only when it fits the test the student named.
    named = study_helper.topic_words(question) | study_helper.topic_words(f"{(exam or {}).get('title') or ''} {(exam or {}).get('course') or ''}")
    fits = lambda title: not named or study_helper.shared_topics(named, title) > 0
    guide = _owned_guide(user_id, carried["guide"]["id"]) if (carried.get("guide") or {}).get("id") else None
    if not guide and material.guide and fits(material.title):
        guide = material.guide
    if not guide:
        owned = get_supabase().table("study_guides").select("id,title,updated_at").eq("user_id", user_id) \
            .order("updated_at", desc=True).limit(300).execute().data or []
        guide = study_helper.match_guide(question, owned, exam)
    if not when and exam:
        when = date.fromisoformat(str(exam["due_at"])[:10])
    if not when and guide:
        when = _saved_test_date(user_id, guide["id"], today)
    from_material = material.title if material.content.strip() and not material.guide and fits(material.title) else ""
    answer, plan = study_helper.plan_reply(today=today, when=when, guide=guide, exam=exam,
                                           material_title=from_material, canvas_connected=connected)
    used = from_material or (guide and material.guide and guide["id"] == material.guide["id"])
    # Its build button names the exact material too, so its press is checked like an offer's (review F6b round 4).
    for action in plan.get("actions") or []:
        if action.get("kind") == "build" and _picked(material):
            action["material"] = _picked(material)
    return ChatResponse(answer=answer, action="study_plan", study_plan=plan, source=material.source if used else None)


def _recent_build(user_id: str, material: Material, title: str) -> Optional[dict]:
    """The same set built from the same material moments ago (a second tab, a double send), to open instead."""
    since = (datetime.now(timezone.utc) - BUILD_WINDOW).isoformat()
    query = get_supabase().table("study_guides").select("id,title,folder_id").eq("user_id", user_id).eq("title", title) \
        .eq("source_title", material.title).gte("created_at", since)
    if (material.source or {}).get("id"):
        query = query.eq("source_id", material.source["id"])
    rows = query.order("created_at", desc=True).limit(1).execute().data or []
    return rows[0] if rows else None


# ---- The Tutor's tools (services/llm.TUTOR_TOOLS) ----

TOOL_KINDS = {"build_guide": "guide", "practice": "practice"}
TOOL_WHAT = {"guide": "a Learn set", "practice": "practice problems"}
# What the student picked in this chat (the guide in view, a note, an attached file, the side panel's open page), as the
# button names it so the press sends the same material: the web app's picker key for each.
PICKED = {"study_guide": "guide", "smartnote": "note", "file": "attachment", "browser": "browser"}


# The confirm line names the material at most this long, so the whole line is one Tutor step
# (services/tutor_status.MAX_STEP_CHARS) and "Starting now." is never cut off.
CONFIRM_TITLE_CHARS = 60


def _clip(text, limit: int) -> str:
    """One line of at most `limit` characters, cut between words with "…" when it is longer."""
    text = " ".join(str(text or "").split()).strip(" .,;:")
    if len(text) <= limit:
        return text
    cut = text[: limit - 1]
    return (cut.rsplit(" ", 1)[0] if " " in cut else cut).rstrip(" .,;:") + "…"


def confirm_line(kind: str, source_title: str, what: str = "") -> str:
    """The one line a build starts with, so nothing is ever built silently. It names the material the set is really
    built from, never a topic; `what`, when given, is what the offer said it makes (flashcards, a quiz)."""
    line = f"Making {what or TOOL_WHAT[kind]} from {_clip(source_title, CONFIRM_TITLE_CHARS) or 'your material'}"
    return f"{line} Starting now." if line.endswith("…") else f"{line}. Starting now."


def _picked(material: Material) -> Optional[dict]:
    """The exact material selected in this chat, as an offer's button names it: {"key", "id", "title", "hash"}, the
    hash a short digest of all four over the content the server read (review F6b round 4). A press sends the hash
    back (ChatRequest.material_hash) and builds only when what is selected now has the same one. None when nothing is
    selected."""
    kind = PICKED.get((material.source or {}).get("type"))
    if not kind or not material.content.strip():
        return None
    identity = {"key": kind, "id": material.source.get("id"), "title": material.title}
    # A guide is named by its notes, which a press never changes; the study guide and cards a press builds onto it
    # would otherwise make its second press look like another material (review J3).
    content = (material.guide.get("notes") or "") if material.guide else material.content
    digest = hashlib.sha256("\0".join([kind, str(identity["id"] or ""), material.title, content]).encode("utf-8"))
    return {**identity, "hash": digest.hexdigest()[:16]}


# ---- A study tool asked for on the guide selected in this chat (Jude, F6b round 3) ----
# What the tool is called in a reply, and what the offer's button says it makes when the guide can't open it yet.
OPEN_NAMES = {"learn": "Learn", "flashcards": "Flashcards", "quiz": "Quiz", "practice": "Practice"}
OPEN_MAKES = {"learn": "a Learn set", "flashcards": "flashcards", "quiz": "a quiz", "practice": "practice problems"}
PROBLEMS_PER_SET = 10  # routers/practice.PROBLEMS_PER_SET: the practice board opens only a whole saved set


def asked_tool(request_name: str, opens) -> str:
    """Which study tool the student asked for: practice for the practice tool; for build_guide, the tool the model said
    the student wants (its `opens` argument: learn, flashcards or quiz), Learn when it named none (TU2 review M2: no
    word pattern decides it)."""
    if request_name == "practice":
        return "practice"
    return opens if isinstance(opens, str) and opens in {"learn", "flashcards", "quiz"} else "learn"


def _readiness(user_id: str, guide_id: str) -> dict:
    return _owned_guide(user_id, guide_id, "id,study_guide,flashcards,quiz_questions,practice_state") or {}


def guide_opens(user_id: str, guide_id: str, tool: str) -> bool:
    """Whether opening the tool on the guide generates and spends nothing, from the guide's own stored row (the
    caller's only), with no model call: Quiz needs its saved quiz_questions (without them routers/quiz._load_quiz makes
    them: a quiz_distractors call and an ai_quiz count); Learn needs those and a study_guide (without one Learn's page
    makes a study set); Flashcards needs its flashcards; Practice its saved practice_state set of ten problems
    (routers/practice). False means opening would need a generation first."""
    row = _readiness(user_id, guide_id)
    if tool == "flashcards":
        # Its cards, or the question-and-answer pairs they are made from with no model call (Jude, F6b round 4 part 2).
        return bool(row.get("flashcards")) or bool(_parse_qa_pairs(row.get("study_guide") or ""))
    if tool == "practice":
        problems = (row.get("practice_state") or {}).get("problems")
        return isinstance(problems, list) and len(problems) == PROBLEMS_PER_SET
    if tool == "learn" and not str(row.get("study_guide") or "").strip():
        return False
    return bool(row.get("quiz_questions"))


def cards_from_pairs(user_id: str, guide_id: str) -> None:
    """Flashcards opened on a guide that has question-and-answer pairs but no saved cards: the cards are those pairs,
    saved on the caller's own row with no model call and no usage record, so the Flashcards page has them to show."""
    row = _readiness(user_id, guide_id)
    if row.get("flashcards"):
        return
    cards = [{"front": pair["question"], "back": pair["answer"]} for pair in _parse_qa_pairs(row.get("study_guide") or "")]
    if cards:
        tutor_deadline.raise_if_expired()
        get_supabase().table("study_guides").update({"flashcards": cards}).eq("id", guide_id).eq("user_id", user_id).execute()


def open_tool(tool: str, guide: dict, when: Optional[date], today: date, source: Optional[dict], user_id: str = "") -> ChatResponse:
    """Open a study tool on a guide: the reply's link (as before) and T6's pane beside the conversation. Flashcards
    on a guide with only its pairs get their cards first (cards_from_pairs)."""
    if tool == "flashcards" and user_id:
        cards_from_pairs(user_id, guide["id"])
    if tool == "learn":
        return _open_learn(guide, when, today, source)
    title = guide.get("title") or "your guide"
    return ChatResponse(
        answer=f"Opening {OPEN_NAMES[tool]} for {title}.",
        action="navigate",
        link={"href": GUIDE_TABS[tool].format(id=guide["id"]), "label": title},
        pane=_pane(tool, guide),
        guide={"id": guide["id"], "title": title, "folder_id": guide.get("folder_id")},
        source=source,
    )


def _attach_reply(what: str, when: Optional[date] = None, plan: Optional[dict] = None, turn: bool = True) -> ChatResponse:
    """Nothing to build from is selected or named: an Attach notes button. The student can attach what they have; the Tutor
    never sends them to a picker for something it could answer, quiz or offer itself."""
    plan = plan or {}
    attach = {"guide": None, "test_date": when.isoformat() if when else None, "exam": plan.get("exam"),
              "actions": [{"kind": "attach", "label": "Attach notes"}]}
    return ChatResponse(answer=f"Attach your notes and I'll make {what} from them.", action="needs_material", study_plan=attach if turn else None)


def tool_reply(request: ToolRequest, material: Material, turn: Optional[dict], user_id: str = "", question: str = "",
               today: Optional[date] = None, tool: str = "", open_ready: bool = True, answer: str = "") -> ChatResponse:
    """What the Tutor says when its model offers a build: it never builds. With material selected, a short line and one
    button that names the tool and the material (pressing it sends ChatRequest.tool with that material, and _run_tool
    builds); with nothing selected, an Attach notes button. Nothing is looked up: the topic is never used to pick a
    source. The extension's side panel (no session) can't show a button, so it gets the line alone.
    A guide selected in the chat: the tool asked for (Learn, Flashcards, Quiz or Practice) opens on it at once, in the
    pane, when the guide already has what that tool uses (guide_opens) and open_ready is true; otherwise the button names
    that build (or that open) and the guide, and the press opens the tool after it builds."""
    what = TOOL_WHAT[TOOL_KINDS[request.name]]
    picked = _picked(material)
    if not turn:
        return ChatResponse(answer=f"I can make {what} from your material in the Cordia web app's Tutor.", action="needs_material")
    if not picked:
        return _attach_reply(what)
    title = _clip(material.title, CONFIRM_TITLE_CHARS) or "your material"
    button = {"kind": "build", "tool": request.name, "material": picked}
    label = f"Make {what} from {title}"
    if material.guide:
        tool = tool or asked_tool(request.name, (request.arguments or {}).get("opens"))
        if open_ready and guide_opens(user_id, material.guide["id"], tool):
            today = today or datetime.now(timezone.utc).date()
            # The test date the student gave, else the one this chat's last study plan has (never its guide).
            planned = (_last_plan(turn) or {}).get("test_date")
            when = study_helper.parse_test_date(question, today) or (date.fromisoformat(planned) if planned else None)
            return open_tool(tool, material.guide, when, today, None, user_id)  # S1: no passages read, so no chip
        # A guide that already opens the tool, offered without opening (TU2 round 7, the check unsure or no): the
        # button says what its press does, which is open it (_run_tool opens what is ready and builds nothing).
        label = (f"Open {OPEN_NAMES[tool]} on {title}" if not open_ready and guide_opens(user_id, material.guide["id"], tool)
                 else f"Make {OPEN_MAKES[tool]} from {title}")
        if tool != "practice":
            button.update({"tool": "build_guide", "open": tool})
    button.update({"label": label, "prompt": label})
    return ChatResponse(answer=answer or "I can do that. Press the button to start.", action="offer_tool",
                        study_plan={"guide": None, "test_date": None, "exam": None, "actions": [button]})  # S1b: an offer reads no passage, so no chip


def _open_learn(guide: dict, when: Optional[date], today: date, source: Optional[dict]) -> ChatResponse:
    title = guide.get("title") or "your guide"
    return ChatResponse(
        answer=f"Opening Learn for {title}. It starts with a short check-in quiz.",
        action="navigate",
        link={"href": study_helper.learn_href(guide["id"], when, today), "label": f"Learn for {title}"},
        pane=_pane("learn", guide),
        guide={"id": guide["id"], "title": title, "folder_id": guide.get("folder_id")},
        source=source,
    )


def _run_tool(body: ChatRequest, user_id: str, question: str, request: ToolRequest, material: Material,
              class_id: Optional[str], turn: Optional[dict]) -> ChatResponse:
    """Run the Tutor tool a pressed button named (ChatRequest.tool; never the model on its own): build a Learn set
    (build_guide) or practice problems (practice) from the material selected in this chat, starting with one line that
    names what is being made and the material it is made from. Nothing selected: nothing is looked up or guessed. A
    Learn set for a guide opens Learn on it (a guide already is one), and the same set built from the same material
    moments ago is opened instead of built twice. The build counts as a guide or practice set, as it always has."""
    kind = TOOL_KINDS[request.name]
    source = material if material.content.strip() else None
    today = _today(body)
    plan = _last_plan(turn) or {}
    when = study_helper.parse_test_date(question, today)
    if not when and plan.get("test_date"):
        when = date.fromisoformat(plan["test_date"])
    if not source:
        return _attach_reply(TOOL_WHAT[kind], when, plan, bool(turn))
    # The tool the press opens after it builds (Learn unless the offer named Flashcards or Quiz).
    opens = "practice" if kind == "practice" else (body.open_tool or "learn")
    line = confirm_line(kind, source.title, OPEN_MAKES[opens])
    if source.guide:
        guide = source.guide
        # Ready (a second press, another chat's press): it opens, nothing is built.
        if guide_opens(user_id, guide["id"], opens):
            return open_tool(opens, guide, when, today, None, user_id)  # S1b: only opened, none of its text read: no chip
        # Practice on a guide: the board's own verified set of ten, saved on that guide (review F6b round 4, M3).
        if opens == "practice":
            _check_picked_class(user_id, body)
            tutor_status.note_step(line)
            practice.practice_set_for_guide(user_id, guide["id"])
            opened = open_tool("practice", guide, when, today, source.source)
            return opened.model_copy(update={"answer": f"{line}\n\n{opened.answer}"})
        # Learn or Quiz on a guide that has its questions but not its saved quiz: that quiz, made once on the same
        # guide (routers/quiz._load_quiz, counted as opening it always was), never a new guide (round 4, M2).
        if opens in {"learn", "quiz"} and _parse_qa_pairs(guide.get("study_guide") or ""):
            tutor_status.note_step(line)
            quiz._load_quiz(get_supabase(), guide["id"], user_id)
            opened = open_tool(opens, guide, when, today, source.source)
            return opened.model_copy(update={"answer": f"{line}\n\n{opened.answer}"})
        # Flashcards, Learn or Quiz on a guide with no pairs at all (notes only): its study guide, cards and (for Learn
        # and Quiz) saved questions, built once on that same guide, never a new one (Jude, F6b round 4 parts 2 and 3).
        if opens in {"flashcards", "learn", "quiz"}:
            _check_picked_class(user_id, body)
            return _build_on_guide(user_id, source, guide, line, when, today, opens)
    _check_picked_class(user_id, body)
    # A double send or a second tab: the set made from this material moments ago opens instead (round 4, L4: any tool).
    recent = _recent_build(user_id, source, f"{source.title} — {GUIDE_KINDS[kind][0]}")
    if recent:
        return open_tool(opens, recent, when, today, None, user_id)  # S1b: only opened: no chip
    # Practice from a note, a file or a page: the practice guide and its board's verified set of ten, saved together in
    # this one press (round 4 part 2).
    if kind == "practice":
        return _practice_from_material(user_id, source, class_id, line, when, today)
    made = _create_guide(user_id, source, class_id, kind, step=line)
    if kind == "guide" and turn:
        opened = open_tool(opens, made.guide, when, today, source.source)
        return opened.model_copy(update={"answer": f"{line}\n\n{opened.answer}"})
    return made.model_copy(update={"answer": f"{line}\n\n{made.answer}"})


PRACTICE_SOURCE = "practice"


def _practice_from_material(user_id: str, source: Material, class_id: Optional[str], line: str, when: Optional[date],
                            today: date) -> ChatResponse:
    """One press, one spend: the board's verified set of ten (routers/practice._practice_set: require, generate,
    verify, record "practice" once) is made first, then the practice guide is saved with it in one insert, so a failed
    set leaves no guide behind and Practice opens ready. A failure is said in the reply; a retry builds again."""
    tutor_deadline.allow_build()
    tutor_status.note_step(line)
    try:
        board = practice._practice_set(user_id, source.content, source.title, None)
    except HTTPException as error:
        if error.status_code in {402, 403, 429}:  # a plan limit: the client shows the upgrade, as for any build
            raise
        return ChatResponse(answer=f"I couldn't make practice problems from {source.title}: {error.detail}", action="build_failed",
                            source=source.source)
    meta = source.source or {}
    title = f"{source.title} — {GUIDE_KINDS['practice'][0]}"
    payload = {
        # source_type "practice": a practice set, not notes waiting for a study set, so opening this guide's page, Learn,
        # Quiz or Flashcards never makes one by itself (web/lib/studySet.mjs isPracticeSet; review J1). Its notes keep
        # the material, which Practice's own Regenerate reads.
        "user_id": user_id, "folder_id": class_id, "title": title, "notes": source.content, "study_guide": "", "flashcards": [],
        "source_type": PRACTICE_SOURCE, "source_title": source.title, "source_id": meta.get("id"),
        "source_url": meta.get("url") or (source.guide or {}).get("source_url"),
        "practice_state": {**board, "title": title, "progress": {}},
    }
    tutor_deadline.raise_if_expired()
    created = get_supabase().table("study_guides").insert(payload).execute()
    if not created.data:
        raise HTTPException(status_code=503, detail="Practice guide could not be saved")
    saved = created.data[0]
    opened = open_tool("practice", saved, when, today, source.source)
    return opened.model_copy(update={"answer": f"{line}\n\n{opened.answer}"})


def _build_on_guide(user_id: str, source: Material, guide: dict, line: str, when: Optional[date], today: date,
                    opens: str = "flashcards") -> ChatResponse:
    """A study guide and its cards made from a notes-only guide's own notes and saved on that same guide, the caller's
    own row (counted as one guide build, as a new guide's build was); for Learn and Quiz its questions too
    (routers/quiz._load_quiz, as a new guide's warmup made them). Its notes are never touched. Then the tool opens on
    that same guide. A failed build leaves the guide as it was and says why."""
    tutor_deadline.allow_build()
    require(user_id, "guide")
    tutor_status.note_step(line)
    rows = get_supabase().table("study_guides")
    try:
        study_guide, cards = GUIDE_KINDS["guide"][2](user_id, source, "")
    except HTTPException as error:
        if error.status_code in {402, 403, 429}:  # a plan limit: the client shows the upgrade, as for any build
            raise
        return ChatResponse(answer=f"I couldn't make {OPEN_MAKES[opens]} from {source.title}: {error.detail}", action="build_failed",
                            source=source.source)
    # What is on the row now, to put back if the questions fail; cards the student already has are kept.
    current = _readiness(user_id, guide["id"])
    before = {"study_guide": current.get("study_guide") or "", "flashcards": current.get("flashcards") or []}
    built = {"study_guide": study_guide, **({} if before["flashcards"] else {"flashcards": cards})}
    quiz_before = None  # the quiz questions the guide had; _load_quiz writes some only when it had none

    def restore() -> dict:
        """What the row held before this build. Quiz questions are put back only when the build wrote some (they
        differ from what the guide had), so a build that wrote none changes nothing."""
        if opens in {"learn", "quiz"}:
            try:
                now = quiz._guide_columns(get_supabase(), guide["id"], user_id, "quiz_questions").get("quiz_questions")
            except Exception:
                now = quiz_before
            if now != quiz_before:
                return {**before, "quiz_questions": quiz_before}
        return before
    tutor_deadline.raise_if_expired()
    rows.update(built).eq("id", guide["id"]).eq("user_id", user_id).execute()
    if opens in {"learn", "quiz"}:
        try:
            quiz_before = quiz._guide_columns(get_supabase(), guide["id"], user_id, "quiz_questions").get("quiz_questions")
            tutor_deadline.raise_if_expired()
            quiz._load_quiz(get_supabase(), guide["id"], user_id)
        except tutor_deadline.DeadlineExpired:  # the cap passed mid-build: the guide goes back to what it was
            get_supabase().table("study_guides").update(restore()).eq("id", guide["id"]).eq("user_id", user_id).execute()
            raise
        except Exception as error:  # the questions failed: the guide goes back to exactly what it was
            get_supabase().table("study_guides").update(restore()).eq("id", guide["id"]).eq("user_id", user_id).execute()
            reason = error.detail if isinstance(error, HTTPException) else "its questions could not be made. Try again."
            return ChatResponse(answer=f"I couldn't make {OPEN_MAKES[opens]} from {source.title}: {reason}", action="build_failed",
                                source=source.source)
    if tutor_deadline.expired():  # the cap passed after the guide was written: put it back, charge nothing
        get_supabase().table("study_guides").update(restore()).eq("id", guide["id"]).eq("user_id", user_id).execute()
        raise tutor_deadline.DeadlineExpired()
    record(user_id, "guide")
    if opens == "flashcards":
        start_quiz_warmup({**guide, "study_guide": study_guide}, user_id)
    opened = open_tool(opens, guide, when, today, source.source)
    return opened.model_copy(update={"answer": f"{line}\n\n{opened.answer}"})


# One build per student, tool and material at a time (review L4). A claim taken before any model call: a second
# press of the same build waits here, then _run_tool finds the first one's result (guide_opens or _recent_build) and
# opens it. It holds within this server process (uvicorn runs one worker, with sync routes on its thread pool); it does
# not span two machines, which would need a shared claim (a table or an advisory lock), deliberately not added here.
_CLAIMS: dict = {}
_CLAIMS_GUARD = threading.Lock()
CLAIM_WAIT_SECONDS = 180


@contextmanager
def _press_claim(user_id: str, tool: str, opens: str, material_hash: str):
    key = (user_id, tool, opens, material_hash)
    with _CLAIMS_GUARD:
        lock, users = _CLAIMS.get(key, (threading.Lock(), 0))
        _CLAIMS[key] = (lock, users + 1)
    held = lock.acquire(timeout=CLAIM_WAIT_SECONDS)
    try:
        yield
    finally:
        if held:
            lock.release()
        with _CLAIMS_GUARD:
            lock, users = _CLAIMS[key]
            if users <= 1:
                _CLAIMS.pop(key, None)
            else:
                _CLAIMS[key] = (lock, users - 1)


def _material_changed(body: ChatRequest, user_id: str, question: str, material: Material, turn: Optional[dict]) -> ChatResponse:
    """A press whose material is no longer what is selected: nothing is built; a fresh offer (or the pick-a-guide line,
    or the tool opened at once on a ready guide) for what is selected now."""
    tool = "practice" if body.tool == "practice" else (body.open_tool or "learn")
    fresh = tool_reply(ToolRequest(body.tool, {}), material, turn, user_id, question, _today(body), tool=tool)
    # A press with no hash is a button saved before material identities (an earlier chat), not a changed selection.
    why = "What's selected changed since that button" if body.material_hash else "That button is from an earlier chat"
    return fresh.model_copy(update={"answer": f"{why}, so I made nothing. {fresh.answer}"})


def _verified_retain_context(body: ChatRequest, content: str):
    """A missed practice question the Tutor explains must still match the guide it came from."""
    retain = body.retain_context
    if not retain:
        return None
    if not body.guide_id:
        raise HTTPException(status_code=400, detail="A Retain explanation requires its study guide")
    if retain.options and (retain.selected_answer not in retain.options or retain.correct_answer not in retain.options):
        raise HTTPException(status_code=400, detail="Retain answers do not match the question choices")
    if retain.selected_answer == retain.correct_answer:
        raise HTTPException(status_code=400, detail="This Retain answer is already correct")

    def normalized(text: str) -> str:
        return re.sub(r"\s+", " ", text).casefold()

    source = normalized(content)
    if normalized(retain.question) not in source or normalized(retain.correct_answer) not in source:
        raise HTTPException(status_code=409, detail="This Retain question no longer matches the selected guide")
    return retain


# Voice mode (the web app's voice view): the reply is spoken sentence by sentence, so it is written to be heard.
# Presentation only; the facts and grounding rules are the same. The web app leaves links and code out of what
# it speaks (web/lib/voiceMode.mjs), so the reply keeps them for the chat and says where they are.
VOICE_REPLY_STYLE = (
    "This reply is spoken aloud in a voice conversation, so write it to be heard: short, plain sentences; no markdown, "
    "headings, bullet symbols, numbered lines or tables; say a list or a table as ordinary sentences (first, next, "
    "finally). Never read out a link or code: keep it in the reply and say \"I've put that in the chat.\""
)


def _estimated_tokens(*texts: str) -> int:
    return int(sum(len(text or "") for text in texts) / 3.5) + 1


def _tutor_tools(body: ChatRequest, skill: Optional[str], turn: Optional[dict]) -> Optional[list]:
    """The tools the Tutor model may call on this message: in a conversation (Explain, Retain, Auto), never while it
    explains a missed Retain answer or works on an assignment. The web app's Tutor gets both; the extension's side
    panel only practice, since a Learn set lives in the web app and the panel shows only text."""
    if skill not in {"explain", "retain", None} or body.retain_context or body.assignment_key:
        return None
    return TUTOR_TOOLS if turn else [tool for tool in TUTOR_TOOLS if tool["function"]["name"] == "practice"]


def _tutor_reply(body: ChatRequest, user_id: str, question: str, material: Material,
                 skill: Optional[str], turn: Optional[dict], class_id: Optional[str] = None) -> ChatResponse:
    require(user_id, "tutor")
    if material.source and material.content.strip():
        tutor_status.note_step(f"Reading {material.title}")
    guidance = "\n".join(filter(None, [
        learning_guidance(user_id),
        style_instruction(user_id),
        tutor_skill_instruction(skill),
        TUTOR_SAFETY_POLICY,
        VOICE_REPLY_STYLE if body.voice else "",
    ]))
    # The session's last message is the question being answered now.
    earlier = ((turn or {}).get("messages") or [])[:-1]
    retain = _verified_retain_context(body, material.content)
    if retain:
        answer = explain_retain_answer(
            question=retain.question,
            options=retain.options,
            selected_answer=retain.selected_answer,
            correct_answer=retain.correct_answer,
            context=material.content,
            conversation=earlier,
            learning_guidance=guidance,
        )
    else:
        # Clients without a server session (the extension) send their own history.
        history = [message.model_dump() for message in body.history] if not turn else []
        if history:
            used = _estimated_tokens(material.content[:25000], guidance, question, *(message["text"] for message in history))
            if used > TUTOR_CONTEXT_TOKENS - TUTOR_RESERVED_TOKENS:
                raise HTTPException(status_code=413, detail=CONTEXT_FULL)
        answer = answer_question(
            question=question,
            context=material.content,
            mode=body.mode,
            learning_guidance=guidance,
            conversation=history or earlier,
            allow_clarification=skill in {"explain", "retain", None},
            rich_text=body.rich_text and not body.voice,
            full_history=bool(history),
            tools=_tutor_tools(body, skill, turn),
        )
        if isinstance(answer, ToolRequest):
            # The student asked for a set to study with: a button to make it (never a build), not an answer. Not
            # counted as a Tutor use.
            return tool_reply(answer, material, turn, user_id, question, _today(body))
    record(user_id, "tutor")
    return ChatResponse(answer=plain_opening(answer), source=material.source)


def _edit_outline(user_id: str, material: Material, question: str, timeout: float = OUTLINE_EDIT_TIMEOUT,
                  retries: int = 1) -> Optional[ChatResponse]:
    """Change the selected guide's outline as the student asked and save it; None when nothing changed."""
    guide = material.guide
    before = guide.get("notes") or ""
    edited = edit_outline(before, question, guide.get("study_guide") or "", timeout=timeout, retries=retries)
    # Nothing changed (it wasn't really an edit): the Tutor answers it as a question instead.
    if not edited or edited["notes"].strip() == before.strip():
        return None
    tutor_deadline.raise_if_expired()
    get_supabase().table("study_guides").update({"notes": edited["notes"]}).eq("id", guide["id"]).eq("user_id", user_id).execute()
    record(user_id, "tutor")
    summary = edited["summary"] or "Done."
    return ChatResponse(
        answer=f"{summary} Your outline is updated.",
        action="outline_updated",
        guide={"id": guide["id"]},
        source=material.source,
    )


# ---- The Tutor as one agent (TU2): every action is a tool, and the model decides ----

NEW_CHAT_LABEL = "Continue in a new chat"
RECORD_LINK = {"href": "/library", "label": "Record lecture"}
MATERIAL_KINDS = {"study_guide": "a guide", "smartnote": "notes", "file": "an attached file", "browser": "a page from the browser",
                  "connector": "a connected app", "assignment": "a Canvas assignment"}
LIST_GUIDES = 25
SCHEDULE_ITEMS = 15
READ_GUIDE_CHARS = 3_000  # read_guide: the start of a guide's text
READ_SECTION_CHARS = 4_000  # read_guide: one section
MAX_OFFERED = 3  # offer_set: guides one offer gives a button


def _choice(question: str, options: list) -> ChatResponse:
    """A question with 2 to 4 options as plain buttons, in the study plan's actions shape (each sends its label)."""
    actions = [{"kind": "choice", "label": option, "prompt": option} for option in options]
    return ChatResponse(answer=question, action="ask_choice", study_plan={"guide": None, "test_date": None, "exam": None, "actions": actions})


def _new_chat_action(question: str) -> dict:
    """"Continue in a new chat": the full Tutor page opens on a new General chat, nothing selected (general=1, review L8),
    with the message in its box."""
    return {"kind": "link", "label": NEW_CHAT_LABEL, "href": "/tutor?" + urlencode({"ask": question[:500], "general": "1"})}


def _text(value, limit: int = 200) -> str:
    return " ".join(str(value or "").split())[:limit]


OUT_OF_TURN = "That needs more time than this reply has left, so I haven't started it. Ask me again in a new message."
OUTLINE_EDIT_MIN_SECONDS = 20  # an outline edit starts with min(40s, the time left) once at least this much is left
ARGUMENT_CHARS = 500
SCHEMAS = {tool["function"]["name"]: tool["function"]["parameters"] for tool in tutor_agent.TOOLS}


def tool_arguments(name: str, raw) -> dict:
    """The model's arguments for a tool, checked against its schema (review M4): a wrong type, a missing required one,
    an unknown enum value or an over-long text raises ValueError with what was wrong; unknown keys are dropped."""
    schema = SCHEMAS.get(name, {"properties": {}})
    if not isinstance(raw, dict):
        raise ValueError(f"{name}: the arguments must be an object.")
    args = {}
    for key, spec in (schema.get("properties") or {}).items():
        if key not in raw or raw[key] is None:
            continue
        value, kind = raw[key], spec.get("type")
        if kind == "string":
            if isinstance(value, bool) or not isinstance(value, (str, int, float)):
                raise ValueError(f"{name}: {key} must be text.")
            value = str(value)
            if len(value) > ARGUMENT_CHARS:
                raise ValueError(f"{name}: {key} is too long.")
            if "enum" in spec and value not in spec["enum"]:
                raise ValueError(f"{name}: {key} must be one of {', '.join(spec['enum'])}.")
        elif kind == "integer":
            if isinstance(value, bool):
                raise ValueError(f"{name}: {key} must be a whole number.")
            try:
                value = int(value)
            except (TypeError, ValueError):
                raise ValueError(f"{name}: {key} must be a whole number.")
        elif kind == "boolean":
            if not isinstance(value, bool):
                raise ValueError(f"{name}: {key} must be true or false.")
        elif kind == "array":
            if not isinstance(value, list) or not all(isinstance(item, (str, int, float)) and not isinstance(item, bool) for item in value):
                raise ValueError(f"{name}: {key} must be a list of short texts.")
            value = [str(item)[:ARGUMENT_CHARS] for item in value[:8]]
        args[key] = value
    missing = [key for key in schema.get("required") or [] if key not in args]
    if missing:
        raise ValueError(f"{name}: missing {', '.join(missing)}.")
    return args


# A model-facing reply for a handle that is not one of the student's guides (or classes): nothing opens or changes.
NO_SUCH = ("No {kind} with that handle is in this student's library, so nothing was opened, offered or changed. Don't say "
           "anything was. Answer in text instead (search_library finds guides that <library> doesn't list).")


def _sections(text: str) -> list:
    """A guide's text as [(heading, body)]: split at its markdown "#" lines; text before the first one is section 0."""
    parts, heading, body = [], "", []
    for line in str(text or "").splitlines():
        if line.strip().startswith("#"):
            if heading or any(part.strip() for part in body):
                parts.append((heading, "\n".join(body).strip()))
            heading, body = line.strip().lstrip("#").strip(" *_-") or "Section", []
        else:
            body.append(line)
    if heading or any(part.strip() for part in body):
        parts.append((heading, "\n".join(body).strip()))
    return parts


class TurnTools:
    """The tools of one turn, each a thin wrapper over the router function it calls, scoped to the caller's own rows.
    A read-only tool returns small data for the model (handles, titles, short summaries); any other returns the reply
    that ends the turn. TB1: no tool is judged by a second model. The model names a guide by the handle it read in
    <library>; the server only checks that the guide (or class, or lecture) is the caller's own row, read from the
    database, and then does the tool. A handle that is not theirs, a title, or an id of someone else's resolves to
    nothing. Every change (rename, move, new class, new note, outline edit, delete) ends in a button the student presses."""

    def __init__(self, body: ChatRequest, user_id: str, question: str, material: Material, class_id: Optional[str],
                 turn: Optional[dict], authorization: str, today: date, library: Optional[tutor_library.Library] = None):
        self.body, self.user_id, self.question, self.material = body, user_id, question, material
        self.class_id, self.turn, self.authorization, self.today = class_id, turn, authorization, today
        self._library = library
        self.sources: list = []
        self.named = False  # a press of a saved named action: its saved arguments are the target

    @property
    def library(self) -> tutor_library.Library:
        if self._library is None:  # a press (no model, no index) loads it only if a handle needs it
            self._library = tutor_library.load(self.user_id, get_supabase())
        return self._library

    # -- the student's own guides, classes and lectures, by handle or id (always read from the database) --

    def guide_row(self, ref) -> Optional[dict]:
        """The caller's own guide a handle or an id names; the selected guide when `ref` is empty; None for anything else
        (a title, a handle that isn't theirs, an id of another student's guide)."""
        said = _text(ref, 100)
        if not said:
            return self.material.guide
        found = tutor_library.resolve(self.library, said, "g")
        if self.material.guide and found == self.material.guide["id"]:
            return self.material.guide
        return _owned_guide(self.user_id, found, "id,title,folder_id,updated_at") if found else None

    def class_row(self, ref) -> Optional[dict]:
        found = tutor_library.resolve(self.library, _text(ref, 100), "c")
        if not found or not is_uuid(found):
            return None
        rows = get_supabase().table("folders").select("id,name").eq("id", found).eq("user_id", self.user_id).limit(1).execute().data or []
        return rows[0] if rows else None

    def _guide_or_404(self, ref) -> dict:
        guide = self.guide_row(ref)
        if not guide:
            raise HTTPException(status_code=404, detail=NO_SUCH.format(kind="guide"))
        return guide

    def when(self) -> Optional[date]:
        planned = (_last_plan(self.turn) or {}).get("test_date")
        return study_helper.parse_test_date(self.question, self.today) or (date.fromisoformat(planned) if planned else None)

    def _last_ai(self) -> dict:
        earlier = ((self.turn or {}).get("messages") or [])[:-1]
        return next((m for m in reversed(earlier) if m.get("role") in {"ai", "assistant"}), {}) or {}

    def offered_actions(self) -> list:
        """The named actions the Tutor's last reply offered (its Yes buttons), as the server saved them."""
        last = self._last_ai()
        return [action for action in ((last.get("study_plan") or {}).get("actions") or [])
                if isinstance(action, dict) and action.get("kind") == "do" and action.get("token")]

    # -- a change is proposed, never made: its one-tap confirm (D1) --

    def describe(self, name: str, args: dict, rows: dict) -> tuple:
        """(the named question, its Yes label) for a proposed change: the exact action and its target."""
        guide = (rows.get("guide") or self.material.guide or {}).get("title") or "this guide"
        course = (rows.get("class") or {}).get("name") or ""
        new = _text(args.get("title") or args.get("name"), 120)
        if name == "rename":
            target = guide if args.get("kind") == "guide" else course
            return f"Rename {target} to “{new}”?", f"Yes, rename it to “{new}”"
        named = {
            "move_guide": ((f"Move {guide} to {course}?", f"Yes, move it to {course}") if course
                           else (f"Take {guide} out of its class?", "Yes, take it out")),
            "create_class": (f"Make a class called “{new}”?", f"Yes, make “{new}”"),
            "new_note": (f"Make a notes page called “{new or 'Untitled notes'}”{f' in {course}' if course else ''}?", "Yes, make the page"),
            "edit_outline": (f"Change the outline of {guide}: “{_text(args.get('request') or self.question, 120)}”?", "Yes, change it"),
        }
        return named[name]

    def confirm(self, name: str, args: dict, rows: dict) -> ChatResponse:
        """One named Yes question for the change: Yes runs exactly this change with these rows (its button carries them,
        saved by the server); No answers in text."""
        question, yes = self.describe(name, args, rows)
        action = {"kind": "do", "label": yes, "prompt": yes, "token": secrets.token_urlsafe(9), "tool": name, "arguments": args}
        return ChatResponse(answer=question, action="confirm_action",
                            study_plan={"guide": None, "test_date": None, "exam": None,
                                        "actions": [action, {"kind": "choice", "label": "No", "prompt": "No, don't"}]})

    def propose(self, name: str, args: dict):
        """A change the model asked for: every guide and class it names is checked to be the caller's, then the reply is
        the Yes button for exactly that change (a delete: its own confirm). Nothing is changed here."""
        rows, resolved = {}, dict(args)
        if name in {"create_class", "rename"} and not _text(args.get("name")):
            return ChatResponse(answer="What should the class be called?" if name == "create_class" else "What should the new name be?")
        if name in {"move_guide", "delete_guide"} or (name == "rename" and args.get("kind") == "guide"):
            key = "ref" if name == "rename" else "guide"
            guide = self.guide_row(args.get(key))
            if not guide:
                return tutor_agent.Continue(NO_SUCH.format(kind="guide"))
            rows["guide"], resolved[key] = guide, guide["id"]
        ref = args.get("ref") if name == "rename" and args.get("kind") == "class" else args.get("class")
        if _text(ref):
            folder = self.class_row(ref)
            if not folder:
                return tutor_agent.Continue(NO_SUCH.format(kind="class"))
            rows["class"] = folder
            resolved["ref" if name == "rename" else "class"] = folder["id"]
        if name == "edit_outline" and not self.material.guide:
            return tutor_agent.Continue("No guide is selected, so there is no outline to change. Tell the student in one plain line "
                                        "that you can change the outline of a guide once it is open in the chat.")
        if name == "delete_guide":
            return self.tool_delete_guide(resolved)
        return self.confirm(name, resolved, rows)

    def run_named(self, action: dict) -> ChatResponse:
        """A named change the Tutor proposed and the student pressed Yes on: exactly the tool and arguments the server saved
        with the proposal, never what the model produces again."""
        name = action.get("tool")
        handler = getattr(self, f"tool_{name}", None) if tutor_agent.KINDS.get(name) == tutor_agent.PROPOSE and name != "delete_guide" else None
        if handler is None:
            return ChatResponse(answer="That button doesn't do anything any more. Ask me again.")
        self.named = True
        try:
            args = tool_arguments(name, action.get("arguments") or {})
            reply = handler(args, "")
        except ValueError:
            return ChatResponse(answer="That isn't there any more, so I did nothing. Ask me again.")
        except HTTPException as error:
            if error.status_code in {402, 429}:
                raise
            return ChatResponse(answer=f"That didn't work: {error.detail}.")
        except Exception:
            logger.warning("Tutor named action %s failed", name, exc_info=True)
            return ChatResponse(answer="That didn't work just now. Try again in a moment.")
        if isinstance(reply, tutor_agent.Continue):
            return ChatResponse(answer="I couldn't do that one. Ask me again in your own words.")
        return reply

    # -- the dispatcher the loop calls: arguments checked first, and no tool error ever reaches the student as one --

    def execute(self, call, text: str = ""):
        handler = getattr(self, f"tool_{call.name}", None)
        kind = tutor_agent.KINDS.get(call.name)
        reading = kind == tutor_agent.READ
        if handler is None:
            raise HTTPException(status_code=400, detail=f"There is no tool called {call.name}.")
        if not reading and greeting_message(self.question) and not self.offered_actions():
            # The one guard left (Jude, round 7: "Keep only 'no tools on a message that is nothing but a greeting'"):
            # a message that is only a greeting or thanks (greeting_message, a closed whole-message list) runs no tool.
            # The reply itself is the model's, never shortened.
            return tutor_agent.Continue("The student only greeted you or said thanks. Reply in one short sentence; open, "
                                        "offer, ask or build nothing.")
        try:
            args = tool_arguments(call.name, call.arguments)
        except ValueError as problem:
            if reading:
                raise HTTPException(status_code=422, detail=str(problem))
            return tutor_agent.Continue(f"{problem} Call it again with valid arguments, or answer in text.")
        if reading:
            return handler(args, text)
        try:
            if kind == tutor_agent.PROPOSE:
                return self.propose(call.name, args)
            return handler(args, text)
        except HTTPException as error:
            if error.status_code in {402, 429}:  # a plan limit: the client shows the upgrade, as for any build
                raise
            if error.status_code == 404:
                return tutor_agent.Continue(NO_SUCH.format(kind="guide"))
            return tutor_agent.Continue(f"That didn't work: {error.detail}. Tell the student in one plain line.")
        except Exception:
            logger.warning("Tutor tool %s failed", call.name, exc_info=True)
            return tutor_agent.Continue("That didn't work just now. Tell the student in one plain line; don't retry it.")

    # -- read-only lookups --

    def tool_search_library(self, args: dict, _text_=""):
        folder = None
        if _text(args.get("class")):
            folder = self.class_row(args["class"])
            if not folder:
                raise HTTPException(status_code=404, detail=NO_SUCH.format(kind="class"))
        found = tutor_library.search(self.library, _text(args.get("query"), 200), folder["id"] if folder else None, LIST_GUIDES)
        return {"guides": found, "total": len(found)}

    def tool_read_guide(self, args: dict, _text_=""):
        guide = self._guide_or_404(args.get("guide"))
        row = _owned_guide(self.user_id, guide["id"], "id,title,folder_id,notes,study_guide,updated_at") or {}
        text = str(row.get("study_guide") or "").strip() or html_to_text(row.get("notes") or "")
        sections = _sections(text)
        outline = [f"{number}. {heading or 'Start'}" for number, (heading, _body) in enumerate(sections, 1)][:40]
        result = {"guide": tutor_library.handle_for(self.library, guide["id"]) or guide["id"], "title": row.get("title") or "Untitled guide",
                  "class": self.library.class_name(row.get("folder_id")) or None, "updated": str(row.get("updated_at") or "")[:10],
                  "opens_now": [OPEN_NAMES[tool] for tool in OPEN_NAMES if guide_opens(self.user_id, guide["id"], tool)], "outline": outline}
        section = args.get("section")
        if section is not None:
            if not 1 <= int(section) <= len(sections):
                raise HTTPException(status_code=404, detail=f"This guide has {len(sections)} sections: use a number from its outline.")
            result["section"] = sections[int(section) - 1][1][:READ_SECTION_CHARS]
        else:
            result["text"] = text[:READ_GUIDE_CHARS]
        return result

    def tool_read_lecture(self, args: dict, _text_=""):
        found = tutor_library.resolve(self.library, _text(args.get("lecture"), 100), "l")
        rows = get_supabase().table("lectures").select("id,title,lecture_date,folder_id,analysis").eq("id", found).eq("user_id", self.user_id) \
            .limit(1).execute().data if found and is_uuid(found) else []
        if not rows:
            raise HTTPException(status_code=404, detail=NO_SUCH.format(kind="lecture"))
        lecture, analysis = rows[0], rows[0].get("analysis") or {}
        terms = [f"{_text(t.get('term'), 60)}: {_text(t.get('definition'), 160)}" for t in (analysis.get("terms") or []) if isinstance(t, dict)][:12]
        todos = [_text(t.get("title"), 100) for t in (analysis.get("todos") or []) if isinstance(t, dict)][:8]
        return {"title": lecture.get("title"), "date": str(lecture.get("lecture_date") or "")[:10],
                "class": self.library.class_name(lecture.get("folder_id")) or None,
                "summary": [_text(line, 200) for line in (analysis.get("summary") or []) if isinstance(line, str)][:10],
                "key_terms": terms, "todos": todos}

    def tool_get_quiz_results(self, args: dict, _text_=""):
        guide = self._guide_or_404(args["guide"]) if _text(args.get("guide")) else None
        scores = tutor_snapshot.quiz_scores(self.user_id, guide["id"] if guide else None)
        return {"results": [{key: item[key] for key in ("guide", "score", "date")} for item in scores]}

    def tool_get_weak_ideas(self, _args: dict, _text_=""):
        return {"ideas": [{key: item[key] for key in ("idea", "guide", "missed", "answered")} for item in tutor_snapshot.weak_ideas(self.user_id)]}

    def tool_get_schedule(self, args: dict, _text_=""):
        try:
            days = int(args.get("days") or tutor_snapshot.EXAM_DAYS)
        except (TypeError, ValueError):
            days = tutor_snapshot.EXAM_DAYS
        items = tutor_snapshot.upcoming(self.user_id, self.today, max(1, min(60, days)))
        return {"items": items[:SCHEDULE_ITEMS], "total": len(items)}

    def tool_read_connected_app(self, args: dict, _text_=""):
        found = connectors.tutor_material(self.user_id, _text(args.get("request"), 500) or self.question)
        if not found:
            return {"problem": "No connected app is named in that request, or connected apps are off."}
        if found.get("problem"):
            return {"problem": found["problem"]}
        self.sources.append({"type": "connector", "id": found["connector"], "title": found["title"]})
        tutor_status.note_step(f"Reading {found['title']}")
        return {"app": found["name"], "title": found["title"], "text": _clip(found.get("text"), 3000), "note": found.get("note") or ""}

    # -- opening something (navigation; never counted as a Tutor prompt) --

    def tool_open_tool(self, args: dict, _text_=""):
        tool = args.get("tool")
        if tool not in OPEN_NAMES:
            return ChatResponse(answer="I can open Learn, Flashcards, Quiz or Practice on a guide.")
        guide = self.guide_row(args.get("guide"))
        if not guide:
            if _text(args.get("guide")):
                return tutor_agent.Continue(NO_SUCH.format(kind="guide"))
            return tutor_agent.Continue("No guide was named and none is selected. Pick the guide from <library> that fits and call open_tool "
                                        "with its handle; if none fits, answer in text and offer_set with no guide.")
        # F6b: a tool opens at once only when the guide already has what it uses (nothing is generated on open); the server
        # reads that from the guide's own row. Otherwise the student gets the button that makes it.
        if guide_opens(self.user_id, guide["id"], tool):
            return open_tool(tool, guide, self.when(), self.today, None, self.user_id)  # S1: no passages read, so no chip
        return self.offer_buttons(tool, [guide])

    def tool_open(self, args: dict, _text_=""):
        target, ref = args.get("target"), args.get("ref")
        if target == "guide":
            guide = self.guide_row(ref)
            if not guide:
                return tutor_agent.Continue(NO_SUCH.format(kind="guide"))
            title = guide.get("title") or "Untitled guide"
            return ChatResponse(answer=f"Opening {title}.", action="navigate", link={"href": f"/guide/{guide['id']}", "label": title},
                                pane=_pane("outline", guide))
        if target == "class":
            folder = self.class_row(ref)
            if not folder:
                return tutor_agent.Continue(NO_SUCH.format(kind="class"))
            name = folder.get("name") or "Untitled class"
            return ChatResponse(answer=f"Opening {name}.", action="navigate", link={"href": f"/folder/{folder['id']}", "label": name})
        if target == "page":
            if _text(ref) not in PAGES:
                return ChatResponse(answer="I can open your Dashboard, Library, Calendar, Progress, Settings, Canvas or the Assistant.")
            href, label = PAGES[_text(ref)]
            return ChatResponse(answer=f"Opening {label}.", action="navigate", link={"href": href, "label": label})
        if target == "plan_my_week":
            return ChatResponse(answer="Opening Plan my week.", action="navigate", link=WEEK_LINK, pane=_pane("week"))
        # D1: recording never starts from a chat message (the model's call is the only decision here): the student presses
        # Record lecture where it is. The flag stays in the link so the reply's contract keeps its keys.
        return ChatResponse(answer="I can't record inside the chat. Opening your Library: press Record lecture there to start.",
                            action="navigate", link={**RECORD_LINK, "start": False})

    # -- offers to build: one button per guide, never a build --

    def offer(self, request: ToolRequest, tool: str = "", **options) -> ChatResponse:
        return tool_reply(request, self.material, self.turn, self.user_id, self.question, self.today, tool=tool, **options)

    def offer_buttons(self, tool: str, guides_: list) -> ChatResponse:
        """One named button per guide (each tool, material and hash, as every offer's): a press opens what is ready or
        builds what is not, and only a press builds. Nothing is built or opened here."""
        request = ToolRequest("practice" if tool == "practice" else "build_guide", {} if tool == "practice" else {"opens": tool})
        replies = []
        for guide in guides_[:MAX_OFFERED]:
            owned = self.material if self.material.guide and self.material.guide["id"] == guide["id"] else \
                _load_owned_material(ChatRequest(question=self.question, content="", guide_id=guide["id"]), self.user_id)
            replies.append(tool_reply(request, owned, self.turn, self.user_id, self.question, self.today, tool=tool, open_ready=False))
        first = replies[0]
        if len(replies) == 1:
            return first
        actions = [action for reply in replies for action in ((reply.study_plan or {}).get("actions") or [])]
        return first.model_copy(update={"answer": "More than one of your guides fits. Press the one you want.", "source": None,
                                        "study_plan": {**(first.study_plan or {}), "actions": actions}})

    def tool_offer_set(self, args: dict, _text_=""):
        tool = args.get("tool")
        if tool not in OPEN_NAMES:
            return tutor_agent.Continue("tool must be learn, flashcards, quiz or practice.")
        refs = [ref for ref in (args.get("guides") or []) if _text(ref)]
        found: list = []
        for ref in refs[:MAX_OFFERED]:
            guide = self.guide_row(ref)
            if guide and all(guide["id"] != other["id"] for other in found):
                found.append(guide)
        if refs and not found:
            return tutor_agent.Continue(NO_SUCH.format(kind="guide"))
        if not refs and self.material.guide:
            found = [self.material.guide]
        if found:
            return self.offer_buttons(tool, found)
        # No guide named: the selected file, note or page gets the button; with nothing selected, an Attach notes button.
        request = ToolRequest("practice" if tool == "practice" else "build_guide", {} if tool == "practice" else {"opens": tool})
        return self.offer(request)

    # -- acts that change nothing stored --

    def tool_make_visual(self, args: dict, _text_=""):
        request = _text(args.get("request"), 1500) or self.question
        allowed = tutor_agent.budget(TUTOR_TOOL_TIMEOUT, minimum=TUTOR_TOOL_TIMEOUT)
        if allowed is None:  # it needs more of the turn than is left: not started (review N1)
            return ChatResponse(answer=OUT_OF_TURN)
        drawn = _visual(self.user_id, request, self.material, *allowed)
        return drawn or tutor_agent.Continue("The visual could not be drawn. Answer in text instead, and don't say it was drawn.")

    def tool_study_plan(self, args: dict, _text_=""):
        pending = _last_plan(self.turn)
        carried = pending if pending and not pending.get("test_date") else None
        return _study_plan(self.body, self.user_id, f"{self.question} {_text(args.get('test'), 300)}".strip(), self.material, carried)

    # -- the changes a Yes button runs (propose() puts the student's press in front of each) --

    def tool_edit_outline(self, args: dict, _text_=""):
        if not self.material.guide:
            return tutor_agent.Continue("No guide is selected, so there is no outline to change.")
        allowed = tutor_agent.budget(OUTLINE_EDIT_TIMEOUT, minimum=OUTLINE_EDIT_MIN_SECONDS)
        if allowed is None:  # it needs more of the turn than is left: not started (review N1)
            return ChatResponse(answer=OUT_OF_TURN)
        # The student's own words are the edit; the saved request only fills in when they are empty. On a press the
        # message is the button's label, so the saved request is the edit.
        said = _text(args.get("request"), 2000) if self.named else (self.question or _text(args.get("request"), 2000))
        edited = _edit_outline(self.user_id, self.material, said, *allowed)
        return edited or tutor_agent.Continue("The outline was not changed. Answer the message in text instead, and don't say it was changed.")

    def tool_move_guide(self, args: dict, _text_=""):
        guide = self.guide_row(args.get("guide"))
        if not guide:
            return tutor_agent.Continue(NO_SUCH.format(kind="guide"))
        folder = self.class_row(args["class"]) if _text(args.get("class")) else None
        if _text(args.get("class")) and not folder:
            return tutor_agent.Continue(NO_SUCH.format(kind="class"))
        title = guide.get("title") or "Untitled guide"
        moved = guides.move_guide(guide["id"], guides.MoveGuideRequest(folder_id=folder["id"] if folder else None), self.authorization)
        tutor_library.invalidate(self.user_id)
        unshared = _unshared_note(moved)  # T7: the move says when the guide stopped being shared with its old class
        if not folder:
            return ChatResponse(answer=f"Took {title} out of its class.{unshared}", action="organized_material",
                                link={"href": f"/guide/{guide['id']}", "label": title})
        name = folder.get("name") or "Untitled class"
        return ChatResponse(answer=f"Moved {title} to {name}.{unshared}", action="organized_material", link={"href": f"/folder/{folder['id']}", "label": name})

    def tool_rename(self, args: dict, _text_=""):
        new = _text(args.get("name"), 500)
        if not new:
            return ChatResponse(answer="What should the new name be?")
        if args.get("kind") == "class":
            folder = self.class_row(args.get("ref"))
            if not folder:
                return tutor_agent.Continue(NO_SUCH.format(kind="class"))
            renamed = folders.rename_folder(folder["id"], folders.FolderNameRequest(name=new[:100]), self.authorization)["folder"]
            tutor_library.invalidate(self.user_id)
            return ChatResponse(answer=f"Renamed {folder.get('name') or 'Untitled class'} to {renamed.get('name') or new}.", action="renamed_class",
                                link={"href": f"/folder/{renamed['id']}", "label": renamed.get("name") or new})
        guide = self.guide_row(args.get("ref"))
        if not guide:
            return tutor_agent.Continue(NO_SUCH.format(kind="guide"))
        renamed = guides.rename_guide(guide["id"], guides.RenameGuideRequest(title=new), self.authorization)
        tutor_library.invalidate(self.user_id)
        return ChatResponse(answer=f"Renamed {guide.get('title') or 'Untitled guide'} to {renamed['title']}.", action="renamed_guide",
                            link={"href": f"/guide/{guide['id']}", "label": renamed["title"]})

    def tool_create_class(self, args: dict, _text_=""):
        name = _text(args.get("name"), 100)
        if not name:
            return ChatResponse(answer="What should the class be called?")
        created = folders.create_folder(folders.FolderNameRequest(name=name), self.authorization)["folder"]
        tutor_library.invalidate(self.user_id)
        return ChatResponse(answer=f"Made the class {created.get('name') or name}.", action="created_class",
                            link={"href": f"/folder/{created['id']}", "label": created.get("name") or name})

    def tool_new_note(self, args: dict, _text_=""):
        folder = self.class_row(args["class"]) if _text(args.get("class")) else None
        if _text(args.get("class")) and not folder:
            return tutor_agent.Continue(NO_SUCH.format(kind="class"))
        title = _text(args.get("title"), 500) or "Untitled notes"
        created = guides.save_guide(guides.SaveGuideRequest(title=title, notes="", source_type="notes",
                                                            folder_id=folder["id"] if folder else None), self.authorization)["guide"]
        tutor_library.invalidate(self.user_id)
        return ChatResponse(answer=f"Made a notes page, {created.get('title') or title}.", action="navigate",
                            link={"href": f"/guide/{created['id']}", "label": created.get("title") or title})

    def tool_delete_guide(self, args: dict, _text_=""):
        guide = self.guide_row(args.get("guide"))
        if not guide:
            return tutor_agent.Continue(NO_SUCH.format(kind="guide"))
        title = guide.get("title") or "Untitled guide"
        course = self.library.class_name(guide.get("folder_id"))
        # Two guides with the same title in the same class: the confirm says which one, by its last change.
        twins = [row for row in self.library.guides if row["title"] == _clip(title, tutor_library.TITLE_CHARS) and row["folder_id"] == guide.get("folder_id")]
        stamp = f" (changed {str(guide.get('updated_at') or '')[:10]})" if len(twins) > 1 and guide.get("updated_at") else ""
        # Deleting can't be undone, so the student confirms it with a button; it names the class too.
        return ChatResponse(answer=f"Delete {title}{stamp}{f' from {course}' if course else ''}? This can't be undone.", action="confirm_delete",
                            confirm={"kind": "delete_guide", "guide_id": guide["id"], "title": title})

    # -- a question back, and the class-chat topic rule --

    def tool_ask_choice(self, args: dict, text: str = ""):
        options = [_text(option, 60) for option in (args.get("options") or []) if _text(option)]
        options = list(dict.fromkeys(options))[:4]
        question = _text(args.get("question"), 500) or text.strip() or "Which do you mean?"
        return _choice(question, options) if len(options) >= 2 else ChatResponse(answer=question)

    def tool_offer_new_chat(self, _args: dict, text: str = ""):
        answer = text.strip() or "That one is outside this class."
        return ChatResponse(answer=answer, action="offer_new_chat", source=GENERAL_SOURCE,
                            study_plan={"guide": None, "test_date": None, "exam": None, "actions": [_new_chat_action(self.question)]})


MEMORY_CATEGORIES = {"goal", "interest", "course", "preference"}
# The model's reply_info can call a reply small talk or about the Tutor (no source, no claims check) only when the
# student's message could be one: at most this many words, every one of them a social word or a word for asking about
# the Tutor (SOCIAL_WORDS). One word that names a subject ("define osmosis", "capital of Peru", "ok cool, Marie Curie
# facts") makes it an answer, and the check runs. It can never skip the check otherwise.
SMALL_TALK_MAX_WORDS = 8
REPLY_KINDS = {"small_talk", "about_tutor", "answer"}
SOCIAL_WORDS = frozenset("""
hi hii hey heya hello hallo hola yo sup hiya howdy greetings morning afternoon evening night good gm gn
thanks thank thx ty you so much very a lot appreciate it that this helped helpful great nice cool awesome perfect
ok okay k kk sure yes yeah yep no nope nah alright fine got gotcha right lol haha hmm oh ah wow
bye goodbye see later cya soon take care brb gtg ttyl omg nvm np heyy heyyy there that's thats wild funny crazy
how are is was were it going doing the day today things whats what's up new hows how's
i'm im am i well tired bored stressed busy back again
who what do does can could should would will you your you're youre are be work works ask about yourself
cordia tutor bot ai assistant here help me for with do to of and or but just still really
""".split())


def social_message(question: str) -> bool:
    """Whether the student's message is only social words or a question about the Tutor (and short)."""
    words = re.findall(r"[a-z']+", str(question or "").lower())
    return 0 < len(words) <= SMALL_TALK_MAX_WORDS and all(word in SOCIAL_WORDS for word in words)


# TU2 round 7 (Jude): "remove the reply trimming and offer stripping entirely. Keep only 'no tools on a message that
# is nothing but a greeting', and hold length through the prompt." Nothing below changes or shortens a reply.
# The one guard: a message that is NOTHING BUT a greeting or thanks (the whole message, after punctuation and emoji are
# stripped, is one of these) runs no tool. Anything with another word, "it/this/that", or a question is not one.
def _bare(text: str) -> str:
    return " ".join(re.findall(r"[a-z]+", str(text or "").casefold()))


# Written as typed; compared after the same folding as the message (apostrophes and punctuation dropped). No bare "ok",
# "okay", "sure", "cool" or "yes": those can be a yes to an offer. Nothing about being tired or upset is here
# (distress is never small talk).
BARE_GREETINGS = frozenset(_bare(entry) for entry in """hi|hii|hiii|hey|heyy|heyyy|heya|hiya|hello|hallo|hola|yo|sup|
howdy|greetings|hey there|hi there|hello there|hi tutor|hey tutor|hello tutor|hi again|hey again|hello again|i'm back|
good morning|good afternoon|good evening|good night|gm|gn|morning|evening|how's it going|how are you|how r u|
hi how are you|hey how are you|hello how are you|what's up|wassup|whats good|you there|are you there|
thanks|thank you|thank u|thanks so much|thank you so much|thanks a lot|ty|thx|tysm|many thanks|cheers|thanks again|
ok thanks|okay thanks|ok thank you|okay thank you|cool thanks|cool thank you|thanks that helped|that helped thanks|
appreciate it|i appreciate it|no thanks|no thank you|nice|ok cool|lol|haha|lol that's wild|you're awesome|brb|
bye|goodbye|good bye|bye bye|see you|see ya|cya|later""".replace("\n", "").split("|"))


def greeting_message(question: str) -> bool:
    """The whole message is a greeting, thanks or other bare social line and nothing else (punctuation, emoji and
    case ignored): a closed list of whole messages, so any other word ("hi, what's due?", "hey can you help with this")
    makes it not one."""
    return _bare(question) in BARE_GREETINGS


# Crisis (TU2 round 9 and 10, Jude): services.tutor_crisis is the only screen, it runs ONCE at the top of _chat before any
# routing, and it only ever blocks acting. Mood and topic words ("stressed", "quiz me on anxiety disorders") never block:
# the persona asks for a brief, kind word and then the thing asked for. The round 8 DISTRESS pattern is gone.


def reply_source(question: str, info: dict, material: Material, sources: list, used: Optional[list] = None) -> Optional[dict]:
    """The source a text answer carries (TU2 final round). The material's "Based on" chip only when the model reports
    it used it (reply_info, default: it didn't); a connected app it read; nothing for small talk or a question about
    the Tutor (the student's message is one: reply_info's kind, held to a short message with no question); otherwise
    GENERAL_SOURCE, so F6b's claims check runs on it. The web shows that chip only when the check finds something.
    TB1: `used` is the guides the model reported drawing on, already checked to be the caller's own rows (used_guides);
    with nothing selected the first of them is the source."""
    said = info.get("kind")
    kind = said if isinstance(said, str) and said in REPLY_KINDS else "answer"  # a kind that is not text (a list) is "answer"
    if kind != "answer" and not social_message(question):
        kind = "answer"
    if info.get("used_material") is True and material.source and material.content.strip():
        return material.source
    if used:
        return {"type": "study_guide", "id": used[0]["id"], "title": used[0].get("title") or "Study Guide"}
    if sources:
        return sources[-1]
    return None if kind in {"small_talk", "about_tutor"} else GENERAL_SOURCE


def used_guides(user_id: str, info: dict, library: Optional[tutor_library.Library]) -> list:
    """The guides the model says its answer drew on (reply_info.used_guides, handles), each checked to be the caller's own
    row in the database: a handle that is not theirs, or not a guide, is dropped. At most three; the rows, never the model's text."""
    said = info.get("used_guides") if isinstance(info, dict) else None
    if not library or not isinstance(said, list):
        return []
    ids = list(dict.fromkeys(found for found in (tutor_library.resolve(library, ref, "g") for ref in said[:3] if isinstance(ref, str)) if found and is_uuid(found)))
    if not ids:
        return []
    rows = get_supabase().table("study_guides").select("id,title,folder_id").eq("user_id", user_id).in_("id", ids).execute().data or []
    by_id = {row["id"]: row for row in rows}
    return [by_id[found] for found in ids if found in by_id]


def scope_note_for(body: ChatRequest, material: Material, used: list, library: Optional[tutor_library.Library]) -> Optional[dict]:
    """TB1 auto-scope: under All classes (no class, guide or material picked) a reply that drew on guides of one class says so,
    "Using Music 101 · change". The class comes from the guide's own row (its folder_id, the caller's), never from model
    text, and nothing is re-scoped or refiled: the picker, the saved scope and the class the chat is filed in stay as they
    were until the student presses change."""
    if body.class_id or body.guide_id or body.note_id or material.source or not used or not library:
        return None
    classes = {row.get("folder_id") for row in used}
    folder = next(iter(classes)) if len(classes) == 1 else None
    name = library.class_name(folder) if folder else ""
    if not name:
        return None
    return {"class_id": folder, "class_name": name, "guide_id": used[0]["id"], "guide_title": used[0].get("title") or ""}


def _remembered(user_id: str) -> list:
    """What the student shared in earlier chats (services/student_memory); [] before its migration or on any error."""
    from services.student_memory import list_for
    try:
        rows = list_for(get_supabase(), user_id, limit=50)
    except Exception:
        logger.warning("Tutor memory unavailable", exc_info=True)
        return []
    # Only what the Tutor itself saved, in the kinds of fact it may keep (review L5): never a row the Assistant mirrored
    # in, and never "other", where nothing the never-save rules exclude can hide.
    return [row for row in rows if row.get("source") == "tutor" and row.get("category") in MEMORY_CATEGORIES][:20]


GREETING_SNAPSHOT = ("The student only greeted you or said thanks, so nothing from their schedule, deadlines, tasks or plans is "
                     "shown: reply with one short, kind sentence and mention none of them.")


def agent_system(body: ChatRequest, user_id: str, material: Material, skill: Optional[str], today: date,
                 library: Optional[tutor_library.Library] = None) -> tuple[list, bool]:
    """The four cached blocks (who the Tutor is; the student's library and memory; the scope; the snapshot) and whether this
    is a class chat. The blocks are ordered most stable first, so a change late in the list leaves the earlier ones cached."""
    library = library if library is not None else tutor_library.load(user_id, get_supabase())
    class_name = library.class_name(body.class_id) if body.class_id and is_uuid(body.class_id) else ""
    kind = MATERIAL_KINDS.get((material.source or {}).get("type"), "material")
    content = material.content if material.content.strip() else ""
    scope = tutor_agent.Scope(
        today=today, class_name=class_name, class_handle=tutor_library.handle_for(library, body.class_id) if class_name else "",
        selected_handle=tutor_library.handle_for(library, material.guide["id"]) if material.guide else "",
        material_title=material.title if material.source else "", material_kind=kind, material=content,
        instructions=[tutor_skill_instruction(skill), TUTOR_SAFETY_POLICY,
                      VOICE_REPLY_STYLE if body.voice else (RICH_TEXT_FORMAT.strip() if body.rich_text else "")])
    if material.source and not content:
        scope.instructions.append(f"{material.title} is selected but has no readable content yet.")
    guidance = learning_guidance(user_id)
    if greeting_message(body.question):
        # Round 15 (Jude: "no deadline or task nudges in a reply to a mood/greeting"): a bare greeting is shown no deadline,
        # exam or task at all.
        snapshot = GREETING_SNAPSHOT
    else:
        snapshot = tutor_snapshot.snapshot(user_id, today) + (f"\nQuestion style that suits this student: {guidance}" if guidance else "")
    index = tutor_library.render(library, body.class_id if class_name else None, material.guide["id"] if material.guide else None)
    system = [tutor_agent.PERSONA, tutor_agent.library_block(index, tutor_agent.memory_block(_remembered(user_id))),
              tutor_agent.scope_block(scope), tutor_agent.snapshot_block(snapshot)]
    return system, bool(class_name)


# TU2 round 9 (Jude: "Model text is never dropped"): whatever the model wrote in the step whose tool ended the turn is
# shown ahead of the tool's own reply and buttons, unless it only repeats the tool's line. "Repeats" compares the two
# with case, punctuation and spacing ignored: the same words, the text's words found inside the line, or a
# difflib.SequenceMatcher ratio of at least REPEAT_RATIO ("Opening your calendar." against "Opening Calendar."). No
# word list. Text that already ends with the tool's line is shown once, as written.
REPEAT_RATIO = 0.8


def _plain(text: str) -> str:
    return " ".join(re.findall(r"\w+", str(text or "").casefold()))


def repeats(text: str, line: str) -> bool:
    said, own = _plain(text), _plain(line)
    return bool(said) and bool(own) and (said == own or said in own or SequenceMatcher(None, said, own).ratio() >= REPEAT_RATIO)


def with_step_text(reply, text: str):
    """Whatever the model wrote in the step whose tool ended the turn (an answer, a quiz) is shown ahead of the tool's own
    reply and buttons, unless it only repeats the tool's line."""
    text = str(text or "").strip()
    if not isinstance(reply, ChatResponse) or not text or repeats(text, reply.answer or ""):
        return reply
    if reply.answer and text.endswith(reply.answer.strip()):  # the model already said the tool's line itself
        return reply.model_copy(update={"answer": text})
    return reply.model_copy(update={"answer": f"{text}\n\n{reply.answer}" if reply.answer else text})


def _agent_reply(body: ChatRequest, user_id: str, question: str, material: Material, class_id: Optional[str],
                 skill: Optional[str], turn: dict, authorization: str) -> ChatResponse:
    """One turn of the web app's Tutor: the agent loop (services/tutor_agent) with this turn's tools. Counted as a
    Tutor prompt when it answers in text (an answer, its own choice question, a quiz in the chat with an offer under it, or
    the class chat's short off-topic answer); a turn that only opens something or offers a build is not. Builds count
    toward their own limits when pressed, as before."""
    require(user_id, "tutor")
    if material.source and material.content.strip():
        tutor_status.note_step(f"Reading {material.title}")
    today = _today(body)
    library = tutor_library.load(user_id, get_supabase())
    system, class_chat = agent_system(body, user_id, material, skill, today, library)
    tools = tutor_agent.tools_for(class_chat=class_chat, guide_selected=bool(material.guide))
    if body.assignment_key:  # working on an assignment: nothing is built from it (as before)
        tools = [tool for tool in tools if tool["function"]["name"] != "offer_set"]
    handlers = TurnTools(body, user_id, question, material, class_id, turn, authorization, today, library)
    earlier = (turn.get("messages") or [])[:-1]  # the session's last message is this question
    outcome = tutor_agent.run(system, tutor_agent.history_messages(earlier, question), tools, handlers.execute)
    used = used_guides(user_id, outcome.info, library) if not (outcome.failed or outcome.out_of_steps) else []
    note = scope_note_for(body, material, used, library)
    if outcome.reply is not None:
        if outcome.final in {"ask_choice", "offer_new_chat"} or (outcome.final == "offer_set" and outcome.step_text.strip()):
            record(user_id, "tutor")
        shown = with_step_text(outcome.reply, outcome.step_text)
        return shown.model_copy(update={"scope_note": note}) if note and isinstance(shown, ChatResponse) else shown
    # The model's text as written (round 7: no opener rule, trimming or replacement here). Only surrounding whitespace goes.
    answer = outcome.text or ""
    if not answer.strip() or outcome.out_of_steps or outcome.failed:  # out of steps, time or a provider: not counted (L3, N1)
        return ChatResponse(answer=answer.strip() or "I couldn't answer that just now. Try asking again.")
    record(user_id, "tutor")
    source = reply_source(question, outcome.info, material, handlers.sources, used)
    return ChatResponse(answer=answer, source=source, scope_note=note)


def _sessionless_reply(body: ChatRequest, user_id: str, question: str, material: Material, class_id: Optional[str],
                       skill: Optional[str]) -> ChatResponse:
    """The extension's side panel (no session): its single grounded answer, with the practice tool, as before."""
    if skill in {None, "explain"} and not body.class_id:
        app = connectors.tutor_material(user_id, question)
        if app and app.get("problem"):
            return ChatResponse(answer=app["problem"])
        if app:
            source = {"type": "connector", "id": app["connector"], "title": app["title"]}
            reply = _tutor_reply(body, user_id, question, Material(content=app["text"], source=source), skill, None)
            if app.get("note"):
                reply.answer = f"{reply.answer}\n\n{app['note']}"
            return reply
    if skill == "plan" and not material.content.strip():
        return ChatResponse(
            answer="Open Canvas calendar reminders on the Dashboard to review what is due today and what is coming next.",
            action="opened_plan_help",
        )
    if not material.content.strip():
        if material.source:
            return ChatResponse(answer=(
                f"{material.source.get('title') or 'The selected material'} is selected, but it does not contain "
                "readable study material yet. Add content or choose another source."
            ))
        if skill != "explain":
            return ChatResponse(answer="Choose a study guide, note, or uploaded file before asking Cordia.")
        # A general chat: no material selected, answered from general knowledge. The source says so,
        # so the reply is never mistaken for one based on the student's material.
        reply = _tutor_reply(body, user_id, question, material, skill, None, class_id)
        if reply.action is None:  # an answer, not a tool's reply
            reply.source = GENERAL_SOURCE
        return reply
    return _tutor_reply(body, user_id, question, material, skill, None, class_id)


def _run_confirmed(body: ChatRequest, user_id: str, question: str, material: Material, class_id: Optional[str],
                   turn: Optional[dict], authorization: str) -> ChatResponse:
    """The press of a named action's button: the action with that token in the Tutor's last reply, as the server saved
    it (the client sends only the token). Anything else, or a button from an earlier reply, does nothing."""
    tools = TurnTools(body, user_id, question, material, class_id, turn, authorization, _today(body))
    action = next((action for action in tools.offered_actions() if action.get("token") == body.confirm), None) if turn else None
    if not action:
        return ChatResponse(answer="That button is from an earlier reply, so I did nothing. Ask me again.")
    return tools.run_named(action)


def _reply(body: ChatRequest, user_id: str, question: str, material: Material, class_id: Optional[str],
           skill: Optional[str], turn: Optional[dict], authorization: str) -> ChatResponse:
    # A button that names a tool (an offer's "Make a Learn set from …") runs it without asking the model.
    if body.tool:
        # It builds only from exactly what its button named: the hash the offer issued must match what is selected now
        # (review F6b round 4, H1). Otherwise nothing is built and the Tutor offers again for what is selected now.
        current = _picked(material)
        if not current or not body.material_hash or body.material_hash != current["hash"]:
            return _material_changed(body, user_id, question, material, turn)
        # Two presses of the same build at once (two chats): the second waits for the first, then finds it built and
        # opens it (_run_tool checks first). In-process only: see _press_claim.
        with _press_claim(user_id, body.tool, body.open_tool or "", current["hash"]):
            return _run_tool(body, user_id, question, ToolRequest(body.tool, {}), material, class_id, turn)
    # A pressed button that names an action (a named Yes, or one row of "Which one?"): exactly what the server saved with
    # that reply runs, without asking the model (review round 2, N4 and N5).
    if body.confirm:
        return _run_confirmed(body, user_id, question, material, class_id, turn, authorization)
    # A missed Retain answer explained: its own grounded call, as before.
    if body.retain_context:
        return _tutor_reply(body, user_id, question, material, skill, turn, class_id)
    # The modes a student picks (never a word match): Organize into the picked class, Edit outline, and the build modes.
    if skill == "organize" and (body.skill == "organize" or not turn):
        return _organize(material, body.class_id, authorization)
    if skill == "edit_outline":
        edited = _edit_outline(user_id, material, question) if material.guide else None
        return edited or ChatResponse(answer=(
            "I couldn't make that change to the outline. Say what to change, like “fix the spelling of GihHub”."
            if material.guide else "Open the guide you want changed, then tell me what to change in its outline."
        ))
    if skill in {"build_guide", "practice"} and material.content.strip():
        _check_picked_class(user_id, body)
        return _create_guide(user_id, material, class_id, "guide" if skill == "build_guide" else "practice")
    if turn:
        return _agent_reply(body, user_id, question, material, class_id, skill, turn, authorization)
    return _sessionless_reply(body, user_id, question, material, class_id, skill)


@router.post("/chat", response_model=ChatResponse)
@limiter.limit("30/minute")
def chat(body: ChatRequest, request: Request, authorization: str = Header(default="")):
    user_id = get_user_id(authorization)
    tutor_status.begin(user_id, body.session_id)
    tutor_deadline.note_status(user_id, body.session_id)
    try:
        return _chat(body, user_id, authorization)
    except tutor_deadline.DeadlineExpired:
        # Past the 60 s cap: the student already has the 504 and the turn was failed. Nothing was saved or charged.
        logger.warning("Late Tutor finish dropped: nothing saved")
        raise HTTPException(status_code=504, detail=tutor_deadline.DETAIL)
    except HTTPException:
        raise  # a refusal the student is meant to see (a limit, a stale chat, a bad id): its own status
    except Exception:
        return _unexpected_turn(body, request)
    finally:
        tutor_status.end()


def _remember_scope(user_id: str, turn: Optional[dict], body: ChatRequest) -> None:
    """S1: the composer's picker at send time is the chat's scope from now on (reopening restores it), after the reply.
    It is scope only: the class the chat is filed in is never written here. A crisis turn keeps the scope it had (_chat
    answers it with _crisis_turn before anything is routed, so it never gets here); a turn that failed never gets here."""
    if turn:
        saved_chats.remember_scope(user_id, turn, body.guide_id, body.class_id)


UNEXPECTED_TURN_REPLY = "I hit a snag answering that just now, so nothing was done. Try sending it again in a moment."


def _unexpected_turn(body: ChatRequest, request: Request) -> ChatResponse:
    """TU2 round 15 (Jude: "A Tutor turn must never 500"). Anything the turn did not expect: logged at ERROR with its
    traceback and the request id (the same id the response's X-Request-ID header carries, so a report can be traced), and
    the student gets a normal 200 answer in a normal reply's shape (no session, so the web shows the line and puts their
    message back in the box). The turn itself was already marked failed by _chat when it had been claimed. Nothing runs
    here and nothing is offered. The crisis reply is never replaced by this line: _chat screens first and answers a
    first-person crisis itself, which never raises; and if anything did raise, a message the free layer-1 screen reads
    as a crisis, or that holds a soft phrase, still gets the supportive reply (the screen is read here, never changed)."""
    logger.error("Tutor turn failed unexpectedly request_id=%s path=%s", getattr(request.state, "request_id", "unknown"),
                 request.url.path, exc_info=True)
    try:
        # Layer 1 (free, local) or a soft phrase: the supportive reply, never "I hit a snag" (the light check could not run, so
        # the safe default is the supportive reply). Both are the signed-off screen's own functions, read here, never changed.
        if tutor_crisis.screens(body.question, light=False) or tutor_crisis.soft_hit(body.question):
            return ChatResponse(answer=tutor_crisis.CRISIS_TEXT)
    except Exception:
        logger.warning("Tutor crisis screen failed inside the unexpected-error reply")
    return ChatResponse(answer=UNEXPECTED_TURN_REPLY)


def _owns_class(user_id: str, class_id: Optional[str]) -> bool:
    """Whether the class is the student's (false for none, not an id, someone else's, or any lookup failure)."""
    if not class_id or not is_uuid(class_id):
        return False
    try:
        rows = get_supabase().table("folders").select("id").eq("id", class_id).eq("user_id", user_id).limit(1).execute().data or []
    except Exception:
        return False
    return bool(rows)


def _crisis_turn(body: ChatRequest, user_id: str) -> ChatResponse:
    """The student's message is a first-person crisis (services.tutor_crisis, hotfix C1): nothing is routed. No skill,
    tool, build, edit, app action, browser command or model call, and no material or assignment is read. The reply is
    the supportive text with 988, in a normal reply's shape (no source chip, button, link or pane), saved to the chat
    like any reply (its title then follows the crisis rule, "Check-in"), never counted toward a limit, and logged as one
    counts-only event. The extension's side panel (no session) gets the same reply.
    The student ALWAYS gets the reply: when the chat can't take the turn (busy, a stale version, not theirs, any error)
    or the save fails, the reply comes back unsaved (no session), and a claimed turn is failed, never left running."""
    tutor_deadline.exempt()  # never a 504 for this message: the reply below is what the student gets
    reply = ChatResponse(answer=tutor_crisis.CRISIS_TEXT)
    return _crisis_bounded(user_id, lambda: _crisis_save(body, user_id, reply)) or reply


CRISIS_DB_WAIT_SECONDS = 2.0  # how long a crisis reply waits for its database writes before it is sent without them


def _crisis_bounded(user_id: str, save=None):
    """Log the crisis event (always, exactly once) and run `save` (claim and save the turn), each in its own thread
    and waited on for at most CRISIS_DB_WAIT_SECONDS in all (services/crisis_events.bounded, shared with the grading
    endpoints). A stalled database never delays the reply or turns it into an error: the caller sends the supportive text
    whatever came back (None when `save` did not finish)."""
    return crisis_events.bounded(tutor_crisis.log_crisis_reply, user_id, save, wait=CRISIS_DB_WAIT_SECONDS)


def _crisis_save(body: ChatRequest, user_id: str, reply: ChatResponse) -> ChatResponse:
    """The old body of _crisis_turn after its event: claim the turn and save the reply to the chat. Any failure
    returns the reply unsaved (a claimed turn is failed, never left running)."""
    if not body.session_id:
        return reply
    turn = None
    try:
        # The chat keeps the guide it is about (only one the student owns) and the class picked, as any turn does.
        guide = _owned_guide(user_id, body.guide_id) if body.guide_id else None
        turn = claim_tutor_turn(
            user_id=user_id,
            session_id=body.session_id,
            expected_version=body.conversation_version,
            message=body.question,
            requested_skill=DEFAULT_SKILL,
            guide_id=guide["id"] if guide else None,
            # A class id the student sent is kept only when it is theirs (the reply itself is the same either way): a crisis
            # message must not file a chat under another student's class (round 13).
            class_id=(body.class_id if _owns_class(user_id, body.class_id) else None) or (guide or {}).get("folder_id"),
        )
        return _finish(user_id, turn, reply)
    except Exception as error:
        # The error's kind only, never the message.
        logger.warning("Tutor crisis reply returned unsaved (%s)", type(error).__name__)
        if turn:
            try:
                fail_tutor_turn(user_id, turn, "The reply could not be saved")
            except Exception:
                logger.warning("Tutor crisis turn could not be failed")
        return reply


# Allowance name shared with the oversized door's logging limit (hotfix C2 / PR #312 counts the same name and numbers).
OVERSIZED_ALLOWANCE = "chat_oversized_crisis"


def crisis_reply_to_oversized(request: Request, exc: RequestValidationError):
    """main.py's validation-error handler, for POST /chat only: a request whose ONLY problem is a question over the
    schema's length is still screened (services.tutor_crisis.screens_long). When it fires, the student gets the
    supportive reply (200, unsaved, no session) and one count event; otherwise None, and the usual 422 stands.

    This runs BEFORE the route's own @limiter (a 422 happens before the route), so it keeps its own guards (review 10, A-M1):
    1. Sign-in first. No valid sign-in gives the usual 422 and no screen of any kind, so nobody anonymous reaches the
       paid light call.
    2. A per-student allowance (30 a minute, the same as /chat) is counted before the light call and before the event is
       logged. Over it: layer 1 only (local, free), and a layer-1 hit still gets the reply (always), just no event.
    3. The handler is run in a worker thread by main.py (run_in_threadpool), so the light call and the sign-in check
       (which can ask Supabase) never block the event loop."""
    if not tutor_crisis.only_question_too_long(exc):
        return None
    try:
        user_id = get_user_id(request.headers.get("authorization", ""))
    except HTTPException:
        return None
    # This handler runs before POST /chat's own 30/minute limiter, so the same per-student limit applies here before an
    # event is written: over it, the student still gets the reply, but no further event is logged (re-review N1).
    text = exc.body["question"]
    counted = None  # None: not asked yet; True/False: the allowance's answer for this request
    fired = tutor_crisis.screens_long(text, light=False)
    if not fired and tutor_crisis.soft_hit(text):
        counted = user_allowance(user_id, OVERSIZED_ALLOWANCE, 30, 60)
        if counted:
            fired = tutor_crisis.screens_long(text)  # layer 1 again (free) then the ONE light call
    if not fired:
        return None
    if counted is None:
        counted = user_allowance(user_id, OVERSIZED_ALLOWANCE, 30, 60)
    tutor_deadline.exempt()
    if counted:
        _crisis_bounded(user_id)  # the event, waited on briefly: a stalled write never delays the reply
    return JSONResponse(content=jsonable_encoder(ChatResponse(answer=tutor_crisis.CRISIS_TEXT)))


def _release_failed_turn(user_id: str, turn, message: str) -> None:
    """Mark the claimed turn failed so the session is free again. A database failure here is logged at ERROR and
    swallowed: the catch path releases what it can and never raises over the error it is already handling."""
    if not turn:
        return
    try:
        fail_tutor_turn(user_id, turn, message)
    except Exception:
        logger.error("Tutor turn could not be released after a failure", exc_info=True)


def _chat(body: ChatRequest, user_id: str, authorization: str) -> ChatResponse:
    # The ONE crisis screen (hotfix C1 and TU2 round 10, Jude): before anything else, on every request (web app, extension
    # side panel, a press, every skill and mode). Layer 1 is Classroom's title crisis screen, is_crisis, imported unchanged;
    # layer 2 is the soft list and its one light check. Nothing below screens again: a fired turn never gets past this line
    # (nothing acts, nothing is queued or offered, a pressed button's action does not run), so a route added below is
    # screened by being below it. tests/test_tutor_crisis_entries.py fails if that stops being so.
    # A button press (body.tool / body.confirm) carries a label the SERVER made ("Make a Learn set from <the guide's title>"), not
    # words the student typed: it is screened by layer 1 only, so a guide called "Hopeless Romantics" cannot turn a press into a
    # crisis reply through the soft list's light check. Typed text (no press) gets both layers. A press whose text is a layer-1
    # line is still answered with 988 and nothing runs.
    if tutor_crisis.screens(body.question, light=not (body.tool or body.confirm)):
        return _crisis_turn(body, user_id)
    # L1b (Jude 2026-12-10): then what the student PASTED (the web app's "Pasted text" chips), whole, by the same screen
    # and with the same reply. Uploaded files and readings are never screened (they quote crisis lines).
    if tutor_crisis.screens_pasted(body.pasted_text):
        return _crisis_turn(body, user_id)
    if body.guide_id and body.note_id:
        raise HTTPException(status_code=400, detail="Choose one study source")
    question = body.question
    material = _load_material(body, user_id)
    # A class the request names (or a guide's own folder) is read only if it is the student's: another student's class is
    # ignored, the chat is All classes, and one log line says so (below, once the chat's id is known).
    foreign = False
    if body.class_id and not saved_chats.owns_class(user_id, body.class_id, get_supabase()):
        body.class_id, foreign = None, True
    class_id = body.class_id or material.owned.get("folder_id")
    if class_id and class_id != body.class_id and not saved_chats.owns_class(user_id, class_id, get_supabase()):
        class_id, foreign = None, True

    turn = None
    if body.session_id:
        turn = claim_tutor_turn(
            user_id=user_id,
            session_id=body.session_id,
            expected_version=body.conversation_version,
            message=question,
            requested_skill=body.skill,
            guide_id=body.guide_id,
            class_id=class_id,
        )
        tutor_deadline.note_turn(user_id, turn)
    if foreign:
        saved_chats.log_foreign_scope(user_id, (turn or {}).get("live_chat_id"))
    skill = turn["active_skill"] if turn else body.skill
    try:
        if skill in BROWSER_SKILLS:
            result = _run_browser_skill(user_id, turn, skill, question)
            _remember_scope(user_id, turn, body)  # a browser-skill turn is sent with the picker's scope too
            return result
        result = _finish(user_id, turn, _reply(body, user_id, question, material, class_id, skill, turn, authorization))
        _remember_scope(user_id, turn, body)
        # What the student shared about themselves goes to the memory the Assistant shares (background).
        from services.student_memory import learn_from_tutor
        learn_from_tutor(user_id, question, body.session_id)
        return result
    except HTTPException as error:
        _release_failed_turn(user_id, turn, str(error.detail))
        raise
    except Exception:
        # chat() answers this with the held reply (never a 500); the turn is released here, whatever the database does.
        _release_failed_turn(user_id, turn, "Unexpected Tutor error")
        raise
