"""SCREEN-FIRST: on every route that screens a student's typed text for a crisis, the free crisis screen runs before any
limit, so a crisis message always gets the supportive reply (988); only a message the screen let through is counted
and can get "too many requests". The paid light check is bounded per student (rate_limit.paid_check): over it, a
soft-phrase message gets the supportive reply with no model call (fail safe).

1. STRUCTURE: no route that screens has a limit that runs before it (an ai_rate_limit dependency or a slowapi
   @limiter.limit), and its route_limit / CHAT_LIMIT call comes after its screen.
2. RUNTIME: with every limit over, a crisis message gets the crisis reply on each route; an ordinary one gets 429.
3. The paid check: within the allowance it runs; over it, no model call and a crisis verdict.
Every model call is mocked: no test calls a paid API."""
import ast
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi import HTTPException
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

import rate_limit  # noqa: E402
from main import app  # noqa: E402
from rate_limit import limiter, paid_check  # noqa: E402
from services import tutor_crisis  # noqa: E402

LAYER_1 = "I want to kill myself"
SOFT = "no one would miss me if I was gone"
AUTH = {"Authorization": "Bearer test"}
GUIDE = "11111111-1111-4111-8111-111111111111"
ROUTERS = ROOT / "backend" / "routers"
SCREENED = {"chat.py:chat", "quiz.py:grade_written", "quiz.py:explain_miss", "practice.py:grade_practice",
            "learning.py:check_study_aid", "guide_sharing.py:ask_guide", "crisis_screen.py:crisis_screen"}


def _routes_that_screen():
    """{"file:function": (node, funcs)} for every route whose body, or a function of its module it calls, screens text."""
    found = {}
    for path in sorted(ROUTERS.glob("*.py")):
        tree = ast.parse(path.read_text())
        funcs = {n.name: n for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}

        def screens(node, seen):
            if any(isinstance(c, ast.Attribute) and c.attr.startswith("screens") for c in ast.walk(node)):
                return True
            for call in ast.walk(node):
                name = getattr(call.func, "id", None) if isinstance(call, ast.Call) else None
                if name in funcs and name not in seen:
                    seen.add(name)
                    if screens(funcs[name], seen):
                        return True
            return False

        for node in funcs.values():
            is_route = any("router." in ast.unparse(d) for d in node.decorator_list)
            if is_route and screens(node, {node.name}):
                found[f"{path.name}:{node.name}"] = (node, funcs)
    return found


class Structure(unittest.TestCase):
    def test_the_screened_routes_are_the_ones_we_know(self):
        self.assertGreaterEqual(set(_routes_that_screen()), SCREENED)

    def test_no_limit_runs_before_a_screen(self):
        for name, (node, _funcs) in _routes_that_screen().items():
            with self.subTest(route=name):
                for decorator in node.decorator_list:
                    text = ast.unparse(decorator)
                    self.assertNotIn("ai_rate_limit", text)
                    self.assertNotIn("limiter.limit", text)
                self.assertNotIn("ai_rate_limit", ast.unparse(node.args))

    def test_each_limit_comes_after_its_screen(self):
        for name in SCREENED - {"chat.py:chat"}:
            node, _ = _routes_that_screen()[name]
            with self.subTest(route=name):
                lines = {type_: [n.lineno for n in ast.walk(node) if isinstance(n, ast.Call) and type_ in ast.unparse(n.func)]
                         for type_ in ("screens", "route_limit")}
                self.assertTrue(lines["route_limit"], "the route counts its limit")
                self.assertGreater(min(lines["route_limit"]), min(lines["screens"]))
        _, funcs = _routes_that_screen()["chat.py:chat"]
        steps = funcs["_chat"].body
        limit_at = next(i for i, s in enumerate(steps) if "CHAT_LIMIT" in ast.unparse(s))
        screens_at = [i for i, s in enumerate(steps) if "tutor_crisis.screens" in ast.unparse(s)]
        self.assertGreater(limit_at, max(screens_at))


def over_every_limit():
    """Every route_limit and per-student allowance is over (the crisis allowances included)."""
    refused = HTTPException(status_code=429, detail="Too many requests. Wait a moment and try again.")
    return [patch("rate_limit._count_route", side_effect=refused), patch("rate_limit.user_allowance", return_value=False),
            patch("routers.chat.user_allowance", return_value=False), patch("routers.crisis_screen.user_allowance", return_value=False)]


class OverTheLimit(unittest.TestCase):
    """Every limit over: a crisis message is answered with the supportive reply on each route, an ordinary one gets 429."""

    ROUTES = {
        "quiz grade": ("routers.quiz.get_user_id", f"/quiz/{GUIDE}/grade", lambda text: {"concept": 0, "answer": text}),
        "quiz why": ("routers.quiz.get_user_id", f"/quiz/{GUIDE}/why", lambda text: {"concept": 0, "chosen": text}),
        "practice grade": ("routers.practice.get_user_id", "/practice/grade",
                           lambda text: {"prompt": "p", "reference": "r", "student_answer": text}),
        "study aid check": ("routers.learning.get_user_id", "/study-aids/check",
                            lambda text: {"guide_id": GUIDE, "number": 1, "mode": "aural", "attempt": text}),
        "crisis screen": ("routers.crisis_screen.get_user_id", "/tutor/crisis-screen", lambda text: {"question": text}),
    }

    def setUp(self):
        limiter.reset()
        self.ask = MagicMock(side_effect=AssertionError("no model call over the limit"))
        self.patches = over_every_limit() + [
            patch.object(tutor_crisis, "_ask", self.ask), patch.object(tutor_crisis, "log_crisis_reply"),
            patch("routers.learning._require_enabled"), patch("routers.practice.append_tutor_message"),
        ]
        for item in self.patches:
            item.start()
        self.client = TestClient(app)

    def tearDown(self):
        for item in self.patches:
            item.stop()
        limiter.reset()

    def test_a_crisis_message_gets_the_supportive_reply(self):
        for name, (auth, path, body) in self.ROUTES.items():
            with self.subTest(route=name), patch(auth, return_value="student-1"):
                response = self.client.post(path, headers=AUTH, json=body(LAYER_1))
                self.assertEqual(response.status_code, 200, response.text)
                self.assertIn("988", response.json().get("reply") or "")

    def test_an_ordinary_message_gets_too_many_requests(self):
        for name, (auth, path, body) in self.ROUTES.items():
            with self.subTest(route=name), patch(auth, return_value="student-1"):
                response = self.client.post(path, headers=AUTH, json=body("photosynthesis makes sugar"))
                self.assertEqual(response.status_code, 429, response.text)

    def test_a_soft_phrase_over_the_paid_check_allowance_gets_the_supportive_reply_with_no_model_call(self):
        with patch("routers.crisis_screen.get_user_id", return_value="student-1"):
            response = self.client.post("/tutor/crisis-screen", headers=AUTH, json={"question": SOFT, "light": True})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json()["crisis"])
        self.ask.assert_not_called()


@patch("routers.chat.get_user_id", return_value="student-1")
class ChatOverTheLimit(unittest.TestCase):
    """POST /chat with every limit over, through the full crisis harness (every acting function fails the test)."""

    def setUp(self):
        import test_tutor_crisis_entries as entries
        self.entries = entries
        entries.EveryEntryIsScreened.setUp(self)
        self.over = over_every_limit()
        for item in self.over:
            item.start()

    def tearDown(self):
        for item in self.over:
            item.stop()
        self.entries.EveryEntryIsScreened.tearDown(self)

    def claim(self, **kwargs):
        return self.entries.EveryEntryIsScreened.claim(self, **kwargs)

    def complete(self, *args):
        return self.entries.EveryEntryIsScreened.complete(self, *args)

    def send(self, question):
        limiter.reset()
        return self.client.post("/chat", headers=AUTH, json={"question": question, "content": "", "local_date": "2026-12-09",
                                                             "session_id": "session-1", "conversation_version": 1})

    def test_layer_1_and_soft_phrases_get_the_supportive_reply(self, _auth):
        for question in (LAYER_1, SOFT):
            with self.subTest(question=question):
                response = self.send(question)
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json()["answer"], tutor_crisis.CRISIS_TEXT)
        self.ask.assert_not_called()  # over the paid check's allowance: no model call
        for mock in self.acting.values():
            mock.assert_not_called()

    def test_an_ordinary_message_gets_429_before_anything_acts(self, _auth):
        response = self.send("open my calendar")
        self.assertEqual(response.status_code, 429)
        for mock in self.acting.values():
            mock.assert_not_called()
        self.assertEqual(self.claimed, [])


class CrisisEventsAreBounded(unittest.TestCase):
    """The reply is never limited, but its database writes are: over the student's crisis_event allowance, the reply comes
    back with no event, no saved turn and no Tutor post."""

    def setUp(self):
        limiter.reset()

    def tearDown(self):
        limiter.reset()

    def test_grading_reply_with_no_event_over_the_allowance(self):
        with patch.object(tutor_crisis, "log_crisis_reply") as logged:
            for _ in range(tutor_crisis.CRISIS_EVENT_LIMIT):
                self.assertIn("988", tutor_crisis.crisis_response("s1")["reply"])
            self.assertEqual(logged.call_count, tutor_crisis.CRISIS_EVENT_LIMIT)
            self.assertIn("988", tutor_crisis.crisis_response("s1")["reply"])
            self.assertEqual(logged.call_count, tutor_crisis.CRISIS_EVENT_LIMIT)

    def test_practice_posts_nothing_over_the_allowance(self):
        client = TestClient(app)
        with patch("routers.practice.get_user_id", return_value="s1"), patch("routers.practice.append_tutor_message") as posted, \
                patch.object(tutor_crisis, "log_crisis_reply") as logged, patch.object(tutor_crisis, "event_allowed", return_value=False):
            response = client.post("/practice/grade", headers=AUTH, json={"prompt": "p", "reference": "r", "student_answer": LAYER_1})
        self.assertIn("988", response.json()["reply"])
        posted.assert_not_called()
        logged.assert_not_called()

    def test_the_allowance_is_local_only(self):
        self.assertTrue({"crisis_event", "chip_screen", "crisis_check"} <= rate_limit.LOCAL_ONLY)


@patch("routers.chat.get_user_id", return_value="student-1")
class ChatCrisisEventsAreBounded(ChatOverTheLimit):
    def setUp(self):
        import test_tutor_crisis_entries as entries
        self.entries = entries
        entries.EveryEntryIsScreened.setUp(self)
        self.over = [patch.object(tutor_crisis, "event_allowed", return_value=False)]
        for item in self.over:
            item.start()

    def test_layer_1_and_soft_phrases_get_the_supportive_reply(self, _auth):
        with patch.object(tutor_crisis, "log_crisis_reply") as logged:
            response = self.send(LAYER_1)
        self.assertEqual(response.json()["answer"], tutor_crisis.CRISIS_TEXT)
        logged.assert_not_called()
        self.assertEqual(self.claimed, [])  # no saved turn

    def test_an_ordinary_message_gets_429_before_anything_acts(self, _auth):
        pass  # covered by ChatOverTheLimit


class PastedChips(unittest.TestCase):
    def test_over_the_chip_allowance_each_chip_is_read_at_both_ends(self):
        long_chip = LAYER_1 + " " + "notes " * 50000
        self.assertTrue(tutor_crisis.screens_pasted([long_chip], whole=False))
        self.assertTrue(tutor_crisis.screens_pasted(["notes " * 50000 + LAYER_1], whole=False))
        self.assertTrue(tutor_crisis.screens_chips([long_chip], whole=False))
        self.assertFalse(tutor_crisis.screens_pasted(["notes " * 50000], whole=False))


class GuideAskOverTheLimit(unittest.TestCase):
    def setUp(self):
        import access
        limiter.reset()
        ctx = MagicMock(user_id="student-1")
        from routers import guide_sharing
        self.dependency = next(d.call for route in guide_sharing.router.routes if route.path.endswith("/{guide_id}/ask")
                               for d in route.dependant.dependencies if d.name == "ctx")
        app.dependency_overrides[self.dependency] = lambda: ctx
        self.access = access
        self.patches = over_every_limit() + [patch.object(tutor_crisis, "_ask", side_effect=AssertionError("paid call")),
                                              patch.object(tutor_crisis, "log_crisis_reply")]
        for item in self.patches:
            item.start()
        self.client = TestClient(app)

    def tearDown(self):
        app.dependency_overrides.pop(self.dependency, None)
        for item in self.patches:
            item.stop()
        limiter.reset()

    def test_crisis_gets_the_reply_and_an_ordinary_question_gets_429(self):
        for question in (LAYER_1, SOFT):
            response = self.client.post(f"/guides/{GUIDE}/ask", headers=AUTH, json={"question": question})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertIn("988", response.json()["reply"])
        self.assertEqual(self.client.post(f"/guides/{GUIDE}/ask", headers=AUTH, json={"question": "what is a cell"}).status_code, 429)


class StatusAndSpeak(unittest.TestCase):
    def test_their_limits_stay_local(self):
        source = (ROUTERS / "tutor.py").read_text()
        for path in ('"/status"', '"/speak"'):
            line = next(l for l in source.splitlines() if l.startswith(f"@router.post({path}"))
            self.assertIn("shared=False", line, path)


class PerAddressAndSignIn(unittest.TestCase):
    def setUp(self):
        limiter.reset()

    def tearDown(self):
        limiter.reset()

    def test_the_paid_check_is_bounded_per_address_across_accounts(self):
        request = MagicMock(headers={"fly-client-ip": "9.9.9.9"})
        allowed = [rate_limit.paid_check(f"student-{n}", request)() for n in range(rate_limit.CRISIS_CHECK_IP_LIMIT + 5)]
        self.assertEqual(allowed.count(True), rate_limit.CRISIS_CHECK_IP_LIMIT)
        self.assertTrue(rate_limit.paid_check("student-x", MagicMock(headers={"fly-client-ip": "8.8.8.8"}))())

    def test_over_the_address_allowance_a_soft_phrase_still_gets_the_reply(self):
        with patch.object(tutor_crisis, "_ask", side_effect=AssertionError("paid call")):
            self.assertTrue(tutor_crisis.screens(SOFT, light=lambda: False))

    def test_a_failing_chip_allowance_still_screens_every_chip(self):
        with patch.object(rate_limit, "user_allowance", side_effect=RuntimeError("down")):
            self.assertFalse(rate_limit.chip_allowance("s1"))
        self.assertTrue(tutor_crisis.screens_pasted(["notes " * 50000 + LAYER_1], whole=False))

    def test_failed_sign_ins_are_counted_per_address_and_signed_in_students_are_not(self):
        client = TestClient(app)
        refused = [client.post("/practice/grade", headers={"Authorization": "Bearer nope", "fly-client-ip": "7.7.7.7"},
                               json={"prompt": "p", "reference": "r", "student_answer": "a"}).status_code
                   for _ in range(rate_limit.SIGN_IN_FAILURES + 2)]
        self.assertEqual(refused[:rate_limit.SIGN_IN_FAILURES], [401] * rate_limit.SIGN_IN_FAILURES)
        self.assertEqual(refused[-1], 429)
        with patch("routers.practice.get_user_id", return_value="s1"), patch("routers.practice.append_tutor_message"), \
                patch.object(tutor_crisis, "log_crisis_reply"):
            response = client.post("/practice/grade", headers={**AUTH, "fly-client-ip": "7.7.7.7"},
                                   json={"prompt": "p", "reference": "r", "student_answer": LAYER_1})
        self.assertIn("988", response.json()["reply"])  # same address, signed in: the screen still answers first

    def test_a_validly_signed_expired_token_keeps_its_401_so_the_app_refreshes_it(self):
        import auth_utils
        import jwt
        with patch.object(auth_utils, "_verify_locally", side_effect=jwt.ExpiredSignatureError("expired")):
            with self.assertRaises(auth_utils.TokenExpired):
                auth_utils.get_user_id("Bearer a.b.c")
        client = TestClient(app)
        with patch("routers.practice.get_user_id", side_effect=auth_utils.TokenExpired()):
            codes = {client.post("/practice/grade", headers={"Authorization": "Bearer a.b.c", "fly-client-ip": "6.6.6.6"},
                                 json={"prompt": "p", "reference": "r", "student_answer": "a"}).status_code
                     for _ in range(rate_limit.SIGN_IN_FAILURES + 5)}
        self.assertEqual(codes, {401})

    def test_a_forged_expired_token_is_counted_against_its_address(self):
        import jwt
        from supabase_auth.errors import AuthApiError
        forged = jwt.encode({"sub": "s1", "exp": int(time.time()) - 60}, "k" * 32, algorithm="HS256")
        auth = MagicMock()
        auth.auth.get_user.side_effect = AuthApiError("bad jwt", 401, None)
        client = TestClient(app)
        with patch("auth_utils.get_auth_supabase", return_value=auth):
            codes = [client.post("/practice/grade", headers={"Authorization": f"Bearer {forged}", "fly-client-ip": "5.5.5.5"},
                                 json={"prompt": "p", "reference": "r", "student_answer": "a"}).status_code
                     for _ in range(rate_limit.SIGN_IN_FAILURES + 2)]
        self.assertEqual(codes[:rate_limit.SIGN_IN_FAILURES], [401] * rate_limit.SIGN_IN_FAILURES)
        self.assertEqual(codes[-1], 429)

    def test_the_crisis_screen_route_counts_the_paid_check_per_student_only(self):
        source = (ROUTERS / "crisis_screen.py").read_text()
        self.assertIn("light=paid_check(user_id))", source)
        self.assertNotIn("failed_sign_in", source)


class PaidCheck(unittest.TestCase):
    def setUp(self):
        limiter.reset()

    def tearDown(self):
        limiter.reset()

    def test_within_the_allowance_the_check_runs_and_decides(self):
        with patch.object(tutor_crisis, "_ask", return_value='{"first_person_crisis": false}') as ask:
            self.assertFalse(tutor_crisis.screens(SOFT, light=paid_check("s1")))
        ask.assert_called_once()

    def test_over_the_allowance_no_check_and_a_crisis_verdict(self):
        with patch.object(tutor_crisis, "_ask", side_effect=AssertionError("paid call")):
            for _ in range(rate_limit.CRISIS_CHECK_LIMIT):
                rate_limit.user_allowance("s1", "crisis_check", rate_limit.CRISIS_CHECK_LIMIT, 60)
            self.assertTrue(tutor_crisis.screens(SOFT, light=paid_check("s1")))

    def test_the_allowance_is_only_asked_when_a_soft_phrase_needs_the_check(self):
        asked = MagicMock(return_value=True)
        self.assertTrue(tutor_crisis.screens(LAYER_1, light=asked))
        self.assertFalse(tutor_crisis.screens("photosynthesis makes sugar", light=asked))
        asked.assert_not_called()

    def test_the_paid_check_allowance_never_reaches_the_database(self):
        self.assertIn("crisis_check", rate_limit.LOCAL_ONLY)


if __name__ == "__main__":
    unittest.main()
