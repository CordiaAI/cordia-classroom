"""S1: a chat's scope follows the composer's picker. Every model is mocked and every database is in memory.

The picker holds one scope: All classes, a class, or a guide. The server uses exactly what each message is sent with
(its guide's text, its class's guide list, or neither), keeps that on the live chat so reopening restores it, and
shows a "Based on" chip only when the answer used the material."""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

import tutor_eval_harness as harness  # noqa: E402
from fake_supabase import FakeDB  # noqa: E402
from routers import chat  # noqa: E402,F401 (the routes load before the harness posts)
from services import saved_chats  # noqa: E402

ME, OTHER = harness.ME, "someone-else"
GUIDE, GUIDE_TITLE = harness.READY, "Cardiac Pharmacology"
CLASS_A, CLASS_B = harness.CLASS_ID, harness.SECOND_CLASS_ID
LIVE = "d0000000-0000-4000-8000-000000000001"
GONE = "d0000000-0000-4000-8000-000000000002"


def recording(plan, sent):
    """The scripted model, keeping the system blocks of every step it was sent."""
    inner = harness.scripted(plan)

    def step(system, messages, tools, last=False):
        sent.append("\n".join(str(block) for block in system))
        return inner(system, messages, tools, last)
    return step


def turn(plan, message="Explain this", selected="none", **kwargs):
    sent, keep = [], {}
    with patch("routers.chat.saved_chats.remember_scope") as remember:
        result = harness.run_case(message, "nursing", selected=selected, step=recording(plan, sent), keep=keep, **kwargs)
    return result, sent, remember, keep


ANSWER = [("text", "An answer.", {"kind": "answer", "used_material": False})]
USED = [("text", "Digoxin strengthens the contraction.", {"kind": "answer", "used_material": True})]


class ScopeTheServerUsesTests(unittest.TestCase):
    """Criterion 1 and 2: the server reads exactly the scope each message carries, never one from earlier."""

    def test_a_guide_in_the_picker_gives_the_model_that_guide_and_files_the_chat_by_it(self):
        _result, sent, remember, _ = turn(ANSWER, selected="ready")
        self.assertIn("Selected material (a guide)", sent[0])
        self.assertIn(f"Title: {GUIDE_TITLE}", sent[0])
        self.assertNotIn("a class chat", sent[0])
        remember.assert_called_once()
        self.assertEqual(remember.call_args.args[2:], (GUIDE, CLASS_A))  # the guide, and its own class

    def test_all_classes_after_a_guide_reads_no_guide_and_no_class(self):
        turn(ANSWER, selected="ready")
        _result, sent, remember, _ = turn(ANSWER, "Open my calendar", selected="none")  # the same chat, the picker now All classes
        self.assertNotIn("Selected material (", sent[0])
        self.assertNotIn(f"Title: {GUIDE_TITLE}", sent[0])
        self.assertIn("Scope: a general chat", sent[0])
        self.assertNotIn("a class chat", sent[0])
        self.assertEqual(remember.call_args.args[2:], (None, None))

    def test_a_class_mid_chat_reads_that_class_and_the_next_class_replaces_it(self):
        _result, first, remember, _ = turn(ANSWER, fields={"class_id": CLASS_A})
        self.assertIn("a class chat", first[0])
        self.assertIn(harness.CLASS_NAMES["nursing"], first[0])
        self.assertEqual(remember.call_args.args[2:], (None, CLASS_A))
        _result, second, remember, _ = turn(ANSWER, fields={"class_id": CLASS_B})
        self.assertIn(harness.SECOND_CLASS["nursing"], second[0])
        self.assertNotIn(f'"{harness.CLASS_NAMES["nursing"]}"', second[0])
        self.assertEqual(remember.call_args.args[2:], (None, CLASS_B))

    def test_a_class_after_a_guide_drops_the_guide(self):
        _result, sent, remember, _ = turn(ANSWER, fields={"class_id": CLASS_B})
        self.assertNotIn("Selected material (", sent[0])
        self.assertIn("a class chat", sent[0])
        self.assertEqual(remember.call_args.args[2:], (None, CLASS_B))


class ChipTests(unittest.TestCase):
    """Criterion 4: "Based on" only when the answer used the material, decided from what the model reported it used."""

    def source(self, plan, message, selected="ready", **kwargs):
        result, _sent, _remember, _ = turn(plan, message, selected=selected, **kwargs)
        return result.source

    def test_an_answer_that_used_the_guide_has_the_chip(self):
        source = self.source(USED, "What does digoxin do?")
        self.assertEqual((source.get("type"), source.get("id"), source.get("title")), ("study_guide", GUIDE, GUIDE_TITLE))

    def test_an_answer_that_did_not_use_it_has_none(self):
        source = self.source(ANSWER, "What is the capital of Peru?")
        self.assertEqual(source.get("type"), "general")  # the unchecked-claims line may follow; never "Based on"

    def test_opening_a_page_with_a_guide_picked_has_no_chip(self):
        source = self.source([("calls", [("open_page", {"page": "calendar"})], ""), ("text", "Opening Calendar.")], "Open my calendar")
        self.assertEqual(source, {})

    def test_opening_a_tool_on_the_picked_guide_has_no_chip(self):
        result, _sent, _remember, keep = turn([("calls", [("open_tool", {"tool": "flashcards"})], ""), ("text", "ok")],
                                              "open my flashcards", selected="ready")
        self.assertEqual(result.outcome, "open:flashcards")
        self.assertEqual(result.source, {})

    def test_a_greeting_with_a_guide_picked_has_no_chip(self):
        source = self.source([("text", "Hi! What are you studying?", {"kind": "small_talk", "used_material": False})], "hi")
        self.assertEqual(source, {})


class RememberScopeTests(unittest.TestCase):
    """Criterion 5: the live chat's row keeps the last scope the student sent a message with."""

    def setUp(self):
        self.db = FakeDB()
        self.db.rows("folders").extend([{"id": CLASS_A, "user_id": ME}, {"id": CLASS_B, "user_id": ME}, {"id": "other", "user_id": OTHER}])
        self.db.rows("study_guides").extend([{"id": GUIDE, "user_id": ME, "folder_id": CLASS_A}, {"id": "theirs", "user_id": OTHER}])
        self.db.rows("tutor_chats").extend([
            {"id": LIVE, "user_id": ME, "guide_id": GUIDE, "class_id": CLASS_A, "title": "t", "messages": [], "updated_at": "2026-12-01", "deleted_at": None},
            {"id": GONE, "user_id": ME, "guide_id": None, "class_id": None, "title": "t", "messages": [], "updated_at": "2026-12-01", "deleted_at": "2026-12-02"}])
        patcher = patch("services.saved_chats.get_supabase", return_value=self.db)
        patcher.start()
        self.addCleanup(patcher.stop)

    def row(self, chat_id=LIVE):
        return next(row for row in self.db.rows("tutor_chats") if row["id"] == chat_id)

    def remember(self, guide, klass, chat_id=LIVE, user=ME):
        saved_chats.remember_scope(user, {"live_chat_id": chat_id}, guide, klass)

    def test_started_from_a_guide_then_switched_to_all_classes_reopens_on_all_classes(self):
        self.remember(None, None)
        self.assertEqual((self.row()["guide_id"], self.row()["class_id"]), (None, None))

    def test_switched_to_another_class_reopens_on_it(self):
        self.remember(None, CLASS_B)
        self.assertEqual((self.row()["guide_id"], self.row()["class_id"]), (None, CLASS_B))

    def test_switched_back_to_a_guide_reopens_on_it(self):
        self.remember(None, CLASS_B)
        self.remember(GUIDE, CLASS_A)
        self.assertEqual((self.row()["guide_id"], self.row()["class_id"]), (GUIDE, CLASS_A))

    def test_a_guide_or_class_that_is_not_the_students_is_never_kept(self):
        self.remember("theirs", CLASS_B)
        self.assertEqual((self.row()["guide_id"], self.row()["class_id"]), (GUIDE, CLASS_A), "someone else's guide: nothing changes")
        self.remember(None, "other")
        self.assertEqual((self.row()["guide_id"], self.row()["class_id"]), (None, None), "someone else's class is dropped")

    def test_a_deleted_chat_and_a_conversation_with_no_chat_are_left_alone(self):
        self.remember(GUIDE, CLASS_A, chat_id=GONE)
        self.assertEqual((self.row(GONE)["guide_id"], self.row(GONE)["class_id"]), (None, None))
        saved_chats.remember_scope(ME, {"live_chat_id": None}, GUIDE, CLASS_A)
        saved_chats.remember_scope(ME, None, GUIDE, CLASS_A)

    def test_another_students_chat_is_never_written(self):
        self.remember(None, CLASS_B, user=OTHER)
        self.assertEqual((self.row()["guide_id"], self.row()["class_id"]), (GUIDE, CLASS_A))

    def test_it_never_changes_the_messages_or_the_last_activity(self):
        before = dict(self.row())
        self.remember(None, CLASS_B)
        for key in ("messages", "updated_at", "title"):
            self.assertEqual(self.row()[key], before[key])

    def test_before_the_migration_only_the_guide_is_kept_and_nothing_raises(self):
        class Legacy(FakeDB):
            def table(self, name):
                query = super().table(name)
                update = query.update

                def refuse(payload):
                    if name == "tutor_chats" and ("class_id" in payload or "deleted_at" in payload):
                        raise Exception('{"code": "42703", "message": "column tutor_chats.class_id does not exist"}')
                    return update(payload)
                query.update = refuse
                return query
        legacy = Legacy()
        legacy.tables = self.db.tables
        with patch("services.saved_chats.get_supabase", return_value=legacy):
            self.remember(GUIDE, CLASS_A)
            self.remember(None, None)
        self.assertEqual(self.row()["guide_id"], None)

    def test_a_database_error_never_fails_the_turn(self):
        with patch("services.saved_chats.get_supabase", side_effect=RuntimeError("down")):
            self.remember(GUIDE, CLASS_A)


if __name__ == "__main__":
    unittest.main()
