"""O1: scripts/smoke_tutor.py against a local `main:app` (uvicorn, free port) with the database in memory, sign-in
faked and the model mocked (tests/smoke_local_harness.py). No network, no paid model."""
import os
import subprocess
import sys
import unittest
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
