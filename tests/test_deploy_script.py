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


def run(smoke_exit: int, deploy_exit: int = 0):
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        fly = tmp / "fly"
        fly.write_text(f"""#!/bin/sh
case "$1" in
  releases) echo '{RELEASES}' ;;
  status) echo '{STATUS}' ;;
  deploy) echo "fly deploy $@" >> "{tmp}/calls"; exit {deploy_exit} ;;
esac
""")
        smoke = tmp / "smoke.py"
        smoke.write_text(f"import sys\nsys.exit({smoke_exit})\n")
        for f in (fly,):
            f.chmod(f.stat().st_mode | stat.S_IEXEC)
        env = {**os.environ, "PATH": f"{tmp}:{os.environ['PATH']}", "SMOKE_SCRIPT": str(smoke), "HEALTH_WAIT_SECONDS": "10"}
        result = subprocess.run(["bash", str(ROOT / "scripts" / "deploy.sh")], env=env, capture_output=True, text=True, timeout=60)
        return result


class DeployScriptTests(unittest.TestCase):
    def test_passes_only_when_the_smoke_test_passes(self):
        result = run(0)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("DEPLOY DONE", result.stdout)

    def test_a_failed_smoke_test_prints_the_rollback_command_and_exits_non_zero(self):
        result = run(1)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("fly deploy --image registry.fly.io/autostudy-ai:old -a autostudy-ai", result.stderr)
        self.assertNotIn("DEPLOY DONE", result.stdout)

    def test_a_failed_deploy_also_prints_it_and_does_not_roll_back_by_itself(self):
        result = run(0, deploy_exit=1)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("--image registry.fly.io/autostudy-ai:old", result.stderr)


if __name__ == "__main__":
    unittest.main()
