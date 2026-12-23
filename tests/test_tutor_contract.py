import sys
from pathlib import Path
import unittest
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from main import app
from routers import chat
from services.llm import ToolRequest

sys.path.insert(0, str(ROOT / "tests"))
from rate_limit import limiter  # noqa: E402
from agent_helpers import Scripted, agent, answer as scripted_answer, call, session, text  # noqa: E402
from fake_supabase import FakeDB  # noqa: E402

AUTH = {"Authorization": "Bearer test"}


class TutorContractTests(unittest.TestCase):
    client = TestClient(app)
    guide_id = "11111111-1111-4111-8111-111111111111"

    def guide_db(self, created=None, owned=()):
        """owned: ids of the student's classes the turn checks (a class the request names is read only if it is theirs)."""
        table = MagicMock()
        table.select.return_value = table
        table.eq.return_value = table
        table.limit.return_value = table
        table.insert.return_value = table
        guide = {
            "id": self.guide_id,
            "title": "Biology",
            "folder_id": "folder-1",
            "study_guide": "Q1: What is mitosis?\nA1: Cell division.",
            "notes": None,
            "source_url": "https://canvas.example/biology",
        }
        responses = [MagicMock(data=[guide]), *(MagicMock(data=[{"id": class_id}]) for class_id in owned)]
        if created:
            responses.append(MagicMock(data=[created]))
        table.execute.side_effect = responses
        db = MagicMock()
        db.table.return_value = table
        return db, table

    @patch("routers.chat.learning_guidance", return_value="")
    @patch("routers.chat.record")
    @patch("routers.chat.require", return_value={"used": 0})
    @patch("routers.chat.answer_question", return_value="Mitosis is cell division.")
    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_tutor_grounds_answer_in_owned_guide(self, _auth, answer, _usage, _record, _guidance):
        db, _table = self.guide_db()
        with patch("routers.chat.get_supabase", return_value=db):
            response = self.client.post(
                "/chat",
                headers={"Authorization": "Bearer test"},
                json={"question": "Explain mitosis", "content": "untrusted client text", "guide_id": self.guide_id},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["answer"], "Mitosis is cell division.")
        self.assertEqual(response.json()["source"], {"type": "study_guide", "id": self.guide_id, "title": "Biology"})
        self.assertEqual(answer.call_args.kwargs["context"], "Q1: What is mitosis?\nA1: Cell division.")

    @patch("routers.chat.learning_guidance", return_value="")
    @patch("routers.chat.record")
    @patch("routers.chat.require", return_value={"used": 0})
    @patch("routers.chat.write_visual_text", return_value={"title": "Stages of mitosis", "text": "Prophase: chromosomes condense.\nMetaphase: they line up.\nAnaphase: they separate."})
    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_tutor_makes_a_visual_the_student_describes(self, _auth, write, _usage, record, _guidance):
        # TU2: the model calls make_visual; the visual is written from the student's own guide.
        db, _table = self.guide_db()
        question = "Make a diagram of the stages of mitosis"
        with patch("routers.chat.get_supabase", return_value=db), session(question), \
             agent(Scripted(call("make_visual", request="the stages of mitosis"))) as checked:
            response = self.client.post("/chat", headers=AUTH, json={"question": question, "content": "", "guide_id": self.guide_id,
                                                                     "session_id": "session-1", "conversation_version": 1})
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["action"], "visual")
        self.assertEqual(body["visual"]["title"], "Stages of mitosis")
        self.assertEqual(body["visual"]["request"], "the stages of mitosis", "the student's words go to the web app, which picks 2D or 3D")
        self.assertIn("Stages of mitosis", body["answer"])
        self.assertEqual(write.call_args.args, ("the stages of mitosis", "Q1: What is mitosis?\nA1: Cell division."))
        self.assertEqual(checked.call_args.args[:2], (question, "make_visual"), "the match check ran on the student's own words")
        self.assertEqual([c.args[1] for c in record.call_args_list], ["tutor"], "a drawn visual counts as before")

    @patch("routers.chat.learning_guidance", return_value="")
    @patch("routers.chat.record")
    @patch("routers.chat.require", return_value={"used": 0})
    @patch("routers.chat.edit_outline", return_value={"notes": "## Tools\n- GitHub stores the files", "summary": "Fixed GihHub to GitHub."})
    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_tutor_edits_the_outline_when_asked(self, _auth, edit, _usage, _record, _guidance):
        db, table = self.guide_db()
        table.update.return_value = table
        table.execute.side_effect = 2 * [MagicMock(data=[{"id": self.guide_id, "title": "Biology", "folder_id": "f", "study_guide": "Q1: x\nA1: y",
                                                      "notes": "## Tools\n- GihHub stores the files", "source_url": None}]),
                                    MagicMock(data=[{"id": "f"}]),  # the guide's own class is checked: it is the student's
                                    ] + [MagicMock(data=[{}])]
        question = "Fix the spelling of GihHub"
        with patch("routers.chat.get_supabase", return_value=db), session(question), agent(Scripted(call("edit_outline", request=question))):
            fields = {"content": "", "guide_id": self.guide_id, "session_id": "session-1", "conversation_version": 1}
            asked = self.client.post("/chat", headers=AUTH, json={"question": question, **fields}).json()
        table.update.assert_not_called()
        yes = asked["study_plan"]["actions"][0]
        history = [{"role": "user", "text": question}, {"role": "ai", "text": asked["answer"], "study_plan": asked["study_plan"]}]
        with patch("routers.chat.get_supabase", return_value=db), session(yes["prompt"], history), agent(Scripted()):
            response = self.client.post("/chat", headers=AUTH, json={"question": yes["prompt"], "confirm": yes["token"], **fields})
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["action"], "outline_updated")
        self.assertEqual(body["guide"], {"id": self.guide_id})
        self.assertIn("Fixed GihHub to GitHub.", body["answer"])
        table.update.assert_called_once_with({"notes": "## Tools\n- GitHub stores the files"})
        self.assertEqual(edit.call_args.args[:2], ("## Tools\n- GihHub stores the files", question))

    def app_db(self, guides, classes):
        db = FakeDB()
        db.rows("study_guides").extend({"user_id": "student-1", **row} for row in guides)
        db.rows("folders").extend({"user_id": "student-1", **row} for row in classes)
        return db

    def ask_and_press(self, db, question, *steps):
        """A change asks first: the reply to pressing its one named button."""
        asked = self.ask(db, question, *steps)
        self.assertEqual(asked["action"], "confirm_action")
        yes = asked["study_plan"]["actions"][0]
        return self.ask(db, yes["prompt"], confirm=yes["token"], history=[
            {"role": "user", "text": question}, {"role": "ai", "text": asked["answer"], "study_plan": asked["study_plan"]}])

    def ask(self, db, question, *steps, confirm=None, history=None):
        limiter.reset()
        with patch("routers.chat.get_supabase", return_value=db), session(question, history), agent(Scripted(*steps)), \
             patch("routers.chat.require"), patch("routers.chat.record"), patch("routers.chat.learning_guidance", return_value=""):
            response = self.client.post("/chat", headers=AUTH, json={"question": question, "content": "", "session_id": "session-1",
                                                                     "conversation_version": 1, "confirm": confirm})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_tutor_opens_a_class_by_name(self, _auth):
        class_id = "77777777-7777-4777-8777-777777777777"
        db = self.app_db([], [{"id": class_id, "name": "BUS 101"}])
        body = self.ask(db, "Open my bus 101 class", call("open_class", class_name="bus 101"))
        self.assertEqual(body["action"], "navigate")
        self.assertEqual(body["link"], {"href": f"/folder/{class_id}", "label": "BUS 101"})

    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_tutor_moves_a_guide_into_a_class(self, _auth):
        class_id = "77777777-7777-4777-8777-777777777777"
        db = self.app_db([{"id": self.guide_id, "title": "Lecture 10/19", "folder_id": None}], [{"id": class_id, "name": "BUS 101"}])
        with patch("routers.guides.move_guide", return_value={"updated": True}) as move:
            body = self.ask_and_press(db, "Put Lecture 10/19 in BUS 101", call("move_guide", guide="Lecture 10/19", class_name="BUS 101"))
        self.assertEqual(body["answer"], "Moved Lecture 10/19 to BUS 101.")
        self.assertEqual(move.call_args.args[0], self.guide_id)
        self.assertEqual(move.call_args.args[1].folder_id, class_id)

    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_tutor_move_says_when_the_guide_stopped_being_shared(self, _auth):
        # T7 (main): the move reply says when the guide stopped being shared; TU2: through the agent's move_guide tool.
        class_id = "77777777-7777-4777-8777-777777777777"
        db = self.app_db([{"id": self.guide_id, "title": "Lecture 10/19", "folder_id": None}], [{"id": class_id, "name": "BUS 101"}])
        answered = {"updated": True, "folder_id": class_id, "unshared_from": "MGT 300"}
        with patch("routers.guides.move_guide", return_value=answered) as move:
            body = self.ask_and_press(db, "Put Lecture 10/19 in BUS 101", call("move_guide", guide="Lecture 10/19", class_name="BUS 101"))
        self.assertEqual(body["answer"], "Moved Lecture 10/19 to BUS 101. No longer shared with MGT 300.")
        # A text reply, no Undo button in chat: the Tutor's move never asks for sharing to be restored, and the reply carries no undo.
        self.assertFalse(move.call_args.args[1].restore_share)
        self.assertNotIn("undo", {key.lower() for key in body})
        self.assertEqual(body["action"], "organized_material")
        # Taking it out of its class says it too.
        db = self.app_db([{"id": self.guide_id, "title": "Lecture 10/19", "folder_id": class_id}], [{"id": class_id, "name": "BUS 101"}])
        with patch("routers.guides.move_guide", return_value={"updated": True, "folder_id": None, "unshared_from": "MGT 300"}):
            out = self.ask_and_press(db, "Move Lecture 10/19 out of its class", call("move_guide", guide="Lecture 10/19"))
        self.assertEqual(out["answer"], "Took Lecture 10/19 out of its class. No longer shared with MGT 300.")

    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_tutor_never_acts_on_guides_the_student_does_not_own(self, _auth):
        db = self.app_db([], [])
        db.rows("study_guides").append({"id": self.guide_id, "user_id": "student-2", "title": "Biology", "folder_id": None})
        with patch("routers.guides.delete_guide") as delete, patch("routers.guides.move_guide") as move:
            for step in (call("delete_guide", guide="Biology"), call("delete_guide", guide=self.guide_id),
                         call("move_guide", guide=self.guide_id), call("open_guide", guide="Biology")):
                body = self.ask(db, "delete the biology guide", step)
                # H2: another student's guide is not found: the turn goes back to the model, nothing opens or changes, no id leaks
                self.assertNotIn(body.get("action"), {"navigate", "confirm_delete", "confirm_action", "offer_tool"})
                self.assertIsNone(body.get("link"))
                self.assertNotIn(self.guide_id, str(body))
        delete.assert_not_called()
        move.assert_not_called()

    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_deleting_a_guide_asks_to_confirm(self, _auth):
        db = self.app_db([{"id": self.guide_id, "title": "Biology", "folder_id": None}], [])
        with patch("routers.guides.delete_guide") as delete:
            body = self.ask(db, "delete the biology guide", call("delete_guide", guide="the biology guide"))
        self.assertEqual(body["action"], "confirm_delete")
        self.assertEqual(body["confirm"], {"kind": "delete_guide", "guide_id": self.guide_id, "title": "Biology"})
        delete.assert_not_called()

    @patch("routers.chat.learning_guidance", return_value="")
    @patch("routers.chat.record")
    @patch("routers.chat.require", return_value={"used": 0})
    @patch("routers.chat.explain_retain_answer", return_value="Mitosis makes matching body cells; meiosis makes sex cells with half the chromosomes.")
    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_retain_explanation_binds_selected_and_correct_answers(self, _auth, explain, _usage, _record, _guidance):
        db, _table = self.guide_db()
        turn = {
            "id": "session-1",
            "run_id": "run-1",
            "active_skill": "retain",
            "conversation_version": 2,
            "messages": [
                {"role": "user", "text": "What is the difference between mitosis and meiosis?"},
                {"role": "ai", "text": "They are two different forms of cell division."},
                {"role": "user", "text": "Please explain my missed answer."},
            ],
        }
        completed = {**turn, "status": "idle", "conversation_version": 3}
        with patch("routers.chat.get_supabase", return_value=db), \
             patch("routers.chat.claim_tutor_turn", return_value=turn), \
             patch("routers.chat.complete_tutor_turn", return_value=completed), \
             patch("routers.chat.public_tutor_session", return_value={"id": "session-1", "conversation_version": 3}):
            response = self.client.post(
                "/chat",
                headers={"Authorization": "Bearer test"},
                json={
                    "question": "Please explain my missed answer.",
                    "content": "",
                    "guide_id": self.guide_id,
                    "session_id": "session-1",
                    "conversation_version": 2,
                    "skill": "retain",
                    "retain_context": {
                        "question": "What is mitosis?",
                        "options": ["Meiosis", "Cell division."],
                        "selected_answer": "Meiosis",
                        "correct_answer": "Cell division.",
                    },
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["answer"], "Mitosis makes matching body cells; meiosis makes sex cells with half the chromosomes.")
        self.assertEqual(explain.call_args.kwargs["selected_answer"], "Meiosis")
        self.assertEqual(explain.call_args.kwargs["correct_answer"], "Cell division.")
        self.assertEqual(explain.call_args.kwargs["conversation"], turn["messages"][:-1])
        self.assertIn("What is mitosis?", explain.call_args.kwargs["context"])

    @patch("routers.chat.learning_guidance", return_value="")
    @patch("routers.chat.record")
    @patch("routers.chat.require", return_value={"used": 0})
    @patch("routers.chat.explain_retain_answer", return_value="A full answer names what mitosis does.")
    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_retain_explanation_accepts_written_answers_without_choices(self, _auth, explain, _usage, _record, _guidance):
        db, _table = self.guide_db()
        turn = {"id": "session-1", "run_id": "run-1", "active_skill": "retain", "conversation_version": 2,
                "messages": [{"role": "user", "text": "Please explain my missed answer."}]}
        with patch("routers.chat.get_supabase", return_value=db), \
             patch("routers.chat.claim_tutor_turn", return_value=turn), \
             patch("routers.chat.complete_tutor_turn", return_value={**turn, "status": "idle", "conversation_version": 3}), \
             patch("routers.chat.public_tutor_session", return_value={"id": "session-1", "conversation_version": 3}):
            response = self.client.post(
                "/chat",
                headers={"Authorization": "Bearer test"},
                json={
                    "question": "Please explain my missed answer.",
                    "content": "",
                    "guide_id": self.guide_id,
                    "session_id": "session-1",
                    "conversation_version": 2,
                    "skill": "retain",
                    "retain_context": {
                        "question": "What is mitosis?",
                        "options": [],
                        "selected_answer": "n/a",
                        "correct_answer": "Cell division.",
                    },
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(explain.call_args.kwargs["options"], [])
        self.assertEqual(explain.call_args.kwargs["selected_answer"], "n/a")

    @patch("routers.chat.learning_guidance", return_value="")
    @patch("routers.chat.record")
    @patch("routers.chat.require", return_value={"used": 0})
    @patch("routers.chat.answer_question", return_value="The selected source explains recursion.")
    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_tutor_uses_selected_material_when_saved_guide_content_is_empty(self, _auth, answer, _usage, _record, _guidance):
        db, table = self.guide_db()
        table.execute.side_effect = [MagicMock(data=[{
            "id": self.guide_id,
            "title": "Recursion",
            "folder_id": None,
            "study_guide": "",
            "notes": None,
            "source_url": None,
        }])]
        with patch("routers.chat.get_supabase", return_value=db):
            response = self.client.post(
                "/chat",
                headers={"Authorization": "Bearer test"},
                json={"question": "Explain this", "content": "Recursion needs a base case.", "guide_id": self.guide_id},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(answer.call_args.kwargs["context"], "Recursion needs a base case.")

    @patch("routers.practice.learning_guidance", return_value="")
    @patch("routers.practice.record")
    @patch("routers.practice.require", return_value={"used": 0})
    @patch("routers.practice.generate_verified_practice_set")
    @patch("routers.practice.get_user_id", return_value="student-1")
    def test_practice_endpoint_returns_exactly_ten_source_grounded_problems(self, _auth, generate, _usage, record, _guidance):
        generate.return_value = {
            "subject_area": "Biology",
            "domain": "health",
            "truth_note": "Source-grounded references",
            "problems": [
                {
                    "id": index,
                    "prompt": f"Apply source concept {index}.",
                    "answer": f"Source answer {index}.",
                    "worked_solution": "Use the cited mechanism.",
                    "source_basis": "Mitosis creates two cells.",
                    "practice_type": "scenario",
                    "answer_format": "Explain",
                    "starter_code": None,
                    "test_cases": [],
                    "expected_value": None,
                    "tolerance": None,
                    "verification": {"status": "source_grounded", "label": "Source-grounded reference"},
                }
                for index in range(1, 11)
            ],
        }
        db, _table = self.guide_db()
        with patch("routers.practice.get_supabase", return_value=db):
            response = self.client.post(
                "/practice",
                headers={"Authorization": "Bearer test"},
                json={"guide_id": self.guide_id},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["problems"]), 10)
        self.assertEqual(response.json()["source"]["id"], self.guide_id)
        self.assertIn("mitosis", generate.call_args.args[0])
        record.assert_called_once()

    @patch("routers.chat.learning_guidance", return_value="")
    @patch("routers.chat.record")
    @patch("routers.chat.require", return_value={"used": 0})
    @patch("routers.chat.generate_practice_guide", return_value="Q1: Apply mitosis.\nA1: Cell division.")
    @patch("routers.chat.answer_question", return_value=ToolRequest("practice", {"topic": ""}))
    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_tutor_creates_practice_guide_in_source_class(self, _auth, model, _generate, _usage, record, _guidance):
        typed_db, typed_table = self.guide_db()
        with patch("routers.chat.get_supabase", return_value=typed_db):
            # Typed, the Tutor model calls its practice tool, and nothing is built (review F6b round 3, option b).
            typed = self.client.post(
                "/chat",
                headers={"Authorization": "Bearer test"},
                json={"question": "Create practice problems from this guide", "content": "", "guide_id": self.guide_id},
            )
            self.assertEqual(typed.status_code, 200)
            self.assertEqual([tool["function"]["name"] for tool in model.call_args.kwargs["tools"]], ["offer_guides"])  # H2: the panel's one tool
            self.assertEqual(typed.json()["action"], "needs_material")
            typed_table.insert.assert_not_called()
        model.reset_mock()
        db, table = self.guide_db()
        from routers import chat
        offered = chat._picked(chat.Material("Q1: What is mitosis?\nA1: Cell division.",
                                             {"type": "study_guide", "id": self.guide_id, "title": "Biology"}, guide={"notes": None}))
        board = {"problems": [{"prompt": str(n)} for n in range(10)]}
        with patch("routers.chat.get_supabase", return_value=db), patch("routers.chat.guide_opens", return_value=False), \
             patch("routers.chat.practice.practice_set_for_guide", return_value=board) as board_set:
            # Pressed (ChatRequest.tool, with the material identity its offer issued): built without asking the model,
            # the confirm line first. A guide's practice is the board's own set, saved on that guide, and Practice opens
            # on it in its class (review F6b round 4, M3): no new guide.
            response = self.client.post(
                "/chat",
                headers={"Authorization": "Bearer test"},
                json={"question": "Make practice problems from Biology", "content": "", "guide_id": self.guide_id, "tool": "practice",
                      "material_hash": offered["hash"]},
            )

        self.assertEqual(response.status_code, 200)
        model.assert_not_called()
        board_set.assert_called_once_with("student-1", self.guide_id)
        body = response.json()
        self.assertEqual(body["action"], "navigate")
        self.assertTrue(body["answer"].startswith("Making practice problems from Biology. Starting now.\n\nOpening Practice for Biology."))
        self.assertEqual(body["pane"], {"tool": "practice", "guide_id": self.guide_id, "title": "Biology", "class_id": "folder-1"})
        table.insert.assert_not_called()

    @patch("routers.chat.learning_guidance", return_value="")
    @patch("routers.chat.record")
    @patch("routers.chat.require", return_value={"used": 0})
    @patch("routers.chat.generate_practice_guide", return_value="Q1: Apply recursion.\nA1: Use a base case.")
    @patch("routers.chat.answer_question", return_value=ToolRequest("practice", {"topic": "recursion"}))
    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_tutor_creates_practice_guide_from_owned_smartnote(self, _auth, model, generate, _usage, _record, _guidance):
        from routers import chat
        note_id = "33333333-3333-4333-8333-333333333333"
        note_table = MagicMock()
        note_table.select.return_value = note_table
        note_table.eq.return_value = note_table
        note_table.execute.return_value = MagicMock(data=[{
            "id": note_id,
            "title": "Recursion Notes",
            "folder_id": "folder-2",
            "content": "<h2>Recursion</h2><p>Every recursive function needs a base case.</p>",
        }])
        guide_table = MagicMock()
        guide_table.insert.return_value = guide_table
        guide_table.execute.return_value = MagicMock(data=[{
            "id": "44444444-4444-4444-8444-444444444444",
            "title": "Recursion Notes — Practice Problems",
            "folder_id": "folder-2",
        }])
        # No set made from this note moments ago (routers/chat._recent_build, every tool since review F6b round 4).
        recent = MagicMock()
        for step in ("eq", "gte", "order", "limit"):
            getattr(recent, step).return_value = recent
        recent.execute.return_value = MagicMock(data=[])
        guide_table.select.return_value = recent
        classes = MagicMock()  # the note's own class is checked: it is the student's
        classes.select.return_value = classes
        classes.eq.return_value = classes
        classes.limit.return_value = classes
        classes.execute.return_value = MagicMock(data=[{"id": "folder-2"}])
        db = MagicMock()
        db.table.side_effect = lambda name: note_table if name == "smart_notes" else classes if name == "folders" else guide_table

        board = {"problems": [{"prompt": str(n)} for n in range(10)], "subject_area": "Computer science"}
        # One press, one spend (review F6b round 4 part 2): the board's verified set is made from the note's text and
        # saved with the new practice guide in the same insert.
        with patch("routers.chat.get_supabase", return_value=db), patch("routers.practice.require"), patch("routers.practice.record"), \
             patch("routers.practice.learning_guidance", return_value=""), \
             patch("routers.practice.generate_verified_practice_set", return_value=board) as verified:
            response = self.client.post(
                "/chat",
                headers={"Authorization": "Bearer test"},
                json={"question": "Make practice problems from Recursion Notes", "content": "untrusted", "note_id": note_id,
                      "tool": "practice", "material_hash": chat._picked(chat.Material(
                          chat.html_to_text("<h2>Recursion</h2><p>Every recursive function needs a base case.</p>"),
                          {"type": "smartnote", "id": note_id, "title": "Recursion Notes"}))["hash"]},
            )

        self.assertEqual(response.status_code, 200)
        model.assert_not_called()  # a press, never the model
        self.assertEqual(response.json()["source"], {"type": "smartnote", "id": note_id, "title": "Recursion Notes"})
        self.assertNotIn("<h2>", verified.call_args.args[0])
        generate.assert_not_called()
        payload = guide_table.insert.call_args.args[0]
        self.assertEqual(len(payload["practice_state"]["problems"]), 10)
        self.assertEqual(response.json()["pane"]["tool"], "practice")
        self.assertEqual(payload["folder_id"], "folder-2")
        self.assertEqual(payload["source_type"], "practice")  # a practice set, never a study set made on open (review J1)
        self.assertEqual(payload["source_id"], note_id)
        self.assertNotIn("source_guide_id", payload)

    @patch("routers.chat.learning_guidance", return_value="")
    @patch("routers.chat.record")
    @patch("routers.chat.require", return_value={"used": 0})
    @patch("routers.chat.answer_question", return_value="Shared answer")
    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_tutor_message_returns_the_same_shared_session(self, _auth, _answer, _usage, _record, _guidance):
        db, _table = self.guide_db()
        turn = {
            "id": "session-1",
            "run_id": "run-1",
            "active_skill": "explain",
            "conversation_version": 2,
            "messages": [{"role": "user", "text": "Explain mitosis"}],
        }
        completed = {
            **turn,
            "status": "idle",
            "conversation_version": 3,
            "messages": turn["messages"] + [{"role": "ai", "text": "Shared answer"}],
        }
        with patch("routers.chat.get_supabase", return_value=db), agent(Scripted(text("Shared answer"))), \
             patch("routers.chat.claim_tutor_turn", return_value=turn) as claim, \
             patch("routers.chat.complete_tutor_turn", return_value=completed), \
             patch("routers.chat.public_tutor_session", return_value={"id": "session-1", "conversation_version": 3}) as public:
            response = self.client.post(
                "/chat",
                headers={"Authorization": "Bearer test"},
                json={
                    "question": "Explain mitosis",
                    "content": "",
                    "guide_id": self.guide_id,
                    "session_id": "session-1",
                    "conversation_version": 2,
                    "skill": "explain",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["session"]["id"], "session-1")
        self.assertEqual(response.json()["skill"], "explain")
        claim.assert_called_once()
        public.assert_called_once_with(completed)

    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_capture_skill_queues_the_existing_extension_flow(self, _auth):
        turn = {
            "id": "session-1",
            "run_id": "run-1",
            "active_skill": "capture",
            "conversation_version": 4,
            "messages": [{"role": "user", "text": "Read this page"}],
            "browser_available": True,
            "browser_last_seen_at": datetime.now(timezone.utc).isoformat(),
        }
        waiting = {**turn, "status": "waiting_browser", "conversation_version": 4}
        with patch("routers.chat.claim_tutor_turn", return_value=turn), \
             patch("routers.chat.queue_browser_command", return_value={"id": "command-1"}) as queue, \
             patch("routers.chat.wait_for_browser_result", return_value=waiting) as wait, \
             patch("routers.chat.public_tutor_session", side_effect=[
                 {"browser_available": True},
                 {"id": "session-1", "status": "waiting_browser", "conversation_version": 4},
             ]):
            response = self.client.post(
                "/chat",
                headers={"Authorization": "Bearer test"},
                json={
                    "question": "Read this page",
                    "content": "",
                    "session_id": "session-1",
                    "conversation_version": 4,
                    "skill": "capture",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["action"], "browser_command_queued")
        self.assertEqual(response.json()["session"]["status"], "waiting_browser")
        queue.assert_called_once_with("student-1", turn, "capture_current_page", "Read this page")
        wait.assert_called_once()

    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_find_material_searches_only_the_approved_active_page(self, _auth):
        turn = {
            "id": "session-1",
            "run_id": "run-1",
            "active_skill": "find_material",
            "conversation_version": 7,
            "messages": [{"role": "user", "text": "Find Exam 1 review material"}],
            "browser_available": True,
            "browser_last_seen_at": datetime.now(timezone.utc).isoformat(),
        }
        waiting = {**turn, "status": "waiting_browser"}
        with patch("routers.chat.claim_tutor_turn", return_value=turn), \
             patch("routers.chat.queue_browser_command", return_value={"id": "command-2"}) as queue, \
             patch("routers.chat.wait_for_browser_result", return_value=waiting), \
             patch("routers.chat.public_tutor_session", side_effect=[
                 {"browser_available": True},
                 {"id": "session-1", "status": "waiting_browser", "conversation_version": 7},
             ]):
            response = self.client.post(
                "/chat",
                headers={"Authorization": "Bearer test"},
                json={
                    "question": "Find Exam 1 review material",
                    "content": "",
                    "session_id": "session-1",
                    "conversation_version": 7,
                    "skill": "find_material",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["action"], "browser_command_queued")
        queue.assert_called_once_with(
            "student-1", turn, "find_material_current_page", "Find Exam 1 review material"
        )

    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_plan_without_selected_material_reaches_the_model_and_the_side_panel_keeps_its_line(self, _auth):
        # TU2: in the web app a plan request with nothing selected is the model's to answer (here it opens Plan my week).
        question = "Help me schedule my study time"
        with patch("routers.chat.get_supabase", return_value=FakeDB()), session(question, skill="plan"), \
             agent(Scripted(call("open_plan_my_week"))), patch("routers.chat.require"), patch("routers.chat.record") as record, \
             patch("routers.chat.learning_guidance", return_value=""):
            response = self.client.post("/chat", headers=AUTH, json={"question": question, "content": "", "session_id": "session-1",
                                                                     "conversation_version": 9, "skill": "plan"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual((response.json()["action"], response.json()["pane"]), ("navigate", {"tool": "week"}))
        record.assert_not_called()  # opening something is not a Tutor prompt (item 8)
        # The extension's side panel (no session) keeps its pointer to the calendar reminders.
        response = self.client.post("/chat", headers=AUTH, json={"question": question, "content": "", "skill": "plan"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["action"], "opened_plan_help")
        self.assertIn("calendar reminders", response.json()["answer"])

    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_organize_requires_and_uses_explicit_destination_class(self, _auth):
        target_class = "55555555-5555-4555-8555-555555555555"
        db, _table = self.guide_db(owned=(target_class,))
        turn = {
            "id": "session-1",
            "run_id": "run-4",
            "active_skill": "organize",
            "conversation_version": 11,
            "messages": [{"role": "user", "text": "Move this guide"}],
        }
        completed = {**turn, "status": "idle", "conversation_version": 12}
        with patch("routers.chat.get_supabase", return_value=db), \
             patch("routers.chat.claim_tutor_turn", return_value=turn), \
             patch("routers.guides.move_guide", return_value={"updated": True}) as move, \
             patch("routers.chat.complete_tutor_turn", return_value=completed), \
             patch("routers.chat.public_tutor_session", return_value={"id": "session-1", "status": "idle"}):
            response = self.client.post(
                "/chat",
                headers={"Authorization": "Bearer test"},
                json={
                    "question": "Move this guide",
                    "content": "",
                    "guide_id": self.guide_id,
                    "class_id": target_class,
                    "session_id": "session-1",
                    "conversation_version": 11,
                    "skill": "organize",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["action"], "organized_material")
        self.assertEqual(move.call_args.args[0], self.guide_id)
        self.assertEqual(move.call_args.args[1].folder_id, target_class)

    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_organize_skill_says_when_the_guide_stopped_being_shared(self, _auth):
        target_class = "55555555-5555-4555-8555-555555555555"
        db, _table = self.guide_db(owned=(target_class,))
        turn = {"id": "session-1", "run_id": "run-4", "active_skill": "organize", "conversation_version": 11,
                "messages": [{"role": "user", "text": "Move this guide"}]}
        completed = {**turn, "status": "idle", "conversation_version": 12}
        with patch("routers.chat.get_supabase", return_value=db), \
             patch("routers.chat.claim_tutor_turn", return_value=turn), \
             patch("routers.guides.move_guide", return_value={"updated": True, "unshared_from": "MGT 300"}), \
             patch("routers.chat.complete_tutor_turn", return_value=completed), \
             patch("routers.chat.public_tutor_session", return_value={"id": "session-1", "status": "idle"}):
            response = self.client.post("/chat", headers={"Authorization": "Bearer test"}, json={
                "question": "Move this guide", "content": "", "guide_id": self.guide_id, "class_id": target_class,
                "session_id": "session-1", "conversation_version": 11, "skill": "organize"})
        self.assertTrue(response.json()["answer"].endswith("to the selected class. No longer shared with MGT 300."))

    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_browser_material_guide_uses_explicitly_selected_class(self, _auth):
        class_id = "66666666-6666-4666-8666-666666666666"
        turn = {
            "id": "session-1",
            "run_id": "run-5",
            "active_skill": "build_guide",
            "conversation_version": 13,
            "messages": [{"role": "user", "text": "Build the Exam 1 guide"}],
        }
        completed = {**turn, "status": "idle", "conversation_version": 14}
        table = MagicMock()
        table.insert.return_value = table
        table.execute.return_value = MagicMock(data=[{
            "id": "77777777-7777-4777-8777-777777777777",
            "title": "Exam 1 material — Study Guide",
            "folder_id": class_id,
        }])
        db = MagicMock()
        db.table.return_value = table

        with patch("routers.chat.get_supabase", return_value=db), \
             patch("routers.chat.claim_tutor_turn", return_value=turn), \
             patch("routers.chat.complete_tutor_turn", return_value=completed), \
             patch("routers.chat.public_tutor_session", return_value={"id": "session-1", "status": "idle"}), \
             patch("routers.chat.require", return_value={"used": 0}), \
             patch("routers.chat.record"), \
             patch("routers.chat.learning_guidance", return_value=""), \
             patch("routers.chat.generate_study_guide", return_value="Q1: What is a proposition?\nA1: A declarative statement."), \
             patch("routers.chat.study_guide_to_flashcards", return_value=[{"front": "What is a proposition?", "back": "A declarative statement."}]), \
             patch("routers.chat.study_guide_is_complete", return_value=True):
            response = self.client.post(
                "/chat",
                headers={"Authorization": "Bearer test"},
                json={
                    "question": "Build the Exam 1 guide",
                    "content": "Source: Exam review\nA proposition is a declarative statement.",
                    "context_title": "Exam 1 material",
                    "context_url": "https://school.instructure.com/courses/4/pages/exam-review",
                    "class_id": class_id,
                    "session_id": "session-1",
                    "conversation_version": 13,
                    "skill": "build_guide",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["action"], "created_guide")
        self.assertEqual(table.insert.call_args.args[0]["folder_id"], class_id)


class _Table:
    """One table of a tiny in-memory database: select/eq/limit/update/execute over a list of rows."""

    def __init__(self, rows):
        self.rows, self.filters, self.changes = rows, [], None

    def select(self, *_args):
        self.filters, self.changes = [], None
        return self

    def update(self, changes):
        self.filters, self.changes = [], changes
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def is_(self, column, _null):
        self.filters.append((column, None))  # a row with no value there (the claim compares updated_at to the copy it read)
        return self

    def limit(self, _count):
        return self

    def execute(self):
        rows = [row for row in self.rows if all(row.get(column) == value for column, value in self.filters)]
        if self.changes is not None:
            for row in rows:
                row.update(self.changes)
        return MagicMock(data=[dict(row) for row in rows])


class AllClassesNoGuideTests(unittest.TestCase):
    """Hotfix H1b: a /chat with no guide (the composer said "All classes") is answered with no material and no
    "Based on" source, even when the session's earlier turn was about a guide. The session's old guide is not reused:
    the turn is claimed with no guide, and the stored active_guide_id / active_class_id are cleared."""

    client = TestClient(app)
    guide_id = "11111111-1111-4111-8111-111111111111"
    folder_id = "22222222-2222-4222-8222-222222222222"  # S1: a class is read only if it is the student's (a folder row of theirs)
    auth = {"Authorization": "Bearer test"}

    def setUp(self):
        self.session = {"id": "session-1", "user_id": "student-1", "status": "idle", "conversation_version": 0, "messages": [],
                        "active_skill": "explain", "active_guide_id": None, "active_class_id": None, "run_id": None}
        self.guide = {"id": self.guide_id, "user_id": "student-1", "title": "Music Appreciation Final", "folder_id": self.folder_id,
                      "study_guide": "Q1: What is a fugue?\nA1: A contrapuntal form.", "notes": None, "source_url": None}
        self.db = MagicMock()
        tables = {"tutor_sessions": _Table([self.session]), "study_guides": _Table([self.guide]),
                  "folders": _Table([{"id": self.folder_id, "user_id": "student-1"}])}
        self.db.table.side_effect = lambda name: tables[name]

    def complete(self, user_id, turn, response):
        """The real complete_tutor_turn stores the reply with its source; this keeps just that."""
        message = {"role": "ai", "text": response.get("answer") or ""}
        if response.get("source"):
            message["source"] = response["source"]
        self.session.update({"status": "idle", "conversation_version": self.session["conversation_version"] + 1,
                             "messages": self.session["messages"] + [message]})
        return dict(self.session)

    def ask(self, question, **fields):
        body = {"question": question, "content": "", "skill": "explain", "session_id": "session-1",
                "conversation_version": self.session["conversation_version"], **fields}
        return self.client.post("/chat", headers=self.auth, json=body)

    @patch("services.student_memory.learn_from_tutor")
    @patch("routers.chat.connectors.tutor_material", return_value=None)
    @patch("routers.chat.style_instruction", return_value="")
    @patch("routers.chat.learning_guidance", return_value="")
    @patch("routers.chat.record")
    @patch("routers.chat.require", return_value={"used": 0})
    @patch("routers.chat.get_user_id", return_value="student-1")
    def test_a_chat_with_no_guide_after_a_turn_with_one_has_no_source_and_clears_the_old_guide(self, *_):
        # TU2: the web Tutor's turns run the agent (its model scripted here), not the old one-call answer_question.
        model = Scripted(scripted_answer("A fugue is a contrapuntal form.", used_material=True),
                         scripted_answer("I'm doing well, thanks for asking. How are you?", kind="small_talk"))
        with patch("routers.chat.get_supabase", return_value=self.db), patch("services.tutor_sessions.get_supabase", return_value=self.db), \
             patch("routers.chat.complete_tutor_turn", side_effect=self.complete), agent(model):
            about_guide = self.ask("What is a fugue?", guide_id=self.guide_id)
            self.assertEqual(about_guide.status_code, 200, about_guide.text)
            self.assertEqual(about_guide.json()["source"], {"type": "study_guide", "id": self.guide_id, "title": "Music Appreciation Final"})
            self.assertEqual(self.session["active_guide_id"], self.guide_id)
            self.assertEqual(self.session["active_class_id"], self.folder_id)

            greeting = self.ask("How are you today")
            self.assertEqual(greeting.status_code, 200, greeting.text)
        body = greeting.json()
        self.assertEqual(body["answer"], "I'm doing well, thanks for asking. How are you?")
        # No "Based on <guide>": small talk carries no source at all (TU2), and in no case one that names the guide.
        self.assertIsNone(body["source"])
        self.assertNotIn(self.guide_id, str(body["source"]))
        self.assertNotIn("Music", str(body["source"]))
        # The session's old guide and class are not reused: nothing of the guide reached the model on the second turn...
        self.assertNotIn("contrapuntal", str(model.sent[-1]["system"]))
        self.assertNotIn("Music Appreciation", str(model.sent[-1]["system"]))
        # ...and the session no longer points at it.
        self.assertIsNone(self.session["active_guide_id"])
        self.assertIsNone(self.session["active_class_id"])
        self.assertNotIn("source", self.session["messages"][-1])


if __name__ == "__main__":
    unittest.main()
