"""Turning captured or uploaded material into study guides.

Pipeline: the extension or web app sends a page (/ingest) or a file
(/extract-file-text); the student reviews the sections; /generate builds the
guide. /render-pptx previews slide decks.
"""
import logging
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context

from fastapi import APIRouter, Header, HTTPException, Request, UploadFile
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from auth_utils import get_user_id
from rate_limit import limiter
from schemas import GenerateRequest, GenerateResponse, IngestRequest, IngestResponse
from services import file_extraction as files
from services import guide_sources
from services.entitlements import record, release, require, reserve
from services.guidance import learning_guidance
from services.llm import (
    analyze_images_for_slides, generate_flashcards, generate_notes_ai, generate_study_guide,
    study_guide_is_complete, study_guide_to_flashcards, transcribe_document_pages, transcribe_study_image,
)
from services.pptx_rendering import PptxRenderBusy, PptxRenderError, PptxRenderTimeout, PptxRenderUnavailable, render_pptx_to_pdf
from services.text_processing import (
    build_review_sections, chunk_text, clean_text, extract_slideshow_content, format_slideshow_text,
    inject_image_descriptions, inject_page_image_descriptions, is_slideshow_content, mark_noise_slides,
    without_noise_lines,
)

logger = logging.getLogger(__name__)
router = APIRouter(tags=["materials"])

MAX_CONTENT_LENGTH = 500_000
SLIDE_DECK_TYPES = (".pptx", ".ppt", ".odp")
SCREENSHOT_ONLY = "[Screenshot fallback]"
# Page text at least this long (the extension's own "the page has text" bar) makes the screenshot unnecessary.
SCREENSHOT_TEXT_THRESHOLD = 400


@router.post("/render-pptx")
@limiter.limit("20/minute")
async def render_pptx(request: Request, file: UploadFile = None, authorization: str = Header(default="")):
    """Render an uploaded slide deck to an inline PDF without keeping either file."""
    get_user_id(authorization)
    if file is None:
        raise HTTPException(status_code=400, detail="No file uploaded")
    suffix = next((ext for ext in SLIDE_DECK_TYPES if (file.filename or "").lower().endswith(ext)), None)
    if not suffix:
        raise HTTPException(status_code=400, detail="Unsupported file type. Use PPTX, PPT, or ODP.")
    data = files.read_upload(file)
    if not data:
        raise HTTPException(status_code=400, detail="File is empty")
    try:
        pdf = await run_in_threadpool(render_pptx_to_pdf, data, suffix)
    except PptxRenderTimeout as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    except PptxRenderUnavailable as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except PptxRenderError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return Response(content=pdf, media_type="application/pdf", headers={"Content-Disposition": "inline"})


@router.post("/extract-file-text")
@limiter.limit("20/minute")
def extract_file_text(request: Request, file: UploadFile = None, authorization: str = Header(default="")):
    """Extract plain text from an uploaded file of any type in files.UPLOAD_TYPES (PDF, Word, PowerPoint, photo or text)."""
    user_id = get_user_id(authorization)
    if file is None:
        raise HTTPException(status_code=400, detail="No file uploaded")
    return readable_text(user_id, file.filename, files.read_upload(file))


def _ppt_pages(data: bytes) -> list:
    """The slides' text of an old .ppt deck read through the same LibreOffice conversion as the slide viewer (/render-pptx)."""
    try:
        pdf = render_pptx_to_pdf(data, ".ppt")
    except PptxRenderBusy:
        raise HTTPException(status_code=503, detail="Cordia is busy reading other slides. Try again in a moment.")
    except PptxRenderTimeout:
        raise HTTPException(status_code=504, detail="This PowerPoint file took too long to read. Save it as .pptx and try again.")
    except PptxRenderUnavailable:
        raise HTTPException(status_code=503, detail="Old PowerPoint files can't be read right now. Save it as .pptx and try again.")
    except PptxRenderError:
        raise HTTPException(status_code=422, detail="Could not read this PowerPoint file. Save it as .pptx and try again.")
    return files.pdf_pages(files.open_pdf(pdf))


def readable_text(user_id: str, filename: str, data: bytes) -> dict:
    """{"text": …} for a file's bytes (PPTX also returns its slides). A PDF or slides also have "pages": which part of
    the text is which page or slide (services/guide_sources.py). Scans and photos are read
    by vision, charged as one light action. Also used for Canvas files read server-side."""
    extension = files.extension_of(filename)
    if extension not in files.UPLOAD_TYPES:
        raise HTTPException(status_code=415, detail=files.unsupported_detail(extension))

    marks = []
    if extension == "pptx":
        return files.pptx_slides(data)
    if extension == "ppt":
        text, marks = guide_sources.join_pages(_ppt_pages(data))
    elif extension == "pdf":
        reader = files.open_pdf(data)
        text, marks = guide_sources.join_pages(files.pdf_pages(reader))
        if len(text.strip()) < 200:
            scans = files.pdf_page_scans(reader)
            if scans:
                require(user_id, "light", images=len(scans))
                transcribed = transcribe_document_pages([scan for _, scan in scans])
                if transcribed:
                    text, marks = transcribed, guide_sources.scan_marks(transcribed, [number for number, _ in scans])
                record(user_id, "light")
    elif extension == "docx":
        text = files.docx_text(data)
    elif extension in files.IMAGE_TYPES or extension in files.CONVERTED_IMAGE_TYPES:
        image_url = files.image_data_url(data, extension)
        require(user_id, "light", images=1)
        text = transcribe_study_image(image_url)
        if not text:
            raise HTTPException(status_code=422, detail="No educational content found in this image.")
        record(user_id, "light")
    else:
        text = files.plain_text(data, extension)

    if len(text.strip()) < 10:
        raise HTTPException(status_code=422, detail="No readable text found in this file.")
    pages = {"pages": {"kind": "slide" if extension == "ppt" else "page", "marks": marks}} if marks else {}
    return {"text": text[:files.MAX_TEXT_CHARS], **pages}


@router.post("/ingest", response_model=IngestResponse)
@limiter.limit("30/minute")
def ingest(body: IngestRequest, request: Request, authorization: str = Header(default="")):
    """Split a captured page into sections the student reviews before generating."""
    user_id = get_user_id(authorization)
    content = (body.content or "")[:MAX_CONTENT_LENGTH]
    if not content:
        raise HTTPException(status_code=400, detail="Content too short")

    is_slideshow, _ = is_slideshow_content(content)
    images = [{"data": i.data, "slide_index": i.slide_index, "context": i.context, "alt": i.alt} for i in body.images[:10]]

    # A screenshot-only capture has no page text: transcribe it now so the student
    # reviews it like any other text, and don't send the image to vision a second time.
    if images and content.strip() == SCREENSHOT_ONLY:
        require(user_id, "light", images=len(images))
        descriptions = analyze_images_for_slides(images)
        visual_text = "\n\n".join(descriptions.values()) if descriptions else ""
        if visual_text:
            record(user_id, "light")
            content = visual_text
            images = []
        else:
            logger.warning("Screenshot fallback produced no readable educational text")

    sections = build_review_sections(content)
    # The screenshot only helps when the page text is thin; a vision call on a fully read page
    # adds a slow step and nothing the text doesn't already hold.
    text_chars = sum(len(section["text"].strip()) for section in sections)
    if text_chars >= SCREENSHOT_TEXT_THRESHOLD:
        images = []
    logger.info("Prepared capture slideshow=%s images=%s sections=%s text_chars=%s",
                is_slideshow, len(images), len(sections), text_chars)
    return IngestResponse(
        content_type=body.content_type,
        detected_slideshow=is_slideshow,
        is_educational=bool(sections),
        sections=sections,
        excluded_summary="",
        use_images=bool(images),
    )


def _study_chunks(raw_text: str, images: list) -> tuple:
    """Chunks for the guide prompt, with image descriptions woven in. Returns (chunks, has_images).

    Direct API clients may send slide markup; that keeps one chunk per slide. Reviewed
    browser captures arrive as plain text.
    """
    slides = extract_slideshow_content(raw_text) if is_slideshow_content(raw_text)[0] else None
    if slides:
        # Publisher, polling, learning-objective and "Name that ..." slides never reach cards, quiz or notes.
        slides = mark_noise_slides(slides)
        logger.info("Extracted %s slides (%s left out as deck furniture)", len(slides), sum(1 for slide in slides if slide.get("noise")))
        text = format_slideshow_text(slides)
    else:
        text = without_noise_lines(clean_text(raw_text))

    if images:
        slide_text = {i: slide.get("content", []) for i, slide in enumerate(slides or [])}
        descriptions = analyze_images_for_slides(images, slide_text)
        if descriptions:
            logger.info("Got %s image descriptions for %s images", len(descriptions), len(images))
            if slides:
                slides = inject_image_descriptions(slides, descriptions)
                return chunk_text(format_slideshow_text(slides), slides=slides), True
            return chunk_text(inject_page_image_descriptions(text, descriptions)), True
    return chunk_text(text, slides=slides), False


def _guide(user_id: str, chunks: list, has_images: bool) -> tuple:
    study_guide = generate_study_guide(chunks, has_images=has_images, learning_guidance=learning_guidance(user_id))
    if not study_guide:
        raise HTTPException(status_code=422, detail="Cordia Classroom could not build a guide from this material.")
    cards = study_guide_to_flashcards(study_guide)
    if not cards or not study_guide_is_complete(study_guide):
        raise HTTPException(status_code=422, detail="Cordia Classroom received an incomplete guide. Please try again.")
    return study_guide, cards


def build_materials(user_id: str, raw_text: str, images: list, notes: bool, study_guide: bool, flashcards: bool) -> dict:
    """Notes, a study guide and/or flashcards from the student's material: what /generate returns,
    and what the study-set worker (services/generation_jobs.py) builds. The caller checks and
    charges the plan's study sets (require before, record after)."""
    chunks, has_images = _study_chunks(raw_text, images)
    if not chunks:
        logger.warning("No content chunks after cleaning")
        return {"notes": "No meaningful content found to process.", "study_guide": None, "flashcards": None, "empty": True}

    def write_notes():
        points = generate_notes_ai("\n\n".join(chunks))
        return "\n".join(f"- {point}" for point in points) if points else None

    # Notes and the guide read the same chunks and nothing else: write them at the same time.
    written = None
    if notes and study_guide:
        with ThreadPoolExecutor(max_workers=1) as pool:
            notes_job = pool.submit(copy_context().run, write_notes)
            guide, guide_cards = _guide(user_id, chunks, has_images)
            written = notes_job.result()
    else:
        written = write_notes() if notes else None
        guide, guide_cards = _guide(user_id, chunks, has_images) if study_guide else (None, [])

    cards = None
    if flashcards:
        # Cards come from the guide when there is one, so guide and cards can't disagree.
        cards = guide_cards if guide else generate_flashcards(chunks)
        if not cards:
            raise HTTPException(status_code=422, detail="Cordia Classroom could not build flashcards from this material.")
    return {"notes": written, "study_guide": guide, "flashcards": cards, "empty": False}


@router.post("/generate", response_model=GenerateResponse)
@limiter.limit("15/minute")
def generate(body: GenerateRequest, request: Request, authorization: str = Header(default="")):
    """Build notes, a study guide, and/or flashcards from the sections the student kept."""
    user_id = get_user_id(authorization)
    raw_text = (body.content or "")[:MAX_CONTENT_LENGTH]
    if not raw_text:
        raise HTTPException(status_code=422, detail="Select at least one study section")
    # Charged up front under a key made here (never the client's request_id, which a caller can repeat to
    # rebuild for free), and given back if the build fails or finds nothing.
    key = reserve(user_id, "guide", chars=len(raw_text), images=len(body.images))
    try:
        built = build_materials(user_id, raw_text, [image.model_dump() for image in body.images], body.notes, body.study_guide, body.flashcards)
    except BaseException:
        release(user_id, key)
        raise
    if built["empty"]:
        release(user_id, key)
        return GenerateResponse(notes=built["notes"])
    return GenerateResponse(notes=built["notes"], study_guide=built["study_guide"], flashcards=built["flashcards"])
