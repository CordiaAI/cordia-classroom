"""F6b item 1: the Tutor model decides when the student asks for a Learn set or practice problems (its build_guide and
practice tools), but the Tutor never builds on its own (review round 3, option b): a tool call offers one button naming
the tool and the selected material, or asks to pick a guide; only a pressed button (ChatRequest.tool) builds, starting
with one line saying what is being made. The model is mocked here; the same 31 commands and 25 questions run against
the real model in scripts/eval_tutor_tools.py."""
import json
from datetime import timedelta
import sys
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import ANY, MagicMock, patch

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

from main import app  # noqa: E402
from rate_limit import limiter  # noqa: E402
from routers import chat  # noqa: E402
from services import llm, llm_calls, models, tutor_status  # noqa: E402
from services.llm import TUTOR_TOOLS, ToolRequest, answer_question  # noqa: E402
from fake_supabase import FakeDB  # noqa: E402
from press_helpers import with_material_hash  # noqa: E402
from tutor_tool_cases import BUILD_COMMANDS, ORDINARY_QUESTIONS  # noqa: E402

AUTH = {"Authorization": "Bearer test"}
ME, OTHER = "student-1", "student-2"
GUIDE = "11111111-1111-4111-8111-111111111111"
CARDIO = "44444444-4444-4444-8444-444444444444"
THEIRS = "22222222-2222-4222-8222-222222222222"
NOTE = "33333333-3333-4333-8333-333333333333"
# A guide with only notes (a notes page, a Canvas file guide): no questions, cards or practice set yet.
PHARM = "55555555-5555-4555-8555-555555555555"
TEN_PROBLEMS = {"problems": [{"prompt": f"Problem {n}"} for n in range(10)], "progress": {}}
BUILT = ("Q1: What is a mole?\nA1: A count of particles.", [{"front": "What is a mole?", "back": "A count of particles."}])
TOOL_NAMES = ["build_guide", "practice"]
REAL_APP_ACTION = chat._app_action  # RouteTests replaces it with a mock planner
REAL_LOAD_QUIZ = chat.quiz._load_quiz  # RouteTests replaces it with a fake that saves a quiz


def _names(tools):
    return [tool["function"]["name"] for tool in tools or []]


class CaseTests(unittest.TestCase):
    def test_31_commands_and_25_questions_across_disciplines(self):
        self.assertEqual(len(BUILD_COMMANDS), 31)
        self.assertEqual(len(ORDINARY_QUESTIONS), 25)
        for cases in (BUILD_COMMANDS, ORDINARY_QUESTIONS):
            self.assertTrue({"nursing", "art history", "business law", "literature", "computer science"} <= {case[0] for case in cases})
        self.assertEqual({case[2] for case in BUILD_COMMANDS}, set(TOOL_NAMES))
        self.assertEqual(len({case[1] for case in BUILD_COMMANDS + ORDINARY_QUESTIONS}), 56)


@patch("services.student_memory.learn_from_tutor")
@patch("routers.chat.style_instruction", return_value="")
@patch("routers.chat.learning_guidance", return_value="")
@patch("routers.chat.start_quiz_warmup")
@patch("routers.chat.record")
@patch("routers.chat.require", return_value={"used": 0})
@patch("routers.chat.get_user_id", return_value=ME)
class RouteTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.db = FakeDB()
        self.db.rows("study_guides").extend([
            # Everything the four study tools open on: questions, cards and a saved practice set.
            {"id": GUIDE, "user_id": ME, "title": "Biology: Cells", "folder_id": None, "study_guide": "Q1: What is a cell?\nA1: A unit.",
             "notes": "", "updated_at": "2026-11-17", "flashcard_progress": {}, "flashcards": [{"front": "Cell?", "back": "A unit."}],
             "practice_state": TEN_PROBLEMS, "quiz_questions": [{"question": "What is a cell?", "options": ["A unit", "A gas", "A rock", "A wave"], "correct_index": 0}]},
            {"id": PHARM, "user_id": ME, "title": "Pharm notes", "folder_id": "folder-9", "study_guide": "",
             "notes": "<p>Beta blockers slow the heart rate.</p>", "updated_at": "2026-11-15"},
            {"id": CARDIO, "user_id": ME, "title": "Cardiac: Heart Failure", "folder_id": "folder-9",
             "study_guide": "Q1: What does digoxin do?\nA1: It slows and strengthens the heartbeat.", "notes": "", "updated_at": "2026-11-16"},
            {"id": THEIRS, "user_id": OTHER, "title": "Torts Outline", "folder_id": None, "study_guide": "Q1: Duty?\nA1: Care.", "notes": "",
             "updated_at": "2026-11-18"},
        ])
        self.db.rows("smart_notes").append({"id": NOTE, "user_id": ME, "title": "Chem notes", "folder_id": None,
                                            "content": "<p>Moles count particles.</p>"})
        self.planner = MagicMock(return_value=None)
        self.quiz_made = []
        self.practice_model.reset_mock()
        self.patches = [patch("routers.chat.get_supabase", return_value=self.db),
                        patch("routers.calendar.calendar_for", return_value={"connected": False, "items": []}),
                        patch("routers.chat._app_action", self.planner),
                        patch("routers.chat.connectors.tutor_material", return_value=None),
                        patch.dict(chat.GUIDE_KINDS, {"guide": ("Study Guide", "Study guide", lambda *_: BUILT),
                                                      "practice": ("Practice Problems", "Practice guide", lambda *_: BUILT)}),
                        # The board's practice set (routers/practice) and a guide's saved quiz (routers/quiz._load_quiz),
                        # each made once on the guide itself, with the model mocked.
                        patch("routers.practice.get_supabase", return_value=self.db),
                        patch("routers.practice.require"), patch("routers.practice.record"),
                        patch("routers.practice.learning_guidance", return_value=""),
                        patch("routers.practice.generate_verified_practice_set", self.practice_model),
                        patch("routers.chat.quiz._load_quiz", side_effect=self.load_quiz)]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()

    practice_model = MagicMock(return_value={"problems": [{"prompt": f"Problem {n}"} for n in range(10)], "subject_area": "Biology"})

    def load_quiz(self, _db, guide_id, user_id):
        """routers/quiz._load_quiz, as it saves the guide's quiz (one model call, counted there)."""
        row = next(row for row in self.db.rows("study_guides") if row["id"] == guide_id and row["user_id"] == user_id)
        row["quiz_questions"] = [{"question": "Q", "options": ["A", "B", "C", "D"], "correct_index": 0}]
        self.quiz_made.append(guide_id)
        return row["quiz_questions"], True

    def row(self, guide_id):
        return next(row for row in self.db.rows("study_guides") if row["id"] == guide_id)

    def guides(self):
        return len(self.db.rows("study_guides"))

    def post(self, question, model, status=200, **extra):
        limiter.reset()  # 30 a minute per client
        with patch("routers.chat.answer_question", model):
            payload = with_material_hash(self.db, ME, {"question": question, "content": "", "local_date": "2026-11-18", **extra})
            response = self.client.post("/chat", headers=AUTH, json=payload)
        self.assertEqual(response.status_code, status, response.text)
        return response.json()

    def in_session(self, question, model, messages=None, **extra):
        turn = {"id": "session-1", "run_id": "run-1", "active_skill": "explain", "conversation_version": 1,
                "messages": [*(messages or []), {"role": "user", "text": question}]}
        with patch("routers.chat.claim_tutor_turn", return_value=turn), \
             patch("routers.chat.complete_tutor_turn", side_effect=lambda _u, _t, response: {**turn, "messages": [*turn["messages"], response]}), \
             patch("routers.chat.public_tutor_session", side_effect=lambda row: {"id": row["id"], "messages": row["messages"]}):
            return self.post(question, model, session_id="session-1", conversation_version=1, **extra)

    def attached(self, topic):
        """A file the student attached, about the topic."""
        return {"content": f"Lecture notes on {topic or 'this unit'}. " * 4, "context_title": "Class notes"}

    # ---- the 31 commands and the 25 questions: the model decides; a build only ever follows a pressed button ----

    def press(self, tool, **extra):
        """The offer's button: its label as the question, the tool named, the same material."""
        return self.in_session("Make it", MagicMock(side_effect=AssertionError("a press never asks the model")), tool=tool, **extra)

    def test_no_message_builds_without_a_pressed_button_whatever_the_model_does(self, *_):
        # Review F6b round 3 (option b): every command and every build-nothing question, with the model mocked to
        # call a tool, with and without material selected, in the web app and the side panel: nothing is built.
        built = MagicMock(side_effect=AssertionError("built without a press"))
        # A guide with everything its tools open on (GUIDE), one with questions only (CARDIO), one with none (PHARM).
        materials = [{}, {"note_id": NOTE}, {"guide_id": GUIDE}, {"guide_id": CARDIO}, {"guide_id": PHARM}, self.attached("this unit")]
        plan = {"role": "ai", "text": "Plan", "study_plan": {"guide": {"id": CARDIO, "title": "Cardiac: Heart Failure"},
                                                             "test_date": None, "exam": None, "actions": []}}
        cases = [(question, tool, topic) for _d, question, tool, topic in BUILD_COMMANDS] + \
                [(question, tool, "heart failure") for _d, question in ORDINARY_QUESTIONS for tool in TOOL_NAMES]
        with patch("routers.chat._create_guide", built), patch("routers.chat._run_tool", built), \
             patch.dict(chat.GUIDE_KINDS, {"guide": ("Study Guide", "Study guide", built), "practice": ("Practice Problems", "Practice guide", built)}):
            for question, tool, topic in cases:
                for extra in materials:
                    with self.subTest(question=question, tool=tool, selected=list(extra)):
                        model = MagicMock(return_value=ToolRequest(tool, {"topic": topic, "source_guide": "Cardiac"}))
                        before = self.guides()
                        body = self.in_session(question, model, messages=[plan], **extra)
                        self.assertEqual(self.guides(), before)
                        self.assertNotEqual(body.get("action"), "created_guide")
                        if model.call_count:  # an app action or the outline editor can answer first; neither builds
                            self.assertIn(body["action"], {"offer_tool", "needs_material", "navigate"})
                        if body.get("action") == "navigate":  # a tool opened on a selected guide that has what it uses
                            self.assertIn(extra.get("guide_id"), {GUIDE, CARDIO})
                            self.assertEqual(body["pane"]["guide_id"], extra["guide_id"])
                            self.assertIsNone(body.get("study_plan"))
                body = self.post("make practice problems on moles", MagicMock(return_value=ToolRequest("practice", {"topic": "moles"})),
                                 history=[], context_title="Chem 101 Week 3", content="Moles count particles. " * 5)
                self.assertEqual(body["action"], "needs_material")
        built.assert_not_called()

    def test_every_command_reaches_the_model_with_both_tools_and_offers_one_button(self, *_):
        for discipline, question, tool, topic in BUILD_COMMANDS:
            with self.subTest(discipline=discipline, question=question):
                model = MagicMock(return_value=ToolRequest(tool, {"topic": topic}))
                before = self.guides()
                body = self.in_session(question, model, **self.attached(topic))
                self.assertEqual(_names(model.call_args.kwargs["tools"]), TOOL_NAMES)
                self.assertEqual(self.guides(), before)
                what = "a Learn set" if tool == "build_guide" else "practice problems"
                self.assertEqual(body["action"], "offer_tool")
                self.assertEqual([action["label"] for action in body["study_plan"]["actions"]], [f"Make {what} from Class notes"])

    def test_every_ordinary_question_reaches_the_model_and_builds_nothing(self, *_):
        for discipline, question in ORDINARY_QUESTIONS:
            for extra in ({"note_id": NOTE}, {"guide_id": GUIDE}, {}):
                with self.subTest(discipline=discipline, question=question, selected=list(extra)):
                    model = MagicMock(return_value="An answer.")
                    before = self.guides()
                    body = self.in_session(question, model, **extra)
                    if model.call_count:  # a study plan or an app action can answer first; neither builds
                        self.assertEqual(_names(model.call_args.kwargs["tools"]), TOOL_NAMES)
                        self.assertEqual(body["answer"], "An answer.")
                    self.assertEqual(self.guides(), before)
                    self.assertNotEqual(body.get("action"), "navigate")
                    self.assertNotEqual(body.get("action"), "created_guide")
        # Every ordinary question with a guide selected is the model's to answer: no word match answers first.
        for _discipline, question in ORDINARY_QUESTIONS:
            model = MagicMock(return_value="An answer.")
            self.in_session(question, model, guide_id=GUIDE)
            self.assertEqual(model.call_count, 1, question)

    def test_no_command_is_caught_by_a_word_match_first(self, *_):
        for _discipline, question, _tool, _topic in BUILD_COMMANDS:
            model = MagicMock(return_value="An answer.")
            self.planner.reset_mock()
            body = self.in_session(question, model, note_id=NOTE)
            self.assertEqual(model.call_count, 1, question)
            self.assertIsNone(body.get("study_plan"), question)

    # ---- the offer: one button naming the tool and the selected material ----

    def test_the_button_names_the_tool_and_the_material_and_carries_both(self, *_):
        for extra, title, picked in (({"note_id": NOTE}, "Chem notes", {"key": "note", "id": NOTE}),
                                     (self.attached("moles"), "Class notes", {"key": "attachment", "id": None})):
            for tool, what in (("build_guide", "a Learn set"), ("practice", "practice problems")):
                with self.subTest(tool=tool, selected=title):
                    # The topic and a guide the model names never change what the button is for.
                    body = self.in_session("make flashcards on the Baroque",
                                           MagicMock(return_value=ToolRequest(tool, {"topic": "the Baroque", "source_guide": "Biology"})), **extra)
                    label = f"Make {what} from {title}"
                    self.assertEqual(body["answer"], "I can do that. Press the button to start.")
                    self.assertEqual(body["action"], "offer_tool")
                    self.assertEqual(body["study_plan"]["actions"],
                                     [{"kind": "build", "label": label, "prompt": label, "tool": tool,
                                       "material": {**picked, "title": title, "hash": ANY}}])
                    self.assertEqual(body["source"]["title"], title)
                    self.assertNotIn("Baroque", json.dumps(body["study_plan"]))
        # A long title is cut between words, as the confirm line cuts it.
        body = self.in_session("quiz me", MagicMock(return_value=ToolRequest("build_guide", {"topic": ""})),
                               content="Notes. " * 10, context_title="Week 7 lecture notes on the cardiovascular system, heart failure and its treatment")
        self.assertEqual(body["study_plan"]["actions"][0]["label"], "Make a Learn set from Week 7 lecture notes on the cardiovascular system, heart…")

    # ---- a study tool asked for on the guide selected in this chat (Jude, F6b round 3) ----

    def test_a_tool_the_selected_guide_can_open_opens_at_once_in_the_pane_and_nothing_is_built(self, *_):
        # Side A: the guide has what the tool uses (its questions, cards or saved practice set): no button, no build.
        built = MagicMock(side_effect=AssertionError("built"))
        cases = [("set up Learn for it", "build_guide", "learn", f"/learn/{GUIDE}?checkin=1", "Opening Learn for Biology: Cells. It starts with a short check-in quiz."),
                 ("make me flashcards for this", "build_guide", "flashcards", f"/flashcards/study?guideId={GUIDE}", "Opening Flashcards for Biology: Cells."),
                 ("quiz me on this", "build_guide", "quiz", f"/quiz/{GUIDE}", "Opening Quiz for Biology: Cells."),
                 ("give me practice problems on this", "practice", "practice", f"/practice/{GUIDE}", "Opening Practice for Biology: Cells.")]
        with patch("routers.chat._create_guide", built), \
             patch.dict(chat.GUIDE_KINDS, {"guide": ("Study Guide", "Study guide", built), "practice": ("Practice Problems", "Practice guide", built)}):
            for question, tool, opened, href, answer in cases:
                with self.subTest(tool=opened):
                    before = self.guides()
                    body = self.in_session(question, MagicMock(return_value=ToolRequest(tool, {"topic": ""})), guide_id=GUIDE)
                    self.assertEqual(self.guides(), before)
                    self.assertEqual((body["action"], body["answer"]), ("navigate", answer))
                    self.assertEqual(body["link"]["href"], href)
                    self.assertEqual(body["pane"], {"tool": opened, "guide_id": GUIDE, "title": "Biology: Cells", "class_id": None})
                    self.assertIsNone(body.get("study_plan"))
                    self.assertEqual(body["session"]["messages"][-1]["pane"], body["pane"])
        built.assert_not_called()
        self.assertEqual(self.quiz_made, [], "opening made no quiz")
        self.practice_model.assert_not_called()
        # Questions without a saved quiz are not enough (review F6b round 4, M2): opening would make the quiz.
        for question in ("quiz me", "set up Learn for it"):
            body = self.in_session(question, MagicMock(return_value=ToolRequest("build_guide", {"topic": ""})), guide_id=CARDIO)
            self.assertEqual(body["action"], "offer_tool", question)
        self.assertEqual(self.quiz_made, [])

    def test_a_tool_the_selected_guide_cannot_open_yet_is_one_button_and_the_press_builds_once_and_opens_it(self, *_, guide=PHARM):
        # Side B: opening would need a generation (a notes-only guide): one button naming the build and the guide;
        # nothing is built until it is pressed; the press builds once ON THAT SAME GUIDE (never a new one: Jude, round 4
        # parts 2 and 3) and opens the tool on it in the pane; a second press builds nothing.
        cases = [("set up Learn for it", "build_guide", "learn", "Make a Learn set from Pharm notes", f"/learn/{guide}"),
                 ("quiz me on this", "build_guide", "quiz", "Make a quiz from Pharm notes", f"/quiz/{guide}"),
                 ("give me practice problems on this", "practice", "practice", "Make practice problems from Pharm notes", f"/practice/{guide}"),
                 ("make me flashcards for this", "build_guide", "flashcards", "Make flashcards from Pharm notes", f"/flashcards/study?guideId={guide}")]
        notes = self.row(guide)["notes"]
        for question, tool, opened, label, href in cases:
            with self.subTest(tool=opened):
                row = self.row(guide)
                for key in ("quiz_questions", "flashcards", "practice_state"):
                    row.pop(key, None)
                row["study_guide"] = ""
                self.quiz_made.clear()
                self.practice_model.reset_mock()
                before = self.guides()
                offer = self.in_session(question, MagicMock(return_value=ToolRequest(tool, {"topic": ""})), guide_id=guide)
                self.assertEqual(self.guides(), before)
                self.assertEqual(offer["action"], "offer_tool")
                self.assertIsNone(offer.get("pane"))
                button = {"kind": "build", "label": label, "prompt": label, "tool": tool,
                          "material": {"key": "guide", "id": guide, "title": "Pharm notes", "hash": ANY}}
                if opened != "practice":
                    button["open"] = opened
                self.assertEqual(offer["study_plan"]["actions"], [button])
                press = {"tool": tool, "guide_id": guide, "material_hash": offer["study_plan"]["actions"][0]["material"]["hash"],
                         **({"open_tool": opened} if opened != "practice" else {})}
                body = self.in_session(label, MagicMock(side_effect=AssertionError("a press never asks the model")), **press)
                self.assertEqual(self.guides(), before, "built on the guide the button names, never a new one")
                self.assertEqual(self.row(guide)["notes"], notes, "the student's notes are kept")
                self.assertTrue(chat.guide_opens(ME, guide, opened))
                self.assertEqual(body["pane"], {"tool": opened, "guide_id": guide, "title": "Pharm notes", "class_id": "folder-9"})
                self.assertTrue(body["link"]["href"].startswith(href), body["link"])
                self.assertTrue(body["answer"].startswith(f"Making {chat.OPEN_MAKES[opened]} from Pharm notes. Starting now.\n\n"))
                spent = (self.practice_model.call_count, list(self.quiz_made), self.row(guide).get("study_guide"))
                # Pressed again (another chat): it opens; nothing more is built or spent.
                with patch.dict(chat.GUIDE_KINDS, {"guide": ("Study Guide", "Study guide", MagicMock(side_effect=AssertionError("built twice")))}):
                    again = self.in_session(label, MagicMock(), **press)
                self.assertEqual(self.guides(), before)
                self.assertEqual((self.practice_model.call_count, list(self.quiz_made), self.row(guide).get("study_guide")), spent)
                self.assertEqual(again["pane"], body["pane"])
                self.assertTrue(again["answer"].startswith("Opening "), again["answer"])  # it just opens (review J3)
        # A guide with questions but no quiz or practice set: those are offered (its pairs are its flashcards).
        body = self.in_session("quiz me", MagicMock(return_value=ToolRequest("build_guide", {"topic": ""})), guide_id=CARDIO)
        self.assertEqual(body["study_plan"]["actions"][0]["label"], "Make a quiz from Cardiac: Heart Failure")

    def test_learn_or_quiz_pressed_on_a_notes_only_guide_builds_its_questions_onto_that_same_guide(self, *_):
        # Jude, round 4 part 3: a press builds on the guide its button names, never a new guide.
        for opened, label, href in (("learn", "Make a Learn set from Pharm notes", f"/learn/{PHARM}"),
                                    ("quiz", "Make a quiz from Pharm notes", f"/quiz/{PHARM}")):
            with self.subTest(tool=opened):
                row = self.row(PHARM)
                row.pop("quiz_questions", None)
                row.pop("flashcards", None)
                row["study_guide"] = ""
                self.quiz_made.clear()
                notes, before = row["notes"], self.guides()
                button = self.offered("quiz me on this" if opened == "quiz" else "set up Learn for it", guide_id=PHARM)
                body = self.in_session(label, MagicMock(), tool="build_guide", open_tool=opened, guide_id=PHARM,
                                       material_hash=button["material"]["hash"])
                self.assertEqual(self.guides(), before)
                self.assertEqual(self.quiz_made, [PHARM], "the questions were made on the original guide")
                self.assertEqual(self.row(PHARM)["notes"], notes)
                self.assertTrue(self.row(PHARM)["quiz_questions"])
                self.assertEqual(self.row(PHARM)["study_guide"], BUILT[0])
                self.assertTrue(body["link"]["href"].startswith(href))
                self.assertEqual(body["pane"]["guide_id"], PHARM)
                self.assertTrue(chat.guide_opens(ME, PHARM, opened))

    def test_a_failed_build_on_a_notes_only_guide_changes_nothing_and_says_why(self, *_):
        for opened, failure in (("learn", "study guide"), ("quiz", "questions")):
            with self.subTest(tool=opened, failing=failure):
                row = self.row(PHARM)
                for key in ("quiz_questions", "flashcards"):
                    row.pop(key, None)
                row["study_guide"] = ""
                kept = dict(row)
                before = self.guides()
                button = self.offered("quiz me" if opened == "quiz" else "set up Learn for it", guide_id=PHARM)
                broken_guide = MagicMock(side_effect=chat.HTTPException(status_code=502, detail="Cordia could not build a complete guide from this material"))
                broken_quiz = MagicMock(side_effect=chat.HTTPException(status_code=400, detail="No Q&A pairs found in study guide"))
                with patch.dict(chat.GUIDE_KINDS, {"guide": ("Study Guide", "Study guide", broken_guide if failure == "study guide" else (lambda *_: BUILT))}), \
                     patch("routers.chat.quiz._load_quiz", broken_quiz if failure == "questions" else self.load_quiz), \
                     patch("routers.chat.record") as counted:
                    body = self.in_session("Make it", MagicMock(), tool="build_guide", open_tool=opened, guide_id=PHARM,
                                           material_hash=button["material"]["hash"])
                self.assertEqual(body["action"], "build_failed")
                self.assertIn("could not" if failure == "study guide" else "No Q&A pairs", body["answer"])
                self.assertEqual({key: self.row(PHARM).get(key) for key in kept}, kept, "the guide is exactly as it was")
                self.assertNotIn("quiz_questions", self.row(PHARM))
                self.assertEqual(self.guides(), before)
                counted.assert_not_called()

    def test_another_students_guide_can_never_be_built_on(self, *_):
        for opened in ("learn", "quiz", "flashcards"):
            self.assertEqual(self.press("build_guide", guide_id=THEIRS, open_tool=opened, status=404)["detail"], "Guide not found")
        self.assertEqual(self.press("practice", guide_id=THEIRS, status=404)["detail"], "Guide not found")
        self.assertEqual(self.row(THEIRS)["study_guide"], "Q1: Duty?\nA1: Care.")
        self.assertNotIn("quiz_questions", self.row(THEIRS))

    def test_a_press_on_a_selected_guide_never_changes_the_number_of_guides(self, *_):
        # Every tool, on every kind of guide (everything, pairs only, notes only): the guide count never moves.
        for guide in (GUIDE, CARDIO, PHARM):
            for tool, opened in (("build_guide", "learn"), ("build_guide", "quiz"), ("build_guide", "flashcards"), ("practice", "practice")):
                with self.subTest(guide=guide, tool=opened):
                    before = self.guides()
                    self.press(tool, guide_id=guide, **({"open_tool": opened} if tool == "build_guide" else {}))
                    self.assertEqual(self.guides(), before)

    def test_learn_or_quiz_pressed_on_a_guide_without_its_saved_quiz_makes_that_quiz_on_the_same_guide(self, *_):
        # Review F6b round 4, M2: CARDIO has its questions but no saved quiz. The button names the build and the guide;
        # the press makes the quiz once on CARDIO itself (no new guide) and opens the tool on it.
        for question, opened, label, href in (("quiz me on this", "quiz", "Make a quiz from Cardiac: Heart Failure", f"/quiz/{CARDIO}"),
                                              ("set up Learn for it", "learn", "Make a Learn set from Cardiac: Heart Failure", f"/learn/{CARDIO}")):
            with self.subTest(tool=opened):
                self.row(CARDIO).pop("quiz_questions", None)
                self.quiz_made.clear()
                before = self.guides()
                offer = self.in_session(question, MagicMock(return_value=ToolRequest("build_guide", {"topic": ""})), guide_id=CARDIO)
                button = offer["study_plan"]["actions"][0]
                self.assertEqual((button["label"], button["tool"], button["open"]), (label, "build_guide", opened))
                self.assertEqual(self.quiz_made, [], "the offer made nothing")
                body = self.in_session(label, MagicMock(), tool="build_guide", open_tool=opened, guide_id=CARDIO,
                                       material_hash=button["material"]["hash"])
                self.assertEqual(self.guides(), before, "no new guide")
                self.assertEqual(self.quiz_made, [CARDIO])
                self.assertTrue(body["link"]["href"].startswith(href))
                self.assertEqual(body["pane"]["guide_id"], CARDIO)
                self.assertTrue(chat.guide_opens(ME, CARDIO, opened))
                # Pressed again: it opens; no second quiz.
                self.in_session(label, MagicMock(), tool="build_guide", open_tool=opened, guide_id=CARDIO)
                self.assertEqual(self.quiz_made, [CARDIO])

    def test_what_decides_it_is_the_callers_own_row(self, *_):
        self.assertTrue(chat.guide_opens(ME, GUIDE, "practice"))
        self.assertFalse(chat.guide_opens(OTHER, GUIDE, "practice"), "another student's guide never opens")
        self.assertFalse(chat.guide_opens(ME, PHARM, "learn"))
        for tool in ("learn", "quiz", "flashcards", "practice"):
            self.assertTrue(chat.guide_opens(ME, GUIDE, tool), tool)
        # Questions without a saved quiz or practice set: those would generate on open (round 4, M2). Flashcards are the
        # pairs themselves, made with no model call (round 4 part 2).
        for tool in ("learn", "quiz", "practice"):
            self.assertFalse(chat.guide_opens(ME, CARDIO, tool), tool)
        self.assertTrue(chat.guide_opens(ME, CARDIO, "flashcards"))
        self.assertFalse(chat.guide_opens(ME, PHARM, "flashcards"))
        # Learn also needs the study guide its page would otherwise make (round 4, Low 5).
        self.row(GUIDE)["study_guide"] = ""
        self.assertFalse(chat.guide_opens(ME, GUIDE, "learn"))
        self.assertTrue(chat.guide_opens(ME, GUIDE, "quiz"))
        self.assertEqual([chat.asked_tool("build_guide", text) for text in ("quiz me", "make flashcards", "a learn set with flashcards", "study set")],
                         ["quiz", "flashcards", "learn", "learn"])
        self.assertEqual(chat.asked_tool("practice", "quiz me"), "practice")

    # ---- a press builds only from exactly what its button names (review F6b round 4, H1) ----

    def offered(self, question, tool="build_guide", **selected):
        return self.in_session(question, MagicMock(return_value=ToolRequest(tool, {"topic": ""})), **selected)["study_plan"]["actions"][0]

    def refused(self, button, **now):
        """Press `button` with `now` selected: nothing may be built, and the Tutor offers again for what is selected."""
        before, practice_calls = self.guides(), self.practice_model.call_count
        with patch("routers.chat._create_guide", side_effect=AssertionError("built from other material")):
            body = self.in_session(button["prompt"], MagicMock(side_effect=AssertionError("no model")), tool=button["tool"],
                                   material_hash=button["material"]["hash"], **({"open_tool": button["open"]} if button.get("open") else {}), **now)
        self.assertEqual(self.guides(), before)
        self.assertEqual(self.practice_model.call_count, practice_calls)
        self.assertEqual(self.quiz_made, [])
        # A sent hash that no longer matches: "changed". No hash at all (a button from before identities): "earlier chat".
        why = "What's selected changed since that button" if button["material"].get("hash") else "That button is from an earlier chat"
        self.assertTrue(body["answer"].startswith(f"{why}, so I made nothing. "), body["answer"])
        return body

    def test_the_reviewers_swap_an_attachment_removed_and_another_attached_builds_nothing(self, *_):
        a = self.offered("make a Learn set from this", content="Chapter A covers mitosis. " * 5, context_title="chapter-A.txt")
        self.assertEqual(a["label"], "Make a Learn set from chapter-A.txt")
        self.assertEqual((a["material"]["key"], a["material"]["title"]), ("attachment", "chapter-A.txt"))
        body = self.refused(a, content="Chapter B covers meiosis. " * 5, context_title="chapter-B.txt")
        self.assertEqual(body["study_plan"]["actions"][0]["label"], "Make a Learn set from chapter-B.txt")
        self.assertNotEqual(body["study_plan"]["actions"][0]["material"]["hash"], a["material"]["hash"])
        # The same file name with other content is another file too.
        self.refused(a, content="Chapter A, second edition. " * 5, context_title="chapter-A.txt")

    def test_a_different_side_panel_page_builds_nothing(self, *_):
        page = {"content": "Moles count particles. " * 5, "context_title": "Chem 101 Week 3", "context_url": "https://lms.example/chem/3"}
        button = self.offered("make practice problems from this page", tool="practice", **page)
        self.assertEqual(button["material"]["key"], "browser")
        self.refused(button, content="Torts: duty and breach. " * 5, context_title="Law 200 Week 1", context_url="https://lms.example/law/1")

    def test_a_guide_switched_after_the_offer_builds_nothing(self, *_):
        button = self.offered("make me flashcards for this", guide_id=PHARM)
        body = self.refused(button, guide_id=CARDIO)
        # CARDIO's pairs are its flashcards: they open there at once, and nothing is built.
        self.assertEqual((body["action"], body["pane"]["tool"], body["pane"]["guide_id"]), ("navigate", "flashcards", CARDIO))
        button = self.offered("quiz me", guide_id=PHARM)
        body = self.refused(button, guide_id=CARDIO)
        self.assertEqual(body["study_plan"]["actions"][0]["label"], "Make a quiz from Cardiac: Heart Failure")
        self.assertEqual(body["study_plan"]["actions"][0]["material"]["id"], CARDIO)
        practice_button = self.offered("practice problems please", tool="practice", guide_id=PHARM)
        self.refused(practice_button, guide_id=CARDIO)

    def test_a_note_edited_after_the_offer_builds_nothing(self, *_):
        button = self.offered("make a learn set for it", note_id=NOTE)
        next(row for row in self.db.rows("smart_notes") if row["id"] == NOTE)["content"] = "<p>Moles count particles. Edited.</p>"
        self.refused(button, note_id=NOTE)

    def test_a_press_without_the_offers_hash_builds_nothing(self, *_):
        button = self.offered("make a learn set for it", note_id=NOTE)
        self.refused({**button, "material": {"hash": "0000000000000000"}}, note_id=NOTE)
        self.refused({**button, "material": {"hash": ""}}, note_id=NOTE)

    def test_the_unchanged_material_still_builds_once(self, *_):
        button = self.offered("make a learn set for it", note_id=NOTE)
        before = self.guides()
        body = self.in_session(button["prompt"], MagicMock(), tool=button["tool"], material_hash=button["material"]["hash"], note_id=NOTE)
        self.assertEqual(self.guides(), before + 1)
        self.assertEqual(body["action"], "navigate")
        self.row(self.db.rows("study_guides")[-1]["id"])["created_at"] = "2099-01-01T00:00:00+00:00"  # just now
        self.in_session(button["prompt"], MagicMock(), tool=button["tool"], material_hash=button["material"]["hash"], note_id=NOTE)
        self.assertEqual(self.guides(), before + 1)

    # ---- round 4 part 2 (Jude): practice from a note, file or page; flashcards from a guide's pairs; old buttons ----

    def test_practice_pressed_from_a_note_a_file_or_a_page_opens_its_board_ready_after_one_generation(self, *_):
        pages = {"note": {"note_id": NOTE},
                 "file": {"content": "Chapter A covers mitosis. " * 5, "context_title": "chapter-A.txt"},
                 "page": {"content": "Moles count particles. " * 5, "context_title": "Chem 101 Week 3", "context_url": "https://lms.example/chem/3"}}
        for name, selected in pages.items():
            with self.subTest(material=name):
                self.practice_model.reset_mock()
                button = self.offered("give me practice problems", tool="practice", **selected)
                before = self.guides()
                body = self.in_session(button["prompt"], MagicMock(side_effect=AssertionError("no model")), tool="practice",
                                       material_hash=button["material"]["hash"], **selected)
                self.assertEqual(self.guides(), before + 1)
                made = self.db.rows("study_guides")[-1]
                self.assertEqual(body["pane"], {"tool": "practice", "guide_id": made["id"], "title": made["title"], "class_id": None})
                self.assertTrue(chat.guide_opens(ME, made["id"], "practice"), "the board opens ready, with no Generate step")
                self.assertEqual(self.practice_model.call_count, 1, "one generation")
                made["created_at"] = "2099-01-01T00:00:00+00:00"  # just now (the database sets it; the fake doesn't)
                # Pressed again (a second tab): it opens; nothing more is built or spent.
                again = self.in_session(button["prompt"], MagicMock(), tool="practice", material_hash=button["material"]["hash"], **selected)
                self.assertEqual((self.guides(), self.practice_model.call_count), (before + 1, 1))
                self.assertEqual(again["pane"], body["pane"])
                made["created_at"] = "2000-01-01T00:00:00+00:00"  # long ago: the next case builds anew

    def test_practice_counts_once_and_a_failed_set_leaves_no_guide_behind(self, *_):
        with patch("routers.practice.record") as counted:
            button = self.offered("practice please", tool="practice", note_id=NOTE)
            self.in_session(button["prompt"], MagicMock(), tool="practice", material_hash=button["material"]["hash"], note_id=NOTE)
        self.assertEqual([call.args[1] for call in counted.call_args_list], ["practice"])
        self.db.rows("study_guides")[-1]["created_at"] = "2000-01-01T00:00:00+00:00"
        before = self.guides()
        failing = {"problems": [{"prompt": "only one"}]}  # not a whole verified set: routers/practice answers 502
        with patch("routers.practice.generate_verified_practice_set", return_value=failing):
            body = self.in_session(button["prompt"], MagicMock(), tool="practice", material_hash=button["material"]["hash"], note_id=NOTE)
            self.assertEqual(self.guides(), before, "no guide without its set")
            self.assertEqual(body["action"], "build_failed")
            self.assertIn("could not verify a complete 10-problem set", body["answer"])
            self.in_session(button["prompt"], MagicMock(), tool="practice", material_hash=button["material"]["hash"], note_id=NOTE)
            self.assertEqual(self.guides(), before, "a retry that fails again leaves none either")
        self.in_session(button["prompt"], MagicMock(), tool="practice", material_hash=button["material"]["hash"], note_id=NOTE)
        self.assertEqual(self.guides(), before + 1, "a retry that works makes exactly one")

    def test_flashcards_on_a_guide_with_pairs_open_at_once_with_no_model_call_and_no_usage(self, _auth, _require, record, *_):
        self.assertNotIn("flashcards", self.row(CARDIO))
        with patch("routers.chat._create_guide", side_effect=AssertionError("built")), \
             patch("services.llm.get_openai_client", side_effect=AssertionError("a model call")), \
             patch("routers.chat.generate_study_guide", side_effect=AssertionError("a model call")):
            body = self.in_session("make me flashcards for this", MagicMock(return_value=ToolRequest("build_guide", {"topic": ""})), guide_id=CARDIO)
        self.assertEqual((body["action"], body["pane"]["tool"], body["pane"]["guide_id"]), ("navigate", "flashcards", CARDIO))
        self.assertIsNone(body.get("study_plan"))
        self.assertEqual(record.call_count, 0, "nothing recorded")
        self.assertEqual(self.row(CARDIO)["flashcards"], [{"front": "What does digoxin do?", "back": "It slows and strengthens the heartbeat."}])
        self.assertEqual(self.guides(), 4)

    def test_an_old_build_button_with_no_material_identity_builds_nothing_and_offers_again(self, *_):
        # A button saved before round 4 ({kind, label, prompt, tool}, no material): its press comes with no hash.
        for selected, expected in (({"note_id": NOTE}, "offer_tool"), ({}, "needs_material")):
            with self.subTest(selected=list(selected)):
                before = self.guides()
                model = MagicMock(side_effect=AssertionError("no model"))
                with patch("routers.chat._create_guide", side_effect=AssertionError("built")):
                    body = self.in_session("Build the Learn set", model, tool="build_guide", material_hash=None, **selected)
                self.assertEqual(self.guides(), before)
                model.assert_not_called()
                self.assertEqual(body["action"], expected)
                self.assertTrue(body["answer"].startswith("That button is from an earlier chat, so I made nothing. "))
                self.assertNotIn("changed", body["answer"])
                if expected == "offer_tool":
                    self.assertEqual(body["study_plan"]["actions"][0]["material"]["key"], "note")
                    self.assertTrue(body["study_plan"]["actions"][0]["material"]["hash"])
                else:
                    self.assertIsNone(body.get("study_plan"))

    def test_a_press_shaped_like_the_extensions_requests_builds_only_from_that_exact_page(self, *_):
        # The side panel never sends a press (tests/test_extension_never_presses.py); if one ever comes shaped like its
        # requests (no session, the page as content and context_title), it is held to the same rule.
        page = {"history": [], "rich_text": True, "mode": "short", "context_title": "Chem 101 Week 3",
                "content": "Moles count particles. " * 5, "context_url": "https://lms.example/chem/3"}
        before = self.guides()
        body = self.post("Make practice problems", MagicMock(), tool="practice", material_hash="0000000000000000", **page)
        self.assertEqual(self.guides(), before)
        self.assertEqual(body["action"], "needs_material")  # the side panel shows no button: the line alone
        right = chat._picked(chat.Material(page["content"], {"type": "browser", "title": page["context_title"], "url": page["context_url"]}))
        body = self.post("Make practice problems", MagicMock(), tool="practice", material_hash=right["hash"], **page)
        self.assertEqual(self.guides(), before + 1)
        made = self.db.rows("study_guides")[-1]
        self.assertEqual((made["source_title"], made["notes"]), ("Chem 101 Week 3", page["content"]))

    # ---- a guide a press makes or builds on never generates on open (review J1) ----

    def open_everything(self, guide_id):
        """What opening Learn or Quiz on the guide asks the backend: the quiz they start from (routers/quiz._load_quiz,
        behind POST /quiz/<id>/session). Its page and Flashcards make nothing on the backend; whether the web makes a
        study set on open is web/lib/studySet.mjs needsStudySet (web/tests/study-set.test.mjs). Returns the model and
        usage mocks to assert on."""
        model, counted = MagicMock(side_effect=AssertionError("a model call")), MagicMock()
        with patch("routers.quiz.chat", model), patch("routers.quiz.record", counted), patch("routers.quiz.require", counted), \
             patch("routers.quiz.remaining", return_value=5), patch("services.llm.get_openai_client", model):
            try:
                REAL_LOAD_QUIZ(self.db, guide_id, ME)
            except chat.HTTPException as error:  # nothing to quiz on: said, never generated
                self.assertLess(error.status_code, 500)
        return model, counted

    def test_a_practice_guide_made_from_a_note_a_file_or_a_page_never_generates_on_open(self, *_):
        pages = {"note": {"note_id": NOTE}, "file": {"content": "Chapter A covers mitosis. " * 5, "context_title": "chapter-A.txt"},
                 "page": {"content": "Moles count particles. " * 5, "context_title": "Chem 101 Week 3", "context_url": "https://lms.example/chem/3"}}
        for name, selected in pages.items():
            with self.subTest(material=name):
                button = self.offered("give me practice problems", tool="practice", **selected)
                self.in_session(button["prompt"], MagicMock(), tool="practice", material_hash=button["material"]["hash"], **selected)
                made = self.db.rows("study_guides")[-1]
                # A practice set, not notes waiting for a study set: web/lib/studySet.mjs needsStudySet is false for it.
                self.assertEqual((made["source_type"], made["study_guide"]), ("practice", ""))
                model, counted = self.open_everything(made["id"])
                model.assert_not_called()
                counted.assert_not_called()
                made["created_at"] = "2000-01-01T00:00:00+00:00"

    def test_a_guide_a_press_built_on_never_generates_on_open(self, *_):
        for opened in ("learn", "quiz", "flashcards"):
            with self.subTest(tool=opened):
                row = self.row(PHARM)
                for key in ("quiz_questions", "flashcards"):
                    row.pop(key, None)
                row["study_guide"] = ""
                self.press("build_guide", guide_id=PHARM, open_tool=opened)
                self.row(PHARM).setdefault("quiz_questions", [{"question": "Q", "options": ["A", "B", "C", "D"], "correct_index": 0}])  # warmup's
                self.assertTrue(self.row(PHARM)["study_guide"].strip(), "it has its study guide, so nothing is made on open")
                model, counted = self.open_everything(PHARM)
                model.assert_not_called()
                counted.assert_not_called()

    # ---- two presses of the same build at the same moment (review L4) ----

    def test_two_presses_at_once_build_once(self, *_):
        import threading
        import time
        button = self.offered("give me practice problems", tool="practice", note_id=NOTE)
        body = chat.ChatRequest(question=button["prompt"], content="", note_id=NOTE, tool="practice", material_hash=button["material"]["hash"])
        slow = MagicMock(side_effect=lambda *_a, **_k: time.sleep(0.4) or {"problems": [{"prompt": str(n)} for n in range(10)]})
        replies, before = [], self.guides()
        with patch("routers.practice.generate_verified_practice_set", slow), patch("routers.practice.record") as counted, \
             patch.object(chat, "BUILD_WINDOW", timedelta(days=3)):  # the fake database dates new rows yesterday
            def press():
                replies.append(chat._reply(body, ME, body.question, chat._load_material(body, ME), None, "explain", None, ""))
            threads = [threading.Thread(target=press) for _ in range(2)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(10)
        self.assertEqual(slow.call_count, 1, "one generation")
        self.assertEqual(counted.call_count, 1, "one usage record")
        self.assertEqual(self.guides(), before + 1, "one guide")
        self.assertEqual({reply.pane["guide_id"] for reply in replies}, {self.db.rows("study_guides")[-1]["id"]})
        self.assertEqual(chat._CLAIMS, {}, "no claim is left behind")

    # ---- a typed "open <tool> for <guide>" follows the same rule (review F6b round 4, L6) ----

    def test_a_typed_open_of_a_tool_that_would_generate_never_opens_it(self, *_):
        turn = {"id": "session-1", "messages": []}
        selected = lambda guide_id: chat._load_material(chat.ChatRequest(question="q", content="", guide_id=guide_id), ME)
        for tab in ("flashcards", "quiz", "practice"):
            with self.subTest(tab=tab), patch("routers.chat.plan_app_action", return_value={"action": "open", "guide_id": PHARM, "tab": tab}):
                # Not ready and not the selected guide: a line to pick it, no button.
                body = REAL_APP_ACTION(ME, f"open {tab} for my Pharm notes", chat.Material(""), "Bearer t", turn)
                self.assertEqual(body.answer, f"Pick Pharm notes in the picker above, and I'll make {chat.OPEN_MAKES[tab]} from it.")
                self.assertIsNone(body.study_plan)
                self.assertIsNone(body.link)
                # Not ready and selected: the offer's one button for that build and that guide.
                body = REAL_APP_ACTION(ME, f"open {tab} for my Pharm notes", selected(PHARM), "Bearer t", turn)
                self.assertEqual(body.action, "offer_tool")
                self.assertEqual(body.study_plan["actions"][0]["label"], f"Make {chat.OPEN_MAKES[tab]} from Pharm notes")
                self.assertIsNone(body.link)
            # Ready: it opens as before, with the pane.
            with patch("routers.chat.plan_app_action", return_value={"action": "open", "guide_id": GUIDE, "tab": tab}):
                body = REAL_APP_ACTION(ME, f"open {tab} for Biology", chat.Material(""), "Bearer t", turn)
                self.assertEqual((body.action, body.pane["tool"], body.pane["guide_id"]), ("navigate", tab, GUIDE))
        self.assertEqual(self.guides(), 4)  # the four guides set up above: nothing added
        self.practice_model.assert_not_called()

    def test_pressing_the_button_builds_once_from_the_same_material_with_the_confirm_line(self, *_):
        offer = self.in_session("give me practice problems", MagicMock(return_value=ToolRequest("practice", {"topic": "moles"})), note_id=NOTE)
        button = offer["study_plan"]["actions"][0]
        before = self.guides()
        body = self.in_session(button["prompt"], MagicMock(side_effect=AssertionError("a press never asks the model")),
                               tool=button["tool"], note_id=button["material"]["id"])
        self.assertEqual(self.guides(), before + 1)
        made = self.db.rows("study_guides")[-1]
        self.assertEqual((made["source_id"], made["user_id"]), (NOTE, ME))
        self.assertTrue(body["answer"].startswith("Making practice problems from Chem notes. Starting now.\n\nOpening Practice for Chem notes — Practice Problems"))
        self.assertEqual(body["pane"]["guide_id"], made["id"])

    def test_with_nothing_selected_the_tutor_says_to_pick_a_guide_and_offers_no_button(self, *_):
        # No lookup: not a guide whose title names the topic, not the guide the model named, not the last plan's guide.
        plan = {"role": "ai", "text": "Plan", "study_plan": {"guide": {"id": GUIDE, "title": "Biology: Cells"}, "test_date": None,
                                                              "exam": None, "actions": []}}
        for tool, what in (("build_guide", "a Learn set"), ("practice", "practice problems")):
            for args in ({"topic": "heart failure"}, {"topic": "heart failure", "source_guide": "Cardiac"}, {"topic": ""}):
                with self.subTest(tool=tool, args=args):
                    before = self.guides()
                    body = self.in_session("practice problems on heart failure", MagicMock(return_value=ToolRequest(tool, args)), messages=[plan])
                    self.assertEqual(self.guides(), before)
                    self.assertEqual(body["answer"], f"Pick a guide in the picker above, and I'll make {what} from it.")
                    self.assertEqual(body["action"], "needs_material")
                    self.assertIsNone(body.get("study_plan"))
                    self.assertIsNone(body.get("link"))
                    self.assertIsNone(body.get("source"), "a tool's reply is never marked as a general answer")
                    self.assertNotIn("focused on", body["answer"])
                    self.assertNotIn("heart failure", body["answer"])

    def test_another_students_guide_is_never_used(self, *_):
        before = self.guides()
        body = self.in_session("make flashcards from my torts outline",
                               MagicMock(return_value=ToolRequest("build_guide", {"topic": "torts", "source_guide": "Torts Outline"})))
        self.assertEqual(self.guides(), before)
        self.assertNotIn(THEIRS, json.dumps(body))
        for tool in TOOL_NAMES:  # a press with another student's guide is a 404, never a build
            self.assertEqual(self.press(tool, guide_id=THEIRS, status=404)["detail"], "Guide not found")
        self.assertEqual(self.guides(), before)

    def test_nothing_that_guessed_a_source_is_left(self, *_):
        for name in ("_covers", "_word_stem", "_stems", "_guide_on", "_tool_source", "_guide_material", "_topic_words", "GENERIC_WORDS"):
            self.assertFalse(hasattr(chat, name), name)

    def test_the_extension_gets_the_line_alone_and_its_contract_is_unchanged(self, *_):
        page = {"history": [], "rich_text": True, "mode": "short", "context_title": "Chem 101 Week 3",
                "content": "Moles count particles. Avogadro's number relates moles to particles. " * 5}
        for extra in (page, {**page, "skill": "explain", "content": "", "context_title": ""}):
            before = self.guides()
            body = self.post("practice problems on the Baroque", MagicMock(return_value=ToolRequest("practice", {"topic": "the Baroque"})), **extra)
            self.assertEqual(self.guides(), before)
            self.assertEqual(body["answer"], "To make practice problems, open the Tutor in the Cordia web app and pick a guide in the picker.")
            self.assertIsNone(body.get("study_plan"))
            self.assertEqual(set(body) - {"answer", "action", "guide", "source", "link", "confirm", "visual", "study_plan", "skill", "session", "pane"}, set())

    # ---- the press path (ChatRequest.tool), as before ----

    def test_the_confirm_line_shows_while_a_press_builds(self, *_):
        seen = []

        def build(*_args):
            seen.append(tutor_status.steps_for(ME, "11111111-1111-4111-8111-111111111111"))
            return BUILT

        session = "11111111-1111-4111-8111-111111111111"
        turn = {"id": session, "run_id": "run-1", "active_skill": "explain", "conversation_version": 1,
                "messages": [{"role": "user", "text": "Make practice problems from Class notes"}]}
        board = {"problems": [{"prompt": str(n)} for n in range(10)]}
        with patch("routers.practice.generate_verified_practice_set", side_effect=lambda *_a, **_k: build() and board), \
             patch("routers.chat.claim_tutor_turn", return_value=turn), \
             patch("routers.chat.complete_tutor_turn", side_effect=lambda _u, _t, response: {**turn, "messages": [*turn["messages"], response]}), \
             patch("routers.chat.public_tutor_session", side_effect=lambda row: {"id": row["id"], "messages": row["messages"]}):
            body = self.post("Make practice problems from Class notes", MagicMock(side_effect=AssertionError("no model")), session_id=session,
                             conversation_version=1, tool="practice", **self.attached("heart failure"))
        line = "Making practice problems from Class notes. Starting now."
        self.assertEqual(seen, [[line]])
        self.assertTrue(body["answer"].startswith(f"{line}\n\nOpening Practice for Class notes — Practice Problems"))

    def test_a_learn_set_pressed_for_a_selected_guide_opens_learn_and_builds_nothing(self, *_):
        before = self.guides()
        body = self.press("build_guide", guide_id=GUIDE)
        self.assertEqual(self.guides(), before)
        self.assertEqual(body["link"]["href"], f"/learn/{GUIDE}?checkin=1")
        self.assertEqual(body["answer"], "Opening Learn for Biology: Cells. It starts with a short check-in quiz.")

    def test_practice_pressed_for_a_selected_guide_saves_the_boards_set_on_it_and_opens_practice(self, *_):
        before = self.guides()
        body = self.press("practice", guide_id=CARDIO)
        self.assertEqual(self.guides(), before)
        self.assertEqual(len(self.row(CARDIO)["practice_state"]["problems"]), 10)
        self.assertEqual(body["pane"], {"tool": "practice", "guide_id": CARDIO, "title": "Cardiac: Heart Failure", "class_id": "folder-9"})
        self.assertEqual(body["link"]["href"], f"/practice/{CARDIO}")

    def test_a_press_with_nothing_selected_builds_nothing_and_looks_nothing_up(self, *_):
        plan = {"role": "ai", "text": "Plan", "study_plan": {"guide": {"id": GUIDE, "title": "Biology: Cells"}, "test_date": None,
                                                              "exam": None, "actions": []}}
        before = self.guides()
        body = self.in_session("Make it", MagicMock(side_effect=AssertionError("no model")), messages=[plan], tool="practice")
        self.assertEqual(self.guides(), before)
        self.assertEqual(body["action"], "needs_material")
        self.assertEqual(body["answer"], "That button is from an earlier chat, so I made nothing. "
                                         "Pick a guide in the picker above, and I'll make practice problems from it.")

    def test_the_same_learn_set_pressed_twice_is_built_once(self, *_):
        first = self.press("build_guide", note_id=NOTE)
        self.db.rows("study_guides")[-1]["created_at"] = "2099-01-01T00:00:00+00:00"  # just now
        second = self.press("build_guide", note_id=NOTE)
        self.assertEqual(len([row for row in self.db.rows("study_guides") if row.get("source_id") == NOTE]), 1)
        self.assertEqual(second["link"], first["link"])

    def test_the_build_button_runs_the_tool_without_asking_the_model(self, *_):
        model = MagicMock(return_value="An answer.")
        body = self.in_session("Build the Learn set", model, note_id=NOTE, tool="build_guide")
        model.assert_not_called()
        self.assertTrue(body["answer"].startswith("Making a Learn set from Chem notes. Starting now."))

    # ---- what counts and what is offered ----

    def test_deciding_to_call_a_tool_is_not_a_tutor_use_but_the_build_counts_as_a_guide(self, _auth, require, record, *_):
        self.in_session("make a learn set for it", MagicMock(return_value=ToolRequest("build_guide", {"topic": ""})), note_id=NOTE)
        self.assertEqual([call.args[1] for call in record.call_args_list], [])
        self.press("build_guide", note_id=NOTE)
        self.assertEqual([call.args[1] for call in record.call_args_list], ["guide"])
        record.reset_mock()
        self.in_session("what is a mole?", MagicMock(return_value="A count."), note_id=NOTE)
        self.assertEqual([call.args[1] for call in record.call_args_list], ["tutor"])

    def test_the_extension_is_offered_only_practice_and_its_contract_is_unchanged(self, *_):
        extension = {"history": [], "rich_text": True, "mode": "short", "context_title": "Chem 101 Week 3",
                     "content": "Moles count particles. Avogadro's number relates moles to particles. " * 5}
        model = MagicMock(return_value="An answer.")
        body = self.post("make a learn set for this", model, **extension)
        self.assertEqual(_names(model.call_args.kwargs["tools"]), ["practice"])
        self.assertEqual(body["answer"], "An answer.")
        self.assertEqual(set(body) - {"answer", "action", "guide", "source", "link", "confirm", "visual", "study_plan", "skill", "session", "pane"}, set())
        body = self.post("I need practice problems on moles", MagicMock(return_value=ToolRequest("practice", {"topic": "moles"})), **extension)
        self.assertEqual(body["action"], "needs_material")

    def test_no_tools_while_explaining_a_retain_miss_or_working_on_an_assignment(self, *_):
        body = chat.ChatRequest(question="q", content="", assignment_key="canvas-1")
        self.assertIsNone(chat._tutor_tools(body, "explain", {"id": "s"}))
        self.assertIsNone(chat._tutor_tools(chat.ChatRequest(question="q", content=""), "plan", {"id": "s"}))
        self.assertEqual(_names(chat._tutor_tools(chat.ChatRequest(question="q", content=""), None, {"id": "s"})), TOOL_NAMES)

    def test_the_planner_never_sees_a_request_to_make_something_to_study(self, *_):
        for _discipline, question, _tool, _topic in BUILD_COMMANDS:
            self.assertFalse(chat._asks_for_app_action(question), question)
        for question in ["make a class called Art History", "create a notes page for week 3", "Open my calendar",
                         "create a folder for my practice tests", "Make a class called Quiz Prep", "open my flashcards"]:
            self.assertTrue(chat._asks_for_app_action(question), question)

    def test_asking_for_something_to_study_with_skips_the_planner_and_the_outline_editor(self, *_):
        # Review F6b-6: a class named in the request, or "rewrite … as", made these an app action or an outline edit.
        asks = ["Make a Learn set for my Biology class", "Create a quiz for my Art History class",
                "Rewrite this outline as a Learn set", "Build flashcards for my Business Law course",
                "Turn my Gatsby notes into a practice set", "Set up a quiz for my Data Structures class"]
        for question in asks:
            with self.subTest(question=question):
                self.assertFalse(chat._asks_for_app_action(question))
                self.assertFalse(chat._asks_to_edit_outline(question))
                self.planner.reset_mock()
                model = MagicMock(return_value=ToolRequest("build_guide", {"topic": ""}))
                body = self.in_session(question, model, guide_id=CARDIO)
                self.planner.assert_not_called()
                self.assertEqual(model.call_count, 1)
                # CARDIO has questions but no saved quiz, cards or practice set: each is one button (round 4, M2).
                if "flashcards" in question.lower():  # the pairs are its cards: Flashcards opens at once (round 4 part 2)
                    self.assertEqual(body["pane"]["tool"], "flashcards")
                    continue
                what = "a quiz" if "quiz" in question.lower() else "a Learn set"
                self.assertEqual(body["study_plan"]["actions"][0]["label"], f"Make {what} from Cardiac: Heart Failure")
        # Edits to the outline and app actions still go where they did.
        for question in ["fix the spelling of GihHub", "add a section on practice problems to my notes", "rewrite the practice section"]:
            self.assertTrue(chat._asks_to_edit_outline(question), question)

    def test_folders_and_outline_edits_named_with_a_study_word_are_not_study_set_requests(self, *_):
        # Review F6b round 2 (and the earlier routing cases): (study set, app action, outline edit).
        app, edit, study, neither = (False, True, False), (False, False, True), (True, False, False), (False, False, False)
        cases = {
            "create a folder called Practice": app, "make a new class for my quizzes": app, "open my practice tests": app,
            "make a folder for practice problems": app, "Create a new folder named Quiz 3 review": app,
            "move my practice problems into the Biology folder": app, "delete the practice problems guide": app,
            "open Learn for the art history guide": app, "create a folder for my practice tests": app,
            "create a practice folder": app, "make a quiz folder": app, "create a flashcard folder": app,
            "make flashcards folder for bio": app, "Make a class called Quiz Prep": app,
            "make the practice questions heading bold": edit, "rewrite this outline as practice notes for the exam": edit,
            "rewrite the outline into practice questions format": edit, "make my outline shorter and add flashcards at the end": edit,
            "add a quiz section to my notes": edit, "make my study guide shorter": edit, "make the study guide section clearer": edit,
            "rewrite the practice section": edit, "fix the spelling of GihHub": edit,
            "set up a study group for practice": neither, "give me a summary of the quiz results": neither,
            "make it a practice test": study, "make flashcards for my Contracts folder": study,
            "make a quiz from my Biology class page": study, "Make a Learn set for my Biology class": study,
            "Create a quiz for my Art History class": study, "Rewrite this outline as a Learn set": study,
            "make flashcards on torts": study, "give me practice problems on recursion": study,
            "Turn my Gatsby notes into a practice set": study, "make my notes into a quiz": study,
            "make a quiz on parts of speech": study, "make flashcards on bullet points in persuasive writing": study,
        }
        for question, (is_study, is_app, is_edit) in cases.items():
            with self.subTest(question=question):
                self.assertEqual(bool(chat.STUDY_SET_REQUEST.search(question)), is_study)
                self.assertEqual(chat._asks_for_app_action(question), is_app)
                self.assertEqual(chat._asks_to_edit_outline(question), is_edit)
        # "rename my flashcards to Torts flashcards" is both an app action and an edit, as before; the app action runs first.
        self.assertFalse(chat.STUDY_SET_REQUEST.search("rename my flashcards to Torts flashcards"))
        self.assertTrue(chat._asks_for_app_action("rename my flashcards to Torts flashcards"))


class ConfirmLineTests(unittest.TestCase):
    """The confirm line names the material a set is built from, never a topic (review F6b round 2)."""

    def test_it_names_the_source_and_never_a_focus(self):
        self.assertEqual(chat.confirm_line("guide", "Cardiac notes"), "Making a Learn set from Cardiac notes. Starting now.")
        self.assertEqual(chat.confirm_line("practice", "Cardiac notes"), "Making practice problems from Cardiac notes. Starting now.")
        self.assertEqual(chat.confirm_line("practice", ""), "Making practice problems from your material. Starting now.")

    def test_a_long_title_is_cut_between_words(self):
        line = chat.confirm_line("practice", "Week 7 lecture notes on the cardiovascular system, heart failure and its treatment")
        self.assertEqual(line, "Making practice problems from Week 7 lecture notes on the cardiovascular system, heart… Starting now.")


class ToolPromptTests(unittest.TestCase):
    def test_the_tools_say_when_to_build_and_when_not_in_words_for_any_subject(self):
        build, practice = (tool["function"] for tool in TUTOR_TOOLS)
        self.assertEqual((build["name"], practice["name"]), ("build_guide", "practice"))
        self.assertIn("Do not call it for a question about a topic", build["description"])
        self.assertIn("when the student says not to or not yet", build["description"])
        self.assertIn("Do not call it for one question you can answer", practice["description"])
        self.assertEqual(build["parameters"]["required"], ["topic"])

    def test_the_longest_confirm_line_is_kept_whole_as_a_step_and_reads_as_one_on_the_web(self):
        # web/lib/tutorStatus.mjs isConfirmLine shows it unclamped; the step store must not cut "Starting now." off.
        for kind in ("guide", "practice"):
            for title in ("w" * 200, "word " * 40):
                line = chat.confirm_line(kind, title)
                self.assertLessEqual(len(line), tutor_status.MAX_STEP_CHARS)
                self.assertRegex(line, r"^Making .+[.…] Starting now\.$")
        self.assertEqual(len(chat.confirm_line("practice", "w" * 200)), 104)

    def test_practice_is_asked_to_be_on_the_topic_from_the_material_and_without_one_nothing_changes(self):
        sent = []

        def reply(_client, _feature, messages, **_):
            sent.append(messages[-1]["content"])
            return _openai_tool_response(content='{"problems": []}')

        with patch("services.llm.classify_practice_area", return_value={"area": "general", "subject_area": ""}), \
             patch("services.llm.chat", side_effect=reply), patch("services.llm.get_openai_client"):
            llm.generate_practice_guide("Notes.", "", focus="recursion")
            llm.generate_practice_guide("Notes.", "")
        self.assertIn("The student asked for problems on: recursion. Write them on the parts of the material about that; "
                      "if the material does not cover it, write them from the whole material.", sent[0])
        self.assertNotIn("asked for problems on", sent[1])

    def test_the_planner_no_longer_builds(self):
        self.assertNotIn('"make"', llm.APP_ACTION_RULES)
        self.assertIn("which the Tutor does itself", llm.APP_ACTION_RULES)


class EvalScriptTests(unittest.TestCase):
    """scripts/eval_tutor_tools.py says which model its estimate assumes and never runs off Claude Haiku (review F6b
    round 2). Neither run here calls a model."""

    def run_eval(self, *args, **env):
        import os
        import subprocess
        clean = {key: value for key, value in os.environ.items() if key not in {"ANTHROPIC_API_KEY", "GROQ_API_KEY", "CLASSROOM_LIGHT_MODEL"}}
        return subprocess.run([sys.executable, str(ROOT / "scripts" / "eval_tutor_tools.py"), *args], capture_output=True, text=True,
                              env={**clean, **env}, timeout=60)

    def test_the_estimate_names_the_model_it_assumes(self):
        done = self.run_eval("--estimate")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("The estimate assumes Claude Haiku 5.5 (claude-haiku-5-5)", done.stdout)
        self.assertIn("--estimate: nothing was called.", done.stdout)

    def test_a_live_run_stops_when_the_light_tier_is_not_claude_haiku(self):
        done = self.run_eval(ANTHROPIC_API_KEY="not-a-real-key", CLASSROOM_LIGHT_MODEL="claude-sonnet-5-5")
        self.assertEqual(done.returncode, 2, done.stdout + done.stderr)
        self.assertIn("Stopped: this eval checks Claude Haiku", done.stdout)
        self.assertIn("Nothing was called.", done.stdout)
        self.assertNotIn("Actual cost", done.stdout)


def _openai_tool_response(name=None, arguments="{}", content=""):
    calls = [SimpleNamespace(id="call-1", type="function", function=SimpleNamespace(name=name, arguments=arguments))] if name else None
    return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content, tool_calls=calls), finish_reason="stop")],
                           usage=SimpleNamespace(prompt_tokens=10, completion_tokens=3, prompt_tokens_details=None))


class ModelCallTests(unittest.TestCase):
    def test_a_tool_call_comes_back_as_a_tool_request_and_is_logged_as_its_own_usage_row(self):
        client = MagicMock()
        client.chat.completions.create.return_value = _openai_tool_response("build_guide", '{"topic": "the Baroque"}')
        with patch("services.llm.get_openai_client", return_value=client), patch.object(llm_calls, "log_usage") as logged:
            result = answer_question("can you make flashcards for the Baroque", "", allow_clarification=True, tools=TUTOR_TOOLS)
        self.assertEqual((type(result).__name__, result.name, result.arguments), ("ToolRequest", "build_guide", {"topic": "the Baroque"}))
        sent = client.chat.completions.create.call_args.kwargs
        self.assertEqual(_names(sent["tools"]), TOOL_NAMES)
        self.assertEqual(sent["tool_choice"], "auto")
        self.assertEqual(logged.call_args.args[1], "tutor_tool_build_guide")
        self.assertEqual(sent["model"], models.LIGHT_MODEL, "the Tutor's light tier, as before")

    def test_a_text_answer_is_logged_as_the_tutor_feature_and_unknown_tools_are_ignored(self):
        client = MagicMock()
        client.chat.completions.create.return_value = _openai_tool_response(content="Osmosis is water moving.")
        with patch("services.llm.get_openai_client", return_value=client), patch.object(llm_calls, "log_usage") as logged:
            self.assertEqual(answer_question("what is osmosis?", "", allow_clarification=True, tools=TUTOR_TOOLS), "Osmosis is water moving.")
        self.assertEqual(logged.call_args.args[1], "tutor_general")
        client.chat.completions.create.return_value = _openai_tool_response("delete_everything", content="ok")
        with patch("services.llm.get_openai_client", return_value=client), patch.object(llm_calls, "log_usage"):
            self.assertEqual(answer_question("q", "", allow_clarification=True, tools=TUTOR_TOOLS), "ok")

    def test_a_tool_call_the_provider_rejects_is_asked_again_once_without_tools(self):
        # Review F6b-4: Groq answers 400 tool_use_failed when it can't parse the model's tool call.
        rejected = Exception("Error code: 400 - {'error': {'code': 'tool_use_failed'}}")
        rejected.status_code = 400
        rejected.body = {"error": {"message": "Failed to call a function", "code": "tool_use_failed"}}
        client = MagicMock()
        client.chat.completions.create.side_effect = [rejected, _openai_tool_response(content="Osmosis is water moving.")]
        with patch("services.llm.get_openai_client", return_value=client), patch.object(llm_calls, "log_usage") as logged:
            self.assertEqual(answer_question("what is osmosis?", "", allow_clarification=True, tools=TUTOR_TOOLS), "Osmosis is water moving.")
        first, second = (call.kwargs for call in client.chat.completions.create.call_args_list)
        self.assertEqual(_names(first["tools"]), TOOL_NAMES)
        self.assertNotIn("tools", second)
        self.assertNotIn("tool_choice", second)
        self.assertEqual(second["messages"], first["messages"])
        self.assertEqual(logged.call_args.args[1], "tutor_general")
        # Any other refusal, or a second one, fails the turn as before.
        other = Exception("Error code: 400 - context too long")
        other.status_code = 400
        client.chat.completions.create.side_effect = [other]
        with patch("services.llm.get_openai_client", return_value=client), patch.object(llm_calls, "log_usage"):
            with self.assertRaises(Exception):
                answer_question("q", "", allow_clarification=True, tools=TUTOR_TOOLS)
        client.chat.completions.create.reset_mock()
        client.chat.completions.create.side_effect = [rejected, rejected]
        with patch("services.llm.get_openai_client", return_value=client), patch.object(llm_calls, "log_usage"):
            with self.assertRaises(Exception):
                answer_question("q", "", allow_clarification=True, tools=TUTOR_TOOLS)
        self.assertEqual(client.chat.completions.create.call_count, 2)

    def test_without_tools_nothing_changes(self):
        client = MagicMock()
        client.chat.completions.create.return_value = _openai_tool_response(content="ok")
        with patch("services.llm.get_openai_client", return_value=client), patch.object(llm_calls, "log_usage"):
            answer_question("q", "ctx", allow_clarification=True)
        self.assertNotIn("tools", client.chat.completions.create.call_args.kwargs)

    def test_claude_gets_the_tools_in_its_own_format_and_its_tool_use_comes_back_in_the_openai_shape(self):
        final = SimpleNamespace(
            content=[SimpleNamespace(type="text", text="Sure."),
                     SimpleNamespace(type="tool_use", id="toolu_1", name="practice", input={"topic": "recursion"})],
            stop_reason="tool_use",
            usage=SimpleNamespace(input_tokens=40, output_tokens=7, cache_read_input_tokens=0),
        )
        stream = MagicMock()
        stream.__enter__.return_value.get_final_message.return_value = final
        client = MagicMock()
        client.beta.messages.stream.return_value = stream
        with patch.object(models, "ANTHROPIC", True), patch.object(llm_calls, "log_usage") as logged:
            response = llm_calls.chat(client, "tutor_rich", model="claude-haiku-5-5", messages=[{"role": "user", "content": "x"}], tools=TUTOR_TOOLS)
        sent = client.beta.messages.stream.call_args.kwargs
        self.assertEqual([tool["name"] for tool in sent["tools"]], TOOL_NAMES)
        self.assertEqual(sent["tools"][0]["input_schema"]["required"], ["topic"])
        self.assertEqual(sent["tool_choice"], {"type": "auto"})
        self.assertEqual(sent["output_config"], {"effort": "low"}, "the Tutor stays on Haiku at low effort")
        call = response.choices[0].message.tool_calls[0]
        self.assertEqual((call.function.name, json.loads(call.function.arguments)), ("practice", {"topic": "recursion"}))
        self.assertEqual(response.choices[0].finish_reason, "tool_calls")
        self.assertEqual(logged.call_args.args[1:], ("tutor_tool_practice", "claude-haiku-5-5"))

    def test_claude_without_tools_sends_none(self):
        final = SimpleNamespace(content=[SimpleNamespace(type="text", text="ok")], stop_reason="end_turn",
                                usage=SimpleNamespace(input_tokens=1, output_tokens=1, cache_read_input_tokens=0))
        stream = MagicMock()
        stream.__enter__.return_value.get_final_message.return_value = final
        client = MagicMock()
        client.beta.messages.stream.return_value = stream
        with patch.object(models, "ANTHROPIC", True), patch.object(llm_calls, "log_usage") as logged:
            response = llm_calls.chat(client, "tutor_rich", model="claude-haiku-5-5", messages=[{"role": "user", "content": "x"}])
        self.assertNotIn("tools", client.beta.messages.stream.call_args.kwargs)
        self.assertIsNone(response.choices[0].message.tool_calls)
        self.assertEqual(logged.call_args.args[1], "tutor_rich")


if __name__ == "__main__":
    unittest.main()
