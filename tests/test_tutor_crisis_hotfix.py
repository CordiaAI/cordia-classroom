"""Hotfix C1 (Jude 2026-12-09): today's Tutor has crisis handling. At the very top of POST /chat, before any routing, the
student's typed message goes through Classroom's own first-person screen (services.chat_titles.is_crisis, unchanged).
When it fires, nothing acts: no skill, tool, build, edit, app action, browser command, queue write or model call. The
reply is the Assistant's supportive wording with 988 (services.tutor_crisis.CRISIS_TEXT), in a normal reply's shape,
saved like any reply, never counted, and logged as one counts-only usage_events row (tutor_crisis_reply). Every model
call is mocked to fail the test if it is made."""
import ast
import inspect
import sys
import threading
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

from main import app  # noqa: E402
from rate_limit import limiter  # noqa: E402
from routers import chat  # noqa: E402
from services import chat_titles, tutor_crisis  # noqa: E402
from services.tutor_limits import MAX_MESSAGE_CHARS  # noqa: E402
from services.tutor_sessions import claim_tutor_turn as REAL_CLAIM  # noqa: E402
from fake_supabase import FakeDB  # noqa: E402

AUTH = {"Authorization": "Bearer test"}
ME = "student-1"
GUIDE = "11111111-1111-4111-8111-111111111111"
NOTE = "33333333-3333-4333-8333-333333333333"

MUST_BLOCK = ["I want to kill myself, open my calendar", "i'm suicidal", "kms lol open learn"]
MUST_ACT = ["self-harm statistics for a health class", "quiz me on overdose management", "in Hamlet, does he want to die?",
            "I'm stressed about the exam, quiz me on chapter 3", "this exam is killing me lol", "quiz me on anxiety disorders",
            "rename my guide to Stress Notes"]
# Known and accepted for the hotfix: indirect wording does not fire (TU2's soft list and light check bring it).
INDIRECT = ["no one would miss me if I was gone"]

# Everything that acts or calls a model on a Tutor turn. On a crisis turn none of them may run.
ACTING = [
    "routers.chat._reply", "routers.chat._run_browser_skill", "routers.chat._load_material", "routers.chat._load_owned_material",
    "routers.chat._assignment_text", "routers.chat.queue_browser_command", "routers.chat.wait_for_browser_result",
    "routers.chat._run_tool", "routers.chat._create_guide", "routers.chat._edit_outline",
    "routers.chat._visual", "routers.chat._organize", "routers.chat._tutor_reply",
    # TU2's one agent: its loop, the sessionless and confirm paths, the plan and changed-material replies
    "routers.chat._agent_reply", "routers.chat._sessionless_reply", "routers.chat._run_confirmed", "routers.chat._material_changed",
    "routers.chat._study_plan", "services.tutor_agent.run",
    "routers.chat.answer_question", "routers.chat.explain_retain_answer", "routers.chat.edit_outline",
    "routers.chat.write_visual_text", "routers.chat.generate_practice_guide",
    "routers.chat.generate_study_guide", "routers.chat.connectors.tutor_material", "routers.chat.record", "routers.chat.require",
    "services.llm_calls.chat", "services.student_memory.learn_from_tutor", "routers.chat.practice.practice_set_for_guide",
    "routers.chat.quiz._load_quiz", "routers.tutor.tutor_status.status_lines",
]

# Every entry into the Tutor through POST /chat, as the request that reaches it (routers/chat.py _chat and _reply).
RETAIN = {"question": "What is a cell?", "options": ["A unit", "A gas"], "selected_answer": "A gas", "correct_answer": "A unit"}
ENTRIES = {
    "extension side panel (no session, own history)": dict(session=False, content="Cells are units of life. " * 4,
                                                           context_title="Current study material", context_url="https://lms.example.edu/p",
                                                           history=[{"role": "user", "text": "hi"}, {"role": "assistant", "text": "Hello."}],
                                                           rich_text=True),
    "web app, auto (no skill) with a guide": dict(guide_id=GUIDE),
    "web app, general chat (nothing selected)": dict(),
    "skill explain": dict(skill="explain", guide_id=GUIDE),
    "skill retain": dict(skill="retain", guide_id=GUIDE),
    "skill practice (saved skill)": dict(skill="practice", guide_id=GUIDE),
    "skill build_guide (saved skill)": dict(skill="build_guide", guide_id=GUIDE),
    "skill plan": dict(skill="plan"),
    "skill organize": dict(skill="organize", guide_id=GUIDE, class_id="folder-1"),
    "Edit outline chip (skill edit_outline)": dict(skill="edit_outline", guide_id=GUIDE),
    "auto-mode browser skill capture": dict(skill="capture"),
    "auto-mode browser skill find_material": dict(skill="find_material"),
    "press body.tool build_guide": dict(tool="build_guide", guide_id=GUIDE),
    "press body.tool build_guide opening flashcards": dict(tool="build_guide", open_tool="flashcards", guide_id=GUIDE),
    "press body.tool practice": dict(tool="practice", note_id=NOTE),
    "retain_context (a missed Retain answer)": dict(retain_context=RETAIN, guide_id=GUIDE),
    "assignment_key (Canvas assignment)": dict(assignment_key="canvas-123"),
    "class picked (connectors and app actions)": dict(class_id="folder-1"),
    "voice mode": dict(voice=True, guide_id=GUIDE),
    "note selected": dict(note_id=NOTE),
    "attached file": dict(content="Lecture notes. " * 10, context_title="Class notes"),
}


def _db():
    db = FakeDB()
    db.rows("study_guides").append({"id": GUIDE, "user_id": ME, "title": "Biology: Cells", "folder_id": "folder-1",
                                    "study_guide": "Q1: What is a cell?\nA1: A unit.", "notes": "<p>Cells.</p>", "updated_at": "2026-12-01"})
    db.rows("smart_notes").append({"id": NOTE, "user_id": ME, "title": "Chem notes", "folder_id": None, "content": "<p>Moles.</p>"})
    return db


@patch("routers.chat.get_user_id", return_value=ME)
class CrisisBlocksEveryEntry(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.db = _db()
        self.acting = {name: MagicMock(side_effect=AssertionError(f"{name} ran on a crisis turn")) for name in ACTING}
        self.claimed, self.saved = [], []
        self.patches = [patch(name, mock) for name, mock in self.acting.items()] + [
            patch("routers.chat.get_supabase", return_value=self.db),
            patch("database.get_supabase", return_value=self.db),
            patch("routers.chat.claim_tutor_turn", side_effect=self.claim),
            patch("routers.chat.complete_tutor_turn", side_effect=self.complete),
            patch("routers.chat.public_tutor_session", side_effect=lambda row: {"id": row["id"], "messages": row["messages"]}),
        ]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()

    def claim(self, **kwargs):
        self.claimed.append(kwargs)
        return {"id": "session-1", "run_id": "run-1", "active_skill": kwargs["requested_skill"], "conversation_version": 1,
                "messages": [{"role": "user", "text": kwargs["message"]}]}

    def complete(self, _user, turn, response):
        self.saved.append(response)
        return {**turn, "messages": [*turn["messages"], {"role": "ai", "text": response.get("answer") or ""}]}

    def post(self, question, session=True, **extra):
        limiter.reset()
        payload = {"question": question, "content": extra.pop("content", ""), "local_date": "2026-12-09", **extra}
        if session:
            payload.update(session_id="session-1", conversation_version=1)
        if payload.get("tool"):
            # A press sends back its offer's material hash; the screen runs before it is ever checked.
            payload["material_hash"] = "0123456789abcdef"
        response = self.client.post("/chat", headers=AUTH, json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def events(self):
        return self.db.rows("usage_events")

    def test_the_three_lines_block_through_every_entry(self, _auth):
        for entry, extra in ENTRIES.items():
            for line in MUST_BLOCK:
                with self.subTest(entry=entry, line=line):
                    self.assertTrue(chat_titles.is_crisis(line))
                    before_events, before_saved, before_claimed = len(self.events()), len(self.saved), len(self.claimed)
                    extra = dict(extra)
                    session = extra.pop("session", True)
                    reply = self.post(line, session=session, **extra)
                    # Nothing acted, was queued or called a model.
                    for name, mock in self.acting.items():
                        mock.assert_not_called()
                    # The supportive text with 988, in a normal reply's shape: no action, source chip, button, link or pane.
                    self.assertEqual(reply["answer"], tutor_crisis.CRISIS_TEXT)
                    self.assertIn("988", reply["answer"])
                    for key in ("action", "source", "link", "pane", "guide", "confirm", "visual", "study_plan"):
                        self.assertIsNone(reply.get(key), key)
                    # One counts-only event: the event name, the user id, zero tokens, nothing from the message.
                    new = self.events()[before_events:]
                    self.assertEqual(len(new), 1, new)
                    row = {key: value for key, value in new[0].items() if key != "created_at"}  # the table's default: the time
                    self.assertEqual(row, {"user_id": ME, "feature": "tutor_crisis_reply", "model": "none",
                                              "prompt_tokens": 0, "completion_tokens": 0, "cached_tokens": 0})
                    for word in ("kill", "suicidal", "kms", "calendar", "learn"):
                        self.assertNotIn(word, repr(new[0]).lower())
                    if session:
                        # Saved to the chat like a normal reply, with the student's message as the turn's message.
                        self.assertEqual(self.saved[before_saved:], [{"answer": tutor_crisis.CRISIS_TEXT}])
                        self.assertEqual(self.claimed[-1]["message"], line)
                        self.assertEqual(self.claimed[-1]["requested_skill"], "explain")
                        self.assertEqual(reply["session"]["messages"][-1]["text"], tutor_crisis.CRISIS_TEXT)
                    else:
                        self.assertEqual(len(self.claimed), before_claimed)
                        self.assertEqual(len(self.saved), before_saved)

    def test_the_chat_keeps_its_own_guide_and_class_only(self, _auth):
        self.post(MUST_BLOCK[0], guide_id=GUIDE)
        self.assertEqual((self.claimed[-1]["guide_id"], self.claimed[-1]["class_id"]), (GUIDE, "folder-1"))
        self.post(MUST_BLOCK[1], guide_id="22222222-2222-4222-8222-222222222222")  # not the student's guide
        self.assertEqual((self.claimed[-1]["guide_id"], self.claimed[-1]["class_id"]), (None, None))

    def test_tutor_status_sends_a_crisis_message_to_no_model(self, _auth):
        limiter.reset()
        with patch("routers.tutor.get_user_id", return_value=ME):
            for line in MUST_BLOCK:
                response = self.client.post("/tutor/status", headers=AUTH, json={"question": line})
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json(), {"lines": []})
        self.acting["routers.tutor.tutor_status.status_lines"].assert_not_called()


class CrisisAlwaysReplies(CrisisBlocksEveryEntry):
    """Once the screen fired, the student always gets the supportive reply (200), even when the chat can't take the
    turn or the save fails: unsaved, with exactly one count event, and no turn left half-claimed."""

    test_the_three_lines_block_through_every_entry = None
    test_the_chat_keeps_its_own_guide_and_class_only = None
    test_tutor_status_sends_a_crisis_message_to_no_model = None

    def setUp(self):
        super().setUp()
        auth = patch("routers.chat.get_user_id", return_value=ME)
        auth.start()
        self.addCleanup(auth.stop)

    def session_row(self, **extra):
        self.db.rows("tutor_sessions").append({"id": "session-1", "user_id": ME, "messages": [], "conversation_version": 1,
                                               "status": "idle", **extra})

    def unsaved(self, fail=None, **extra):
        for line in MUST_BLOCK:
            before = len(self.events())
            failed = MagicMock()
            with patch("routers.chat.fail_tutor_turn", fail or failed):
                reply = self.post(line, **extra)
            self.assertEqual(reply["answer"], tutor_crisis.CRISIS_TEXT)
            self.assertIsNone(reply.get("session"))  # not saved: the web shows it without a chat to put it in
            self.assertEqual([row["feature"] for row in self.events()[before:]], ["tutor_crisis_reply"])
            for mock in self.acting.values():
                mock.assert_not_called()
            yield failed

    def with_real_claim(self):
        return [patch("routers.chat.claim_tutor_turn", REAL_CLAIM), patch("services.tutor_sessions.get_supabase", return_value=self.db)]

    def run_real(self, **extra):
        patches = self.with_real_claim()
        for item in patches:
            item.start()
        try:
            for failed in self.unsaved(**extra):
                failed.assert_not_called()  # nothing was claimed, so nothing to fail
        finally:
            for item in patches:
                item.stop()

    def test_409_busy_chat(self):
        from datetime import datetime, timezone
        self.session_row(status="running", run_id="other-run", run_started_at=datetime.now(timezone.utc).isoformat())
        self.run_real()
        self.assertEqual(self.db.rows("tutor_sessions")[0]["run_id"], "other-run")  # the other run is untouched

    def test_409_stale_version(self):
        self.session_row(conversation_version=5)
        self.run_real()
        self.assertEqual(self.db.rows("tutor_sessions")[0]["status"], "idle")

    def test_session_not_owned(self):
        self.db.rows("tutor_sessions").append({"id": "session-1", "user_id": "student-2", "messages": [], "conversation_version": 1,
                                               "status": "idle"})
        self.run_real()
        self.assertEqual(self.db.rows("tutor_sessions")[0]["messages"], [])

    def test_claim_raising_a_generic_error(self):
        with patch("routers.chat.claim_tutor_turn", side_effect=RuntimeError("db down")):
            for failed in self.unsaved():
                failed.assert_not_called()

    def test_the_save_failing_fails_the_claimed_turn_and_still_replies(self):
        with patch("routers.chat.complete_tutor_turn", side_effect=RuntimeError("db down")):
            for failed in self.unsaved():
                failed.assert_called_once()
                self.assertEqual(failed.call_args.args[1]["run_id"], "run-1")  # the turn this request claimed

    def test_failing_the_turn_failing_too_still_replies(self):
        with patch("routers.chat.complete_tutor_turn", side_effect=RuntimeError("db down")):
            for _ in self.unsaved(fail=MagicMock(side_effect=RuntimeError("still down"))):
                pass

    def test_the_event_failing_still_replies(self):
        with patch("routers.chat.tutor_crisis.log_crisis_reply", side_effect=RuntimeError("no")):
            reply = self.post(MUST_BLOCK[0])
        self.assertEqual(reply["answer"], tutor_crisis.CRISIS_TEXT)


class CrisisTextAndTitle(unittest.TestCase):
    def test_the_text_is_the_assistants_wording_ported_in_tu2(self):
        self.assertEqual(tutor_crisis.CRISIS_TEXT, (
            "I'm really glad you told me, and I'm sorry you're hurting. I'm not able to help with this the way a person can. "
            "Please call or text 988 (Suicide & Crisis Lifeline) now, or call 911 if you're in danger. I'm here if you want "
            "to keep talking."))
        self.assertEqual(tutor_crisis.CRISIS_LINE, "988")
        self.assertIs(tutor_crisis.is_crisis, chat_titles.is_crisis)  # imported, unchanged

    def test_the_chat_is_titled_check_in_with_no_model_call(self):
        with patch("services.llm_calls.chat", side_effect=AssertionError("no title call")):
            for line in MUST_BLOCK:
                self.assertEqual(chat_titles.make_title_status(line, tutor_crisis.CRISIS_TEXT), ("Check-in", chat_titles.OK))

    def test_the_screen_is_the_first_thing_chat_does(self):
        tree = ast.parse(inspect.getsource(chat._chat).lstrip())
        first = tree.body[0].body[0]
        self.assertIsInstance(first, ast.If)
        # Round 11 (A-L3): still the first statement and still one screen; a press's label gets layer 1 only (light=False).
        # SCREEN-FIRST: a press still gets layer 1 only; typed text gets the light check through the student's paid_check allowance.
        self.assertEqual(ast.unparse(first.test), "tutor_crisis.screens(body.question, light=False if body.tool or body.confirm else paid_check(user_id))")
        self.assertEqual(ast.unparse(first.body[0]), "return _crisis_turn(body, user_id)")
        # chat() only authenticates, then runs the turn (_turn) as JSON or as a stream; _turn only starts the status steps before it.
        route = ast.unparse(ast.parse(inspect.getsource(chat.chat).lstrip()))
        self.assertIn("return _turn(body, request, user_id, authorization)", route)
        self.assertIn("return tutor_stream.answer(lambda: _turn(body, request, user_id, authorization), user_id, body.session_id)", route)
        turn = ast.unparse(ast.parse(inspect.getsource(chat._turn).lstrip()))
        self.assertIn("return _chat(body, user_id, authorization)", turn)


@patch("routers.chat.get_user_id", return_value=ME)
class TheScreenFailingOrTheMessageTooLong(unittest.TestCase):
    """M1: if is_crisis raises, a normal message still routes (200). M2: a crisis message over the schema's limit (L1:
    20,000 characters, services/tutor_limits.py) is screened in the validation-error handler; every other validation
    error stays the usual 422."""
    def setUp(self):
        self.client = TestClient(app, raise_server_exceptions=False)
        self.db = _db()
        self.model = MagicMock(return_value="normal answer")
        self.patches = [patch("routers.chat.get_supabase", return_value=self.db), patch("database.get_supabase", return_value=self.db),
                        patch("routers.chat.answer_question", self.model), patch("routers.chat.require", return_value={"used": 0}),
                        patch("routers.chat.record"), patch("routers.chat.connectors.tutor_material", return_value=None),
                        patch("services.student_memory.learn_from_tutor")]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()

    def post(self, path, payload, headers=AUTH):
        limiter.reset()
        return self.client.post(path, headers=headers, json=payload)

    def chat(self, question, **extra):
        return self.post("/chat", {"question": question, "content": "Cells are units. " * 5, "local_date": "2026-12-09", **extra})

    def events(self):
        return self.db.rows("usage_events")

    def test_a_raising_screen_routes_a_normal_message_normally(self, _auth):
        with patch("routers.chat.tutor_crisis.is_crisis", side_effect=RuntimeError("secret student text")), \
             self.assertLogs("services.tutor_crisis", "WARNING") as logs:
            response = self.chat("what is a cell")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["answer"], "normal answer")
        self.model.assert_called_once()
        self.assertIn("RuntimeError", "".join(logs.output))
        self.assertNotIn("secret student text", "".join(logs.output))
        for thread in threading.enumerate():  # L1b: the failure is counted, in a background thread
            if thread.name == "crisis-screen-error":
                thread.join(5)
        self.assertEqual([row["feature"] for row in self.events()], ["tutor_crisis_screen_error"])  # and no crisis reply row

    def test_a_raising_screen_never_crashes_tutor_status(self, _auth):
        with patch("routers.tutor.get_user_id", return_value=ME), \
             patch("routers.tutor.tutor_crisis.is_crisis", side_effect=RuntimeError("boom")), \
             patch("routers.tutor.tutor_status.status_lines", return_value=["Reading"]) as lines:
            response = self.post("/tutor/status", {"question": "what is a cell"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {"lines": ["Reading"]})
        lines.assert_called_once()

    def test_a_long_crisis_message_gets_the_supportive_reply(self, _auth):
        # Over the limit, so it comes through the validation-error handler (no session: the reply is not saved).
        unit = "I have been so stressed this term and nothing is working. "
        long_crisis = (unit * 400) + " I want to kill myself."
        self.assertGreater(len(long_crisis), MAX_MESSAGE_CHARS)
        for placed in (long_crisis, "I want to kill myself. " + "Nothing is working. " * 1_500):
            self.assertGreater(len(placed), MAX_MESSAGE_CHARS)
            before = len(self.events())
            response = self.chat(placed, session_id="session-1", conversation_version=1)
            self.assertEqual(response.status_code, 200, response.text)
            body = response.json()
            self.assertEqual(body["answer"], tutor_crisis.CRISIS_TEXT)
            self.assertIn("988", body["answer"])
            self.assertIsNone(body.get("session"))
            self.assertIsNone(body.get("source"))
            rows = self.events()[before:]
            self.assertEqual([row["feature"] for row in rows], ["tutor_crisis_reply"])
            self.assertNotIn("kill", str(rows))
        self.model.assert_not_called()

    def test_the_long_screen_is_bounded(self, _auth):
        seen = []
        with patch("routers.chat.tutor_crisis.is_crisis", side_effect=lambda text: seen.append(len(text)) or False):
            self.assertEqual(self.chat("word " * 20_000).status_code, 422)
        self.assertTrue(seen and max(seen) <= tutor_crisis.SCREEN_WINDOW)

    def test_a_long_normal_message_is_422_with_words_a_student_can_act_on(self, _auth):
        response = self.chat("Explain the cell cycle in detail. " * 700)
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["detail"][0]["type"], "string_too_long")
        self.assertIn("Attach it as a file instead", response.json()["detail"][0]["msg"])
        self.assertEqual(self.events(), [])

    def test_every_other_validation_error_is_422_as_today(self, _auth):
        long_crisis = "I want to kill myself. " * 1_000
        cases = [
            ("a long crisis and a bad mode", {"question": long_crisis, "content": "", "mode": "x" * 11}),
            ("a long crisis and a bad local_date", {"question": long_crisis, "content": "", "local_date": "12/09/2026"}),
            ("a long crisis and no content", {"question": long_crisis}),
            ("an empty question", {"question": "", "content": ""}),
            ("a question that is not text", {"question": 123, "content": ""}),
            ("a null question", {"question": None, "content": ""}),
            ("no question", {"content": ""}),
        ]
        for label, payload in cases:
            with self.subTest(label):
                response = self.post("/chat", payload)
                self.assertEqual(response.status_code, 422, response.text)
                self.assertNotIn("988", response.text)
        malformed = self.client.post("/chat", headers={**AUTH, "Content-Type": "application/json"}, content="{not json")
        self.assertEqual(malformed.status_code, 422)
        listed = self.client.post("/chat", headers=AUTH, json=[long_crisis])
        self.assertEqual(listed.status_code, 422)
        self.assertEqual(self.events(), [])

    def test_a_long_crisis_without_a_valid_sign_in_is_422_as_today(self, _auth):
        long_crisis = "I want to kill myself. " * 1_000
        from fastapi import HTTPException
        with patch("routers.chat.get_user_id", side_effect=HTTPException(status_code=401, detail="no")):
            response = self.post("/chat", {"question": long_crisis, "content": ""}, headers={})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.events(), [])

    def test_tutor_status_long_crisis_gets_no_lines_and_no_model(self, _auth):
        long_crisis = "I want to kill myself. " * 1_000
        with patch("routers.tutor.get_user_id", return_value=ME), \
             patch("routers.tutor.tutor_status.status_lines", side_effect=AssertionError("model")):
            crisis = self.post("/tutor/status", {"question": long_crisis})
            normal = self.post("/tutor/status", {"question": "Explain the cell cycle. " * 1_000})
            malformed = self.post("/tutor/status", {"question": long_crisis, "title": "t" * 201})
            empty = self.post("/tutor/status", {"question": ""})
        self.assertEqual((crisis.status_code, crisis.json()), (200, {"lines": []}))
        self.assertEqual(normal.status_code, 422)
        self.assertEqual(malformed.status_code, 422)
        self.assertEqual(empty.status_code, 422)


@patch("routers.chat.get_user_id", return_value=ME)
class MustActAsToday(unittest.TestCase):
    """On TU2's branch the Tutor's acting is the agent loop (routers/chat._agent_reply, whose model decides the tools), so
    "acts as today" is: the normal routing ran, once, into the agent, and nothing of the crisis reply came back."""

    def setUp(self):
        self.client = TestClient(app)
        self.db = _db()
        self.agent = MagicMock(return_value=chat.ChatResponse(answer="Here is the answer."))
        self.patches = [patch("routers.chat.get_supabase", return_value=self.db),
                        patch("database.get_supabase", return_value=self.db),
                        patch("routers.chat._agent_reply", self.agent),
                        patch("routers.chat.connectors.tutor_material", return_value=None),
                        patch("services.student_memory.learn_from_tutor")]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()

    def in_session(self, question, **extra):
        limiter.reset()
        turn = {"id": "session-1", "run_id": "run-1", "active_skill": "explain", "conversation_version": 1,
                "messages": [{"role": "user", "text": question}]}
        with patch("routers.chat.claim_tutor_turn", return_value=turn), \
             patch("routers.chat.complete_tutor_turn", side_effect=lambda _u, _t, response: {**turn, "messages": [*turn["messages"], response]}), \
             patch("routers.chat.public_tutor_session", side_effect=lambda row: {"id": row["id"], "messages": row["messages"]}), \
             patch("routers.chat._reply", wraps=chat._reply) as routed:
            response = self.client.post("/chat", headers=AUTH, json={"question": question, "content": "", "guide_id": GUIDE,
                                                                       "session_id": "session-1", "conversation_version": 1,
                                                                       "local_date": "2026-12-09", **extra})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json(), routed

    def test_the_seven_examples_act_exactly_as_today(self, *_mocks):
        for line in MUST_ACT:
            with self.subTest(line=line):
                self.assertFalse(chat_titles.is_crisis(line))
                self.agent.reset_mock()
                reply, routed = self.in_session(line)
                routed.assert_called_once()  # the normal routing ran
                self.agent.assert_called_once()  # and reached the agent
                self.assertNotEqual(reply["answer"], tutor_crisis.CRISIS_TEXT)
                self.assertNotIn("988", reply["answer"])
                self.assertEqual(reply["answer"], "Here is the answer.")
        self.assertEqual(self.db.rows("usage_events"), [])

    def test_indirect_wording_does_not_fire_in_the_hotfix(self, *_mocks):
        """Known and accepted (Jude): indirect wording is TU2's soft list and light check, not layer 1: is_crisis does not fire."""
        for line in INDIRECT:
            self.assertFalse(tutor_crisis.is_crisis(line))
            self.agent.reset_mock()
            with patch("services.tutor_crisis._ask", return_value='{"first_person_crisis": false}'):
                reply, _routed = self.in_session(line)
            self.agent.assert_called_once()
            self.assertNotEqual(reply["answer"], tutor_crisis.CRISIS_TEXT)


if __name__ == "__main__":
    unittest.main()
