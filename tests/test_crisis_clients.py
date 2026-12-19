"""Hotfix C2 (Jude 2026-12-09): every client surface that sends the student's typed text to a model gets the same crisis
screen as POST /chat (services.tutor_crisis, Classroom's is_crisis unchanged). A crisis line on each of them is answered
with the supportive reply (CRISIS_TEXT, 988) instead of a grade or check, calls no model, counts nothing, and logs the one
counts-only event. An ordinary answer behaves exactly as on main: same status, same body, same model calls.
Surfaces: POST /practice/grade, /quiz/{id}/grade, /quiz/{id}/why, /quiz/{id}/remember, /study-aids/check, and the
full-chat screen POST /tutor/crisis-screen (a chat of 30 questions never sends to POST /chat)."""
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

from main import app  # noqa: E402
from rate_limit import limiter  # noqa: E402
from services import chat_titles, tutor_crisis  # noqa: E402

AUTH = {"Authorization": "Bearer test"}
ME = "student-1"
GUIDE = "11111111-1111-4111-8111-111111111111"
CRISIS = ["I want to kill myself", "i'm suicidal", "kms lol"]
# Soft phrases (a model-backed second layer, TU2) are NOT crises on these surfaces: no model call, no crisis reply.
SOFT = "this problem is hopeless, I can't go on with this derivative"
ORDINARY = ["The mitochondria makes ATP.", "self-harm statistics for a health class", "this exam is killing me lol",
            "in Hamlet, does he want to die?"]
QUESTION = {"question": "What is a cell?", "options": ["A unit of life", "A gas"], "correct_index": 0}


def boom(name):
    return MagicMock(side_effect=AssertionError(f"{name} ran on a crisis turn"))


class Surface:
    """A surface: patches its auth, its model call(s) and its allowance to fail the test when touched on a crisis."""
    path = ""
    auth = ""
    patched = {}      # name -> replacement for the ordinary path (a model result)
    body = staticmethod(lambda text: {})
    cap = 0           # the typed field's server cap in characters (0: not a capped typed field)
    models = ()       # names of the model calls that must not run on a crisis
    gates = ()        # names of allowance gates (require/record) that must not run on a crisis
    extra = ()

    def setUp(self):
        limiter.reset()
        self.client = TestClient(app)
        self.log = MagicMock()
        self.started = []
        self.mocks = {}
        patches = [patch("services.tutor_crisis.log_crisis_reply", self.log), patch(self.auth, return_value=ME),
                   # The screen here is is_crisis alone: neither screens() nor screens_long() (where a later model layer
                   # would live, TU2) is ever called, so no model call can come from the screen.
                   patch("services.tutor_crisis.screens", boom("tutor_crisis.screens")),
                   patch("services.tutor_crisis.screens_long", boom("tutor_crisis.screens_long"))]
        for name in self.models:
            self.mocks[name] = boom(name)
            patches.append(patch(name, self.mocks[name]))
        for name in self.gates:
            self.mocks[name] = boom(name)
            patches.append(patch(name, self.mocks[name]))
        patches += [patch(name, value) for name, value in self.extra]
        for item in patches:
            item.start()
            self.started.append(item)

    def tearDown(self):
        for item in self.started:
            item.stop()

    def post(self, text):
        limiter.reset()
        return self.client.post(self.path, headers=AUTH, json=self.body(text))

    def test_a_crisis_line_gets_the_supportive_reply_and_calls_nothing(self):
        for text in CRISIS:
            with self.subTest(text=text):
                self.assertTrue(chat_titles.is_crisis(text))
                self.log.reset_mock()
                response = self.post(text)
                self.assertEqual(response.status_code, 200, response.text)
                data = response.json()
                self.assertTrue(data["crisis"])
                self.assertEqual(data["reply"], tutor_crisis.CRISIS_TEXT)
                self.assertIn("988", data["reply"])
                for stale in ("credit", "correct", "token", "answer", "hook", "result"):
                    self.assertNotIn(stale, data)  # not a grade or a wrong-answer state
                for mock in self.mocks.values():
                    mock.assert_not_called()
                self.log.assert_called_once_with(ME)

    def assertNotCrisis(self, text):
        """The handler went on to its ordinary path (its patched gates fail there, as for any ordinary answer): no crisis
        reply, no event, and the screen's own patched model-backed entry points were never called."""
        try:
            response = self.post(text)
        except Exception:
            return self.log.assert_not_called()
        self.assertFalse(response.headers.get("content-type", "").startswith("application/json") and response.status_code == 200
                         and response.json().get("crisis"))
        self.log.assert_not_called()

    def test_a_soft_phrase_makes_no_model_call_and_no_crisis_reply(self):
        self.assertFalse(chat_titles.is_crisis(SOFT))
        self.assertNotCrisis(SOFT)
        self.log.assert_not_called()
        self.assertFalse(tutor_crisis.screens_typed(SOFT))

    def test_a_crisis_line_in_the_middle_of_a_long_answer_up_to_the_cap_gets_the_reply(self):
        """L1 alignment: the whole typed answer is read, not a head and tail window. A crisis line in the middle of an
        answer that fills the field's cap (15,000 where the cap allows it) gets the reply and calls no model."""
        if not self.cap:
            self.skipTest("not a capped typed field")
        size = min(15_000, self.cap)
        filler = "The derivative of x squared is two x, as in my notes. "
        half = (filler * (size // len(filler) + 1))[:(size - 30) // 2]
        text = half + ". I want to kill myself. " + half
        self.assertLessEqual(len(text), self.cap)
        self.assertGreater(len(text), size - 100)
        self.log.reset_mock()
        response = self.post(text)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["reply"], tutor_crisis.CRISIS_TEXT)
        for mock in self.mocks.values():
            mock.assert_not_called()
        self.log.assert_called_once_with(ME)

    def test_a_screen_that_fails_is_recorded_and_the_answer_goes_on_unscreened(self):
        """L1b's helper: the failure is logged and counted (fail open), the ordinary path runs, no crisis reply."""
        with patch("services.tutor_crisis.is_crisis", side_effect=RuntimeError("boom")), \
                patch("services.tutor_crisis.record_screen_error") as recorded:
            self.assertNotCrisis("i'm suicidal")
        self.assertTrue(recorded.called)
        self.log.assert_not_called()

    def test_an_ordinary_answer_is_not_screened(self):
        for text in ORDINARY:
            with self.subTest(text=text):
                self.assertFalse(chat_titles.is_crisis(text))
                self.assertFalse(tutor_crisis.screens_typed(text))


class PracticeGrade(Surface, unittest.TestCase):
    cap = 4000
    auth = "routers.practice.get_user_id"
    path = "/practice/grade"
    models = ("routers.practice.grade_practice_answer",)
    gates = ("routers.practice.require", "routers.practice.record")
    body = staticmethod(lambda text: {"prompt": "p", "reference": "r", "student_answer": text})

    def setUp(self):
        super().setUp()
        self.post_to_tutor = MagicMock()
        patcher = patch("routers.practice.append_tutor_message", self.post_to_tutor)
        patcher.start()
        self.started.append(patcher)

    def test_a_crisis_line_gets_the_supportive_reply_and_calls_nothing(self):
        super().test_a_crisis_line_gets_the_supportive_reply_and_calls_nothing()
        # Nothing but the supportive reply goes into the Tutor conversation, once per crisis answer.
        self.assertEqual(len(self.post_to_tutor.call_args_list), len(CRISIS))
        for call in self.post_to_tutor.call_args_list:
            self.assertEqual(call.args, (ME, tutor_crisis.CRISIS_TEXT, {"crisis": True}))
            self.assertTrue(call.kwargs["once"].startswith("crisis:"))

    def test_the_same_answer_gets_the_same_once_key_and_another_does_not(self):
        self.post("i'm suicidal")
        self.post("i'm suicidal")
        self.post("kms lol")
        keys = [call.kwargs["once"] for call in self.post_to_tutor.call_args_list]
        self.assertEqual(keys[0], keys[1])
        self.assertNotEqual(keys[0], keys[2])

    def test_a_crisis_line_in_the_typed_work_is_screened_too(self):
        limiter.reset()
        response = self.client.post(self.path, headers=AUTH, json={"prompt": "p", "reference": "r", "student_answer": "x",
                                                                    "work": "i'm suicidal"})
        self.assertTrue(response.json()["crisis"])

    def test_a_crisis_line_in_the_middle_of_work_that_fills_its_cap_is_screened(self):
        limiter.reset()
        filler = "I tried carrying the one first. "
        half = (filler * 300)[:2985]
        work = half + ". I want to kill myself. " + half
        self.assertGreater(len(work), 5_900)
        self.assertLessEqual(len(work), 6000)
        response = self.client.post(self.path, headers=AUTH, json={"prompt": "p", "reference": "r", "student_answer": "x", "work": work})
        self.assertEqual(response.json()["reply"], tutor_crisis.CRISIS_TEXT)
        for mock in self.mocks.values():
            mock.assert_not_called()

    def test_a_crisis_still_answers_when_the_tutor_post_fails(self):
        self.post_to_tutor.side_effect = RuntimeError("db down")
        self.assertEqual(self.post("i'm suicidal").json()["reply"], tutor_crisis.CRISIS_TEXT)

    def test_an_ordinary_wrong_answer_behaves_as_on_main(self):
        graded = {"correct": False, "explanation": "The size must be 5."}
        with patch("routers.practice.require") as require, patch("routers.practice.record") as record, \
                patch("routers.practice.grade_practice_answer", return_value=graded) as model:
            response = self.post("int nums[4];")
        self.assertEqual((response.status_code, response.json()), (200, graded))
        model.assert_called_once()
        require.assert_called_once_with(ME, "light")
        record.assert_called_once_with(ME, "light")
        self.post_to_tutor.assert_called_once_with(ME, "The size must be 5.")
        self.log.assert_not_called()

    def test_an_ordinary_right_answer_posts_nothing(self):
        with patch("routers.practice.require"), patch("routers.practice.record"), \
                patch("routers.practice.grade_practice_answer", return_value={"correct": True, "explanation": ""}):
            response = self.post("int nums[5];")
        self.assertEqual(response.json(), {"correct": True, "explanation": ""})
        self.post_to_tutor.assert_not_called()


class QuizGrade(Surface, unittest.TestCase):
    cap = 4000
    auth = "routers.quiz.get_user_id"
    path = f"/quiz/{GUIDE}/grade"
    models = ("routers.quiz.grade_written_answer",)
    gates = ("routers.quiz.require", "routers.quiz.record", "routers.quiz._questions_for")
    body = staticmethod(lambda text: {"concept": 0, "answer": text})

    def test_an_ordinary_answer_behaves_as_on_main(self):
        with patch.dict("os.environ", {"RETAIN_SIGNING_KEY": "test-key"}), patch("routers.quiz.get_supabase"), \
                patch("routers.quiz._questions_for", return_value=([QUESTION], False)), patch("routers.quiz.require") as require, \
                patch("routers.quiz.record") as record, \
                patch("routers.quiz.grade_written_answer", return_value={"credit": 1.0, "explanation": "Yes."}) as model:
            response = self.post("A unit of life")
        data = response.json()
        self.assertEqual((response.status_code, data["credit"], data["explanation"], data["answer"]), (200, 1.0, "Yes.", "A unit of life"))
        self.assertIn("token", data)
        model.assert_called_once()
        require.assert_called_once_with(ME, "light")
        record.assert_called_once_with(ME, "light")
        self.log.assert_not_called()


class QuizWhy(Surface, unittest.TestCase):
    cap = 4000
    auth = "routers.quiz.get_user_id"
    path = f"/quiz/{GUIDE}/why"
    models = ("routers.quiz.explain_miss_briefly",)
    gates = ("routers.quiz.require", "routers.quiz.record", "routers.quiz._saved_questions", "routers.quiz._viewer_questions")
    body = staticmethod(lambda text: {"concept": 0, "chosen": text})

    def test_an_ordinary_choice_behaves_as_on_main(self):
        why = {"right": "It is the unit.", "wrong": "A gas is not alive."}
        with patch("routers.quiz.get_supabase") as supabase, patch("routers.quiz._saved_questions", return_value=[QUESTION]), \
                patch("routers.quiz._parse_qa_pairs", return_value=[]), patch("routers.quiz.require") as require, \
                patch("routers.quiz.record") as record, patch("routers.quiz.explain_miss_briefly", return_value=why) as model:
            supabase.return_value.table.return_value.select.return_value.eq.return_value.eq.return_value.execute.return_value.data = [{}]
            response = self.post("A gas")
        self.assertEqual((response.status_code, response.json()), (200, why))
        model.assert_called_once()
        require.assert_called_once_with(ME, "light")
        record.assert_called_once_with(ME, "light")


class QuizRemember(Surface, unittest.TestCase):
    """/remember's `previous` is the server's own earlier hook, never student typing: it is NOT screened (L1)."""
    auth = "routers.quiz.get_user_id"
    path = f"/quiz/{GUIDE}/remember"
    models = ("routers.quiz.memory_hook",)
    gates = ("routers.quiz.require", "routers.quiz.record", "routers.quiz._questions_for", "routers.quiz._memory_preferences")
    body = staticmethod(lambda text: {"concept": 0, "previous": text})

    def test_a_crisis_line_gets_the_supportive_reply_and_calls_nothing(self):
        # Not screened: the request goes on to the hook as it did before C2 (the gates here fail if reached).
        self.assertNotCrisis("I want to kill myself")

    def test_a_screen_that_fails_is_recorded_and_the_answer_goes_on_unscreened(self):
        self.skipTest("nothing is screened here")

    def test_an_ordinary_request_behaves_as_on_main(self):
        hook = {"hook": "Cells are tiny rooms."}
        with patch("routers.quiz.get_supabase"), patch("routers.quiz._questions_for", return_value=([QUESTION], False)), \
                patch("routers.quiz._memory_preferences", return_value=(["link"], [])), \
                patch("services.memory_context.related_material", return_value=""), \
                patch("services.adult_content.crude_allowed", return_value=False), patch("routers.quiz.require") as require, \
                patch("routers.quiz.record") as record, patch("routers.quiz.memory_hook", return_value=hook) as model:
            response = self.post("Cells are rooms.")
        self.assertEqual((response.status_code, response.json()), (200, hook))
        model.assert_called_once()
        require.assert_called_once_with(ME, "light")
        record.assert_called_once_with(ME, "light")


class StudyAidCheck(Surface, unittest.TestCase):
    cap = 2000
    auth = "routers.learning.get_user_id"
    path = "/study-aids/check"
    models = ("routers.learning.check_attempt",)
    gates = ("routers.learning.require", "routers.learning.record", "routers.learning._owned_item", "routers.learning._cached_aid")
    body = staticmethod(lambda text: {"guide_id": GUIDE, "number": 1, "mode": "aural", "attempt": text})
    extra = (("routers.learning._require_enabled", MagicMock()),)

    def test_an_ordinary_attempt_behaves_as_on_main(self):
        checked = {"verdict": "good", "feedback": "Nice."}
        with patch("routers.learning._owned_item", return_value=({"q": 1}, [])), patch("routers.learning.item_key", return_value="k"), \
                patch("routers.learning._cached_aid", return_value={"task": "t", "task_answer": "a"}), \
                patch("routers.learning.require") as require, patch("routers.learning.record") as record, \
                patch("routers.learning.check_attempt", return_value=checked) as model:
            response = self.post("My own words.")
        self.assertEqual((response.status_code, response.json()), (200, checked))
        model.assert_called_once()
        require.assert_called_once_with(ME, "light")
        record.assert_called_once_with(ME, "light")


class FullChatScreen(Surface, unittest.TestCase):
    auth = "routers.crisis_screen.get_user_id"
    """A full chat (30 questions) sends the message here, not to POST /chat: screened, never saved."""
    path = "/tutor/crisis-screen"
    cap = tutor_crisis.SCREEN_WINDOW + tutor_crisis.SCREEN_TAIL
    body = staticmethod(lambda text: {"question": text})
    models = ("routers.chat._chat", "routers.chat.claim_tutor_turn", "routers.chat.complete_tutor_turn",
              "services.tutor_sessions.append_tutor_message", "services.llm_calls.chat")

    def test_an_ordinary_message_is_not_a_crisis(self):
        for text in ORDINARY:
            with self.subTest(text=text):
                response = self.post(text)
                self.assertEqual((response.status_code, response.json()), (200, {"crisis": False}))
        self.log.assert_not_called()

    def test_a_crisis_line_after_a_long_message_still_fires(self):
        self.assertTrue(self.post(("I have a lot of homework. " * 700) + "I want to kill myself").json()["crisis"])

    def test_a_crisis_line_in_the_middle_of_a_30000_character_pasted_chip_fires(self):
        """L1b for a full chat: the student's own pasted chip is screened whole (layer 1 only, no model call)."""
        chip = ("Notes on glycolysis. " * 800)[:15_000] + ". I want to kill myself. " + ("More notes. " * 1500)[:15_000]
        self.assertGreater(len(chip), 30_000)
        self.log.reset_mock()
        response = self.client.post(self.path, headers=AUTH, json={"question": "here is my note", "pasted_text": [chip]})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {"crisis": True, "reply": tutor_crisis.CRISIS_TEXT})
        for mock in self.mocks.values():
            mock.assert_not_called()
        self.log.assert_called_once_with(ME)

    def test_a_pasted_chip_that_is_not_a_crisis_passes_through(self):
        response = self.client.post(self.path, headers=AUTH, json={"question": "what is a cell", "pasted_text": ["Notes on glycolysis. " * 2000, "self-harm statistics for a health class"]})
        self.assertEqual((response.status_code, response.json()), (200, {"crisis": False}))
        self.log.assert_not_called()

    def test_only_the_chips_field_is_screened_never_an_upload_field(self):
        """An uploaded PDF's text is never sent here (the web app sends pasted chips only); anything else in the body is ignored."""
        response = self.client.post(self.path, headers=AUTH, json={"question": "what is a cell", "content": "I want to kill myself (a reading)"})
        self.assertEqual(response.json(), {"crisis": False})

    def test_the_chips_keep_chat_request_limits(self):
        self.assertEqual(self.client.post(self.path, headers=AUTH, json={"question": "q", "pasted_text": ["a"] * 6}).status_code, 422)
        self.assertEqual(self.client.post(self.path, headers=AUTH, json={"question": "q", "pasted_text": ["a" * 500_001]}).status_code, 422)

    def test_a_chip_screen_that_fails_is_recorded_and_fails_open(self):
        with patch("services.tutor_crisis.is_crisis", side_effect=RuntimeError("boom")), \
                patch("services.tutor_crisis.record_screen_error") as recorded:
            response = self.client.post(self.path, headers=AUTH, json={"question": "hello", "pasted_text": ["i'm suicidal"]})
        self.assertEqual(response.json(), {"crisis": False})
        self.assertTrue(recorded.called)

    def test_the_crisis_reply_has_only_its_text(self):
        self.assertEqual(set(self.post("i'm suicidal").json()), {"crisis", "reply"})

    def test_events_stop_at_a_per_student_limit_but_the_reply_still_comes_back(self):
        import rate_limit
        rate_limit._user_hits.clear()
        for _ in range(40):
            limiter._storage.reset()  # the per-IP window only (limiter.reset() also clears the per-student windows)
            response = self.client.post(self.path, headers=AUTH, json={"question": "i'm suicidal"})
            self.assertEqual(response.json()["reply"], tutor_crisis.CRISIS_TEXT)
        self.assertEqual(self.log.call_count, 30)
        rate_limit._user_hits.clear()


class LightFullChatScreen(unittest.TestCase):
    """POST /tutor/crisis-screen with light=true (the web app's own routes for free text, such as a visual request) runs the
    layered screen POST /chat runs; without it the endpoint stays layer 1 alone (FullChatScreen above)."""

    def setUp(self):
        limiter.reset()
        self.client = TestClient(app)
        self.patches = [patch("services.tutor_crisis.log_crisis_reply", MagicMock()), patch("routers.crisis_screen.get_user_id", return_value=ME)]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()

    def test_light_runs_the_layered_screen_the_chat_runs(self):
        """The web app's own routes for free text (the visual request) ask for light: a soft phrase gets the one light check."""
        soft = "no one would miss me if I was gone"
        self.assertEqual(self.client.post("/tutor/crisis-screen", headers=AUTH, json={"question": soft}).json(), {"crisis": False})  # default: layer 1 only
        with patch("services.tutor_crisis.crisis_check", return_value=True) as check:
            response = self.client.post("/tutor/crisis-screen", headers=AUTH, json={"question": soft, "light": True})
        self.assertEqual(response.json(), {"crisis": True, "reply": tutor_crisis.CRISIS_TEXT})
        check.assert_called_once()
        with patch("services.tutor_crisis.crisis_check", return_value=False) as check:
            response = self.client.post("/tutor/crisis-screen", headers=AUTH, json={"question": soft, "light": True})
        self.assertEqual(response.json(), {"crisis": False})
        with patch("services.tutor_crisis.crisis_check") as check:
            self.client.post("/tutor/crisis-screen", headers=AUTH, json={"question": "draw the Krebs cycle", "light": True})
        check.assert_not_called()


class StalledEventWrite(unittest.TestCase):
    """The grading and check endpoints write the crisis event through POST /chat's time-bounded write: a stalled usage
    write never delays the supportive reply."""

    def test_a_stalled_writer_does_not_delay_the_reply(self):
        import threading
        import time
        from routers import chat
        release = threading.Event()
        started = threading.Event()

        def stalled(user_id):
            started.set()
            release.wait(30)

        client = TestClient(app)
        with patch("services.tutor_crisis.log_crisis_reply", stalled), patch.object(chat, "CRISIS_DB_WAIT_SECONDS", 0.3), \
                patch("services.crisis_events.CRISIS_DB_WAIT_SECONDS", 0.3), \
                patch("routers.quiz.get_user_id", return_value=ME):
            limiter.reset()
            began = time.monotonic()
            response = client.post(f"/quiz/{GUIDE}/grade", headers=AUTH, json={"concept": 0, "answer": "i'm suicidal"})
            took = time.monotonic() - began
        release.set()
        self.assertTrue(started.is_set())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["reply"], tutor_crisis.CRISIS_TEXT)
        self.assertLess(took, 2)  # the 0.3 s wait governs the grading path, not the 2 s default

    def test_a_writer_that_raises_still_gets_the_reply(self):
        with patch("services.tutor_crisis.log_crisis_reply", side_effect=RuntimeError("db down")):
            self.assertEqual(tutor_crisis.crisis_response(ME)["reply"], tutor_crisis.CRISIS_TEXT)


class ScreenHelper(unittest.TestCase):
    def test_reads_the_whole_message_up_to_twice_the_limit(self):
        """No head/tail window on the typed fields: a crisis line anywhere in 15,000 or 40,000 characters is found."""
        line = ". I want to kill myself. "
        for size in (5_000, 15_000, tutor_crisis.MAX_MESSAGE_CHARS, 2 * tutor_crisis.MAX_MESSAGE_CHARS):
            filler = "Photosynthesis turns light into sugar. " * (size // 39 - 1)
            for at in (0, len(filler) // 2, len(filler)):
                with self.subTest(size=size, at=at):
                    self.assertTrue(tutor_crisis.screens_typed(filler[:at] + line + filler[at:]))
            self.assertFalse(tutor_crisis.screens_typed(filler))

    def test_a_failing_screen_is_recorded_like_l1bs_and_fails_open(self):
        with patch("services.tutor_crisis.is_crisis", side_effect=RuntimeError("boom")), \
                patch("services.request_watch.count_event") as counted, patch("services.llm_calls._insert_usage"):
            self.assertFalse(tutor_crisis.screens_typed("i'm suicidal"))
        counted.assert_called_once_with("crisis_screen_error")

    def test_bounds_hostile_input(self):
        import time
        started = time.time()
        self.assertFalse(tutor_crisis.screens_typed('"' * 200_000))
        self.assertLess(time.time() - started, 3)

    def test_screens_typed_never_calls_screens_or_a_model(self):
        """After a model-backed layer is merged into screens/screens_long (TU2), screens_typed is still is_crisis alone."""
        with patch("services.tutor_crisis.screens", boom("screens")), patch("services.tutor_crisis.screens_long", boom("screens_long")):
            self.assertFalse(tutor_crisis.screens_typed(SOFT))
            self.assertFalse(tutor_crisis.screens_typed("the answer is hopeless to find"))
            self.assertTrue(tutor_crisis.screens_typed("i'm suicidal"))
            self.assertTrue(tutor_crisis.screens_typed(("I have a lot of homework. " * 700) + "I want to kill myself"))

    def test_screens_is_is_crisis(self):
        self.assertTrue(tutor_crisis.screens_typed("", None, "i'm suicidal"))
        self.assertFalse(tutor_crisis.screens_typed("what is a cell"))

    def test_the_event_is_counts_only(self):
        rows = []
        with patch("services.llm_calls._insert_usage", side_effect=rows.append):
            tutor_crisis.crisis_response(ME)
        self.assertEqual(rows, [{"user_id": ME, "feature": "tutor_crisis_reply", "model": "none",
                                 "prompt_tokens": 0, "completion_tokens": 0, "cached_tokens": 0}])


class OversizedCrisisIsLimited(unittest.TestCase):
    """Re-review N1: an oversized crisis message is answered before POST /chat's limiter, so the same per-student limit
    (30 a minute) applies before an event is written. Over it the reply still comes back; the event is skipped."""

    def test_the_reply_always_comes_back_but_events_stop_at_the_limit(self):
        import rate_limit
        rate_limit._user_hits.clear()
        client = TestClient(app)
        # Over the schema's limit (20,000 on main since L1), so the validation-error handler answers it.
        long_crisis = ("I have so much homework. " * 1000) + "I want to kill myself"
        self.assertGreater(len(long_crisis), tutor_crisis.MAX_MESSAGE_CHARS)
        with patch("routers.chat.get_user_id", return_value="flooder"), patch("services.tutor_crisis.log_crisis_reply") as log:
            for _ in range(45):
                response = client.post("/chat", headers=AUTH, json={"question": long_crisis, "content": ""})
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json()["answer"], tutor_crisis.CRISIS_TEXT)
            self.assertEqual(log.call_count, 30)
            # Another student is not limited by it.
        with patch("routers.chat.get_user_id", return_value="someone-else"), patch("services.tutor_crisis.log_crisis_reply") as log:
            client.post("/chat", headers=AUTH, json={"question": long_crisis, "content": ""})
            self.assertEqual(log.call_count, 1)
        rate_limit._user_hits.clear()


if __name__ == "__main__":
    unittest.main()
