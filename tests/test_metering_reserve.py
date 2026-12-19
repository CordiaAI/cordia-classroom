"""Plan metering: a repeated client request_id is never a free build, and usage is reserved atomically up front."""
import os
import sys
import threading
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(__file__)), "backend"))

from main import app  # noqa: E402
from services import entitlements  # noqa: E402

BUILT = {"notes": "- n", "study_guide": "Q1: a\nA1: b", "flashcards": None, "empty": False}


class Result:
    def __init__(self, data):
        self.data = data

    def execute(self):
        return self


class FakeLedgerDB:
    """The usage_ledger functions the backend calls, with the database's rules: one lock, a unique key."""

    def __init__(self, with_reserve=True):
        self.rows = []
        self.lock = threading.Lock()
        self.with_reserve = with_reserve

    def rpc(self, name, params):
        with self.lock:
            if name == "reserve_feature_usage":
                if not self.with_reserve:
                    raise RuntimeError("Could not find the function public.reserve_feature_usage (PGRST202)")
                used = sum(1 for r in self.rows if r["feature"] == params["p_feature"])
                if any(r["key"] == params["p_request_key"] for r in self.rows):
                    return Result(True)
                if used >= params["p_limit"]:
                    return Result(False)
                self.rows.append({"feature": params["p_feature"], "key": params["p_request_key"]})
                return Result(True)
            if name == "release_feature_usage":
                self.rows = [r for r in self.rows if r["key"] != params["p_request_key"]]
                return Result(None)
            if name == "record_feature_usage":
                if not any(r["key"] == params["p_request_key"] for r in self.rows) or not params["p_request_key"]:
                    self.rows.append({"feature": params["p_feature"], "key": params["p_request_key"]})
                return Result(True)
            if name == "feature_usage_counts":
                feats = {}
                for r in self.rows:
                    feats[r["feature"]] = feats.get(r["feature"], 0) + 1
                return Result([{"feature": f, "used": n} for f, n in feats.items()])
        raise AssertionError(name)

    def table(self, _name):
        raise AssertionError("no table reads expected")


class GenerateMeteringTests(unittest.TestCase):
    def setUp(self):
        self.db = FakeLedgerDB()
        self.client = TestClient(app, raise_server_exceptions=False)
        limiter = app.state.limiter
        self.addCleanup(setattr, limiter, "enabled", limiter.enabled)
        limiter.enabled = False  # the per-IP rate limit has its own tests
        self.patches = [
            patch.object(entitlements, "get_supabase", return_value=self.db),
            patch.object(entitlements, "subscription_row", return_value=None),
            patch("routers.materials.get_user_id", return_value="user-free"),
            patch("routers.materials.build_materials", return_value=BUILT),
        ]
        for p in self.patches:
            p.start()
        self.addCleanup(lambda: [p.stop() for p in self.patches])

    def post(self, request_id="same-id"):
        return self.client.post("/generate", json={"content": "Cells make ATP. " * 20, "request_id": request_id})

    def test_fourth_free_guide_is_refused_even_when_the_request_id_is_reused(self):
        for _ in range(3):
            self.assertEqual(self.post().status_code, 200)
        refused = self.post()
        self.assertEqual(refused.status_code, 402)
        self.assertEqual(refused.json()["detail"]["code"], "limit_reached")
        self.assertEqual(len(self.db.rows), 3)

    def test_unlimited_accounts_are_never_stopped(self):
        with patch.dict(os.environ, {"UNLIMITED_USER_IDS": "user-free"}):
            for _ in range(6):
                self.assertEqual(self.post().status_code, 200)

    def test_a_failed_build_gives_the_use_back(self):
        with patch("routers.materials.build_materials", side_effect=RuntimeError("model down")):
            self.assertEqual(self.client.post("/generate", json={"content": "Cells make ATP. " * 20}).status_code, 500)
        self.assertEqual(self.db.rows, [])

    def test_an_empty_result_is_not_charged(self):
        with patch("routers.materials.build_materials", return_value={"notes": "none", "study_guide": None, "flashcards": None, "empty": True}):
            self.assertEqual(self.post().status_code, 200)
        self.assertEqual(self.db.rows, [])

    def test_parallel_requests_cannot_overshoot_the_limit(self):
        results = []

        def go():
            try:
                entitlements.reserve("user-free", "guide")
                results.append("ok")
            except entitlements.LimitReached:
                results.append("refused")

        threads = [threading.Thread(target=go) for _ in range(10)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual(results.count("ok"), 3)
        self.assertEqual(results.count("refused"), 7)

    def test_before_the_migration_it_still_charges_under_a_server_key(self):
        self.db.with_reserve = False
        for _ in range(3):
            self.assertEqual(self.post().status_code, 200)
        self.assertEqual(self.post().status_code, 402)
        self.assertEqual(len({r["key"] for r in self.db.rows}), 3)


if __name__ == "__main__":
    unittest.main()
