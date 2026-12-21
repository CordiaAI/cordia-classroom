"""How a class's Canvas file list is ordered and filtered for the Files tab.

A class's Files page mixes lecture decks and readings with stock photos and course-card art.
Documents and decks come first; small or decorative images are marked hidden, and the page
shows them only behind a "Show images" toggle. Nothing is dropped: every file is still listed.
"""
from __future__ import annotations

import re
import threading
import time
from typing import Optional

SMALL_IMAGE_BYTES = 50 * 1024

_DECK = re.compile(r"\.(pptx?|ppsx?|key|odp)$|presentation|powerpoint|slideshow", re.I)
_PDF = re.compile(r"\.pdf$|/pdf$", re.I)
_DOC = re.compile(r"\.(docx?|odt|rtf|pages|txt|md)$|wordprocessing|msword|text/plain", re.I)
_SHEET = re.compile(r"\.(xlsx?|csv|ods|numbers)$|spreadsheet|excel|csv", re.I)
_IMAGE = re.compile(r"\.(png|jpe?g|gif|webp|heic|svg|bmp|tiff?)$|^image/", re.I)
_VIDEO = re.compile(r"\.(mp4|mov|m4v|webm|mkv)$|^(video|audio)/|\.(mp3|m4a|wav)$", re.I)
# Course-card, banner and stock art, by the words their names carry.
_DECORATIVE = re.compile(r"(course[ _-]?card|card[ _-]?image|banner|header|hero|icon|logo|thumb|avatar|background|"
                         r"stock|unsplash|shutterstock|istock|pexels|pixabay|getty|clip[ _-]?art|divider|spacer|bullet)", re.I)

# Lower sorts first.
RANKS = {"deck": 0, "pdf": 1, "document": 2, "spreadsheet": 3, "video": 4, "file": 5, "image": 6}


def kind_of(name: str, content_type: str = "") -> str:
    text = f"{name or ''} {content_type or ''}"
    for kind, pattern in (("deck", _DECK), ("pdf", _PDF), ("document", _DOC), ("spreadsheet", _SHEET), ("image", _IMAGE), ("video", _VIDEO)):
        if pattern.search(name or "") or pattern.search(content_type or "") or pattern.search(text):
            return kind
    return "file"


def is_hidden_image(name: str, size: Optional[int], kind: str) -> bool:
    """A picture is out of the way unless it is plainly sizeable and not course-card art. A picture whose
    size Canvas didn't give (one only linked from a page) counts as small."""
    if kind != "image":
        return False
    if _DECORATIVE.search(name or ""):
        return True
    return not isinstance(size, (int, float)) or size < SMALL_IMAGE_BYTES


def _natural(name: str):
    return [int(part) if part.isdigit() else part.lower() for part in re.split(r"(\d+)", name or "")]


def shape(files: list) -> list:
    """The Files-tab rows: id, name, size, type, kind and hidden, documents and decks first, then by name
    with numbers in order (Chapter 2 before Chapter 17). A file listed twice (the Files page and a link) shows once."""
    rows: dict = {}
    for item in files or []:
        file_id = item.get("id")
        if file_id is None:
            continue
        name = item.get("display_name") or item.get("name") or ""
        size = item.get("size")
        content_type = item.get("content-type") or item.get("type") or ""
        row = {"id": file_id, "name": name, "size": size, "type": content_type or None}
        kept = rows.get(file_id)
        if kept:  # keep the richer of two copies
            for key in ("name", "size", "type"):
                if not kept[key] and row[key]:
                    kept[key] = row[key]
            continue
        rows[file_id] = row
    out = []
    for row in rows.values():
        kind = kind_of(row["name"], row["type"] or "")
        out.append({**row, "kind": kind, "hidden": is_hidden_image(row["name"], row["size"], kind)})
    out.sort(key=lambda row: (RANKS[row["kind"]], _natural(row["name"])))
    return out


# --- a short cache: the tab is opened again within a few minutes of leaving it ---------------------
TTL = 180.0
_MAX = 256
_cache: dict = {}
_lock = threading.Lock()


def cached(key) -> Optional[list]:
    with _lock:
        hit = _cache.get(key)
        if hit and time.monotonic() - hit[0] < TTL:
            return hit[1]
        _cache.pop(key, None)
    return None


def remember(key, value: list) -> None:
    with _lock:
        if len(_cache) >= _MAX:
            _cache.pop(min(_cache, key=lambda k: _cache[k][0]), None)
        _cache[key] = (time.monotonic(), value)


def forget(user_id: str) -> None:
    with _lock:
        for key in [k for k in _cache if k[0] == user_id]:
            _cache.pop(key, None)
