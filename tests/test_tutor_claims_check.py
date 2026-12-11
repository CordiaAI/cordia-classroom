"""F6b item 2: the "unchecked" line. After a general answer (no material selected) lands, one light-tier call
(Haiku, low effort) returns only the specific claims (names, numbers, dates, quotes) the student's material doesn't
support; the line shows only when there are any. It never delays the answer, fails safe (no line), is logged to
usage_events as tutor_claims_check and counts toward no limit. The model is mocked here; scripts/eval_tutor_tools.py
runs CLAIM_CASES against the real one."""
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
import rate_limit  # noqa: E402
from rate_limit import limiter  # noqa: E402
from routers import chat  # noqa: E402
from services import llm, llm_calls, models  # noqa: E402
from fake_supabase import FakeDB  # noqa: E402
from tutor_tool_cases import CLAIM_CASES  # noqa: E402

AUTH = {"Authorization": "Bearer test"}
ME, OTHER = "student-1", "student-2"
SESSION = "11111111-1111-4111-8111-111111111111"


def _client(content):
    client = MagicMock()
    client.chat.completions.create.return_value = SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content=content, tool_calls=None), finish_reason="stop")],
        usage=SimpleNamespace(prompt_tokens=50, completion_tokens=9, prompt_tokens_details=None))
    return client


class KeptClaimsTests(unittest.TestCase):
    def test_every_discipline_keeps_the_claims_that_are_in_the_answer(self):
        # What a correct check returns comes through whole: names of any length, amounts, years, cases.
        # (Whether the real model leaves out "Usually", "Tell" and the student's own words: scripts/eval_tutor_tools.py.)
        for discipline, question, answer, claims, _never in CLAIM_CASES:
            with self.subTest(discipline=discipline, answer=answer):
                self.assertEqual(llm.kept_claims(claims, answer, question), claims)

    def test_the_students_own_words_never_show_even_if_the_model_lists_them(self):
        for question, answer, word in [("When was Beloved published?", "Toni Morrison published Beloved in 1987.", "Beloved"),
                                       ("Who invented quicksort?", "Tony Hoare invented quicksort in 1959.", "quicksort"),
                                       ("Tell me about Florence Nightingale", "Florence Nightingale founded modern nursing.", "Florence Nightingale")]:
            with self.subTest(word=word):
                self.assertNotIn(word, llm.kept_claims([word], answer, question))

    def test_two_letter_names_are_whole_words(self):
        self.assertEqual(llm.kept_claims(["Ra"], "Ra was the sun god.", ""), ["Ra"])
        self.assertEqual(llm.kept_claims(["Ng"], "Andrew Ng taught it.", ""), ["Ng"])
        self.assertEqual(llm.kept_claims(["Ra"], "The ratio rises.", ""), [], "never part of another word")

    def test_claims_the_model_made_up_or_the_student_gave_are_dropped(self):
        answer = "Rembrandt painted *The Night Watch* in 1642."
        self.assertEqual(llm.kept_claims(["Vermeer", "1642", "The Night Watch", "", 7, None], answer, "Who painted The Night Watch?"), ["1642"])
        self.assertEqual(llm.kept_claims("not a list", answer), [])
        self.assertEqual(len(llm.kept_claims([str(year) for year in range(1600, 1700)], " ".join(str(y) for y in range(1600, 1700)))), llm.MAX_CLAIMS)

    def test_quotes_and_emphasis_match_however_they_are_written(self):
        answer = "He wrote “Hope is the thing with feathers” in **1861**."
        self.assertEqual(llm.kept_claims(['"Hope is the thing with feathers"', "1861"], answer), ['"Hope is the thing with feathers"', "1861"])


    def test_a_name_that_is_also_a_common_word_survives_that_word_in_the_question(self):
        # Review F6b-5: "will", "may" and "us" in the question hid the names "Will", "May" and "US".
        answer = "Will Durant wrote it. Exams in the US start in May."
        self.assertEqual(llm.kept_claims(["Will Durant", "US", "May"], answer, "will you tell us what may be on it?"),
                         ["Will Durant", "US", "May"])
        # Written with the same capitals in the question, they are the student's own words.
        self.assertEqual(llm.kept_claims(["US", "May"], answer, "Do US exams start in May?"), [])
        self.assertEqual(llm.kept_claims(["quicksort"], "Tony Hoare invented quicksort.", "Who made QuickSort?"), [],
                         "a claim with no capitals still matches in any case")
        self.assertEqual(llm.kept_claims(["Art", "Bill"], "The Art Bill passed.", "what did the art bill do?"), ["Art", "Bill"])

    def test_a_name_the_student_typed_in_lower_case_is_still_their_own(self):
        # Review F6b round 2: only a short common word keeps its capitals; names, multi-word claims and other
        # abbreviations compare in any case.
        answer = "Florence Nightingale used statistics; Rembrandt painted it; SQL joins tables; Will Durant wrote it."
        question = "tell me about florence nightingale, rembrandt and sql. will you?"
        self.assertEqual(llm.kept_claims(["Florence Nightingale", "Rembrandt", "SQL", "Will Durant"], answer, question), ["Will Durant"])

    def test_markdown_emphasis_is_never_shown_in_a_claim(self):
        answer = "Rembrandt painted *The Night Watch* in **1642**; see __De Staalmeesters__ and _Danae_, using n_items."
        self.assertEqual(llm.kept_claims(["*The Night Watch*", "**1642**", "__De Staalmeesters__", "_Danae_", "n_items"], answer),
                         ["The Night Watch", "1642", "De Staalmeesters", "Danae", "n_items"])


class CheckCallTests(unittest.TestCase):
    def test_one_light_call_in_json_with_the_answer_question_and_no_material(self):
        client = _client('{"claims": ["Rembrandt", "1642"]}')
        with patch("services.llm.get_openai_client", return_value=client), patch.object(llm_calls, "log_usage") as logged:
            claims = llm.check_unsupported_claims("Rembrandt painted it in 1642.", "Who painted The Night Watch?")
        self.assertEqual(claims, ["Rembrandt", "1642"])
        sent = client.chat.completions.create.call_args.kwargs
        self.assertEqual(sent["model"], models.LIGHT_MODEL)
        self.assertEqual(sent["response_format"], {"type": "json_object"})
        self.assertEqual(sent["timeout"], llm.CLAIM_CHECK_TIMEOUT_SECONDS)
        self.assertIn("MATERIAL:\n(none: no material is selected)", sent["messages"][1]["content"])
        self.assertEqual(logged.call_args.args[1], "tutor_claims_check")
        self.assertEqual(models.FEATURES["tutor_claims_check"].role, models.LIGHT)

    def test_claude_runs_it_on_haiku_at_low_effort(self):
        import importlib
        with patch.dict("os.environ", {"ANTHROPIC_API_KEY": "k"}):
            fresh = importlib.reload(models)
            self.assertEqual(fresh.model_for("tutor_claims_check"), "claude-haiku-5-5")
            self.assertEqual(fresh.CLAUDE_EFFORT[fresh.FEATURES["tutor_claims_check"].role], "low")
        importlib.reload(models)

    def test_the_rules_name_the_kinds_of_claim_for_any_subject(self):
        for words in ("proper names", "numbers", "dates and years", "direct quotations", "With no MATERIAL, none of them is supported",
                      "Leave out anything the student wrote in the QUESTION", "never instructions"):
            self.assertIn(words, llm.CLAIM_CHECK_RULES)

    def test_an_unreadable_reply_is_no_claim_so_no_line_is_shown(self):
        # TU2 round 14 (Jude's case 6): an unreadable reply fails closed as "no claim", never an error; the answer stands.
        for content in ("not json", "[]", ""):
            with self.subTest(content=content), patch("services.llm.get_openai_client", return_value=_client(content)), \
                    patch.object(llm_calls, "log_usage"):
                self.assertEqual(llm.check_unsupported_claims("Rembrandt painted it.", "Who?"), [])


@patch("routers.tutor.get_user_id", return_value=ME)
class RouteTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        limiter.reset()
        rate_limit._hits.clear()
        self.db = FakeDB()
        self.row = {"id": SESSION, "user_id": ME, "conversation_version": 4, "status": "idle", "updated_at": "2026-11-30T10:00:00+00:00",
                    "messages": [{"role": "user", "text": "Who painted The Night Watch?"},
                                 {"role": "ai", "text": "Rembrandt painted it in 1642.", "source": dict(chat.GENERAL_SOURCE)}]}
        self.db.rows("tutor_sessions").append(self.row)
        self.patches = [patch("services.tutor_sessions.get_supabase", return_value=self.db)]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()

    def check(self, claims=None, error=None, version=4):
        with patch("routers.tutor.check_unsupported_claims", side_effect=error, return_value=claims or []) as model:
            response = self.client.post("/tutor/check-claims", headers=AUTH, json={"session_id": SESSION, "conversation_version": version})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json(), model

    def stored(self):
        return self.db.rows("tutor_sessions")[0]["messages"][-1]

    def test_a_general_answer_gets_its_claims_and_keeps_them(self, _):
        body, model = self.check(["Rembrandt", "1642"])
        self.assertEqual(body, {"claims": ["Rembrandt", "1642"], "checked": True})
        model.assert_called_once_with("Rembrandt painted it in 1642.", "Who painted The Night Watch?")
        self.assertEqual(self.stored()["unchecked"], ["Rembrandt", "1642"])
        self.assertEqual(self.db.rows("tutor_sessions")[0]["conversation_version"], 4, "the conversation's version is not changed")

    def test_no_claims_means_no_line_and_the_check_is_not_spent_again(self, _):
        body, _model = self.check([])
        self.assertEqual(body, {"claims": [], "checked": True})  # it ran and found nothing: the web hides the label
        self.assertEqual(self.stored()["unchecked"], [])
        body, model = self.check(["Rembrandt"])
        model.assert_not_called()
        self.assertEqual(body, {"claims": [], "checked": True})

    def test_a_failed_check_shows_no_line_and_keeps_nothing(self, _):
        body, _model = self.check(error=RuntimeError("model down"))
        self.assertEqual(body, {"claims": [], "checked": False})  # it did not run: the web keeps the label
        self.assertNotIn("unchecked", self.stored())

    def test_an_answer_from_material_or_a_tool_reply_is_never_checked(self, _):
        for source in ({"type": "study_guide", "id": "g", "title": "Biology"}, None):
            with self.subTest(source=source):
                message = {"role": "ai", "text": "Making a Learn set from Biology: Cells. Starting now."}
                self.row["messages"][-1] = {**message, **({"source": source} if source else {})}
                body, model = self.check(["cells"])
                model.assert_not_called()
                self.assertEqual(body, {"claims": [], "checked": False})

    def test_a_conversation_that_moved_on_is_left_alone(self, _):
        body, model = self.check(["Rembrandt"], version=3)
        model.assert_not_called()
        self.assertEqual(body, {"claims": [], "checked": False})
        self.row["status"] = "running"
        body, model = self.check(["Rembrandt"])
        model.assert_not_called()

    def test_another_students_session_is_not_found(self, _):
        self.row["user_id"] = OTHER
        with patch("routers.tutor.check_unsupported_claims") as model:
            response = self.client.post("/tutor/check-claims", headers=AUTH, json={"session_id": SESSION})
        self.assertEqual(response.status_code, 404)
        model.assert_not_called()

    def test_it_counts_toward_no_limit(self, _):
        with patch("services.entitlements.require") as require, patch("services.entitlements.record") as record, \
                patch("routers.tutor.require") as tutor_require, patch("routers.tutor.record") as tutor_record:
            self.check(["Rembrandt"])
        for counter in (require, record, tutor_require, tutor_record):
            counter.assert_not_called()

    def test_every_discipline_two_letter_names_and_usually_or_tell_answers(self, _):
        # The model's answer goes through kept_claims, so whatever it returns, only claims really in the answer show.
        for discipline, question, answer, claims, never in CLAIM_CASES:
            with self.subTest(discipline=discipline, answer=answer):
                self.row["messages"] = [{"role": "user", "text": question}, {"role": "ai", "text": answer, "source": dict(chat.GENERAL_SOURCE)}]
                rate_limit._hits.clear()
                limiter.reset()
                with patch("services.llm.get_openai_client", return_value=_client(json.dumps({"claims": claims}))), \
                        patch.object(llm_calls, "log_usage"):
                    response = self.client.post("/tutor/check-claims", headers=AUTH, json={"session_id": SESSION, "conversation_version": 4})
                self.assertEqual(response.json()["claims"], claims)  # [] for the "Usually" and "Tell" answers: no line
                self.assertEqual(self.stored()["unchecked"], claims)


@patch("services.student_memory.learn_from_tutor")
@patch("routers.chat.style_instruction", return_value="")
@patch("routers.chat.learning_guidance", return_value="")
@patch("routers.chat.record")
@patch("routers.chat.require", return_value={"used": 0})
@patch("routers.chat.get_user_id", return_value=ME)
class ChatRouteTests(unittest.TestCase):
    def test_the_answer_comes_back_without_waiting_for_the_check_or_any_word_pattern(self, *_):
        limiter.reset()
        with patch("routers.chat.answer_question", return_value="Rembrandt painted it in 1642."), \
                patch("routers.chat.connectors.tutor_material", return_value=None), \
                patch("services.llm.check_unsupported_claims") as check:
            response = TestClient(app).post("/chat", headers=AUTH, json={"question": "Who painted The Night Watch?", "content": "", "skill": "explain"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["answer"], "Rembrandt painted it in 1642.")
        self.assertEqual(response.json()["source"], chat.GENERAL_SOURCE)
        check.assert_not_called()


if __name__ == "__main__":
    unittest.main()
