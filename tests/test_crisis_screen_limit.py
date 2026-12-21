"""POST /tutor/crisis-screen is limited per signed-in student, not per address: the web app's server calls it for everyone."""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))

from main import app  # noqa: E402
from rate_limit import limiter  # noqa: E402

PATH = "/tutor/crisis-screen"
SHARED = {"fly-client-ip": "76.76.21.21"}  # one egress address for every student


def headers(token):
    return {**SHARED, "Authorization": f"Bearer {token}"}


class CrisisScreenLimit(unittest.TestCase):
    def setUp(self):
        limiter.reset()
        self.client = TestClient(app)
        verified = patch("auth_utils.verified_user_id", side_effect=lambda token: {"alice": "u-alice", "bob": "u-bob"}.get(token))
        auth = patch("routers.crisis_screen.get_user_id", side_effect=lambda authorization: authorization[7:])
        verified.start(); auth.start()
        self.addCleanup(verified.stop); self.addCleanup(auth.stop)

    def post(self, token):
        return self.client.post(PATH, headers=headers(token), json={"question": "draw the Krebs cycle", "light": False})

    def test_two_students_on_one_address_each_get_their_own_30(self):
        for _ in range(30):
            self.assertEqual(self.post("alice").status_code, 200)
        self.assertEqual(self.post("alice").status_code, 429)
        for _ in range(30):
            self.assertEqual(self.post("bob").status_code, 200)
        self.assertEqual(self.post("bob").status_code, 429)

    def test_made_up_tokens_share_their_address_window(self):
        for n in range(30):
            self.assertEqual(self.post(f"fake-{n}").status_code, 200)
        self.assertEqual(self.post("fake-31").status_code, 429)
