"""Local stand-ins for the Tutor smoke test (scripts/smoke_tutor.py): the real backend app (`main:app`, served by
uvicorn on a free port) with the database in memory, sign-in faked and the model mocked, plus a tiny fake Supabase
sign-in endpoint. Nothing here reaches the network or a paid model.

Run by hand:  python tests/smoke_local_harness.py   (prints the env to point smoke_tutor.py at, then waits)
Used by tests/test_smoke_tutor.py.
"""
import json
import os
import socket
import sys
import threading
import time
from datetime import datetime, timezone
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))
os.environ.setdefault("SUPABASE_URL", "http://localhost")
os.environ.setdefault("SUPABASE_KEY", "test")

FAKE_TOKEN = "fake-access-token-for-local-smoke"  # not a credential: only the local stand-ins accept it
EMAIL = "smoke@example.test"
PASSWORD = "local-test-value"


# Seconds the mocked model / status call sleep; tests change these while a stack is up.
DELAY = {"chat": 0.0, "status": 0.0, "crisis": 0.0, "db_write": 0.0}
harness_db = [None]  # the in-memory database of the stack that is up
CALLS = {"model": 0}  # model calls the mocked Tutor made


class MissingColumn(Exception):
    """What postgrest-py raises when Postgres answers 42703 (the column is not in the table)."""


def _stalling_db(missing_columns=None):
    """A FakeDB whose writes sleep DELAY["db_write"] seconds (a stalled database). missing_columns={"study_guides":
    {"updated_at"}} makes a select or order on that column fail at execute() like production's 42703 (H3)."""
    from fake_supabase import FakeDB

    class StallDB(FakeDB):
        def table(self, name):
            query = super().table(name)
            if name == "usage_events":
                # Postgres stamps a row with now(); FakeDB stamps yesterday. The count of the last 25 minutes needs now.
                real_insert = query.insert

                def insert(payload, **kwargs):
                    stamp = datetime.now(timezone.utc).isoformat()
                    rows = payload if isinstance(payload, list) else [payload]
                    return real_insert([{"created_at": stamp, **row} for row in rows] if isinstance(payload, list)
                                       else {"created_at": stamp, **payload}, **kwargs)
                query.insert = insert
            real = query.execute
            absent = (missing_columns or {}).get(name, set())

            def execute():
                used = {query._order[0]} if query._order else set()
                used |= set(query.columns or ())
                if used & absent:
                    raise MissingColumn(f"{{'code': '42703', 'message': 'column {name}.{sorted(used & absent)[0]} does not exist'}}")
                if DELAY["db_write"] and query.op in ("insert", "update", "upsert", "delete"):
                    time.sleep(DELAY["db_write"])
                return real()
            query.execute = execute
            return query
    return StallDB()


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class _FakeSupabase(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
        if self.path.startswith("/auth/v1/token") and body.get("email") == EMAIL and body.get("password") == PASSWORD:
            payload, status = {"access_token": FAKE_TOKEN, "token_type": "bearer", "user": {"id": "smoke-user"}}, 200
        else:
            payload, status = {"error": "invalid_grant"}, 400
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def refresh():
    import schemas
    schemas.ChatRequest.model_rebuild(force=True)


def raise_question_limit(limit: int = 20_000):
    """Stands in for L1 (the /chat question limit raised to 20,000 characters, on its own branch): the local app gets
    the new limit so the smoke's long-message steps can be tested before L1 is merged. Returns an undo function."""
    import schemas
    field = schemas.ChatRequest.model_fields["question"]
    old = list(field.metadata)
    field.metadata = [type(m)(limit) if type(m).__name__ == "MaxLen" else m for m in old]
    refresh()

    def undo():
        schemas.ChatRequest.model_fields["question"].metadata = old
        refresh()
    return undo


@contextmanager
def local_stack(chat_delay: float = 0.0, status_delay: float = 0.0, crisis_delay: float = 0.0,
                crisis_screen_off: bool = False, crisis_slow_once: bool = False, seed_chats: int = 0,
                db_write_stall: float = 0.0, limit_reached: bool = False, normal_reply: str = "ready.",
                server_smoke_user: bool = True, screen_errors: int = 0, screen_raises: bool = False,
                seed_classes: int = 0, missing_columns: dict | None = None):
    """Yields the env for smoke_tutor.py. chat_delay makes the mocked model hang that long (a hung /chat).
    L1b: server_smoke_user=False is a server that does not know the smoke account (or predates the route): step j gets a
    404. screen_errors seeds that many crisis-screen failures a minute ago; screen_raises makes the real screen raise."""
    import uvicorn
    undo_limit = raise_question_limit()  # before main is imported: the routes are built with it
    import rate_limit
    rate_limit.limiter.reset()  # many stacks in one test process share one address; the per-address limit is not under test
    import main

    import fake_supabase
    added_id_table = "tutor_sessions" not in fake_supabase.ID_TABLES
    fake_supabase.ID_TABLES.add("tutor_sessions")  # the session row needs an id, as in Postgres
    had_defaults = fake_supabase.DEFAULTS.get("tutor_sessions")
    fake_supabase.DEFAULTS["tutor_sessions"] = {"status": "idle", "conversation_version": 0, "messages": [], "live_chat_id": None}
    had_chat_defaults = fake_supabase.DEFAULTS.get("tutor_chats")  # the saved-chats migration's columns
    fake_supabase.DEFAULTS["tutor_chats"] = {"deleted_at": None, "class_id": None, "renamed": False}
    db = _stalling_db(missing_columns)
    harness_db[0] = db

    def user_of(authorization: str = "") -> str:
        from fastapi import HTTPException
        if authorization != f"Bearer {FAKE_TOKEN}":
            raise HTTPException(status_code=401, detail="Invalid token")
        return "smoke-user"

    DELAY["chat"], DELAY["status"], DELAY["crisis"] = chat_delay, status_delay, crisis_delay
    DELAY["crisis_once"] = crisis_slow_once  # only the first crisis reply is slow (a cold start)
    for n in range(seed_chats):  # chats the account already had: a run must leave them alone
        db.table("tutor_chats").insert({"user_id": "smoke-user", "title": f"Earlier chat {n}", "messages": []}).execute()
    from datetime import datetime, timedelta, timezone
    for n in range(screen_errors):  # crisis-screen failures in the last 25 minutes (the rows services.tutor_crisis writes)
        db.table("usage_events").insert({"user_id": None, "feature": "tutor_crisis_screen_error", "model": "none",
                                         "created_at": (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()}).execute()
    for n in range(seed_classes):  # classes the account already had: step k picks the first and must not delete it
        db.table("folders").insert({"user_id": "smoke-user", "name": f"Earlier class {n}"}).execute()
    DELAY["db_write"] = db_write_stall  # after seeding
    CALLS["model"] = 0
    from services import tutor_crisis
    real_log = tutor_crisis.log_crisis_reply

    def slow_crisis_log(user_id):
        wait = DELAY["crisis"]  # stands in for a model call's time on the crisis path
        if DELAY["crisis_once"]:
            DELAY["crisis"] = 0.0
        time.sleep(wait)
        real_log(user_id)

    def slow_answer(*args, **kwargs):
        from services import tutor_status
        CALLS["model"] += 1
        tutor_status.note_step("Reading your question")
        time.sleep(DELAY["chat"])
        return normal_reply

    def slow_step(system, messages, tools, last=False):
        # TU2: the web Tutor's turns are the agent loop (services/tutor_agent), so the mocked model is its step (the same
        # call counting, step note and hang as slow_answer, which still stands in for the sessionless path).
        from services.llm_calls import AgentStep
        return AgentStep(slow_answer(), [])

    def slow_status(*args, **kwargs):
        time.sleep(DELAY["status"])
        return ["Reading the question"]

    patches = []
    for name, module in list(sys.modules.items()):
        if module is None or not name.split(".")[0] in ("routers", "services", "database", "main", "access", "auth_utils"):
            continue
        if hasattr(module, "get_supabase"):
            patches.append(patch.object(module, "get_supabase", return_value=db))
        if hasattr(module, "get_user_id") and (name.startswith("routers") or name == "access"):
            patches.append(patch.object(module, "get_user_id", side_effect=user_of))
    from routers import chat
    from services import tutor_agent
    from services.entitlements import LimitReached
    patches += [
        patch.object(chat, "answer_question", side_effect=slow_answer),
        patch.object(tutor_agent, "model_step", side_effect=slow_step),
        patch.object(tutor_crisis, "log_crisis_reply", side_effect=slow_crisis_log),
        patch.object(chat, "require", **({"side_effect": LimitReached("tutor", 10, 10, "free")} if limit_reached
                                         else {"return_value": {"used": 0}})),
        patch.object(chat, "record"),
        patch.object(chat, "learning_guidance", return_value=""),
        patch("services.tutor_status.status_lines", side_effect=slow_status),
        patch("services.llm.get_openai_client", side_effect=RuntimeError("no model in the local stack")),
        patch("services.student_memory.learn_from_tutor"),  # a background model call in production
    ]
    patches.append(patch("routers.tutor.smoke_user_id", return_value="smoke-user" if server_smoke_user else ""))
    if screen_raises:  # the screen itself fails (it fails open: the message goes on unscreened)
        patches.append(patch.object(tutor_crisis, "is_crisis", side_effect=RuntimeError("the screen broke")))
    if crisis_screen_off:  # a broken screen: the crisis message reaches the (mocked) model
        patches.append(patch.object(tutor_crisis, "screens", return_value=False))
    for p in patches:
        p.start()

    fake_port, api_port = free_port(), free_port()
    fake = HTTPServer(("127.0.0.1", fake_port), _FakeSupabase)
    threading.Thread(target=fake.serve_forever, daemon=True).start()
    server = uvicorn.Server(uvicorn.Config(main.app, host="127.0.0.1", port=api_port, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    for _ in range(100):
        if server.started:
            break
        time.sleep(0.1)
    try:
        yield {
            "API_URL": f"http://127.0.0.1:{api_port}",
            "SUPABASE_URL": f"http://127.0.0.1:{fake_port}",
            "SUPABASE_ANON_KEY": "local-anon-value",
            "CORDIA_SMOKE_EMAIL": EMAIL,
            "CORDIA_SMOKE_PASSWORD": PASSWORD,
            "CORDIA_SMOKE_USER_ID": "smoke-user",
        }
    finally:
        for thread in threading.enumerate():  # a crisis write still running must not land in the next stack's database
            if thread.name in ("crisis-log", "crisis-save", "crisis-screen-error"):
                thread.join(10)
        server.should_exit = True
        thread.join(10)
        fake.shutdown()
        fake.server_close()
        for p in patches:
            p.stop()
        undo_limit()
        if had_chat_defaults is None:
            fake_supabase.DEFAULTS.pop("tutor_chats", None)
        else:
            fake_supabase.DEFAULTS["tutor_chats"] = had_chat_defaults
        if had_defaults is None:
            fake_supabase.DEFAULTS.pop("tutor_sessions", None)
        else:
            fake_supabase.DEFAULTS["tutor_sessions"] = had_defaults
        if added_id_table:
            fake_supabase.ID_TABLES.discard("tutor_sessions")
        DELAY["db_write"] = 0.0


SMOKE_ENV_NAMES = ("API_URL", "SUPABASE_URL", "SUPABASE_ANON_KEY", "CORDIA_SMOKE_EMAIL", "CORDIA_SMOKE_PASSWORD", "CORDIA_SMOKE_USER_ID")


if __name__ == "__main__":
    with local_stack():
        # Names only, never values. The local stand-in sign-in is the PASSWORD constant above in this file.
        print("Local stack is up. Point scripts/smoke_tutor.py at it with these environment variables:", flush=True)
        # A fixed list (not read from env), so no secret value can reach the output.
        print("\n".join(SMOKE_ENV_NAMES), flush=True)
        time.sleep(3600)
