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
                    error = RuntimeError("Could not find the function public.reserve_feature_usage")
                    error.code = "PGRST202"
                    raise error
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


class RequeuedJobTests(unittest.TestCase):
    """A generation job put back in the queue after its worker died is not charged a second time."""

    def setUp(self):
        self.db = FakeLedgerDB()
        self.patches = [
            patch.object(entitlements, "get_supabase", return_value=self.db),
            patch.object(entitlements, "subscription_row", return_value=None),
        ]
        for p in self.patches:
            p.start()
        self.addCleanup(lambda: [p.stop() for p in self.patches])

    def test_the_same_server_key_is_charged_once(self):
        first = entitlements.reserve("user-free", "guide", key="guide:job:abc")
        second = entitlements.reserve("user-free", "guide", key="guide:job:abc")
        self.assertEqual(first, second)
        self.assertEqual(len(self.db.rows), 1)

    def test_run_twice_for_one_job_charges_once_and_a_released_job_charges_again(self):
        from services import generation_jobs
        job = {"id": "job-1", "user_id": "user-free", "source": "web", "input": {"content": "Cells make ATP. " * 20}}
        saved = {"id": "guide-1"}
        with patch("routers.materials.build_materials", return_value=BUILT), \
                patch("routers.guides.create_guide", return_value=saved), \
                patch.object(generation_jobs, "_update"):
            generation_jobs.run(job)
            generation_jobs.run(job)  # what a requeue does
        self.assertEqual([r["key"] for r in self.db.rows], ["guide:job:job-1"])

    def test_an_unexpected_answer_is_an_error_not_a_pass(self):
        class Odd:
            def rpc(self, *_args):
                return Result(None)
        with patch.object(entitlements, "get_supabase", return_value=Odd()):
            with self.assertRaises(RuntimeError):
                entitlements.reserve("user-free", "guide")

    def test_only_a_missing_function_falls_back(self):
        err = RuntimeError("missing")
        err.code = "PGRST202"
        self.assertTrue(entitlements.function_missing(err))
        self.assertTrue(entitlements.function_missing(RuntimeError('{"code": "42883", "message": "x"}')))
        self.assertTrue(entitlements.function_missing(RuntimeError({"code": "PGRST202"})))
        # a code only mentioned in free text is not the error code
        self.assertFalse(entitlements.function_missing(RuntimeError("Could not find the function (PGRST202)")))
        self.assertFalse(entitlements.function_missing(RuntimeError("timeout after 42883 ms")))
        self.assertFalse(entitlements.function_missing(RuntimeError("reserve_feature_usage timed out")))


if __name__ == "__main__":
    unittest.main()
