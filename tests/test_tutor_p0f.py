"""The Tutor offers only actions it can do, the claims check never lists the student's own scheduling words or the app's
own labels, and a short reply about what the Tutor did or can't do carries no source label. Models are mocked."""
import inspect
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from routers import chat  # noqa: E402
from services import llm, tutor_agent  # noqa: E402

CALENDAR_ASK = "put a 30 minute osmosis review block on my calendar tomorrow at 4pm"
CALENDAR_REPLY = ("I can't add a custom event to your calendar from this chat. You can add study time from the Calendar "
                  "page, or Plan my week can schedule a 30-minute block around 4 PM.")


class AdvertisedActionsAreImplemented(unittest.TestCase):
    def test_every_tool_the_model_is_offered_has_a_handler(self):
        handlers = {name for name, _ in inspect.getmembers(chat.TurnTools) if name.startswith("tool_")}
        for tool in tutor_agent.TOOLS:
            name = tool["function"]["name"]
            if name == tutor_agent.INFO:
                continue
            self.assertIn(f"tool_{name}", handlers, f"{name} is offered to the model but nothing handles it")

    def test_every_tool_the_model_is_offered_is_classified_and_every_action_is_described(self):
        self.assertEqual(set(tutor_agent.KINDS), {tool["function"]["name"] for tool in tutor_agent.TOOLS})
        for name in tutor_agent.CHECKED:
            self.assertIn(name, tutor_agent.ACTIONS)

    def test_no_calendar_writing_tool_is_offered_and_the_prompt_says_so(self):
        names = " ".join(tool["function"]["name"] for tool in tutor_agent.TOOLS)
        self.assertNotRegex(names, r"event|calendar_add|add_to_calendar|schedule_event")
        persona = tutor_agent.PERSONA
        self.assertRegex(persona, r"add, change or remove an event on a calendar")
        self.assertRegex(persona, r"can't add events to it")
        self.assertEqual(persona.count("add, change or remove an event"), 1)


class ClaimsCheckSkipsTheStudentsOwnWordsAndAppLabels(unittest.TestCase):
    def test_the_calendar_request_lists_no_claim(self):
        claims = ["4 PM", "30-minute", "Plan my week"]
        self.assertEqual(llm.kept_claims(claims, CALENDAR_REPLY, CALENDAR_ASK), [])

    def test_a_clock_time_is_never_a_claim_and_a_length_the_student_did_not_write_is_still_checked(self):
        self.assertEqual(llm.kept_claims(["9:30 AM"], "Class starts at 9:30 AM.", "when does it start"), [])
        self.assertEqual(llm.kept_claims(["40 minutes"], "The lecture ran 40 minutes.", "how long was it"), ["40 minutes"])

    def test_app_labels_are_never_claims_in_any_subject(self):
        for label in ("Learn", "Flashcards", "Quiz", "Library", "Calendar", "Record lecture", "Cordia Tutor"):
            self.assertEqual(llm.kept_claims([label], f"Open {label} to start.", "help"), [], label)

    def test_real_course_claims_still_show(self):
        answer = "Rembrandt painted The Night Watch in 1642."
        self.assertEqual(llm.kept_claims(["Rembrandt", "1642"], answer, "who painted it"), ["Rembrandt", "1642"])


class AppHelpRepliesCarryNoSource(unittest.TestCase):
    material = None

    def source(self, kind, answer, question=CALENDAR_ASK):
        return chat.reply_source(question, {"kind": kind}, chat.Material(""), [], answer)

    def test_a_short_app_help_reply_has_no_source(self):
        self.assertIsNone(self.source("app_help", CALENDAR_REPLY))

    def test_a_long_reply_called_app_help_still_gets_the_check(self):
        self.assertEqual(self.source("app_help", "word " * 120), chat.GENERAL_SOURCE)

    def test_a_factual_answer_still_gets_the_check(self):
        self.assertEqual(self.source("answer", "Osmosis is water moving across a membrane.", "define osmosis"), chat.GENERAL_SOURCE)

    def test_the_model_can_report_app_help(self):
        reply_info = next(t for t in tutor_agent.TOOLS if t["function"]["name"] == tutor_agent.INFO)
        self.assertIn("app_help", reply_info["function"]["parameters"]["properties"]["kind"]["enum"])


class NoPickAGuideInTheClaimsFooter(unittest.TestCase):
    def test_source_has_no_pick_a_guide_offer(self):
        text = (ROOT / "web/lib/tutorFormat.mjs").read_text()
        self.assertNotIn("Pick a guide", text)


if __name__ == "__main__":
    unittest.main()
