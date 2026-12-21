"""
Text processing utilities for content extraction and cleaning.
Handles LMS content, slideshows, and general educational material.
"""

import re
import logging
from datetime import datetime, timezone
from html.parser import HTMLParser
from typing import Iterator, List, NamedTuple, Optional, Tuple

logger = logging.getLogger(__name__)

# STRICT nav patterns: unambiguously UI/navigation — never educational content.
# Filtered if line is shorter than pattern + 30 chars.
STRICT_NAV_PATTERNS = {
    # Canvas LMS nav-only
    "dashboard", "inbox", "account", "calendar",
    "collaborations", "conferences", "settings",
    # Blackboard nav
    "course content", "course tools", "my grades", "discussion board",
    "course menu",
    # Moodle nav
    "site home", "site pages", "my courses", "participants", "badges",
    "competencies",
    # Wikipedia chrome
    "main page", "current events", "random article", "about wikipedia",
    "contact us", "donate", "contribute", "community portal", "recent changes",
    "upload file", "what links here", "related changes", "special pages",
    "permanent link", "page information", "cite this page", "wikidata item",
    "download as pdf", "printable version", "in other projects", "wikimedia commons",
    "move to sidebar", "from wikipedia", "free encyclopedia",
    "jump to navigation", "jump to search", "main menu", "personal tools",
    "namespaces", "variants", "search wikipedia",
    # Unambiguous UI elements
    "breadcrumb", "footer", "header", "sidebar",
    "click here", "read more", "learn more", "view all",
    "links to an external site",
    "share this", "bookmark", "follow us", "social media",
    "skip to content", "accessibility", "privacy policy", "terms of use",
    "copyright", "all rights reserved", "cookie",
    "sign out", "log out", "sign in", "log in", "register",
    "create account", "forgot password",
    "newsletter", "unsubscribe", "about us",
    # Video/media player controls
    "panopto", "kaltura", "full screen", "captions",
    # Virtual meeting
    "meeting id", "passcode", "join meeting", "webex",
}

# CONTEXTUAL nav patterns: these words appear in both nav links AND educational
# content. Only filtered if the line is essentially just the word itself
# (a standalone nav link), i.e. shorter than pattern + 5 chars.
CONTEXTUAL_NAV_PATTERNS = {
    "modules", "home", "announcements", "assignments", "discussions",
    "people", "quizzes", "grades", "files", "pages", "syllabus",
    "outcomes", "rubrics", "groups", "tools", "reports", "courses",
    "help", "history",
    "contents", "languages", "edit source", "view history",
    "talk", "article", "read", "views", "toggle", "hide", "show",
    "more", "previous", "next", "submit", "save", "cancel",
    "close", "menu", "navigation",
    "download", "upload", "print", "expand", "collapse",
    "table of contents",
    "youtube", "vimeo", "play", "pause", "volume", "transcript",
    "zoom", "teams",
    "feedback", "report", "flag", "share", "tweet", "like", "comment",
    "subscribe", "contact us",
}

# Patterns that indicate slideshow/presentation content
SLIDESHOW_INDICATORS = [
    r"---\s*slide\s*\d+\s*---",     # Extension's "--- Slide N ---" markers (primary)
    r"^\[slideshow captured:",       # Extension's header "[Slideshow Captured: N slides]"
    r"page\s*\d+\s*of\s*\d+",       # PDF-like pagination "Page 3 of 10"
    r"^\d+\s*/\s*\d+$",             # "1 / 10" format
    # Removed: "presentation", "powerpoint", ".pptx", "google slides"
    # These cause false positives on pages that merely mention these words
]

def is_navigation_text(text: str) -> bool:
    """Check if text is likely navigation/UI element rather than educational content."""
    text_lower = text.lower().strip()

    # Too short to be meaningful content
    if len(text_lower) < 3:
        return True

    # STRICT patterns: filter if line is short-ish (pattern + 30 chars of context)
    for pattern in STRICT_NAV_PATTERNS:
        if pattern in text_lower:
            if len(text_lower) > len(pattern) + 30:
                continue  # Long enough to be real content containing this word
            return True

    # CONTEXTUAL patterns: only filter if line is essentially just the nav word
    # (a standalone link/button), not a sentence containing the word
    for pattern in CONTEXTUAL_NAV_PATTERNS:
        if pattern in text_lower:
            if len(text_lower) > len(pattern) + 5:
                continue  # Has substantial content beyond the pattern word
            return True

    # Non-content patterns
    if re.match(r'^[\d\s\-\./]+$', text_lower):  # Just numbers/dates
        return True
    if re.match(r'^(mon|tue|wed|thu|fri|sat|sun)', text_lower) and len(text_lower) < 20:
        return True
    if text_lower.startswith('http') or text_lower.startswith('www'):  # URLs
        return True

    return False


def is_slideshow_content(text: str) -> Tuple[bool, str]:
    """
    Detect if content appears to be from a slideshow/presentation.
    Returns (is_slideshow, detected_type).
    Only triggers on explicit slideshow indicators (regex patterns) such as
    '--- Slide N ---' markers from the extension. The old short-lines heuristic
    was removed because it caused false positives on LMS pages with bullet points.
    """
    text_lower = text.lower()

    for pattern in SLIDESHOW_INDICATORS:
        if re.search(pattern, text_lower, re.IGNORECASE):
            return True, "slideshow"

    return False, ""


def extract_slideshow_content(text: str) -> List[dict]:
    """
    Extract content from slideshow-formatted text.
    Returns list of slides with title and content.
    Handles the extension's "--- Slide N ---" format as well as plain "Slide N".
    """
    slides = []
    current_slide = {"title": "", "content": []}

    lines = text.split('\n')
    for line in lines:
        line = line.strip()
        if not line:
            continue

        # Stop at the extra page content block appended by the extension
        # to avoid processing duplicated content
        if re.match(r'^-+\s*additional\s*page\s*content\s*-*', line, re.IGNORECASE):
            break

        # Detect slide boundaries — matches both "--- Slide N ---" (extension format)
        # and plain "Slide N" (other sources)
        if re.fullmatch(r'-{0,10}\s{0,5}slide\s{0,5}\d{1,4}\s{0,5}-{0,10}', line, re.IGNORECASE):
            if current_slide["content"]:
                slides.append(current_slide)
            current_slide = {"title": "", "content": []}
            continue

        # First non-empty line after slide marker is title
        if not current_slide["title"] and len(line) < 100:
            current_slide["title"] = line
        else:
            if not is_navigation_text(line):
                current_slide["content"].append(line)

    # Don't forget last slide
    if current_slide["content"]:
        slides.append(current_slide)

    return slides


# The first Notion import (F1, live from about 01:47 UTC on 19 Nov 2026) wrote lines about the import
# itself into the notes of the guides it filed: a "Sub-page: <title>" or "Database: <title>" line for
# each sub-page and database, and, when it stopped early, a closing sentence saying so. Its outline
# step turned each into "- <line>", or "## <line>" for a short title followed by a longer line. The
# importer since then writes neither. Only those exact lines, and only in a guide that import filed
# (external_source_id "notion:...", made since F1 went live), are left out of what the model is given;
# the same line anywhere else ("- Database: Westlaw and LexisNexis" in law notes, a web-design page's
# "- Sub-page: a page nested under a parent page") is the course's own text and is never touched.
# A title that starts with a small letter or ends with a full stop reads as a definition, not a page
# name, so it is kept even in such a guide. The clean-up SQL for Jude (20261119_clean_notion_import_lines.sql
# under supabase/) applies the same rule to the stored notes; tests/fixtures/f1_import_lines.json keeps them in step.
NOTION_SOURCE_PREFIX = "notion:"
F1_NOTION_LIVE = "2026-11-19T01:45:00+00:00"
F1_IMPORT_NOTES = (
    "The rest of this Notion page wasn't imported because Notion was slow to answer.",
    "The rest of this Notion page wasn't imported because the page is longer than Cordia reads at once.",
    "Part of this Notion page couldn't be read, so it isn't all here.",
)
_F1_POINTER = re.compile(r"^(- |## )(?:Sub-page|Database): (\S.*)$")


def is_f1_import_line(line: str) -> bool:
    """True for a line exactly as the first Notion import wrote it about itself (see above)."""
    line = (line or "").rstrip(" \t\r")
    if line.startswith("- ") and line[2:] in F1_IMPORT_NOTES:
        return True
    match = _F1_POINTER.match(line)
    if not match:
        return False
    mark, title = match.groups()
    if title[0].islower() or title.endswith("."):
        return False
    if mark == "## ":  # F1's outline only made a heading of a short title without closing punctuation
        written = line[3:]
        return 3 <= len(written) <= 80 and len(written.split()) <= 10 and not written.endswith((",", ";", ":", "?", "!"))
    return True


def _iso_time(value):
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def from_f1_notion_import(guide) -> bool:
    """A guide the first Notion import may have filed: a Notion source made since F1 went live. A row
    read without created_at counts (every caller in the app reads it; see without_import_lines)."""
    guide = guide or {}
    if not str(guide.get("external_source_id") or "").startswith(NOTION_SOURCE_PREFIX):
        return False
    made = guide.get("created_at")
    if not made:
        return True
    made = _iso_time(made)
    return made is None or made >= _iso_time(F1_NOTION_LIVE)


def without_import_lines(text: str, guide) -> str:
    """`text` (the guide's notes, or text made from them) without the lines the first Notion import
    wrote about itself, when `guide` is one that import filed; any other guide's text comes back as it is.
    `guide` is the row, with external_source_id and created_at."""
    if not text or not from_f1_notion_import(guide):
        return text or ""
    return "\n".join(line for line in text.split("\n") if not is_f1_import_line(line))


_SHORT_BULLET = re.compile(r"^(?:[-*•▪◦·]|\d{1,2}[.)])\s+\S")
_SHORT_TERM = re.compile(r"^(?=.*[^\W\d_])..")  # two characters or more, one of them a letter


def clean_text(text: str) -> str:
    """
    Clean and filter text content, removing navigation and UI elements.
    Preserves educational content structure.
    Includes a safety net: if filtering removes >85% of lines, falls back
    to minimal cleaning to avoid discarding real content.
    """
    return clean_text_counted(text)[0]


def clean_text_counted(text: str) -> Tuple[str, int]:
    """clean_text, and how many short lines with real letters in them ("Na" on a line of its own) it
    had to drop, so a caller that files the text can tell the student. Short list items ("- Na",
    "- K+") are kept: in notes imported from an app they are the content."""
    if not text:
        return "", 0

    # Strip non-educational sections (References, See also, etc.)
    # These are section-level blocks, not individual nav lines
    NON_EDUCATIONAL_SECTIONS = {
        "see also", "references", "further reading", "external links",
        "bibliography", "citations", "notes and references", "footnotes",
        "notable people", "notable figures", "key figures", "noted scholars",
    }
    EDUCATIONAL_SECTIONS = {
        "overview", "introduction", "history", "background", "definition",
        "description", "characteristics", "types", "classification",
        "structure", "function", "process", "method", "example",
        "summary", "key points", "conclusion",
    }

    lines = text.splitlines()
    non_empty_lines = [line.strip() for line in lines if line.strip()]

    if not non_empty_lines:
        return "", 0

    # First pass: remove non-educational sections
    filtered_lines = []
    skipping = False
    for line in non_empty_lines:
        line_lower = line.lower().strip().rstrip('[]')
        # Check if this line is a non-educational section header
        if line_lower in NON_EDUCATIONAL_SECTIONS or any(
            line_lower.startswith(s) for s in NON_EDUCATIONAL_SECTIONS
        ):
            skipping = True
            continue
        # Check if we've hit an educational section header (resume capturing)
        if skipping and (
            line_lower in EDUCATIONAL_SECTIONS or
            any(line_lower.startswith(s) for s in EDUCATIONAL_SECTIONS)
        ):
            skipping = False
        if not skipping:
            filtered_lines.append(line)

    # Use filtered lines if we didn't remove too much
    if len(filtered_lines) >= len(non_empty_lines) * 0.15:
        non_empty_lines = filtered_lines

    cleaned_lines = []
    dropped = 0

    for line in non_empty_lines:
        # Very short lines are dropped unless they're headers or list items; a short line with a letter
        # in it ("Na", "K+") that isn't a navigation word may be a real term, so it is counted for the
        # caller to say so.
        short = len(line) < 5 and not line.endswith(':') and not _SHORT_BULLET.match(line)
        if short and _SHORT_TERM.search(line) and (len(line) < 3 or not is_navigation_text(line)):
            dropped += 1
            continue

        # Skip navigation elements
        if is_navigation_text(line):
            continue

        if short:
            continue

        # Skip lines that are just punctuation or special characters
        if re.match(r'^[\W\d]+$', line):
            continue

        cleaned_lines.append(line)

    # SAFETY NET: if we removed >85% of content, the filter was too aggressive.
    # Fall back to minimal cleaning (only strip URLs and truly empty/junk lines).
    if len(cleaned_lines) < len(non_empty_lines) * 0.15:
        logger.warning(
            f"Aggressive filter removed {len(non_empty_lines) - len(cleaned_lines)}"
            f"/{len(non_empty_lines)} lines — falling back to minimal cleaning"
        )
        cleaned_lines = []
        dropped = 0
        for line in non_empty_lines:
            line_l = line.lower()
            if line_l.startswith('http') or line_l.startswith('www'):
                continue
            if len(line) < 3:
                dropped += bool(_SHORT_TERM.search(line)) and not _SHORT_BULLET.match(line)
                continue
            if re.match(r'^[\W\d]+$', line):
                continue
            cleaned_lines.append(line)

    return '\n'.join(cleaned_lines), dropped


# text_processing.py (replace chunk_text with this)
# Course logistics (when, where and how to hand work in) are not what a course teaches. Dropped from the
# text a study guide's questions are written from; notes and outlines keep them.
_WHEN = (r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b\.?\s*\d{1,2}"
         r"|(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\b|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b|\d{1,2}:\d{2}|\d{1,2}\s?[ap]\.?m\b|midnight|end of (?:the )?(?:day|week|class)")
_LOGISTICS_LINE = re.compile(
    rf"\b(?:due|deadline|submit(?:ted)?\s+by|turn(?:ed)?\s+in\s+by)\b[^.\n]{{0,60}}?\b(?:{_WHEN})"  # due on a date or time
    r"|\b(?:submit|upload|turn\s+in|hand\s+in|e-?mail|send)\b[^.\n]{0,60}\b(?:via|through|on|to|in)\s+(?:the\s+)?(?:canvas|blackboard|moodle|d2l|brightspace|turnitin|gradescope|dropbox|portal|lms|e-?mail|instructor|professor)\b"  # how to hand it in
    r"|^\W*(?:total|this\s+(?:assignment|quiz|exam|test|project|paper|lab|task)\s+is|worth|points?(?:\s+possible)?\s*:)[^.\n]{0,60}\b\d+\s*(?:points?|pts?\.?|%|percent)"  # what it is worth
    r"|^\W*(?:worth|weight(?:ed)?)\b[^.\n]{0,40}\b\d+\s*(?:points?|pts?\.?|%|percent)\b"
    r"|\blate\s+(?:submissions?|assignments?|papers?|policy|penalt(?:y|ies))\b|\bno\s+late\b|\b\d+\s*(?:%|percent|points?)\s+(?:per|each|a)\s+(?:day|hour|week)\b"  # late policy
    r"|\b(?:double|single)[- ]spaced?\b|\b\d{1,2}[- ]?(?:pt|point)\.?\s+(?:font|[a-z]+\s+font)|\bfont\s+size\b|\b(?:page|word)\s+(?:limit|count|minimum|maximum)\b|\b(?:file\s+(?:name|format|type)|name\s+your\s+file)\b"  # formatting requirements
    r"|\b(?:\d+\s*(?:-|to)\s*\d+|\d+)\s+(?:pages?|words?)\b[^.\n]{0,30}\b(?:long|length|minimum|maximum|max|min|typed)\b",
    re.I,
)
_LOGISTICS_MAX_WORDS = 40  # a longer line is teaching with a logistics phrase in it, not a logistics line


def is_logistics_line(line: str) -> bool:
    """A short line that only says when, where or how to hand work in, what it is worth, the late
    policy or how it must be formatted ("Due Friday, March 3 at 11:59 PM", "Submit through Canvas as a
    PDF", "Worth 20% of your grade", "Late work loses 10% per day", "Double-spaced, 12 pt font").
    A line that merely names a graded criterion ("Thesis clarity (20 points)") or uses the word in
    its subject ("The due date is estimated from the last period") is not one."""
    text = " ".join(str(line or "").split())
    return bool(text) and len(text.split()) <= _LOGISTICS_MAX_WORDS and bool(_LOGISTICS_LINE.search(text))


def without_logistics(text: str, floor: int = 30) -> str:
    """The text without its logistics lines, for writing questions. When fewer than `floor` words
    are left (a bare syllabus page) the text is returned whole, so the guide still has material."""
    kept = [line for line in str(text or "").split("\n") if not is_logistics_line(line)]
    rest = "\n".join(kept)
    return rest if len(rest.split()) >= floor else str(text or "")


def _open_quote(text: str) -> bool:
    """True when text leaves a quotation open: more opening than closing curly quotes, or an odd
    number of straight double quotes."""
    return text.count("\u201c") > text.count("\u201d") or text.count('"') % 2 == 1


def _keep_quotes_whole(sentences: List[str]) -> List[str]:
    """Join sentences that sit inside one quotation, so a quoted passage (a creed, a poem, a
    statute, a speech) is never split across chunks and reaches the model whole."""
    joined, current = [], ""
    for sentence in sentences:
        current = f"{current} {sentence}" if current else sentence
        if not _open_quote(current):
            joined.append(current)
            current = ""
    if current:
        joined.append(current)
    return joined


def chunk_text(text: str, max_length: int = 1500, slides: List[dict] = None) -> List[str]:
    """
    Split text into chunks for processing, respecting slide boundaries when slides are provided.
    If `slides` is given (list of {'title','content'}), prefer returning one chunk per slide.
    Otherwise, fall back to paragraph/sentence chunking.
    """
    if slides:
        chunks = []
        for i, slide in enumerate(slides, 1):
            if slide.get('noise'):
                continue
            title = slide.get('title', '').strip() or f'Untitled Slide {i}'
            content = slide.get('content', [])
            content_text = '\n'.join(content) if isinstance(content, list) else content
            if not content_text.strip():
                continue
            chunk = (
                f"<SLIDE>\n<NUMBER>{i}</NUMBER>\n<TITLE>{title}</TITLE>\n"
                f"<CONTENT>\n{content_text.strip()}\n</CONTENT>\n</SLIDE>"
            )
            chunks.append(chunk)
        return chunks

    # fallback behavior for plain text (existing logic, simplified)
    if not text:
        return []

    paragraphs = re.split(r'\n\s*\n', text)
    chunks = []
    current_chunk = ""

    for para in paragraphs:
        para = para.strip()
        if not para:
            continue

        if len(current_chunk) + len(para) + 2 <= max_length:
            current_chunk += ("\n\n" if current_chunk else "") + para
        else:
            if current_chunk:
                chunks.append(current_chunk.strip())
            if len(para) > max_length:
                sentences = _keep_quotes_whole(re.split(r'(?<=[.!?])\s+', para))
                current_chunk = ""
                for sentence in sentences:
                    if len(current_chunk) + len(sentence) + 1 <= max_length:
                        current_chunk += (" " if current_chunk else "") + sentence
                    else:
                        if current_chunk:
                            chunks.append(current_chunk.strip())
                        current_chunk = sentence
            else:
                current_chunk = para

    if current_chunk:
        chunks.append(current_chunk.strip())

    return chunks


def build_review_sections(text: str, max_length: int = 6000) -> List[dict]:
    """Create reviewable source sections without asking a model to copy the source."""
    sections = []
    for index, chunk in enumerate(chunk_text(clean_text(text), max_length=max_length), 1):
        first_line = next((line.strip() for line in chunk.splitlines() if line.strip()), "")
        heading = first_line if 3 <= len(first_line) <= 100 else f"Study material {index}"
        sections.append({"id": f"section-{index}", "heading": heading, "text": chunk})
    return sections


# --- Course-material noise ---------------------------------------------------------------------------
# Slides and pages that came with a textbook publisher's deck or a class response tool carry lines that
# are about the deck itself, not the subject: how to use a polling tool, a copyright line, the chapter's
# learning-objective slides, "Name that ..." prompts, "Questions?" closers. They are left out of what
# cards, quiz questions and notes are made from, here, so the model is never asked to question them.
# Everything below is about a slide's role, never about a subject, so it holds for every discipline.
_PUBLISHER = r"mcgraw[- ]?hill|pearson|cengage|wiley|macmillan|bedford|elsevier|sage publications"
_COURSEWARE = r"connect|mylab|mastering|sapling|aplia|launchpad|polling|instructor|copyright|all rights reserved|permission|reproduction"
_NOISE_LINE = re.compile(
    r"\bpolling\s+(?:tool|feature|question|app|software)s?\b|\bpoll everywhere\b|\bpollev\b|\bi-?clickers?\b"
    r"|\bclicker\s+(?:question|response)s?\b|\btop hat\s+(?:polling|question|code|session|app)"
    r"|^\s*(?:©|\(c\)|copyright\s*(?:©|\(c\)|\d{4}))|\ball rights reserved\b|\bpermission required for reproduction\b"
    rf"|\b(?:{_PUBLISHER})\b.*\b(?:{_COURSEWARE})\b|\b(?:{_COURSEWARE})\b.*\b(?:{_PUBLISHER})\b",
    re.I)
_NOISE_TITLE = re.compile(
    r"^\W*(?:chapter\s+)?(?:learning\s+)?(?:objectives?|outcomes?|goals)\b"
    r"|^\W*(?:after|upon)\s+(?:studying|completing|reading)\s+this\b"
    r"|^\W*(?:you\s+(?:should|will)\s+be\s+able\s+to|what\s+you(?:\s+will|'ll)\s+learn)\b"
    r"|^\W*name\s+that\b|^\W*(?:quick\s+|in-class\s+)?(?:poll|clicker)\b|^\W*think[- ]pair[- ]share\b"
    r"|^\W*(?:any\s+)?questions\W*$|^\W*(?:thank\s+you|thanks|the\s+end)\W*$",
    re.I)
_OBJECTIVE_CODE = re.compile(r"^\W*(?:lo\s*)?\d{1,2}\s*[-.]\s*\d{1,2}\b", re.I)


def is_noise_line(line: str) -> bool:
    """A line that is about the publisher's deck or response tool rather than the material."""
    return bool(_NOISE_LINE.search(line or ""))


def is_noise_slide(slide: dict) -> bool:
    """A slide that is only course-deck furniture: a learning-objectives slide (by its title, or because
    every line is a numbered objective code like "17-1"), or a "Name that ..." / poll / closing slide."""
    title = str(slide.get("title") or "").strip()
    content = slide.get("content") or []
    lines = [str(line).strip() for line in (content if isinstance(content, list) else [content]) if str(line).strip()]
    if _NOISE_TITLE.search(title) or (lines and _NOISE_TITLE.search(lines[0]) and len(lines) <= 2):
        return True
    return bool(lines) and all(_OBJECTIVE_CODE.match(line) for line in lines)


def mark_noise_slides(slides: List[dict]) -> List[dict]:
    """The same slides in the same positions (images are matched to slides by position), each noise
    line taken out and each noise slide marked {"noise": True} so chunk_text and format_slideshow_text
    skip it, even if an image description is added to it later."""
    for slide in slides:
        content = slide.get("content")
        if isinstance(content, list):
            slide["content"] = [line for line in content if not is_noise_line(line)]
        if is_noise_slide(slide) or (not slide.get("content") and content):
            slide["noise"] = True
    return slides


def without_noise_lines(text: str) -> str:
    """Page, PDF and document text with the publisher/response-tool lines taken out. Learning-objective
    sections are kept here: on a syllabus or assignment page they are the material."""
    return "\n".join(line for line in (text or "").split("\n") if not is_noise_line(line))


def spread_chunks(chunks: List[str], limit: int) -> str:
    """The chunks joined, and if they are longer than `limit`, evenly spaced ones from the whole
    source (start, middle and end) in order instead of just the first ones that fit."""
    joined = "\n\n".join(chunks)
    if len(joined) <= limit or len(chunks) < 2:
        return joined[:limit]
    average = len(joined) / len(chunks)
    keep = max(1, int(limit // (average + 2)))
    picked = [chunks[i * len(chunks) // keep] for i in range(keep)]
    return "\n\n".join(picked)[:limit]


def format_slideshow_text(slides: List[dict]) -> str:
    """
    Format extracted slides into XML-structured text.
    Uses XML tags for clear slide boundaries that LLMs parse reliably.
    Preserves all slide content so nothing is lost to compression.
    """
    parts = []
    for i, slide in enumerate(slides, 1):
        if slide.get('noise'):
            continue
        title = slide.get('title', '') or f'Untitled Slide {i}'
        content = slide.get('content', [])
        content_text = '\n'.join(content) if isinstance(content, list) else content
        parts.append(
            f"<SLIDE>\n<NUMBER>{i}</NUMBER>\n<TITLE>{title}</TITLE>\n"
            f"<CONTENT>\n{content_text.strip()}\n</CONTENT>\n</SLIDE>"
        )
    return '\n\n'.join(parts)


def inject_image_descriptions(slides: list, image_descriptions: dict) -> list:
    """
    Merge image analysis results into slide content.

    Args:
        slides: list of dicts from extract_slideshow_content(), each with
                'title' (str) and 'content' (list of str)
        image_descriptions: {slide_index (int): description_text (str)}

    Returns:
        slides list with image descriptions appended to the matching slide's content
    """
    if not image_descriptions:
        return slides

    for slide_idx, description in image_descriptions.items():
        if not description or not description.strip():
            continue
        # slide_index 0 → slides[0], etc.
        if isinstance(slide_idx, int) and 0 <= slide_idx < len(slides):
            slides[slide_idx]["content"].append(f"[Visual Content]: {description.strip()}")

    return slides


def inject_page_image_descriptions(text: str, image_descriptions: dict) -> str:
    """
    Append image analysis results to cleaned page text (non-slideshow).

    Args:
        text: cleaned page text
        image_descriptions: {index: description_text}

    Returns:
        text with image descriptions appended
    """
    if not image_descriptions:
        return text

    additions = []
    for idx, description in image_descriptions.items():
        if description and description.strip():
            additions.append(f"[Visual Content]: {description.strip()}")

    if additions:
        text += "\n\n" + "\n\n".join(additions)

    return text


class _HtmlText(HTMLParser):
    """Collects text; block-level tags become line breaks. One pass, so input size can't blow up the cost."""
    BLOCKS = {"p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "br"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []

    def _break(self, tag):
        if tag in self.BLOCKS:
            self.parts.append("\n")

    def handle_starttag(self, tag, attrs):
        self._break(tag)

    def handle_endtag(self, tag):
        self._break(tag)

    def handle_startendtag(self, tag, attrs):
        self._break(tag)

    def handle_data(self, data):
        self.parts.append(data)


def html_to_text(text: str) -> str:
    """SmartNote HTML as plain text for AI context."""
    if "<" not in (text or ""):
        return text
    parser = _HtmlText()
    parser.feed(text)
    parser.close()
    return "".join(parser.parts)


class _PageText(_HtmlText):
    """A web page's readable text, by the same rules as the app's link reader (NewSheet readLink):
    scripts, styles, navigation, headers, footers, sidebars and forms are left out, and the page's
    <main> or <article> is used when it has one."""
    SKIP = {"script", "style", "noscript", "nav", "footer", "header", "aside", "form", "svg", "template", "iframe", "head"}
    MAIN = {"main", "article"}

    def __init__(self):
        super().__init__()
        self.skipping = 0
        self.in_main = 0
        self.main_parts = []
        self.title = []
        self.in_title = False

    def _break(self, tag):
        if tag in self.BLOCKS:
            self.parts.append("\n")
            if self.in_main:
                self.main_parts.append("\n")

    def handle_starttag(self, tag, attrs):
        if tag == "title":
            self.in_title = True
        if tag in self.SKIP:
            self.skipping += 1
        elif tag in self.MAIN:
            self.in_main += 1
        self._break(tag)

    def handle_endtag(self, tag):
        if tag == "title":
            self.in_title = False
        if tag in self.SKIP:
            self.skipping = max(0, self.skipping - 1)
        elif tag in self.MAIN:
            self.in_main = max(0, self.in_main - 1)
        self._break(tag)

    def handle_data(self, data):
        if self.in_title:
            self.title.append(data)
        if self.skipping:
            return
        self.parts.append(data)
        if self.in_main:
            self.main_parts.append(data)


def page_text(html: str) -> Tuple[str, str]:
    """(title, readable text) of a web page."""
    parser = _PageText()
    parser.feed(html or "")
    parser.close()
    main = "".join(parser.main_parts).strip()
    text = main if len(main) >= 200 else "".join(parser.parts)
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return re.sub(r"\s+", " ", "".join(parser.title)).strip(), text


_MD_HEADING = re.compile(r"^#{1,6}\s+(\S.*)$")
_BULLET = re.compile(r"^(?:[-*•▪◦·]|\d{1,2}[.)])\s+(\S.*)$")


def _looks_like_heading(line: str, following: str) -> bool:
    """A short line without closing punctuation, followed by longer text: a section title."""
    return (3 <= len(line) <= 80 and not line.endswith((".", ",", ";", ":", "?", "!")) and len(line.split()) <= 10
            and bool(following) and len(following) > len(line))


OUTLINE_MAX_POINTS = 400
OUTLINE_POINT_CHARS = 600   # one point is about a paragraph; a longer one is split, never cut
OUTLINE_HEADING_CHARS = 120
# Most text an outline reads: an outline holds at most OUTLINE_MAX_POINTS points of OUTLINE_POINT_CHARS, so
# more than this (four times what a source read keeps, file_extraction.MAX_TEXT_CHARS) can only be left out.
OUTLINE_INPUT_CHARS = 2_000_000
_SENTENCE_END = re.compile(r"(?<=[.!?])\s+")


class Outline(NamedTuple):
    """An outline and what it left out. cut: `max_points` stopped it, so later points are not in it;
    dropped: short lines with letters in them ("Na" alone on a line) that cleaning removed."""
    text: str
    cut: bool
    dropped: int = 0


def _sentence_spans(text: str) -> Iterator[Tuple[int, int]]:
    """(start, end) of each sentence in `text`, one at a time, so a caller that stops early does no more work."""
    start = 0
    for gap in _SENTENCE_END.finditer(text):
        yield start, gap.start()
        start = gap.end()
    yield start, len(text)


def _split_long(text: str, limit: int, max_pieces: Optional[int] = None) -> List[str]:
    """`text` as pieces of at most `limit` characters, all of it kept: whole sentences packed
    together, and a sentence longer than the limit split at a space. It walks `text` by index and
    never copies what is left of it, so the work grows with the length of `text` (not with its
    length times its piece count). `max_pieces` is how many pieces the caller has room for: the walk
    stops once that many are made, and takes in only as much of `text` as that many pieces can need
    (a piece is at least about half full, so four times the room is more than enough)."""
    if len(text) <= limit:
        return [text]
    if max_pieces is not None:
        text = text[:max(limit * max_pieces * 4, limit)]
    pieces: List[str] = []
    current = ""
    for start, end in _sentence_spans(text):
        pos = start
        while end - pos > limit:
            cut = text.rfind(" ", pos, pos + limit + 1)
            cut = cut if cut > pos else pos + limit
            if current:
                pieces.append(current)
                current = ""
            piece = text[pos:cut].strip()
            if piece:
                pieces.append(piece)
            if max_pieces is not None and len(pieces) >= max_pieces:
                return pieces
            pos = cut
            while pos < end and text[pos].isspace():
                pos += 1
        sentence = text[pos:end].strip()
        if current and len(current) + 1 + len(sentence) > limit:
            pieces.append(current)
            current = sentence
            if max_pieces is not None and len(pieces) >= max_pieces:
                return pieces
        else:
            current = f"{current} {sentence}" if current else sentence
    if current:
        pieces.append(current)
    return pieces


def _points(text: str, room: Optional[int] = None) -> List[str]:
    return [f"- {piece}" for piece in _split_long(text, OUTLINE_POINT_CHARS, room)]


def _heading(text: str, room: Optional[int] = None) -> List[str]:
    """"## Heading" for a title; a title past OUTLINE_HEADING_CHARS keeps its first part as the
    heading and the rest as points under it. `room` is how many points the caller still has space for."""
    first, *rest = _split_long(text, OUTLINE_HEADING_CHARS, None if room is None else room + 1) or [""]
    return [f"## {first}", *(f"- {piece}" for piece in rest)]


def text_to_outline(text: str, max_points: int = OUTLINE_MAX_POINTS) -> str:
    """Document or slide text as the outline guides use ("## Heading" then "- point" lines), so an
    imported file opens in Library ready to read and to make cards from. Slides keep their titles
    as headings; a long paragraph becomes several points, at sentence ends."""
    return build_outline(text, max_points).text


def outline_from_text(text: str, max_points: int = OUTLINE_MAX_POINTS) -> tuple[str, bool]:
    """(outline, cut): the outline text_to_outline makes, and whether anything was left out of it
    (`max_points` stopped it, or a short line was dropped), so a caller that files it can say so."""
    outline = build_outline(text, max_points)
    return outline.text, outline.cut or bool(outline.dropped)


def build_outline(text: str, max_points: int = OUTLINE_MAX_POINTS) -> Outline:
    text = text or ""
    too_long = len(text) > OUTLINE_INPUT_CHARS  # an outer bound on the work, whatever the source sent
    text, dropped = clean_text_counted(text[:OUTLINE_INPUT_CHARS])
    if not text.strip():
        return Outline("", False, dropped)
    lines_out: List[str] = []
    room = max_points + 1  # points still wanted: one past the limit is enough to know the outline was cut

    def add(new_lines: List[str]) -> None:
        nonlocal room
        lines_out.extend(new_lines)
        room -= sum(1 for line in new_lines if line.startswith("- "))

    is_slides, _ = is_slideshow_content(text)
    if is_slides:
        for slide in extract_slideshow_content(text):
            if room <= 0:
                break
            add(_heading(slide["title"], room) if slide["title"] else ["## Slide"])
            for line in slide["content"]:
                if room <= 0:
                    break
                if line.strip():
                    add(_points(line.strip(), room))
    else:
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        for index, line in enumerate(lines):
            if room <= 0:
                break
            following = lines[index + 1] if index + 1 < len(lines) else ""
            heading = _MD_HEADING.match(line)
            bullet = _BULLET.match(line)
            if heading:
                add(_heading(heading.group(1).strip(), room))
            elif bullet:
                add(_points(bullet.group(1).strip(), room))
            elif _looks_like_heading(line, following):
                add([f"## {line}"])
            else:
                add(_points(line, room))
    points = 0
    cut = False
    kept = []
    for line in lines_out:
        if line.startswith("- "):
            points += 1
            if points > max_points:
                cut = True
                break
        kept.append(line)
    # A heading with nothing under it adds nothing.
    outline = "\n".join(line for index, line in enumerate(kept)
                        if not line.startswith("## ") or (index + 1 < len(kept) and kept[index + 1].startswith("- ")))
    return Outline(outline, cut or too_long, dropped)


_CHANGE_WORDS = re.compile(
    r"\b(?:due|deadline|extension|extended|extend|postpone[sd]?|reschedul\w*|moved?|push(?:ed)? back|delay(?:ed)?|cancel(?:l?ed)?|"
    r"exam|quiz|test|midterm|final|assignment|paper|project|presentation|lab)\b", re.I)
_DATE_WORDS = re.compile(
    r"\b(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|"
    r"\b\d{1,2}/\d{1,2}\b|\btomorrow\b|\bnext week\b|\bnoon\b|\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b", re.I)


def mentions_date_change(text: str) -> bool:
    """A cheap first pass before any AI reads a message: it has to talk about schoolwork timing
    (a deadline word and a date or time). Most mail stops here."""
    sample = (text or "")[:8000]
    return bool(_CHANGE_WORDS.search(sample) and _DATE_WORDS.search(sample))


# Titles arrive as whatever the source was called: a file name ("Nickels_UB2024_PPT_Ch01.pptx"), a
# browser tab ("Chapter 6 Counting - CS 201 - Canvas"), or several file names joined for one guide.
_FILE_EXT = re.compile(r"\.(?:pdf|pptx?|docx?|key|pages|rtf|txt|md|html?|odt|odp)$", re.I)
_SITE_PARTS = re.compile(
    r"^(?:canvas|instructure|blackboard(?: learn)?|moodle|d2l|brightspace|quizlet|wikipedia|youtube|google (?:docs|drive|slides)|"
    r"onedrive|sharepoint|notion|pearson|mylab|mcgraw hill|connect|chegg|course ?hero|study guide)$", re.I)
_FILE_WORDS = re.compile(
    r"\b(?:pdf|pptx?|docx?|powerpoint|ppt slides|underlined|accessible|student version|final version|copy of|copy|v\d+)\b", re.I)
_TERM_WORDS = re.compile(r"\b(?:fa|sp|su|wi|fall|spring|summer|winter)\s?'?(?:20)?\d{2}\b", re.I)
# Titles are whitespace-collapsed before these run, so single literal spaces keep every match linear.
_TRAILING_KIND = re.compile(r"(?: ?[-—–:|])? ?(?:study guide|flashcards?|flash cards?|wikipedia|quizlet)$", re.I)
_LABEL_WORDS = re.compile(
    r"\b(?:chapter|ch|unit|module|mod|week|wk|lecture|lec|class|day|exam|test|quiz|midterm|final|lesson|part|section|topic|"
    r"session|review|notes?|slides?|student|answers?|questions?|readings?|homework|pledge)\b", re.I)
_GENERIC_TITLE = re.compile(
    r"^(?:untitled(?: notes)?|notes|study guide|custom study guide|document|file preview|homework|reading|readings|slides?|page|lecture|"
    r"(?:chapter|ch|unit|module|mod|week|wk|lecture|lec|class|day|exam|test|quiz|midterm|final|lesson|part|section|topic|session)"
    r" ?\.? ?[\w.]{0,4}(?: (?:review|notes|slides|mc|hy|student|pdf|answers|questions))*)$", re.I)


def clean_title(raw: str) -> str:
    """The name of the source with file and site leftovers taken off, for showing to a student."""
    title = " ".join(str(raw or "").split())[:300]
    if " " not in title:
        title = re.sub(r"(?<=\w)[+_.-](?=\w)", " ", title.rsplit(".", 1)[0] if _FILE_EXT.search(title) else title)
    title = _FILE_EXT.sub("", title).replace("_", " ")
    title = re.sub(r"\b[a-z]+(?:-[a-z]+){2,}\b", lambda m: m.group(0).replace("-", " "), title)  # file-name-slugs
    title = re.sub(r" ?\(\d\) ?| 0$", " ", title)  # "(1)" copies, "Manual 0"
    if " + " in title:  # Several files in one guide: the first names it until something better does.
        title = title.split(" + ", 1)[0]
    # "Chapter 6 Counting - CS 201 - Canvas": drop the parts that name the site, not the material.
    parts = [p for p in re.split(r" [-|–—] ", title) if p.strip() and not _SITE_PARTS.match(p.strip())]
    title = " - ".join(parts) if parts else title
    title = " ".join(_TERM_WORDS.sub(" ", _FILE_WORDS.sub(" ", title)).split())
    for _ in range(2):
        stripped = _TRAILING_KIND.sub("", title).strip(" -—–:|,")
        title = stripped if stripped else title
    title = re.sub(r"\s+", " ", title).strip(" -—–:|,")
    if title and title == title.lower():
        title = title[0].upper() + title[1:]
    return title[:120]


def weak_title(raw: str) -> bool:
    """True when a title doesn't say what the material is about: a generic label ("Chapter 7",
    "Exam 2 MC"), a file name, several sources glued together, or mostly codes."""
    raw = " ".join(str(raw or "").split())[:300]
    title = clean_title(raw)
    if not title or _GENERIC_TITLE.match(title) or " + " in raw or len(title) > 70:
        return True
    if _FILE_EXT.search(raw) or (" " not in raw and re.search(r"[_+]|\w-\w", raw)) or raw == raw.lower():
        return True
    # What's left once labels ("Chapter 6", "Exam 2 Review") and codes ("ACC 371", "UB2024") are taken off
    # has to name a subject.
    words = re.findall(r"[A-Za-z][A-Za-z'’]+", _LABEL_WORDS.sub(" ", title))
    subject = [w for w in words if len(w) >= 3 and not (w.isupper() and len(w) <= 4)]
    return len(subject) < 2 or len(subject) < len(title.split()) / 3
