#!/usr/bin/env python3
"""Signed-in Tutor smoke test: the check a backend deploy must pass before it is called done (O1, 2026-12-09).

WHY: on 12-09 production answered "Couldn't reach Classroom" to every Tutor message while GET / still said ok.
This script does what a student's browser does: the CORS preflight, a real sign-in, then the real Tutor calls.

COST: one run = ONE Tutor turn on the test account = one Claude Haiku call (plus the light-tier call behind
/tutor/status). Do not loop it. Never point it at a real student's account.

Steps (each has a hard timeout and prints one PASS/FAIL line with timings and the X-Request-ID):
  a  OPTIONS /chat and /tutor/status exactly like the browser (Origin https://classroom.cordiaai.io,
     Access-Control-Request-Method POST, Access-Control-Request-Headers authorization,content-type)
     -> 200 and Access-Control-Allow-Origin echoed
  b  sign in (Supabase password grant)
  c  GET /tutor/session
  d  POST /tutor/status within 20 s -> 200
  e  POST /chat (session id + version, a one-line question, content "") within 60 s -> 200, a non-empty answer, and
     the session's conversation_version advanced
  f  the response to every call carries Access-Control-Allow-Origin

Environment (never argv, never printed):
  SMOKE_TIMEOUT_SCALE  optional multiplier for every timeout (tests use a small one; default 1)
  CORDIA_SMOKE_EMAIL, CORDIA_SMOKE_PASSWORD   the test account
  API_URL            default https://autostudy-ai.fly.dev
  SUPABASE_URL       default: the value web/lib/supabaseUrl.mjs ships
  SUPABASE_ANON_KEY  default: the publishable key web/lib/supabaseUrl.mjs ships (public by design)
Exit 0 only when every step passes. Prints no token, no password and at most the first 80 characters of the answer.
"""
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


def shipped(name: str) -> str:
    """The public value the web app ships (web/lib/supabaseUrl.mjs), '' if the file is not there."""
    try:
        text = (ROOT / "web" / "lib" / "supabaseUrl.mjs").read_text()
        match = re.search(r"export const %s = '([^']+)'" % name, text)
        return match.group(1) if match else ""
    except OSError:
        return ""


def report(step: str, ok: bool, detail: str = "", seconds: float = 0.0, request_id: str = "") -> bool:
    label = "PASS" if ok else "FAIL"
    extra = f" request_id={request_id}" if request_id else ""
    print(f"{label} {step} ({seconds:.2f}s){extra} {detail}".rstrip(), flush=True)
    if not ok:
        FAILED.append(step)
    return ok


SCALE = float(os.environ.get("SMOKE_TIMEOUT_SCALE") or 1)


def call(client: httpx.Client, method: str, url: str, timeout: float, **kwargs):
    """(response or None, seconds, error text). The error is the exception's kind only: never a URL with a secret."""
    timeout = timeout * SCALE
    started = time.monotonic()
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
    print(f"Tutor smoke test against {api} (one Haiku call)", flush=True)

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
        token = ""
        if response is not None and response.status_code == 200:
            token = (response.json() or {}).get("access_token", "")
        report("b sign-in", bool(token), error or f"status={response.status_code}", seconds)
        if not token:
            return finish()
        auth = {"Authorization": f"Bearer {token}", "Origin": ORIGIN}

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
            return finish()
        version = session["conversation_version"]

        # d: the status lines.
        response, seconds, error = call(client, "POST", api + "/tutor/status", 20, headers=auth, json={"question": QUESTION})
        report("d POST /tutor/status", response is not None and response.status_code == 200,
               error or f"status={response.status_code}", seconds, response.headers.get("x-request-id", "") if response is not None else "")
        report("f cors on /tutor/status", cors_ok(response), "", 0)

        # e: the Tutor turn.
        response, seconds, error = call(client, "POST", api + "/chat", 60, headers=auth, json={
            "question": QUESTION, "content": "", "session_id": session["id"], "conversation_version": version})
        answer = ""
        if response is not None and response.status_code == 200:
            answer = str((response.json() or {}).get("answer") or "")
        report("e POST /chat answer", bool(answer.strip()),
               error or f"status={response.status_code} answer={answer[:80]!r}", seconds,
               response.headers.get("x-request-id", "") if response is not None else "")
        report("f cors on /chat", cors_ok(response), "", 0)
        if answer.strip():
            again, seconds, error = call(client, "GET", api + "/tutor/session", 20, headers=auth)
            now = (again.json() or {}).get("conversation_version") if again is not None and again.status_code == 200 else None
            report("e session version advanced", isinstance(now, int) and now > version,
                   error or f"{version} -> {now}", seconds)
    return finish()


def finish() -> int:
    if FAILED:
        print("SMOKE TEST FAILED: " + ", ".join(FAILED))
        return 1
    print("SMOKE TEST PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
