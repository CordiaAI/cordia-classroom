"""F6b item 1: the Tutor model decides when the student asks for a Learn set or practice problems (its build_guide and
practice tools), and a build always starts with one line saying what is being made. The model is mocked here; the
same 31 commands and 25 questions run against the real model in scripts/eval_tutor_tools.py."""
import json
import sys
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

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
from tutor_tool_cases import BUILD_COMMANDS, ORDINARY_QUESTIONS  # noqa: E402

AUTH = {"Authorization": "Bearer test"}
ME, OTHER = "student-1", "student-2"
GUIDE = "11111111-1111-4111-8111-111111111111"
CARDIO = "44444444-4444-4444-8444-444444444444"
THEIRS = "22222222-2222-4222-8222-222222222222"
NOTE = "33333333-3333-4333-8333-333333333333"
BUILT = ("Q1: What is a mole?\nA1: A count of particles.", [{"front": "What is a mole?", "back": "A count of particles."}])
TOOL_NAMES = ["build_guide", "practice"]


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
            {"id": GUIDE, "user_id": ME, "title": "Biology: Cells", "folder_id": None, "study_guide": "Q1: What is a cell?\nA1: A unit.",
             "notes": "", "updated_at": "2026-11-17", "flashcard_progress": {}},
            {"id": CARDIO, "user_id": ME, "title": "Cardiac: Heart Failure", "folder_id": "folder-9",
             "study_guide": "Q1: What does digoxin do?\nA1: It slows and strengthens the heartbeat.", "notes": "", "updated_at": "2026-11-16"},
            {"id": THEIRS, "user_id": OTHER, "title": "Torts Outline", "folder_id": None, "study_guide": "Q1: Duty?\nA1: Care.", "notes": "",
             "updated_at": "2026-11-18"},
        ])
        self.db.rows("smart_notes").append({"id": NOTE, "user_id": ME, "title": "Chem notes", "folder_id": None,
                                            "content": "<p>Moles count particles.</p>"})
        self.planner = MagicMock(return_value=None)
        self.patches = [patch("routers.chat.get_supabase", return_value=self.db),
                        patch("routers.calendar.calendar_for", return_value={"connected": False, "items": []}),
                        patch("routers.chat._app_action", self.planner),
                        patch("routers.chat.connectors.tutor_material", return_value=None),
                        patch.dict(chat.GUIDE_KINDS, {"guide": ("Study Guide", "Study guide", lambda *_: BUILT),
                                                      "practice": ("Practice Problems", "Practice guide", lambda *_: BUILT)})]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()

    def guides(self):
        return len(self.db.rows("study_guides"))

    def post(self, question, model, **extra):
        limiter.reset()  # 30 a minute per client
        with patch("routers.chat.answer_question", model):
            response = self.client.post("/chat", headers=AUTH, json={"question": question, "content": "", "local_date": "2026-11-18", **extra})
        self.assertEqual(response.status_code, 200, response.text)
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

    # ---- the 31 commands and the 25 questions: the model decides, the route does what it decided ----

    def test_every_command_reaches_the_model_with_both_tools_and_builds_once_with_a_confirm_line(self, *_):
        for discipline, question, tool, topic in BUILD_COMMANDS:
            with self.subTest(discipline=discipline, question=question):
                model = MagicMock(return_value=ToolRequest(tool, {"topic": topic}))
                before = self.guides()
                body = self.in_session(question, model, **self.attached(topic))
                self.assertEqual(_names(model.call_args.kwargs["tools"]), TOOL_NAMES)
                self.assertEqual(self.guides(), before + 1)
                # The line names the attached file it is built from; practice also names the topic it is on.
                what = "a Learn set" if tool == "build_guide" else "practice problems"
                focus = f", focused on {topic}" if tool == "practice" and topic else ""
                line = f"Making {what} from Class notes{focus}. Starting now."
                self.assertEqual(body["answer"].split("\n\n")[0], line)
                if tool == "build_guide":
                    self.assertEqual(body["action"], "navigate")
                    self.assertTrue(body["link"]["href"].startswith("/learn/"))
                else:
                    self.assertEqual(body["action"], "created_guide")
                self.db.rows("study_guides")[-1]["created_at"] = "2000-01-01T00:00:00+00:00"  # long ago: the next build is new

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

    # ---- the confirm line is the first thing the student sees ----

    def test_the_confirm_line_shows_while_it_builds(self, *_):
        seen = []

        def build(*_args):
            seen.append(tutor_status.steps_for(ME, "11111111-1111-4111-8111-111111111111"))
            return BUILT

        session = "11111111-1111-4111-8111-111111111111"
        turn = {"id": session, "run_id": "run-1", "active_skill": "explain", "conversation_version": 1,
                "messages": [{"role": "user", "text": "Make practice problems on heart failure, digoxin and diuretics"}]}
        model = MagicMock(return_value=ToolRequest("practice", {"topic": "heart failure, digoxin and diuretics"}))
        with patch.dict(chat.GUIDE_KINDS, {"practice": ("Practice Problems", "Practice guide", build)}), \
             patch("routers.chat.claim_tutor_turn", return_value=turn), \
             patch("routers.chat.complete_tutor_turn", side_effect=lambda _u, _t, response: {**turn, "messages": [*turn["messages"], response]}), \
             patch("routers.chat.public_tutor_session", side_effect=lambda row: {"id": row["id"], "messages": row["messages"]}):
            body = self.post("Make practice problems on heart failure, digoxin and diuretics", model, session_id=session, conversation_version=1,
                             **self.attached("heart failure, digoxin and diuretics"))
        # Reading the file (the model's turn), then the confirm line while the set is built.
        line = "Making practice problems from Class notes, focused on heart failure, digoxin and diuretics. Starting now."
        self.assertEqual(seen, [["Reading Class notes", line]])
        self.assertTrue(body["answer"].startswith(f"{line}\n\nCreated Class notes — Practice Problems"))

    def test_a_learn_set_for_a_selected_guide_opens_learn_and_builds_nothing(self, *_):
        before = self.guides()
        body = self.in_session("quiz me on this", MagicMock(return_value=ToolRequest("build_guide", {"topic": ""})), guide_id=GUIDE)
        self.assertEqual(self.guides(), before)
        self.assertEqual(body["link"]["href"], f"/learn/{GUIDE}?checkin=1")
        self.assertEqual(body["answer"], "Opening Learn for Biology: Cells. It starts with a short check-in quiz.")

    def test_practice_from_a_selected_guide_is_built_in_its_class(self, *_):
        body = self.in_session("give me practice problems", MagicMock(return_value=ToolRequest("practice", {"topic": "digoxin"})), guide_id=CARDIO)
        made = self.db.rows("study_guides")[-1]
        self.assertEqual(made["source_guide_id"], CARDIO)
        self.assertEqual(made["folder_id"], "folder-9")
        self.assertEqual(body["action"], "created_guide")

    # ---- what a set is built from: the student's own material, never general knowledge ----

    def test_with_nothing_selected_one_of_the_students_guides_on_the_topic_is_used(self, *_):
        model = MagicMock(return_value=ToolRequest("build_guide", {"topic": "heart failure"}))
        before = self.guides()
        body = self.in_session("quiz me on heart failure", model)
        self.assertEqual(self.guides(), before)
        self.assertEqual(body["link"]["href"], f"/learn/{CARDIO}?checkin=1")
        self.assertNotEqual((body.get("source") or {}).get("type"), "general")

    def test_with_nothing_selected_and_no_guide_on_it_the_student_is_asked_for_material(self, *_):
        for tool in TOOL_NAMES:
            with self.subTest(tool=tool):
                before = self.guides()
                body = self.in_session("make flashcards on the Baroque", MagicMock(return_value=ToolRequest(tool, {"topic": "the Baroque"})))
                self.assertEqual(self.guides(), before)
                self.assertEqual(body["action"], "needs_material")
                self.assertTrue(body["answer"].startswith("Pick a guide above or attach your notes"))
                self.assertEqual(body["study_plan"]["actions"], [{"kind": "attach", "label": "Attach notes"}])
                self.assertIsNone(body.get("source"), "a tool's reply is never marked as a general answer")

    def test_another_students_guide_is_never_used(self, *_):
        before = self.guides()
        body = self.in_session("make flashcards from my torts outline",
                               MagicMock(return_value=ToolRequest("build_guide", {"topic": "torts", "source_guide": "Torts Outline"})))
        self.assertEqual(self.guides(), before)
        self.assertEqual(body["action"], "not_found")
        self.assertNotIn(THEIRS, json.dumps(body))

    def test_a_guide_the_student_names_is_built_from(self, *_):
        body = self.in_session("make practice problems from my cardiac guide",
                               MagicMock(return_value=ToolRequest("practice", {"topic": "heart failure", "source_guide": "Cardiac guide"})),
                               note_id=NOTE)
        self.assertEqual(self.db.rows("study_guides")[-1]["source_guide_id"], CARDIO)
        self.assertTrue(body["answer"].startswith("Making practice problems from Cardiac: Heart Failure, focused on heart failure. Starting now."))

    def test_the_selected_material_is_built_from_and_named_whatever_topic_the_model_passes(self, *_):
        # Review F6b round 2: matching the topic's words against the material kept failing (short words, other
        # scripts, stems, two shared words), so the topic never picks the source. The material in this chat is what
        # the set is built from, and the confirm line names it; a topic is never named as the source.
        hf = ("Heart failure: the ventricle contracts less forcefully. By the Frank-Starling law, more stretch raises "
              "output. Living with heart failure means daily weights and low salt. ")
        krebs = "The Krebs cycle runs in the mitochondria. Acetyl-CoA enters and NADH and FADH2 are made. "
        cases = [("contract law", hf, "Cardiac notes"), ("liver failure", hf, "Cardiac notes"), ("AI", krebs, "Krebs notes"),
                 ("IP law", hf, "Cardiac notes"), ("Big O notation", krebs + "Scientific notation. ", "Krebs notes"),
                 ("the EU", krebs, "Krebs notes"), ("the United States Constitution", hf, "Cardiac notes"),
                 ("Hard Times", hf, "Cardiac notes"), ("the Final Solution", hf, "Cardiac notes"), ("光合作用", krebs, "Krebs notes"),
                 ("Пушкин", krebs, "Krebs notes"), ("Gödel's incompleteness theorems", hf, "Cardiac notes"),
                 ("chapter 12", krebs, "Krebs notes"), ("art", hf, "Cardiac notes"), ("the Krebs cycle", hf, "Cardiac notes"),
                 ("Post-Impressionism", "Postimpressionism: Cezanne and Seurat. ", "Art notes"),
                 ("Brontë sisters", "The Brontë sisters wrote novels. ", "Literature notes"), ("torts", "Tort law: negligence. ", "Law notes"),
                 ("Renaissance paintings", "Renaissance painting in Florence. ", "Art notes"),
                 ("strings", "A string is a sequence of characters. ", "CS notes"), ("ECG", "Reading an ECG: P wave, QRS. ", "Cardiac notes"),
                 ("anti-inflammatory drugs", "Anti-inflammatory drug classes: NSAIDs. ", "Pharm notes"),
                 ("movies", "The movie industry. ", "Film notes"), ("bleeding", "How to stop a bleed. ", "First aid notes")]
        for topic, notes, title in cases:
            for tool, start in (("build_guide", f"Making a Learn set from {title}. Starting now."),
                                ("practice", f"Making practice problems from {title}, focused on {topic}. Starting now.")):
                with self.subTest(topic=topic, tool=tool):
                    before = self.guides()
                    body = self.in_session(f"make flashcards on {topic}", MagicMock(return_value=ToolRequest(tool, {"topic": topic})),
                                           content=notes * 3, context_title=title)
                    self.assertEqual(self.guides(), before + 1)
                    made = self.db.rows("study_guides")[-1]
                    self.assertEqual(made["source_title"], title)
                    self.assertEqual(body["answer"].split("\n\n")[0], start)
                    for claim in (f"set on {topic}", f"problems on {topic}", f"from {topic}", "doesn't cover"):
                        self.assertNotIn(claim, body["answer"])
                    made["created_at"] = "2000-01-01T00:00:00+00:00"  # long ago: the next build is new

    def test_a_selected_guide_or_note_on_another_topic_is_what_is_used_and_named(self, *_):
        body = self.in_session("make flashcards for the Baroque",
                               MagicMock(return_value=ToolRequest("build_guide", {"topic": "the Baroque"})), note_id=NOTE)
        self.assertTrue(body["answer"].startswith("Making a Learn set from Chem notes. Starting now."))
        self.assertEqual(self.db.rows("study_guides")[-1]["source_id"], NOTE)
        body = self.in_session("make flashcards for the Baroque",
                               MagicMock(return_value=ToolRequest("build_guide", {"topic": "the Baroque"})), guide_id=GUIDE)
        self.assertEqual(body["answer"], "Opening Learn for Biology: Cells. It starts with a short check-in quiz.")

    def test_the_topic_shapes_practice_but_never_a_learn_set(self, *_):
        sent = []

        def generate(context, guidance="", focus=""):
            sent.append(focus)
            return BUILT[0]

        with patch.dict(chat.GUIDE_KINDS, {"practice": ("Practice Problems", "Practice guide", chat._build_practice)}), \
             patch("routers.chat.generate_practice_guide", side_effect=generate):
            self.in_session("practice problems on moles", MagicMock(return_value=ToolRequest("practice", {"topic": "moles"})), note_id=NOTE)
        self.assertEqual(sent, ["moles"])
        guides = []
        with patch.dict(chat.GUIDE_KINDS, {"guide": ("Study Guide", "Study guide", chat._build_guide)}), \
             patch("routers.chat.generate_study_guide", side_effect=lambda chunks, **kw: guides.append(kw) or BUILT[0]):
            body = self.in_session("a learn set on moles", MagicMock(return_value=ToolRequest("build_guide", {"topic": "moles"})), note_id=NOTE)
        self.assertEqual(len(guides), 1)
        self.assertNotIn("moles", json.dumps(guides))
        self.assertTrue(body["answer"].startswith("Making a Learn set from Chem notes. Starting now."))

    def test_with_nothing_selected_the_guide_found_by_its_title_is_named(self, *_):
        body = self.in_session("practice problems on heart failure", MagicMock(return_value=ToolRequest("practice", {"topic": "heart failure"})))
        self.assertTrue(body["answer"].startswith("Making practice problems from Cardiac: Heart Failure, focused on heart failure. Starting now."))
        self.assertEqual(self.db.rows("study_guides")[-1]["source_guide_id"], CARDIO)
        # Nothing found by the topic: the guide this chat's last study plan was for, named the same way.
        plan = {"role": "ai", "text": "Plan", "study_plan": {"guide": {"id": GUIDE, "title": "Biology: Cells"}, "test_date": None,
                                                              "exam": None, "actions": []}}
        body = self.in_session("practice problems on contract law", MagicMock(return_value=ToolRequest("practice", {"topic": "contract law"})),
                               messages=[plan])
        self.assertTrue(body["answer"].startswith("Making practice problems from Biology: Cells, focused on contract law. Starting now."))

    def test_nothing_about_topic_coverage_is_left(self, *_):
        for name in ("_covers", "_word_stem", "_stems"):
            self.assertFalse(hasattr(chat, name), name)

    def test_the_extension_builds_from_the_open_page_and_says_what_to_do_in_the_side_panel_without_one(self, *_):
        page = {"history": [], "rich_text": True, "mode": "short", "context_title": "Chem 101 Week 3",
                "content": "Moles count particles. Avogadro's number relates moles to particles. " * 5}
        body = self.post("practice problems on the Baroque", MagicMock(return_value=ToolRequest("practice", {"topic": "the Baroque"})), **page)
        self.assertTrue(body["answer"].startswith("Making practice problems from Chem 101 Week 3, focused on the Baroque. Starting now.\n\nCreated "))
        # No page open and no guide on it (the panel always sends its page; this is the fallback's wording).
        self.assertEqual(chat._tool_source(ME, "practice", "the Baroque", "", chat.Material(""), None),
                         (None, "Open a page or file on the Baroque, then ask me here, and I'll make practice problems from it."))
        self.assertIsNone(body.get("study_plan"))
        body = self.post("practice problems from my torts outline",
                         MagicMock(return_value=ToolRequest("practice", {"topic": "torts", "source_guide": "Torts Outline"})), **page)
        self.assertEqual(body["answer"], "I couldn't find “Torts Outline” in your guides. Say its name as it shows in your Cordia Library.")
        self.assertEqual(body["action"], "not_found")
        for answer in (body["answer"],):
            self.assertNotIn("above", answer)
            self.assertNotIn("attach", answer.lower())
        self.assertEqual(set(body) - {"answer", "action", "guide", "source", "link", "confirm", "visual", "study_plan", "skill", "session"}, set())

    def test_the_same_learn_set_asked_for_twice_is_built_once(self, *_):
        model = MagicMock(return_value=ToolRequest("build_guide", {"topic": ""}))
        first = self.in_session("make a learn set for it", model, note_id=NOTE)
        self.db.rows("study_guides")[-1]["created_at"] = "2099-01-01T00:00:00+00:00"  # just now
        second = self.in_session("make a learn set for it", model, note_id=NOTE)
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
        self.assertEqual(set(body) - {"answer", "action", "guide", "source", "link", "confirm", "visual", "study_plan", "skill", "session"}, set())
        body = self.post("I need practice problems on moles", MagicMock(return_value=ToolRequest("practice", {"topic": "moles"})), **extension)
        self.assertEqual(body["action"], "created_guide")
        self.assertTrue(body["answer"].startswith("Making practice problems from Chem 101 Week 3, focused on moles. Starting now.\n\nCreated "))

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
                self.assertEqual(body["link"]["href"], f"/learn/{CARDIO}?checkin=1")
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

    def test_it_names_the_source_and_practice_names_its_focus(self):
        self.assertEqual(chat.confirm_line("guide", "Cardiac notes"), "Making a Learn set from Cardiac notes. Starting now.")
        self.assertEqual(chat.confirm_line("practice", "Cardiac notes", "contract law"),
                         "Making practice problems from Cardiac notes, focused on contract law. Starting now.")
        self.assertEqual(chat.confirm_line("practice", ""), "Making practice problems from your material. Starting now.")

    def test_a_long_title_or_focus_is_cut_between_words(self):
        line = chat.confirm_line("practice", "Week 7 lecture notes on the cardiovascular system, heart failure and its treatment",
                                 "heart failure, digoxin, diuretics, ACE inhibitors, beta blockers and fluid balance")
        self.assertEqual(line, "Making practice problems from Week 7 lecture notes on the cardiovascular system, heart…, "
                               "focused on heart failure, digoxin, diuretics, ACE inhibitors, beta… Starting now.")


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
            for title, focus in (("w" * 200, "w" * 200), ("word " * 40, "word " * 40)):
                line = chat.confirm_line(kind, title, focus)
                self.assertLessEqual(len(line), tutor_status.MAX_STEP_CHARS)
                self.assertRegex(line, r"^Making .+[.…] Starting now\.$")
        self.assertEqual(len(chat.confirm_line("practice", "w" * 200, "w" * 200)), 177)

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
