"""D1: scripts/ci_deploy_backend.sh with a fake `flyctl` and a stub smoke script (nothing is deployed)."""
import json
import os
import re
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / ".github" / "workflows" / "deploy-backend.yml"
OK = json.dumps({"Machines": [{"state": "started", "checks": [{"status": "passing"}]}]})
BAD = json.dumps({"Machines": [{"state": "started", "checks": [{"status": "critical"}]}]})
RELEASES = json.dumps([{"Version": 6, "Status": "failed", "ImageRef": "registry.fly.io/autostudy-ai:broken"},
                       {"Version": 5, "Status": "complete", "ImageRef": "registry.fly.io/autostudy-ai:old"},
                       {"Version": 4, "Status": "complete", "ImageRef": "registry.fly.io/autostudy-ai:older"}])
PREV = "registry.fly.io/autostudy-ai:old"
SECRET = "pw-should-never-print"

FAKE_FLYCTL = """#!/bin/sh
here="$(dirname "$0")"
case "$1" in
  releases) cat "$here/releases.json" ;;
  status) cat "$here/status.json" ;;
  deploy)
    echo "$@" >> "$here/calls"
    case "$*" in
      *--image*) cp "$here/status_after_rollback.json" "$here/status.json"; exit "$(cat "$here/rollback_exit")" ;;
      *) cp "$here/status_after_deploy.json" "$here/status.json"; exit "$(cat "$here/deploy_exit")" ;;
    esac ;;
esac
"""


def run(smoke="import sys\nsys.exit(0)\n", deploy_exit=0, rollback_exit=0, releases=RELEASES,
        status_after_deploy=OK, status_after_rollback=OK, creds=True, smoke_present=True, **extra):
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        (tmp / "releases.json").write_text(releases)
        (tmp / "status.json").write_text(OK)
        (tmp / "status_after_deploy.json").write_text(status_after_deploy)
        (tmp / "status_after_rollback.json").write_text(status_after_rollback)
        (tmp / "deploy_exit").write_text(str(deploy_exit))
        (tmp / "rollback_exit").write_text(str(rollback_exit))
        fly = tmp / "flyctl"
        fly.write_text(FAKE_FLYCTL)
        fly.chmod(fly.stat().st_mode | stat.S_IEXEC)
        smoke_path = tmp / "smoke.py"
        if smoke_present:
            smoke_path.write_text(smoke.replace("COUNTER", str(tmp / "count")))
        (tmp / "backend").mkdir()
        summary = tmp / "summary.md"
        env = {k: v for k, v in os.environ.items() if not k.startswith(("CORDIA_SMOKE", "FLY"))}
        env.update({"PATH": f"{tmp}:{os.environ['PATH']}", "SMOKE_SCRIPT": str(smoke_path), "DEPLOY_DIR": str(tmp / "backend"),
                    "HEALTH_WAIT_SECONDS": "2", "HEALTH_POLL": "1", "RETRY_WAIT": "0", "GITHUB_STEP_SUMMARY": str(summary), **extra})
        if creds:
            env.update({"CORDIA_SMOKE_EMAIL": "a@example.test", "CORDIA_SMOKE_PASSWORD": SECRET, "CORDIA_SMOKE_USER_ID": "u-1"})
        r = subprocess.run(["bash", str(ROOT / "scripts" / "ci_deploy_backend.sh")], env=env, capture_output=True, text=True, timeout=60)
        calls = (tmp / "calls").read_text().splitlines() if (tmp / "calls").exists() else []
        r.calls = calls
        r.deployed = any("--image" not in c for c in calls)
        r.rollbacks = [c for c in calls if "--image" in c]
        r.summary = summary.read_text() if summary.exists() else ""
        return r


ALWAYS_409 = 'print("FAIL e POST /chat answer (0.1s) status=409")\nimport sys\nsys.exit(1)\n'
FAIL_ONCE_WITH_409 = """import os, sys
path = "COUNTER"
first = not os.path.exists(path)
open(path, "a").write("x")
if first:
    print("FAIL e POST /chat answer (0.1s) status=409")
    sys.exit(1)
sys.exit(0)
"""


class CiDeployTests(unittest.TestCase):
    def assertRolledBack(self, r, what):
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertEqual(len(r.rollbacks), 1, r.calls)
        self.assertIn(f"--image {PREV} --strategy rolling", r.rollbacks[0])
        self.assertIn(what, r.summary)
        self.assertIn("Rollback succeeded: yes", r.summary)
        self.assertIn(PREV, r.summary)

    def test_success_deploys_once_and_does_not_roll_back(self):
        r = run()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual(len(r.calls), 1)
        self.assertIn("--remote-only --strategy rolling", r.calls[0])
        self.assertEqual(r.rollbacks, [])
        self.assertIn("Deploy done", r.summary)

    def test_the_recorded_image_is_the_newest_complete_release_not_a_failed_one(self):
        r = run(smoke="import sys\nsys.exit(1)\n")
        self.assertRolledBack(r, "smoke test failed")
        self.assertNotIn("broken", r.rollbacks[0])

    def test_a_failed_deploy_rolls_back_and_fails_the_job(self):
        r = run(deploy_exit=1)
        self.assertRolledBack(r, "flyctl deploy failed")

    def test_unhealthy_machines_roll_back_and_fail_the_job(self):
        r = run(status_after_deploy=BAD)
        self.assertRolledBack(r, "not started with passing checks")

    def test_a_failed_smoke_test_rolls_back_and_fails_the_job(self):
        r = run(smoke="print('FAIL g crisis reply status=200')\nimport sys\nsys.exit(1)\n")
        self.assertRolledBack(r, "smoke test failed")
        self.assertNotIn("Trying once more", r.stdout)

    def test_a_409_is_retried_once_and_can_pass(self):
        r = run(FAIL_ONCE_WITH_409)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("Trying once more", r.stdout)
        self.assertEqual(r.rollbacks, [])

    def test_a_409_that_stays_a_409_rolls_back_after_one_retry(self):
        r = run(ALWAYS_409)
        self.assertRolledBack(r, "smoke test failed")
        self.assertEqual(r.stdout.count("Trying once more"), 1)

    def test_an_unreadable_image_means_no_deploy(self):
        for releases in ("[]", "not json", json.dumps([{"Status": "failed", "ImageRef": "x"}])):
            r = run(releases=releases)
            self.assertEqual(r.returncode, 1)
            self.assertEqual(r.calls, [], releases)
            self.assertIn("NOT DEPLOYING", r.stdout)

    def test_a_missing_smoke_script_means_no_deploy_and_fails_loudly(self):
        r = run(smoke_present=False)
        self.assertEqual(r.returncode, 1)
        self.assertEqual(r.calls, [])
        self.assertIn("::error::NOT DEPLOYING: the smoke test script is missing", r.stdout)

    def test_missing_smoke_secrets_mean_no_deploy(self):
        r = run(creds=False)
        self.assertEqual(r.returncode, 1)
        self.assertEqual(r.calls, [])
        self.assertIn("CORDIA_SMOKE_EMAIL", r.stdout)
        r = run(creds=False, CORDIA_SMOKE_EMAIL="a@example.test", CORDIA_SMOKE_PASSWORD="x")
        self.assertEqual(r.calls, [])
        self.assertIn("CORDIA_SMOKE_USER_ID", r.stdout)

    def test_a_failed_rollback_is_reported_loudly_and_still_fails(self):
        r = run(smoke="import sys\nsys.exit(1)\n", rollback_exit=1)
        self.assertEqual(r.returncode, 1)
        self.assertEqual(len(r.rollbacks), 1)
        self.assertIn("ROLLBACK FAILED", r.stdout)
        self.assertIn("Rollback succeeded: NO", r.summary)
        self.assertIn(f"flyctl deploy --image {PREV}", r.summary)

    def test_a_rollback_that_never_gets_healthy_is_a_failed_rollback(self):
        r = run(deploy_exit=1, status_after_rollback=BAD)
        self.assertEqual(r.returncode, 1)
        self.assertIn("ROLLBACK FAILED", r.stdout)

    def test_the_smoke_password_is_never_printed(self):
        for kw in ({}, {"deploy_exit": 1}, {"smoke": "import sys\nsys.exit(1)\n", "rollback_exit": 1}):
            r = run(**kw)
            self.assertNotIn(SECRET, r.stderr + r.summary + r.stdout)


class WorkflowShapeTests(unittest.TestCase):
    """No YAML library or actionlint is assumed: check the shape with text."""

    def setUp(self):
        self.text = WORKFLOW.read_text()

    def test_one_production_deploy_at_a_time(self):
        self.assertRegex(self.text, r"concurrency:\n\s+group: production-deploy\n\s+cancel-in-progress: false")
        self.assertIn("environment: production", self.text)

    def test_the_job_gets_every_secret_and_runs_the_script(self):
        for name in ("FLY_API_TOKEN", "CORDIA_SMOKE_EMAIL", "CORDIA_SMOKE_PASSWORD", "CORDIA_SMOKE_USER_ID"):
            self.assertIn(f"{name}: ${{{{ secrets.{name} }}}}", self.text)
        self.assertIn("bash scripts/ci_deploy_backend.sh", self.text)
        self.assertNotIn("curl", self.text)

    def test_no_step_echoes_a_secret(self):
        for line in self.text.splitlines():
            if re.search(r"\b(echo|printf)\b", line):
                self.assertNotIn("SMOKE_PASSWORD", line)
                self.assertNotRegex(line, r"echo[^;|]*\$\{?(FLY_API_TOKEN|CORDIA_SMOKE_\w+)")


if __name__ == "__main__":
    unittest.main()
