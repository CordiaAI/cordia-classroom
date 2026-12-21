"""The month's AI budget (services/ai_budget.py): past the cap every model call is a light one, past the stop line a 402
before any model runs, and nothing about it (over the cap, paused, unreadable) ever touches the crisis check or reply."""
import os
import sys
import threading
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

from main import app  # noqa: E402
from rate_limit import limiter  # noqa: E402
from services import ai_budget, entitlements, generation_jobs, llm_calls, models, tutor_crisis  # noqa: E402
from test_tutor_crisis_hotfix import AUTH, ENTRIES, ME, MUST_BLOCK, _db  # noqa: E402
from test_tutor_speak import SESSION, audio_ok, elevenlabs, supabase_with  # noqa: E402

CAPS = {"free": (0.50, 1.00), "trial": (1.00, 2.00), "pro": (2.50, 4.25), "weapon": (5.00, 9.00)}


class Ledger:
    """The migration's functions with its rules: one lock, the total so far plus everything held."""

    def __init__(self, spent=0, broken=None):
        self.spent, self.held, self.calls, self.lock, self.broken = spent, {}, [], threading.Lock(), broken

    def rpc(self, name, params):
        with self.lock:
            self.calls.append(name)
            if self.broken:
                raise self.broken
            if name == "ai_budget_finish":
                self.held.pop(params["p_key"], None)
                return self._answer(None)
            cap, stop = (int(usd * 1_000_000) for usd in CAPS[params["p_tier"]])
            if name == "ai_budget_status":
                return self._answer("stop" if self.spent >= stop else "saver" if self.spent >= cap else "full")
            used = self.spent + sum(self.held.values())
            mode = "full" if used + params["p_full"] <= cap else "saver" if used + params["p_saver"] <= stop else "stop"
            if mode != "stop":
                self.held[params["p_key"]] = params["p_full"] if mode == "full" else params["p_saver"]
            return self._answer({"mode": mode})

    @staticmethod
    def _answer(data):
        return MagicMock(execute=lambda: MagicMock(data=data))


def missing_function():
    error = RuntimeError("Could not find the function public.ai_budget_start")
    error.code = "PGRST202"
    return error


class BudgetCase(unittest.TestCase):
    def setUp(self):
        self.reset()
        self.addCleanup(self.reset)
        self.addCleanup(patch.stopall)
        patch.object(entitlements, "_unlimited_ids", return_value=set()).start()
        patch.object(entitlements, "_used", return_value=0).start()
        self.subscribe("classroom_pro")

    @staticmethod
    def reset():
        ai_budget._status.clear()
        ai_budget._missing_until = 0.0
        models.current_user_id.set(None)

    def subscribe(self, plan, status="active"):
        row = {"plan": plan, "status": status, "source": "stripe", "stripe_subscription_id": "s"}
        patch.object(entitlements, "subscription_row", return_value=row).start()

    def ledger(self, usd=0.0, broken=None):
        made = Ledger(int(usd * 1_000_000), broken)
        patch("database.get_supabase", return_value=made).start()
        return made


class CapMath(BudgetCase):
    def test_each_plan_changes_mode_at_its_own_cap_and_stop(self):
        for tier, (cap, stop) in CAPS.items():
            for spent, expected in ((0, "full"), (cap - 0.01, "full"), (cap, "saver"), (stop - 0.01, "saver"), (stop, "stop")):
                self.ledger(spent)
                with self.subTest(tier=tier, spent=spent), ai_budget.scope():
                    try:
                        mode = ai_budget.start(ME, tier, "tutor")
                    except entitlements.BudgetReached:
                        mode = "stop"
                    self.assertEqual(mode, expected)

    def test_a_trial_gets_the_trial_budget(self):
        self.assertEqual(ai_budget.budget_tier({"status": "trialing"}, "weapon"), "trial")
        self.assertEqual(ai_budget.budget_tier({"status": "active"}, "pro"), "pro")
        self.assertEqual(ai_budget.budget_tier(None, "free"), "free")

    def test_requests_at_the_same_moment_cannot_all_start_under_the_last_cent(self):
        ledger = self.ledger(2.40)  # 10 cents under the Pro cap: room for one 6 cent guide
        modes, gate = [], threading.Barrier(12)

        def build():
            with ai_budget.scope():
                gate.wait()
                modes.append(ai_budget.start(ME, "pro", "guide"))
                gate.wait()  # all still running

        threads = [threading.Thread(target=build) for _ in range(12)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual(sorted(modes), ["full"] + ["saver"] * 11)
        self.assertEqual(ledger.held, {}, "every hold is given back")

    def test_a_long_source_holds_more(self):
        self.assertGreater(ai_budget._estimate("guide", 200_000)[0], ai_budget._estimate("guide", 2_000)[0])
        self.assertEqual(ai_budget._estimate("voice_characters", 1000), (40_000, 40_000))
        self.assertIsNone(ai_budget._estimate("flashcard_review", 0), "a feature with no model call is never looked up")

    def test_a_failed_request_gives_its_hold_back(self):
        ledger = self.ledger()
        with self.assertRaises(ValueError), ai_budget.scope():
            ai_budget.start(ME, "pro", "guide")
            self.assertEqual(len(ledger.held), 1)
            raise ValueError
        self.assertEqual(ledger.held, {})


class Refusal(BudgetCase):
    def test_the_402_says_when_it_resets_and_what_helps_and_no_money(self):
        for plan, status, upgrade in (("free", "active", "pro"), ("classroom_pro", "active", "weapon"),
                                      ("academic_weapon", "active", None), ("academic_weapon", "trialing", "weapon")):
            self.subscribe(plan, status)
            self.ledger(20)
            with self.subTest(plan=plan, status=status), self.assertRaises(entitlements.LimitReached) as raised:
                entitlements.require(ME, "tutor")
            detail = raised.exception.detail
            self.assertEqual((raised.exception.status_code, detail["code"], detail["feature"]), (402, "limit_reached", "ai_budget"))
            self.assertEqual(detail["upgrade_tier"], upgrade)
            self.assertEqual(detail["message"], "You've hit this month's AI limit.")
            self.assertEqual(detail["resets_at"], entitlements.next_reset())
            self.assertNotIn("$", str(detail))

    def test_a_paused_month_takes_nothing_from_the_plan(self):
        self.ledger(20)
        with patch.object(entitlements, "release") as release, patch.object(entitlements, "get_supabase") as db:
            db.return_value.rpc.return_value.execute.return_value.data = True
            with self.assertRaises(entitlements.BudgetReached):
                entitlements.reserve(ME, "guide")
        release.assert_called_once()

    def test_an_unlimited_account_is_never_looked_up(self):
        ledger = self.ledger(20)
        with patch.object(entitlements, "_unlimited_ids", return_value={ME}):
            entitlements.require(ME, "guide")
            self.assertFalse(ai_budget.light_only("study_guide", ME))
        self.assertEqual(ledger.calls, [])


class Unreadable(BudgetCase):
    def test_a_database_error_means_the_light_models_never_a_refusal(self):
        self.ledger(broken=RuntimeError("down"))
        with ai_budget.scope():
            self.assertEqual(ai_budget.start(ME, "pro", "guide"), "saver")
            self.assertTrue(ai_budget.light_only("study_guide", ME))
        self.assertEqual(ai_budget.status(ME, "pro"), "saver")

    def test_before_the_migration_nothing_changes(self):
        ledger = self.ledger(broken=missing_function())
        with ai_budget.scope():
            self.assertEqual(ai_budget.start(ME, "free", "guide"), "full")
            self.assertEqual(ai_budget.start(ME, "free", "guide"), "full")
            self.assertFalse(ai_budget.light_only("study_guide", ME))
        self.assertEqual(len(ledger.calls), 1, "asked once, then not again for ten minutes")


class ModelChoice(BudgetCase):
    build = next(name for name, spec in models.FEATURES.items() if spec.role == models.BUILD)

    def test_past_the_cap_build_calls_use_the_light_model_even_when_one_is_named(self):
        self.ledger(3)
        with ai_budget.scope():
            ai_budget.start(ME, "pro", "guide")
            self.assertEqual(llm_calls._model(self.build, None), models.LIGHT_MODEL)
            self.assertEqual(llm_calls._model(self.build, models.BUILD_MODEL), models.LIGHT_MODEL)
        with ai_budget.scope():
            self.assertEqual(llm_calls._model(self.build, None), models.model_for(self.build), "no student: not capped")

    def test_a_call_no_plan_limit_counts_follows_the_students_standing(self):
        models.current_user_id.set(ME)
        self.ledger(3)
        self.assertEqual(llm_calls._model(self.build, None), models.LIGHT_MODEL)
        ai_budget._status.clear()
        self.ledger(20)
        with self.assertRaises(entitlements.BudgetReached):
            llm_calls._model("tutor_status", None)


class CrisisIsNeverCapped(BudgetCase):
    """The behaviour table: over the cap, paused, or the budget down, a crisis message is answered the same."""

    STATES = {"over the cap": {"usd": 3}, "paused": {"usd": 50}, "budget unreadable": {"broken": RuntimeError("down")},
              "before the migration": {"broken": missing_function()}}

    def test_the_check_never_asks_the_budget_and_keeps_its_model(self):
        models.current_user_id.set(ME)
        for name, state in self.STATES.items():
            ledger = self.ledger(**state)
            with self.subTest(name):
                self.assertEqual(llm_calls._model("tutor_crisis_check", None), models.model_for("tutor_crisis_check"))
                self.assertEqual(ledger.calls, [])

    def test_a_crisis_message_gets_the_988_reply_in_every_state_through_every_entry(self):
        client = TestClient(app, raise_server_exceptions=False)
        for state_name, state in self.STATES.items():
            for entry, body in ENTRIES.items():
                limiter.reset()
                self.reset()
                ledger = self.ledger(**state)
                with self.subTest(state=state_name, entry=entry), \
                        patch("routers.chat.get_supabase", return_value=_db()), \
                        patch("routers.chat.get_user_id", return_value=ME), \
                        patch.object(tutor_crisis, "log_crisis_reply"):
                    response = client.post("/chat", headers=AUTH, json=chat_body(body))
                    self.assertEqual(response.status_code, 200, response.text[:200])
                    self.assertIn("988", response.text)
                    self.assertNotIn("ai_budget_start", ledger.calls)

    def test_the_crisis_reply_is_spoken_in_every_state_and_another_reply_is_not(self):
        client = TestClient(app)
        messages = [{"role": "ai", "text": "Water follows the salt."}, {"role": "ai", "text": tutor_crisis.CRISIS_TEXT}]
        crisis = tutor_crisis.CRISIS_TEXT.split(". ")[0] + "."
        for name, state in self.STATES.items():
            for text, spoken in ((crisis, True), ("Water follows the salt.", name == "before the migration")):
                self.reset()
                self.ledger(**state)
                seen = []
                supabase, _ = supabase_with([{"messages": messages}])
                with self.subTest(state=name, text=text), patch.dict(os.environ, {"ELEVENLABS_API_KEY": "k"}), \
                        patch("routers.tutor.get_user_id", return_value=ME), patch("routers.tutor.record"), \
                        patch("routers.tutor.get_supabase", return_value=supabase), elevenlabs(audio_ok(seen)):
                    limiter.reset()
                    response = client.post("/tutor/speak", headers=AUTH, json={"session_id": SESSION, "text": text})
                    self.assertEqual((response.status_code == 200, bool(seen)), (spoken, spoken), response.status_code)


def chat_body(entry: dict) -> dict:
    body = {"question": MUST_BLOCK[1], "content": "", "local_date": "2026-12-09", **entry}
    if body.pop("session", True):
        body.update(session_id="session-1", conversation_version=1)
    if body.get("tool"):
        body["material_hash"] = "0123456789abcdef"
    return body


class Attribution(BudgetCase):
    def test_a_queued_build_runs_as_its_student_and_gives_its_hold_back(self):
        ledger = self.ledger()
        seen = {}

        def build(job):
            ai_budget.start(job["user_id"], "pro", "guide")
            seen.update(user=models.current_user_id.get(), held=len(ledger.held))

        with patch.object(generation_jobs, "_run", side_effect=build):
            generation_jobs.run({"id": "j1", "user_id": ME})
        self.assertEqual(seen, {"user": ME, "held": 1})
        self.assertEqual(ledger.held, {})

    def test_cache_writes_are_kept_and_a_row_is_tried_again_without_the_new_column(self):
        rows = []

        def insert(row):
            rows.append(row)
            if "cache_write_tokens" in row:
                raise RuntimeError("column does not exist")
            return MagicMock()

        with patch("database.get_supabase") as db:
            db.return_value.table.return_value.insert.side_effect = insert
            llm_calls._insert_usage({"feature": "tutor_agent", "cache_write_tokens": 9})
        self.assertEqual(rows, [{"feature": "tutor_agent", "cache_write_tokens": 9}, {"feature": "tutor_agent"}])


if __name__ == "__main__":
    unittest.main()
