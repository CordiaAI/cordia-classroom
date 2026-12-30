"""CordiaClassroom API for processing educational content and study materials."""

import logging
import os
import re
from uuid import uuid4

from dotenv import load_dotenv
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
import anthropic
from openai import APIError, RateLimitError
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from body_limit import BodySizeLimit
from rate_limit import limiter
from routers import (
    auth, billing, calendar, chat, chats, feedback, folders, guides, learning, materials,
    nclex, practice, quiz, search, smart_notes, stats, tutor,
)
from routers import canvas, classes, admin, public_forms, connectors, drive, plans, workspace, apps, mcp, jobs
from routers import notifications, profiles, social, guide_sharing, guide_moves, guide_save, study, classrooms, discover, reports, crisis_screen, voice_quiz
from services import ai_budget, llm_calls, log_scrub, oversized_answers, request_watch, tutor_deadline
from services.tutor_limits import friendly_errors

# Load environment variables
load_dotenv(dotenv_path=os.path.join(os.path.dirname(__file__), '.env'))

# Configure logging — never log tokens or secrets
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)
log_scrub.install()

# Initialize FastAPI app
app = FastAPI(
    title="CordiaClassroom API",
    description="CordiaClassroom API for generating study materials from educational content",
    version="1.0.0",
    docs_url="/docs" if os.getenv("ENVIRONMENT") != "production" else None,
    redoc_url=None,
)

# Sync routes run in anyio's worker-thread pool (40 threads by default). A Tutor turn holds a thread for its whole model
# call and every database round trip holds one too, so a small pool makes page reads wait behind Tutor turns.
# WORKER_THREADS sets the pool (SCALE1; measure with scripts/loadtest).
WORKER_THREADS = max(40, int(os.getenv("WORKER_THREADS", "200")))


@app.on_event("startup")
async def _size_worker_pool() -> None:
    import anyio.to_thread
    anyio.to_thread.current_default_thread_limiter().total_tokens = WORKER_THREADS


@app.on_event("startup")
def _start_sync_worker() -> None:
    from services import generation_jobs, sync_worker
    sync_worker.start()
    generation_jobs.start()
    request_watch.start()


# Attach rate limiter
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)


@app.exception_handler(APIError)
async def openai_error(request: Request, error: APIError):
    """One place that turns a failed OpenAI call into an answer the student can act on."""
    logger.error("OpenAI call failed request_id=%s path=%s", request.state.request_id, request_watch.route_template(request.scope), exc_info=error)
    if isinstance(error, RateLimitError):
        return JSONResponse(status_code=503, content={"detail": "Cordia's AI is busy right now. Please try again in a minute."})
    return JSONResponse(status_code=502, content={"detail": "Cordia's AI service had a problem. Please try again."})


@app.exception_handler(anthropic.APIError)
async def claude_error(request: Request, error: anthropic.APIError):
    """The same for a failed Claude call: logged with its status, answered in words the student can act on."""
    status = getattr(error, "status_code", None)
    logger.error("Claude call failed request_id=%s path=%s %s", request.state.request_id,
                 request_watch.route_template(request.scope), error)
    if isinstance(error, anthropic.RateLimitError) or status == 529:
        return JSONResponse(status_code=503, content={"detail": "Cordia's AI is busy right now. Please try again in a minute."})
    return JSONResponse(status_code=502, content={"detail": "Cordia's AI service had a problem. Please try again."})


@app.exception_handler(llm_calls.ModelBusy)
async def model_busy(request: Request, error: llm_calls.ModelBusy):
    """Every model slot on this server stayed taken (services.llm_calls.admitted): ask the student to try again shortly."""
    return JSONResponse(status_code=503, headers={"Retry-After": str(llm_calls.RETRY_AFTER_SECONDS)},
                        content={"detail": "Cordia is busy right now. Please try again in a moment."})


@app.exception_handler(llm_calls.ModelDeadline)
async def model_deadline(request: Request, error: llm_calls.ModelDeadline):
    logger.error("Model call ran past its deadline request_id=%s path=%s", request.state.request_id,
                 request_watch.route_template(request.scope), exc_info=error)
    return JSONResponse(status_code=504, content={"detail": "Cordia's AI took too long to answer. Please try again."})


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    # Hotfix C1: a Tutor message that is only too long is still screened for a crisis (services.tutor_crisis), so it
    # gets the supportive reply instead of a 422. Every other validation error falls through to the 422 below.
    if request.method == "POST" and request.url.path == "/chat":
        # In a worker thread: the screen's light call, the sign-in check and the event write must never run on the event loop.
        reply = await run_in_threadpool(chat.crisis_reply_to_oversized, request, exc)
        if reply is not None:
            return reply
    elif request.method == "POST" and request.url.path == "/tutor/status":
        lines = await run_in_threadpool(tutor.status_for_oversized, request, exc)
        if lines is not None:
            return JSONResponse(content=lines)
    elif oversized_answers.answer_fields(request.url.path):
        # A grading answer that fails the schema (over its length, or with any other field wrong) is still screened.
        reply = await run_in_threadpool(oversized_answers.crisis_reply, request, exc)
        if reply is not None:
            return JSONResponse(content=reply)
    # Never echo submitted values back: a Canvas token could be among them.
    errors = [{"loc": list(e.get("loc", ())), "msg": e.get("msg", ""), "type": e.get("type", "")} for e in exc.errors()]
    # L1: a /chat message over the limit says so in words a student can act on.
    return JSONResponse(status_code=422, content={"detail": friendly_errors(request.url.path, errors)})

# CORS — restrict to known origins
ALLOWED_ORIGINS = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "https://classroom.cordiaai.io",
]
if os.getenv("FRONTEND_URL"):
    ALLOWED_ORIGINS.append(os.getenv("FRONTEND_URL"))
# Cordia Assistant's own app (ASSISTANT_ORIGIN, e.g. https://assistant.cordiaai.io) reads the student's plan
# from here with the same sign-in. Only an https origin with no path is accepted.
def assistant_cors_origin(value: str) -> str | None:
    """The Assistant's origin, lowercased with no trailing slash, or None unless it is https with no path."""
    origin = (value or "").strip().rstrip("/").lower()
    return origin if re.fullmatch(r"https://[a-z0-9.-]+(:\d+)?", origin) else None


ASSISTANT_ORIGIN = assistant_cors_origin(os.getenv("ASSISTANT_ORIGIN") or "https://assistant.cordiaai.io")
if ASSISTANT_ORIGIN:
    ALLOWED_ORIGINS.append(ASSISTANT_ORIGIN)
else:
    logging.getLogger(__name__).warning("ASSISTANT_ORIGIN is not an https origin; the Assistant app is not allowed by CORS")

# Only the published extension (plus any IDs in EXTENSION_IDS, e.g. an unpacked dev build)
# and this project's own Vercel previews may call the API from a browser.
EXTENSION_IDS = ["eddmfjcnfjfbaknmeccjbjdgpeipjbaf"] + [
    value.strip() for value in os.getenv("EXTENSION_IDS", "").split(",") if re.fullmatch(r"[a-p]{32}", value.strip())
]
ALLOWED_ORIGIN_REGEX = (
    r"chrome-extension://(" + "|".join(EXTENSION_IDS) + r")"
    r"|https://cordia-classroom-([a-z0-9-]+-)?(itzjlaughs-projects|cordia-ai)\.vercel\.app"
)

# Guide text compresses several-fold; small responses are left alone.
app.add_middleware(GZipMiddleware, minimum_size=1024)


# Refuse oversized bodies, declared or streamed (chunked), before they fill memory (1 GB machine).
# Inside the security-headers layer, so the 413 still gets the request id and headers.
app.add_middleware(BodySizeLimit)


# Shared response metadata and security headers
@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    # services.request_watch (outermost) already made the id and logged the start; a bare app (tests) makes its own.
    request_id = getattr(request.state, "request_id", None) or uuid4().hex[:12]
    request.state.request_id = request_id
    try:
        response = await call_next(request)
    except Exception:
        logger.exception(
            "Unhandled request error request_id=%s method=%s path=%s",
            request_id,
            request_watch.method_of(request.scope),
            request_watch.route_template(request.scope),
        )
        response = JSONResponse(status_code=500, content={"detail": "Unexpected server error"})
    else:
        if response.status_code >= 400:
            logger.warning(
                "Request failed request_id=%s status=%s method=%s path=%s",
                request_id,
                response.status_code,
                request_watch.method_of(request.scope),
                request_watch.route_template(request.scope),
            )
    response.headers["X-Request-ID"] = request_id
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["X-XSS-Protection"] = "1; mode=block"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Cache-Control"] = "no-store"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    # HSTS — enforce HTTPS in production
    if os.getenv("ENVIRONMENT") == "production":
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return response


# One AI budget scope per request: how its model calls run, and the estimate it holds (services/ai_budget).
app.add_middleware(ai_budget.BudgetMiddleware)

# The 60 s cap on /chat and /tutor/*: inside CORSMiddleware, so its 504 carries CORS headers (services/tutor_deadline).
app.add_middleware(tutor_deadline.TutorDeadlineMiddleware)

# Added last so it is the outermost layer: the 500 and 413 replies made by the middleware above
# carry CORS headers too. Without them the browser hides the error and the app only sees a
# failed request (a guide that "took too long" the moment it failed).
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_origin_regex=ALLOWED_ORIGIN_REGEX,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
    expose_headers=["X-Request-ID"],
    max_age=600,
)

# Outermost of all: sees every request, including one that never finishes (O1, services/request_watch.py).
app.add_middleware(request_watch.RequestWatchMiddleware)


# Include Supabase-backed routers
app.include_router(auth.router)
app.include_router(folders.router)
app.include_router(guide_sharing.router)  # before guides: /guides/saved isn't a guide id
app.include_router(study.router)  # someone else's guide, with your own progress (Stage 4)
app.include_router(guide_save.router)  # POST /guides: Canvas class filing and extension naming; before guides
app.include_router(guide_moves.router)  # PATCH /guides/{id}/move and its Undo (restore_share); before guides
app.include_router(guides.router)
app.include_router(stats.router)
app.include_router(search.router)
app.include_router(quiz.router)
app.include_router(nclex.router)
app.include_router(billing.router)
app.include_router(feedback.router)
app.include_router(smart_notes.router)
app.include_router(calendar.router)
app.include_router(connectors.router)
app.include_router(tutor.router)
app.include_router(chat.router)
app.include_router(crisis_screen.router)  # hotfix C2: the full-chat crisis screen
app.include_router(voice_quiz.router)  # voice mode: a spoken quiz, every turn crisis-screened
app.include_router(chats.router)
app.include_router(materials.router)
app.include_router(practice.router)
app.include_router(learning.router)
app.include_router(canvas.router)
app.include_router(classes.router)
app.include_router(admin.router)
app.include_router(public_forms.router)
app.include_router(plans.router)
app.include_router(drive.router)
app.include_router(workspace.router)
app.include_router(apps.router)
app.include_router(mcp.router)
app.include_router(jobs.router)
app.include_router(profiles.router)
app.include_router(social.router)
app.include_router(notifications.router)
app.include_router(classrooms.router)  # Stage 5 (CLASSROOMS)
app.include_router(classrooms.join_router)
app.include_router(discover.router)  # Stage 7
app.include_router(reports.router)  # Stage 9



@app.get("/")
def health_check():
    """Health check endpoint."""
    return {"status": "ok", "version": "1.0.0"}
