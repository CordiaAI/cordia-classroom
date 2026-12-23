"""Temporary, bounded PPTX-to-PDF conversion for the SmartNotes viewer."""

import os
from pathlib import Path
import subprocess
import threading
from tempfile import TemporaryDirectory

# LibreOffice takes a few hundred MB per conversion. With up to WORKER_THREADS requests at once on a 1 GB machine, an
# unbounded number of conversions could run the machine out of memory, so only this many run at once; the next one
# waits up to SLOT_WAIT_SECONDS and then gets the busy error (a 504 with a "try again" message).
RENDER_SLOTS = max(1, int(os.environ.get("PPTX_RENDER_SLOTS", "2")))
SLOT_WAIT_SECONDS = 30
_slots = threading.BoundedSemaphore(RENDER_SLOTS)


class PptxRenderError(RuntimeError):
    """Raised when a presentation cannot be rendered safely."""


class PptxRenderTimeout(PptxRenderError):
    """Raised when LibreOffice exceeds the conversion time limit."""


class PptxRenderBusy(PptxRenderTimeout):
    """Raised when every conversion slot stayed taken for SLOT_WAIT_SECONDS (handled like a timeout)."""


class PptxRenderUnavailable(PptxRenderError):
    """Raised when the LibreOffice executable is unavailable."""


def render_pptx_to_pdf(content_bytes: bytes, suffix: str = ".pptx") -> bytes:
    """Convert presentation bytes (.pptx, .ppt, .odp) to PDF bytes without persisting either file."""
    if not _slots.acquire(timeout=SLOT_WAIT_SECONDS):
        raise PptxRenderBusy("Slides are busy right now. Try again in a moment.")
    try:
        return _render(content_bytes, suffix)
    finally:
        _slots.release()


def _render(content_bytes: bytes, suffix: str) -> bytes:
    with TemporaryDirectory(prefix="autostudy-pptx-") as directory:
        workdir = Path(directory)
        source = workdir / f"presentation{suffix}"
        output = workdir / "presentation.pdf"
        source.write_bytes(content_bytes)

        profile_uri = (workdir / "libreoffice-profile").as_uri()
        args = [
            "soffice",
            "--headless",
            f"-env:UserInstallation={profile_uri}",
            "--convert-to",
            "pdf",
            "--outdir",
            str(workdir),
            str(source),
        ]

        try:
            result = subprocess.run(
                args,
                check=False,
                capture_output=True,
                timeout=90,  # large image-heavy decks on a cold, single-CPU machine
                shell=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise PptxRenderTimeout("PPTX rendering timed out") from exc
        except FileNotFoundError as exc:
            raise PptxRenderUnavailable("PPTX renderer is unavailable") from exc
        except OSError as exc:
            raise PptxRenderError("PPTX renderer could not start") from exc

        if result.returncode != 0:
            raise PptxRenderError("PPTX rendering failed")
        if not output.is_file():
            raise PptxRenderError("PPTX renderer produced no PDF")

        pdf_bytes = output.read_bytes()
        if not pdf_bytes.startswith(b"%PDF-"):
            raise PptxRenderError("PPTX renderer produced an invalid PDF")
        return pdf_bytes
