"""Guides saved from the browser extension: which class they belong to and what they are called.

The extension sends the page it captured (source_url) and a title taken from that page. Two things are
settled on the server so every extension build gets them:
  * a Canvas page or file link (/courses/:id/...) files the guide in the class the student linked to that course;
  * a generic title ("Slide 1") is replaced by the page or file name, with the chapter, unit or week when the
    material names one ("Chapter 17 · Lecture deck").
"""
from __future__ import annotations

import re
from typing import Optional
from urllib.parse import urlparse

_COURSE_PATH = re.compile(r"/courses/(\d+)(?:/|$)")
_GENERIC = re.compile(r"^(?:slides?|page|pages?|file\s*preview|document|study\s*(?:material|page|document|guide)|captured study material|untitled|canvas|files?)(?:\s*#?\d+)?$", re.I)
_PART = re.compile(r"\b(Chapter|Ch\.?|Unit|Module|Week|Lesson|Lecture|Section)\s*(\d+)\b", re.I)


def is_extension(origin: str, client: Optional[str]) -> bool:
    """A request from the extension: it says so, or its browser origin is a chrome-extension page
    (older builds don't say)."""
    return client == "extension" or str(origin or "").lower().startswith(("chrome-extension://", "moz-extension://"))


def course_id_from_url(url: Optional[str]) -> Optional[int]:
    match = _COURSE_PATH.search(urlparse(url or "").path or "")
    return int(match.group(1)) if match else None


def class_folder_for_url(db, user_id: str, url: Optional[str]) -> Optional[str]:
    """The Library folder of the class linked to the Canvas course in `url`, only when the link is on the
    student's own Canvas site; None for anything else."""
    course_id = course_id_from_url(url)
    if not course_id:
        return None
    host = (urlparse(url).hostname or "").lower()
    connection = (db.table("canvas_connections").select("canvas_domain").eq("user_id", user_id).limit(1).execute().data or [None])[0]
    if not connection or (connection.get("canvas_domain") or "").lower() != host:
        return None
    course = (db.table("canvas_courses").select("class_id").eq("user_id", user_id).eq("canvas_course_id", course_id).limit(1).execute().data or [None])[0]
    if not course or not course.get("class_id"):
        return None
    folder = (db.table("folders").select("id").eq("user_id", user_id).eq("class_id", course["class_id"]).limit(1).execute().data or [None])[0]
    return folder["id"] if folder else None


def _generic(text: str) -> bool:
    return not text or bool(_GENERIC.match(text.strip()))


def _name(text: str) -> str:
    text = re.sub(r"\.(pdf|pptx?|docx?|key|odp)$", "", str(text or "").strip(), flags=re.I)
    return re.sub(r"\s+", " ", re.sub(r"[_]+", " ", text)).strip()


def needs_name(title: str) -> bool:
    return _generic(_name(title))


def source_label(title: str, page_title: Optional[str], material: str) -> Optional[str]:
    """The name for an extension guide whose title is only a placeholder ("Slide 1"): the page or file
    name, led by the chapter, unit or week the material names. None when there is no better name."""
    name = next((candidate for candidate in (_name(page_title or ""), _name(title)) if not _generic(candidate)), "")
    if not name:
        return None
    part = _PART.search((material or "")[:1500])
    if part and not _PART.search(name):
        return f"{part.group(1).title().rstrip('.')} {part.group(2)} · {name}"[:200]
    return name[:200]
