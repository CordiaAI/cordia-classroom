"""POST /chat: every Tutor message, from the web app and the extension side panel.

A message is answered by one of: a browser command (capture / find material),
organizing a guide or note into a class, building a guide or practice set from
the selected material, editing the selected guide's outline, an app action (open a guide, class or
page; move, rename or delete a guide; make a class or notes page), or a grounded Tutor reply. The Tutor
model decides when the student is asking for a Learn set or practice problems: it calls its build_guide or
practice tool (services/llm.TUTOR_TOOLS), and the Tutor offers one button that names the tool and the selected
material (tool_reply). It never builds on its own: only a pressed button (ChatRequest.tool) runs _run_tool, which
starts with one line naming what it is making and the material it is making it from.
"""
import hashlib
import logging
import os
import re
import threading
import time
import contextvars
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from auth_utils import get_user_id
from ids import require_uuid
from database import get_supabase
from rate_limit import limiter, user_allowance
from routers import connectors, folders, guides, practice, quiz, smart_notes
from routers.quiz import _parse_qa_pairs, start_quiz_warmup
from schemas import ChatRequest, ChatResponse
from services import tutor_deadline
from services.entitlements import record as _record_use, require
from services.guidance import learning_guidance, style_instruction
from services.llm import (
    TUTOR_TOOLS, ToolRequest, answer_question, edit_outline, explain_retain_answer, generate_practice_guide, generate_study_guide,
    plan_app_action, write_visual_text, study_guide_is_complete, study_guide_to_flashcards,
)
from services import study_helper, tutor_crisis, tutor_status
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
# An instruction to change the selected guide's outline: "fix the spelling of GihHub", "change X to Y",
# "add a section on Z to my notes". Questions ("what does…", "explain…") are never edits.
OUTLINE_EDIT_VERB = re.compile(
    r"\b(?:add|remove|delete|rewrite|reword|edit|update|fix|correct|change|replace|rename|respell|spell|"
    r"capitali[sz]e|bold|shorten|expand|simplify|reorganize|reorder|insert|include|merge|split|move|put)\b",
    re.IGNORECASE,
)
# Verbs that only mean an edit when the request also names a part of the outline.
OUTLINE_EDIT_TARGET = re.compile(r"\b(?:outline|notes?|sections?|points?|bullets?|headings?|key points|lines?|spelling|typos?|words?|titles?)\b", re.IGNORECASE)
OUTLINE_EDIT_ALWAYS = re.compile(r"\b(?:fix|correct|change|replace|rename|respell|capitali[sz]e)\b", re.IGNORECASE)
QUESTION_START = re.compile(r"^\s*(?:what|why|how|who|when|where|which|explain|describe|define|summari[sz]e|tell me|is|are|does|do)\b", re.IGNORECASE)
# A request for something to study with: "make a Learn set for my Biology class", "create a quiz for my Art History
# class", "rewrite this outline as a Learn set". The Tutor model decides those (its tools), so neither the app-action
# planner nor the outline editor takes them first. Not one: a class, folder, course or page named before the set or
# right after its word ("create a folder for my practice tests", "make a quiz folder"), which is an app action; a part
# of the outline after the word, one word between allowed ("make the practice questions heading bold"); quiz results;
# and the outline made over ("make my outline shorter and add flashcards at the end", "rewrite the outline into
# practice questions format"), which is an edit.
STUDY_WORD = r"(?:learn\s+(?:sets?|sessions?|rounds?)|quiz(?:zes)?|flash\s?cards?|practice|study\s+(?:sets?|guides?))\b"
SMALL_WORD = r"(?:on|about|for|of|from|in|with|to|at|by|and|or)\b"
NOT_A_SET = (rf"(?!\s+(?:(?!{SMALL_WORD})[\w'-]+\s+)?(?:sections?|headings?|parts?|bullets?|points?|lines?|notes|format|"
             r"results?|scores?|grades?|class(?:es)?|folders?|courses?|pages?)\b)")
NOT_APP_THING = r"(?:(?!\b(?:class(?:es)?|folders?|courses?|page)\b).){0,80}?"
# "make my outline shorter", "make the study guide section clearer" (never "make my notes into a quiz").
MAKE_OUTLINE = (r"\bmake\s+(?:my|the|this|that)\s+(?:outline|notes|study\s+guides?|guides?)\b"
                r"(?!\s+(?:into|as|an?|some|for|from|on|about|flash\s?cards?|quiz(?:zes)?|practice|learn)\b)")
# "rewrite this outline as practice notes", "rewrite the outline into practice questions format".
RESHAPE_OUTLINE = r"\b(?:turn|rewrite|convert|transform|redo|reformat)\b.{0,80}?\b(?:as|into)\s+(?:[\w'-]+\s+){0,3}?(?:notes|format)\b"
OUTLINE_MADE_OVER = re.compile(rf"{MAKE_OUTLINE}|{RESHAPE_OUTLINE}", re.IGNORECASE | re.DOTALL)
STUDY_SET_REQUEST = re.compile(
    rf"^(?!.*(?:{MAKE_OUTLINE}|{RESHAPE_OUTLINE})).*?(?:"
    rf"\b(?:create|make|generate|build|set\s+up|put\s+together|give\s+me|get\s+me)\b{NOT_APP_THING}(?<!\bfor\s)\b{STUDY_WORD}{NOT_A_SET}"
    rf"|\b(?:turn|rewrite|convert|transform|redo)\b{NOT_APP_THING}\b(?:into|as)\s+(?:(?:an?|some|my)\s+)?{STUDY_WORD}{NOT_A_SET})",
    re.IGNORECASE | re.DOTALL,
)


def _asks_to_edit_outline(question: str) -> bool:
    if QUESTION_START.search(question) or STUDY_SET_REQUEST.search(question):
        return False
    # A question ("could a Learn session replace my outline?") is not an edit, unless it's a polite request
    # ("can you fix the spelling of GihHub?").
    if question.rstrip().endswith("?") and not study_helper.POLITE_START.search(question):
        return False
    if OUTLINE_MADE_OVER.search(question):
        return True
    return bool(OUTLINE_EDIT_VERB.search(question) and (OUTLINE_EDIT_ALWAYS.search(question) or OUTLINE_EDIT_TARGET.search(question)))


# Requests to do something in the app ("open my BUS 101 class", "put this guide in Biology",
# "rename it to Week 3", "make a class called Art History"). The planner decides; it can say none.
APP_ALWAYS = re.compile(r"\b(?:open|go to|take me|bring up|pull up|navigate|move|put|file|rename|delete|trash)\b", re.IGNORECASE)
APP_VERB = re.compile(r"\bshow me\b", re.IGNORECASE)
APP_NOUN = re.compile(
    r"\b(?:class(?:es)?|folders?|courses?|library|calendar|dashboard|progress|settings|canvas|assistant|"
    r"page|guides?|study ?guides?|notes? page|flashcards|quiz|practice)\b",
    re.IGNORECASE,
)
# Making something in the app is a class or a notes page; making a guide, Learn set, flashcards or practice is the
# Tutor model's call (its tools), so those never reach the planner.
APP_MAKE = re.compile(r"\b(?:create|make|start|new|add)\b", re.IGNORECASE)
APP_MADE = re.compile(r"\b(?:class(?:es)?|folders?|courses?|notes? page|page)\b", re.IGNORECASE)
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


# "Don't…", "please don't…", "let's not…": nothing to do in the app.
SAYS_NOT = re.compile(r"^\s*+(?:(?:ok(?:ay)?|so|and|no|please)[,!.]?\s++)*+(?:don['’]?t|do\s++not|never|let['’]?s\s++not)\b",
                      re.IGNORECASE)


def _is_request(question: str) -> bool:
    # A question ("open Learn for the art history guide?") asks about the app, not for an action in it, unless
    # it's a polite request ("can you open my Biology class?"); neither does a "don't".
    if QUESTION_START.search(question) or SAYS_NOT.search(question) or STUDY_SET_REQUEST.search(question):
        return False
    return not question.rstrip().endswith("?") or bool(study_helper.POLITE_START.search(question))


def _asks_for_app_action(question: str) -> bool:
    return _is_request(question) and bool(APP_ALWAYS.search(question) or (APP_VERB.search(question) and APP_NOUN.search(question))
                                          or (APP_MAKE.search(question) and APP_MADE.search(question)))


# "Plan my week", "help me plan out my week", "open plan my week": the Plan my week tool (/week).
PLAN_WEEK = re.compile(r"\bplan\s+(?:out\s+)?my\s+(?:whole\s+)?week\b", re.IGNORECASE)


def _asks_to_plan_week(question: str) -> bool:
    return _is_request(question) and bool(PLAN_WEEK.search(question))


# "Make a diagram of the stages of mitosis", "visualize the water cycle", "can you draw a timeline of…".
VISUAL_REQUEST = re.compile(
    r"^\s*visuali[sz]e\b|\b(?:make|create|draw|generate|build|show|give|design|sketch)\b.{0,40}?"
    r"\b(?:visual|diagram|chart|infographic|graphic|illustration|mind ?map|flow ?chart|timeline|concept map)s?\b",
    re.IGNORECASE,
)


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


def _visual(user_id: str, question: str, material: Material) -> Optional[ChatResponse]:
    """A visual the student described: the Tutor writes its text and the app draws it (web /api/visual)."""
    tutor_status.note_step("Drawing a diagram")
    written = write_visual_text(question, material.content)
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


def _app_action(user_id: str, question: str, material: Material, authorization: str,
                turn: Optional[dict] = None) -> Optional[ChatResponse]:
    """Do what the student asked in the app, using only their own guides and classes; None when it isn't an app action."""
    supabase = get_supabase()
    owned_guides = supabase.table("study_guides").select("id,title,folder_id").eq("user_id", user_id) \
        .order("updated_at", desc=True).limit(300).execute().data or []
    owned_classes = supabase.table("folders").select("id,name").eq("user_id", user_id).limit(200).execute().data or []
    plan = plan_app_action(question, material.guide, owned_guides, owned_classes)
    action = plan.get("action")
    guide = next((item for item in owned_guides if item["id"] == plan.get("guide_id")), None)
    folder = next((item for item in owned_classes if item["id"] == plan.get("class_id")), None)
    title = lambda item: (item or {}).get("title") or "Untitled guide"
    name = lambda item: (item or {}).get("name") or "Untitled class"
    guide_link = lambda item: {"href": f"/guide/{item['id']}", "label": title(item)}
    class_link = lambda item: {"href": f"/folder/{item['id']}", "label": name(item)}
    needs_guide = action in {"move", "rename_guide", "delete_guide"} or (action == "open" and plan.get("guide_id"))
    needs_class = action == "rename_class" or (action == "open" and plan.get("class_id")) or (action == "move" and plan.get("class_id"))
    if action == "missing" or (needs_guide and not guide) or (needs_class and not folder):
        missing = str(plan.get("name") or "").strip()[:100]
        return ChatResponse(answer=(
            f"I couldn't find “{missing}” in your guides or classes." if missing
            else "I couldn't find that in your guides or classes. Say its name as it shows in Library."
        ), action="not_found")

    if action == "open":
        pane = None
        if guide:
            tab = GUIDE_TABS.get(plan.get("tab"))
            # Jude's rule (review F6b round 4, L6): a tool that would generate on open (no cards, quiz or practice set
            # yet) never opens from a typed message. The selected guide gets the offer's one button; another guide, a
            # line to pick it in the picker, and no button.
            if tab and not guide_opens(user_id, guide["id"], plan["tab"]):
                if material.guide and material.guide["id"] == guide["id"]:
                    request = ToolRequest("practice" if plan["tab"] == "practice" else "build_guide", {})
                    return tool_reply(request, material, turn, user_id, question, tool=plan["tab"])
                return ChatResponse(answer=f"Pick {title(guide)} in the picker above, and I'll make {OPEN_MAKES[plan['tab']]} from it.",
                                    action="needs_material")
            if plan.get("tab") == "flashcards":
                cards_from_pairs(user_id, guide["id"])
            link = {"href": tab.format(id=guide["id"]) if tab else f"/guide/{guide['id']}", "label": title(guide)}
            pane = _pane(plan["tab"] if tab else "outline", guide)
        elif folder:
            link = class_link(folder)
        elif plan.get("page") in PAGES:
            href, label = PAGES[plan["page"]]
            link = {"href": href, "label": label}
        else:
            return None
        return ChatResponse(answer=f"Opening {link['label']}.", action="navigate", link=link, pane=pane)
    if action == "move":
        moved = guides.move_guide(guide["id"], guides.MoveGuideRequest(folder_id=folder["id"] if folder else None), authorization)
        unshared = _unshared_note(moved)
        if not folder:
            return ChatResponse(answer=f"Took {title(guide)} out of its class.{unshared}", action="organized_material", link=guide_link(guide))
        return ChatResponse(answer=f"Moved {title(guide)} to {name(folder)}.{unshared}", action="organized_material", link=class_link(folder))
    if action == "rename_guide" and str(plan.get("title") or "").strip():
        renamed = guides.rename_guide(guide["id"], guides.RenameGuideRequest(title=str(plan["title"])[:500]), authorization)
        return ChatResponse(answer=f"Renamed {title(guide)} to {renamed['title']}.", action="renamed_guide",
                            link={"href": f"/guide/{guide['id']}", "label": renamed["title"]})
    if action == "create_class" and str(plan.get("name") or "").strip():
        created = folders.create_folder(folders.FolderNameRequest(name=str(plan["name"])[:100]), authorization)["folder"]
        return ChatResponse(answer=f"Made the class {name(created)}.", action="created_class", link=class_link(created))
    if action == "rename_class" and str(plan.get("name") or "").strip():
        renamed = folders.rename_folder(folder["id"], folders.FolderNameRequest(name=str(plan["name"])[:100]), authorization)["folder"]
        return ChatResponse(answer=f"Renamed {name(folder)} to {name(renamed)}.", action="renamed_class", link=class_link(renamed))
    if action == "delete_guide":
        # Deleting can't be undone, so the student confirms it with a button.
        return ChatResponse(answer=f"Delete {title(guide)}? This can't be undone.", action="confirm_delete",
                            confirm={"kind": "delete_guide", "guide_id": guide["id"], "title": title(guide)})
    if action == "new_note":
        note_title = str(plan.get("title") or "").strip()[:500] or "Untitled notes"
        created = guides.save_guide(guides.SaveGuideRequest(
            title=note_title, notes="", source_type="notes", folder_id=folder["id"] if folder else None,
        ), authorization)["guide"]
        return ChatResponse(answer=f"Made a notes page, {title(created)}.", action="navigate", link=guide_link(created))
    # Making a guide, Learn set or practice set is the Tutor's own tool (_run_tool), never the planner's.
    return None


# ---- The Tutor as a study helper (services/study_helper): a test to study for gets a plan, not a lecture ----

# "Make a study guide for my exam", "make flashcards to review for the test": the student asked for a thing, so the
# Tutor model gets the message (and decides whether to call a tool), not the study plan.
MAKE_THING = re.compile(r"\b(?:create|make|generate|build|turn)\b.*\b(?:guides?|flashcards?|practice|notes?|outline|visual|diagram|learn)\b", re.IGNORECASE)
STUDY_HELPER_SKILLS = {None, "explain", "plan", "retain"}
BUILD_WINDOW = timedelta(minutes=15)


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
FLASHCARD_WORD = re.compile(r"\bflash\s?cards?\b", re.IGNORECASE)
QUIZ_WORD = re.compile(r"\bquiz(?:zes)?\b", re.IGNORECASE)
LEARN_WORD = re.compile(r"\blearn\b", re.IGNORECASE)
PROBLEMS_PER_SET = 10  # routers/practice.PROBLEMS_PER_SET: the practice board opens only a whole saved set


def asked_tool(request_name: str, question: str) -> str:
    """Which study tool the student asked for, once the model has called a tool: practice for its practice tool; for
    build_guide, Flashcards or Quiz when the request names them (and not Learn), else Learn."""
    if request_name == "practice":
        return "practice"
    if not LEARN_WORD.search(question or ""):
        if FLASHCARD_WORD.search(question or ""):
            return "flashcards"
        if QUIZ_WORD.search(question or ""):
            return "quiz"
    return "learn"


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


def tool_reply(request: ToolRequest, material: Material, turn: Optional[dict], user_id: str = "", question: str = "",
               today: Optional[date] = None, tool: str = "") -> ChatResponse:
    """What the Tutor says when its model calls a tool: it never builds. With material selected, a short line and one
    button that names the tool and the material (pressing it sends ChatRequest.tool with that material, and _run_tool
    builds); with nothing selected, one line to pick a guide in the picker, and no button. Nothing is looked up: the
    topic and any guide the model named are never used to pick a source. The extension's side panel (no session) can't
    show a button, so it gets the line alone.
    A guide selected in the chat: the tool asked for (Learn, Flashcards, Quiz or Practice) opens on it at once, in the
    pane, when the guide already has what that tool uses (guide_opens); otherwise the button names that build and the
    guide, and the press opens the tool after it builds."""
    what = TOOL_WHAT[TOOL_KINDS[request.name]]
    picked = _picked(material)
    if not turn:
        return ChatResponse(answer=f"To make {what}, open the Tutor in the Cordia web app and pick a guide in the picker.",
                            action="needs_material")
    if not picked:
        return ChatResponse(answer=f"Pick a guide in the picker above, and I'll make {what} from it.", action="needs_material")
    title = _clip(material.title, CONFIRM_TITLE_CHARS) or "your material"
    button = {"kind": "build", "tool": request.name, "material": picked}
    label = f"Make {what} from {title}"
    if material.guide:
        tool = tool or asked_tool(request.name, question)
        if guide_opens(user_id, material.guide["id"], tool):
            today = today or datetime.now(timezone.utc).date()
            # The test date the student gave, else the one this chat's last study plan has (never its guide).
            planned = (_last_plan(turn) or {}).get("test_date")
            when = study_helper.parse_test_date(question, today) or (date.fromisoformat(planned) if planned else None)
            return open_tool(tool, material.guide, when, today, material.source, user_id)
        label = f"Make {OPEN_MAKES[tool]} from {title}"
        if tool != "practice":
            button.update({"tool": "build_guide", "open": tool})
    button.update({"label": label, "prompt": label})
    return ChatResponse(answer="I can do that. Press the button to start.", action="offer_tool",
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
        return ChatResponse(answer=f"Pick a guide above or attach your notes, and I'll make {TOOL_WHAT[kind]} from them.",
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


def _study_helper(body: ChatRequest, user_id: str, question: str, material: Material, class_id: Optional[str],
                  skill: Optional[str], turn: Optional[dict]) -> Optional[ChatResponse]:
    """A plan when the student is studying for a test; None for everything else.
    Only in the web app's Tutor (a session): the plan's buttons and Learn live there. The extension side
    panel sends no session and shows only the answer text, so it always gets its normal answer."""
    if not turn or skill not in STUDY_HELPER_SKILLS or body.retain_context or body.assignment_key:
        return None
    # Another thing asked for by name ("make flashcards…", "draw a diagram…") is the Tutor model's to decide.
    if MAKE_THING.search(question) or STUDY_SET_REQUEST.search(question) or VISUAL_REQUEST.search(question):
        return None
    if study_helper.asks_to_study_for_test(question):
        return _study_plan(body, user_id, question, material)
    # "It's on Friday": the date the last plan asked for.
    pending = _last_plan(turn)
    if pending and not pending.get("test_date") and len(question) <= 80 and not QUESTION_START.search(question) \
            and study_helper.parse_test_date(question, _today(body)):
        return _study_plan(body, user_id, question, material, carried=pending)
    return None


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


def _edit_outline(user_id: str, material: Material, question: str) -> Optional[ChatResponse]:
    """Change the selected guide's outline as the student asked and save it; None when nothing changed."""
    guide = material.guide
    before = guide.get("notes") or ""
    edited = edit_outline(before, question, guide.get("study_guide") or "")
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


def _reply(body: ChatRequest, user_id: str, question: str, material: Material, class_id: Optional[str],
           skill: Optional[str], turn: Optional[dict], authorization: str) -> ChatResponse:
    # A button that names a tool (a study plan's "Build the Learn set") runs it without asking the model.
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
    # First: "open my calendar" or "make flashcards for X" also read as the Plan or Retain skill.
    # Not when the request plainly works on the selected material or the student picked a class above.
    if skill not in {"edit_outline", "organize"} and VISUAL_REQUEST.search(question):
        drawn = _visual(user_id, question, material)
        if drawn:
            return drawn
    # "I need to study for my bio test" / "make a Learn for it": a plan with buttons, before any lecture.
    helped = _study_helper(body, user_id, question, material, class_id, skill, turn)
    if helped:
        return helped
    # "Plan my week": the Plan my week tool, beside the chat in the web app (the extension has no session and
    # keeps its normal answer).
    if turn and skill in {None, "explain", "plan"} and _asks_to_plan_week(question):
        return ChatResponse(answer="Opening Plan my week.", action="navigate", link=WEEK_LINK, pane=_pane("week"))
    # "What's in my Notion page on X" / "quiz me on my Google Doc": the Tutor reads that app, if it's on for the Tutor.
    if skill in {None, "explain"} and not body.class_id:
        app = connectors.tutor_material(user_id, question)
        if app and app.get("problem"):
            return ChatResponse(answer=app["problem"])
        if app:
            source = {"type": "connector", "id": app["connector"], "title": app["title"]}
            reply = _tutor_reply(body, user_id, question, Material(content=app["text"], source=source), skill, turn)
            # Part of the page wasn't read: said after the answer, never inside the material the answer is made from.
            if app.get("note"):
                reply.answer = f"{reply.answer}\n\n{app['note']}"
            return reply
    if (skill in {None, "explain", "build_guide", "practice", "organize", "plan", "retain"} and not body.class_id
            and _asks_for_app_action(question)):
        done = _app_action(user_id, question, material, authorization, turn)
        if done:
            return done
    if skill == "plan" and not material.content.strip():
        return ChatResponse(
            answer="Open Canvas calendar reminders on the Dashboard to review what is due today and what is coming next.",
            action="opened_plan_help",
        )
    if skill == "organize" and body.class_id:
        return _organize(material, body.class_id, authorization)
    if skill == "organize":
        return _organize(material, body.class_id, authorization)
    # Before the empty-material check: a new notes page can be edited while still empty.
    if material.guide and (skill == "edit_outline" or (skill in {None, "explain"} and _asks_to_edit_outline(question))):
        edited = _edit_outline(user_id, material, question)
        if edited:
            return edited
    if skill == "edit_outline":
        return ChatResponse(answer=(
            "I couldn't make that change to the outline. Say what to change, like “fix the spelling of GihHub”."
            if material.guide else "Pick a guide above, then tell me what to change in its outline."
        ))
    if not material.content.strip():
        if material.source:
            return ChatResponse(answer=(
                f"{material.source.get('title') or 'The selected material'} is selected, but it does not contain "
                "readable study material yet. Add content or choose another source."
            ))
        if skill != "explain":
            return ChatResponse(answer="Choose a study guide, note, or uploaded file before asking Cordia.")
        # A general chat: no material selected, answered from general knowledge. The source says so,
        # so the reply is never mistaken for one based on the student's material (it is saved with it).
        # Its specific claims are checked after it lands (POST /tutor/check-claims), never before.
        reply = _tutor_reply(body, user_id, question, material, skill, turn, class_id)
        if reply.action is None:  # an answer, not a tool's reply
            reply.source = GENERAL_SOURCE
        return reply
    if skill == "practice":
        _check_picked_class(user_id, body)
        return _create_guide(user_id, material, class_id, "practice")
    if skill == "build_guide":
        _check_picked_class(user_id, body)
        return _create_guide(user_id, material, class_id, "guide")
    return _tutor_reply(body, user_id, question, material, skill, turn, class_id)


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
    finally:
        tutor_status.end()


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
    and waited on for at most CRISIS_DB_WAIT_SECONDS in all. A stalled database never delays the reply or turns it
    into an error: the caller sends the supportive text whatever came back (None when `save` did not finish)."""
    out = {}

    def log():
        try:
            tutor_crisis.log_crisis_reply(user_id)  # exactly once per fired turn, saved or not
        except Exception:
            logger.warning("Tutor crisis event not logged")

    def run_save():
        try:
            out["reply"] = save()
        except Exception as error:
            logger.warning("Tutor crisis reply returned unsaved (%s)", type(error).__name__)

    threads = [threading.Thread(target=contextvars.copy_context().run, args=(log,), name="crisis-log", daemon=True)]
    if save:
        threads.append(threading.Thread(target=contextvars.copy_context().run, args=(run_save,), name="crisis-save",
                                        daemon=True))
    for thread in threads:
        thread.start()
    give_up = time.monotonic() + CRISIS_DB_WAIT_SECONDS
    for thread in threads:
        thread.join(max(0.0, give_up - time.monotonic()))
    if any(thread.is_alive() for thread in threads):
        logger.warning("Tutor crisis reply sent without waiting for a slow database write")
    return out.get("reply")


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
            class_id=body.class_id or (guide or {}).get("folder_id"),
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


def crisis_reply_to_oversized(request: Request, exc: RequestValidationError):
    """main.py's validation-error handler, for POST /chat only: a request whose ONLY problem is a question over the
    schema's length is still screened (services.tutor_crisis.screens_long). When it fires, the student gets the
    supportive reply (200, unsaved, no session) and one count event; otherwise None, and the usual 422 stands."""
    if not tutor_crisis.only_question_too_long(exc) or not tutor_crisis.screens_long(exc.body["question"]):
        return None
    try:
        user_id = get_user_id(request.headers.get("authorization", ""))
    except HTTPException:
        return None
    # This handler runs before POST /chat's own 30/minute limiter, so the same per-student limit applies here before an
    # event is written: over it, the student still gets the reply, but no further event is logged (re-review N1).
    tutor_deadline.exempt()
    if user_allowance(user_id, "chat_oversized_crisis", 30, 60):
        _crisis_bounded(user_id)  # the event, waited on briefly: a stalled write never delays the reply
    return JSONResponse(content=jsonable_encoder(ChatResponse(answer=tutor_crisis.CRISIS_TEXT)))


def _chat(body: ChatRequest, user_id: str, authorization: str) -> ChatResponse:
    # Hotfix C1 (Jude 2026-12-09): the crisis screen comes before anything else, on every request (web app, extension
    # side panel, a press). services.tutor_crisis.is_crisis is Classroom's title crisis screen, imported unchanged.
    if tutor_crisis.screens(body.question):
        return _crisis_turn(body, user_id)
    # L1b (Jude 2026-12-10): then what the student PASTED (the web app's "Pasted text" chips), whole, by the same screen
    # and with the same reply. Uploaded files and readings are never screened (they quote crisis lines).
    if tutor_crisis.screens_pasted(body.pasted_text):
        return _crisis_turn(body, user_id)
    if body.guide_id and body.note_id:
        raise HTTPException(status_code=400, detail="Choose one study source")
    question = body.question
    material = _load_material(body, user_id)
    class_id = body.class_id or material.owned.get("folder_id")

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
    skill = turn["active_skill"] if turn else body.skill
    try:
        if skill in BROWSER_SKILLS:
            return _run_browser_skill(user_id, turn, skill, question)
        result = _finish(user_id, turn, _reply(body, user_id, question, material, class_id, skill, turn, authorization))
        # What the student shared about themselves goes to the memory the Assistant shares (background).
        from services.student_memory import learn_from_tutor
        learn_from_tutor(user_id, question, body.session_id)
        return result
    except HTTPException as error:
        if turn:
            fail_tutor_turn(user_id, turn, str(error.detail))
        raise
    except Exception:
        # The request-id middleware logs the traceback and returns a 500 the client can quote.
        if turn:
            fail_tutor_turn(user_id, turn, "Unexpected Tutor error")
        raise
