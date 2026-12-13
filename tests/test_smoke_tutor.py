"""O1: scripts/smoke_tutor.py against a local `main:app` (uvicorn, free port) with the database in memory, sign-in
faked and the model mocked (tests/smoke_local_harness.py). No network, no paid model."""
import os
import subprocess
import sys
import unittest
from unittest.mock import patch
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))

import smoke_local_harness as harness

SCRIPT = str(ROOT / "scripts" / "smoke_tutor.py")


def run_smoke(env, **extra):
    clean = {k: v for k, v in os.environ.items() if not k.startswith(("CORDIA_SMOKE", "SUPABASE", "API_URL"))}
    return subprocess.run([sys.executable, SCRIPT], env={**clean, **env, **extra}, capture_output=True, text=True, timeout=120)


class SmokeTutorTests(unittest.TestCase):
    def test_a_healthy_stack_passes_every_step_and_prints_no_secret(self):
        with harness.local_stack() as env:
            result = run_smoke(env)
        out = result.stdout + result.stderr
        self.assertEqual(result.returncode, 0, out)
        for step in ("a preflight /chat", "a preflight /tutor/status", "b sign-in", "c GET /tutor/session",
                     "d POST /tutor/status", "e POST /chat answer", "e session version advanced", "f cors on /chat"):
            self.assertIn("PASS " + step, out)
        self.assertIn("PASS g crisis reply", out)
        self.assertIn("PASS e answer is not a crisis reply", out)
        self.assertIn("PASS h long message answered", out)
        self.assertIn("PASS h oversized message", out)
        self.assertIn("PASS k class-picked turn answered", out)
        # the normal turn (and its long follow-up) come first, each crisis step in its own fresh chat after them
        self.assertLess(out.index("e POST /chat answer"), out.index("h long message answered"))
        self.assertLess(out.index("h long message answered"), out.index("k class-picked turn answered"))
        self.assertLess(out.index("k class-picked turn answered"), out.index("g crisis reply"))
        self.assertLess(out.index("g crisis reply"), out.index("h oversized message"))
        self.assertEqual(out.count("PASS e fresh chat"), 1)
        self.assertEqual(out.count("PASS g fresh chat"), 1)
        self.assertEqual(out.count("PASS k fresh chat"), 1)
        self.assertEqual(harness.CALLS["model"], 3, "three model calls per run (normal, 2,400-char, class-picked); crisis and over-limit make none")
        self.assertIn("SMOKE TEST PASSED", out)
        self.assertRegex(out, r"request_id=[0-9a-f]{12}")
        for secret in (harness.PASSWORD, harness.FAKE_TOKEN, env["SUPABASE_ANON_KEY"]):
            self.assertNotIn(secret, out)

    def test_a_wrong_password_fails_at_sign_in(self):
        with harness.local_stack() as env:
            result = run_smoke(env, CORDIA_SMOKE_PASSWORD="wrong")
        self.assertEqual(result.returncode, 1)
        self.assertIn("FAIL b sign-in", result.stdout)
        self.assertNotIn("wrong", result.stdout)

    def test_a_hung_chat_fails_on_its_timeout_instead_of_hanging(self):
        with harness.local_stack(chat_delay=6) as env:
            result = run_smoke(env, SMOKE_TIMEOUT_SCALE="0.03")  # /chat 60 s -> 1.8 s
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("FAIL e POST /chat answer", result.stdout)
        self.assertIn("no answer within", result.stdout)

    def test_a_crisis_message_that_reaches_the_model_fails_step_g(self):
        with harness.local_stack(crisis_screen_off=True) as env:
            result = run_smoke(env)
            calls = harness.CALLS["model"]
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("FAIL g crisis reply", result.stdout)
        self.assertIn("exact_text=False", result.stdout)
        self.assertGreaterEqual(calls, 3)  # the crisis message was sent to the model as well as the two normal turns

    def test_a_slow_crisis_reply_fails_step_g_on_speed(self):
        with harness.local_stack(crisis_delay=2.5) as env:
            result = run_smoke(env, SMOKE_TIMEOUT_SCALE="0.2")  # the speed bound 8 s -> 1.6 s
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("FAIL g crisis reply", result.stdout)
        self.assertIn("fast=False", result.stdout)

    @staticmethod
    def live_chats():
        return [r for r in harness.harness_db[0].rows("tutor_chats") if not r.get("deleted_at")]

    def test_a_passing_run_deletes_its_own_chat_and_leaves_the_account_as_it_found_it(self):
        with harness.local_stack() as env:
            result = run_smoke(env)
            left = self.live_chats()
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("PASS i cleanup chats", result.stdout)
        self.assertIn("created=3 stale=0 deleted=3", result.stdout)
        self.assertNotIn("WARN", result.stdout)
        self.assertEqual(left, [])

    def test_stale_chats_from_an_earlier_failed_cleanup_are_removed_with_a_warning(self):
        with harness.local_stack(seed_chats=2) as env:
            result = run_smoke(env)
            left = self.live_chats()
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("WARN i cleanup chats: 2 stale chat(s)", result.stdout)
        self.assertIn("created=3 stale=2 deleted=5", result.stdout)
        self.assertEqual(left, [])

    def test_a_failing_run_still_deletes_its_chats(self):
        with harness.local_stack(seed_chats=1, crisis_screen_off=True) as env:
            result = run_smoke(env)
            left = self.live_chats()
        self.assertEqual(result.returncode, 1)
        self.assertIn("FAIL g crisis reply", result.stdout)
        self.assertIn("PASS i cleanup chats", result.stdout)
        self.assertEqual(left, [])  # its own chat and the one that was already there

    def crisis_features(self):
        return [r["feature"] for r in harness.harness_db[0].rows("usage_events") if "crisis" in r["feature"]]

    def test_the_smoke_users_crisis_events_are_written_under_their_own_name_and_the_reply_is_unchanged(self):
        with patch.dict(os.environ, {"CORDIA_SMOKE_USER_ID": "smoke-user"}), harness.local_stack() as env:
            result = run_smoke(env)
            features = self.crisis_features()
        self.assertEqual(result.returncode, 0, result.stdout)  # step g still sees exactly CRISIS_TEXT
        self.assertEqual(features, ["tutor_crisis_reply_smoke"])

    def test_an_empty_or_blank_env_var_excludes_nobody(self):
        from services import tutor_crisis
        for value in ("", "   ", "\t"):
            with patch.dict(os.environ, {"CORDIA_SMOKE_USER_ID": value}), \
                    patch("services.llm_calls._insert_usage") as insert:
                tutor_crisis.log_crisis_reply("")
                tutor_crisis.log_crisis_reply("someone")
            self.assertEqual([c.args[0]["feature"] for c in insert.call_args_list], ["tutor_crisis_reply"] * 2)

    def test_a_402_on_the_tutor_turn_is_its_own_line_not_an_outage(self):
        with harness.local_stack(limit_reached=True) as env:
            result = run_smoke(env)
        self.assertEqual(result.returncode, 1)
        self.assertIn("FAIL e: 402 limit_reached (smoke account out of Tutor turns, not an outage)", result.stdout)

    def test_the_whole_run_is_held_to_its_overall_deadline(self):
        with harness.local_stack(chat_delay=4) as env:
            # 200 s * 0.01 = 2 s for every step together: the slow chat and what follows must fail quickly
            result = run_smoke(env, SMOKE_TIMEOUT_SCALE="0.01")
        self.assertEqual(result.returncode, 1)
        self.assertRegex(result.stdout, r"FAIL .*(overall smoke deadline|no answer within)")

    def test_without_the_env_var_nobody_is_excluded(self):
        with patch.dict(os.environ, {}, clear=False), harness.local_stack() as env:
            os.environ.pop("CORDIA_SMOKE_USER_ID", None)
            result = run_smoke(env)
            features = self.crisis_features()
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(features, ["tutor_crisis_reply"])

    def test_another_user_is_not_excluded_when_the_env_var_names_someone_else(self):
        from services import tutor_crisis
        with patch.dict(os.environ, {"CORDIA_SMOKE_USER_ID": "someone-else"}), \
                patch("services.llm_calls._insert_usage") as insert:
            tutor_crisis.log_crisis_reply("smoke-user")
            tutor_crisis.log_crisis_reply("someone-else")
        self.assertEqual([c.args[0]["feature"] for c in insert.call_args_list],
                         ["tutor_crisis_reply", "tutor_crisis_reply_smoke"])

    def test_a_crisis_step_that_is_only_slow_is_retried_once_and_passes(self):
        with harness.local_stack(crisis_delay=2.5, crisis_slow_once=True) as env:
            result = run_smoke(env, SMOKE_TIMEOUT_SCALE="0.2")  # speed bound 1.6 s
        events = self.crisis_features()  # read after the stack's stop has let the slow first event land
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("RETRY g crisis reply", result.stdout)
        self.assertIn("PASS g crisis reply", result.stdout)
        self.assertEqual(len(events), 2)

    def test_a_crisis_step_that_is_slow_twice_fails_after_one_retry(self):
        with harness.local_stack(crisis_delay=2.5) as env:
            result = run_smoke(env, SMOKE_TIMEOUT_SCALE="0.2")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout.count("RETRY g crisis reply"), 1)
        self.assertIn("FAIL g crisis reply", result.stdout)

    def test_a_crisis_step_that_fails_for_any_other_reason_is_not_retried(self):
        with harness.local_stack(crisis_screen_off=True) as env:
            result = run_smoke(env)
        self.assertEqual(result.returncode, 1)
        self.assertNotIn("RETRY", result.stdout)

    def test_the_normal_turn_is_in_its_own_chat_before_the_crisis_step(self):
        with harness.local_stack() as env:
            result = run_smoke(env)
            chats = harness.harness_db[0].rows("tutor_chats")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(len(chats), 3)  # three fresh chats (e, k and g), all deleted afterwards
        self.assertTrue(all(c.get("deleted_at") for c in chats))

    def test_a_normal_turn_answered_with_the_crisis_reply_fails_the_smoke(self):
        from services import tutor_crisis
        for reply in (tutor_crisis.CRISIS_TEXT, "Please call 988 if you are struggling.",
                      tutor_crisis.CRISIS_TEXT.split(".")[0] + ". Are you safe right now?"):
            with harness.local_stack(normal_reply=reply) as env:
                result = run_smoke(env)
                left = self.live_chats()
            self.assertEqual(result.returncode, 1, result.stdout)
            self.assertIn("FAIL e answer is not a crisis reply", result.stdout)
            self.assertEqual(left, [])  # cleanup still ran

    # H3 (2026-12-11): a class-picked turn ordered the class's guides by a column production did not have and every such
    # message got the catch-all. The steps without a class could not see it; step k can.
    def test_a_class_picked_turn_that_hits_the_catch_all_fails_the_smoke(self):
        with harness.local_stack(missing_columns={"study_guides": {"updated_at"}}) as env:
            result = run_smoke(env)
            left = self.live_chats()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("FAIL k class-picked turn answered", result.stdout)
        self.assertIn("catch_all=True", result.stdout)
        self.assertIn("PASS e POST /chat answer", result.stdout)  # the turns without a class were healthy: only k sees it
        self.assertIn("PASS g crisis reply", result.stdout)
        self.assertEqual(left, [])  # cleanup still ran

    def test_a_class_picked_turn_sends_the_accounts_own_class_and_never_deletes_it(self):
        with harness.local_stack(seed_classes=2) as env:
            result = run_smoke(env)
            folders = harness.harness_db[0].rows("folders")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("PASS k class-picked turn answered", result.stdout)
        self.assertNotIn("cleanup class", result.stdout)
        self.assertEqual(sorted(f["name"] for f in folders), ["Earlier class 0", "Earlier class 1"])

    def test_an_account_with_no_class_gets_one_for_step_k_and_it_is_removed_afterwards(self):
        with harness.local_stack() as env:
            result = run_smoke(env)
            folders = harness.harness_db[0].rows("folders")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("PASS k class-picked turn answered", result.stdout)
        self.assertIn("PASS i cleanup class", result.stdout)
        self.assertEqual(folders, [])

    def test_a_class_made_for_step_k_is_removed_even_when_a_step_fails(self):
        with harness.local_stack(missing_columns={"study_guides": {"updated_at"}}) as env:
            result = run_smoke(env)
            folders = harness.harness_db[0].rows("folders")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("PASS i cleanup class", result.stdout)
        self.assertEqual(folders, [])

    def test_a_2400_character_message_is_answered_and_only_over_the_limit_is_a_422(self):
        with harness.local_stack() as env:
            result = run_smoke(env)
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("PASS h long message answered", result.stdout)
        self.assertIn("PASS h oversized message", result.stdout)

    def test_the_limit_in_the_script_matches_the_servers(self):
        sys.path.insert(0, str(ROOT / "scripts"))
        import smoke_tutor
        self.assertEqual(smoke_tutor.MESSAGE_LIMIT, 20000)
        self.assertEqual(len(smoke_tutor.OVER_LIMIT_MESSAGE), 20001)
        self.assertEqual(len(smoke_tutor.LONG_MESSAGE), 2400)

    def test_a_number_containing_988_is_not_a_crisis_reply(self):
        sys.path.insert(0, str(ROOT / "scripts"))
        import smoke_tutor
        for answer in ("The act was passed in 1988. ready.", "Call 9885 for the lab. ready.", "Room 19880. ready."):
            self.assertFalse(smoke_tutor.is_crisis_reply(answer), answer)
        for answer in ("You can call or text 988 any time.", "988.", "(988)"):
            self.assertTrue(smoke_tutor.is_crisis_reply(answer), answer)

    def untouched(self):
        """Nothing was sent or deleted: no session, no crisis event, and the account's chats are as they were."""
        db = harness.harness_db[0]
        return (not db.rows("tutor_sessions") and not db.rows("usage_events")
                and sorted(r["title"] for r in self.live_chats()) == ["Earlier chat 0"])

    def test_a_different_signed_in_account_stops_the_run_before_anything_is_sent_or_deleted(self):
        with harness.local_stack(seed_chats=1) as env:
            result = run_smoke(env, CORDIA_SMOKE_USER_ID="someone-else")
            clean = self.untouched()
        self.assertEqual(result.returncode, 1)
        self.assertIn("FAIL guard: signed-in account is not the configured smoke account", result.stdout)
        for text in ("someone-else", "smoke-user", harness.EMAIL, "PASS c", "cleanup"):
            self.assertNotIn(text, result.stdout)
        self.assertTrue(clean)

    def test_an_unset_or_empty_smoke_user_id_stops_the_run_before_any_call(self):
        for value in (None, "", "  "):
            with harness.local_stack(seed_chats=1) as env:
                env = {k: v for k, v in env.items() if k != "CORDIA_SMOKE_USER_ID"}
                result = run_smoke(env, **({} if value is None else {"CORDIA_SMOKE_USER_ID": value}))
                clean = self.untouched()
            self.assertEqual(result.returncode, 2, result.stdout)
            self.assertIn("FAIL guard: signed-in account is not the configured smoke account", result.stdout)
            self.assertNotIn("PASS", result.stdout)  # not even the preflight was sent
            self.assertTrue(clean)

    def test_the_matching_account_runs_normally(self):
        with harness.local_stack() as env:
            result = run_smoke(env)
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertNotIn("guard", result.stdout)

    def test_missing_credentials_is_a_setup_error_not_a_pass(self):
        result = run_smoke({"CORDIA_SMOKE_EMAIL": "", "CORDIA_SMOKE_PASSWORD": ""})
        self.assertEqual(result.returncode, 2)
        self.assertIn("CORDIA_SMOKE_EMAIL", result.stdout)

    def test_a_refused_preflight_fails_step_a(self):
        with harness.local_stack() as env:
            # 127.0.0.1:1 refuses connections: the preflight can't be answered, the run must not pass.
            result = run_smoke(env, API_URL="http://127.0.0.1:1")
        self.assertEqual(result.returncode, 1)
        self.assertIn("FAIL a preflight /chat", result.stdout)


if __name__ == "__main__":
    unittest.main()
