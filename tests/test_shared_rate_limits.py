"""SCALE1: rate limits shared by every server (SHARED_RATE_LIMITS=1, public.rate_take), and the crisis paths never limited.

1. The shared count: off by default (no database call); on, the database's answer decides; any failure counts in this
   process instead and the database is left alone for FALLBACK_SECONDS. A database problem never refuses a request.
2. The crisis screen's allowances (LOCAL_ONLY) never reach the database, and their names still match the crisis files.
3. A route limit runs before the route's own crisis screen, so every route that screens keeps its limit in this process
   (ai_rate_limit(..., shared=False)): no crisis reply ever waits on the shared count.
4. The SQL: security definer, empty search_path, callable by the service role only.
Every model call is mocked: no test calls a paid API."""
import ast
import os
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi import HTTPException

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

from rate_limit import LOCAL_ONLY, ai_rate_limit, limiter, user_allowance  # noqa: E402
from routers import chat  # noqa: E402

SQL = (ROOT / "supabase" / "migrations" / "20261223210000_shared_rate_limits.sql").read_text()


def database(answer=True, error=None):
    db = MagicMock()
    call = db.rpc.return_value.execute
    if error:
        call.side_effect = error
    else:
        call.return_value = MagicMock(data=answer)
    return db


class SharedCount(unittest.TestCase):
    def setUp(self):
        limiter.reset()

    def tearDown(self):
        limiter.reset()

    def test_off_by_default_never_asks_the_database(self):
        db = database()
        with patch.dict(os.environ, {"SHARED_RATE_LIMITS": ""}), patch("database.get_supabase", return_value=db):
            self.assertTrue(user_allowance("s1", "notes", 2, 60))
        db.rpc.assert_not_called()

    def test_on_the_database_decides(self):
        for answer in (True, False):
            with self.subTest(answer=answer):
                db = database(answer)
                with patch.dict(os.environ, {"SHARED_RATE_LIMITS": "1"}), patch("database.get_supabase", return_value=db):
                    self.assertIs(user_allowance("s1", "notes", 5, 60, cost=2), answer)
                db.rpc.assert_called_once_with("rate_take", {"p_key": "u:notes:s1", "p_window_seconds": 60, "p_limit": 5, "p_cost": 2})

    def test_a_failure_counts_locally_and_leaves_the_database_alone_for_a_while(self):
        db = database(error=RuntimeError("down"))
        with patch.dict(os.environ, {"SHARED_RATE_LIMITS": "1"}), patch("database.get_supabase", return_value=db):
            self.assertTrue(user_allowance("s1", "notes", 2, 60))
            self.assertTrue(user_allowance("s1", "notes", 2, 60))
            self.assertFalse(user_allowance("s1", "notes", 2, 60))  # the local window still holds
        self.assertEqual(db.rpc.call_count, 1)

    def test_a_slow_database_counts_locally_within_the_wait(self):
        db = MagicMock()
        db.rpc.return_value.execute.side_effect = lambda: time.sleep(2)
        with patch.dict(os.environ, {"SHARED_RATE_LIMITS": "1"}), patch("database.get_supabase", return_value=db), \
                patch("rate_limit.SHARED_WAIT_SECONDS", 0.1):
            started = time.monotonic()
            self.assertTrue(user_allowance("s1", "notes", 2, 60))
        self.assertLess(time.monotonic() - started, 1)

    def test_an_answer_that_is_not_yes_or_no_counts_locally(self):
        for answer in (None, [], {}, "true", 1):
            with self.subTest(answer=answer):
                limiter.reset()
                with patch.dict(os.environ, {"SHARED_RATE_LIMITS": "1"}), patch("database.get_supabase", return_value=database(answer)):
                    self.assertTrue(user_allowance("s1", "notes", 2, 60))

    def test_arguments_the_database_would_refuse_are_never_sent(self):
        db = database(False)
        with patch.dict(os.environ, {"SHARED_RATE_LIMITS": "1"}), patch("database.get_supabase", return_value=db):
            self.assertTrue(user_allowance("s1", "notes", 5, 100000))
            self.assertTrue(user_allowance("s1", "notes", 2000, 60, cost=1500))
        db.rpc.assert_not_called()

    def test_the_route_limit_is_shared_too(self):
        request = MagicMock(headers={}, scope={"route": MagicMock(path="/notes")}, client=MagicMock(host="1.2.3.4"))
        check = ai_rate_limit(3, 60)
        with patch.dict(os.environ, {"SHARED_RATE_LIMITS": "1"}), patch("database.get_supabase", return_value=database(False)):
            with self.assertRaises(HTTPException) as raised:
                check(request)
        self.assertEqual(raised.exception.status_code, 429)
        with patch.dict(os.environ, {"SHARED_RATE_LIMITS": "1"}), patch("database.get_supabase", return_value=database(True)):
            for _ in range(5):
                check(request)  # the database allows it; the local window is not counted

    def test_the_crisis_allowances_never_reach_the_database(self):
        db = database(False)
        with patch.dict(os.environ, {"SHARED_RATE_LIMITS": "1"}), patch("database.get_supabase", return_value=db):
            for name in LOCAL_ONLY:
                self.assertTrue(user_allowance("s1", name, 30, 60), name)
        db.rpc.assert_not_called()

    def test_the_local_only_names_are_the_crisis_files_own(self):
        screen = (ROOT / "backend" / "routers" / "crisis_screen.py").read_text()
        self.assertIn('user_allowance(user_id, "crisis_screen", ', screen)
        self.assertEqual(chat.OVERSIZED_ALLOWANCE, "chat_oversized_crisis")
        from routers import voice_quiz
        self.assertEqual(voice_quiz.SCREEN_ALLOWANCE, "voice_quiz_screen")
        self.assertEqual(LOCAL_ONLY, {"crisis_screen", chat.OVERSIZED_ALLOWANCE, voice_quiz.SCREEN_ALLOWANCE})


class CrisisRoutesCountLocally(unittest.TestCase):
    """A route limit is a dependency, so it runs before the route's own crisis screen: on every route that screens (its
    body, or a function of its module it calls, mentions a crisis), the limit must stay in this process."""

    def test_every_route_that_screens_keeps_its_limit_local(self):
        found = set()
        for path in sorted((ROOT / "backend" / "routers").glob("*.py")):
            tree = ast.parse(path.read_text())
            funcs = {n.name: n for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}

            def screens(node, seen):
                if "crisis" in ast.unparse(node):
                    return True
                for call in ast.walk(node):
                    name = getattr(call.func, "id", None) if isinstance(call, ast.Call) else None
                    if name in funcs and name not in seen:
                        seen.add(name)
                        if screens(funcs[name], seen):
                            return True
                return False

            for node in funcs.values():
                limits = [d for d in node.decorator_list if "ai_rate_limit(" in ast.unparse(d)]
                if limits and screens(node, {node.name}):
                    found.add(f"{path.name}:{node.name}")
                    self.assertIn("shared=False", ast.unparse(limits[0]), f"{path.name}:{node.name}")
        self.assertGreaterEqual(found, {"quiz.py:grade_written", "quiz.py:explain_miss", "practice.py:grade_practice",
                                        "learning.py:check_study_aid", "guide_sharing.py:ask_guide", "tutor.py:tutor_speak"})

    def test_a_local_route_limit_never_asks_the_database(self):
        request = MagicMock(headers={}, scope={"route": MagicMock(path="/grade")}, client=MagicMock(host="1.2.3.4"))
        db = database(False)
        with patch.dict(os.environ, {"SHARED_RATE_LIMITS": "1"}), patch("database.get_supabase", return_value=db):
            ai_rate_limit(3, 60, shared=False)(request)
        db.rpc.assert_not_called()


class TheSql(unittest.TestCase):
    def test_only_the_service_role_can_count(self):
        self.assertIn("security definer", SQL)
        self.assertIn("set search_path = ''", SQL)
        self.assertIn("revoke execute on function public.rate_take(text, integer, integer, integer) from public, anon, authenticated;", SQL)
        self.assertIn("grant execute on function public.rate_take(text, integer, integer, integer) to service_role;", SQL)
        self.assertIn("revoke all on table public.rate_counters from public, anon, authenticated;", SQL)
        self.assertIn("if exists (select 1 from pg_namespace where nspname = 'cron')", SQL)


if __name__ == "__main__":
    unittest.main()
