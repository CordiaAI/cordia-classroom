"""V8d: the cleaned-up fallback title for old chats, no model. The script is backend/scripts/backfill_chat_fallback_titles.py
(the one on Fly); this runs it from the repo root:

    SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... .gate-venv/bin/python scripts/backfill_chat_fallback_titles.py            dry run
    ... scripts/backfill_chat_fallback_titles.py --examples-user <uuid>      the dry run, showing that account's own text
    ... scripts/backfill_chat_fallback_titles.py --apply                     writes the titles
"""
import runpy
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))
sys.argv[0] = str(BACKEND / "scripts" / "backfill_chat_fallback_titles.py")
runpy.run_path(sys.argv[0], run_name="__main__")
