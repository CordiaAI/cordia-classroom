"""
Pydantic models for API request/response validation.
All inputs are constrained at the schema level (defense in depth).
"""

from pydantic import BaseModel, Field, StringConstraints, ValidationError, field_validator, model_validator
from typing import Annotated, List, Literal, Optional
from urllib.parse import urlparse

from services.exam_guard import is_exam_url
from services.tutor_limits import MAX_MESSAGE_CHARS, MAX_PASTED_CHARS, MAX_PASTED_CHIPS


class ImageData(BaseModel):
    """Single captured image for vision analysis."""
    data: str = Field(..., max_length=2_000_000)  # base64 data URL (~1.5MB max)
    slide_index: Optional[int] = None  # which slide this image belongs to
    context: Optional[str] = Field(None, max_length=1_000)  # nearby text context
    alt: Optional[str] = Field(None, max_length=500)  # alt text if available


class IngestRequest(BaseModel):
    """Request to ingest page content."""
    content: str = Field(..., min_length=1, max_length=500_000)
    content_type: str = Field(default="webpage", max_length=20)
    images: List[ImageData] = Field(default_factory=list, max_length=10)

    @field_validator("content_type")
    @classmethod
    def validate_content_type(cls, v):
        allowed = {"webpage", "slideshow", "pdf"}
        if v not in allowed:
            raise ValueError(f"content_type must be one of: {allowed}")
        return v

class IngestResponse(BaseModel):
    """Response from content ingestion."""
    content_type: str = "webpage"
    detected_slideshow: bool = False
    is_educational: bool = False
    sections: List["EducationalSection"] = Field(default_factory=list)
    excluded_summary: str = ""
    use_images: bool = False


class EducationalSection(BaseModel):
    """A student-reviewable source section selected from captured content."""
    id: str = Field(..., pattern=r"^section-[1-9][0-9]*$")
    heading: str = Field(..., min_length=1, max_length=500)
    text: str = Field(..., min_length=1, max_length=50_000)


class GenerateRequest(BaseModel):
    """Request to generate study materials."""
    content: str = Field(..., min_length=1, max_length=500_000)
    images: List[ImageData] = Field(default_factory=list, max_length=10)
    notes: bool = True
    study_guide: bool = True
    flashcards: bool = False
    # Client-generated id reused on retries so one guide is never charged twice.
    request_id: Optional[str] = Field(default=None, max_length=64)


class GenerateResponse(BaseModel):
    """Response with generated study materials."""
    notes: Optional[str] = None
    study_guide: Optional[str] = None
    flashcards: Optional[List[dict]] = None


class RetainExplanationContext(BaseModel):
    """The exact answered Retain question a Tutor explanation refers to."""
    question: str = Field(..., min_length=1, max_length=2_000)
    # Empty for written and fill-in answers; two or more for multiple choice.
    options: List[str] = Field(default_factory=list, max_length=10)
    selected_answer: str = Field(..., min_length=1, max_length=2_000)
    correct_answer: str = Field(..., min_length=1, max_length=2_000)

    @field_validator("options")
    @classmethod
    def validate_options(cls, v):
        if len(v) == 1:
            raise ValueError("a multiple-choice question needs at least two options")
        return v


class ChatTurn(BaseModel):
    """One earlier message of a client-held conversation (the extension side panel)."""
    role: Literal["user", "assistant"]
    text: str = Field(..., max_length=MAX_MESSAGE_CHARS)


class OnScreen(BaseModel):
    """What the student is looking at in the web app (web/lib/onScreen.mjs): one page of a fixed list and, in a quiz, Learn,
    Practice or a flashcard round, the question showing from their own set. Told to the model as data
    (tutor_agent.screen_block); it is course text, so the crisis screen, which reads what a student writes, never reads it."""
    page: Literal["home", "library", "calendar", "week", "progress", "settings", "guide", "class", "lecture", "learn", "quiz",
                  "practice", "flashcards"]
    question: str = Field(default="", max_length=1_500)
    answered: bool = False


class ChatRequest(BaseModel):
    """Request for chat Q&A."""
    # The student's message: services/tutor_limits.MAX_MESSAGE_CHARS (20,000). A longer text is attached as a file.
    question: str = Field(..., min_length=1, max_length=MAX_MESSAGE_CHARS)
    content: str = Field(..., max_length=500_000)
    mode: str = Field(default="short", max_length=10)
    guide_id: Optional[str] = Field(default=None, max_length=36)
    note_id: Optional[str] = Field(default=None, max_length=36)
    context_title: Optional[str] = Field(default=None, max_length=200)
    context_url: Optional[str] = Field(default=None, max_length=2_048)
    # L1b (Jude 2026-12-10): the whole text of each "Pasted text" chip the student pasted into the web app's message box
    # (useTutorChat pasteLongText), sent beside `content` so the crisis screen reads what they pasted exactly as it reads
    # what they typed. Only the web app's paste sets it; an uploaded file or reading (slides, PDFs, a file that happens to
    # be named "Pasted text.txt") is never in it and is never screened. Nothing but the screen reads it, and it is never saved.
    pasted_text: List[Annotated[str, StringConstraints(max_length=MAX_PASTED_CHARS)]] = Field(
        default_factory=list, max_length=MAX_PASTED_CHIPS)
    session_id: Optional[str] = Field(default=None, max_length=36)
    conversation_version: Optional[int] = Field(default=None, ge=0)
    skill: Optional[str] = Field(default=None, max_length=30)
    class_id: Optional[str] = Field(default=None, max_length=36)
    # A Canvas assignment being worked on ("canvas-123"): its instructions and rubric join the material.
    assignment_key: Optional[str] = Field(default=None, max_length=200, pattern=r"^[\w@.:\-]+$")
    retain_context: Optional[RetainExplanationContext] = None
    # Clients without a server session send the conversation so far; checked against the model's memory.
    history: List[ChatTurn] = Field(default_factory=list, max_length=400)
    # Clients that render bold, numbered steps, and grey explanation lines.
    rich_text: bool = False
    # The student's own calendar day, so "tomorrow" and "Friday" mean their days, not the server's.
    local_date: Optional[str] = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    # The browser's time zone (the same one the study-plan routes take), for the greeting's 48-hour line.
    time_zone: Optional[str] = Field(default=None, max_length=64)
    # The web app's voice mode: the reply is written to be heard (routers/chat.py VOICE_REPLY_STYLE).
    # The same endpoint, models, skills and limits; the extension never sends it.
    voice: bool = False
    # A Tutor tool the student asked for with a button (a study plan's "Build the Learn set"): it runs without
    # asking the model (routers/chat._run_tool). Typed messages never send it; the extension never does.
    tool: Optional[Literal["build_guide", "practice"]] = None
    # The model explorer's "Model this part" (web components/visuals/ModelExplorer.js): the press draws a visual of
    # exactly the message it sends, without asking the model (routers/chat._pressed_visual), so the reply can never
    # say "Here's a visual" with none drawn. Its text is screened like typed text. The extension never sends it.
    make: Optional[Literal["visual"]] = None
    # The study tool a pressed offer opens once it has built (routers/chat.tool_reply): Learn unless it named
    # Flashcards or Quiz. Sent only with `tool`; the extension never sends it.
    open_tool: Optional[Literal["learn", "flashcards", "quiz"]] = None
    # The material identity the button's offer issued (routers/chat._picked "hash"): the press builds only when what is
    # selected now has the same one. Sent only with `tool`.
    material_hash: Optional[str] = Field(default=None, max_length=64)
    # A pressed button that names an action (TU2 round 2: the Tutor's named Yes, or one row of "Which one?"): its token.
    # The server runs only what it saved with that reply under this token. Sent only by such a press.
    confirm: Optional[str] = Field(default=None, max_length=40, pattern=r"^[A-Za-z0-9_-]+$")
    # The page and question on screen, so "what is this asking?" has an answer. Sent only by the web app.
    screen: Optional[OnScreen] = None

    @field_validator("pasted_text")
    @classmethod
    def validate_pasted_total(cls, chips):
        # The chips together stay within the material limit (what the crisis screen reads whole: at most about 0.5 s).
        if sum(len(chip) for chip in chips) > MAX_PASTED_CHARS:
            raise ValueError(f"pasted text may total at most {MAX_PASTED_CHARS:,} characters")
        return chips

    @field_validator("mode")
    @classmethod
    def validate_mode(cls, v):
        allowed = {"short", "detailed", "example"}
        if v not in allowed:
            raise ValueError(f"mode must be one of: {allowed}")
        return v

    @field_validator("context_url")
    @classmethod
    def validate_context_url(cls, value):
        if value and urlparse(value).scheme not in {"http", "https"}:
            raise ValueError("context_url must use http or https")
        return value

    @field_validator("screen", mode="before")
    @classmethod
    def drop_bad_screen(cls, value):
        """Only a hint, so it can never fail the request: the student's message must always reach the crisis screen."""
        try:
            return OnScreen.model_validate(value) if value is not None else None
        except ValidationError:
            return None

    @model_validator(mode="after")
    def drop_exam_page(self):
        """A quiz or exam page is never read. The question still goes through (the crisis screen sees it), without the page."""
        if self.context_url and is_exam_url(self.context_url):
            self.context_url = None
            self.content = ""
            self.context_title = None
        return self


class TutorStatusRequest(BaseModel):
    """What the Tutor shows while it works (services/tutor_status): the student's message and what it is about."""
    # Takes what /chat takes, so the same message never fails here when it is accepted there; the lines are made from
    # its first 600 characters (tutor_status.status_lines).
    question: str = Field(..., min_length=1, max_length=MAX_MESSAGE_CHARS)
    # The class and the guide or file the question is about, as the student sees them.
    class_name: Optional[str] = Field(default=None, max_length=200)
    title: Optional[str] = Field(default=None, max_length=200)


class ChatResponse(BaseModel):
    """Response from chat."""
    answer: str
    action: Optional[str] = None
    guide: Optional[dict] = None
    source: Optional[dict] = None
    # An app page the reply opens or points to: {"href", "label"}.
    link: Optional[dict] = None
    # The study tool behind that link, which the web chat opens in a pane beside the conversation
    # instead of leaving it: {"tool": "learn|flashcards|quiz|practice|outline|week", "guide_id", "title",
    # "class_id"} (week has no guide). Clients that don't know it follow `link` as before.
    pane: Optional[dict] = None
    # An action the student must confirm with a button: {"kind": "delete_guide", "guide_id", "title"}.
    confirm: Optional[dict] = None
    # A visual the student described: {"title", "text", "request"}; the web app draws it (Claude, /api/visual).
    visual: Optional[dict] = None
    # A study plan for a test (services/study_helper.plan_reply): {"guide", "test_date", "exam", "actions"}.
    study_plan: Optional[dict] = None
    skill: Optional[str] = None
    session: Optional[dict] = None
    # True on the supportive crisis reply (988), saved or not: voice mode reads it to turn the microphone off.
    crisis: bool = False


class PracticeRequest(BaseModel):
    """Create a temporary practice set from one guide or uploaded source."""
    guide_id: Optional[str] = Field(default=None, max_length=36)
    content: str = Field(default="", max_length=500_000)
    title: Optional[str] = Field(default=None, max_length=200)


class PracticeGradeRequest(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=4000)
    reference: str = Field(..., min_length=1, max_length=4000)
    worked_solution: str = Field(default="", max_length=6000)
    student_answer: str = Field(..., min_length=1, max_length=4000)
    work: str = Field(default="", max_length=6000)


class PracticeProgressRequest(BaseModel):
    progress: dict = Field(default_factory=dict)


class PracticeRecognizeRequest(BaseModel):
    image: str = Field(..., min_length=30, max_length=3_000_000, pattern=r"^data:image/(png|jpeg);base64,")
