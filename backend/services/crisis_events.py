"""The time-bounded write for a crisis reply's database work (hotfix C2; moved out of routers/chat.py so the services and
routers that answer a crisis can share it without importing a router).

No router imports here, and no import of services.tutor_crisis: the caller passes the function that writes the event, so a
test (or a later change) that patches that function is what runs. A stalled database never delays the supportive reply."""
from __future__ import annotations

import contextvars
import logging
import threading
import time

logger = logging.getLogger(__name__)

# How long a crisis reply waits for its database writes before it is sent without them.
CRISIS_DB_WAIT_SECONDS = 2.0


def bounded(log, user_id: str, save=None, wait: float | None = None):
    """Log the crisis event (always, exactly once) with `log(user_id)` and run `save` (claim and save the turn), each in
    its own thread and waited on for at most `wait` seconds in all. A stalled database never delays the reply or turns it
    into an error: the caller sends the supportive text whatever came back (None when `save` did not finish)."""
    if wait is None:
        wait = CRISIS_DB_WAIT_SECONDS  # read at call time, so one constant governs every crisis surface
    out = {}

    def write_event():
        try:
            log(user_id)  # exactly once per fired turn, saved or not
        except Exception:
            logger.warning("Tutor crisis event not logged")

    def run_save():
        try:
            out["reply"] = save()
        except Exception as error:
            logger.warning("Tutor crisis reply returned unsaved (%s)", type(error).__name__)

    threads = [threading.Thread(target=contextvars.copy_context().run, args=(write_event,), name="crisis-log", daemon=True)]
    if save:
        threads.append(threading.Thread(target=contextvars.copy_context().run, args=(run_save,), name="crisis-save",
                                        daemon=True))
    for thread in threads:
        thread.start()
    give_up = time.monotonic() + wait
    for thread in threads:
        thread.join(max(0.0, give_up - time.monotonic()))
    if any(thread.is_alive() for thread in threads):
        logger.warning("Tutor crisis reply sent without waiting for a slow database write")
    return out.get("reply")
