"""Where a student came from, saved with sign-up (backend/services/acquisition.py, POST /auth/age)."""
import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(__file__)), "backend"))
sys.path.insert(0, os.path.dirname(__file__))

from services import acquisition  # noqa: E402
from test_safety_hardening import U, Base  # noqa: E402

TODAY = datetime.now(timezone.utc).date()
NOTE = {
    "v": 2, "first_channel": "organic_search", "first_source": "google", "first_landing": "/ai-quiz-generator",
    "signup_channel": "shared_guide", "signup_source": None, "signup_landing": "shared_guide", "first_seen": TODAY.isoformat(),
}
STORED = {key: value for key, value in NOTE.items() if value}


def adult():
    today = datetime.now(timezone.utc).date()
    return {"year": today.year - 20, "month": today.month}


class ParseTests(unittest.TestCase):
    def test_a_good_note_is_kept_and_unknown_keys_are_not(self):
        parsed = acquisition.parse({**NOTE, "email": "someone@example.com", "guide_id": "c0ffee", "referrer_host": "x.example", "utm_campaign": "Jane"})
        self.assertEqual(parsed, STORED)

    def test_only_listed_labels_are_ever_stored(self):
        for bad in ("jane@x.edu", "Organic_Search", "", None, 5, ["social"], {"a": 1}, True):
            self.assertIsNone(acquisition.parse({**NOTE, "first_channel": bad}), bad)
            self.assertIsNone(acquisition.parse({**NOTE, "signup_channel": bad}), bad)
            self.assertNotIn("first_source", acquisition.parse({**NOTE, "first_source": bad}))
            self.assertNotIn("first_landing", acquisition.parse({**NOTE, "first_landing": bad}))
        self.assertNotIn("first_source", acquisition.parse({**NOTE, "first_source": "chatgpt"}), "a source belongs to its channel")
        self.assertNotIn("first_landing", acquisition.parse({**NOTE, "first_landing": "/guide/c0ffee"}))

    def test_contradictions_are_dropped(self):
        self.assertIsNone(acquisition.parse({**NOTE, "signup_landing": "/pricing"}), "a shared guide lands on a shared guide")
        self.assertIsNone(acquisition.parse({**NOTE, "first_landing": "classroom_invite"}))
        self.assertIsNone(acquisition.parse({**NOTE, "signup_channel": "direct_or_unknown", "signup_landing": "/"}), "a known first can't end unknown")

    def test_the_day_must_be_one_the_browser_could_hold(self):
        for bad in ("2020-01-01", (TODAY + timedelta(days=5)).isoformat(), "yesterday", TODAY.isoformat() + "T10:00", 7, None):
            self.assertNotIn("first_seen", acquisition.parse({**NOTE, "first_seen": bad}), bad)

    def test_notes_from_before_the_labels_are_not_stored(self):
        self.assertIsNone(acquisition.parse({"landing_path": "/", "referrer_host": "www.google.com", "utm_campaign": "Jane Doe"}))
        for junk in ("text", None, [], 3):
            self.assertIsNone(acquisition.parse(junk))

    def test_off_by_default(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("ACQUISITION_TRACKING", None)
            self.assertFalse(acquisition.enabled())
            db = MagicMock()
            self.assertFalse(acquisition.save(db, "u1", NOTE))
            db.table.assert_not_called()

    def test_a_failed_write_never_raises(self):
        db = MagicMock()
        db.table.side_effect = Exception("column user_profiles.acquisition does not exist")
        with patch.dict(os.environ, {"ACQUISITION_TRACKING": "1"}):
            self.assertFalse(acquisition.save(db, "u1", NOTE))


class SignupTests(Base):
    def test_flag_off_saves_the_age_and_not_the_note(self):
        os.environ.pop("ACQUISITION_TRACKING", None)
        response = self.call("post", "lee", "/auth/age", json={**adult(), "acquisition": NOTE})
        self.assertEqual(response.json(), {"saved": True, "minor": False})
        self.assertNotIn("acquisition", self.row("user_profiles", U["lee"]))

    def test_flag_on_keeps_the_note_once(self):
        self.db.rows("user_profiles").append({"id": U["lee"], "acquisition": None})
        with patch.dict(os.environ, {"ACQUISITION_TRACKING": "1"}):
            self.assertEqual(self.call("post", "lee", "/auth/age", json={**adult(), "acquisition": NOTE}).status_code, 200)
            kept = self.row("user_profiles", U["lee"])["acquisition"]
            self.assertEqual(kept, STORED)
            # The age is once only, and a saved note is never overwritten.
            self.assertTrue(acquisition.save(self.db, U["lee"], NOTE) is False)
            self.assertEqual(self.row("user_profiles", U["lee"])["acquisition"], kept)

    def test_bad_attribution_never_fails_sign_up(self):
        with patch.dict(os.environ, {"ACQUISITION_TRACKING": "1"}):
            response = self.call("post", "kim", "/auth/age", json={**adult(), "acquisition": {"v": 2, "first_channel": 12, "signup_channel": ["x"]}})
        self.assertEqual(response.json(), {"saved": True, "minor": False})
        self.assertIsNone(self.row("user_profiles", U["kim"]).get("acquisition"))


if __name__ == "__main__":
    unittest.main()
