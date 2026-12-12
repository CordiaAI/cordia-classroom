"""Name the old chats (V8). The script is backend/scripts/backfill_chat_titles.py, which is the one that is
on Fly (the image holds backend/ only); this is the same thing from the repo root:

    .gate-venv/bin/python scripts/backfill_chat_titles.py            dry run: counts and the cost estimate, calls nothing
    .gate-venv/bin/python scripts/backfill_chat_titles.py --apply    names the chats

It is run by the owner, not by a builder: --apply calls the paid model and writes production rows. See the
script's own docstring for --limit, --after and what it will and won't touch.
"""
import runpy
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))
sys.argv[0] = str(BACKEND / "scripts" / "backfill_chat_titles.py")
runpy.run_path(sys.argv[0], run_name="__main__")
