"""Shared class database: schools, classes, terms, memberships and the Library folder for each class.

All calls use the service-role client; callers have already verified the user.
"""
from __future__ import annotations

import re
from typing import Optional

from services.class_catalog import normalize_course_code, similar_codes


def _first(result) -> Optional[dict]:
    return (result.data or [None])[0]


def ensure_school(db, name: str, canvas_domain: Optional[str] = None) -> dict:
    if canvas_domain:
        found = _first(db.table("schools").select("*").eq("canvas_domain", canvas_domain).limit(1).execute())
        if found:
            return found
    else:
        found = _first(db.table("schools").select("*").eq("name", name).limit(1).execute())
        if found:
            return found
    row = {"name": name[:200] or (canvas_domain or "School")}
    if canvas_domain:
        row["canvas_domain"] = canvas_domain
    return _first(db.table("schools").insert(row).execute())


def ensure_class(db, school_id: str, raw_code: str, display_name: str = "") -> Optional[dict]:
    """Find or create the class for a raw course code. Ambiguous codes create a merge proposal
    for admin review; nothing is merged automatically. Returns None when no code is found."""
    normalized = normalize_course_code(raw_code)
    if not normalized.code:
        return None
    existing = db.table("classes").select("*").eq("school_id", school_id).execute().data or []
    by_code = {row["course_code_normalized"]: row for row in existing}
    row = by_code.get(normalized.code)
    created = False
    if not row:
        row = _first(db.table("classes").insert({
            "school_id": school_id,
            "course_code_normalized": normalized.code,
            "display_name": (display_name or "")[:200],
        }).execute())
        created = True
    elif display_name and not row.get("display_name"):
        db.table("classes").update({"display_name": display_name[:200]}).eq("id", row["id"]).execute()
        row = {**row, "display_name": display_name[:200]}
    if created or normalized.ambiguous:
        proposal = {"school_id": school_id, "raw_code": raw_code[:200], "from_class_id": row["id"], "status": "pending"}
        proposals = [{**proposal, "into_class_id": by_code[other]["id"], "confidence": 0.7}
                     for other in similar_codes(normalized.code, by_code)]
        if normalized.ambiguous and created:
            proposals.append({**proposal, "into_class_id": None, "confidence": 0.5})
        if proposals:  # one write for all of them
            db.table("class_merge_proposals").insert(proposals).execute()
    return row


def ensure_term(db, class_id: str, term: str) -> dict:
    found = _first(db.table("class_terms").select("*").eq("class_id", class_id).eq("term", term).limit(1).execute())
    return found or _first(db.table("class_terms").insert({"class_id": class_id, "term": term}).execute())


def add_membership(db, user_id: str, class_row: dict, term: str, source: str) -> dict:
    term_row = ensure_term(db, class_row["id"], term)
    db.table("class_memberships").upsert(
        {"user_id": user_id, "class_term_id": term_row["id"], "source": source},
        on_conflict="user_id,class_term_id",
    ).execute()
    ensure_folder(db, user_id, class_row, lms_named=source in LMS_SOURCES)
    return term_row


# Classes that came from Canvas or its calendar feed. A folder made for one is named from Canvas, so
# connected apps (the MCP) call it "Course 1" until the student renames it (folders.lms_named).
LMS_SOURCES = ("canvas", "calendar")


def ensure_folder(db, user_id: str, class_row: dict, lms_named: bool = False) -> dict:
    """The Library folder that stands for this class."""
    found = _first(db.table("folders").select("*").eq("user_id", user_id).eq("class_id", class_row["id"]).limit(1).execute())
    if found:
        return found
    name = class_row["course_code_normalized"]
    if class_row.get("display_name"):
        name = f"{name} {class_row['display_name']}"[:100]
    row = {"user_id": user_id, "name": name, "class_id": class_row["id"]}
    if lms_named:
        try:
            return _first(db.table("folders").insert({**row, "lms_named": True}).execute())
        except Exception as error:
            # Before the migration that adds lms_named has run: make the folder without it.
            if "lms_named" not in str(error):
                raise
    return _first(db.table("folders").insert(row).execute())


def user_class_ids(db, user_id: str) -> list[str]:
    terms = [m["class_term_id"] for m in db.table("class_memberships").select("class_term_id").eq("user_id", user_id).execute().data or []]
    if not terms:
        return []
    rows = db.table("class_terms").select("class_id").in_("id", terms).execute().data or []
    return list(dict.fromkeys(row["class_id"] for row in rows))


def is_member(db, user_id: str, class_id: str) -> bool:
    return class_id in user_class_ids(db, user_id)


def remove_membership(db, user_id: str, class_id: str) -> None:
    terms = [row["id"] for row in db.table("class_terms").select("id").eq("class_id", class_id).execute().data or []]
    if terms:
        db.table("class_memberships").delete().eq("user_id", user_id).in_("class_term_id", terms).execute()


# ---------------------------------------------------------------------------
# Resolving a student's school to an EXISTING school (never creates one)
# ---------------------------------------------------------------------------
def normalize_school_name(text: str) -> str:
    """"The University of South Alabama", "south alabama" and "University of South Alabama." all become
    "south alabama": lowercase, no punctuation, no "the" or leading "university of"."""
    t = re.sub(r"[^a-z0-9 ]+", " ", str(text or "").lower().replace("&", " and "))
    t = re.sub(r"\s+", " ", t).strip()
    t = re.sub(r"^the ", "", t)
    t = re.sub(r"^university of ", "", t)
    return t.strip()


def _email_host(email: str) -> str:
    email = str(email or "").strip().lower()
    return email.rpartition("@")[2] if "@" in email else ""


def _domain_matches(host: str, domain: str) -> bool:
    domain = str(domain or "").lower().lstrip("@").strip()
    return bool(host and domain and (host == domain or host.endswith("." + domain)))


def _all_schools(db) -> list[dict]:
    try:
        rows = db.table("schools").select("id,name,email_domains,aliases").limit(2000).execute().data or []
    except Exception:  # the aliases column arrives with migration 20261210120000: until then, no aliases
        rows = db.table("schools").select("id,name,email_domains").limit(2000).execute().data or []
    return rows


def resolve_school(db, email: str, university: str) -> Optional[dict]:
    """The one existing school for a student: (a) their email's domain against schools.email_domains, then
    (b) their profile school text, normalized, against school names and aliases. Returns the school row, or
    None when nothing matches or the match is ambiguous. Never creates a school."""
    schools = _all_schools(db)
    host = _email_host(email)
    if host:
        hits = {s["id"]: s for s in schools if any(_domain_matches(host, d) for d in s.get("email_domains") or [])}
        if len(hits) == 1:
            return next(iter(hits.values()))
    wanted = normalize_school_name(university)
    if wanted:
        hits = {s["id"]: s for s in schools if wanted in {normalize_school_name(n) for n in [s.get("name"), *(s.get("aliases") or [])] if n}}
        if len(hits) == 1:
            return next(iter(hits.values()))
    return None
