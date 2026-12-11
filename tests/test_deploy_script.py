"""O1: scripts/deploy.sh with a stub `fly` and a stub smoke script (nothing is deployed)."""
import json
import os
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATUS = json.dumps({"Machines": [{"state": "started", "checks": [{"status": "passing"}]}]})
RELEASES = json.dumps([{"Version": 5, "Status": "complete", "ImageRef": "registry.fly.io/autostudy-ai:old"},
                       {"Version": 4, "Status": "complete", "ImageRef": "registry.fly.io/autostudy-ai:older"}])
NAMES = json.dumps([{"Name": "UNLIMITED_USER_IDS"}, {"Name": "CORDIA_SMOKE_USER_ID"}, {"Name": "OTHER"}])


def run(smoke_script: str = "import sys\nsys.exit(0)\n", deploy_exit: int = 0, releases: str = RELEASES,
        names: str = NAMES, creds: bool = True, **extra_env):
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        # The stub fly is fixed text; its canned answers are read from fixture files that hold only release and name
        # lists (no value of any kind).
        (tmp / "releases.json").write_text(releases)
        (tmp / "status.json").write_text(STATUS)
        (tmp / "names.json").write_text(names)
        fly = tmp / "fly"
        fly.write_text("""#!/bin/sh
here="$(dirname "$0")"
case "$1" in
  releases) cat "$here/releases.json" ;;
  status) cat "$here/status.json" ;;
  secrets) cat "$here/names.json" ;;
  deploy) echo "fly deploy $@" >> "$here/calls"; exit "$(cat "$here/deploy_exit")" ;;
esac
""")
        (tmp / "deploy_exit").write_text(str(deploy_exit))
        fly.chmod(fly.stat().st_mode | stat.S_IEXEC)
        smoke = tmp / "smoke.py"
        smoke.write_text(smoke_script.replace("COUNTER", str(tmp / "count")))
        env = {k: v for k, v in os.environ.items() if not k.startswith(("CORDIA_SMOKE", "FORCE"))}
        env.update({"PATH": f"{tmp}:{os.environ['PATH']}", "SMOKE_SCRIPT": str(smoke), "HEALTH_WAIT_SECONDS": "10",
                    "RETRY_WAIT": "0", **extra_env})
        if creds:
            env.update({"CORDIA_SMOKE_EMAIL": "a@example.test", "CORDIA_SMOKE_PASSWORD": "x",
                        "CORDIA_SMOKE_USER_ID": "u-1"})
        result = subprocess.run(["bash", str(ROOT / "scripts" / "deploy.sh")], env=env, capture_output=True, text=True, timeout=60)
        result.deployed = (tmp / "calls").exists()
        return result


FAIL_ONCE_WITH_409 = """import os, sys
path = "COUNTER"
first = not os.path.exists(path)
open(path, "a").write("x")
if first:
    print("FAIL e POST /chat answer (0.1s) status=409")
    sys.exit(1)
sys.exit(0)
"""
ALWAYS_409 = 'print("FAIL e POST /chat answer (0.1s) status=409")\nimport sys\nsys.exit(1)\n'


class DeployScriptTests(unittest.TestCase):
    def test_passes_only_when_the_smoke_test_passes(self):
        result = run()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("DEPLOY DONE", result.stdout)

    def test_a_failed_smoke_test_prints_the_rollback_command_and_exits_non_zero(self):
        result = run("import sys\nsys.exit(1)\n")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("fly deploy --image registry.fly.io/autostudy-ai:old -a autostudy-ai", result.stderr)
        self.assertNotIn("DEPLOY DONE", result.stdout)

    def test_a_failed_deploy_also_prints_it_and_does_not_roll_back_by_itself(self):
        result = run(deploy_exit=1)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("--image registry.fly.io/autostudy-ai:old", result.stderr)

    def test_a_409_from_the_smoke_test_is_retried_once_and_can_pass(self):
        result = run(FAIL_ONCE_WITH_409)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Trying once more", result.stdout)

    def test_a_409_that_stays_a_409_fails_after_one_retry(self):
        result = run(ALWAYS_409)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout.count("Trying once more"), 1)

    def test_any_other_failure_is_not_retried(self):
        result = run('print("FAIL g crisis reply status=200")\nimport sys\nsys.exit(1)\n')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("Trying once more", result.stdout)

    def test_it_refuses_to_deploy_without_the_smoke_credentials(self):
        result = run(creds=False)
        self.assertEqual(result.returncode, 2)
        self.assertFalse(result.deployed)
        self.assertIn("CORDIA_SMOKE_EMAIL", result.stderr)

    def test_it_refuses_to_deploy_without_the_smoke_user_id(self):
        result = run(creds=False, CORDIA_SMOKE_EMAIL="a@example.test", CORDIA_SMOKE_PASSWORD="x")
        self.assertEqual(result.returncode, 2)
        self.assertFalse(result.deployed)
        self.assertIn("CORDIA_SMOKE_USER_ID", result.stderr)

    def test_it_refuses_to_deploy_when_no_rollback_image_can_be_read_unless_forced(self):
        result = run(releases="[]")
        self.assertEqual(result.returncode, 2)
        self.assertFalse(result.deployed)
        forced = run(releases="[]", FORCE="1")
        self.assertEqual(forced.returncode, 0, forced.stderr)
        self.assertTrue(forced.deployed)

    def test_it_refuses_to_deploy_when_the_smoke_names_are_not_on_fly_unless_forced(self):
        result = run(names=json.dumps([{"Name": "OTHER"}]))
        self.assertEqual(result.returncode, 2)
        self.assertFalse(result.deployed)
        self.assertIn("UNLIMITED_USER_IDS", result.stderr)
        self.assertEqual(run(names="[]", FORCE="1").returncode, 0)


if __name__ == "__main__":
    unittest.main()
