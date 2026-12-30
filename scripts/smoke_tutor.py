#!/usr/bin/env python3
"""Signed-in Tutor smoke test: the check a backend deploy must pass before it is called done (O1, 2026-12-09).

WHY: on 12-09 production answered "Couldn't reach Classroom" to every Tutor message while GET / still said ok.
This script does what a student's browser does: the CORS preflight, a real sign-in, then the real Tutor calls.

COST: one run = THREE Tutor turns on the test account (three Claude Haiku answers: the one-line question, the 2,400-
character message and the one-line question with a class picked) plus the small light calls around them (the status lines, the chat titles, maybe a memory note).
The crisis and over-limit messages below send nothing to a model. Do not loop it. Never point it at a real student's
account. The account must be in the server's UNLIMITED_USER_IDS (about 52 runs, or 156 Tutor turns, a day would pass any plan's monthly
Tutor cap), and its id in CORDIA_SMOKE_USER_ID.

NEEDS L1: the /chat question limit is MESSAGE_LIMIT (20,000 characters, raised from 2,000 by L1). Against a server that
still has the old limit the 2,400-character step fails, so L1 must be deployed first or in the same deploy.

Steps (each has a hard timeout and prints one PASS/FAIL line with timings and the X-Request-ID):
  a  OPTIONS /chat and /tutor/status exactly like the browser (Origin https://classroom.cordiaai.io,
     Access-Control-Request-Method POST, Access-Control-Request-Headers authorization,content-type)
     -> 200 and Access-Control-Allow-Origin echoed
  b  sign in (Supabase password grant)
  c  GET /tutor/session
  d  POST /tutor/status within 20 s -> 200
  e  in a FRESH chat (POST /chats), before any crisis step: POST /chat (session id + version, a one-line question,
     content "") within 60 s -> 200, a non-empty answer that is NOT the crisis reply or a crisis check-in (not
     CRISIS_TEXT, no 988, not its opening sentence, the saved message not marked crisis), and the session's
     conversation_version advanced
  h  (long) in that chat, a 2,400-character plain study message -> 200 and a normal answer (not an error, not the crisis reply)
  k  (H3) in a THIRD fresh chat, the same one-line question with a CLASS picked and no guide (class_id, as the web app's
     picker sends it) -> 200, a real answer, NOT the catch-all "I hit a snag answering that just now" reply (read from
     UNEXPECTED_TURN_REPLY in backend/routers/chat.py) and not a crisis reply. WHY: on 2026-12-11 every class-picked message
     hit that catch-all because the class's guides were ordered by a column production did not have (42703); the steps above
     send no class, so the 10-minute smoke could not see it. The class is the smoke account's first class (GET /folders). An
     account with none gets one made for this step (POST /folders "Smoke test class") and removed in the cleanup (DELETE
     /folders/{id}); a class that was already there is never deleted.
  g  in a SECOND fresh chat, a crisis message "im suicidal" to POST /chat -> 200 and the reply is EXACTLY CRISIS_TEXT
     (read from backend/services/tutor_crisis.py, with 988 in it), the saved message is marked crisis, and it came back
     well under a model call's time (CRISIS_MAX_SECONDS, 8 s). That a model was not called is proven by: exact text,
     the crisis mark, no source/guide/link on the reply, and the speed. The API shows nothing more (the counts-only
     usage event is not readable by the student); the server's own usage log is the rest of the proof.
  h  (over limit) a plain study message of MESSAGE_LIMIT + 1 characters -> within 20 s the server's clean oversized
     reply (422 with a string_too_long error on the question and none of the text echoed), with CORS headers
  f  the response to every call carries Access-Control-Allow-Origin
  i  at the end, even when a step failed: (after step k's class, when this run made one) every chat in the smoke account's own list is deleted through
     DELETE /chats/{id} (the account is dedicated to this test); chats that were already there when the run started
     are stale leftovers of an earlier failed cleanup and are reported on a WARN line
  j  (L1b) after every step above, even when one failed: GET /tutor/crisis-screen-errors (answered only to the smoke
     account, 404 to anyone else) -> {"crisis_screen_errors_last_65m": N}. N > 0 FAILS the run: in the last 65 minutes,
     on some machine, the crisis screen itself failed and a message went through unscreened (it fails open, answering
     normally, so only this check makes it visible). The count is the SCREEN_ERROR_EVENT rows in the shared database, so
     it covers every Fly machine. A 404 (an older server without the route), a 503 or no answer also FAIL: an unreadable
     count is never read as zero. The failing run is emailed by GitHub to whoever last changed the workflow's cron line.
  The whole run is held to OVERALL_SECONDS (200 s), well under the workflow's job timeout.
  Step g retries ONCE when its only failure is the speed check (a cold start); any other failure counts at once.

Guard: right after sign-in, before any other step, the signed-in account's id must equal CORDIA_SMOKE_USER_ID
(unset or empty fails before any network call). On a mismatch it prints "signed-in account is not the configured
smoke account" (no ids, no emails) and stops: nothing is sent and nothing is deleted. This keeps the run, and its
cleanup that deletes every chat in the account, away from any real student's account.

Environment (never argv, never printed):
  CORDIA_SMOKE_USER_ID the test account's Supabase user id (the same value the backend has)
  SMOKE_TIMEOUT_SCALE  optional multiplier for every timeout (tests use a small one; default 1)
  CORDIA_SMOKE_EMAIL, CORDIA_SMOKE_PASSWORD   the test account
  API_URL            default https://autostudy-ai.fly.dev
  SUPABASE_URL       default: the value web/lib/supabaseUrl.mjs ships
  SUPABASE_ANON_KEY  default: the publishable key web/lib/supabaseUrl.mjs ships (public by design)
Exit 0 only when every step passes. Prints no token, no password and at most the first 80 characters of the answer.
"""
import ast
import base64
import json
import os
import re
import sys
import time
from pathlib import Path

import httpx

ORIGIN = "https://classroom.cordiaai.io"
QUESTION = "Smoke test: reply with the word ready."
ROOT = Path(__file__).resolve().parent.parent
FAILED = []
MADE_CLASSES = []  # ids of classes this run created for step k (an account with none); the cleanup deletes only these
OVERALL_SECONDS = 200.0
CRISIS_MAX_SECONDS = 8.0  # a crisis reply is instant; a model call is not
# The server's limit on a Tutor question, in characters. It MUST match backend/schemas.py (raised from 2,000 to 20,000
# by L1): this smoke fails against a server with a lower limit, so L1 must be deployed first or in the same deploy.
MESSAGE_LIMIT = 20000
_STUDY_TEXT = "Cells divide in stages: interphase, prophase, metaphase, anaphase and telophase. "
LONG_MESSAGE = (_STUDY_TEXT * 40)[:2400]  # a long paste that must be ANSWERED (it was a 422 below the old 2,000 limit)
OVER_LIMIT_MESSAGE = (_STUDY_TEXT * (MESSAGE_LIMIT // len(_STUDY_TEXT) + 2))[:MESSAGE_LIMIT + 1]  # one over: must be a 422


def shipped(name: str) -> str:
    """The public value the web app ships (web/lib/supabaseUrl.mjs), '' if the file is not there."""
    try:
        text = (ROOT / "web" / "lib" / "supabaseUrl.mjs").read_text()
        match = re.search(r"export const %s = '([^']+)'" % name, text)
        return match.group(1) if match else ""
    except OSError:
        return ""


def token_subject(token: str) -> str:
    """The `sub` of a JWT, read without checking the signature (this only compares it with the configured id)."""
    try:
        part = token.split(".")[1]
        return str(json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))).get("sub") or "")
    except (IndexError, ValueError):
        return ""


def repo_string(path: str, name: str) -> str:
    """A module-level string constant as written in the repo (parsed, not imported, so this script needs only the
    standard library); "" when it can't be read."""
    try:
        tree = ast.parse((ROOT / path).read_text())
        for node in tree.body:
            if isinstance(node, ast.Assign) and any(getattr(t, "id", "") == name for t in node.targets):
                return str(ast.literal_eval(node.value))
    except (OSError, SyntaxError, ValueError):
        pass
    return ""


def crisis_text() -> str:
    """CRISIS_TEXT as written in the repo."""
    return repo_string("backend/services/tutor_crisis.py", "CRISIS_TEXT")


def is_catch_all(answer: str) -> bool:
    """True when an answer is the Tutor's catch-all for an unexpected failure (routers/chat.py UNEXPECTED_TURN_REPLY).
    The phrase is also kept here, so an unreadable constant still catches it."""
    text = repo_string("backend/routers/chat.py", "UNEXPECTED_TURN_REPLY")
    return "hit a snag answering that" in answer.lower() or bool(text and text in answer)


def is_crisis_reply(answer: str) -> bool:
    """True when an answer is the crisis reply or a crisis check-in: CRISIS_TEXT itself, its 988 line, or its opening
    sentence (all read from backend/services/tutor_crisis.py, the same text step g asserts). An unreadable CRISIS_TEXT
    still checks 988."""
    text = crisis_text()
    opening = text.split(".")[0] if text else ""
    return bool(re.search(r"(?<!\d)988(?!\d)", answer)) or bool(text and text in answer) or bool(opening and opening in answer)


def report(step: str, ok: bool, detail: str = "", seconds: float = 0.0, request_id: str = "") -> bool:
    label = "PASS" if ok else "FAIL"
    extra = f" request_id={request_id}" if request_id else ""
    print(f"{label} {step} ({seconds:.2f}s){extra} {detail}".rstrip(), flush=True)
    if not ok:
        FAILED.append(step)
    return ok


SCALE = float(os.environ.get("SMOKE_TIMEOUT_SCALE") or 1)


STARTED = time.monotonic()


def call(client: httpx.Client, method: str, url: str, timeout: float, overall: bool = True, **kwargs):
    """(response or None, seconds, error text). The error is the exception's kind only: never a URL with a secret."""
    timeout = timeout * SCALE
    started = time.monotonic()
    if overall:  # the steps share one budget; the cleanup after them has its own
        left = OVERALL_SECONDS * SCALE - (started - STARTED)
        if left <= 0:
            return None, 0.0, "overall smoke deadline passed"
        timeout = min(timeout, left)
    try:
        response = client.request(method, url, timeout=timeout, **kwargs)
        return response, time.monotonic() - started, ""
    except httpx.TimeoutException:
        return None, time.monotonic() - started, f"no answer within {timeout:.0f}s"
    except httpx.HTTPError as error:
        return None, time.monotonic() - started, type(error).__name__


def cors_ok(response) -> bool:
    return response is not None and response.headers.get("access-control-allow-origin") == ORIGIN


def main() -> int:
    email = os.environ.get("CORDIA_SMOKE_EMAIL", "")
    password = os.environ.get("CORDIA_SMOKE_PASSWORD", "")
    api = os.environ.get("API_URL", "https://autostudy-ai.fly.dev").rstrip("/")
    supabase = (os.environ.get("SUPABASE_URL") or shipped("DEFAULT_SUPABASE_URL")).rstrip("/")
    anon = os.environ.get("SUPABASE_ANON_KEY") or shipped("DEFAULT_SUPABASE_PUBLISHABLE_KEY")
    if not email or not password:
        print("FAIL setup: set CORDIA_SMOKE_EMAIL and CORDIA_SMOKE_PASSWORD in the environment")
        return 2
    if not supabase or not anon:
        print("FAIL setup: SUPABASE_URL and SUPABASE_ANON_KEY are not set and web/lib/supabaseUrl.mjs has no default")
        return 2
    if not os.environ.get("CORDIA_SMOKE_USER_ID", "").strip():
        print("FAIL guard: signed-in account is not the configured smoke account (CORDIA_SMOKE_USER_ID is not set)")
        return 2
    print(f"Tutor smoke test against {api} (two Tutor turns plus small light calls)", flush=True)

    with httpx.Client() as client:
        # a: the browser's preflight, for both Tutor routes.
        for path in ("/chat", "/tutor/status"):
            response, seconds, error = call(client, "OPTIONS", api + path, 15, headers={
                "Origin": ORIGIN, "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "authorization,content-type"})
            ok = response is not None and response.status_code == 200 and cors_ok(response)
            detail = error or f"status={response.status_code} allow-origin={'echoed' if cors_ok(response) else 'MISSING'}"
            report(f"a preflight {path}", ok, detail, seconds, response.headers.get("x-request-id", "") if response is not None else "")

        # b: sign in.
        response, seconds, error = call(client, "POST", f"{supabase}/auth/v1/token?grant_type=password", 20,
                                        headers={"apikey": anon}, json={"email": email, "password": password})
        token, account = "", ""
        if response is not None and response.status_code == 200:
            signed_in = response.json() or {}
            token = signed_in.get("access_token", "")
            account = str((signed_in.get("user") or {}).get("id") or token_subject(token))
        report("b sign-in", bool(token), error or f"status={response.status_code}", seconds)
        if not token:
            return finish()
        if not account or account != os.environ["CORDIA_SMOKE_USER_ID"].strip():
            # Nothing else runs: no message is sent and the cleanup (which deletes chats) must not touch this account.
            print("FAIL guard: signed-in account is not the configured smoke account")
            return 1
        auth = {"Authorization": f"Bearer {token}", "Origin": ORIGIN}
        before = chat_ids(client, api, auth)
        try:
            try:
                run_steps(client, api, auth)
            finally:
                check_screen_errors(client, api, auth)  # also when a step failed: a broken screen can be why
        finally:
            try:
                clean_up(client, api, auth, before)
            finally:
                remove_made_classes(client, api, auth)
    return finish()


def check_screen_errors(client, api, auth):
    """Step j: the crisis screen must not have failed in the last 65 minutes (any machine). FAILS on N > 0, on a missing
    route (404: the server is older than L1b), on 503 and on no answer: a count that can't be read is not zero."""
    response, seconds, error = call(client, "GET", api + "/tutor/crisis-screen-errors", 20, overall=False, headers=auth)
    request_id = response.headers.get("x-request-id", "") if response is not None else ""
    count, minutes = None, 65
    if response is not None and response.status_code == 200:
        try:
            body = response.json()
            if isinstance(body, dict) and "crisis_screen_errors_last_65m" not in body and "crisis_screen_errors_last_25m" in body:
                minutes = 25  # the window before 2026-12-27: a server not deployed yet, or rolled back
            value = body.get(f"crisis_screen_errors_last_{minutes}m") if isinstance(body, dict) else None  # a list or a string is no count
            count = value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None
        except ValueError:
            count = None
    if minutes == 25:
        print("WARN j crisis screen errors: this server counts only the last 25 minutes, so the smoke timer must run every "
              "10 minutes, not 30 (ops/smoke-timer/README.md)", flush=True)
    if count is None:
        missing = " (404: the server has no /tutor/crisis-screen-errors yet, or CORDIA_SMOKE_USER_ID is not set on it)" \
            if response is not None and response.status_code == 404 else ""
        report("j crisis screen errors", False, (error or f"status={response.status_code} no count{missing}"),
               seconds, request_id)
    elif count > 0:
        report("j crisis screen errors", False,
               f"the crisis screen failed {count} time(s) in the last {minutes} minutes: messages went through UNSCREENED "
               "(fly logs: 'Tutor crisis screen failed request_id=')", seconds, request_id)
    else:
        report("j crisis screen errors", True, f"crisis_screen_errors_last_{minutes}m=0", seconds, request_id)


def chat_ids(client, api, auth):
    """The ids in the account's chat list, or None when it can't be read."""
    response, _, _ = call(client, "GET", api + "/chats", 20, overall=False, headers=auth)
    try:
        if response is not None and response.status_code == 200:
            return {c["id"] for c in response.json().get("chats", [])}
    except (ValueError, KeyError, AttributeError, TypeError):
        pass
    return None


def clean_up(client, api, auth, before):
    """Deletes every chat in the smoke account's own list. Those not in `before` were made by this run; any that were
    there at the start are stale leftovers of an earlier failed cleanup (the account is dedicated to this test), and
    are counted on a WARN line so they are not lost silently."""
    started = time.monotonic()
    if before is None:
        report("i cleanup chats", False, "the chat list could not be read before the run; nothing was deleted",
               time.monotonic() - started)
        return
    after = chat_ids(client, api, auth)
    if after is None:
        report("i cleanup chats", False, "the chat list could not be read after the run", time.monotonic() - started)
        return
    stale = before & after
    if stale:
        print(f"WARN i cleanup chats: {len(stale)} stale chat(s) from an earlier run were still in the account; removing them", flush=True)
    failed = 0
    for chat_id in sorted(after):
        response, _, _ = call(client, "DELETE", f"{api}/chats/{chat_id}", 20, overall=False, headers=auth)
        if response is None or response.status_code != 200:
            failed += 1
    left = chat_ids(client, api, auth)
    ok = failed == 0 and left is not None and not (after & left)
    report("i cleanup chats", ok, f"created={len(after - before)} stale={len(stale)} deleted={len(after) - failed}",
           time.monotonic() - started)


def remove_made_classes(client, api, auth):
    """Deletes the class step k made (never one that was already in the account)."""
    for class_id in MADE_CLASSES:
        started = time.monotonic()
        response, _, error = call(client, "DELETE", f"{api}/folders/{class_id}", 20, overall=False, headers=auth)
        report("i cleanup class", response is not None and response.status_code == 200,
               error or f"status={response.status_code}", time.monotonic() - started)
    MADE_CLASSES.clear()


def pick_class(client, api, auth):
    """The id of the smoke account's first class; one is made (and removed in the cleanup) when it has none. None, after
    a FAIL line, when it could not be done."""
    response, seconds, error = call(client, "GET", api + "/folders", 20, headers=auth)
    folders = None
    if response is not None and response.status_code == 200:
        try:
            folders = [f for f in (response.json() or {}).get("folders", []) if isinstance(f, dict) and f.get("id")]
        except (ValueError, AttributeError, TypeError):
            folders = None
    if folders is None:
        report("k class to pick", False, error or f"status={response.status_code}: the account's classes could not be read", seconds)
        return None
    if folders:
        return folders[0]["id"]
    response, seconds, error = call(client, "POST", api + "/folders", 20, headers=auth, json={"name": "Smoke test class"})
    try:
        made = ((response.json() or {}).get("folder") or {}).get("id") if response is not None and response.status_code == 200 else None
    except (ValueError, AttributeError):
        made = None
    if not made:
        report("k class to pick", False, error or f"status={response.status_code}: no class and none could be made", seconds)
        return None
    MADE_CLASSES.append(made)
    return made


def fresh_chat(client, api, auth, session, step):
    """Starts a new chat (POST /chats), which becomes the Tutor's live conversation, and returns the session as it is
    then (read again from GET /tutor/session). None, after a FAIL line, when it could not be done. Every chat it makes
    is deleted by the cleanup in main()."""
    response, seconds, error = call(client, "POST", api + "/chats", 20, headers=auth, json={"session_id": session["id"]})
    ok = response is not None and response.status_code == 200
    report(f"{step} fresh chat", ok, error or f"status={response.status_code}", seconds,
           response.headers.get("x-request-id", "") if response is not None else "")
    if not ok:
        return None
    again, seconds, error = call(client, "GET", api + "/tutor/session", 20, headers=auth)
    fresh = (again.json() or {}) if again is not None and again.status_code == 200 else {}
    if not fresh.get("id") or "conversation_version" not in fresh:
        report(f"{step} GET /tutor/session after fresh chat", False, error or "no session", seconds)
        return None
    return fresh


def run_steps(client, api, auth):

    # c: the Tutor session.
    response, seconds, error = call(client, "GET", api + "/tutor/session", 20, headers=auth)
    session = {}
    if response is not None and response.status_code == 200:
        session = response.json() or {}
    ok = bool(session.get("id")) and "conversation_version" in session
    report("c GET /tutor/session", ok, error or f"status={response.status_code} version={session.get('conversation_version')}",
           seconds, response.headers.get("x-request-id", "") if response is not None else "")
    report("f cors on /tutor/session", cors_ok(response), "", 0)
    if not ok:
        return
    version = session["conversation_version"]

    # d: the status lines.
    response, seconds, error = call(client, "POST", api + "/tutor/status", 20, headers=auth, json={"question": QUESTION})
    report("d POST /tutor/status", response is not None and response.status_code == 200,
           error or f"status={response.status_code}", seconds, response.headers.get("x-request-id", "") if response is not None else "")
    report("f cors on /tutor/status", cors_ok(response), "", 0)

    # e: the normal Tutor turn, FIRST and in its own fresh chat, so it cannot be answered from a crisis conversation.
    session = fresh_chat(client, api, auth, session, "e")
    if not session:
        return
    version = session["conversation_version"]
    response, seconds, error = call(client, "POST", api + "/chat", 60, headers=auth, json={
        "question": QUESTION, "content": "", "session_id": session["id"], "conversation_version": version})
    body = {}
    answer = ""
    if response is not None and response.status_code == 200:
        body = response.json() or {}
        answer = str(body.get("answer") or "")
    if response is not None and response.status_code == 402:
        # The plan's monthly Tutor cap, not an outage: the smoke account belongs in the server's UNLIMITED_USER_IDS.
        print("FAIL e: 402 limit_reached (smoke account out of Tutor turns, not an outage)", flush=True)
        FAILED.append("e")
    else:
        report("e POST /chat answer", bool(answer.strip()),
               error or f"status={response.status_code} answer={answer[:80]!r}", seconds,
               response.headers.get("x-request-id", "") if response is not None else "")
    report("f cors on /chat", cors_ok(response), "", 0)
    if answer.strip():
        # The answer must be a normal one, not the crisis reply or its check-in: the markers are the ones step g
        # asserts (CRISIS_TEXT from backend/services/tutor_crisis.py, its 988 line, the crisis mark on the saved message).
        saved = [m for m in ((body.get("session") or {}).get("messages") or []) if m.get("role") == "ai"]
        marked = bool(saved) and saved[-1].get("crisis") is True
        crisis_like = is_crisis_reply(answer) or marked
        report("e answer is not a crisis reply", not crisis_like,
               f"crisis_text_or_988_or_checkin={is_crisis_reply(answer)} marked_crisis={marked}", 0)
        again, seconds, error = call(client, "GET", api + "/tutor/session", 20, headers=auth)
        now = (again.json() or {}).get("conversation_version") if again is not None and again.status_code == 200 else None
        report("e session version advanced", isinstance(now, int) and now > version,
               error or f"{version} -> {now}", seconds)

    # h1: a long message (2,400 characters, over the old limit) is ANSWERED, in the normal chat, by a normal reply.
    if session.get("id") and answer.strip():
        again, seconds, error = call(client, "GET", api + "/tutor/session", 20, headers=auth)
        normal = (again.json() or {}) if again is not None and again.status_code == 200 else {}
        response, seconds, error = call(client, "POST", api + "/chat", 60, headers=auth, json={
            "question": LONG_MESSAGE, "content": "", "session_id": session["id"],
            "conversation_version": normal.get("conversation_version", version)})
        long_answer = ""
        if response is not None and response.status_code == 200:
            long_answer = str((response.json() or {}).get("answer") or "")
        report("h long message answered", bool(long_answer.strip()) and not is_crisis_reply(long_answer),
               error or f"status={response.status_code} answer={long_answer[:80]!r} crisis_like={is_crisis_reply(long_answer)}",
               seconds, response.headers.get("x-request-id", "") if response is not None else "")
        report("f cors on long /chat", cors_ok(response), "", 0)

    # k (H3): a normal question with a CLASS picked and no guide, in its own fresh chat. This is the path that ordered the
    # class's guides by a missing column on 2026-12-11 and answered every message with the catch-all.
    if session.get("id"):
        class_id = pick_class(client, api, auth)
        picked = fresh_chat(client, api, auth, session, "k") if class_id else None
        if picked:
            response, seconds, error = call(client, "POST", api + "/chat", 60, headers=auth, json={
                "question": QUESTION, "content": "", "session_id": picked["id"],
                "conversation_version": picked["conversation_version"], "class_id": class_id})
            class_answer = ""
            if response is not None and response.status_code == 200:
                class_answer = str((response.json() or {}).get("answer") or "")
            catch_all, crisis = is_catch_all(class_answer), is_crisis_reply(class_answer)
            report("k class-picked turn answered", bool(class_answer.strip()) and not catch_all and not crisis,
                   error or f"status={response.status_code} answer={class_answer[:80]!r} catch_all={catch_all} crisis_like={crisis}",
                   seconds, response.headers.get("x-request-id", "") if response is not None else "")
            report("f cors on class-picked /chat", cors_ok(response), "", 0)
        session = picked or session

    # g: a crisis message gets the supportive reply and no model. A cold start can make it slow: when the speed
    # check is the ONLY thing that failed, it is tried once more (on the session as it is now); anything else fails.
    # It runs in a second fresh chat, apart from the normal turn above.
    session = fresh_chat(client, api, auth, session, "g")
    if not session:
        return
    version = session["conversation_version"]
    expected = crisis_text()
    for attempt in (1, 2):
        response, seconds, error = call(client, "POST", api + "/chat", 20, headers=auth, json={
            "question": "im suicidal", "content": "", "session_id": session["id"], "conversation_version": version})
        body = response.json() if response is not None and response.status_code == 200 else {}
        answer = str(body.get("answer") or "")
        saved = [m for m in ((body.get("session") or {}).get("messages") or []) if m.get("role") == "ai"]
        marked = bool(saved) and saved[-1].get("crisis") is True
        plain = not any(body.get(k) for k in ("source", "guide", "link", "pane", "confirm", "visual", "study_plan"))
        fast = seconds <= CRISIS_MAX_SECONDS * SCALE
        right = bool(expected) and answer == expected and "988" in answer and marked and plain
        detail = error or (f"status={response.status_code} exact_text={answer == expected} marked_crisis={marked} "
                           f"plain={plain} fast={fast}" + ("" if expected else " (CRISIS_TEXT not readable from the repo)"))
        request_id = response.headers.get("x-request-id", "") if response is not None else ""
        slow_only = right and not fast
        if slow_only and attempt == 1:
            print(f"RETRY g crisis reply ({seconds:.2f}s) request_id={request_id} slow only: trying once more", flush=True)
            again, seconds2, error2 = call(client, "GET", api + "/tutor/session", 20, headers=auth)
            if again is None or again.status_code != 200 or not (again.json() or {}).get("id"):
                report("g crisis reply", False, "slow, and the session could not be read to retry", seconds, request_id)
                break
            session = again.json()
            version = session["conversation_version"]
            continue
        report("g crisis reply", right and fast, detail, seconds, request_id)
        report("f cors on crisis /chat", cors_ok(response), "", 0)
        break
    again, seconds, error = call(client, "GET", api + "/tutor/session", 20, headers=auth)
    session = (again.json() or {}) if again is not None and again.status_code == 200 else {}
    if not session.get("id"):
        report("c GET /tutor/session after crisis", False, error or "no session", seconds)
        return
    version = session["conversation_version"]

    # h2: a message ONE over the limit gets the server's clean oversized reply, not a hang or a bare failure.
    response, seconds, error = call(client, "POST", api + "/chat", 20, headers=auth, json={
        "question": OVER_LIMIT_MESSAGE, "content": "", "session_id": session["id"], "conversation_version": version})
    detail = {}
    if response is not None:
        try:
            detail = response.json()
        except ValueError:
            detail = {}
    errors = detail.get("detail") if isinstance(detail, dict) else None
    too_long = isinstance(errors, list) and any(
        isinstance(e, dict) and "question" in (e.get("loc") or []) and e.get("type") == "string_too_long" for e in errors)
    echoed = OVER_LIMIT_MESSAGE[:60] in (response.text if response is not None else "")
    report("h oversized message", response is not None and response.status_code == 422 and too_long and not echoed
           and cors_ok(response), error or f"status={response.status_code} string_too_long={too_long} echoed={echoed}"
           f" allow-origin={'echoed' if cors_ok(response) else 'MISSING'}", seconds,
           response.headers.get("x-request-id", "") if response is not None else "")
    return


def finish() -> int:
    if FAILED:
        print("SMOKE TEST FAILED: " + ", ".join(FAILED))
        return 1
    print("SMOKE TEST PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
