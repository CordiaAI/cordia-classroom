"""V8: scripts/backfill_chat_titles.py names old chats. Dry run by default (counts and the cost estimate, calls and
writes nothing), --apply to run, batched, resumable, counts only in what it prints. The model is mocked: a builder
never runs it for real."""
import contextlib
import io
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "backend" / "scripts"))
sys.path.insert(0, str(ROOT / "tests"))

from fake_supabase import FakeDB, Query  # noqa: E402
import backfill_chat_titles as script  # noqa: E402
from services import chat_titles, models  # noqa: E402

ANA, BEN = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
SECRET = "MY-PRIVATE-DIAGNOSIS-TEXT"


class GtQuery(Query):
    def gt(self, key, value):
        self.filters.append(lambda r: r.get(key) is not None and str(r.get(key)) > str(value))
        return self


class DB(FakeDB):
    def table(self, name):
        return GtQuery(self, name)


def chat(n, user, first, answer="Here is how it works.", **extra):
    return {"id": f"a0000000-0000-4000-8000-{n:012d}", "user_id": user, "title": first[:80], "renamed": False, "deleted_at": None,
            "messages": [{"role": "user", "text": first}, {"role": "ai", "text": answer}], **extra}


class Backfill(unittest.TestCase):
    def setUp(self):
        self.db = DB()
        self.db.rows("tutor_chats").extend([
            chat(1, ANA, "Explain the Krebs cycle"),
            chat(2, ANA, "hey"),                                              # greeting only: no subject
            chat(3, ANA, "Explain osmosis", title="My osmosis notes", renamed=True),   # the student's own name
            chat(4, BEN, "What is consideration in contract law?"),
            chat(5, ANA, "Explain mitosis", title="Mitosis stages"),          # already has a title that is not the first message
            chat(6, ANA, "Explain the commerce clause", deleted_at="2026-11-01T00:00:00+00:00"),
            chat(7, ANA, "Explain the live one"),                             # the Tutor's live chat
            chat(8, BEN, f"i want to die {SECRET}"),                          # crisis: neutral title, no call
        ])
        self.db.rows("tutor_sessions").append({"id": "s1", "user_id": ANA, "live_chat_id": chat(7, ANA, "x")["id"]})
        self.calls, self.checks = [], []

        def fake(client, feature, **kwargs):
            if feature == chat_titles.CHECK_FEATURE:  # the accuracy check: accepts the title
                self.checks.append(kwargs)
                return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps({"reason": "ok", **{flag: False for flag in chat_titles.CHECK_FLAGS}})),
                                                                finish_reason="stop", stop_reason="end_turn")],
                                       usage=SimpleNamespace(prompt_tokens=1, completion_tokens=1))
            content = kwargs["messages"][1]["content"]
            self.calls.append(content)
            asked = content.split("\n")[1].strip("?. ")  # a title made of the last two words of the question: grounded
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps({"title": " ".join(asked.split()[-2:])})))],
                                   usage=SimpleNamespace(prompt_tokens=1, completion_tokens=1))

        for p in (patch("database.get_supabase", side_effect=lambda: self.db), patch("services.llm_calls.chat", fake),
                  patch("services.llm.get_openai_client", return_value=object()),
                  patch.object(models, "ANTHROPIC", True), patch.object(models, "LIGHT_MODEL", "claude-haiku-5-5"),
                  patch("backfill_chat_titles.time.sleep")):
            p.start()
            self.addCleanup(p.stop)

    def run_script(self, *argv):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = script.main(list(argv))
        return code, out.getvalue()

    def title(self, n):
        return next(r["title"] for r in self.db.rows("tutor_chats") if r["id"].endswith(f"{n:012d}"))

    def test_the_default_is_a_dry_run_that_calls_and_writes_nothing(self):
        before = [dict(r) for r in self.db.rows("tutor_chats")]
        code, out = self.run_script()
        self.assertEqual(code, 0)
        self.assertEqual(self.calls, [])
        self.assertEqual(self.db.rows("tutor_chats"), before)
        self.assertIn("Dry run: nothing was called and nothing was written", out)
        self.assertIn("to name with the model: 2", out)
        self.assertIn("crisis chats given the neutral title, no call: 1", out)
        self.assertRegex(out, r"Estimated cost to name them: about \$0\.\d\d for 2 chats, at most 4 calls: 2 title calls")
        self.assertIn("at most 2 accuracy checks (1100 in and 100 out each)", out)
        self.assertEqual(self.checks, [])
        self.assertNotIn(SECRET, out)

    def test_apply_names_the_old_chats_and_leaves_the_rest(self):
        code, out = self.run_script("--apply")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.title(1), "Krebs cycle")
        self.assertEqual(self.title(4), "Contract law")
        self.assertEqual(self.title(8), chat_titles.NEUTRAL_TITLE)
        self.assertEqual(self.title(2), "hey", "a greeting has no subject yet")
        self.assertEqual(self.title(3), "My osmosis notes", "the student's own name wins")
        self.assertEqual(self.title(5), "Mitosis stages")
        self.assertEqual(self.title(6), "Explain the commerce clause", "deleted chats are left")
        self.assertEqual(self.title(7), "Explain the live one", "the live chat is left to the normal path")
        self.assertEqual(len(self.calls), 2, "the crisis chat and the greeting cost no call")
        self.assertEqual(len(self.checks), 2, "one accuracy check per title that passed the clean checks and the guard")
        self.assertIn("Named 3", out)

    def test_it_prints_counts_and_ids_only_never_chat_text(self):
        _, out = self.run_script("--apply")
        for text in ("Krebs", "osmosis", "consideration", SECRET, "Krebs cycle", "contract law"):
            self.assertNotIn(text, out)

    def test_a_second_run_has_nothing_left_to_name(self):
        self.run_script("--apply")
        calls = len(self.calls)
        code, out = self.run_script("--apply")
        self.assertEqual(code, 0)
        self.assertEqual(len(self.calls), calls)
        self.assertIn("Named 0", out)

    def test_limit_and_after_make_it_resumable(self):
        _, out = self.run_script("--apply", "--limit", "1")
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.title(1), "Krebs cycle")
        self.assertEqual(self.title(4), "What is consideration in contract law?")
        cursor = next(line.split("--after ")[1] for line in out.splitlines() if "--after" in line)
        self.run_script("--apply", "--after", cursor)
        self.assertEqual(self.title(4), "Contract law")

    def test_a_rename_that_lands_during_the_run_is_kept(self):
        real = chat_titles.write_title

        def renamed_first(user_id, chat_id, stored, title):
            if chat_id.endswith(f"{1:012d}"):
                row = next(r for r in self.db.rows("tutor_chats") if r["id"] == chat_id)
                row.update({"title": "Typed by the student", "renamed": True})
            return real(user_id, chat_id, stored, title)

        with patch("services.chat_titles.write_title", renamed_first):
            _, out = self.run_script("--apply")
        self.assertEqual(self.title(1), "Typed by the student")
        self.assertIn("lost to a rename or another write 1", out)

    def test_a_light_tier_that_is_not_haiku_stops_before_any_call(self):
        with patch.object(models, "LIGHT_MODEL", "gpt-4o-mini"):
            code, out = self.run_script("--apply")
        self.assertEqual(code, 2)
        self.assertEqual(self.calls, [])

    def test_it_gives_up_when_the_model_keeps_failing(self):
        self.db.rows("tutor_chats").extend(chat(100 + n, ANA, f"Explain topic number {n}") for n in range(30))
        with patch("services.chat_titles.make_title_status", return_value=(None, chat_titles.ERROR)) as made:
            code, out = self.run_script("--apply")
        self.assertEqual(code, 3)
        self.assertEqual(made.call_count, script.GIVE_UP_AFTER)
        self.assertIn("--after", out)

    def test_legitimate_none_answers_never_count_toward_giving_up(self):
        self.db.rows("tutor_chats").extend(chat(100 + n, ANA, f"Explain topic number {n}") for n in range(30))
        with patch("services.chat_titles.make_title_status", return_value=(None, chat_titles.NONE)) as made:
            code, out = self.run_script("--apply")
        self.assertEqual(code, 0, out)
        self.assertEqual(made.call_count, 33)

    def test_the_estimate_matches_the_prices_in_the_eval_script(self):
        source = (ROOT / "scripts" / "eval_tutor_tools.py").read_text()
        self.assertIn(f"PRICE_IN, PRICE_OUT = {script.PRICE_IN:.2f}, {script.PRICE_OUT:.2f}", source)
        self.assertAlmostEqual(script.cost(1), 0.00032, places=5)  # title call 0.00016 + accuracy check 0.00016
        evals = (ROOT / "scripts" / "eval_chat_titles.py").read_text()
        self.assertIn(f"CALL_TOKENS = ({script.TOKENS_IN}, {script.TOKENS_OUT})", evals)
        self.assertIn(f"CHECK_TOKENS = ({script.CHECK_IN}, {script.CHECK_OUT})", evals)


if __name__ == "__main__":
    unittest.main()
