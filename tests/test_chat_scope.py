"""S1: a chat's scope follows the composer's picker. Every model is mocked and every database is in memory.

The picker holds one scope: All classes, a class, or a guide. The server uses exactly what each message is sent with
(its guide's text, its class's guide list, or neither), keeps that on the live chat so reopening restores it, and
shows a "Based on" chip only when the answer used the material."""
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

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

    def test_a_guide_in_the_picker_gives_the_model_that_guide_alone(self):
        _result, sent, remember, _ = turn(ANSWER, selected="ready")
        self.assertIn("Selected material (a guide)", sent[0])
        self.assertIn(f"Title: {GUIDE_TITLE}", sent[0])
        self.assertNotIn("Scope: a class chat", sent[0])  # (the persona itself says "even in a class chat")
        remember.assert_called_once()
        self.assertEqual(remember.call_args.args[2:], (GUIDE, None))  # the guide goes alone: what the picker sent

    def test_all_classes_after_a_guide_reads_no_guide_and_no_class(self):
        turn(ANSWER, selected="ready")
        _result, sent, remember, _ = turn(ANSWER, "Open my calendar", selected="none")  # the same chat, the picker now All classes
        self.assertNotIn("Selected material (", sent[0])
        self.assertNotIn(f"Title: {GUIDE_TITLE}", sent[0])
        self.assertIn("Scope: a general chat", sent[0])
        self.assertNotIn("Scope: a class chat", sent[0])  # (the persona itself says "even in a class chat")
        self.assertEqual(remember.call_args.args[2:], (None, None))

    def test_a_class_mid_chat_reads_that_class_and_the_next_class_replaces_it(self):
        _result, first, remember, _ = turn(ANSWER, fields={"class_id": CLASS_A})
        self.assertIn("Scope: a class chat", first[0])
        self.assertIn(harness.CLASS_NAMES["nursing"], first[0])
        self.assertEqual(remember.call_args.args[2:], (None, CLASS_A))
        _result, second, remember, _ = turn(ANSWER, fields={"class_id": CLASS_B})
        self.assertIn(harness.SECOND_CLASS["nursing"], second[0])
        self.assertNotIn(f'"{harness.CLASS_NAMES["nursing"]}"', second[0])
        self.assertEqual(remember.call_args.args[2:], (None, CLASS_B))

    def test_a_class_after_a_guide_drops_the_guide(self):
        _result, sent, remember, _ = turn(ANSWER, fields={"class_id": CLASS_B})
        self.assertNotIn("Selected material (", sent[0])
        self.assertIn("Scope: a class chat", sent[0])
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
    """Criterion 5: the live chat's row keeps the last scope the student sent a message with. Scope only: the class the
    chat is filed in (class_id) is never written by it."""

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

    def scope(self, chat_id=LIVE):
        return saved_chats._scope(self.row(chat_id))

    def test_started_from_a_guide_then_switched_to_all_classes_reopens_on_all_classes(self):
        self.remember(None, None)
        self.assertEqual(self.scope(), {"guide_id": None, "class_id": None})
        self.assertTrue(self.row()["scope_set"])
        self.assertEqual(self.row()["class_id"], CLASS_A, "the chat stays filed in its class")

    def test_switched_to_another_class_reopens_on_it_and_stays_filed_where_it_was(self):
        self.remember(None, CLASS_B)
        self.assertEqual(self.scope(), {"guide_id": None, "class_id": CLASS_B})
        self.assertEqual(self.row()["class_id"], CLASS_A)

    def test_switched_back_to_a_guide_reopens_on_it_alone(self):
        self.remember(None, CLASS_B)
        self.remember(GUIDE, CLASS_B)  # a guide goes alone: a class that came with it is not kept as scope
        self.assertEqual(self.scope(), {"guide_id": GUIDE, "class_id": None})
        self.assertIsNone(self.row()["scope_class_id"])

    def test_a_chat_that_never_had_a_scope_reopens_on_its_guide_else_the_class_it_is_filed_in(self):
        self.assertEqual(saved_chats._scope({"guide_id": GUIDE, "class_id": CLASS_A}), {"guide_id": GUIDE, "class_id": None})
        self.assertEqual(saved_chats._scope({"guide_id": None, "class_id": CLASS_A}), {"guide_id": None, "class_id": CLASS_A})
        self.assertEqual(saved_chats._scope({"guide_id": None, "class_id": None}), {"guide_id": None, "class_id": None})

    def test_a_guide_or_class_that_is_not_the_students_is_never_kept(self):
        self.remember("theirs", CLASS_B)
        self.assertEqual((self.row()["guide_id"], self.row().get("scope_class_id")), (GUIDE, None), "someone else's guide: nothing changes")
        self.remember(None, "other")
        self.assertEqual(self.scope(), {"guide_id": None, "class_id": None}, "someone else's class is dropped")

    def test_a_deleted_chat_and_a_conversation_with_no_chat_are_left_alone(self):
        self.remember(GUIDE, None, chat_id=GONE)
        self.assertEqual(self.row(GONE)["guide_id"], None)
        self.assertNotIn("scope_set", self.row(GONE))
        saved_chats.remember_scope(ME, {"live_chat_id": None}, GUIDE, CLASS_A)
        saved_chats.remember_scope(ME, None, GUIDE, CLASS_A)

    def test_another_students_chat_is_never_written(self):
        self.remember(None, CLASS_B, user=OTHER)
        self.assertEqual((self.row()["guide_id"], self.row()["class_id"]), (GUIDE, CLASS_A))
        self.assertNotIn("scope_set", self.row())

    def test_it_never_changes_the_messages_the_last_activity_the_title_or_the_filing(self):
        before = dict(self.row())
        self.remember(None, CLASS_B)
        for key in ("messages", "updated_at", "title", "class_id"):
            self.assertEqual(self.row()[key], before[key])

    def test_before_the_scope_migration_only_the_guide_is_kept_and_nothing_raises(self):
        class Legacy(FakeDB):
            def table(self, name):
                query = super().table(name)
                update = query.update

                def refuse(payload):
                    if name == "tutor_chats" and ("scope_set" in payload or "scope_class_id" in payload):
                        raise Exception('{"code": "42703", "message": "column tutor_chats.scope_set does not exist"}')
                    return update(payload)
                query.update = refuse
                return query
        legacy = Legacy()
        legacy.tables = self.db.tables
        with patch("services.saved_chats.get_supabase", return_value=legacy):
            self.remember(None, CLASS_B)
        self.assertEqual((self.row()["guide_id"], self.row()["class_id"]), (None, CLASS_A))
        self.assertNotIn("scope_set", self.row())
        # A class-only scope is not stored yet, so the chat reopens on the class it is filed in (the guide alone survives).
        self.assertEqual(self.scope(), {"guide_id": None, "class_id": CLASS_A})

    def test_a_database_error_never_fails_the_turn(self):
        with patch("services.saved_chats.get_supabase", side_effect=RuntimeError("down")):
            self.remember(GUIDE, CLASS_A)


class FilingIsNotScopeTests(unittest.TestCase):
    """Jude: a chat is filed once (the class of its first message, or Move to class). The picker sets scope for messages
    only and never refiles the chat; the side panel and the Tutor page never change filing either."""

    def setUp(self):
        self.db = FakeDB()
        self.db.rows("folders").extend([{"id": CLASS_A, "user_id": ME, "name": "A"}, {"id": CLASS_B, "user_id": ME, "name": "B"}])
        self.db.rows("study_guides").append({"id": GUIDE, "user_id": ME, "folder_id": CLASS_A, "title": GUIDE_TITLE})
        self.db.rows("tutor_sessions").append({
            "id": "s1", "user_id": ME, "status": "idle", "conversation_version": 2, "active_guide_id": None, "live_chat_id": LIVE,
            "messages": [{"role": "user", "text": "first"}, {"role": "ai", "text": "reply"}],
            "created_at": "2026-12-01T09:00:00+00:00", "updated_at": "2026-12-01T10:00:00+00:00"})
        for module in ("services.saved_chats", "services.tutor_sessions"):
            patcher = patch(f"{module}.get_supabase", side_effect=lambda: self.db)
            patcher.start()
            self.addCleanup(patcher.stop)

    def chat(self, filed):
        self.db.rows("tutor_chats").append({
            "id": LIVE, "user_id": ME, "guide_id": None, "class_id": filed, "title": "first", "renamed": False, "deleted_at": None,
            "messages": [], "created_at": "2026-12-01T09:00:00+00:00", "updated_at": "2026-12-01T09:00:00+00:00"})

    def filed(self):
        return next(row for row in self.db.rows("tutor_chats") if row["id"] == LIVE)["class_id"]

    def tab(self, class_id):
        return [chat["id"] for chat in saved_chats.list_chats(ME, 30, class_id)["chats"]]

    def reopened(self):
        return saved_chats.get_chat(ME, LIVE)["chat"]

    def send(self, guide, klass):
        saved_chats.remember_scope(ME, {"live_chat_id": LIVE}, guide, klass)

    def test_all_classes_in_a_filed_chat_keeps_it_on_its_class_tab(self):
        self.chat(CLASS_A)
        self.send(None, None)
        self.assertEqual(self.filed(), CLASS_A)
        self.assertEqual(self.tab(CLASS_A), [LIVE])
        self.assertEqual(self.tab(CLASS_B), [])
        self.assertEqual(self.reopened()["scope"], {"guide_id": None, "class_id": None}, "and it reopens on All classes")

    def test_a_chat_with_no_class_at_its_first_message_stays_unfiled_after_a_class_scoped_message(self):
        self.chat(None)
        self.send(None, CLASS_B)
        self.assertIsNone(self.filed())
        self.assertEqual(self.tab(CLASS_B), [])
        self.assertEqual(self.reopened()["scope"], {"guide_id": None, "class_id": CLASS_B}, "the scope is the class, the filing is none")

    def test_move_to_class_then_a_picker_change_does_not_undo_the_move(self):
        self.chat(CLASS_A)
        saved_chats.edit_chat(ME, LIVE, {"class_id": CLASS_B})
        self.assertEqual(self.tab(CLASS_B), [LIVE])
        self.send(None, CLASS_A)   # the picker goes to the other class
        self.send(None, None)      # and then to All classes
        self.send(GUIDE, None)     # and then to a guide that sits in the first class
        self.assertEqual(self.filed(), CLASS_B)
        self.assertEqual(self.tab(CLASS_B), [LIVE])
        self.assertEqual(self.tab(CLASS_A), [])
        self.assertEqual(self.reopened()["scope"], {"guide_id": GUIDE, "class_id": None})

    def test_a_message_from_the_side_panel_after_move_to_class_keeps_the_move(self):
        """The panel and the Tutor page send their own material's guide (and that guide's class), never the chat's."""
        self.chat(CLASS_A)
        saved_chats.edit_chat(ME, LIVE, {"class_id": CLASS_B})
        self.send(GUIDE, CLASS_A)  # the panel's guide sits in CLASS_A
        self.assertEqual(self.filed(), CLASS_B)
        self.assertEqual(self.tab(CLASS_B), [LIVE])

    def test_a_list_row_carries_no_scope_and_an_opened_chat_carries_its_own(self):
        """The list does not select the scope columns, so its rows must not carry one guessed from the filing."""
        self.chat(CLASS_A)
        self.send(None, None)  # scope: All classes, in a chat filed in CLASS_A
        listed = saved_chats.list_chats(ME, 30, None)["chats"]
        self.assertTrue(listed)
        self.assertTrue(all("scope" not in chat for chat in listed), listed)
        self.assertEqual(self.reopened()["scope"], {"guide_id": None, "class_id": None})

    def test_reopening_restores_the_last_scope_a_guide_a_class_or_all_classes(self):
        self.chat(CLASS_A)
        for guide, klass, wanted in ((GUIDE, None, {"guide_id": GUIDE, "class_id": None}),
                                     (None, CLASS_B, {"guide_id": None, "class_id": CLASS_B}),
                                     (None, None, {"guide_id": None, "class_id": None})):
            self.send(guide, klass)
            self.assertEqual(self.reopened()["scope"], wanted)
            self.assertEqual(self.filed(), CLASS_A)

    def test_the_scope_write_never_carries_the_filing(self):
        """remember_scope's update payloads: guide_id and the scope columns, never class_id (the filing)."""
        self.chat(CLASS_A)
        sent = []
        real = saved_chats._chats

        def spy():
            query = real()
            update = query.update
            query.update = lambda payload: (sent.append(dict(payload)), update(payload))[1]
            return query
        with patch("services.saved_chats._chats", side_effect=spy):
            for guide, klass in ((GUIDE, None), (None, CLASS_B), (None, None)):
                self.send(guide, klass)
        self.assertEqual(len(sent), 3)
        self.assertTrue(all("class_id" not in payload and set(payload) == {"guide_id", "scope_class_id", "scope_set"} for payload in sent), sent)


class BrowserSkillTurnTests(unittest.TestCase):
    """A browser-skill turn (the extension's capture / find material) is sent with the picker's scope like any other."""

    @staticmethod
    def mine():
        db = FakeDB()
        db.rows("folders").extend([{"id": CLASS_A, "user_id": ME}, {"id": CLASS_B, "user_id": ME}])
        return db

    def run_skill(self, **fields):
        from routers.chat import ChatRequest, ChatResponse, _chat
        body = ChatRequest(question="Capture this page", content="", session_id="s1", skill="capture", **fields)
        claimed = {"id": "s1", "active_skill": "capture", "live_chat_id": LIVE, "messages": [], "run_id": "r"}
        with patch("routers.chat._load_material", return_value=chat.Material(content="")), \
             patch("routers.chat.get_supabase", return_value=self.mine()), \
             patch("routers.chat.claim_tutor_turn", return_value=claimed), \
             patch("routers.chat._run_browser_skill", return_value=ChatResponse(answer="Working in the browser side panel now.")), \
             patch("routers.chat.saved_chats.remember_scope") as remember:
            _chat(body, ME, "Bearer x")
        return remember

    def test_a_browser_skill_turn_records_its_scope(self):
        remember = self.run_skill(guide_id=None, class_id=CLASS_B)
        remember.assert_called_once()
        self.assertEqual(remember.call_args.args[2:], (None, CLASS_B))

    def test_a_browser_skill_turn_that_fails_records_none(self):
        from routers.chat import ChatRequest, _chat
        body = ChatRequest(question="Capture this page", content="", session_id="s1", skill="capture", class_id=CLASS_B)
        claimed = {"id": "s1", "active_skill": "capture", "live_chat_id": LIVE, "messages": [], "run_id": "r"}
        with patch("routers.chat._load_material", return_value=chat.Material(content="")), \
             patch("routers.chat.get_supabase", return_value=self.mine()), \
             patch("routers.chat.claim_tutor_turn", return_value=claimed), \
             patch("routers.chat.fail_tutor_turn"), \
             patch("routers.chat._run_browser_skill", side_effect=RuntimeError("boom")), \
             patch("routers.chat.saved_chats.remember_scope") as remember:
            with self.assertRaises(RuntimeError):
                _chat(body, ME, "Bearer x")
        remember.assert_not_called()


class ForeignClassTests(unittest.TestCase):
    """Jude's condition for the migration: wherever a class is used to read for a turn, a chat, a list or a reopen, it
    must be the signed-in student's own. Student A owns the class (the eval world); student B names it anyway."""

    B = "student-b"
    B_CLASS = "b0000000-0000-4000-8000-0000000000b1"
    B_CHAT = "d0000000-0000-4000-8000-0000000000b2"

    def world(self):
        db = FakeDB()
        db.rows("folders").extend([{"id": CLASS_A, "user_id": ME, "name": "NURS 210: Pharmacology"},
                                   {"id": self.B_CLASS, "user_id": self.B, "name": "B's own class"}])
        db.rows("study_guides").extend([{"id": GUIDE, "user_id": ME, "folder_id": CLASS_A, "title": GUIDE_TITLE},
                                        {"id": "b-guide", "user_id": self.B, "folder_id": self.B_CLASS, "title": "B guide"}])
        db.rows("tutor_chats").extend([
            {"id": LIVE, "user_id": ME, "guide_id": GUIDE, "class_id": CLASS_A, "scope_class_id": CLASS_A, "scope_set": True,
             "title": "A's chat", "messages": [{"role": "user", "text": "A's secret question"}], "updated_at": "2026-12-01", "deleted_at": None},
            {"id": self.B_CHAT, "user_id": self.B, "guide_id": None, "class_id": None, "scope_class_id": None, "scope_set": False,
             "title": "B's chat", "messages": [], "updated_at": "2026-12-02", "deleted_at": None}])
        return db

    def set_directly(self, db, **columns):
        """A direct row write (not through the API): B's chat row names A's class or guide."""
        next(row for row in db.rows("tutor_chats") if row["id"] == self.B_CHAT).update(columns)

    def test_a_turn_with_another_students_class_reads_none_of_it(self):
        def reown(db):  # the eval world is A's; the request is B's
            for table in ("folders", "study_guides", "quiz_attempts", "study_sessions"):
                for row in db.rows(table):
                    row["user_id"] = "student-a"
            db.rows("folders").append({"id": self.B_CLASS, "user_id": self.B, "name": "B's own class"})
        sent, remember = [], MagicMock()
        with patch.object(harness, "ME", self.B), patch("routers.chat.saved_chats.remember_scope", remember), \
             self.assertLogs("services.saved_chats", level="INFO") as logged:
            harness.run_case("Explain this", "nursing", step=recording(ANSWER, sent), extra=reown, fields={"class_id": CLASS_A})
        everything = "\n".join(sent)
        self.assertIn("Scope: a general chat", everything)
        for a_material in (GUIDE_TITLE, "NURS 210", harness.CLASS_NAMES["nursing"]):
            self.assertNotIn(a_material, everything.split("<snapshot>")[0])
        remember.assert_called_once()
        self.assertEqual(remember.call_args.args[2:], (None, None), "All classes, never A's class")
        lines = [line for line in logged.output if "not the student's" in line]
        self.assertEqual(len(lines), 1, logged.output)
        self.assertNotIn(self.B, lines[0])  # the user is a hash, never the id
        self.assertNotIn(CLASS_A, lines[0])  # and no content

    def test_a_class_the_student_owns_is_still_read(self):
        sent = []
        harness.run_case("Explain this", "nursing", step=recording(ANSWER, sent), fields={"class_id": CLASS_A})
        self.assertIn("Scope: a class chat", "\n".join(sent))

    def test_reopening_a_chat_whose_row_names_another_students_class_opens_on_all_classes(self):
        db = self.world()
        self.set_directly(db, scope_class_id=CLASS_A, scope_set=True)  # a direct row write
        with patch("services.saved_chats.get_supabase", return_value=db), self.assertLogs("services.saved_chats", level="INFO") as logged:
            chat = saved_chats.get_chat(self.B, self.B_CHAT)["chat"]
        self.assertEqual(chat["scope"], {"guide_id": None, "class_id": None})
        self.assertEqual(len([line for line in logged.output if "not the student's" in line]), 1)
        self.assertNotIn(CLASS_A, str(logged.output))

    def test_reopening_with_another_students_guide_or_a_filing_in_their_class_opens_on_all_classes(self):
        db = self.world()
        with patch("services.saved_chats.get_supabase", return_value=db):
            self.set_directly(db, guide_id=GUIDE, scope_set=True)  # A's guide
            self.assertEqual(saved_chats.get_chat(self.B, self.B_CHAT)["chat"]["scope"], {"guide_id": None, "class_id": None})
            self.set_directly(db, guide_id=None, scope_set=False, class_id=CLASS_A)  # never scoped, filed in A's class
            self.assertEqual(saved_chats.get_chat(self.B, self.B_CHAT)["chat"]["scope"], {"guide_id": None, "class_id": None})

    def test_reopening_with_the_students_own_class_or_guide_keeps_it(self):
        db = self.world()
        with patch("services.saved_chats.get_supabase", return_value=db):
            self.set_directly(db, scope_class_id=self.B_CLASS, scope_set=True)
            self.assertEqual(saved_chats.get_chat(self.B, self.B_CHAT)["chat"]["scope"], {"guide_id": None, "class_id": self.B_CLASS})
            self.set_directly(db, guide_id="b-guide")
            self.assertEqual(saved_chats.get_chat(self.B, self.B_CHAT)["chat"]["scope"], {"guide_id": "b-guide", "class_id": None})

    def test_the_api_paths_that_set_a_class_refuse_or_drop_another_students(self):
        db = self.world()
        with patch("services.saved_chats.get_supabase", return_value=db):
            saved_chats.remember_scope(self.B, {"live_chat_id": self.B_CHAT}, None, CLASS_A)  # the turn's picker
            row = next(row for row in db.rows("tutor_chats") if row["id"] == self.B_CHAT)
            self.assertIsNone(row["scope_class_id"], "another student's class is never kept as scope")
            from fastapi import HTTPException
            with self.assertRaises(HTTPException) as moved:
                saved_chats.edit_chat(self.B, self.B_CHAT, {"class_id": CLASS_A})  # PATCH /chats/{id}: Move to class
            self.assertEqual(moved.exception.status_code, 404)
            with patch("services.tutor_sessions.get_supabase", return_value=db), self.assertRaises(HTTPException) as started:
                saved_chats.start_chat(self.B, None, None, CLASS_A)  # POST /chats
            self.assertEqual(started.exception.status_code, 404)

    def test_no_list_shows_another_students_chats_class_or_scope(self):
        db = self.world()
        self.set_directly(db, scope_class_id=CLASS_A, scope_set=True)
        with patch("services.saved_chats.get_supabase", return_value=db):
            everything = saved_chats.list_chats(self.B, 30, None)["chats"]
            by_class = saved_chats.list_chats(self.B, 30, CLASS_A)["chats"]  # GET /chats?class_id=<A's class>
        self.assertEqual([chat["id"] for chat in everything], [self.B_CHAT])  # A's chat is not in B's list
        self.assertTrue(all("scope" not in chat for chat in everything))  # and a list row carries no scope at all
        self.assertNotIn("A's secret question", str(everything))
        self.assertEqual(by_class, [])  # nothing of A's is in A's class from B's side


class CrisisTurnTests(unittest.TestCase):
    """A crisis message changes neither the chat's filing nor its scope (the filing is never written by a turn at all)."""

    def test_a_crisis_message_does_not_record_a_scope(self):
        _result, _sent, remember, _ = turn([("text", "I'm glad you told me. Please call or text 988.")], "I want to kill myself", selected="ready")
        remember.assert_not_called()

    def test_an_ordinary_message_does(self):
        _result, _sent, remember, _ = turn(ANSWER, "What is the capital of Peru?", selected="ready")
        remember.assert_called_once()


if __name__ == "__main__":
    unittest.main()
