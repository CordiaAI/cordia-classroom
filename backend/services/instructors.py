"""Verified instructors and course opt-outs (social plan, Stage 8).

A verified instructor is someone whose confirmed account email is on an instructor_blocks row: they
proved a school email through the opt-out flow (routers/public_forms.py POST /instructors/block) AND
was approved by the owner by hand (routers/admin.py, until LTI): the form only records an
instructor_requests row; approving it sets classes.sharing_blocked on that course and adds the
instructor_blocks row. No new flag (Stage 7 decision).

What an opt-out does:
  - the course's guides (guides in a folder linked to the course) leave Discover
    (services/discover.py already skips classes.sharing_blocked);
  - nobody can add guides or folders to a classroom linked to the course, or add the course's guides
    to any course-linked classroom, except the course's own verified instructors;
  - instructors can see what their opt-out currently hides (opt_out_report).
"""

from __future__ import annotations

import logging
from typing import Iterable, Optional

logger = logging.getLogger(__name__)


def _confirmed_email(db, user_id: str) -> Optional[str]:
    """The account's email when it's confirmed, else None."""
    try:
        user = db.auth.admin.get_user_by_id(user_id).user
    except Exception:
        return None
    email = getattr(user, "email", None)
    if not email or not getattr(user, "email_confirmed_at", None):
        return None
    return str(email).strip().lower()


def verified_class_ids(db, user_id: str) -> set:
    """The courses this person is a verified instructor of."""
    email = _confirmed_email(db, user_id) if user_id else None
    if not email:
        return set()
    try:
        rows = db.table("instructor_blocks").select("class_id,email").execute().data or []
    except Exception:  # before the Canvas migration
        return set()
    return {r["class_id"] for r in rows if str(r.get("email") or "").strip().lower() == email}


def is_verified(db, user_id: str) -> bool:
    return bool(verified_class_ids(db, user_id))


def verified_ids(db, user_ids: Iterable[str]) -> set:
    """Which of these people are verified instructors. Matches instructor_blocks emails against
    profile emails first (one query each), then confirms only those candidates with the auth API."""
    ids = list(dict.fromkeys(i for i in user_ids if i))
    if not ids:
        return set()
    try:
        emails = {str(r.get("email") or "").strip().lower() for r in db.table("instructor_blocks").select("email").execute().data or []}
    except Exception:
        return set()
    emails.discard("")
    if not emails:
        return set()
    try:
        rows = db.table("user_profiles").select("id,email").in_("id", ids).execute().data or []
    except Exception:
        return set()
    candidates = [r["id"] for r in rows if str(r.get("email") or "").strip().lower() in emails]
    return {uid for uid in candidates if (_confirmed_email(db, uid) or "") in emails}


def school_email_domains(school: dict) -> list[str]:
    """The email domains of a school: its own list, else the one under its Canvas host."""
    domains = [d.lower().lstrip("@") for d in school.get("email_domains") or [] if d]
    host = (school.get("canvas_domain") or "").lower()
    if not domains and host and not host.endswith(".instructure.com") and host.count(".") >= 2:
        domains.append(host.split(".", 1)[1])  # canvas.missouri.edu -> missouri.edu
    return domains


def email_matches(email: str, domains: list[str], subdomains: bool = False) -> bool:
    """The email is on one of the school's domains. A subdomain (student mail, say) does not match unless asked for."""
    domain = email.rsplit("@", 1)[-1].lower()
    return any(domain == d or (subdomains and domain.endswith("." + d)) for d in domains)


# Instructor requests: the opt-out form only records a request; the owner approves each one by hand ---------------
MAX_PENDING_PER_USER = 5


def record_request(db, user_id: str, email: str, school_id: str, course_code: str, normalized: str) -> dict:
    """Queue one request for review (one per person, school and course). Nothing is applied here: no opt-out, no
    verified-instructor standing. Raises ValueError when the person already has too many waiting."""
    rows = db.table("instructor_requests").select("id,user_id,school_id,course_code_normalized,status").eq("user_id", user_id).execute().data or []
    same = next((r for r in rows if r.get("school_id") == school_id and r.get("course_code_normalized") == normalized), None)
    if same and same.get("status") == "pending":
        return same
    if sum(1 for r in rows if r.get("status") == "pending") >= MAX_PENDING_PER_USER:
        raise ValueError("too many pending")
    row = {"user_id": user_id, "email": email.lower(), "school_id": school_id, "course_code": course_code.strip()[:60],
           "course_code_normalized": normalized, "status": "pending"}
    if same:  # an earlier one was decided; a new ask goes back to review
        db.table("instructor_requests").update({**row, "decided_at": None}).eq("id", same["id"]).execute()
        return {**same, **row}
    try:
        return (db.table("instructor_requests").insert(row).execute().data or [row])[0]
    except Exception:
        # A second submit of the same course landed first (unique on user, school, course): that one stands.
        again = db.table("instructor_requests").select("id,user_id,school_id,course_code_normalized,status").eq("user_id", user_id).execute().data or []
        landed = next((r for r in again if r.get("school_id") == school_id and r.get("course_code_normalized") == normalized), None)
        if landed:
            return landed
        raise


def approve_request(db, request_id: str) -> Optional[dict]:
    """The owner's approval: turns sharing off for the course, makes its sets private and records the instructor.
    Idempotent. Returns the course code, or None when there is no such request."""
    from datetime import datetime, timezone
    from services.class_db import ensure_class
    found = (db.table("instructor_requests").select("*").eq("id", request_id).limit(1).execute().data or [None])[0]
    if not found:
        return None
    # The email was confirmed when the request was made; it must still be the account's confirmed email now.
    if _confirmed_email(db, found.get("user_id")) != str(found.get("email") or "").strip().lower():
        raise ValueError("email no longer confirmed")
    class_row = ensure_class(db, found["school_id"], found["course_code"])
    if not class_row:
        return None
    db.table("classes").update({"sharing_blocked": True}).eq("id", class_row["id"]).execute()
    db.table("shared_sets").update({"visibility": "private"}).eq("class_id", class_row["id"]).execute()
    db.table("instructor_blocks").upsert({"class_id": class_row["id"], "email": str(found["email"]).lower()}, on_conflict="class_id,email").execute()
    db.table("instructor_requests").update({"status": "approved", "decided_at": datetime.now(timezone.utc).isoformat()}).eq("id", request_id).execute()
    return {"code": class_row["course_code_normalized"], "blocked": True}


def reject_request(db, request_id: str) -> bool:
    """Reject a request that is still waiting. A decided one (an approval has already opted the course out and recorded
    the instructor) is left as it is: False, nothing changed."""
    from datetime import datetime, timezone
    found = (db.table("instructor_requests").select("id,status").eq("id", request_id).limit(1).execute().data or [None])[0]
    if not found or found.get("status") != "pending":
        return False
    db.table("instructor_requests").update({"status": "rejected", "decided_at": datetime.now(timezone.utc).isoformat()}).eq("id", request_id).execute()
    return True


def runs_verified_class(db, room: dict) -> bool:
    """An instructor class a minor may join (Stage 9, strict rules): its owner is a verified
    instructor whose confirmed email belongs to the school of the classroom's course."""
    if not room.get("class_id") or not room.get("owner_id"):
        return False
    email = _confirmed_email(db, room["owner_id"])
    if not email or not verified_class_ids(db, room["owner_id"]):
        return False
    try:
        course = (db.table("classes").select("school_id").eq("id", room["class_id"]).limit(1).execute().data or [None])[0]
        school = (db.table("schools").select("email_domains,canvas_domain").eq("id", course["school_id"]).limit(1).execute().data or [None])[0] \
            if course and course.get("school_id") else None
    except Exception:
        return False
    domains = school_email_domains(school) if school else []
    return bool(domains) and email_matches(email, domains)


def _blocked_classes(db, class_ids: Iterable[str]) -> dict:
    ids = [c for c in dict.fromkeys(class_ids) if c]
    if not ids:
        return {}
    try:
        rows = db.table("classes").select("id,course_code_normalized,display_name,sharing_blocked").in_("id", ids).execute().data or []
    except Exception:
        return {}
    return {r["id"]: r for r in rows if r.get("sharing_blocked")}


def guide_class_id(db, guide: dict) -> Optional[str]:
    folder_id = guide.get("folder_id")
    if not folder_id:
        return None
    try:
        row = (db.table("folders").select("class_id").eq("id", folder_id).limit(1).execute().data or [None])[0]
    except Exception:
        return None
    return (row or {}).get("class_id")


def add_problem(db, user_id: str, room: dict, guide: Optional[dict] = None, folder: Optional[dict] = None) -> Optional[str]:
    """Why this person can't add this guide or folder to this classroom because of a course opt-out;
    None when they can. Checks the classroom's course, and the item's own course when the classroom is
    linked to a course."""
    room_class = room.get("class_id")
    item_class = None
    if guide:
        item_class = guide_class_id(db, guide)
    elif folder:
        item_class = folder.get("class_id")
    courses = [room_class] + ([item_class] if room_class and item_class else [])
    blocked = _blocked_classes(db, courses)
    if not blocked:
        return None
    mine = verified_class_ids(db, user_id)
    for class_id, course in blocked.items():
        if class_id in mine:
            continue
        code = course.get("course_code_normalized") or course.get("display_name") or "this course"
        if class_id == room_class:
            return f"The instructor of {code} turned off sharing, so guides can't be added to this classroom."
        return f"The instructor of {code} turned off sharing, so its guides can't be added to course classrooms."
    return None


def opt_out_report(db, user_id: str) -> list:
    """For each course this instructor opted out: what the opt-out hides right now."""
    out = []
    for class_id in sorted(verified_class_ids(db, user_id)):
        course = (db.table("classes").select("id,course_code_normalized,display_name,sharing_blocked").eq("id", class_id).limit(1).execute().data or [None])[0]
        if not course:
            continue
        folders = [r["id"] for r in db.table("folders").select("id").eq("class_id", class_id).execute().data or []]
        hidden_public = 0
        for start in range(0, len(folders), 200):
            try:
                rows = db.table("study_guides").select("id,visibility").in_("folder_id", folders[start:start + 200]).execute().data or []
            except Exception:
                rows = []
            hidden_public += len([r for r in rows if r.get("visibility") in ("public", "link")])
        try:
            private_sets = len(db.table("shared_sets").select("id").eq("class_id", class_id).execute().data or [])
        except Exception:
            private_sets = 0
        try:
            rooms_linked = len([r for r in db.table("classrooms").select("id,archived_at").eq("class_id", class_id).execute().data or [] if not r.get("archived_at")])
        except Exception:
            rooms_linked = 0
        out.append({"class_id": class_id, "code": course.get("course_code_normalized") or "", "name": course.get("display_name") or "",
                    "sharing_blocked": bool(course.get("sharing_blocked")), "hidden_from_discover": hidden_public,
                    "class_sets_kept_private": private_sets, "classrooms_locked": rooms_linked})
    return out
