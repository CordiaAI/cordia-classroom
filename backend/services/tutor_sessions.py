"""Shared Cordia Tutor session state for the web app and browser side panel."""

import json
import re
from datetime import datetime, timezone
from hashlib import sha256
from uuid import uuid4

from fastapi import HTTPException

from database import get_supabase
from services.tutor_crisis import CRISIS_TEXT


TUTOR_SKILLS = {
    "explain": {
        "label": "Explain",
        "version": 1,
        "available": True,
        "outcome": "Teach the selected material using the student's learning guidance.",
        "complete_when": "The answer is grounded in the selected source and resolves the student's question.",
        "tools": ["read_context"],
        "requires_context": True,
        "confirm": [],
        "instruction": "Explain only from the selected source and make the reasoning easy to follow.",
    },
    "capture": {
        "label": "Capture",
        "version": 1,
        "available": True,
        "outcome": "Read the student-approved active browser page as study material.",
        "complete_when": "The approved page is extracted or a specific access failure is reported.",
        "tools": ["read_page"],
        "requires_context": False,
        "confirm": [],
        "instruction": "Identify the useful study material in the approved browser page without inventing missing content.",
    },
    "build_guide": {
        "label": "Build guide",
        "version": 1,
        "available": True,
        "outcome": "Create a source-grounded study guide in the matching class.",
        "complete_when": "A complete guide with flashcards is saved with its class and source provenance.",
        "tools": ["read_context", "create_guide"],
        "requires_context": True,
        "confirm": [],
        "instruction": "Create a complete study guide from the selected source and preserve its class and provenance.",
    },
    "practice": {
        "label": "Practice",
        "version": 1,
        "available": True,
        "outcome": "Create source-grounded practice problems in the matching class.",
        "complete_when": "A practice guide is saved in the source material's class.",
        "tools": ["read_context", "create_guide"],
        "requires_context": True,
        "confirm": [],
        "instruction": "Create practice problems that test the selected source without introducing unsupported facts.",
    },
    "retain": {
        "label": "Retain",
        "version": 1,
        "available": True,
        "outcome": "Help the student understand and remember missed material.",
        "complete_when": "The missed concept and a usable memory cue are explained from the source.",
        "tools": ["read_context"],
        "requires_context": True,
        "confirm": [],
        "instruction": "Teach the distinction behind the missed answer conversationally; use the guide as the authority and general knowledge only to clarify it.",
    },
    "plan": {
        "label": "Plan",
        "version": 1,
        "available": True,
        "outcome": "Turn course deadlines and study material into a practical study plan.",
        "complete_when": "The plan covers known deadlines without claiming unconfirmed calendar writes.",
        "tools": ["read_context", "read_deadlines"],
        "requires_context": False,
        "confirm": ["calendar_write"],
        "instruction": "Produce a realistic study plan from known deadlines; do not claim calendar changes without confirmation.",
    },
    "find_material": {
        "label": "Find material",
        "version": 1,
        "available": True,
        "outcome": "Locate relevant material by following bounded course links from the student-approved active page.",
        "complete_when": "Relevant sources are extracted with their original locations and the strongest safe source is opened.",
        "tools": ["read_page", "navigate_same_origin"],
        "requires_context": False,
        "confirm": [],
        "instruction": "Follow only bounded same-origin course links from the approved active page and report exactly which relevant sources were found.",
    },
    "edit_outline": {
        "label": "Edit outline",
        "version": 1,
        "available": True,
        "outcome": "Change the selected guide's outline the way the student asks.",
        "complete_when": "The outline is saved with the requested change and nothing else lost.",
        "tools": ["read_context", "edit_outline"],
        "requires_context": True,
        "confirm": [],
        "instruction": "Make exactly the change the student asks for in the guide's outline and keep everything else as it was.",
    },
    "organize": {
        "label": "Organize",
        "version": 1,
        "available": True,
        "outcome": "Place learning material in the appropriate existing class.",
        "complete_when": "The material is assigned once to the correct existing class.",
        "tools": ["read_context", "organize_material"],
        "requires_context": True,
        "confirm": [],
        "instruction": "Organize material by its real course and source; do not create duplicate classes or guides.",
    },
}
DEFAULT_SKILL = "explain"
MAX_SESSION_MESSAGES = 60
MAX_ACTION_HISTORY = 30
BROWSER_TTL_SECONDS = 45
RUN_TTL_SECONDS = 180
TUTOR_SAFETY_POLICY = (
    "Never take graded assessments, submit assignments, change grades, or impersonate the student. "
    "Require explicit confirmation before downloads, calendar changes, external messages, or learning-platform writes."
)
BROWSER_COMMAND_PERMISSIONS = {
    "capture_current_page": "read_page",
    "find_material_current_page": "read_page",
}


def _history_entry(result: dict) -> dict:
    entry = {
        "status": result.get("status") or "completed",
        "action": result.get("action") or "answered",
        "at": datetime.now(timezone.utc).isoformat(),
    }
    if result.get("error"):
        entry["error"] = str(result["error"])[:500]
    if result.get("evidence"):
        entry["evidence_count"] = len(result["evidence"])
    return entry


def infer_tutor_skill(message: str) -> str:
    """The skill a message runs when the student picked none. Never build_guide or practice: whether a message asks
    for a set to study with is the Tutor model's call (its tools, routers/chat.py), not a word match. Those skills
    run only when picked (Settings › Tutor's Practice mode, or a client that sends the skill)."""
    text = (message or "").lower()
    if any(term in text for term in ("retain", "remember this")):
        return "retain"
    if any(term in text for term in ("schedule", "study plan", "calendar", "deadline")):
        return "plan"
    if any(term in text for term in ("find material", "find notes", "look in canvas", "search canvas")):
        return "find_material"
    if any(term in text for term in ("organize", "move this", "classify")):
        return "organize"
    if any(term in text for term in ("capture", "read this page", "read this document")):
        return "capture"
    return DEFAULT_SKILL


def validate_skill(skill: str | None, message: str = "") -> str:
    selected = skill or infer_tutor_skill(message)
    if selected not in TUTOR_SKILLS:
        raise HTTPException(status_code=400, detail="Unknown Tutor skill")
    if not TUTOR_SKILLS[selected]["available"]:
        raise HTTPException(status_code=409, detail=f"{TUTOR_SKILLS[selected]['label']} is not available yet")
    return selected


def tutor_skill_instruction(skill: str | None) -> str:
    return TUTOR_SKILLS.get(skill or DEFAULT_SKILL, TUTOR_SKILLS[DEFAULT_SKILL])["instruction"]


def _owned_session(user_id: str, session_id: str):
    result = (
        get_supabase().table("tutor_sessions")
        .select("*")
        .eq("id", session_id)
        .eq("user_id", user_id)
        .limit(1)
        .execute()
    )
    if not result.data:
        raise HTTPException(status_code=404, detail="Tutor session not found")
    return result.data[0]


def get_or_create_tutor_session(user_id: str):
    table = get_supabase().table("tutor_sessions")
    result = table.select("*").eq("user_id", user_id).limit(1).execute()
    if result.data:
        return result.data[0]
    created = table.upsert({"user_id": user_id}, on_conflict="user_id").execute()
    if not created.data:
        # A concurrent request may have won the unique-user upsert.
        result = table.select("*").eq("user_id", user_id).limit(1).execute()
        if result.data:
            return result.data[0]
        raise HTTPException(status_code=500, detail="Tutor session could not be created")
    return created.data[0]


def _browser_is_available(row: dict) -> bool:
    if not row.get("browser_available") or not row.get("browser_last_seen_at"):
        return False
    try:
        seen = datetime.fromisoformat(str(row["browser_last_seen_at"]).replace("Z", "+00:00"))
        return (datetime.now(timezone.utc) - seen).total_seconds() <= BROWSER_TTL_SECONDS
    except (TypeError, ValueError):
        return False


def _run_is_stale(row: dict) -> bool:
    if row.get("status") not in {"running", "waiting_browser"} or not row.get("run_started_at"):
        return False
    try:
        started = datetime.fromisoformat(str(row["run_started_at"]).replace("Z", "+00:00"))
        return (datetime.now(timezone.utc) - started).total_seconds() > RUN_TTL_SECONDS
    except (TypeError, ValueError):
        return False


def session_poll_version(public: dict) -> str:
    """A short fingerprint of everything the student's screens read from the session (the public copy, so time-derived
    parts like a stale run going idle or the browser going away count too). The open chat polls GET /tutor/session
    with the one it last got (since_version) and is sent the full session only when this has moved."""
    body = json.dumps(public, sort_keys=True, default=str, separators=(",", ":"))
    return sha256(body.encode()).hexdigest()[:16]


def public_tutor_session(row: dict) -> dict:
    public = _public_session_fields(row)
    return {**public, "poll_version": session_poll_version(public)}


def _public_session_fields(row: dict) -> dict:
    browser_content = row.get("browser_content") or ""
    return {
        "id": row["id"],
        "active_skill": row.get("active_skill") or DEFAULT_SKILL,
        "current_goal": row.get("current_goal") or "",
        "active_class_id": row.get("active_class_id"),
        "active_guide_id": row.get("active_guide_id"),
        "conversation_version": row.get("conversation_version") or 0,
        "status": "idle" if _run_is_stale(row) else (row.get("status") or "idle"),
        "messages": row.get("messages") or [],
        "browser_available": _browser_is_available(row),
        "browser_observation": row.get("browser_observation") or {},
        "browser_content_available": bool(browser_content),
        "browser_content_revision": sha256(browser_content.encode()).hexdigest()[:12] if browser_content else "",
        "browser_command": row.get("browser_command") or {},
        "permission_scope": row.get("permission_scope") or [],
        "last_action_result": row.get("last_action_result") or {},
        "action_history": row.get("action_history") or [],
        "skills": [{"id": key, **definition} for key, definition in TUTOR_SKILLS.items()],
        "updated_at": row.get("updated_at"),
    }


def tutor_browser_content(user_id: str) -> dict:
    row = get_or_create_tutor_session(user_id)
    content = row.get("browser_content") or ""
    return {
        "content": content,
        "observation": row.get("browser_observation") or {},
        "revision": sha256(content.encode()).hexdigest()[:12] if content else "",
    }


def update_browser_context(user_id: str, session_id: str, update: dict):
    row = _owned_session(user_id, session_id)
    action_result = update.get("last_action_result")
    completes_command = False
    if action_result is not None:
        command = row.get("browser_command") or {}
        if command.get("id") != action_result.get("command_id"):
            raise HTTPException(status_code=409, detail="Browser command is no longer active")
        if command.get("status") != "pending":
            return row
        if row.get("status") != "waiting_browser" or not row.get("run_id"):
            raise HTTPException(status_code=409, detail="Tutor is no longer waiting for this browser result")
        completes_command = True

    payload = {
        "browser_available": bool(update.get("browser_available")),
        "permission_scope": update.get("permission_scope") or ["read_page"],
        "browser_last_seen_at": datetime.now(timezone.utc).isoformat(),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    if update.get("browser_observation") is not None:
        payload["browser_observation"] = update["browser_observation"]
    if update.get("browser_content") is not None:
        payload["browser_content"] = update["browser_content"]
    if action_result is not None:
        payload["last_action_result"] = action_result
        command = row.get("browser_command") or {}
        payload["browser_command"] = {
            **command,
            "status": action_result.get("status") or "completed",
        }
        count = action_result.get("section_count") or 0
        evidence = action_result.get("evidence") or []
        if action_result.get("status") == "failed":
            text = f"Browser action failed: {action_result.get('error') or 'The current page could not be read.'}"
        elif action_result.get("action") == "find_material_current_page":
            text = f"Found {len(evidence)} relevant source{'s' if len(evidence) != 1 else ''} on the current page."
        else:
            text = f"Captured {count} study section{'s' if count != 1 else ''} from the current page."
        messages = list(row.get("messages") or [])
        messages.append({"role": "ai", "text": text, "evidence": evidence})
        payload.update({
            "status": "idle",
            "run_id": None,
            "run_started_at": None,
            "messages": messages[-MAX_SESSION_MESSAGES:],
            "conversation_version": (row.get("conversation_version") or 0) + 1,
            "action_history": [*(row.get("action_history") or []), _history_entry(action_result)][-MAX_ACTION_HISTORY:],
        })

    query = (
        get_supabase().table("tutor_sessions")
        .update(payload)
        .eq("id", session_id)
        .eq("user_id", user_id)
    )
    if completes_command:
        query = (
            query.eq("conversation_version", row.get("conversation_version") or 0)
            .eq("run_id", row["run_id"])
            .eq("status", "waiting_browser")
        )
    result = query.execute()
    if not result.data:
        raise HTTPException(status_code=404, detail="Tutor session not found")
    return result.data[0]


def queue_browser_command(user_id: str, turn: dict, command_type: str, goal: str):
    required_permission = BROWSER_COMMAND_PERMISSIONS.get(command_type)
    if not required_permission:
        raise HTTPException(status_code=400, detail="Unsupported browser command")
    if required_permission not in (turn.get("permission_scope") or []):
        raise HTTPException(status_code=403, detail=f"Browser permission required: {required_permission}")
    command = {
        "id": str(uuid4()),
        "type": command_type,
        "goal": goal,
        "required_permission": required_permission,
        "status": "pending",
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    result = (
        get_supabase().table("tutor_sessions")
        .update({"browser_command": command})
        .eq("id", turn["id"])
        .eq("user_id", user_id)
        .eq("run_id", turn["run_id"])
        .execute()
    )
    if not result.data:
        raise HTTPException(status_code=409, detail="Browser command could not be queued")
    turn.update(result.data[0])
    return command


def append_tutor_message(user_id: str, text: str, extra: dict | None = None, once: str | None = None):
    """Post a Tutor reply outside a chat turn (e.g. feedback on a missed practice answer). The write only
    applies to the conversation it read (same updated_at): a new chat or an open in another tab in between
    is never overwritten with the old conversation; the reply is then added to the current one instead.
    extra: more fields on the message (a link). once: a key posted at most once per conversation (a
    finished check-in sent again from a second tab or a retry is not repeated)."""
    for _ in range(3):
        row = get_or_create_tutor_session(user_id)
        messages = list(row.get("messages") or [])
        if once and any(message.get("once") == once for message in messages):
            return row
        messages.append({"role": "ai", "text": text, **(extra or {}), **({"once": once} if once else {})})
        query = get_supabase().table("tutor_sessions").update({
            "messages": messages[-MAX_SESSION_MESSAGES:],
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }).eq("id", row["id"]).eq("user_id", user_id)
        query = query.eq("updated_at", row["updated_at"]) if row.get("updated_at") else query.is_("updated_at", "null")
        written = query.execute().data
        if written:
            return written[0]
    return None


def append_tutor_exchange(user_id: str, heard: str, reply: str, extra: dict | None = None, crisis: bool = False):
    """Voice mode's spoken quiz: what the student said and the Tutor's reply, saved together as two normal messages in
    the live conversation, so a voice chat keeps its transcript (both sides) like a typed one. The write is the same
    compare-and-set as append_tutor_message (the conversation it read, never an older copy of it). None when the
    Tutor was busy or the conversation kept changing: the caller then says nothing was saved."""
    for _ in range(3):
        row = get_or_create_tutor_session(user_id)
        if row.get("status") in {"running", "waiting_browser"} and not _run_is_stale(row):
            return None
        messages = list(row.get("messages") or [])
        messages.append({"role": "user", "text": heard})
        ai = {"role": "ai", "text": reply, **(extra or {})}
        if crisis:
            ai["crisis"] = True
        messages.append(ai)
        query = get_supabase().table("tutor_sessions").update({
            "messages": messages[-MAX_SESSION_MESSAGES:],
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }).eq("id", row["id"]).eq("user_id", user_id)
        query = query.eq("updated_at", row["updated_at"]) if row.get("updated_at") else query.is_("updated_at", "null")
        written = query.execute().data
        if written:
            return written[0]
    return None


def general_answer_to_check(user_id: str, session_id: str, version: int | None) -> dict | None:
    """The session's latest reply, when it is a general answer (no material selected; routers/chat.GENERAL_SOURCE),
    with the question it answers: {"row", "question", "answer", "checked"}. "checked" holds the claims already found
    for it (or None). None when the latest reply is anything else, or the conversation moved on (another version, a
    turn running), so a check never lands on the wrong reply."""
    row = _owned_session(user_id, session_id)
    if version is not None and (row.get("conversation_version") or 0) != version:
        return None
    if row.get("status") not in (None, "idle"):
        return None
    messages = list(row.get("messages") or [])
    last = messages[-1] if messages else {}
    if last.get("role") not in {"ai", "assistant"} or (last.get("source") or {}).get("type") != "general":
        return None
    question = next((str(message.get("text") or "") for message in reversed(messages[:-1]) if message.get("role") == "user"), "")
    checked = last.get("unchecked")
    return {"row": row, "question": question, "answer": str(last.get("text") or ""),
            "checked": list(checked) if isinstance(checked, list) else None}


def save_unchecked(user_id: str, row: dict, claims: list) -> bool:
    """Keep the claims check's result on the reply it checked (the latest message), so the line is there when the chat
    is reopened. Written only to the conversation that was read (same version, idle, same updated_at); False when it
    moved on, and the line then shows only until the page reloads."""
    messages = list(row.get("messages") or [])
    if not messages:
        return False
    messages[-1] = {**messages[-1], "unchecked": list(claims)}
    query = (
        get_supabase().table("tutor_sessions")
        .update({"messages": messages, "updated_at": datetime.now(timezone.utc).isoformat()})
        .eq("id", row["id"])
        .eq("user_id", user_id)
        .eq("conversation_version", row.get("conversation_version") or 0)
        .eq("status", "idle")
    )
    query = query.eq("updated_at", row["updated_at"]) if row.get("updated_at") else query.is_("updated_at", "null")
    return bool(query.execute().data)


def wait_for_browser_result(user_id: str, turn: dict, answer: str):
    messages = list(turn.get("messages") or [])
    messages.append({"role": "ai", "text": answer})
    result = (
        get_supabase().table("tutor_sessions")
        .update({
            "status": "waiting_browser",
            "messages": messages[-MAX_SESSION_MESSAGES:],
            "last_action_result": {"status": "pending", "action": "browser_command_queued"},
            "updated_at": datetime.now(timezone.utc).isoformat(),
        })
        .eq("id", turn["id"])
        .eq("user_id", user_id)
        .eq("run_id", turn["run_id"])
        .execute()
    )
    if not result.data:
        raise HTTPException(status_code=409, detail="Browser action could not be synchronized")
    return result.data[0]


def claim_tutor_turn(
    user_id: str,
    session_id: str,
    expected_version: int | None,
    message: str,
    requested_skill: str | None,
    guide_id: str | None = None,
    class_id: str | None = None,
):
    for _ in range(3):
        row = _owned_session(user_id, session_id)
        version = row.get("conversation_version") or 0
        if expected_version is not None and expected_version != version:
            raise HTTPException(status_code=409, detail="Tutor conversation changed. Refresh and try again.")
        if row.get("status") in {"running", "waiting_browser"}:
            if not _run_is_stale(row):
                raise HTTPException(status_code=409, detail="Cordia Tutor is already working on a request.")
            recovered = (
                get_supabase().table("tutor_sessions")
                .update({"status": "idle", "run_id": None, "run_started_at": None})
                .eq("id", session_id)
                .eq("user_id", user_id)
                .eq("run_id", row.get("run_id"))
                .execute()
            )
            if not recovered.data:
                raise HTTPException(status_code=409, detail="Cordia Tutor is already working on a request.")
            row = recovered.data[0]

        skill = validate_skill(requested_skill, message)
        run_id = str(uuid4())
        messages = list(row.get("messages") or [])[-(MAX_SESSION_MESSAGES - 1):]
        messages.append({"role": "user", "text": message})
        payload = {
            "status": "running",
            "run_id": run_id,
            "run_started_at": datetime.now(timezone.utc).isoformat(),
            "active_skill": skill,
            "current_goal": message,
            "active_guide_id": guide_id,
            "active_class_id": class_id,
            "messages": messages,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        query = (
            get_supabase().table("tutor_sessions")
            .update(payload)
            .eq("id", session_id)
            .eq("user_id", user_id)
            .eq("conversation_version", version)
            .eq("status", "idle")
        )
        # Only the copy that was read: a write that landed since changed updated_at (see complete_tutor_turn).
        query = query.eq("updated_at", row["updated_at"]) if row.get("updated_at") else query.is_("updated_at", "null")
        result = query.execute()
        if result.data:
            break
        # Something else wrote the conversation after it was read (a reply posted outside a turn: a spoken quiz exchange, a
        # check-in, practice feedback): claiming from that older copy would drop it, so read again and claim from the new one.
        # A claim by another request shows on the next read as a running turn (409 above).
    else:
        raise HTTPException(status_code=409, detail="Cordia Tutor received another request first. Refresh and try again.")
    claimed = result.data[0]
    claimed["run_id"] = run_id
    claimed["active_skill"] = skill
    claimed["conversation_version"] = version
    return claimed


def _posted_during(claimed: list, current: list) -> list:
    """The messages posted after the ones the turn claimed, taken by position: the stored conversation is the
    claimed one (perhaps with its oldest messages trimmed off the front) followed by what was posted, so a
    posted message the same as an earlier one ("A" again) is kept too."""
    for trimmed in range(len(claimed)):
        kept = claimed[trimmed:]
        if current[:len(kept)] == kept:
            return current[len(kept):]
    return [message for message in current if message not in claimed]  # not the claimed conversation at all


def complete_tutor_turn(user_id: str, turn: dict, response: dict):
    claimed = list(turn.get("messages") or [])
    assistant_message = {"role": "ai", "text": response.get("answer") or ""}
    if response.get("answer") == CRISIS_TEXT:
        # The supportive reply to a crisis message (routers/chat._crisis_turn): marked `crisis`, and saved with no source
        # ("Based on ..."), guide, link, pane, confirm, visual or study plan, whatever the response carried (hotfix C1b).
        # The web shows a marked message as its words only, when the chat is reopened as well.
        assistant_message["crisis"] = True
    else:
        if response.get("source"):
            assistant_message["source"] = response["source"]
        for key in ("guide", "link", "pane", "confirm", "visual", "study_plan"):
            if response.get(key):
                assistant_message[key] = response[key]
    next_version = (turn.get("conversation_version") or 0) + 1
    action_result = {
        "status": "completed",
        "action": response.get("action") or "answered",
    }
    # A reply posted outside the turn while it ran (append_tutor_message: a Learn check-in, practice
    # feedback) is kept, before this answer. The write applies only to the copy it read (same updated_at).
    for _ in range(3):
        current = (
            get_supabase().table("tutor_sessions").select("messages,updated_at")
            .eq("id", turn["id"]).eq("user_id", user_id).eq("run_id", turn["run_id"]).limit(1).execute().data
        )
        if not current:
            break
        posted = _posted_during(claimed, list(current[0].get("messages") or []))
        messages = [*claimed, *posted, assistant_message]
        query = (
            get_supabase().table("tutor_sessions")
            .update({
                "status": "idle",
                "run_id": None,
                "run_started_at": None,
                "messages": messages[-MAX_SESSION_MESSAGES:],
                "conversation_version": next_version,
                "last_action_result": action_result,
                "action_history": [*(turn.get("action_history") or []), _history_entry(action_result)][-MAX_ACTION_HISTORY:],
                "updated_at": datetime.now(timezone.utc).isoformat(),
            })
            .eq("id", turn["id"])
            .eq("user_id", user_id)
            .eq("run_id", turn["run_id"])
        )
        query = query.eq("updated_at", current[0]["updated_at"]) if current[0].get("updated_at") else query.is_("updated_at", "null")
        result = query.execute()
        if result.data:
            try:  # V8: name the chat now that its reply is stored (a background thread; never raises, never waits)
                from services import saved_chats
                saved_chats.reply_saved(user_id, result.data[0])
            except Exception:
                pass
            return result.data[0]
    raise HTTPException(status_code=409, detail="Tutor response could not be synchronized")


def fail_tutor_turn(user_id: str, turn: dict | None, detail: str):
    if not turn:
        return
    action_result = {"status": "failed", "error": detail[:500]}
    (
        get_supabase().table("tutor_sessions")
        .update({
            "status": "idle",
            "run_id": None,
            "run_started_at": None,
            "last_action_result": action_result,
            "action_history": [*(turn.get("action_history") or []), _history_entry(action_result)][-MAX_ACTION_HISTORY:],
            "updated_at": datetime.now(timezone.utc).isoformat(),
        })
        .eq("id", turn["id"])
        .eq("user_id", user_id)
        .eq("run_id", turn["run_id"])
        .execute()
    )


MAX_SAVED_CHATS = 30


def _chat_title(messages: list) -> str:
    """The title a chat shows until the model names it: the server's cleaned-up first message (V8d), never the raw text.
    The web app and the extension both read this one value."""
    from services.chat_title_fallback import fallback_title
    return fallback_title(messages or [])


def _chats_table():
    return get_supabase().table("tutor_chats")


def _chats_unavailable(error: Exception):
    # The saved-chats table arrives with migration 20261021130000_tutor_chats.sql.
    raise HTTPException(status_code=503, detail="Saved chats aren't set up yet.") from error


def delete_tutor_chat(user_id: str, chat_id: str) -> bool:
    """Deletes one of the student's saved chats. False when it is someone else's or already gone."""
    try:
        gone = _chats_table().delete().eq("id", chat_id).eq("user_id", user_id).execute().data
    except Exception as error:
        _chats_unavailable(error)
    return bool(gone)


# The columns migration 20261130120000 adds: three on tutor_chats, and the live-chat pointer on tutor_sessions.
SAVED_CHAT_COLUMNS = ("deleted_at", "class_id", "renamed", "live_chat_id")
_SAVED_CHAT_COLUMN = re.compile(r"\b(?:" + "|".join(SAVED_CHAT_COLUMNS) + r")\b")  # whole names: "deleted_atx" is not "deleted_at"


def is_missing_saved_chats_schema(error: Exception) -> bool:
    """The database error says a column that migration 20261130120000 adds is missing (42703 from Postgres on a
    select or a filter; PGRST204 from PostgREST on an insert or an update, also while its schema cache has not
    reloaded right after the migration), or the tutor_chats table itself is missing."""
    text = str(error)
    if not any(mark in text for mark in ("PGRST204", "PGRST205", "42703", "42P01", "does not exist", "Could not find")):
        return False
    return "tutor_chats" in text or bool(_SAVED_CHAT_COLUMN.search(text))


def _live_chat_id(user_id: str):
    """The chat the student's Tutor session is (tutor_sessions.live_chat_id). Raises before the migration."""
    rows = get_supabase().table("tutor_sessions").select("live_chat_id").eq("user_id", user_id).limit(1).execute().data
    return rows[0].get("live_chat_id") if rows else None


def _titled(user_id: str, rows: list) -> list:
    """A chat saved without a title takes its first message, as start_tutor_chat titles them; one with no
    messages either is an empty chat nobody used and is not listed."""
    missing = [row["id"] for row in rows if not row.get("title")]
    if not missing:
        return rows
    said = {row["id"]: row.get("messages") or []
            for row in _chats_table().select("id,messages").eq("user_id", user_id).in_("id", missing).execute().data or []}
    for row in rows:
        if not row.get("title") and said.get(row["id"]):
            row["title"] = _chat_title(said[row["id"]])
    return [row for row in rows if row.get("title")]


def list_tutor_chats(user_id: str) -> list:
    """The past chats the Tutor panel lists. Once the saved-chats migration has run, the live chat (the one
    the Tutor session points at) and deleted chats are left out; before it, every row is a past chat."""
    def newest(after_migration: bool, live_chat_id=None):
        query = _chats_table().select("id,guide_id,title,updated_at").eq("user_id", user_id)
        if after_migration:
            query = query.is_("deleted_at", "null")
            if live_chat_id:
                query = query.neq("id", live_chat_id)
        return query.order("updated_at", desc=True).limit(MAX_SAVED_CHATS)
    try:
        try:
            result = newest(True, _live_chat_id(user_id)).execute()
        except Exception as error:
            if not is_missing_saved_chats_schema(error):
                raise
            result = newest(False).execute()
        return _titled(user_id, result.data or [])
    except Exception as error:
        _chats_unavailable(error)


def start_tutor_chat(user_id: str, session_id: str, guide_id: str | None = None, resume_id: str | None = None):
    """Save the live conversation as a chat, then open an empty one (about guide_id, or general)
    or move a saved chat back into the live session."""
    row = _owned_session(user_id, session_id)
    if row.get("status") in {"running", "waiting_browser"} and not _run_is_stale(row):
        raise HTTPException(status_code=409, detail="Wait for Cordia Tutor to finish before starting a new chat")
    resumed = None
    if resume_id:
        try:
            found = _chats_table().select("*").eq("id", resume_id).eq("user_id", user_id).limit(1).execute()
        except Exception as error:
            _chats_unavailable(error)
        if not found.data:
            raise HTTPException(status_code=404, detail="Chat not found")
        resumed = found.data[0]
    elif guide_id:
        owned = get_supabase().table("study_guides").select("id").eq("id", guide_id).eq("user_id", user_id).limit(1).execute()
        if not owned.data:
            raise HTTPException(status_code=404, detail="Guide not found")

    saved = None
    current = list(row.get("messages") or [])
    if current:
        try:
            inserted = _chats_table().insert({
                "user_id": user_id,
                "guide_id": row.get("active_guide_id"),
                "title": _chat_title(current),
                "messages": current,
                "updated_at": row.get("updated_at") or datetime.now(timezone.utc).isoformat(),
            }).execute()
        except Exception as error:
            _chats_unavailable(error)
        saved = (inserted.data or [{}])[0].get("id")

    result = (
        get_supabase().table("tutor_sessions")
        .update({
            "messages": (resumed or {}).get("messages") or [],
            "active_guide_id": (resumed or {}).get("guide_id") if resumed else guide_id,
            "current_goal": "",
            "status": "idle",
            "run_id": None,
            "run_started_at": None,
            "conversation_version": (row.get("conversation_version") or 0) + 1,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        })
        .eq("id", session_id)
        .eq("user_id", user_id)
        .eq("conversation_version", row.get("conversation_version") or 0)
        .execute()
    )
    if not result.data:
        if saved:
            _chats_table().delete().eq("id", saved).eq("user_id", user_id).execute()
        raise HTTPException(status_code=409, detail="Tutor conversation changed. Refresh and try again.")
    if resumed:
        _chats_table().delete().eq("id", resumed["id"]).eq("user_id", user_id).execute()
    if saved:
        # Keep only the most recent saved chats.
        older = (
            _chats_table().select("id").eq("user_id", user_id)
            .order("updated_at", desc=True).range(MAX_SAVED_CHATS, MAX_SAVED_CHATS + 49).execute()
        )
        if older.data:
            _chats_table().delete().in_("id", [chat["id"] for chat in older.data]).eq("user_id", user_id).execute()
    return result.data[0]
