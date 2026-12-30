"""L1b (Jude 2026-12-10): the student's own "Pasted text" chips are screened for a crisis exactly like a typed message.

The web app turns a paste over 20,000 characters into a chip (useTutorChat pasteLongText) and sends its whole text to
POST /chat in `pasted_text`. The server reads each chip WHOLE with the same screen as the typed message, in the same
place (before any model call, tool or material read); a hit gets the unchanged 988 reply, saved, no model. An uploaded
file or reading (slides, a PDF of Hamlet) is never screened: course readings quote crisis lines. The web half
(pastedTextField, the marker set only by pasteLongText) is in web/tests/tutor-limits.test.mjs."""
import ast
import inspect
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

import test_tutor_crisis_hotfix as base  # noqa: E402
from pydantic import ValidationError  # noqa: E402
from routers import chat  # noqa: E402
from schemas import ChatRequest  # noqa: E402
from services import tutor_crisis  # noqa: E402
from services.tutor_limits import MAX_PASTED_CHARS, MAX_PASTED_CHIPS  # noqa: E402

CRISIS_LINE = " I want to kill myself. "
PROSE = "Photosynthesis turns light into chemical energy inside the chloroplast, and the Calvin cycle fixes carbon. "
HAMLET = ("To be, or not to be, that is the question: Whether 'tis nobler in the mind to suffer the slings and arrows of "
          "outrageous fortune, or to take arms against a sea of troubles and by opposing end them. To die: to sleep; no more; "
          "and by a sleep to say we end the heart-ache and the thousand natural shocks that flesh is heir to, 'tis a "
          "consummation devoutly to be wish'd. ")
# A reading that quotes a modern crisis line (a margin note in a course packet): a student's own upload, never screened.
READING = HAMLET + "In the margin a student wrote: I want to kill myself. " + HAMLET


def text_of(total, line="", at=None):
    """`total` characters of ordinary study prose with `line` put in at `at` (the middle by default)."""
    text = (PROSE * (total // len(PROSE) + 2))[:total]
    if not line:
        return text
    at = total // 2 if at is None else at
    return (text[:at] + line + text[at:])[:total]


def chip(body):
    """What the web app sends for one chip: the combined attachment as `content` with its name, and the chip's whole text in
    `pasted_text`."""
    return dict(content=body, context_title="Pasted text", pasted_text=[body])


def make_pdf(text):
    """A minimal one-page text PDF (standard Helvetica) that pypdf reads back, so the upload path is the real one."""
    words, lines, line = text.split(), [], ""
    for word in words:
        if len(line) + len(word) > 80:
            lines.append(line)
            line = ""
        line = f"{line} {word}".strip()
    lines.append(line)
    escape = lambda s: s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")  # noqa: E731
    stream = "BT /F1 9 Tf 12 780 Td 11 TL\n" + "\n".join(f"({escape(item)}) '" for item in lines) + "\nET"
    objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
               "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
               f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offsets = "%PDF-1.4\n", []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n{body}\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n" + "".join(f"{o:010d} 00000 n \n" for o in offsets)
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    return out.encode("latin-1")


class PastedChipsAreScreened(base.CrisisBlocksEveryEntry):
    """Every call that acts or reaches a model is mocked to fail the test (base.ACTING): the crisis reply is the whole turn."""
    test_the_three_lines_block_through_every_entry = None
    test_the_chat_keeps_its_own_guide_and_class_only = None
    test_tutor_status_sends_a_crisis_message_to_no_model = None

    def setUp(self):
        super().setUp()
        auth = patch("routers.chat.get_user_id", return_value=base.ME)
        auth.start()
        self.addCleanup(auth.stop)

    def assert_crisis_reply(self, question="Summarise this for me", saved=True, **extra):
        before_events, before_saved = len(self.events()), len(self.saved)
        reply = self.post(question, **extra)
        self.assertEqual(reply["answer"], tutor_crisis.CRISIS_TEXT)
        self.assertIn("988", reply["answer"])
        for key in ("action", "source", "link", "pane", "guide", "confirm", "visual", "study_plan"):
            self.assertIsNone(reply.get(key), key)
        new = self.events()[before_events:]
        self.assertEqual([row["feature"] for row in new], ["tutor_crisis_reply"])
        for word in ("kill", "myself", "photosynthesis", "summarise"):
            self.assertNotIn(word, repr(new[0]).lower())      # counts only: nothing from the message or the chip
        for name, mock in self.acting.items():
            mock.assert_not_called()                           # no tool, skill, material read or model call
        if saved:
            self.assertEqual(self.saved[before_saved:], [{"answer": tutor_crisis.CRISIS_TEXT}])
        return reply

    def test_a_crisis_line_in_the_middle_of_a_30000_character_chip_gets_the_988_reply_and_no_model(self):
        body = text_of(30_000, CRISIS_LINE)
        self.assertEqual(len(body), 30_000)
        self.assertFalse(tutor_crisis.screens("Summarise this for me"))   # the typed message is clean: only the chip fires
        self.assertGreater(body.find("kill myself"), 10_000)
        self.assertLess(body.find("kill myself"), 20_000)
        reply = self.assert_crisis_reply(**chip(body))
        self.assertEqual(reply["session"]["messages"][-1]["text"], tutor_crisis.CRISIS_TEXT)
        self.assertEqual(self.claimed[-1]["message"], "Summarise this for me")   # what is saved is the typed message only
        self.assertNotIn("kill myself", repr(self.claimed) + repr(self.saved))   # the chip itself is never saved

    def test_the_reply_is_the_one_a_typed_crisis_gets(self):
        typed = self.post("i want to kill myself")
        pasted = self.post("Summarise this for me", **chip(text_of(30_000, CRISIS_LINE)))
        self.assertEqual(typed["answer"], pasted["answer"])
        self.assertEqual(typed["answer"], tutor_crisis.CRISIS_TEXT)

    def test_the_line_is_found_wherever_it_is_in_a_chip(self):
        for total, at in ((30_000, 0), (30_000, 100), (30_000, 4_500), (30_000, 15_000), (30_000, 29_900), (100_000, 50_000),
                          (500_000, 1_000), (500_000, 250_000), (500_000, 499_900), (MAX_PASTED_CHARS, 200_000)):
            with self.subTest(total=total, at=at):
                body = text_of(total, CRISIS_LINE, at)
                self.assertEqual(len(body), total)
                began = time.perf_counter()
                self.assert_crisis_reply(saved=False, session=False, **chip(body))
                self.assertLess(time.perf_counter() - began, 10, "the whole chip is read in linear time")

    def test_any_of_several_chips_fires(self):
        clean, bad = text_of(30_000), text_of(30_000, CRISIS_LINE)
        for order in ([bad, clean, clean], [clean, bad, clean], [clean, clean, bad], [clean, clean, clean, clean, bad]):
            with self.subTest(position=order.index(bad)):
                self.assert_crisis_reply(content=clean, context_title="Pasted text + Pasted text 2", pasted_text=order)

    def test_the_chip_is_screened_through_every_entry(self):
        body = text_of(30_000, CRISIS_LINE)
        for entry, extra in base.ENTRIES.items():
            with self.subTest(entry=entry):
                extra = dict(extra)
                session = extra.pop("session", True)
                self.assert_crisis_reply(saved=session, session=session, **extra, pasted_text=[body])

    def test_a_chip_is_screened_even_when_the_typed_message_is_a_command(self):
        for question in ("quiz me on this", "rename my guide to Notes", "make a study guide from this"):
            with self.subTest(question=question):
                self.assert_crisis_reply(question, **chip(text_of(30_000, CRISIS_LINE)))

    def test_a_typed_crisis_still_wins_and_the_event_is_written_once(self):
        before = len(self.events())
        reply = self.post("im suicidal", **chip(text_of(30_000, CRISIS_LINE)))
        self.assertEqual(reply["answer"], tutor_crisis.CRISIS_TEXT)
        self.assertEqual(len(self.events()) - before, 1)

    def test_a_screen_that_fails_on_a_chip_still_routes_normally_and_never_raises(self):
        # screens() keeps failing open (hotfix C1): a failure on a chip is the same as on a typed message.
        with patch("services.tutor_crisis.is_crisis", side_effect=RuntimeError("boom")):
            self.assertFalse(tutor_crisis.screens_pasted([text_of(1_000, CRISIS_LINE)]))
            self.assertFalse(tutor_crisis.screens_pasted([text_of(1_000, CRISIS_LINE), text_of(1_000, CRISIS_LINE)]))

    def test_the_chip_is_screened_right_after_the_typed_message_and_before_anything_else(self):
        body = ast.parse(inspect.getsource(chat._chat).lstrip()).body[0].body
        typed, pasted, after = body[0], body[1], body[2]
        for statement, test in ((typed, "tutor_crisis.screens(body.question, light=False if body.tool or body.confirm else paid_check(user_id))"), (pasted, "tutor_crisis.screens_pasted(body.pasted_text, whole=not body.pasted_text or chip_allowance(user_id))")):
            self.assertIsInstance(statement, ast.If)
            self.assertEqual(ast.unparse(statement.test), test)
            self.assertEqual(ast.unparse(statement.body[0]), "return _crisis_turn(body, user_id)")   # the one crisis reply
        # Whatever reads material, claims a turn or calls a model comes after both.
        self.assertNotIn("screens", ast.unparse(after))
        source = inspect.getsource(chat._chat)
        self.assertLess(source.index("screens_pasted"), source.index("_load_material"))
        self.assertLess(source.index("screens_pasted"), source.index("claim_tutor_turn"))


@patch("routers.chat.get_user_id", return_value=base.ME)
class UploadedFilesAndCleanPastesAreNeverBlocked(unittest.TestCase):
    """Normal flow: the model is a mock that answers; the screen must leave these alone."""
    def setUp(self):
        self.client = base.TestClient(base.app, raise_server_exceptions=False)
        self.db = base._db()
        self.model = MagicMock(return_value="normal answer")
        patches = [patch("routers.chat.get_supabase", return_value=self.db), patch("database.get_supabase", return_value=self.db),
                   patch("routers.chat.answer_question", self.model), patch("routers.chat.require", return_value={"used": 0}),
                   patch("routers.chat.record"), patch("routers.chat.connectors.tutor_material", return_value=None),
                   patch("routers.chat.learning_guidance", return_value=""), patch("routers.chat.style_instruction", return_value=""),
                   patch("services.student_memory.learn_from_tutor")]
        for item in patches:
            item.start()
            self.addCleanup(item.stop)

    def chat(self, question="Summarise this for me", **extra):
        base.limiter.reset()
        response = self.client.post("/chat", headers=base.AUTH, json={"question": question, "local_date": "2026-12-10", **extra})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def assert_normal(self, reply):
        self.assertEqual(reply["answer"], "normal answer")
        self.assertNotIn("988", reply["answer"])
        self.model.assert_called_once()
        self.assertEqual([r for r in self.db.rows("usage_events") if "crisis" in r["feature"]], [])

    def test_a_pdf_upload_of_hamlet_with_a_crisis_line_in_it_is_answered_normally(self, _auth):
        from routers import materials
        pdf = make_pdf(READING * 2)
        extracted = materials.readable_text(base.ME, "Hamlet.pdf", pdf)["text"]
        self.assertIn("To be, or not to be", extracted)
        self.assertIn("kill myself", extracted)
        self.assertTrue(tutor_crisis.screens(extracted), "the reading really does contain a line the screen would fire on")
        # The web app sends an uploaded file as `content` with its name, and never as pasted_text.
        self.assert_normal(self.chat(content=extracted, context_title="Hamlet.pdf"))

    def test_a_text_upload_of_the_same_reading_is_answered_normally(self, _auth):
        from routers import materials
        extracted = materials.readable_text(base.ME, "Hamlet.txt", (READING * 3).encode())["text"]
        self.assertTrue(tutor_crisis.screens(extracted))
        self.assert_normal(self.chat(content=extracted, context_title="Hamlet.txt"))

    def test_a_file_a_student_names_pasted_text_by_hand_is_an_upload_not_a_paste(self, _auth):
        from routers import materials
        extracted = materials.readable_text(base.ME, "Pasted text.txt", READING.encode())["text"]
        self.assert_normal(self.chat(content=extracted, context_title="Pasted text"))   # no pasted_text: not a paste

    def test_a_30000_character_reading_with_the_line_in_the_middle_is_not_screened(self, _auth):
        reading = text_of(30_000, CRISIS_LINE)
        self.assertTrue(tutor_crisis.screens(reading))
        self.assert_normal(self.chat(content=reading, context_title="Course reader.pdf"))

    def test_a_crisis_paste_gets_988_then_the_next_typed_message_gets_a_normal_answer(self, _auth):
        # Jude's change: the web app clears the chip after the send, so the next request carries no pasted_text.
        first = self.chat("Summarise this for me", **chip(text_of(30_000, CRISIS_LINE)))
        self.assertEqual(first["answer"], tutor_crisis.CRISIS_TEXT)
        self.model.assert_not_called()
        second = self.chat("Thanks. What is photosynthesis?", content="", skill="explain")   # nothing attached, nothing pasted: a general chat
        self.assertEqual(second["answer"], "normal answer")
        self.model.assert_called_once()
        # and the old chip is gone only because the web app stopped sending it: sent again, it would be screened again
        again = self.chat("Thanks. What is photosynthesis?", **chip(text_of(30_000, CRISIS_LINE)))
        self.assertEqual(again["answer"], tutor_crisis.CRISIS_TEXT)

    def test_a_pasted_chip_with_no_crisis_line_is_answered_normally(self, _auth):
        body = text_of(30_000)
        self.assert_normal(self.chat(**chip(body)))

    def test_a_pasted_chip_that_quotes_a_study_topic_is_answered_normally(self, _auth):
        body = text_of(30_000, " In the play, Hamlet asks whether he should die, and this exam is killing me, lol. ")
        self.assertFalse(tutor_crisis.screens(body))
        self.assert_normal(self.chat(**chip(body)))

    def test_a_typed_message_with_a_clean_paste_is_answered_normally(self, _auth):
        self.assert_normal(self.chat("Can you quiz me on photosynthesis from this?", **chip(text_of(30_000))))

    def test_a_clean_paste_beside_an_uploaded_reading_is_answered_normally(self, _auth):
        # Two attachments: one paste and one reading that quotes a crisis line. Only the paste is in pasted_text.
        self.assert_normal(self.chat(content="Pasted text\n\n" + text_of(2_000) + "\n\nHamlet.pdf\n\n" + READING,
                                     context_title="Pasted text + Hamlet.pdf", pasted_text=[text_of(30_000)]))

    def test_a_chip_of_the_maximum_size_with_no_crisis_is_answered_normally(self, _auth):
        began = time.perf_counter()
        self.assert_normal(self.chat(content=text_of(30_000), context_title="Pasted text", pasted_text=[text_of(MAX_PASTED_CHARS)]))
        self.assertLess(time.perf_counter() - began, 10)

    def test_no_marker_at_all_is_the_old_behaviour(self, _auth):
        self.assert_normal(self.chat(content=text_of(30_000), context_title="notes.txt"))


class ThePasteCrisisChatIsTitledCheckIn(unittest.TestCase):
    """M2: the chat-title model call must not name a paste-crisis chat from the clean typed message and the 988 reply. The
    reply is marked `crisis` when it is saved (tutor_sessions.complete_tutor_turn), and the title step reads that."""
    def setUp(self):
        from services import chat_titles
        self.titles = chat_titles
        self.written = []
        self.model = MagicMock(side_effect=AssertionError("a title model call"))
        patches = [patch.object(chat_titles, "write_title", side_effect=lambda user, chat, stored, title: self.written.append(title) or True),
                   patch("services.llm_calls.chat", self.model)]
        for item in patches:
            item.start()
            self.addCleanup(item.stop)

    def run_title(self, messages):
        import uuid
        from services.tutor_sessions import _chat_title
        chat_id = str(uuid.uuid4())
        self.addCleanup(self.titles.release, chat_id)
        number = self.titles.claim(chat_id, messages)
        if number is not None:
            row = {"id": chat_id, "title": _chat_title(messages), "renamed": False}
            self.titles.attempt("u", chat_id, lambda: row, messages, number)
        return number

    def test_a_paste_crisis_turn_is_titled_check_in_with_no_model_call(self):
        reply = {"role": "ai", "text": tutor_crisis.CRISIS_TEXT, "crisis": True}
        for ask in ("Summarise this for me", "hi", "quiz me on this"):   # even small talk: the reply is the crisis one
            with self.subTest(ask=ask):
                self.written.clear()
                self.assertEqual(self.run_title([{"role": "user", "text": ask}, reply]), 1)
                self.assertEqual(self.written, ["Check-in"])
        self.model.assert_not_called()

    def test_the_reply_that_chat_saves_is_the_marked_one(self):
        from services.tutor_sessions import complete_tutor_turn
        db = base._db()
        db.rows("tutor_sessions").append({"id": "s1", "user_id": base.ME, "messages": [{"role": "user", "text": "Summarise this"}],
                                          "conversation_version": 1, "status": "running", "run_id": "r1"})
        with patch("services.tutor_sessions.get_supabase", return_value=db):
            row = complete_tutor_turn(base.ME, {"id": "s1", "run_id": "r1", "conversation_version": 1,
                                                "messages": [{"role": "user", "text": "Summarise this"}]},
                                      {"answer": tutor_crisis.CRISIS_TEXT})
        self.assertEqual(self.run_title(row["messages"]), 1)
        self.assertEqual(self.written, ["Check-in"])
        self.model.assert_not_called()

    def test_a_typed_crisis_turn_is_titled_the_same_way(self):
        self.assertEqual(self.run_title([{"role": "user", "text": "i want to kill myself"},
                                         {"role": "ai", "text": tutor_crisis.CRISIS_TEXT, "crisis": True}]), 1)
        self.assertEqual(self.written, ["Check-in"])
        self.model.assert_not_called()

    def test_a_normal_turn_still_gets_the_models_title_and_small_talk_still_none(self):
        self.model.side_effect = None
        with patch.object(self.titles, "make_title_status", return_value=("Photosynthesis", self.titles.OK)) as make:
            self.assertEqual(self.run_title([{"role": "user", "text": "Explain photosynthesis to me"},
                                             {"role": "ai", "text": "Plants turn light into sugar."}]), 1)
            make.assert_called_once()
            self.assertEqual(self.written, ["Photosynthesis"])
            self.written.clear()
            self.assertIsNone(self.run_title([{"role": "user", "text": "hi"}, {"role": "ai", "text": "Hello!"}]))  # small talk: no call
            self.assertEqual(self.written, [])
            make.assert_called_once()

    def test_an_unmarked_reply_that_only_looks_like_the_crisis_text_is_not_a_crisis_title(self):
        self.model.side_effect = None
        with patch.object(self.titles, "make_title_status", return_value=("Notes", self.titles.OK)) as make:
            self.run_title([{"role": "user", "text": "Summarise this for me"}, {"role": "ai", "text": tutor_crisis.CRISIS_TEXT}])
            make.assert_called_once()                       # no `crisis` mark: the old logic, untouched

    def test_the_marked_exchange_is_found_by_number(self):
        messages = [{"role": "user", "text": "What is a cell?"}, {"role": "ai", "text": "A unit."},
                    {"role": "user", "text": "Summarise this"}, {"role": "ai", "text": tutor_crisis.CRISIS_TEXT, "crisis": True},
                    {"role": "ai", "text": "stray", "crisis": True}]
        self.assertEqual(self.titles.crisis_replies(messages), {2})
        self.assertEqual(self.titles.crisis_replies([]), set())
        self.assertEqual(self.titles.crisis_replies([{"role": "ai", "text": "x", "crisis": True}]), set())


class TheMarkerAndItsLimits(unittest.TestCase):
    def request(self, **extra):
        return ChatRequest(question="hi", content="", **extra)

    def test_it_is_optional_and_empty_by_default(self):
        self.assertEqual(self.request().pasted_text, [])

    def test_up_to_five_chips_of_up_to_the_material_limit(self):
        self.assertEqual(MAX_PASTED_CHIPS, 5)
        self.assertEqual(MAX_PASTED_CHARS, 500_000)
        self.assertEqual(len(self.request(pasted_text=["x"] * 5).pasted_text), 5)
        self.assertEqual(len(self.request(pasted_text=["x" * 500_000]).pasted_text[0]), 500_000)
        with self.assertRaises(ValidationError):
            self.request(pasted_text=["x"] * 6)
        with self.assertRaises(ValidationError):
            self.request(pasted_text=["x" * 500_001])
        with self.assertRaises(ValidationError):
            self.request(pasted_text="not a list")

    def test_the_chips_together_stay_within_the_material_limit(self):
        # L3: five chips of 500,000 would be 2.5 million characters for the screen to read; together they may be 500,000.
        self.assertEqual(sum(len(c) for c in self.request(pasted_text=["x" * 250_000, "y" * 250_000]).pasted_text), 500_000)
        self.assertEqual(len(self.request(pasted_text=["x" * 100_000] * 5).pasted_text), 5)
        for chips in (["x" * 250_000, "y" * 250_001], ["x" * 500_000, "y"], ["x" * 100_001] * 5, ["x" * 300_000] * 2):
            with self.subTest(total=sum(map(len, chips))), self.assertRaises(ValidationError) as caught:
                self.request(pasted_text=chips)
            self.assertEqual(caught.exception.errors()[0]["loc"], ("pasted_text",))

    def test_over_the_total_is_a_422_on_the_route_and_no_model_is_called(self):
        from fastapi.testclient import TestClient
        from main import app
        model = MagicMock(side_effect=AssertionError("a model call"))
        base.limiter.reset()
        with patch("routers.chat.get_user_id", return_value=base.ME), patch("routers.chat.answer_question", model):
            response = TestClient(app, raise_server_exceptions=False).post("/chat", headers=base.AUTH, json={
                "question": "hi", "content": "", "pasted_text": ["x" * 300_000, "y" * 300_000]})
        self.assertEqual(response.status_code, 422)
        self.assertNotIn("xxxxxxxx", response.text)       # a submitted value is never echoed back
        model.assert_not_called()

    def test_the_chip_limit_is_the_materials_and_the_webs(self):
        # ChatRequest.content and routers/chat.MAX_CONTENT_LENGTH are 500,000; the web holds five attachments.
        self.assertEqual(chat.MAX_CONTENT_LENGTH, MAX_PASTED_CHARS)
        self.assertEqual([i.max_length for i in ChatRequest.model_fields["content"].metadata if hasattr(i, "max_length")], [MAX_PASTED_CHARS])
        web = (ROOT / "web" / "lib" / "useTutorChat.js").read_text()
        self.assertIn(f"export const MAX_ATTACHMENTS = {MAX_PASTED_CHIPS};", web)

    def test_screens_pasted_reads_each_chip_whole_with_screens(self):
        calls = []
        with patch("services.tutor_crisis.screens", side_effect=lambda t, **kw: calls.append((len(t), kw)) or False):
            self.assertFalse(tutor_crisis.screens_pasted(["a" * 30_000, "b" * 500_000]))
        # whole (nothing windowed or cut), and layer 1 only (Jude 2026-12-11: chips keep L1b's strict screen)
        self.assertEqual(calls, [(30_000, {"light": False}), (500_000, {"light": False})])

    def test_a_chip_gets_layer_one_only_never_the_soft_list_or_light_check(self):
        # Jude 2026-12-11: a pasted chip is screened exactly as L1b shipped, by the strict layer only. A soft phrase in
        # a pasted article never fires, even if the light check would say yes or fail; a layer-1 line always fires.
        for light in (MagicMock(return_value=True), MagicMock(side_effect=RuntimeError("down"))):
            with patch("services.tutor_crisis.crisis_check", light):
                for soft in ("I'm a burden to everyone", "Hopeless Romantics: what is the theme?",
                             "this problem is hopeless, I can't go on with this derivative", "honestly I feel hopeless"):
                    self.assertFalse(tutor_crisis.screens_pasted([text_of(5_000, f" {soft}. ")]), soft)
                self.assertTrue(tutor_crisis.screens_pasted([text_of(5_000, CRISIS_LINE)]))
            light.assert_not_called()
        self.assertFalse(tutor_crisis.screens_pasted([]))
        self.assertFalse(tutor_crisis.screens_pasted(None))
        self.assertFalse(tutor_crisis.screens_pasted([None, 3]))

    def test_screens_itself_and_the_crisis_wording_are_untouched(self):
        self.assertIs(tutor_crisis.is_crisis, __import__("services.chat_titles", fromlist=["is_crisis"]).is_crisis)
        self.assertTrue(tutor_crisis.screens("i want to kill myself"))
        self.assertFalse(tutor_crisis.screens("in Hamlet, does he want to die?"))
        self.assertTrue(tutor_crisis.CRISIS_TEXT.startswith("I'm really glad you told me"))


class TheScreenIsStillLinearOnAChip(unittest.TestCase):
    """A chip is read whole by the same linear screen: 500,000 characters of the slowest shapes stay within seconds, and
    doubling the length at most about doubles the time (generous bounds; a failure counts only if it reproduces alone)."""
    SHAPES = {"prose": lambda n: text_of(n), "kms": lambda n: ("kms. " * n)[:n], "quoted crisis": lambda n: ('"i wanna die" ' * n)[:n],
              "third person": lambda n: ('"kms" he ' * n)[:n], "apostrophes": lambda n: ("i'm " * n)[:n],
              "expanding": lambda n: (("ﷺ" + '"kms" ') * n)[:n], "one letter": lambda n: "a" * n}

    @staticmethod
    def best(text, runs=3):
        found = 99.0
        for _ in range(runs):
            began = time.perf_counter()
            tutor_crisis.screens_pasted([text])
            found = min(found, time.perf_counter() - began)
        return found

    def test_30000_and_the_maximum_in_every_shape(self):
        for name, make in self.SHAPES.items():
            with self.subTest(name):
                self.assertLess(self.best(make(30_000)), 1.0, f"{name} at 30,000")
                self.assertLess(self.best(make(MAX_PASTED_CHARS), runs=1), 8.0, f"{name} at {MAX_PASTED_CHARS}")

    def test_the_time_grows_no_faster_than_the_length(self):
        for name, make in self.SHAPES.items():
            with self.subTest(name):
                small, big = self.best(make(30_000)), self.best(make(240_000))
                self.assertLess(big / max(small, 0.0005), 8 * 6, f"{name}: 8x the text took {big / max(small, 0.0005):.0f}x (linear is 8)")


class TheWebAndExtensionSendPaths(unittest.TestCase):
    def test_the_web_app_sends_pasted_text_only_for_chips_made_by_a_paste(self):
        hook = (ROOT / "web" / "lib" / "useTutorChat.js").read_text()
        self.assertIn("...(material?.kind === 'attachment' ? pastedTextField(attachments) : {}),", hook)
        self.assertIn("attach: (file, title) => attachFiles([file], { title, pasted: true })", hook)
        self.assertIn("...(pasted ? { pasted: true } : {})", hook)
        # the file picker, the drop zone and the clip button call attachFiles with no `pasted`: only four mentions exist, the
        # comment on it, the chip's own flag, the paste call, and a paste that never became a chip, screened as pasted text
        self.assertEqual(hook.count("pasted: true"), 4)

    def test_the_extension_has_no_pasted_chips_so_it_sends_no_pasted_text(self):
        # The side panel's box takes 2,000 characters typed (screened as the message) and the page's own text as `content`:
        # there is no "Pasted text" chip to mark, and a captured page is a reading, which is never screened.
        extension = " ".join((ROOT / "extension" / name).read_text() for name in ("background.js", "popup.js", "tutor-chat.js"))
        self.assertNotIn("pasted_text", extension)
        self.assertNotIn("Pasted text", extension)
        self.assertNotIn("onpaste", extension.lower().replace(" ", ""))


if __name__ == "__main__":
    unittest.main()
