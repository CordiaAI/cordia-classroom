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
NEW_RELEASE = json.dumps([{"Version": 7, "Status": "complete", "ImageRef": "registry.fly.io/autostudy-ai:new"}] + json.loads(RELEASES))
NAMES = json.dumps([{"Name": "UNLIMITED_USER_IDS"}, {"Name": "CORDIA_SMOKE_USER_ID"}, {"Name": "OTHER"}])
# A python for the smoke step that cannot import httpx (every other use is passed through to the real python3).
HTTPX_OK = "#!/bin/sh\n[ \"$1\" = \"-c\" ] && exit 0\nexec python3 \"$@\"\n"
NO_HTTPX = "#!/bin/sh\n[ \"$1\" = \"-c\" ] && exit 1\nexec python3 \"$@\"\n"
SECRET = "pw-should-never-print"

FAKE_FLYCTL = """#!/bin/sh
here="$(dirname "$0")"
case "$1" in
  releases) cat "$here/releases.json" ;;
  status) cat "$here/status.json" ;;
  secrets) cat "$here/secrets.json" ;;
  deploy)
    echo "$@" >> "$here/calls"
    case "$*" in
      *--image*) cp "$here/status_after_rollback.json" "$here/status.json"; exit "$(cat "$here/rollback_exit")" ;;
      *) cp "$here/status_after_deploy.json" "$here/status.json"; cp "$here/releases_after.json" "$here/releases.json"
         [ -f "$here/deploy_sleep" ] && exec sleep "$(cat "$here/deploy_sleep")"
         exit "$(cat "$here/deploy_exit")" ;;
    esac ;;
esac
"""


def run(smoke="import sys\nsys.exit(0)\n", deploy_exit=0, rollback_exit=0, releases=RELEASES,
        status_after_deploy=OK, status_after_rollback=OK, creds=True, smoke_present=True, releases_after=NEW_RELEASE,
        names=NAMES, python=HTTPX_OK, args=(), state=None, deploy_sleep=None, **extra):
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        (tmp / "releases.json").write_text(releases)
        (tmp / "status.json").write_text(OK)
        (tmp / "status_after_deploy.json").write_text(status_after_deploy)
        (tmp / "status_after_rollback.json").write_text(status_after_rollback)
        (tmp / "deploy_exit").write_text(str(deploy_exit))
        (tmp / "rollback_exit").write_text(str(rollback_exit))
        (tmp / "releases_after.json").write_text(releases_after)
        (tmp / "secrets.json").write_text(names)
        if deploy_sleep:
            (tmp / "deploy_sleep").write_text(str(deploy_sleep))
        if state:
            (tmp / "state").mkdir()
            for k, v in state.items():
                (tmp / "state" / k).write_text(v)
        if python:
            (tmp / "fakepy").write_text(python)
            (tmp / "fakepy").chmod(0o755)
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
                    "HEALTH_WAIT_SECONDS": "2", "HEALTH_POLL": "1", "RETRY_WAIT": "0", "GITHUB_STEP_SUMMARY": str(summary),
                    "STATE_DIR": str(tmp / "state"), **extra})
        if python:
            env["PYTHON"] = str(tmp / "fakepy")
        if creds:
            env.update({"CORDIA_SMOKE_EMAIL": "a@example.test", "CORDIA_SMOKE_PASSWORD": SECRET, "CORDIA_SMOKE_USER_ID": "u-1"})
        r = subprocess.run(["bash", str(ROOT / "scripts" / "ci_deploy_backend.sh"), *args], env=env, capture_output=True, text=True, timeout=60)
        calls = (tmp / "calls").read_text().splitlines() if (tmp / "calls").exists() else []
        r.calls = calls
        r.deployed = any("--image" not in c for c in calls)
        # the fake bumps releases.json on a real deploy, so a fallback test can start from the "after" state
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

    def test_an_empty_image_on_the_newest_complete_release_fails_the_preflight_not_an_older_one(self):
        r = run(releases=json.dumps([{"Version": 8, "Status": "failed", "ImageRef": "x"},
                                     {"Version": 7, "Status": "complete", "ImageRef": ""},
                                     {"Version": 6, "Status": "complete", "ImageRef": "registry.fly.io/autostudy-ai:old"}]))
        self.assertEqual(r.returncode, 1)
        self.assertEqual(r.calls, [])
        self.assertIn("NOT DEPLOYING", r.stdout)

    def test_missing_httpx_fails_the_preflight_before_any_deploy(self):
        r = run(python=NO_HTTPX)
        self.assertEqual(r.returncode, 1)
        self.assertEqual(r.calls, [])
        self.assertIn("httpx", r.stdout)

    def test_missing_fly_secret_names_fail_the_preflight(self):
        for names in ("[]", json.dumps([{"Name": "UNLIMITED_USER_IDS"}]), json.dumps([{"Name": "CORDIA_SMOKE_USER_ID"}])):
            r = run(names=names)
            self.assertEqual(r.returncode, 1, names)
            self.assertEqual(r.calls, [])
            self.assertIn("Fly secret", r.stdout)

    def test_a_deploy_that_creates_no_release_is_not_rolled_back(self):
        r = run(deploy_exit=1, releases_after=RELEASES)
        self.assertEqual(r.returncode, 1)
        self.assertEqual(r.rollbacks, [])
        self.assertIn("nothing to roll back", r.summary)

    def test_an_unreadable_version_after_a_failed_deploy_still_rolls_back(self):
        r = run(deploy_exit=1, releases_after="not json")
        self.assertEqual(r.returncode, 1)
        self.assertEqual(len(r.rollbacks), 1)

    def test_a_failed_secrets_list_is_reported_as_such(self):
        r = run(names="")
        self.assertEqual(r.calls, [])
        self.assertIn("could not list the Fly secrets", r.stdout)

    def test_a_deploy_that_hangs_is_timed_out_and_rolled_back(self):
        r = run(deploy_sleep=30, DEPLOY_TIMEOUT="1")
        self.assertRolledBack(r, "timed out")

    def test_the_fallback_rolls_back_when_the_deploy_step_died_midway(self):
        state = {"state": "deploying", "previous_image": PREV, "version_before": "6"}
        r = run(args=["--rollback-fallback"], state=state, releases=NEW_RELEASE)
        self.assertEqual(r.returncode, 1)
        self.assertEqual(len(r.rollbacks), 1)
        self.assertIn(f"--image {PREV} --strategy rolling", r.rollbacks[0])
        self.assertIn("Rollback succeeded: yes", r.summary)

    def test_the_fallback_does_nothing_after_a_normal_failure_or_success(self):
        for st in ("handled", "done"):
            r = run(args=["--rollback-fallback"], state={"state": st, "previous_image": PREV, "version_before": "6"}, releases=NEW_RELEASE)
            self.assertEqual((r.returncode, r.calls), (0, []), st)
        r = run(args=["--rollback-fallback"])
        self.assertEqual((r.returncode, r.calls), (0, []))

    def test_the_fallback_does_nothing_when_no_new_release_exists(self):
        state = {"state": "deploying", "previous_image": PREV, "version_before": "7"}
        r = run(args=["--rollback-fallback"], state=state, releases=NEW_RELEASE)
        self.assertEqual(r.rollbacks, [])

    def test_a_normal_failure_rolls_back_exactly_once_then_the_fallback_is_a_no_op(self):
        with tempfile.TemporaryDirectory() as shared:
            r = run(deploy_exit=1, STATE_DIR=shared)
            self.assertEqual(len(r.rollbacks), 1)
            self.assertEqual((Path(shared) / "state").read_text().strip(), "handled")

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
        self.assertIn("--rollback-fallback", self.text)
        self.assertIn("(failure() || cancelled())", self.text)

    def test_python_httpx_and_pinned_actions(self):
        self.assertIn("pip install httpx==0.28.1", self.text)
        self.assertIn("actions/setup-python@", self.text)
        self.assertRegex(self.text, r"setup-flyctl@[0-9a-f]{40} # 1\.6")
        self.assertRegex(self.text, r"id: deploy\n\s+if: [^\n]+\n\s+timeout-minutes: 22")
        self.assertIn("timeout-minutes: 45", self.text)
        self.assertRegex(self.text, r"version: \d+\.\d+\.\d+")
        self.assertIn("actions: read", self.text)
        self.assertRegex(self.text, r"run-name: .*sha")

    def test_no_step_echoes_a_secret(self):
        for line in self.text.splitlines():
            if re.search(r"\b(echo|printf)\b", line):
                self.assertNotIn("SMOKE_PASSWORD", line)
                self.assertNotRegex(line, r"echo[^;|]*\$\{?(FLY_API_TOKEN|CORDIA_SMOKE_\w+)")


CHANGED = ROOT / "scripts" / "ci_api_changed.sh"


def git(cwd, *a):
    return subprocess.run(["git", *a], cwd=cwd, check=True, capture_output=True, text=True,
                          env={**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.test",
                               "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.test"}).stdout.strip()


class ApiChangedTests(unittest.TestCase):
    """scripts/ci_api_changed.sh against a real local git repo and a fake `gh`."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        t = Path(self._tmp.name)
        origin, work = t / "origin", t / "work"
        origin.mkdir()
        git(origin, "init", "-q", "-b", "main")
        self.shas = []
        for path, body in (("backend/a.txt", "1"), ("web/b.txt", "2"), ("backend/a.txt", "3"), ("web/b.txt", "4")):
            (origin / path).parent.mkdir(exist_ok=True)
            (origin / path).write_text(body)
            git(origin, "add", "-A")
            git(origin, "commit", "-q", "-m", body)
            self.shas.append(git(origin, "rev-parse", "HEAD"))
        git(t, "clone", "-q", "--depth=1", f"file://{origin}", "work")
        git(origin, "config", "uploadpack.allowAnySHA1InWant", "true")
        self.work, self.t = work, t
        (t / "bin").mkdir()

    def tearDown(self):
        self._tmp.cleanup()

    def decide(self, title=None, gh_fails=False, event="workflow_run", compare="ahead"):
        gh = self.t / "bin" / "gh"
        body = "exit 1\n" if gh_fails else (
            'case "$2" in *compare*) ' + ("exit 1" if compare is None else f"echo '{compare}'") + f' ;; *) echo \'{title or ""}\' ;; esac\n')
        gh.write_text("#!/bin/sh\n" + body)
        gh.chmod(0o755)
        out = self.t / "out"
        out.write_text("")
        env = {**os.environ, "PATH": f"{self.t / 'bin'}:{os.environ['PATH']}", "GITHUB_OUTPUT": str(out),
               "GITHUB_REPOSITORY": "o/r", "EVENT_NAME": event}
        r = subprocess.run(["bash", str(CHANGED)], cwd=self.work, env=env, capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 0, r.stderr)
        return "deploy=true" in out.read_text()

    def test_deploys_when_backend_changed_since_the_last_successful_run_even_across_a_skipped_merge(self):
        # HEAD is commit 4 (web only); last success was commit 1; commit 3 changed backend and its run was dropped.
        self.assertTrue(self.decide(f"Deploy backend {self.shas[0]}"))

    def test_skips_when_only_other_files_changed_since_the_last_successful_run(self):
        self.assertFalse(self.decide(f"Deploy backend {self.shas[2]}"))

    def test_deploys_when_the_last_run_cannot_be_determined(self):
        self.assertTrue(self.decide(gh_fails=True))
        self.assertTrue(self.decide(title="Deploy backend"))
        self.assertTrue(self.decide(title="Deploy backend " + "0" * 40))

    def test_a_commit_behind_the_last_deployed_one_is_skipped(self):
        self.assertFalse(self.decide(f"Deploy backend {self.shas[0]}", compare="behind"))
        self.assertFalse(self.decide(f"Deploy backend {self.shas[0]}", compare="identical"))

    def test_an_unknown_or_failed_compare_deploys(self):
        self.assertTrue(self.decide(f"Deploy backend {self.shas[0]}", compare="weird"))
        self.assertTrue(self.decide(f"Deploy backend {self.shas[0]}", compare=None))
        self.assertTrue(self.decide(f"Deploy backend {self.shas[0]}", compare="diverged"))

    def test_a_manual_run_always_deploys(self):
        self.assertTrue(self.decide(f"Deploy backend {self.shas[2]}", event="workflow_dispatch"))


if __name__ == "__main__":
    unittest.main()
