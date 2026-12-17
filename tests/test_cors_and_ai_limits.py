import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(__file__)), "backend"))
os.environ.setdefault("SUPABASE_URL", "http://localhost")
os.environ.setdefault("SUPABASE_KEY", "test")

from fastapi import FastAPI, Depends
from fastapi.testclient import TestClient

import main
import auth_utils
import rate_limit
from rate_limit import ai_rate_limit


class CorsOriginTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app)

    def allowed(self, origin):
        response = self.client.options("/", headers={"Origin": origin, "Access-Control-Request-Method": "GET"})
        return response.headers.get("access-control-allow-origin") == origin

    def test_own_origins_are_allowed(self):
        self.assertTrue(self.allowed("https://classroom.cordiaai.io"))
        self.assertTrue(self.allowed("chrome-extension://eddmfjcnfjfbaknmeccjbjdgpeipjbaf"))
        self.assertTrue(self.allowed("https://cordia-classroom-git-main-itzjlaughs-projects.vercel.app"))
        self.assertTrue(self.allowed("https://cordia-classroom-git-claude-wizardly-mendel-nfmcrg-cordia-ai.vercel.app"))
        self.assertTrue(self.allowed("https://cordia-classroom-cordia-ai.vercel.app"))

    def test_other_extensions_and_vercel_apps_are_refused(self):
        self.assertFalse(self.allowed("chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"))
        self.assertFalse(self.allowed("https://evil.vercel.app"))
        self.assertFalse(self.allowed("https://cordiacode.com"))
        self.assertFalse(self.allowed("https://classroom.cordiacode.com"))  # retired domain
        self.assertFalse(self.allowed("https://cordia-classroom.vercel.app"))  # not this team's project URL
        self.assertFalse(self.allowed("https://cordia-classroom-git-x-someone-else.vercel.app"))


class AiRateLimitTests(unittest.TestCase):
    def setUp(self):
        rate_limit._hits.clear()
        app = FastAPI()

        @app.post("/spend", dependencies=[Depends(ai_rate_limit(max_calls=2, window_seconds=60))])
        def spend():
            return {"ok": True}

        self.client = TestClient(app)

    def test_limit_is_per_student_and_returns_429(self):
        # Stands in for the signature check: "alice" and "bob" are valid tokens for two students.
        with mock.patch.object(auth_utils, "verified_user_id", lambda token: {"alice": "u-alice", "bob": "u-bob"}.get(token)):
            alice = {"Authorization": "Bearer alice"}
            self.assertEqual(self.client.post("/spend", headers=alice).status_code, 200)
            self.assertEqual(self.client.post("/spend", headers=alice).status_code, 200)
            blocked = self.client.post("/spend", headers=alice)
            self.assertEqual(blocked.status_code, 429)
            self.assertIn("Too many requests", blocked.json()["detail"])
            self.assertEqual(self.client.post("/spend", headers={"Authorization": "Bearer bob"}).status_code, 200)

    def test_made_up_tokens_share_their_address_window(self):
        # SEC1: a new invented token per request used to get a new window each time.
        statuses = [self.client.post("/spend", headers={"Authorization": f"Bearer fake-{n}"}).status_code for n in range(3)]
        self.assertEqual(statuses, [200, 200, 429])
        self.assertEqual(self.client.post("/spend").status_code, 429)  # no token: the same address window

    def test_unverifiable_token_is_not_a_user_key(self):
        self.assertIsNone(auth_utils.verified_user_id("not-a-jwt"))
        self.assertIsNone(auth_utils.verified_user_id(""))
        self.assertIsNone(auth_utils.verified_user_id("x" * 5000))


if __name__ == "__main__":
    unittest.main()
