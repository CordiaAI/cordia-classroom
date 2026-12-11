"""GET /guides/ids: ids only, only the signed-in student's own, user taken from the token."""
from pathlib import Path
import os
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
os.environ.setdefault("SUPABASE_KEY", "test-key")

from fastapi import HTTPException  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import main  # noqa: E402
import rate_limit  # noqa: E402
from fake_supabase import FakeDB, route_patches  # noqa: E402

ANA = "aaaaaaaa-0000-4000-8000-000000000001"
BEN = "bbbbbbbb-0000-4000-8000-000000000002"
IDS = {"ana": ANA, "ben": BEN}


def who(header):
    name = (header or "").split(" ", 1)[-1]
    if name not in IDS:
        raise HTTPException(status_code=401, detail="Sign in")
    return IDS[name]


class GuideIdsTests(unittest.TestCase):
    def setUp(self):
        rate_limit._hits.clear()
        self.db = FakeDB()
        self.db.rows("study_guides").extend([
            {"id": "10000000-0000-4000-8000-000000000001", "user_id": ANA, "title": "A1", "notes": "secret"},
            {"id": "10000000-0000-4000-8000-000000000002", "user_id": BEN, "title": "B1"},
            {"id": "10000000-0000-4000-8000-000000000003", "user_id": ANA, "title": "A2"},
        ])
        self.patches = route_patches(("guides",), who, self.db)
        for p in self.patches:
            p.start()
        self.client = TestClient(main.app, raise_server_exceptions=False)

    def tearDown(self):
        for p in self.patches:
            p.stop()

    def get(self, name=None, path="/guides/ids"):
        headers = {"Authorization": f"Bearer {name}"} if name else {}
        return self.client.get(path, headers=headers)

    def test_no_token_is_401(self):
        self.assertEqual(self.get().status_code, 401)
        self.assertEqual(self.get("nobody").status_code, 401)

    def test_only_the_signed_in_students_ids_and_nothing_else(self):
        response = self.get("ana")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"ids": ["10000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000003"]})
        self.assertEqual(self.get("ben").json(), {"ids": ["10000000-0000-4000-8000-000000000002"]})

    def test_a_user_id_in_the_request_is_ignored(self):
        response = self.get("ben", f"/guides/ids?user_id={ANA}")
        self.assertEqual(response.json(), {"ids": ["10000000-0000-4000-8000-000000000002"]})


if __name__ == "__main__":
    unittest.main()
