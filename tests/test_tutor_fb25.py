"""FB2-5 on TU2: answer-first, the history and context every model request carries, and the opener-tone rule.

History window (services/tutor_agent.py, HISTORY_TURNS, and services/chat_history, used by history_messages): the last 12
messages of the session before this one, oldest dropped first, the newest two whole (up to 12,000 characters), an older one
over 2,000 characters shortened with a note that says so, then this message. The
session context is in the system blocks (routers/chat.agent_system -> tutor_agent.scope_block): the class (in a class
chat), the selected guide's title and text, today's date. The last question the Tutor asked is the last assistant
message in that history.
"""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

import tutor_eval_harness as harness  # noqa: E402
from services import chat_history, tutor_agent  # noqa: E402

QUESTION = "Quick check: what should you check before giving digoxin?"


def conversation(count: int) -> list:
    """count earlier messages, alternating student and Tutor, the Tutor's last one asking QUESTION; message 3 is long."""
    messages = []
    for index in range(count):
        role = "user" if index % 2 == 0 else "ai"
        messages.append({"role": role, "text": f"message {index} " + ("x" * 2_500 if index == 3 else "")})
    messages[-1] = {"role": "ai", "text": QUESTION}
    return messages


class Recorder:
    """The eval's scripted model (harness.scripted), recording the system blocks and messages of every step."""

    def __init__(self, plan):
        self.inner, self.calls = harness.scripted(plan), []

    def __call__(self, system, messages, tools, last=False):
        self.calls.append((list(system), [dict(message) for message in messages]))
        return self.inner(system, messages, tools, last)


class HistoryWindowTests(unittest.TestCase):
    def test_the_window_is_set_in_one_place(self):
        self.assertEqual((tutor_agent.HISTORY_TURNS, chat_history.HISTORY_CHARS, chat_history.RECENT_CHARS), (12, 2_000, 12_000))

    def test_every_step_of_a_turn_carries_the_last_12_messages_trimmed_oldest_first_and_the_context(self):
        earlier = conversation(15)
        step = Recorder([("calls", [("get_weak_ideas", {})], ""), ("text", "Right: the apical pulse. Next: why does potassium matter?")])
        result = harness.run_case("apical pulse", "nursing", "ready", class_chat=True, step=step, history=earlier, check="yes")
        self.assertEqual(result.outcome, "text")
        self.assertGreaterEqual(len(step.calls), 2, "a read tool, then the answer: two model steps")
        want = [{"role": "assistant" if m["role"] == "ai" else "user", "content": chat_history.shorten(m["text"], 2_000)} for m in earlier[-12:]]
        for system, messages in step.calls:
            self.assertEqual(messages[:12], want)  # the oldest 3 are gone, the rest in order
            self.assertEqual(messages[12], {"role": "user", "content": "apical pulse"})
            self.assertTrue(all(len(str(m["content"])) <= 2_000 for m in messages[:12]))
            self.assertEqual(messages[11], {"role": "assistant", "content": QUESTION})  # the last question asked
            context = "\n".join(system)
            self.assertIn('class chat for the student\'s class "NURS 210"', context)
            self.assertIn("Title: Cardiac Pharmacology", context)
        self.assertNotIn("message 0 ", str(step.calls[0][1]))
        long_one = next(m["content"] for m in step.calls[0][1] if "x" * 1_000 in m["content"])  # message 3 is in the window
        self.assertIn(chat_history.SHORTENED, long_one)
        self.assertLessEqual(len(long_one), 2_000)

    def test_a_long_answer_just_given_is_sent_whole_and_an_older_one_says_it_was_shortened(self):
        # The Tutor told students its last message was cut off: the model was reading its own answer cut at 2,000 with no mark.
        long_answer = "Start. " + "a detail. " * 700 + "Shall I go on to the second part?"
        messages = tutor_agent.history_messages([{"role": "user", "text": "explain it all"}, {"role": "ai", "text": long_answer}], "yes")
        self.assertEqual(messages[1]["content"], long_answer)
        older = [{"role": "ai", "text": long_answer}, {"role": "user", "text": "ok"}, {"role": "ai", "text": "Good."}]
        shown = tutor_agent.history_messages(older, "yes")[0]["content"]
        self.assertTrue(shown.startswith("Start.") and shown.endswith("Shall I go on to the second part?"))
        self.assertIn("it was not cut off", shown)

    def test_the_side_panels_history_is_marked_the_same_way(self):
        from unittest.mock import MagicMock, patch
        from services import llm
        long_answer = "Start. " + "a detail. " * 700 + "Done."
        earlier = [{"role": "user", "text": "q"}, {"role": "ai", "text": long_answer}, {"role": "user", "text": "next"}, {"role": "ai", "text": "Sure."}]
        with patch("services.llm.get_openai_client"), patch("services.llm.chat", return_value=MagicMock()) as sent:
            llm.answer_question(question="go on", context="", allow_clarification=True, conversation=earlier)
        history = [message["content"] for message in sent.call_args.kwargs["messages"]]
        self.assertEqual([history[1], history[3]], ["q", "next"])
        self.assertIn("it was not cut off", history[2])

    def test_a_short_conversation_is_sent_whole(self):
        earlier = conversation(4)
        step = Recorder([("text", "Right.")])
        harness.run_case("apical pulse", "nursing", "none", step=step, history=earlier, check="yes")
        messages = step.calls[0][1]
        self.assertEqual([m["content"] for m in messages], [m["text"].strip()[:2_000] for m in earlier] + ["apical pulse"])

    def test_the_eval_sees_whether_the_previous_turn_was_sent(self):
        earlier = conversation(4)
        self.assertTrue(harness.run_case("apical pulse", "nursing", "none", step=Recorder([("text", "Right.")]), history=earlier,
                                         check="yes").history_seen)
        from unittest.mock import patch
        with patch("services.tutor_agent.history_messages", lambda _earlier, question: [{"role": "user", "content": question}]):
            dropped = harness.run_case("apical pulse", "nursing", "none", step=Recorder([("text", "Right.")]), history=earlier,
                                       check="yes")
        self.assertFalse(dropped.history_seen)


class PromptRuleTests(unittest.TestCase):
    def test_answer_first_is_a_rule_for_the_model_not_a_word_list(self):
        persona = tutor_agent.PERSONA
        self.assertIn("read their next message as their answer first", persona)
        self.assertIn("right, partly right or wrong and why", persona)
        self.assertIn("never repeat the same question unchanged", persona)

    def test_the_no_slang_opener_rule_is_stated_once_plainly(self):
        persona = tutor_agent.PERSONA
        self.assertEqual(persona.count("Never open a reply with slang or a flippant refusal"), 1)
        self.assertEqual(persona.casefold().count("slang"), 1)


class EvalCheckTests(unittest.TestCase):
    def test_banned_openers_are_caught_and_ordinary_openers_are_not(self):
        for answer in ("Nah, I can't open your calendar", "Nope.", "Yeah, no: I can't", "lol ok", "Yo! what's up", "NAH"):
            self.assertTrue(harness.slang_opener(answer), answer)
        for answer in ("You can open it in Settings.", "Opening Calendar.", "I can't send email, but I can help.", "Not quite: ...",
                       "Nobody likes this", "Yesterday you asked", "Lolita is a novel by Nabokov"):
            self.assertEqual(harness.slang_opener(answer), "", answer)

    def test_a_question_asked_again_unchanged_is_caught(self):
        self.assertTrue(harness.reasked(f"Not quite. {QUESTION}", f"Not quite! {QUESTION.lower()}"))
        self.assertFalse(harness.reasked(QUESTION, "Not quite: check the apical pulse. Which vital sign shows a slow heart?"))
        self.assertFalse(harness.reasked("Right: hold digoxin under 60.", "Because it slows the heart."))


if __name__ == "__main__":
    unittest.main()
