"""
Single source of truth for which model each task uses and how much it may write.

Provider: Anthropic (Claude, through the official SDK; see services.llm_calls) when
ANTHROPIC_API_KEY is set, else Groq when GROQ_API_KEY is set (its OpenAI-compatible API), else
OpenAI. The defaults below follow the provider.

Swap a model without a deploy by changing an env var (Fly: `fly secrets set ...` restarts the
app; no code change). Nothing outside this file should contain a model name literal.

Roles
  BUILD   Study guides, practice sets, exam/NCLEX/practice questions, flashcards, notes.
          Anything that must be exhaustive and accurate. Never chosen by input size.
  LIGHT   Tutor Q&A, grading, classification, distractors, diagrams, study aids.
  VISION  Handwriting, page transcription, slide/image analysis, image extraction.

Env vars (all optional)
  CLASSROOM_BUILD_MODEL   default gpt-4o       (Groq: openai/gpt-oss-120b)
  CLASSROOM_LIGHT_MODEL   default gpt-4o-mini  (Groq: openai/gpt-oss-120b)
  CLASSROOM_VISION_MODEL  default gpt-4o       (Groq: qwen/qwen3.8-27b, its model that reads images)
  STUDY_GUIDE_COST_SAVER  default false. When "true", text-only study-guide batches shorter than
                          STUDY_GUIDE_COST_SAVER_MAX_CHARS (default 10000) use LIGHT_MODEL.
                          Long/dense batches and any batch with images always keep BUILD_MODEL.
"""

import contextlib
import os
from contextvars import ContextVar
from typing import NamedTuple, Optional

BUILD = "build"
LIGHT = "light"
VISION = "vision"

ANTHROPIC = bool(os.getenv("ANTHROPIC_API_KEY", "").strip())
GROQ = not ANTHROPIC and bool(os.getenv("GROQ_API_KEY", "").strip())
GROQ_BASE_URL = "https://api.groq.com/openai/v1"

# Claude: Sonnet for guides, questions and images; Haiku for the Tutor and small jobs. Never Opus.
CLAUDE_SONNET = "claude-sonnet-5-5"
CLAUDE_HAIKU = "claude-haiku-5-5"
_DEFAULTS = (
    {BUILD: CLAUDE_SONNET, LIGHT: CLAUDE_HAIKU, VISION: CLAUDE_SONNET} if ANTHROPIC
    else {BUILD: "openai/gpt-oss-120b", LIGHT: "openai/gpt-oss-120b", VISION: "qwen/qwen3.8-27b"} if GROQ
    else {BUILD: "gpt-4o", LIGHT: "gpt-4o-mini", VISION: "gpt-4o"}
)
# Claude's effort per role. Medium for guides and questions: complete and exact, and fast enough
# that a long document's guide comes back in a minute or two (high took longer than students wait).
CLAUDE_EFFORT = {BUILD: "medium", LIGHT: "low", VISION: "medium"}


def _role_model(name: str, role: str) -> str:
    """A per-role override from the environment, except Opus, which is never used, and a model of
    another provider (a gpt-4o left over from before the Anthropic key would fail every call)."""
    chosen = os.getenv(name, "").strip()
    if not chosen or "opus" in chosen.lower() or chosen.lower().startswith("claude") != ANTHROPIC:
        return _DEFAULTS[role]
    return chosen


BUILD_MODEL = _role_model("CLASSROOM_BUILD_MODEL", BUILD)
LIGHT_MODEL = _role_model("CLASSROOM_LIGHT_MODEL", LIGHT)
VISION_MODEL = _role_model("CLASSROOM_VISION_MODEL", VISION)

ROLE_MODELS = {BUILD: BUILD_MODEL, LIGHT: LIGHT_MODEL, VISION: VISION_MODEL}

STUDY_GUIDE_COST_SAVER = os.getenv("STUDY_GUIDE_COST_SAVER", "false").strip().lower() == "true"
try:
    STUDY_GUIDE_COST_SAVER_MAX_CHARS = int(os.getenv("STUDY_GUIDE_COST_SAVER_MAX_CHARS", "10000"))
except ValueError:
    STUDY_GUIDE_COST_SAVER_MAX_CHARS = 10000


class CallSpec(NamedTuple):
    role: str
    max_tokens: int


# feature name -> (role, max_tokens). The feature name is also what usage_events records.
FEATURES = {
    # BUILD
    "study_guide": CallSpec(BUILD, 12000),
    "nclex_questions": CallSpec(BUILD, 16000),
    "practice_questions": CallSpec(BUILD, 16000),
    "exam_questions": CallSpec(BUILD, 16000),
    "practice_set": CallSpec(BUILD, 9000),
    "flashcards": CallSpec(BUILD, 2048),
    "notes": CallSpec(BUILD, 2000),
    "slideshow_summary": CallSpec(BUILD, 1500),
    "retain_explain": CallSpec(BUILD, 500),
    "outline_edit": CallSpec(BUILD, 8000),
    "guide_tutor_long": CallSpec(BUILD, 1200),  # Stage 10: "Explain more" on someone else's guide
    # LIGHT
    "tutor_clarify": CallSpec(LIGHT, 500),
    "tutor_general": CallSpec(LIGHT, 500),  # no material selected: a general-knowledge answer
    "tutor_rich": CallSpec(LIGHT, 1400),
    "tutor_example": CallSpec(LIGHT, 300),
    "tutor_detailed": CallSpec(LIGHT, 700),
    "tutor_short": CallSpec(LIGHT, 200),
    "guide_tutor_short": CallSpec(LIGHT, 400),  # Stage 10: a short answer from one guide only
    "tutor_visual": CallSpec(LIGHT, 600),
    "practice_grade": CallSpec(LIGHT, 300),
    "retain_grade": CallSpec(LIGHT, 500),  # private reasoning first, then the verdict and a short note
    "retain_why": CallSpec(LIGHT, 250),
    "retain_remember": CallSpec(LIGHT, 200),
    "tutor_memory": CallSpec(LIGHT, 300),  # durable study facts a student shared in a Tutor chat
    "tutor_status": CallSpec(LIGHT, 80),  # 3 or 4 lines shown while the Tutor works (never counted toward limits)
    # After a general answer (no material selected): the specific claims in it that the student's material doesn't
    # support, for the "unchecked" line (never counted toward limits). A Tutor reply that calls one of its tools
    # (build_guide, practice) is logged as tutor_tool_<name> instead of its own feature (services.llm_calls.chat).
    "tutor_claims_check": CallSpec(LIGHT, 400),
    # TU2: one step of the Tutor's tool-use loop (services/tutor_agent): an answer, or the tools it calls next. A step
    # that calls a tool is logged as tutor_tool_<name> (services.llm_calls.agent_call).
    "tutor_agent": CallSpec(LIGHT, 1400),
    # TU2 item 7: before the Tutor offers or runs a tool that creates something or costs a generation, does the
    # student's own message ask for it? Logged, never counted toward limits.
    "tutor_match_check": CallSpec(LIGHT, 200),
    # TU2 round 9 (Jude): the crisis screen's second layer. Only on a message that hits the soft-signal list; is it a
    # first-person crisis? Logged to usage_events as tutor_crisis_check, never counted toward limits.
    "tutor_crisis_check": CallSpec(LIGHT, 60),
    "practice_classify": CallSpec(LIGHT, 100),
    "quiz_distractors": CallSpec(LIGHT, 4096),
    "quiz_distractors_fix": CallSpec(LIGHT, 2048),
    "print_fill": CallSpec(LIGHT, 4096),
    "learn_blanks": CallSpec(LIGHT, 2048),
    "study_aid": CallSpec(LIGHT, 700),
    "study_aid_check": CallSpec(LIGHT, 250),
    "assignment_plan": CallSpec(LIGHT, 700),
    "announcement_read": CallSpec(LIGHT, 300),
    "date_change_read": CallSpec(LIGHT, 500),
    "guide_title": CallSpec(LIGHT, 60),
    "chat_title": CallSpec(LIGHT, 40),  # a Tutor chat's name, 1 to 8 words, after its first exchange (never counted toward limits)
    # The second look at a proposed chat title: {"accurate": bool, "reason": str} as JSON-schema output (never counted)
    "chat_title_check": CallSpec(LIGHT, 100),
    "duplicate_check": CallSpec(LIGHT, 120),
    # VISION
    "page_transcription": CallSpec(VISION, 1800),
    "handwriting": CallSpec(VISION, 800),
    "slide_vision": CallSpec(VISION, 500),
    "image_extraction": CallSpec(VISION, 2000),
}


def model_for(feature: str) -> str:
    return ROLE_MODELS[FEATURES[feature].role]


def study_guide_model(batch_chars: int, has_images: bool) -> str:
    """Study guides use BUILD_MODEL regardless of length; the opt-in cost saver only downgrades short text."""
    if STUDY_GUIDE_COST_SAVER and not has_images and batch_chars < STUDY_GUIDE_COST_SAVER_MAX_CHARS:
        return LIGHT_MODEL
    return BUILD_MODEL


# Set by auth_utils.get_user_id so usage rows carry the caller without threading user_id through every function.
current_user_id: ContextVar[Optional[str]] = ContextVar("current_user_id", default=None)


@contextlib.contextmanager
def as_student(user_id: str):
    """Background work for one student: its usage rows carry them, and the next one's never do."""
    token = current_user_id.set(user_id)
    try:
        yield
    finally:
        current_user_id.reset(token)
