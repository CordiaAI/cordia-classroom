"""The real backend app (`main:app`, one uvicorn process like one Fly machine) with a fake database and a fake model,
for the k6 student-session load test (scripts/loadtest/student_session.js). Nothing here reaches the network or a
paid model. Built on tests/smoke_local_harness.py, with three changes for load:

  * many students: a token "load-<n>" signs in as the student "load-<n>" (the smoke harness knows one account);
  * distance to the database: every database round trip sleeps DB_RTT_MS first (default 20) and is counted on the request's end line (db_calls, db_ms);
  * a model that takes time: each Tutor model step sleeps MODEL_SECONDS (default 6).

Run:  python scripts/loadtest/local_stack.py   then, in another shell,  k6 run scripts/loadtest/student_session.js
Env:  PORT (8765), DB_RTT_MS, MODEL_SECONDS, LIGHT_SECONDS (background title calls, 1), THREADS (worker threads for sync routes; 0 = the app's own WORKER_THREADS). The API prints its end lines to stderr; tee them to a file to read
db_calls per path afterwards (scripts/loadtest/summarize_end_lines.py).
"""
import logging
import os
import sys
import time
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tests"))
sys.path.insert(0, str(ROOT / "backend"))

import smoke_local_harness as harness  # noqa: E402  (sets the env the backend needs before it is imported)

PORT = int(os.environ.get("PORT", "8765"))
DB_RTT = float(os.environ.get("DB_RTT_MS", "20")) / 1000
MODEL_SECONDS = float(os.environ.get("MODEL_SECONDS", "6"))
THREADS = int(os.environ.get("THREADS", "0"))  # 0 = the app's own setting (main.WORKER_THREADS)
TOKEN_PREFIX = "load-"


def student_of(authorization: str = "") -> str:
    from fastapi import HTTPException
    token = authorization.removeprefix("Bearer ").strip()
    if not token.startswith(TOKEN_PREFIX) or not token[len(TOKEN_PREFIX):].isdigit():
        raise HTTPException(status_code=401, detail="Invalid token")
    return token


def distant(db):
    """db, with every query's execute() taking DB_RTT longer and counted as a database round trip."""
    from services import request_watch
    table = db.table

    def far_table(name):
        query = table(name)
        execute = query.execute

        def far_execute():
            started = time.monotonic()
            time.sleep(DB_RTT)
            try:
                return execute()
            finally:
                request_watch.db_call(time.monotonic() - started)
        query.execute = far_execute
        return query
    db.table = far_table
    return db


LIGHT_SECONDS = float(os.environ.get("LIGHT_SECONDS", "1"))


def light_model():
    """A client for the small background calls (chat titles, status lines): each answers a short line after
    LIGHT_SECONDS. The smoke harness's client raises instead, and every failure then logs a full traceback, which under
    load costs more of the process than the work being measured."""
    from types import SimpleNamespace

    def create(**kwargs):
        time.sleep(LIGHT_SECONDS)
        message = SimpleNamespace(content="Study question", tool_calls=None)
        return SimpleNamespace(usage=None, choices=[SimpleNamespace(message=message, finish_reason="stop")])
    return SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)),
                           with_options=lambda **kw: light_model())


def with_threads(app, threads: int):
    """app, with anyio's worker-thread limit (the pool every sync route runs in) set to `threads` on the first request."""
    import anyio.to_thread
    done = []

    async def wrapped(scope, receive, send):
        if not done:
            anyio.to_thread.current_default_thread_limiter().total_tokens = threads
            done.append(True)
        await app(scope, receive, send)
    return wrapped


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    for noisy in ("httpx", "uvicorn.access"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    ports = iter([harness.free_port(), PORT])  # local_stack asks for the fake sign-in's port, then the API's
    harness.free_port = lambda: next(ports)
    if THREADS:
        import uvicorn
        config = uvicorn.Config
        patch.object(uvicorn, "Config", lambda app, **kw: config(with_threads(app, THREADS), **kw)).start()
    with harness.local_stack(chat_delay=MODEL_SECONDS) as env:
        distant(harness.harness_db[0])
        patches = []
        for name, module in list(sys.modules.items()):
            if module is None or name.split(".")[0] not in ("routers", "services", "access", "auth_utils"):
                continue
            if hasattr(module, "get_user_id") and (name.startswith("routers") or name == "access"):
                patches.append(patch.object(module, "get_user_id", side_effect=student_of))
        patches.append(patch("routers.chat.require", return_value={"used": 0}))  # plans and caps are not under test
        patches.append(patch("services.llm.get_openai_client", side_effect=light_model))
        patches.append(patch("services.request_watch._end_wanted", return_value=True))  # an end line for every request
        for p in patches:
            p.start()
        print(f"Load stack up at {env['API_URL']} (database round trip {DB_RTT * 1000:.0f} ms, model step "
              f"{MODEL_SECONDS:g} s, {THREADS or 'app default'} threads). Ctrl-C to stop.", flush=True)
        try:
            while True:
                time.sleep(3600)
        except KeyboardInterrupt:
            pass
        finally:
            for p in patches:
                p.stop()


if __name__ == "__main__":
    main()
