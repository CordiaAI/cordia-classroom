"""SCALE1 B: the worker pool sync routes run in is WORKER_THREADS big (backend/main.py), and slide rendering runs at
most PPTX_RENDER_SLOTS LibreOffice conversions at once (backend/services/pptx_rendering.py)."""
import os
import subprocess
import sys
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(__file__)), "backend"))
os.environ.setdefault("SUPABASE_URL", "http://localhost")
os.environ.setdefault("SUPABASE_KEY", "test")

import anyio.to_thread
from fastapi.testclient import TestClient

import main
from services import pptx_rendering


@main.app.get("/_capacity/pool")
async def _pool():  # async: the limiter belongs to the event loop
    return {"total": anyio.to_thread.current_default_thread_limiter().total_tokens}


class WorkerPoolTests(unittest.TestCase):
    def test_the_pool_is_sized_at_startup(self):
        with patch("services.request_watch.start"), TestClient(main.app) as client:  # runs the startup handlers
            self.assertEqual(client.get("/_capacity/pool").json()["total"], main.WORKER_THREADS)
        self.assertGreater(main.WORKER_THREADS, 40)

    def test_the_default_is_200(self):
        if "WORKER_THREADS" not in os.environ:
            self.assertEqual(main.WORKER_THREADS, 200)


def fake_soffice(release=None, started=None):
    def run(args, **kwargs):
        if started:
            started.set()
        if release:
            release.wait(5)
        (Path(args[args.index("--outdir") + 1]) / "presentation.pdf").write_bytes(b"%PDF-1.7")
        return subprocess.CompletedProcess(args, 0, b"", b"")
    return run


class RenderSlotTests(unittest.TestCase):
    def setUp(self):
        slots = patch.object(pptx_rendering, "_slots", threading.BoundedSemaphore(1))
        wait = patch.object(pptx_rendering, "SLOT_WAIT_SECONDS", 0.2)
        slots.start(), wait.start()
        self.addCleanup(slots.stop), self.addCleanup(wait.stop)

    def test_a_conversion_waits_for_a_free_slot_then_reports_busy(self):
        release, started = threading.Event(), threading.Event()
        with patch("services.pptx_rendering.subprocess.run", side_effect=fake_soffice(release, started)):
            first = threading.Thread(target=pptx_rendering.render_pptx_to_pdf, args=(b"PK deck",))
            first.start()
            started.wait(5)
            with self.assertRaises(pptx_rendering.PptxRenderBusy) as busy:
                pptx_rendering.render_pptx_to_pdf(b"PK deck")
            release.set()
            first.join(5)
        self.assertIsInstance(busy.exception, pptx_rendering.PptxRenderTimeout)  # every caller already answers this
        self.assertIn("Try again", str(busy.exception))

    def test_a_failed_conversion_gives_its_slot_back(self):
        with patch("services.pptx_rendering.subprocess.run", side_effect=subprocess.TimeoutExpired("soffice", 90)):
            with self.assertRaises(pptx_rendering.PptxRenderTimeout):
                pptx_rendering.render_pptx_to_pdf(b"PK deck")
        with patch("services.pptx_rendering.subprocess.run", side_effect=fake_soffice()):
            self.assertEqual(pptx_rendering.render_pptx_to_pdf(b"PK deck"), b"%PDF-1.7")


if __name__ == "__main__":
    unittest.main()
