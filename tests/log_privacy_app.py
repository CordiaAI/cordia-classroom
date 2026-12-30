"""The real app plus a few routes that fail in the ways real ones do, for tests/test_log_privacy.py. Synthetic data only."""
import asyncio
import gc
import logging
import os
import sys
import threading
import warnings

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "backend"))

from fastapi import HTTPException  # noqa: E402
from fastapi.responses import StreamingResponse  # noqa: E402
from postgrest.exceptions import APIError  # noqa: E402

import main  # noqa: E402
from database import get_supabase  # noqa: E402

app = main.app
log = logging.getLogger("synthetic")


@app.get("/_log/{name}/ok")
def ok(name: str, q: str = ""):
    get_supabase().table("guides").select("*").eq("title", name).ilike("body", f"%{q}%").execute()
    return {"ok": True}


@app.post("/_log/{name}/raise")
def fail(name: str, body: dict):
    try:
        raise ValueError(f"could not read {body['note']}")
    except ValueError as error:
        raise RuntimeError(f"guide {name} failed") from error


@app.post("/_log/{name}/database")
def database_error(name: str, body: dict):
    raise APIError({"code": "23505", "message": "duplicate key", "details": f"Key (note)=({body['note']}) exists", "hint": name})


@app.post("/_log/{name}/handled")
def handled(name: str, body: dict):
    note = body["note"]
    try:
        raise KeyError(note)
    except KeyError as error:
        log.warning("handled: %s", error)
        log.warning("handled with a traceback", exc_info=True)
    log.warning("two values, one place: %s", note, name)  # logging prints the raw arguments when a line can't be formatted
    log.info("ids %s and %s from %s", body["id"], body["email"], body["address"])
    warnings.warn(f"odd value {note}")
    threading.Thread(target=lambda: int(note)).start()
    raise HTTPException(status_code=409, detail=note)


@app.post("/_log/{name}/task")
async def lost_task(name: str):
    async def lost():
        raise ValueError(name)
    asyncio.create_task(lost())
    await asyncio.sleep(0.05)
    gc.collect()
    return {"ok": True}


@app.get("/_log/{name}/stream")
def stream(name: str):
    def words():
        yield "first"
        raise RuntimeError(f"stream of {name} broke")
    return StreamingResponse(words())
