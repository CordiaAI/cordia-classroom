"""V8d: backend/scripts/backfill_chat_fallback_titles.py. No model anywhere; a fake table."""
import contextlib
import copy
import io
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "backend" / "scripts"))
sys.path.insert(0, str(ROOT / "tests"))

from fake_supabase import FakeDB, Query  # noqa: E402
import backfill_chat_fallback_titles as script  # noqa: E402

SMOKE, BEN = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
SECRET = "MY-PRIVATE-DIAGNOSIS"


class GtQuery(Query):
    def gt(self, key, value):
        self.filters.append(lambda r: r.get(key) is not None and str(r.get(key)) > str(value))
        return self


class DB(FakeDB):
    def table(self, name):
        return GtQuery(self, name)


RAW = object()


def chat(n, user, first, title=RAW, **extra):
    return {"id": f"a0000000-0000-4000-8000-{n:012d}", "user_id": user, "title": first if title is RAW else title, "renamed": False,
            "deleted_at": None, "messages": [{"role": "user", "text": first}, {"role": "ai", "text": "ok"}], **extra}


class Backfill(unittest.TestCase):
    def setUp(self):
        self.db = DB()
        self.db.rows("tutor_chats").extend([
            chat(1, SMOKE, "whars the weather today"),                 # raw title
            chat(2, BEN, f"how are you today my good friend ok {SECRET}", title=""),           # no title (empty)
            chat(3, BEN, "dont know", title=None),                     # no title (null)
            chat(4, BEN, "whats up", title="My notes", renamed=True),  # renamed
            chat(5, BEN, "explain osmosis", title="Check-in"),         # Check-in
            chat(6, BEN, "i want to die"),                             # crisis
            chat(7, BEN, "explain mitosis", title="Mitosis stages"),   # a real title
            chat(8, BEN, "What is a tort?"),                           # fallback equals the raw title: unchanged
            chat(9, BEN, "gone", deleted_at="2026-11-01T00:00:00+00:00"),
        ])

    def run_script(self, *args, env=None):
        out = io.StringIO()
        with patch.dict(os.environ, {"CORDIA_SMOKE_USER_ID": SMOKE, **(env or {})}), contextlib.redirect_stdout(out):
            code = script.main(list(args), db=self.db)
        return code, out.getvalue()

    def title(self, n):
        return next(r for r in self.db.rows("tutor_chats") if r["id"].endswith(f"{n:012d}"))["title"]

    def test_dry_run_counts_and_writes_nothing(self):
        before = copy.deepcopy(self.db.rows("tutor_chats"))
        code, out = self.run_script()
        self.assertEqual(code, 0)
        self.assertEqual(self.db.rows("tutor_chats"), before)
        self.assertIn("DRY RUN", out)
        self.assertIn("Would change (or changed): 3", out)
        for line in ("no title: 2", "title is the raw first message: 1", "skipped: crisis: 1", "skipped: renamed by the student: 1",
                     "skipped: already Check-in: 1", "unchanged: the fallback equals the current title: 1", "left alone: has a real title: 1"):
            self.assertIn(line, out)

    def test_apply_writes_only_the_candidates_and_only_the_title(self):
        before = copy.deepcopy(self.db.rows("tutor_chats"))
        self.run_script("--apply")
        self.assertEqual(self.title(1), "What's the weather today?")
        self.assertTrue(self.title(2).startswith("How are you"))
        self.assertEqual(self.title(3), "Don't know")
        for n, was in ((4, "My notes"), (5, "Check-in"), (6, "i want to die"), (7, "Mitosis stages"), (8, "What is a tort?")):
            self.assertEqual(self.title(n), was)
        for old, new in zip(before, self.db.rows("tutor_chats")):
            self.assertEqual({k: v for k, v in old.items() if k != "title"}, {k: v for k, v in new.items() if k != "title"})
        self.assertEqual(next(r for r in self.db.rows("tutor_chats") if r["id"].endswith("9".zfill(12)))["title"], "gone")

    def test_a_second_run_changes_nothing(self):
        self.run_script("--apply")
        _, out = self.run_script("--apply")
        self.assertIn("Would change (or changed): 0", out)
        self.assertIn("Written 0", out)

    def test_the_race_guard_never_overwrites_a_title_set_since_the_read(self):
        stale = copy.deepcopy(next(r for r in self.db.rows("tutor_chats") if r["id"].endswith("1".zfill(12))))
        next(r for r in self.db.rows("tutor_chats") if r["id"].endswith("1".zfill(12)))["title"] = "Student's new title"
        self.assertFalse(script.write(self.db, stale, "What's the weather today?"))
        self.assertEqual(self.title(1), "Student's new title")
        renamed = copy.deepcopy(stale)
        row = next(r for r in self.db.rows("tutor_chats") if r["id"].endswith("1".zfill(12)))
        row.update({"title": stale["title"], "renamed": True})
        self.assertFalse(script.write(self.db, renamed, "x"))

    def test_examples_hide_other_students_text_and_ids_are_prefixes(self):
        _, out = self.run_script()
        self.assertIn("'whars the weather today'", out)          # the smoke account's own
        self.assertNotIn(SECRET.lower(), out.lower())
        self.assertNotIn("private", out.lower())
        self.assertIn("[", out)
        self.assertNotIn(BEN, out)
        self.assertNotIn(self.db.rows("tutor_chats")[0]["id"], out)
        _, shown = self.run_script("--examples-user", BEN, env={"CORDIA_SMOKE_USER_ID": ""})
        self.assertIn("(no title)", shown)
        self.assertNotIn("@", out)

    def test_at_most_ten_examples(self):
        for n in range(20, 40):
            self.db.rows("tutor_chats").append(chat(n, BEN, f"whats number {n}"))
        _, out = self.run_script()
        self.assertEqual(sum(1 for line in out.splitlines() if line.startswith("  a0")), 10)


if __name__ == "__main__":
    unittest.main()
