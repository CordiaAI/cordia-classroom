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
import json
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
from rate_limit import caller_ip, chip_allowance, client_ip, failed_sign_in, paid_check, user_allowance
from routers import connectors, folders, guides, practice, quiz, smart_notes
from routers.quiz import _parse_qa_pairs, start_quiz_warmup
from schemas import ChatRequest, ChatResponse
from services import tutor_deadline
from services.entitlements import record as _record_use, require
from services.guidance import learning_guidance, style_instruction
from services.llm import (
    OUTLINE_EDIT_TIMEOUT, PANEL_TOOLS, RICH_TEXT_FORMAT, TUTOR_TOOL_TIMEOUT, TUTOR_TOOLS, ToolRequest, answer_question, edit_outline, explain_retain_answer, generate_practice_guide,
    generate_study_guide, write_visual_text, study_guide_is_complete, study_guide_to_flashcards,
)
from services import crisis_events, library_index, saved_chats, study_helper, tutor_agent, tutor_crisis, tutor_reading, tutor_snapshot, tutor_status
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
# The source on an answer that used none of the student's material. No app shows it (the web shows "Using <material>" only).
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
    row = complete_tutor_turn(user_id, turn, response.model_dump(exclude_none=True, exclude={"crisis"}))  # the saved message marks a crisis by its text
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
        return ChatResponse(answer="Which guide or note should I move? Tell me its name and the class, and I'll move it.")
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
        source=material.source,
    )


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
    require(user_id, feature, chars=len(material.content))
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
    library_index.invalidate(user_id)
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


def _visual(user_id: str, question: str, material: Material, timeout: float = TUTOR_TOOL_TIMEOUT, retries: int = 1,
            detail: str = "basic") -> Optional[ChatResponse]:
    """A visual the student described: the Tutor writes its text and the app draws it (web /api/visual, Claude).
    detail: 'detailed' when the student asked for more detail (the Tutor model decides); the app then plans the model first."""
    tutor_status.note_step("Drawing a diagram")
    written = write_visual_text(question, material.content, timeout=timeout, retries=retries)
    if not written:
        tutor_status.retract_step("Drawing a diagram")  # nothing was drawn: the answer carries on as text
        return None
    record(user_id, "tutor")
    return ChatResponse(
        answer=f"Here's a visual: {written['title']}." if written["title"] else "Here's a visual.",
        action="visual",
        # The student's own words go with it, so the web app can pick how to show it (3D only when it fits).
        visual={**written, "request": question[:tutor_agent.REQUEST_CHARS], "detail": detail},
        source=material.source,
    )


def _pressed_visual(user_id: str, question: str, material: Material) -> ChatResponse:
    """A press of "Model this part": its message is the request, drawn at the basic level (More detail stays the
    student's own choice), as the make_visual tool draws it. Not drawn: the reply says so and asks them to try again."""
    require(user_id, "tutor")  # within the plan's Tutor limit, like a typed message
    drawn = _visual(user_id, question, material)
    return drawn or ChatResponse(answer=tutor_agent.NOT_DONE["make_visual"])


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
BUILD_OFFERS = frozenset(TOOL_KINDS)  # the Tutor's two build offers: one button each, never a build by themselves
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


# ---- What the match check reads about a guide (TU2 round 7, Jude: "the match check also decides whether the guide
# covers what was asked, from the guide's title and outline. The word gate goes.") ----
# The outline is the guide's own section headings (the markdown "#" lines of its study guide, which is what the app
# shows as the guide's outline); a guide or file with no headings gives its first lines instead. Capped at
# tutor_agent.OUTLINE_CHARS, and quoted as data: an instruction inside it never changes the check's answer.


def guide_outline(text: str) -> str:
    text = str(text or "")
    heads = [line.strip().lstrip("#").strip(" *_-") for line in text.splitlines() if line.strip().startswith("#")]
    outline = "; ".join(head for head in heads if head) or " ".join(text.split())
    return outline[:tutor_agent.OUTLINE_CHARS]


# Words of a delete request that never point at a guide (they only choose which pick cards a delete shows).
_DELETE_FILLER = frozenset("delete remove erase trash please guide guides notes note mine your this that them those from "
                           "with study class".split())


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
    return tool in library_index.tools_ready(_readiness(user_id, guide_id))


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


def tool_reply(request: ToolRequest, material: Material, turn: Optional[dict], user_id: str = "", question: str = "",
               today: Optional[date] = None, tool: str = "", open_ready: bool = True, answer: str = "") -> ChatResponse:
    """What the Tutor says when its model calls a tool: it never builds. With material selected, a short line and one
    button that names the tool and the material (pressing it sends ChatRequest.tool with that material, and _run_tool
    builds); with nothing selected there is nothing to make it from, and it says so (the agent's own turn never gets
    here with nothing selected: TurnTools.offer hands the model the library instead, H2). Nothing is looked up: the
    topic and any guide the model named are never used to pick a source here. A press with no session can't show a
    button, so it gets the line alone.
    A guide selected in the chat: the tool asked for (Learn, Flashcards, Quiz or Practice) opens on it at once, in the
    pane, when the guide already has what that tool uses (guide_opens); otherwise the button names that build and the
    guide, and the press opens the tool after it builds."""
    what = TOOL_WHAT[TOOL_KINDS[request.name]]
    picked = _picked(material)
    if not turn:
        return ChatResponse(answer=f"I make {what} in the Cordia web app, from your guides and notes. Ask me there and I'll set it up.",
                            action="needs_material")
    if not picked:
        return ChatResponse(answer=f"There's nothing in that to make {what} from yet, so I made nothing.")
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
                        study_plan={"guide": None, "test_date": None, "exam": None, "actions": [button]}, source=material.source)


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
        attach = {"guide": None, "test_date": when.isoformat() if when else None, "exam": plan.get("exam"),
                  "actions": [{"kind": "attach", "label": "Attach notes"}]}
        return ChatResponse(answer=f"There's nothing here to make {TOOL_WHAT[kind]} from yet. Attach your notes and I'll make it from them.",
                            action="needs_material", study_plan=attach if turn else None)
    # The tool the press opens after it builds (Learn unless the offer named Flashcards or Quiz).
    opens = "practice" if kind == "practice" else (body.open_tool or "learn")
    line = confirm_line(kind, source.title, OPEN_MAKES[opens])
    if source.guide:
        guide = source.guide
        # Ready (a second press, another chat's press): it opens, nothing is built.
        if guide_opens(user_id, guide["id"], opens):
            return open_tool(opens, guide, when, today, source.source, user_id)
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
        return open_tool(opens, recent, when, today, source.source, user_id)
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
    require(user_id, "guide", chars=len(source.content))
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
    """A press whose material is no longer what is selected: nothing is built; a fresh offer (or the nothing-to-make-it-from line,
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
    panel has no buttons and builds nothing, so its one tool (H2) names the student's own guide beside its answer."""
    if skill not in {"explain", "retain", None} or body.retain_context or body.assignment_key:
        return None
    return TUTOR_TOOLS if turn else PANEL_TOOLS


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
        tools = _tutor_tools(body, skill, turn)
        panel = bool(tools) and not turn
        answer = answer_question(
            question=question,
            context=material.content,
            mode=body.mode,
            learning_guidance=guidance,
            conversation=history or earlier,
            allow_clarification=skill in {"explain", "retain", None},
            rich_text=body.rich_text and not body.voice,
            full_history=bool(history),
            tools=tools,
            library=_panel_library(user_id) if panel else "",
            panel=panel,
        )
        if isinstance(answer, ToolRequest):
            if answer.name == "offer_guides":  # the side panel: its answer, and an Open in Cordia link for the guide that fits
                record(user_id, "tutor")
                return _panel_offer(user_id, answer, material, question)
            # The student asked for a set to study with: a button to make it (never a build), not an answer. Not
            # counted as a Tutor use.
            return tool_reply(answer, material, turn, user_id, question, _today(body))
    record(user_id, "tutor")
    return ChatResponse(answer=plain_opening(answer), source=material.source)


PANEL_LINK_BASE = (os.getenv("FRONTEND_URL") or "https://classroom.cordiaai.io").rstrip("/")


def _panel_library(user_id: str) -> str:
    """The student's guides (all classes) as the side panel's model reads them: data, in its own tags."""
    shown = library_index.render(user_id, library_index.load(user_id))
    return f"<library>\n{tutor_agent.as_data(shown)}\n</library>" if shown else ""


def _panel_offer(user_id: str, request: ToolRequest, material: Material, question: str) -> ChatResponse:
    """The side panel (no session, no buttons): the answer the model wrote beside its offer_guides call, with an "Open in
    Cordia" link for each guide it named that is the student's own (an unknown id gives no link; the answer stands). The link
    goes to the guide's own page, which opens it and generates nothing. If the model wrote no answer, it is asked again
    without tools, so the student always gets one."""
    text = (request.text or "").strip()
    if not text:
        text = answer_question(question=question, context=material.content, allow_clarification=True, panel=True)
    named = [item for item in dict.fromkeys(str(item) for item in (request.arguments.get("guides") or []))][:2]
    links = []
    for row in filter(None, (library_index.owned_guide(user_id, item) for item in named)):
        label = " ".join(re.sub(r"[\[\]()]", " ", str(row.get("title") or "your guide")).split())[:80] or "your guide"
        links.append(f"[Open {label} in Cordia]({PANEL_LINK_BASE}/guide/{row['id']})")
    answer = "\n\n".join(filter(None, [text, *links]))
    return ChatResponse(answer=plain_opening(answer), source=GENERAL_SOURCE if not material.source else material.source)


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
CLASS_GUIDE_TITLES = 30
# Words a student says around a name ("open the pharm guide in my bio class") that are not part of it.
FILLER_WORDS = frozenset("the my a an this that these those our your guide guides class classes course notes note page set "
                         "study for on of in to called named".split())
LIST_GUIDES = 25
LIST_READINGS = 30  # of lectures, and of notes, in one list_guides result
SCHEDULE_ITEMS = 15
MAX_READS = 6  # parts of the student's material, and earlier chats, one turn may read: about 25,000 tokens
READ_ENOUGH = ("That is as much as one reply can read. Answer from what you have read, say plainly which guides, lectures or notes "
               "that covers, and offer to go on with the rest next.")


# What changes the student's own things: asked with one named button first (TurnTools.asks_first). Delete always is.
WRITES = frozenset({"rename_guide", "rename_class", "move_guide", "create_class", "new_note", "edit_outline"})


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


# TU2 round 15: words that name a study tool or make a request, never a topic (candidate_guides ignores them).
TOPIC_NOISE = frozenset("""quiz quizzes flashcard flashcards card cards learn practice study guide guides notes note outline set sets
make build open give gimme show start drill need want please could would can you some more about from with this that these those
what whats how does for the and into onto your mine class course unit chapter lecture problems questions exercises question
problem terms term""".split())


def topic_words(text) -> list:
    """The topic words of a text: lower-case words of four or more letters that are not a tool's or a request's own word."""
    return [word for word in dict.fromkeys(re.findall(r"[a-z0-9']+", str(text or "").casefold()))
            if len(word) >= 4 and word not in TOPIC_NOISE]


def same_word(a: str, b: str) -> bool:
    """Two words that are the same up to an ending ("sorting", "sort"; "algorithm", "algorithms"): one starts with the other."""
    return a.startswith(b) or b.startswith(a)


def guide_headings(text: str) -> list:
    """A study guide's own section headings (its markdown "#" lines): what the app shows as its outline."""
    return [line.strip().lstrip("#").strip(" *_-") for line in str(text or "").splitlines() if line.strip().startswith("#")]


class Ambiguous(Exception):
    """A name that matches two or more of the student's rows: nothing is picked for them (review M5)."""

    def __init__(self, kind: str, rows: list):
        super().__init__(kind)
        self.kind, self.rows = kind, rows


def _distinct(labels: list) -> list:
    """The labels, numbered where two are still the same."""
    seen: dict = {}
    total = {label: labels.count(label) for label in labels}
    out = []
    for label in labels:
        seen[label] = seen.get(label, 0) + 1
        out.append(f"{label} #{seen[label]}" if total[label] > 1 else label)
    return out


CHECK_FAILED_LEAD = "I couldn't check that request just now, so I haven't done anything yet. "
# A reply that names an action carries it as a "do" button (its token, tool and arguments, saved by the server with the
# reply): a press, or a typed yes to that reply, runs exactly what it named.
# Tools whose guide argument names their target (open_tool falls back to the selected guide).
GUIDE_TARGET = {"open_tool", "open_guide", "move_guide", "rename_guide", "delete_guide"}
OUT_OF_TURN = "That needs more time than this reply has left, so I haven't started it. Ask me again in a new message."
OUTLINE_EDIT_MIN_SECONDS = 20  # an outline edit starts with min(40s, the time left) once at least this much is left
ARGUMENT_CHARS = 500
MAX_CHECKS = 2  # match checks a turn: a turn makes at most 8 steps + 2 checks + 1 tool's own model call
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
            if "maxLength" in spec:  # a request in the student's own words: a long, detailed ask is cut to fit, never refused
                value = value[:spec["maxLength"]]
            elif len(value) > ARGUMENT_CHARS:
                raise ValueError(f"{name}: {key} is too long.")
            if "enum" in spec and value not in spec["enum"] and "default" in spec:
                value = spec["default"]  # an optional choice the model got wrong: its safe default, never a refused action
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


class TurnTools:
    """The tools of one turn, each a thin wrapper over the router function it calls, scoped to the caller's own rows.
    A read-only tool returns small data for the model (ids, titles, short summaries); any other returns the reply
    that ends the turn. A name the student gave that matches none of their own rows is a 404 for a lookup (the model
    reads it) and a "couldn't find" reply for an action, never another student's row."""

    def __init__(self, body: ChatRequest, user_id: str, question: str, material: Material, class_id: Optional[str],
                 turn: Optional[dict], authorization: str, today: date):
        self.body, self.user_id, self.question, self.material = body, user_id, question, material
        self.class_id, self.turn, self.authorization, self.today = class_id, turn, authorization, today
        self._guides: Optional[list] = None
        self._classes: Optional[list] = None
        self.sources: list = []
        self.reads: list = []  # what read_material and read_chat were asked for this turn, at most MAX_READS
        self.read: dict = {}  # id -> what read_material gave the model this turn: the only material a reply can say it used
        self.looked_inside = False  # the model has seen what is inside the library this turn, not only titles
        self.held: Optional[ChatResponse] = None  # the reply offer_guides was called with, while that is checked
        self.held_none_fit = False  # it said none of the student's guides fits
        self.offered_guides: list = []  # the guides offer_guides put beside the answer
        self.mismatch = False
        self.typed_yes = set()  # tools the match check passed on the student's own typed message this turn
        self.named = False  # a press (or typed yes) of a saved named action: its saved arguments are the target
        self._verdicts: dict = {}

    # -- the student's own guides and classes, and finding one by what the student or the model called it --

    def guides(self) -> list:
        if self._guides is None:
            self._guides = get_supabase().table("study_guides").select("id,title,folder_id,updated_at").eq("user_id", self.user_id) \
                .order("updated_at", desc=True).limit(300).execute().data or []
        return self._guides

    def classes(self) -> list:
        if self._classes is None:
            self._classes = get_supabase().table("folders").select("id,name").eq("user_id", self.user_id).limit(200).execute().data or []
        return self._classes

    def labels(self, kind: str, rows: list) -> list:
        """Distinct labels for rows that share a name (review round 2, N2): a guide's class and last change, a class's
        number of guides, and a number when even those are the same."""
        if kind == "guide":
            named = [self.label(row) for row in rows]
        else:
            counts: dict = {}
            for guide in self.guides():
                counts[guide.get("folder_id")] = counts.get(guide.get("folder_id"), 0) + 1
            named = [f"{row.get('name') or 'Untitled class'} ({counts.get(row['id'], 0)} guide{'' if counts.get(row['id'], 0) == 1 else 's'})"
                     for row in rows]
        return _distinct(named)

    def label(self, guide: dict) -> str:
        """A guide as a choice names it: title, class and the day it was last changed (review M5)."""
        names = {row["id"]: row.get("name") for row in self.classes()}
        return f"{guide.get('title') or 'Untitled guide'} ({names.get(guide.get('folder_id')) or 'no class'}, updated {str(guide.get('updated_at') or '')[:10] or 'unknown'})"

    def _matches(self, rows: list, ref, field: str) -> list:
        """The rows the student may mean: by id, by exact name (every one with that name), or else every row whose name
        has all the words they said ("the pharm guide"). A pick from a choice never comes back as words: its button
        carries the row's id (review round 2, N2)."""
        said = _text(ref, 300)
        wanted = said.casefold().strip(" .\"'“”")
        if not wanted:
            return []
        by_id = [row for row in rows if row["id"] == said]
        if by_id:
            return by_id
        exact = [row for row in rows if str(row.get(field) or "").strip().casefold() == wanted]
        if exact:
            return exact
        words = [word for word in re.findall(r"[\w']+", wanted) if word not in FILLER_WORDS]
        if not words:
            return []
        named = lambda row: re.findall(r"[\w']+", str(row.get(field) or "").casefold())
        return [row for row in rows if all(any(part.startswith(word) for part in named(row)) for word in words)]

    def _one(self, rows: list, ref, field: str, kind: str) -> Optional[dict]:
        found = self._matches(rows, ref, field)
        if len(found) > 1:
            raise Ambiguous(kind, found[:4])
        return found[0] if found else None

    def find_guide(self, ref) -> Optional[dict]:
        if _text(ref).casefold() in {"", "this", "it", "this guide", "the guide", "my guide", "selected"}:
            return self.material.guide
        return self._one(self.guides(), ref, "title", "guide")

    def find_class(self, ref) -> Optional[dict]:
        return self._one(self.classes(), ref, "name", "class")

    def _guide_or_404(self, ref) -> dict:
        guide = self.find_guide(ref)
        if not guide:
            raise HTTPException(status_code=404, detail=f"No guide called “{_text(ref, 100)}” in the student's guides.")
        return guide

    @staticmethod
    def not_found(name) -> ChatResponse:
        missing = "" if is_uuid(_text(name)) else _text(name, 100)  # an id the model passed is never echoed
        # TU2 round 15 (Jude: "No dead ends"): never only "I couldn't find X". H2: and never a way forward that sends the student
        # to do what the Tutor can do (open or move things, answer, quiz): it asks only for what only they know, the exact name.
        way = "Tell me its name as it shows in your Library and I'll try again."
        return ChatResponse(answer=(f"I couldn't find “{missing}” in your guides or classes. {way}" if missing
                                    else f"I couldn't find that in your guides or classes. {way}"),
                            action="not_found")

    def mentions(self, topic) -> str:
        """The student's guides, lectures and notes with the topic's words in them, for the model to read and judge; "" when
        there are none it hasn't seen (read this turn, or selected). The library list shows titles only, so "nothing covers that" is never said from it."""
        seen = {*self.read, (self.material.source or {}).get("id")}
        self.looked_inside = self.looked_inside or bool(_text(topic))
        found = [(name, row) for name, rows in library_index.search(self.user_id, topic).items() for row in rows if row["id"] not in seen]
        if not found:
            return ""
        try:
            names = {row["id"]: _text(row.get("name"), 60) for row in self.classes()}
        except Exception:  # the lines are still useful without their class
            names = {}
        lines = [f"- {name.lower().rstrip('s')} | {library_index.reading_line(row, names)}" for name, row in found]
        return f"These of theirs have “{_text(topic, 100)}” in the title or text:\n" + tutor_agent.as_data("\n".join(lines))

    def help_instead(self, tool: str, why: str, topic="") -> tutor_agent.Continue:
        """H2 (Jude: "the Tutor never tells the student to do something the Tutor could do itself"). Where the app used to send the
        student off to choose a guide itself, the model is handed the turn back: it answers right now, and offers the guide that fits
        (offer_guides, named by id from the library it was shown, checked here against the student's own rows). Nothing
        here chooses, opens or builds, and no word of the message is read. topic: what the model said it is about, looked up
        in the text of their library."""
        found = self.mentions(topic)
        return tutor_agent.Continue(
            f"{why} {found + chr(10) if found else ''}Do not tell the student to pick or open anything. Help in your next message: answer what they asked right "
            "here (for a quiz, five numbered questions, no answers, from the guide, lecture or note that fits: read it "
            "with read_material first, and use general knowledge only when none fits), then call offer_guides with the id "
            f"of the guide in the library list that fits (an empty list when none does) and tool \"{tool if tool in OPEN_NAMES else 'learn'}\".")

    def unread_text(self, guides: list) -> str:
        """The first part of each of these guides that the model hasn't had in front of it this turn, now read; "" when it has
        seen them all, or they hold no text."""
        selected = (self.material.source or {}).get("id") if self.material.content.strip() else None
        pages = []
        for row in guides:
            if row["id"] in self.read or row["id"] == selected or len(self.reads) >= MAX_READS:
                continue
            try:
                page = self.tool_read_material({"id": row["id"]})
            except Exception:  # the answer is written: a guide that can't be read now is not worth losing it
                logger.warning("A guide the Tutor offered could not be read", exc_info=True)
                continue
            if row["id"] in self.read:
                pages.append(f"id {row['id']}: {tutor_agent.as_data(page)}")
        return "\n\n".join(pages)

    def lost(self, name, tool: str = "learn") -> tutor_agent.Continue:
        """A guide or class a navigation named that is not the student's: the model reads that and helps (it has the library)."""
        said = "" if is_uuid(_text(name)) else f" called “{_text(name, 100)}”"
        return self.help_instead(tool, f"None of the student's guides or classes is{said} (an id must be copied from the library list).",
                                 "" if is_uuid(_text(name)) else name)

    def when(self) -> Optional[date]:
        planned = (_last_plan(self.turn) or {}).get("test_date")
        return study_helper.parse_test_date(self.question, self.today) or (date.fromisoformat(planned) if planned else None)

    # -- the match check (item 7, review H1, M1, N4, N5): before anything that opens, changes, creates or spends --

    def _last_ai(self) -> dict:
        earlier = ((self.turn or {}).get("messages") or [])[:-1]
        return next((m for m in reversed(earlier) if m.get("role") in {"ai", "assistant"}), {}) or {}

    def _earlier_student(self) -> str:
        earlier = ((self.turn or {}).get("messages") or [])[:-1]
        return next((str(m.get("text") or "") for m in reversed(earlier) if m.get("role") == "user"), "")

    def offered_actions(self) -> list:
        """The named actions the Tutor's last reply offered (its Yes or pick buttons), as the server saved them."""
        last = self._last_ai()
        return [action for action in ((last.get("study_plan") or {}).get("actions") or [])
                if isinstance(action, dict) and action.get("kind") == "do" and action.get("token")]

    def verdict(self, name: str, arguments: dict, rows: Optional[dict] = None) -> dict:
        """The match check for this turn's action, asked once per tool a turn and at most MAX_CHECKS times a turn (a
        model that keeps reaching for more actions is not asked about again: they don't run). The check is given the
        student's previous message, and the app's own named question when the last reply was one: never text the model
        wrote, which material can shape (review N4). It is told what is selected, and for a study tool or a build the
        guide the action would use (title and outline), so the same call says whether that guide covers what was asked
        (TU2 round 7)."""
        if name not in self._verdicts and len(self._verdicts) >= MAX_CHECKS:
            return {"match": False, "covers": None, "options": []}
        if name not in self._verdicts:
            asked = str(self._last_ai().get("text") or "") if self.offered_actions() else ""
            target = self.topic_guide(name, rows or {})
            self._verdicts[name] = tutor_agent.match_check(
                self.question, name, arguments, self._earlier_student(), asked,
                selected=self.material.title if self.material.source else "",
                guide={key: target[key] for key in ("title", "outline", "class", "others", "likely") if key in target} if target else None)
        return self._verdicts[name]

    def guide_match_data(self, guide: Optional[dict]) -> dict:
        """What the check is shown besides a guide's title and outline (TU2 round 13, Jude: a guide the student's words
        clearly fit opens; the check can tell only if it knows the guide's class and what else the student has): the
        guide's class name, and the student's other guides as "title (class)", the newest first. Data, quoted by the
        check; never a word match here."""
        names = {row["id"]: row.get("name") for row in self.classes()}
        others = [self.other_label(row, names) for row in self.other_guides(guide)]
        likely = [self.other_label(row, names) for row in self.candidate_guides(self.question, guide)]
        return {"class": names.get((guide or {}).get("folder_id")) or "", "others": others, "likely": likely}

    def candidate_guides(self, text: str, guide: Optional[dict] = None, headings: bool = False) -> list:
        """TU2 round 15 (Jude, item 4: the same case must not flip between runs). The student's own guides, other than `guide`,
        whose title (and with headings=True, when no title does, the headings of their study guide) shares a word with `text`,
        best first, ties by title: a fixed, repeatable candidate list from the student's own data. It only chooses WHICH guide
        the match check is shown as a likely fit (or judged, see resolve): the check still decides by meaning whether it
        covers the topic and whether anything opens, so no word match here ever opens, builds or changes anything."""
        words = topic_words(text)
        if not words:
            return []
        rows = self.other_guides(guide)

        def scored(texts: dict) -> list:
            found = []
            for row in rows:
                theirs = topic_words(texts.get(row["id"], ""))
                score = sum(1 for word in words if any(same_word(word, other) for other in theirs))
                if score:
                    found.append((-score, str(row.get("title") or "").casefold(), row["id"], row))
            return [row for *_key, row in sorted(found, key=lambda item: item[:3])]
        found = scored({row["id"]: row.get("title") or "" for row in rows})
        if found or not headings or not rows:
            return found
        try:
            full = get_supabase().table("study_guides").select("id,study_guide").eq("user_id", self.user_id) \
                .in_("id", [row["id"] for row in rows]).execute().data or []
        except Exception:
            logger.warning("Tutor guide headings unavailable", exc_info=True)
            return []
        return scored({row["id"]: " ".join(guide_headings(row.get("study_guide") or "")) for row in full})

    def other_guides(self, guide: Optional[dict]) -> list:
        """The student's own guides but this one, newest first, as many as the check is shown (never another student's:
        self.guides() is this caller's rows)."""
        mine = (guide or {}).get("id")
        return [row for row in self.guides() if row["id"] != mine][:tutor_agent.OTHER_GUIDES]

    @staticmethod
    def other_label(row: dict, names: dict) -> str:
        """A guide as the check is shown it and copies it back in "fits": "title (class)"."""
        return f"{row.get('title') or 'Untitled guide'} ({names.get(row.get('folder_id')) or 'no class'})"

    def fitting_guides(self, fits, guide: Optional[dict]) -> list:
        """TU2 round 14 (Jude: match across ALL the student's guides). The student's own guides, other than `guide`, that
        the check named in "fits" as clearly covering the topic (it copies them from the list it was shown; a name that is
        not one of them is dropped there and here), at most four. Which guide fits is the check's meaning judgement."""
        names = {row["id"]: row.get("name") for row in self.classes()}
        wanted = {tutor_agent.other_label(name) for name in fits or [] if isinstance(name, str)}
        return [row for row in self.other_guides(guide) if tutor_agent.other_label(self.other_label(row, names)) in wanted][:4]

    def topic_guide(self, name: str, rows: dict) -> Optional[dict]:
        """The guide (or selected file) a study tool or build would use, as the check reads it: {"title", "outline",
        "class", "others", "selected"}; None for any other action, or when nothing is picked (then the pick line asks)."""
        if name == "open_tool":
            guide = rows.get("guide") or self.material.guide
            if not guide:
                return None
            selected = bool(self.material.guide) and self.material.guide["id"] == guide["id"]
            if selected:
                text = self.material.content
            else:
                full = _owned_guide(self.user_id, guide["id"], "id,title,study_guide,notes") or guide
                text = full.get("study_guide") or full.get("notes") or ""
            return {"title": guide.get("title") or "Untitled guide", "outline": guide_outline(text), "selected": selected,
                    **self.guide_match_data(guide)}
        if name in BUILD_OFFERS and self.material.source and self.material.content.strip():
            return {"title": self.material.title, "outline": guide_outline(self.material.content), "selected": True,
                    **self.guide_match_data(self.material.guide)}
        return None

    def use_other_guide(self, tool: str, guide: dict) -> ChatResponse:
        """A guide other than the selected one that clearly covers what was asked (TU2 round 14): the tool opens on it at
        once when it already has what the tool uses (Flashcards from its pairs included, as any open); otherwise that
        guide's own one-press named button, never a build."""
        if guide_opens(self.user_id, guide["id"], tool):
            return open_tool(tool, guide, self.when(), self.today, None, self.user_id)
        title = _clip(guide.get("title") or "Untitled guide", CONFIRM_TITLE_CHARS)
        owned = _load_owned_material(ChatRequest(question=self.question, content="", guide_id=guide["id"]), self.user_id)
        request = ToolRequest("practice" if tool == "practice" else "build_guide", {} if tool == "practice" else {"opens": tool})
        return tool_reply(request, owned, self.turn, self.user_id, self.question, self.today, tool=tool, open_ready=False,
                          answer=f"{title} covers that. Press the button to start.")

    def not_covered(self, name: str, args: dict, rows: dict, covers: Optional[str], fits=()) -> ChatResponse:
        """TU2 round 7. The check passed, but it said the guide doesn't cover what was asked ("no") or couldn't tell
        ("unsure", or no answer). Nothing opens by itself and nothing is refused. Unsure (Jude: "show the one-press
        named button, never open and never refuse"): the named button for that tool and guide. No: that guide never
        opens and is never offered (round 14, Jude: "match across ALL the student's guides ... never offer the selected
        guide when it doesn't cover the topic"). When the check named one other guide of the student's that clearly
        covers it, the tool opens on that guide; when it named two or more, the student picks (a named button each);
        when none, the model is handed the turn to answer and offer (help_instead). No reply here is built from the message's words."""
        target = self.topic_guide(name, rows)
        tool = args.get("tool") if name == "open_tool" else asked_tool(name, args.get("opens"))
        build = ("practice" if tool == "practice" else "build_guide") if name == "open_tool" else name
        guide = (rows.get("guide") or self.material.guide) if name == "open_tool" else self.material.guide
        title = _clip(target["title"], CONFIRM_TITLE_CHARS)
        if covers == "no":
            # Round 14 (Jude: "match across ALL the student's guides ... never offer the selected guide when it doesn't
            # cover the topic"): the check named the student's other guides that clearly cover it. One: the tool opens on
            # it. Two or more: which one (a pick, one named button each). None: the pick line alone, no button for the
            # guide that doesn't cover it.
            better = self.fitting_guides(fits, guide)
            if len(better) == 1:
                return self.use_other_guide(tool, better[0])
            if len(better) > 1:
                picked = self.which("open_tool", {"tool": tool}, Ambiguous("guide", better))
                return picked.model_copy(update={"answer": "More than one of your guides covers that. Which one?"})
            return self.help_instead(tool, "The selected guide doesn't cover that, and none of the student's other guides clearly does.", args.get("topic"))
        if target["selected"]:
            # The selected material: its one-press named button (tool, material and hash, as every offer's). A press
            # opens the tool when the guide already has it, else builds it and opens it.
            answer = f"Use {title} for that? Press the button to start."
            request = ToolRequest(build, {"opens": tool} if name == "open_tool" and build == "build_guide" else
                                  ({} if name == "open_tool" else args))
            return self.offer(request,
                              tool=tool if self.material.guide else "", open_ready=False, answer=answer)
        if guide:
            # Round 8, L1: another guide the student owns, and the check couldn't tell: that guide's own one-press named
            # button (tool, material and hash, as any offer), never an open. The web selects the guide by its id on the
            # press, and the press opens what is ready or builds it.
            owned = _load_owned_material(ChatRequest(question=self.question, content="", guide_id=guide["id"]), self.user_id)
            request = ToolRequest(build, {"opens": tool} if build == "build_guide" else {})
            return tool_reply(request, owned, self.turn, self.user_id, self.question, self.today, tool=tool, open_ready=False,
                              answer=f"Use {title} for that? Press the button to start.")
        return self.help_instead(tool, "That guide isn't selected and couldn't be checked against what was asked.")

    def resolve(self, name: str, args: dict) -> Optional[tuple]:
        """(arguments with every guide and class named by its row id, the rows) or None when a name matches none of the
        caller's rows (the tool then says so and changes nothing). Raises Ambiguous for two or more."""
        resolved, rows = dict(args), {}
        self.by_candidate = False  # H2: set when the guide is a word-match candidate, not one the model named
        if name in GUIDE_TARGET:
            given = args.get("guide")
            if given is not None or name != "open_tool":
                guide = self.find_guide(given)
                if guide is None and (_text(given) or name != "open_tool"):
                    if name != "open_tool":
                        return None
                    # TU2 round 15 (never a dead end, item 3; "sorting algorithms" must find Recursion and Sorting, item 4): the
                    # model named a topic where a guide's name goes. Nothing was found by that name, so it is no name: with a
                    # guide selected the selected guide is judged as for any topic; with none selected, the student's own guide
                    # whose title or headings share the topic's words is the one the match check is asked about (candidate
                    # only: the check still decides by meaning whether it covers the topic, and only a clear yes opens it).
                    # No guide at all gives the pick line.
                    guide = None if self.material.guide else next(iter(self.candidate_guides(f"{given} {self.question}", None, headings=True)), None)
                    self.by_candidate = guide is not None
                    if guide is None:
                        resolved.pop("guide", None)
                if guide:
                    resolved["guide"], rows["guide"] = guide["id"], guide
        if _text(args.get("class_name")):
            folder = self.find_class(args["class_name"])
            if folder is None:
                return None
            resolved["class_name"], rows["class"] = folder["id"], folder
        return resolved, rows

    def describe(self, name: str, args: dict, rows: dict, target: str = "", target_kind: str = "") -> tuple:
        """(the named question, its Yes label) for an action: the exact action and its target (review N4). target: the
        distinct label of the row a "Which one?" button stands for, in place of that row's plain name."""
        guide = (target if target_kind == "guide" else "") or (rows.get("guide") or self.material.guide or {}).get("title") or "this guide"
        course = (target if target_kind == "class" else "") or (rows.get("class") or {}).get("name") or ""
        new = _text(args.get("title") or args.get("name"), 120)
        material = self.material.title if self.material.source else "your material"
        named = {
            "open_tool": (f"Open {OPEN_NAMES.get(args.get('tool'), 'it')} on {guide}?", f"Yes, open {OPEN_NAMES.get(args.get('tool'), 'it')}"),
            "open_guide": (f"Open {guide}?", f"Yes, open {guide}"),
            "open_class": (f"Open {course}?", f"Yes, open {course}"),
            "open_page": (f"Open {PAGES.get(args.get('page'), ('', 'that page'))[1]}?", f"Yes, open {PAGES.get(args.get('page'), ('', 'it'))[1]}"),
            "open_plan_my_week": ("Open Plan my week?", "Yes, open Plan my week"),
            "open_record_lecture": ("Open Record lecture?", "Yes, open Record lecture"),
            "move_guide": ((f"Move {guide} to {course}?", f"Yes, move it to {course}") if course
                           else (f"Take {guide} out of its class?", "Yes, take it out")),
            "rename_guide": (f"Rename {guide} to “{new}”?", f"Yes, rename it to “{new}”"),
            "rename_class": (f"Rename {course} to “{new}”?", f"Yes, rename it to “{new}”"),
            "create_class": (f"Make a class called “{new}”?", f"Yes, make “{new}”"),
            "new_note": (f"Make a notes page called “{new or 'Untitled notes'}”{f' in {course}' if course else ''}?", "Yes, make the page"),
            "delete_guide": (f"Delete {guide}{f' from {course}' if course and target_kind != 'guide' else ''}?", f"Yes, delete {guide}"),
            "make_visual": (f"Draw a visual of “{_text(args.get('request'), 120) or self.question[:120]}”?", "Yes, draw it"),
            "edit_outline": (f"Change the outline of {guide}: “{_text(self.question or args.get('request'), 120)}”?", "Yes, change it"),
            "build_guide": (f"Make {OPEN_MAKES.get(asked_tool('build_guide', args.get('opens')), 'a Learn set')} from {material}?", "Yes, make it"),
            "practice": (f"Make practice problems from {material}?", "Yes, make them"),
        }
        return named[name]

    def confirm(self, name: str, args: dict, rows: dict, lead: str = "") -> ChatResponse:
        """One named Yes or No question for the action (review N5): Yes runs exactly this action with these rows (its
        button carries them, saved by the server); No answers in text."""
        question, yes = self.describe(name, args, rows)
        if name == "edit_outline":
            # The press sends the button's label, not the edit, and could come with another guide selected: the button
            # keeps the student's own words and the guide they were about.
            args = {**args, "request": self.question, "guide": (self.material.guide or {}).get("id")}
        action = {"kind": "do", "label": yes, "prompt": yes, "token": secrets.token_urlsafe(9), "tool": name, "arguments": args}
        return ChatResponse(answer=f"{lead}{question}", action="confirm_action",
                            study_plan={"guide": None, "test_date": None, "exam": None,
                                        "actions": [action, {"kind": "choice", "label": "No", "prompt": "No, don't"}]})

    def confirm_organize(self, class_id: str) -> ChatResponse:
        """Organize mode (a class picked in the app): the selected guide or note moves on the press."""
        folder = self.find_class(class_id)
        if not folder:
            return self.not_found(class_id)
        kind = "guide" if self.material.guide else "note"
        row = self.material.guide or self.material.note
        return self.confirm("move_guide", {kind: row["id"], "class_name": folder["id"]}, {"guide": row, "class": folder})

    def which(self, name: str, args: dict, many: Ambiguous) -> ChatResponse:
        """Two or more rows match: a question naming the action, one button per row, each carrying its row's id."""
        key = "guide" if many.kind == "guide" else "class_name"
        actions = []
        for row, label in zip(many.rows, self.labels(many.kind, many.rows)):
            picked = {**args, key: row["id"]}
            known = {"guide": row} if many.kind == "guide" else {"class": row}
            if many.kind == "class" and name in GUIDE_TARGET:
                try:
                    known["guide"] = self.find_guide(picked.get("guide")) or {}
                except Ambiguous:
                    pass
            question, _yes = self.describe(name, picked, known, target=label, target_kind=many.kind)
            actions.append({"kind": "do", "label": question.rstrip("?"), "prompt": question.rstrip("?"), "token": secrets.token_urlsafe(9),
                            "tool": name, "arguments": picked})
        actions.append({"kind": "choice", "label": "None of these", "prompt": "None of these"})
        return ChatResponse(answer=f"Which {many.kind} do you mean?", action="which_action",
                            study_plan={"guide": None, "test_date": None, "exam": None, "actions": actions})

    def checked(self, name: str, args: dict, rows: dict, run):
        """Runs the tool only when the student's own words ask for it. Otherwise (a no, or a check that failed) nothing
        that opens, changes, creates or spends runs: the Tutor asks one named Yes or No question, and for a build offer
        ask_build decides (no question on a no; the named build button itself when the check failed). A typed yes to the
        app's own named question runs exactly what it named."""
        verdict = self.verdict(name, args, rows)
        if name == "delete_guide":
            # Review 5, M1c: a delete is always checked and always ends at its own named confirm (one press, "Delete X
            # from Y? This can't be undone."): on a yes and when the check is unsure. On a no, nothing is asked or
            # deleted: the model answers in text.
            if verdict.get("error") or verdict["match"]:
                return run()
            self.mismatch = True
            return tutor_agent.Continue("The student's own words don't ask to delete anything. Answer them in text; "
                                        "delete and offer nothing.")
        if verdict.get("error") or not verdict["match"]:
            self.mismatch = True
            lead = CHECK_FAILED_LEAD if verdict.get("error") else ""
            if name in BUILD_OFFERS:  # Jude, round 5: the question about a build is its named button, one press
                return self.ask_build(name, args, rows, lead, failed=bool(verdict.get("error")))
            return self.confirm(name, args, rows, lead=lead)
        named = next((action for action in self.offered_actions() if action.get("tool") == name), None)
        if named and len(self.offered_actions()) == 1 and verdict.get("agrees") is True:
            # Only a plain yes. "No, call it Beta" is a new request: it falls through and asks again.
            return self.run_named(named)
        if verdict.get("covers") != "yes" and self.topic_guide(name, rows) and not self.model_chose(name, rows):
            # TU2 round 7: the check decides whether the guide covers what was asked; only a clear yes acts at once.
            self.mismatch = True
            return self.not_covered(name, args, rows, verdict.get("covers"), verdict.get("fits"))
        if self.asks_first(name, args):
            return self.confirm(name, args, rows)
        if not self.offered_actions():  # not a "yes" to a button or question the app showed last turn
            self.typed_yes.add(name)
        return run()

    def asks_first(self, name: str, args: dict) -> bool:
        """Rename, move, create, delete, outline edits and new notes end in a one-tap confirm; opens, quizzes and
        answers don't. The server decides, whatever the client sends (delete has its own confirm)."""
        if name not in WRITES or self.named:
            return False
        # Nothing to confirm yet: the tool itself asks for the missing name, or says no guide is selected.
        if name == "edit_outline":
            return bool(self.material.guide)
        key = {"rename_guide": "title", "rename_class": "name", "create_class": "name"}.get(name)
        return key is None or bool(_text(args.get(key)))

    def model_chose(self, name: str, rows: dict) -> bool:
        """H2 (Jude: "let the model choose and open the guide, with the server only validating ownership"). The model was
        shown the student's whole library, so a guide it named other than the one selected is its own choice by meaning:
        the server has checked it is the student's (resolve) and no second model veto overrules it. The match check still
        has to say the student's words ask for the action (that is what keeps material from opening things)."""
        guide = rows.get("guide") if name == "open_tool" else None
        # a guide found by word match (the model named a topic, not a guide) is only a candidate: the check still decides
        return bool(guide) and not getattr(self, "by_candidate", False) and not (self.material.guide and self.material.guide["id"] == guide["id"])

    def ask_build(self, name: str, args: dict, rows: dict, lead: str = "", failed: bool = False):
        """A build offer the match check didn't tie to the student's words (Jude, TU2 round 5: never a generic "Yes" that
        leads to a second button). A no, or a message that says not to ("don't make flashcards"), offers nothing: the
        turn goes back to the model, which answers in text (with nothing selected, the model answers in chat, which has no
        button). A check that failed asks, and the question is the named build button itself (tool, material and hash,
        as every offer's), so one press builds; a guide that already opens the tool gets one named open instead. Nothing is
        built or opened here."""
        selected = bool(self.material.source and self.material.content.strip())
        if tutor_agent.negated(self.question) or (not failed and selected):
            return tutor_agent.Continue("The student's own words don't ask for a set to be made. Answer them in text; "
                                        "offer and build nothing.")
        tool = asked_tool(name, args.get("opens"))
        guide = self.material.guide
        if guide and guide_opens(self.user_id, guide["id"], tool):
            return self.confirm("open_tool", {"tool": tool, "guide": guide["id"]}, {"guide": guide}, lead=lead)
        reply = self.offer(ToolRequest(name, args), tool=tool if guide else "")
        if reply.action == "offer_tool":
            question, _yes = self.describe(name, {**args, "opens": tool}, rows)
            reply = reply.model_copy(update={"answer": f"{lead}{question} Press the button to start."})
        return reply

    def run_named(self, action: dict) -> ChatResponse:
        """A named action the Tutor offered and the student said yes to (a press, or a typed yes): exactly the tool and
        arguments the server saved with the offer, never what the model produces again (review N4)."""
        name = action.get("tool")
        handler = getattr(self, f"tool_{name}", None) if name in tutor_agent.CHECKED else None
        if handler is None:
            return ChatResponse(answer="That button doesn't do anything any more. Ask me again.")
        self.named = True
        try:
            saved = action.get("arguments") or {}
            if name == "move_guide" and saved.get("note"):
                if (self.material.note or {}).get("id") != saved["note"]:
                    return ChatResponse(answer="Another page is selected now, so I moved nothing. Ask me again with the right one open.")
                return _organize(self.material, saved.get("class_name"), self.authorization)
            args = tool_arguments(name, saved)
            if name == "edit_outline":
                if saved.get("guide") and (self.material.guide or {}).get("id") != saved["guide"]:
                    return ChatResponse(answer="Another guide is selected now, so I changed nothing. Ask me again with the right one open.")
                args["request"] = str(saved.get("request") or "")  # the student's own message, whole and with its line breaks
            reply = handler(args, "")
        except (ValueError, Ambiguous):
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
        reading = tutor_agent.KINDS.get(call.name) == tutor_agent.READ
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
            return tutor_agent.Again(f"{problem} Call it again with valid arguments, or answer in text.")
        if reading:
            try:
                return handler(args, text)
            except Ambiguous as many:
                names = "; ".join(self.labels(many.kind, many.rows))
                raise HTTPException(status_code=409, detail=f"More than one {many.kind} matches: {names}. Ask which one.")
        try:
            if call.name not in tutor_agent.CHECKED:
                return handler(args, text)
            try:
                found = self.resolve(call.name, args)
            except Ambiguous as many:
                # Review 6, M4: the match check runs BEFORE any pick cards, as for every other action. A no shows no
                # buttons at all (the model answers in text); a yes, or a check that failed, shows the named cards,
                # each of which still needs the student's own press.
                verdict = self.verdict(call.name, args, {})
                if not verdict.get("error") and not verdict["match"]:
                    self.mismatch = True
                    return tutor_agent.Continue("The student's own words don't ask for that. Answer them in text; "
                                                "change, open and offer nothing.")
                return self.which(call.name, args, many)
            if found is None:  # a name that matches none of their rows: the tool says so, and nothing changes
                return handler(args, text)
            resolved, rows = found
            return self.checked(call.name, resolved, rows, lambda: handler(resolved, text))
        except HTTPException as error:
            if error.status_code in {402, 429}:  # a plan limit: the client shows the upgrade, as for any build
                raise
            return tutor_agent.Continue(f"That didn't work: {error.detail}. Tell the student in one plain line.")
        except Exception:
            logger.warning("Tutor tool %s failed", call.name, exc_info=True)
            return tutor_agent.Continue("That didn't work just now. Tell the student in one plain line; don't retry it.")

    # -- read-only lookups --

    def tool_list_guides(self, args: dict, _text_=""):
        rows, reading = self.guides(), library_index.readings(self.user_id)
        if _text(args.get("class_name")):
            folder = self.find_class(args["class_name"])
            if not folder:
                raise HTTPException(status_code=404, detail=f"No class called “{_text(args['class_name'], 100)}”.")
            rows = [row for row in rows if row.get("folder_id") == folder["id"]]
            reading = {kind: [row for row in found if row.get("folder_id") == folder["id"]] for kind, found in reading.items()}
        words = _text(args.get("contains")).casefold().split()
        if words:
            self.looked_inside = True
            inside = library_index.search(self.user_id, " ".join(words), folder["id"] if _text(args.get("class_name")) else None)

            def having(listed: list, kind: str) -> list:  # the words in the title, then the ones with them in the text
                named = [row for row in listed if all(word in str(row.get("title") or "").casefold() for word in words)]
                known = {row["id"] for row in named}
                return named + [row for row in inside.get(kind, []) if row["id"] not in known]
            rows = having(rows, "Guides")
            reading = {kind: having(reading.get(kind, []), kind) for kind in ("Lectures", "Notes")}
        names = {row["id"]: _text(row.get("name"), 60) for row in self.classes()}
        listed = {kind.lower(): [library_index.reading_line(row, names) for row in found[:LIST_READINGS]]
                  + ([f"and {len(found) - LIST_READINGS} more: narrow it by class or words"] if len(found) > LIST_READINGS else [])
                  for kind, found in reading.items() if found}
        return tutor_agent.Listing({"guides": [{"id": row["id"], "title": _text(row.get("title"), library_index.TITLE_CHARS) or "Untitled guide", "class": names.get(row.get("folder_id"))}
                           for row in rows[:LIST_GUIDES]], "total": len(rows), **listed})

    def spent_reading(self, item_id) -> bool:
        """Counts one read; True once the turn has had MAX_READS. Every part read is sent again with each later step."""
        self.reads.append(item_id)
        return len(self.reads) > MAX_READS

    def tool_read_material(self, args: dict, _text_=""):
        if self.spent_reading(args.get("id")):
            return READ_ENOUGH
        item_id = _text(args.get("id"))
        if not is_uuid(item_id):  # a guide's title instead of its id
            item_id = self._guide_or_404(item_id)["id"]
        item = tutor_reading.find(self.user_id, item_id)
        if not item:
            raise HTTPException(status_code=404, detail=tutor_reading.MISSING)
        part = str(args.get("part") or 1)
        found = tutor_reading.page(item, int(part) if part.isdecimal() else 1)
        if item["text"].strip():
            self.read[item["id"]] = {key: item[key] for key in ("type", "id", "title", "folder_id")}
            self.looked_inside = True
            tutor_status.note_step(f"Reading {item['title']}")
            if self.wrote_from(item):  # first, so a long part never cuts it off
                found = f"{tutor_agent.READ_BEFORE}\n{found}"
        return tutor_agent.Reading(found)

    def wrote_from(self, item: dict) -> bool:
        """An earlier reply in this chat names this guide, lecture or note as what it was written from. One that names a class
        (several of its items) doesn't say which, so it counts for none."""
        return any(source.get("id") == item["id"] for source in tutor_agent.material_sources((self.turn or {}).get("messages")))

    def tool_read_chat(self, args: dict, _text_=""):
        if self.spent_reading(args.get("id")):
            return READ_ENOUGH
        said = tutor_reading.read_chat(self.user_id, args.get("id"))
        if said is None:
            raise HTTPException(status_code=404, detail="That id is not one of the student's recent chats.")
        tutor_status.note_step("Looking at an earlier chat")
        return tutor_agent.Reading(said)

    def used_source(self, info: dict, offered: Optional[list] = None) -> Optional[dict]:
        """What the reply's "Using" chip names, or None. The model says what its answer drew on (reply_info), and only what this
        turn really put in front of it counts: the selected material, and what it read. An id it never read, or that isn't
        the student's, names nothing. offered: the guides put beside an answer as buttons ([] when it said none fits).
        When the model reported nothing, the answer came from what it read this turn: the offered ones, or all of it when
        nothing was offered. Several from one class are named by the
        class; otherwise the first, and how many more."""
        # The ids are looked for in whatever shape the model gave them: a list, one string of several, "id | title".
        said = json.dumps(info["used"] if "used" in info else list(offered or ()), default=str)
        named = sorted((item for item in self.read if item in said), key=said.index)
        if offered is None and "used" not in info and "used_material" not in info:
            named = list(self.read)
        selected = self.material.source if self.material.source and self.material.content.strip() else {}
        named = [item for item in named if item != selected.get("id")]
        found = []
        # used_material alone means the selected material only when the model named nothing else. A file or a page has no id.
        if selected and ("selected" in said or bool(selected.get("id") and str(selected["id"]) in said) or (info.get("used_material") is True and not named)):
            found.append({**selected, "folder_id": self.material.owned.get("folder_id")})
        elif info.get("used_material") is True and not named:  # nothing is selected: one thing it read, or several of one class
            homes = {item.get("folder_id") for item in self.read.values()}
            named = list(self.read) if len(self.read) == 1 or (len(homes) == 1 and None not in homes) else []
        found += [self.read[item] for item in named]
        if not found:
            return None
        plain = [{key: value for key, value in item.items() if key != "folder_id"} for item in found]
        if len(found) == 1:
            return plain[0]
        homes = {item.get("folder_id") for item in found}
        folder = None
        if len(homes) == 1:
            try:
                folder = next((row for row in self.classes() if row["id"] in homes), None)
            except Exception:  # the answer is written: a class name is not worth losing it
                logger.warning("Class name for the Tutor's source unavailable", exc_info=True)
        if folder:
            return {"type": "class", "id": folder["id"], "title": folder.get("name") or "Untitled class"}
        return {**plain[0], "more": len(found) - 1}

    def tool_get_quiz_results(self, args: dict, _text_=""):
        guide = self._guide_or_404(args["guide"]) if _text(args.get("guide")) else None
        scores = tutor_snapshot.quiz_scores(self.user_id, guide["id"] if guide else None)
        return {"results": [{key: item[key] for key in ("guide", "score", "date")} for item in scores]}

    def tool_get_progress(self, _args: dict, _text_=""):
        return tutor_snapshot.progress_facts(self.user_id, self.today)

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
        named = _text(args.get("guide"))
        guide = self.find_guide(named) if named else self.material.guide
        if named and not guide:
            return self.lost(named, tool)
        if not guide:
            return self.help_instead(tool, "No guide is selected and none was named.")
        selected = bool(self.material.guide) and self.material.guide["id"] == guide["id"]
        # F6b: a tool opens at once only when the guide already has what it uses (nothing is generated on open).
        if guide_opens(self.user_id, guide["id"], tool):
            # S1: opening a tool reads none of the material's passages, so it carries no "Based on" chip.
            return open_tool(tool, guide, self.when(), self.today, None, self.user_id)
        if selected:
            return self.offer(ToolRequest("practice" if tool == "practice" else "build_guide", {}), tool=tool)
        return self.use_other_guide(tool, guide)  # the guide the model chose, not ready: its own named button, never a build

    def tool_open_guide(self, args: dict, _text_=""):
        guide = self.find_guide(args.get("guide"))
        if not guide:
            return self.lost(args.get("guide"))
        title = guide.get("title") or "Untitled guide"
        return ChatResponse(answer=f"Opening {title}.", action="navigate", link={"href": f"/guide/{guide['id']}", "label": title},
                            pane=_pane("outline", guide))

    def tool_open_class(self, args: dict, _text_=""):
        folder = self.find_class(args.get("class_name"))
        if not folder:
            return self.lost(args.get("class_name"))
        name = folder.get("name") or "Untitled class"
        return ChatResponse(answer=f"Opening {name}.", action="navigate", link={"href": f"/folder/{folder['id']}", "label": name})

    def tool_open_page(self, args: dict, _text_=""):
        if args.get("page") not in PAGES:
            return ChatResponse(answer="I can open your Dashboard, Library, Calendar, Progress, Settings, Canvas or the Assistant.")
        href, label = PAGES[args["page"]]
        return ChatResponse(answer=f"Opening {label}.", action="navigate", link={"href": href, "label": label})

    def tool_open_plan_my_week(self, _args: dict, _text_=""):
        return ChatResponse(answer="Opening Plan my week.", action="navigate", link=WEEK_LINK, pane=_pane("week"))

    def tool_open_record_lecture(self, _args: dict, _text_=""):
        # RECORD-START guard (Jude): "open and start" only when the match check passed on the student's own typed
        # message this turn (checked() adds the tool to typed_yes just before running it). A pressed or replayed
        # button, a saved action, or anything material or a tool result asked for opens Record without starting.
        # The flag rides in the link ({"href", "label", "start"}), so the reply's contract keeps its keys.
        start = "open_record_lecture" in self.typed_yes
        return ChatResponse(answer="I can't record inside the chat. Opening your Library: press Record lecture there to start."
                            if not start else "Opening Record lecture to start recording.",
                            action="navigate", link={**RECORD_LINK, "start": start})

    # -- F6b's build offers: one button for the selected material, never a build --

    def offer(self, request: ToolRequest, tool: str = "", **options) -> ChatResponse:
        if not _picked(self.material):  # nothing to build from: the model answers and offers a guide (H2), never a pick line
            return self.help_instead(tool or asked_tool(request.name, (request.arguments or {}).get("opens")),
                                     "Nothing usable is selected to make that from.", (request.arguments or {}).get("topic"))
        return tool_reply(request, self.material, self.turn, self.user_id, self.question, self.today, tool=tool, **options)

    def build_offer(self, name: str, args: dict) -> ChatResponse:
        return self.offer(ToolRequest(name, args))

    def tool_build_guide(self, args: dict, _text_=""):
        return self.build_offer("build_guide", args)

    def tool_practice(self, args: dict, _text_=""):
        return self.build_offer("practice", args)

    # -- H2: the answer written in chat, with the student's own guide(s) beside it as buttons --

    def guide_button(self, guide: dict, tool: str) -> Optional[dict]:
        """The one named button for a guide the student owns and a study tool, as every offer's (tool, material and hash): it
        opens the tool when the guide has what it uses, else it offers to make it; a press is what makes anything. None when
        the guide has nothing readable to make a set from."""
        owned = _load_owned_material(ChatRequest(question=self.question, content="", guide_id=guide["id"]), self.user_id)
        request = ToolRequest("practice" if tool == "practice" else "build_guide", {} if tool == "practice" else {"opens": tool})
        reply = tool_reply(request, owned, self.turn, self.user_id, self.question, self.today, tool=tool, open_ready=False)
        actions = (reply.study_plan or {}).get("actions") if reply.action == "offer_tool" else None
        return actions[0] if actions else None

    def tool_offer_guides(self, args: dict, text: str = ""):
        """The model's answer (the text it wrote in this same step) with the guide(s) it named as buttons. Every id is checked
        against the student's own rows (library_index.owned_guide): an unknown one, or another student's, gives no button and
        the answer stands. An empty list is "no guide fits": the answer and a button to attach notes to build from. Nothing is
        opened or made here."""
        tool = args.get("tool") if args.get("tool") in OPEN_NAMES else "learn"
        answer = str(text or "").strip()
        named = list(dict.fromkeys(str(item) for item in (args.get("guides") or [])))[:2]
        guides = [row for row in (library_index.owned_guide(self.user_id, item) for item in named) if row]
        buttons = [button for button in (self.guide_button(row, tool) for row in guides) if button]
        self.offered_guides = [row["id"] for row in guides]
        found = "" if named or self.looked_inside else self.mentions(args.get("topic"))  # "none fits" was judged from titles alone
        if not answer and not named and self.held_none_fit:  # called again without its answer: the one it wrote before the check
            return self.held
        if not answer and not buttons and named:
            return tutor_agent.Continue("None of those ids is one of the student's guides. Answer the student in your next message.")
        if not answer and not named:
            return tutor_agent.Again((found + "\nRead the likely one with read_material first. " if found else "") + "Write your answer to the student in the same message as this call.")
        if not answer and self.held:  # it was handed the guide to write from, and wrote nothing
            return tutor_agent.Again("The student has not seen your answer. Write the whole of it in the same message as this call.")
        if not named:
            buttons = [{"kind": "attach", "label": f"Attach notes to make {OPEN_MAKES[tool]}"}]
        plan = {"guide": None, "test_date": None, "exam": None, "actions": buttons} if buttons else None
        built = any(button.get("kind") == "build" for button in buttons)
        ready = f"{_clip(guides[0].get('title'), CONFIRM_TITLE_CHARS)} covers that. Press the button to start." if guides else ""
        reply = ChatResponse(answer=answer or ready, action="offer_tool" if built else None, study_plan=plan, source=GENERAL_SOURCE)
        unread = self.unread_text(guides) if answer else ""
        if unread:  # questions or an answer beside a guide come from that guide, so it is read before they are shown
            # Should the turn break here, what the guide had no part in is not shown as if it did: the button is.
            self.held = reply.model_copy(update={"answer": ready}) if buttons else reply
            self.held_none_fit = False
            return tutor_agent.Unread(f"You wrote that without reading what you offered. The student has not seen your answer yet.\n{unread}\n\nWrite your whole answer again "
                                      "from this, and call offer_guides in that same message: with the ids that cover what they asked, or an empty list if none does.")
        if not found:
            return reply
        self.held, self.held_none_fit = reply, True
        return tutor_agent.Again(f"{found}\nThe student has not seen your answer yet. Read the likely one with read_material. If it covers this, "
                                 "write the answer from it; if none does, write your whole answer again. Call offer_guides in that same message, "
                                 "with the guide's id if one covers it.")

    # -- actions the regex routers used to reach --

    def tool_make_visual(self, args: dict, _text_=""):
        request = _text(args.get("request"), tutor_agent.REQUEST_CHARS) or self.question
        allowed = tutor_agent.budget(TUTOR_TOOL_TIMEOUT, minimum=TUTOR_TOOL_TIMEOUT)
        if allowed is None:  # it needs more of the turn than is left: not started (review N1)
            return ChatResponse(answer=OUT_OF_TURN)
        # A visual of the student's own progress is a share card built here from the figures the server reads
        # (tutor_snapshot.progress_card): no model writes or draws a number on it, and it costs no visual.
        if args.get("own_progress") is True:
            card = tutor_snapshot.progress_card(tutor_snapshot.progress_facts(self.user_id, self.today), self.today)
            if not card:  # fewer than two figures could be read: none is drawn (or invented)
                return tutor_agent.Continue("The student's progress figures can't be read right now. Say so in one plain line; draw nothing.")
            record(self.user_id, "tutor")
            return ChatResponse(answer=f"Here's a visual: {card['title']}.", action="visual",  # no source: no material was used
                                visual={"title": card["title"], "text": card["alt"], "request": "", "detail": "basic", "spec": card})
        detail = args.get("detail") if args.get("detail") in tutor_agent.VISUAL_DETAIL else "basic"
        drawn = _visual(self.user_id, request, self.material, *allowed, detail=detail)
        return drawn or tutor_agent.Continue("The visual could not be drawn. Answer in text instead, and don't say it was drawn.")

    def tool_edit_outline(self, args: dict, _text_=""):
        if not self.material.guide:
            return tutor_agent.Continue("No guide is selected, so there is no outline to change. If one of the student's guides in the "
                                        "library fits, call open_guide for it; otherwise say which guide you need the name of.")
        allowed = tutor_agent.budget(OUTLINE_EDIT_TIMEOUT, minimum=OUTLINE_EDIT_MIN_SECONDS)
        if allowed is None:  # it needs more of the turn than is left: not started (review N1)
            return ChatResponse(answer=OUT_OF_TURN)
        # The student's own words are the edit; the model's restatement only fills in when they are empty. On a press the
        # message is the button's label, and their words are the ones the button kept (confirm).
        words = str(args.get("request") or "").strip()
        words = (words or self.question) if self.named else (self.question or words)
        edited = _edit_outline(self.user_id, self.material, words, *allowed)
        # Nothing changed (it wasn't really an edit): the model answers it as a question instead, as before.
        return edited or tutor_agent.Continue("The outline was not changed. Answer the message in text instead, and don't say it was changed.")

    def tool_study_plan(self, args: dict, _text_=""):
        pending = _last_plan(self.turn)
        carried = pending if pending and not pending.get("test_date") else None
        return _study_plan(self.body, self.user_id, f"{self.question} {_text(args.get('test'), 300)}".strip(), self.material, carried)

    def tool_move_guide(self, args: dict, _text_=""):
        guide = self.find_guide(args.get("guide"))
        if not guide:
            return self.not_found(args.get("guide"))
        folder = self.find_class(args["class_name"]) if _text(args.get("class_name")) else None
        if _text(args.get("class_name")) and not folder:
            return self.not_found(args["class_name"])
        title = guide.get("title") or "Untitled guide"
        moved = guides.move_guide(guide["id"], guides.MoveGuideRequest(folder_id=folder["id"] if folder else None), self.authorization)
        unshared = _unshared_note(moved)  # T7: the move says when the guide stopped being shared with its old class
        if not folder:
            return ChatResponse(answer=f"Took {title} out of its class.{unshared}", action="organized_material",
                                link={"href": f"/guide/{guide['id']}", "label": title})
        name = folder.get("name") or "Untitled class"
        return ChatResponse(answer=f"Moved {title} to {name}.{unshared}", action="organized_material", link={"href": f"/folder/{folder['id']}", "label": name})

    def tool_rename_guide(self, args: dict, _text_=""):
        guide = self.find_guide(args.get("guide"))
        new = _text(args.get("title"), 500)
        if not guide:
            return self.not_found(args.get("guide"))
        if not new:
            return ChatResponse(answer="What should the new name be?")
        renamed = guides.rename_guide(guide["id"], guides.RenameGuideRequest(title=new), self.authorization)
        return ChatResponse(answer=f"Renamed {guide.get('title') or 'Untitled guide'} to {renamed['title']}.", action="renamed_guide",
                            link={"href": f"/guide/{guide['id']}", "label": renamed["title"]})

    def tool_create_class(self, args: dict, _text_=""):
        name = _text(args.get("name"), 100)
        if not name:
            return ChatResponse(answer="What should the class be called?")
        created = folders.create_folder(folders.FolderNameRequest(name=name), self.authorization)["folder"]
        return ChatResponse(answer=f"Made the class {created.get('name') or name}.", action="created_class",
                            link={"href": f"/folder/{created['id']}", "label": created.get("name") or name})

    def tool_rename_class(self, args: dict, _text_=""):
        folder = self.find_class(args.get("class_name"))
        name = _text(args.get("name"), 100)
        if not folder:
            return self.not_found(args.get("class_name"))
        if not name:
            return ChatResponse(answer="What should the new name be?")
        renamed = folders.rename_folder(folder["id"], folders.FolderNameRequest(name=name), self.authorization)["folder"]
        return ChatResponse(answer=f"Renamed {folder.get('name') or 'Untitled class'} to {renamed.get('name') or name}.", action="renamed_class",
                            link={"href": f"/folder/{renamed['id']}", "label": renamed.get("name") or name})

    def tool_new_note(self, args: dict, _text_=""):
        folder = self.find_class(args["class_name"]) if _text(args.get("class_name")) else None
        if _text(args.get("class_name")) and not folder:
            return self.not_found(args["class_name"])
        title = _text(args.get("title"), 500) or "Untitled notes"
        created = guides.save_guide(guides.SaveGuideRequest(title=title, notes="", source_type="notes",
                                                            folder_id=folder["id"] if folder else None), self.authorization)["guide"]
        return ChatResponse(answer=f"Made a notes page, {created.get('title') or title}.", action="navigate",
                            link={"href": f"/guide/{created['id']}", "label": created.get("title") or title})

    def delete_target(self, guide: dict) -> dict:
        """Review 5 L2 and review 6 (round 7): a delete goes straight to its confirm ONLY when the student's own
        message contains the exact title of the guide the check approved, and points at no other guide. Anything else
        ("delete it", a misspelled or partial name, a name that differs from the approved guide) gets a pick card of
        named choices (Ambiguous), so the target never switches after the check. The words only choose which cards
        to show; every card still needs the student's press, and then the confirm."""
        said = " " + " ".join(re.findall(r"[a-zà-ÿ0-9']+", self.question.casefold())) + " "
        rows = self.guides()

        def spoken(row):
            return " " + " ".join(re.findall(r"[a-zà-ÿ0-9']+", str(row.get("title") or "").casefold())) + " "
        words = {word for word in tutor_agent._words(self.question) if len(word) >= 4} - _DELETE_FILLER
        exact = [row for row in rows if spoken(row).strip() and spoken(row) in said]
        if exact:
            longest = max(len(spoken(row)) for row in exact)
            exact = [row for row in exact if len(spoken(row)) == longest]
        named = exact[0] if exact else None
        left = words - set(tutor_agent._words(named.get("title"))) if named else words
        near = [row for row in rows if left & {w for w in tutor_agent._words(row.get("title")) if len(w) >= 3} and row not in exact]
        if exact and not near and any(row["id"] == guide["id"] for row in exact) and len({spoken(row) for row in exact}) == 1:
            return guide  # the exact title typed (identical titles: the one resolved, e.g. a pressed "#2" pick)
        cards = list({row["id"]: row for row in [guide, *exact, *near]}.values())
        raise Ambiguous("guide", cards)

    def tool_delete_guide(self, args: dict, _text_=""):
        guide = self.find_guide(args.get("guide"))
        if not guide:
            return self.not_found(args.get("guide"))
        try:
            # Round 8, L2: a pressed pick card (or a typed yes to one) carries its guide's id: straight to that guide's
            # confirm. Its label, sent back as the message, is never read for a target.
            guide = guide if self.named else self.delete_target(guide)
        except Ambiguous as many:
            return self.which("delete_guide", {**args, "guide": guide["id"]}, many)
        title = guide.get("title") or "Untitled guide"
        # Identical guides (the same title, class and day): the confirm names this one as its pick did, #n and all.
        same = [row for row in self.guides() if (row.get("title") or "") == (guide.get("title") or "")]
        if len(same) > 1 and any(row["id"] == guide["id"] for row in same):
            title = dict(zip((row["id"] for row in same), self.labels("guide", same)))[guide["id"]]
        course = next((row.get("name") for row in self.classes() if row["id"] == guide.get("folder_id")), None)
        if len(same) > 1:
            course = None  # the label already names the class
        # Deleting can't be undone, so the student confirms it with a button; it names the class too (review M5).
        return ChatResponse(answer=f"Delete {title}{f' from {course}' if course else ''}? This can't be undone.", action="confirm_delete",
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


def _class_scope(user_id: str, class_id: Optional[str]) -> tuple[str, list]:
    """The class this chat is about (the caller's own only) and its guides' titles; ("", []) for a general chat."""
    if not class_id or not is_uuid(class_id):
        return "", []
    db = get_supabase()
    rows = db.table("folders").select("id,name").eq("id", class_id).eq("user_id", user_id).limit(1).execute().data or []
    if not rows:
        return "", []
    titles = db.table("study_guides").select("title").eq("user_id", user_id).eq("folder_id", class_id) \
        .order("updated_at", desc=True).limit(CLASS_GUIDE_TITLES).execute().data or []
    return rows[0].get("name") or "Untitled class", [_text(row.get("title"), 80) for row in titles if row.get("title")]


MEMORY_CATEGORIES = {"goal", "interest", "course", "preference"}
# The model's reply_info can call a reply small talk or about the Tutor (no source, no claims check) only when the
# student's message could be one: at most this many words, every one of them a social word or a word for asking about
# the Tutor (SOCIAL_WORDS). One word that names a subject ("define osmosis", "capital of Peru", "ok cool, Marie Curie
# facts") makes it an answer, and the check runs. It can never skip the check otherwise.
SMALL_TALK_MAX_WORDS = 8
REPLY_KINDS = {"small_talk", "about_tutor", "app_help", "answer"}
APP_HELP_MAX_WORDS = 80  # an app_help reply is short; a longer one may hold facts, so the check still runs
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


def reply_source(question: str, info: dict, used: Optional[dict], sources: list, answer: str = "") -> Optional[dict]:
    """The source a text answer carries (TU2 final round). used: the material it really drew on (TurnTools.used_source), which
    the web shows as "Using <material>"; a connected app it read; nothing for small talk or a question about
    the Tutor (the student's message is one: reply_info's kind, held to a short message with no question); nothing for a
    short app_help reply (what the Tutor did, can do or can't do in the app, no fact about the subject); otherwise
    GENERAL_SOURCE, which marks a general answer and is never shown."""
    said = info.get("kind")
    kind = said if isinstance(said, str) and said in REPLY_KINDS else "answer"  # a kind that is not text (a list) is "answer"
    if kind == "app_help":
        if len(answer.split()) > APP_HELP_MAX_WORDS:
            kind = "answer"
    elif kind != "answer" and not social_message(question):
        kind = "answer"
    if used:
        return used
    if sources:
        return sources[-1]
    return None if kind in {"small_talk", "about_tutor", "app_help"} else GENERAL_SOURCE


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
                 open_chat: Optional[str] = None, earlier: Optional[list] = None) -> tuple[list, bool]:
    """The four cached blocks (who the Tutor is, the scope, the snapshot, memory) and whether this is a class chat. The
    scope block carries the student's library (services/library_index): the picked class's guides with their ready tools, or
    every class under All classes, so the model chooses a guide by meaning and names it by id (H2)."""
    class_name, class_guides = _class_scope(user_id, body.class_id)
    library = library_index.load(user_id)
    shown = library_index.render(user_id, library, body.class_id if class_name else None)
    kind = MATERIAL_KINDS.get((material.source or {}).get("type"), "material")
    content = material.content if material.content.strip() else ""
    scope = tutor_agent.Scope(
        today=today, class_name=class_name, class_guides=class_guides, library=shown,
        reading=library_index.render_reading(user_id, library, body.class_id if class_name else None),
        material_id=str(material.owned.get("id") or ""),
        material_title=material.title if material.source else "", material_kind=kind, material=content,
        instructions=[tutor_skill_instruction(skill), TUTOR_SAFETY_POLICY,
                      VOICE_REPLY_STYLE if body.voice else (RICH_TEXT_FORMAT.strip() if body.rich_text else "")])
    if material.source and not content:
        scope.instructions.append(f"{material.title} is selected but has no readable content yet.")
    guidance = learning_guidance(user_id)
    if greeting_message(body.question):
        # Round 15 (Jude: "no deadline or task nudges in a reply to a mood/greeting"; round 5 let a greeting mention one thing due
        # within 48 hours): a bare greeting is shown no deadline, exam or task at all.
        snapshot, chats = GREETING_SNAPSHOT, []
    else:
        chats = tutor_reading.recent_chats(user_id, open_chat)
        snapshot = tutor_snapshot.snapshot(user_id, today) + (f"\nQuestion style that suits this student: {guidance}" if guidance else "")
    system = [tutor_agent.PERSONA, tutor_agent.scope_block(scope), tutor_agent.snapshot_block(snapshot),
              "\n\n".join(filter(None, [tutor_agent.memory_block(_remembered(user_id)), tutor_agent.chats_block(chats),
                                tutor_agent.written_from_material(earlier), tutor_agent.screen_block(body.screen)]))]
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


# TU2 round 15 (Jude: never "I'll open X now" and then "couldn't find X" in one reply). A check on OUR OWN reply text after the
# model, never on the student's words and never deciding anything to open: a sentence of the model's that says it is opening
# something (not a question) is dropped when nothing opened, and is never left beside a "couldn't find".
OPEN_PROMISE = re.compile(r"\b(?:open(?:ing|s|ed)?|pull(?:ing)? up|bring(?:ing)? up|tak(?:e|ing) you to|jump(?:ing)? (?:to|into)|launch(?:ing)?)\b",
                          re.IGNORECASE)
NOT_FOUND_SAID = re.compile(r"\b(?:couldn'?t|could not|can'?t|cannot|can not|didn'?t|did not|unable to|not able to)\s+(?:find|locate|see)\b"
                            r"|\b(?:no|not)\s+(?:guide|match)\b|\bnot found\b|\bdon'?t see (?:a|any|that)\b", re.IGNORECASE)


def without_open_promises(text: str) -> str:
    """The text without its sentences that say something is being opened (a question about opening stays)."""
    kept = [part for part in re.split(r"(?<=[.!?])\s+|\n+", str(text or "").strip())
            if part.strip() and (part.rstrip().endswith("?") or not OPEN_PROMISE.search(part))]
    return " ".join(kept).strip()


def says_not_found(text: str) -> bool:
    return bool(NOT_FOUND_SAID.search(str(text or "")))


HELP_LINE = "Want me to answer that right here in the chat, or build a Learn set from your notes?"
WAY_FORWARD = re.compile(r"\b(?:press the button|button|library|which guide|which one|i can (?:make|build|open|answer|quiz)|want me to|"
                         r"would you like|say its name|tell me its name)\b", re.IGNORECASE)


def with_way_forward(text: str) -> str:
    """A reply that says something was not found always ends with what to do next (Jude, round 15: "No dead ends"): when it
    names no way forward (a button, a question, an offer), the help line is added. A check on our own reply text."""
    text = str(text or "").strip()
    if text and says_not_found(text) and not WAY_FORWARD.search(text):
        return f"{text} {HELP_LINE}"
    return text


OPEN_TOOLS = {"open_tool", "open_guide"}


def tried_to_open(outcome) -> bool:
    """True only when this turn called an open tool or an open/find came back not found. The contradiction drop and
    the pick line apply then and only then: a plain text answer, or any other tool's text, is left as written."""
    reply = getattr(outcome, "reply", None)
    if isinstance(reply, ChatResponse) and reply.action == "not_found":
        return True
    return bool(OPEN_TOOLS & set(getattr(outcome, "called", None) or []))


def with_step_text(reply, text: str, opening: bool = False):
    if isinstance(reply, ChatResponse) and reply.action in {"confirm_action", "which_action"}:
        # The app's own question stands alone: a typed "yes" is checked against it, so it can't sit beside another
        # question the model wrote (which what is on screen could have shaped).
        return reply
    text = str(text or "").strip()
    if opening and isinstance(reply, ChatResponse) and reply.action != "navigate":
        text = without_open_promises(text)  # nothing opened: no "I'll open it now" ahead of the reply
    if not isinstance(reply, ChatResponse) or not text or repeats(text, reply.answer or ""):
        return reply
    if reply.answer and text.endswith(reply.answer.strip()):  # the model already said the tool's line itself
        return reply.model_copy(update={"answer": text})
    return reply.model_copy(update={"answer": f"{text}\n\n{reply.answer}" if reply.answer else text})


def _agent_reply(body: ChatRequest, user_id: str, question: str, material: Material, class_id: Optional[str],
                 skill: Optional[str], turn: dict, authorization: str) -> ChatResponse:
    """One turn of the web app's Tutor: the agent loop (services/tutor_agent) with this turn's tools. Counted as a
    Tutor prompt when it answers in text (an answer, its own choice question, or the class chat's short off-topic
    answer); a turn that only opens something, offers a build or asks because the match check found a mismatch is
    not. Builds count toward their own limits when pressed, as before."""
    require(user_id, "tutor")
    if material.source and material.content.strip():
        tutor_status.note_step(f"Reading {material.title}")
    today = _today(body)
    earlier = (turn.get("messages") or [])[:-1]  # the session's last message is this question
    system, class_chat = agent_system(body, user_id, material, skill, today, turn.get("live_chat_id"), earlier)
    tools = tutor_agent.tools_for(class_chat=class_chat, guide_selected=bool(material.guide))
    if body.assignment_key:  # working on an assignment: nothing is built from it (as before)
        tools = [tool for tool in tools if tool["function"]["name"] not in TOOL_KINDS]
    handlers = TurnTools(body, user_id, question, material, class_id, turn, authorization, today)
    outcome = tutor_agent.run(system, tutor_agent.history_messages(earlier, question), tools, handlers.execute)
    broke = outcome.failed or outcome.out_of_steps or (outcome.reply is None and not (outcome.text or "").strip())
    if handlers.held and broke:  # its answer was written: a later step that broke or said nothing doesn't cost it
        record(user_id, "tutor")
        return handlers.held
    if outcome.reply is not None:
        if outcome.final in {"ask_choice", "offer_new_chat", "offer_guides"} and not handlers.mismatch:
            record(user_id, "tutor")
        opening = tried_to_open(outcome)
        shown = with_step_text(outcome.reply, outcome.step_text, opening)
        # The held answer was written before anything was read after it, so it names no source.
        if outcome.final in {"offer_guides", "offer_new_chat"} and isinstance(shown, ChatResponse) and shown.source and outcome.reply is not handlers.held:
            shown = shown.model_copy(update={"source": handlers.used_source(outcome.info, handlers.offered_guides if outcome.final == "offer_guides" else None) or shown.source})
        if opening and isinstance(shown, ChatResponse) and shown.answer and shown.action in {None, "not_found", "needs_material"}:
            shown = shown.model_copy(update={"answer": with_way_forward(shown.answer)})
        return shown
    # The model's text as written (round 7: no opener rule, trimming or replacement here; the persona says "No slang
    # or filler openers"). Only surrounding whitespace goes.
    answer = outcome.text or ""
    if tried_to_open(outcome):  # only a turn that tried to open something: other text stays exactly as written
        if says_not_found(answer) and OPEN_PROMISE.search(answer):  # "Opening X now. I couldn't find X.": never both
            answer = without_open_promises(answer) or HELP_LINE
        answer = with_way_forward(answer) if answer.strip() else answer
    if not answer.strip() or outcome.out_of_steps or outcome.failed:  # out of steps, time or a provider: not counted (L3, N1)
        return ChatResponse(answer=answer.strip() or "I couldn't answer that just now. Try asking again.")
    record(user_id, "tutor")
    # TU2 round 7 (Jude): no reply is trimmed, stripped or replaced here; the prompt holds greetings and answers
    # about the Tutor to their length, and the eval's bars measure it.
    source = reply_source(question, outcome.info, handlers.used_source(outcome.info), handlers.sources, answer)
    return ChatResponse(answer=answer, source=source)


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
        if skill not in {None, "explain"}:
            # EX1: only a skill that truly works from material (a guide, practice or Retain set) asks for it, and says so.
            return ChatResponse(answer="That needs some study material to work from, and I couldn't read any. Open the page it's on "
                                       "or attach your notes, then ask again.")
        # A general chat (EX1: also the side panel on a page it can't read, a new tab or chrome://settings, which sends no skill):
        # no material selected, answered from general knowledge. The source says so, so the reply is never mistaken for one
        # based on the student's material.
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
    with tutor_agent.turn_deadline():
        return tools.run_named(action)


def _reply(body: ChatRequest, user_id: str, question: str, material: Material, class_id: Optional[str],
           skill: Optional[str], turn: Optional[dict], authorization: str) -> ChatResponse:
    # The model explorer's "Model this part": drawn as asked, or an honest line that it wasn't (never a claimed visual).
    if body.make == "visual" and not (body.tool or body.confirm):  # a press is one kind only, never mixed with another
        return _pressed_visual(user_id, question, material)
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
    # Both change something, so both end in their one named button; a skill kept from an earlier message goes to the model.
    if skill == "organize" and (body.skill == "organize" or not turn):
        if not material.owned or not body.class_id:
            return _organize(material, body.class_id, authorization)  # moves nothing: it asks what is missing
        if not turn:
            return ChatResponse(answer="I haven't moved anything. Moving needs your OK on the Cordia website: ask me there.")
        return TurnTools(body, user_id, question, material, class_id, turn, authorization, _today(body)).confirm_organize(body.class_id)
    if skill == "edit_outline" and turn and body.skill == "edit_outline" and material.guide:
        return TurnTools(body, user_id, question, material, class_id, turn, authorization, _today(body)).confirm("edit_outline", {}, {})
    if skill == "edit_outline" and (body.skill == "edit_outline" or not turn):
        # No session: a client that can't show the button this change must be confirmed with (the side panel).
        return ChatResponse(answer=("I haven't changed anything. Outline changes need your OK on the Cordia website: open this guide there and ask again."
                                    if material.guide else "Which guide's outline should I change? Tell me its name and what to change."))
    if skill in {"build_guide", "practice"} and material.content.strip():
        _check_picked_class(user_id, body)
        return _create_guide(user_id, material, class_id, "guide" if skill == "build_guide" else "practice")
    if turn:
        return _agent_reply(body, user_id, question, material, class_id, skill, turn, authorization)
    return _sessionless_reply(body, user_id, question, material, class_id, skill)


# No limit before the route: the crisis screen runs first (_chat), then the student's CHAT_LIMIT. A limit here answered a
# crisis message with "too many requests" before the screen could run.
@router.post("/chat", response_model=ChatResponse)
def chat(body: ChatRequest, request: Request, authorization: str = Header(default="")):
    try:
        user_id = get_user_id(authorization)
    except HTTPException as error:
        raise failed_sign_in(request, error)
    caller_ip.set(client_ip(request))  # for paid_check's per-address count inside _chat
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
            return ChatResponse(answer=tutor_crisis.CRISIS_TEXT, crisis=True)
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
    reply = ChatResponse(answer=tutor_crisis.CRISIS_TEXT, crisis=True)
    if not tutor_crisis.event_allowed(user_id):
        return reply  # over the student's crisis_event allowance: the reply, unsaved and with no event (database bounded)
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

    This runs BEFORE the route (a 422 happens before the route), so it keeps its own guards (review 10, A-M1):
    1. Sign-in first. No valid sign-in gives the usual 422 and no screen of any kind, so nobody anonymous reaches the
       paid light call.
    2. A per-student allowance (30 a minute, the same as /chat) is counted before the light call and before the event is
       logged. Over it: no light call, and a soft phrase counts as a crisis (fail safe); the reply comes with no event.
    3. The handler is run in a worker thread by main.py (run_in_threadpool), so the light call and the sign-in check
       (which can ask Supabase) never block the event loop."""
    if not tutor_crisis.only_question_too_long(exc):
        return None
    try:
        user_id = get_user_id(request.headers.get("authorization", ""))
    except HTTPException:
        return None
    # This handler runs before POST /chat and its per-student CHAT_LIMIT, so the same per-student limit applies here before an
    # event is written: over it, the student still gets the reply, but no further event is logged (re-review N1).
    text = exc.body["question"]
    counted = None  # None: not asked yet; True/False: the allowance's answer for this request
    fired = tutor_crisis.screens_long(text, light=False)
    if not fired and tutor_crisis.soft_hit(text):
        counted = user_allowance(user_id, OVERSIZED_ALLOWANCE, 30, 60)
        # Within the allowance: layer 1 again (free) then the ONE light call. Over it: the fail safe, as for any message over
        # the paid check's allowance (tutor_crisis.screen): a crisis reply with no model call.
        fired = tutor_crisis.screens_long(text) if counted else True
    if not fired:
        return None
    if counted is None:
        counted = user_allowance(user_id, OVERSIZED_ALLOWANCE, 30, 60)
    tutor_deadline.exempt()
    if counted:
        _crisis_bounded(user_id)  # the event, waited on briefly: a stalled write never delays the reply
    return JSONResponse(content=jsonable_encoder(ChatResponse(answer=tutor_crisis.CRISIS_TEXT, crisis=True)))


def _release_failed_turn(user_id: str, turn, message: str) -> None:
    """Mark the claimed turn failed so the session is free again. A database failure here is logged at ERROR and
    swallowed: the catch path releases what it can and never raises over the error it is already handling."""
    if not turn:
        return
    try:
        fail_tutor_turn(user_id, turn, message)
    except Exception:
        logger.error("Tutor turn could not be released after a failure", exc_info=True)


CHAT_LIMIT = 30  # messages a minute, per student, counted after the crisis screen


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
    # The paid light check is bounded per student (paid_check, asked only when a soft phrase needs it); over it, the message
    # gets the supportive reply with no model call.
    if tutor_crisis.screens(body.question, light=False if (body.tool or body.confirm) else paid_check(user_id)):
        return _crisis_turn(body, user_id)
    # L1b (Jude 2026-12-10): then what the student PASTED (the web app's "Pasted text" chips), whole, by the same screen
    # and with the same reply. Uploaded files and readings are never screened (they quote crisis lines).
    # A generous per-student ceiling on reading chips whole (up to the material limit each); over it, each chip's first and
    # last stretch is read, so the screen's cost stays bounded and a crisis line at either end still gets the reply.
    if tutor_crisis.screens_pasted(body.pasted_text, whole=not body.pasted_text or chip_allowance(user_id)):
        return _crisis_turn(body, user_id)
    # Only a message the screen let through is counted and can be refused.
    if not user_allowance(user_id, "chat", CHAT_LIMIT, 60):
        raise HTTPException(status_code=429, detail="Too many requests. Wait a moment and try again.")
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
