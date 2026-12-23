"""Source view: the text of each page or slide a guide was made from (table guide_sources, owner only).

Reading an upload (routers/materials.readable_text) returns its text and where each page lies in it: "pages" is
{"kind": "page" | "slide", "marks": [[number, start, end], ...]}. The web app joins the files of one guide into one
source text and moves the marks along (web/lib/guideCreate.js), and the study-set job cuts the pages out of that text
again, so page text is never sent twice and is always what the guide was made from.

Positions count UTF-16 units, as JavaScript strings do: an emoji is two.

Nothing here may stop a guide from being made or opened: a missing table, bad marks or a failed write only mean that
the guide has no Source view.
"""
import logging
import re

logger = logging.getLogger(__name__)
MAX_PAGES = 600       # guide_sources_pages_check
MAX_FILES = 50
MAX_NAME = 300


def units(text: str) -> int:
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def join_pages(pages: list, heading: str = "") -> tuple:
    """(text, marks) for [(number, text), ...]: the pages joined by a blank line, each under "--- heading N ---" when
    there is a heading, and where each page's own text lies."""
    blocks, marks, at = [], [], 0
    for number, body in pages:
        head = f"--- {heading} {number} ---\n" if heading else ""
        start = at + units(head)
        end = start + units(body)
        blocks.append(head + body)
        marks.append([number, start, end])
        at = end + 2
    return "\n\n".join(blocks), marks


def clean(files) -> list:
    """The page marks a browser sent, keeping only well-formed ones in order. Never raises."""
    kept, count, after = [], 0, 0
    for item in files[:MAX_FILES] if isinstance(files, list) else []:
        if not isinstance(item, dict) or item.get("kind") not in ("page", "slide") or not isinstance(item.get("marks"), list):
            continue
        marks = []
        for mark in item["marks"]:
            if count >= MAX_PAGES:
                break
            if not (isinstance(mark, (list, tuple)) and len(mark) == 3 and all(type(value) is int for value in mark)):
                continue
            number, start, end = mark
            if number < 1 or number > 100_000 or start < after or end <= start:
                continue
            marks.append([number, start, end])
            after, count = end, count + 1
        if marks:
            name = str(item.get("name") or "").replace("\x00", "").encode("utf-8", "ignore").decode()  # what the database can store
            kept.append({"name": name[:MAX_NAME], "kind": item["kind"], "marks": marks})
    return kept


def cut(content: str, files) -> list:
    """[{"n", "text"}, ...] cut out of the source text; "file" and "kind" are there only when a guide has several files."""
    files = clean(files)
    raw = content.encode("utf-16-le", "surrogatepass")
    pages = []
    for item in files:
        for number, start, end in item["marks"]:
            # Postgres can't store a NUL, and half an emoji isn't a character.
            text = raw[start * 2:end * 2].decode("utf-16-le", "ignore").replace("\x00", "").strip()
            if text:
                pages.append({"n": number, "text": text, **({"file": item["name"], "kind": item["kind"]} if len(files) > 1 else {})})
    return pages


def save(db, guide: dict, content: str, files) -> bool:
    """Keep the pages of a guide that was just saved. The owner is the guide's own row, never the request."""
    try:
        pages = cut(content, files)
        if not pages:
            return False
        first = clean(files)[0]
        db.table("guide_sources").upsert({
            "guide_id": guide["id"], "user_id": guide["user_id"], "kind": first["kind"], "file_name": first["name"], "pages": pages,
        }, on_conflict="guide_id").execute()
        return True
    except Exception as error:
        logger.warning("Source pages were not kept for a new guide: %s", type(error).__name__)
        return False


def _row(db, user_id: str, guide_id: str, columns: str):
    try:
        rows = db.table("guide_sources").select(columns).eq("guide_id", guide_id).eq("user_id", user_id).limit(1).execute().data
        return rows[0] if rows else None
    except Exception as error:
        logger.info("Source view unavailable: %s", type(error).__name__)
        return None


def exists(db, user_id: str, guide_id: str) -> bool:
    return bool(_row(db, user_id, guide_id, "guide_id"))


def load(db, user_id: str, guide_id: str):
    return _row(db, user_id, guide_id, "kind,file_name,pages")


_SCAN_HEADING = re.compile(r"^--- Page (\d+) ---\n", re.M)


def scan_marks(text: str, numbers: list) -> list:
    """Marks for a transcribed scan ("--- Page N ---" headings, N counting the scans read): numbers are the PDF's own."""
    found = [match for match in _SCAN_HEADING.finditer(text) if 0 < int(match.group(1)) <= len(numbers)]
    marks = []
    for match, after in zip(found, found[1:] + [None]):
        body = text[match.end():after.start() if after else len(text)].rstrip()
        start = units(text[:match.end()])
        if body:
            marks.append([numbers[int(match.group(1)) - 1], start, start + units(body)])
    return marks
