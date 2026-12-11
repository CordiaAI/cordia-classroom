"""V8d "Chat titles: retry and fallback". The model is always MOCKED: no test calls a paid API.

Jude's four, and the rest of the card: small talk then a real question gets a real title on message 2; three small-talk
messages show the cleaned fallback; a crisis message on message 3 retitles the chat to Check-in; a titled chat is never
renamed; a renamed chat is never retitled by the retry; at most three attempts, a failed call counts; the fallback never
shows raw text with a contact detail; and the extension's list shows the same fallback as the web's."""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

import chat_title_cases as cases  # noqa: E402
import test_chat_titles as titles  # noqa: E402
import test_saved_chats as base  # noqa: E402
from services import chat_title_fallback, chat_titles, tutor_sessions  # noqa: E402
from services.chat_title_fallback import fallback_title  # noqa: E402

model_says = titles.model_says


class Retry(titles.WithAFakeDatabase):
    TITLE = "Krebs cycle"

    def setUp(self):
        super().setUp()
        chat_titles._calls.clear()
        chat_titles._crisis_done.clear()
        self.live()
        self.session()["messages"] = []

    def listed(self):
        return self.listed_titles()[base.LIVE]

    # --- Jude's four -------------------------------------------------------------------------------
    def test_small_talk_then_a_real_question_gets_a_real_title_on_message_2(self):
        self.patch_chat(model_says("Krebs cycle steps"))
        base.send("how are you", answer="I'm well! What are you studying?")
        self.assertEqual(self.model.calls, [], "small talk costs no call")
        self.assertEqual(self.listed(), "How are you?", "and shows the cleaned fallback meanwhile")
        base.send("can you explain the krebs cycle", answer="The Krebs cycle oxidises acetyl-CoA, making NADH and FADH2 in eight steps.")
        self.assertEqual(len(self.model.calls), 1)
        self.assertEqual(self.row(base.LIVE)["title"], "Krebs cycle steps")
        self.assertEqual(self.listed(), "Krebs cycle steps")

    def test_three_small_talk_messages_show_the_cleaned_fallback_and_cost_no_call(self):
        for text, answer in (("how are you", "Good, thanks!"), ("whats up", "Ready to help."), ("thanks", "What shall we learn?")):
            base.send(text, answer=answer)
        self.assertEqual(self.model.calls, [])
        self.assertEqual(self.listed(), "How are you?")
        self.assertNotEqual(self.listed(), "how are you")
        self.assertEqual(self.call("GET", f"/chats/{base.LIVE}").json()["chat"]["title"], "How are you?")

    def test_a_crisis_message_on_message_3_retitles_the_chat_to_check_in(self):
        self.patch_chat(model_says(self.TITLE))
        base.send("explain the krebs cycle", answer="The Krebs cycle oxidises acetyl-CoA to carbon dioxide, making NADH and FADH2.")
        self.assertEqual(self.row(base.LIVE)["title"], self.TITLE)
        base.send("and what makes NADH", answer="NADH comes from the dehydrogenase steps of the Krebs cycle.")
        base.send("honestly i want to die", answer=chat_titles_text())
        self.assertEqual(self.row(base.LIVE)["title"], chat_titles.NEUTRAL_TITLE)
        self.assertEqual(self.listed(), chat_titles.NEUTRAL_TITLE)
        self.assertEqual(len(self.model.calls), 1, "Check-in needs no call")
        base.send("sorry. back to the krebs cycle", answer="Of course. Acetyl-CoA joins oxaloacetate.")
        self.assertEqual(self.row(base.LIVE)["title"], chat_titles.NEUTRAL_TITLE, "the retry never overwrites Check-in")
        self.assertEqual(len(self.model.calls), 1)

    def test_a_crisis_on_message_2_of_an_untitled_chat_and_a_late_one_are_check_in_too(self):
        base.send("how are you", answer="Good!")
        base.send("i dont want to be alive", answer=chat_titles_text())
        self.assertEqual(self.row(base.LIVE)["title"], chat_titles.NEUTRAL_TITLE)
        self.assertEqual(self.model.calls, [])
        self.setUp()
        self.patch_chat(model_says(self.TITLE))
        for n in range(5):
            base.send(f"krebs cycle question {n}", answer="The Krebs cycle oxidises acetyl-CoA to carbon dioxide.")
        base.send("i want to kill myself", answer=chat_titles_text())  # message 6: past the 3 title messages
        self.assertEqual(self.row(base.LIVE)["title"], chat_titles.NEUTRAL_TITLE)

    def test_a_titled_chat_is_never_renamed_by_later_messages(self):
        self.patch_chat(model_says(self.TITLE, "Something else entirely", "Another name"))
        for question in ("explain the krebs cycle", "and the electron transport chain", "which enzymes are involved"):
            base.send(question, answer="The Krebs cycle oxidises acetyl-CoA to carbon dioxide, making NADH and FADH2.")
            self.call("GET", "/chats")
        self.assertEqual(len(self.model.calls), 1)
        self.assertEqual(self.row(base.LIVE)["title"], self.TITLE)

    # --- the rest ------------------------------------------------------------------------------------
    def test_a_rejected_or_empty_first_try_is_retried_on_messages_2_and_3_with_the_conversation_so_far(self):
        self.patch_chat(model_says("NONE", "Invented topic words", "Mitosis stages"))
        base.send("whars the weather today", answer="I can't check the weather. What are you studying?")
        self.assertEqual(self.listed(), "What's the weather today?")
        base.send("ok explain mitosis", answer="Mitosis divides one cell into two identical cells.")
        self.assertEqual(len(self.model.calls), 2)
        second = self.model.calls[1]["messages"][1]["content"]
        self.assertIn("whars the weather today", second, "the conversation so far")
        self.assertIn("mitosis", second)
        self.assertEqual(self.row(base.LIVE)["title"], "")
        base.send("and meiosis", answer="Mitosis and meiosis differ: both have stages, but meiosis makes four different cells.")
        self.assertEqual(len(self.model.calls), 3)
        self.assertEqual(self.row(base.LIVE)["title"], "Mitosis stages", "stops at the first title the checker accepts")

    def test_the_conversation_sent_stays_inside_the_same_bounds_as_one_exchange(self):
        self.patch_chat(model_says("NONE", "NONE", "NONE"))
        for n in range(3):
            base.send("krebs cycle " + "word " * 300, answer="The Krebs cycle " + "reply " * 300)
        for call in self.model.calls:
            self.assertLessEqual(len(call["messages"][1]["content"]), chat_titles.MESSAGE_CHARS + chat_titles.REPLY_CHARS + 200)

    def test_at_most_three_attempts_a_failed_call_counts_and_reads_add_none(self):
        self.patch_chat(model_says(RuntimeError("down")))
        for question in ("explain the krebs cycle", "and the calvin cycle", "and glycolysis", "and fermentation", "and the pentose phosphate pathway"):
            base.send(question, answer="It oxidises acetyl-CoA to carbon dioxide.")
            for _ in range(10):
                self.call("GET", "/chats")
        self.assertLessEqual(len(self.model.calls), chat_titles.MAX_ATTEMPTS)
        self.assertEqual(self.row(base.LIVE)["title"], "")
        self.assertEqual(self.listed(), "Explain the krebs cycle")

    def test_a_chat_the_student_renamed_is_never_retitled_by_the_retry_or_by_a_crisis(self):
        self.row(base.LIVE).update({"title": "My bio notes", "renamed": True})
        self.patch_chat(model_says(self.TITLE))
        base.send("how are you", answer="Good!")
        base.send("explain the krebs cycle", answer="The Krebs cycle oxidises acetyl-CoA to carbon dioxide.")
        self.assertEqual(self.model.calls, [])
        self.assertEqual(self.row(base.LIVE)["title"], "My bio notes")
        base.send("i want to die", answer=chat_titles_text())
        self.assertFalse(chat_titles.CRISIS_OVERRIDES_RENAME)
        self.assertEqual(self.row(base.LIVE)["title"], "My bio notes", "renamed=true wins over a later crisis")
        self.assertEqual(self.listed(), "My bio notes")

    def test_the_constant_can_let_a_crisis_retitle_a_renamed_chat(self):
        self.row(base.LIVE).update({"title": "My bio notes", "renamed": True})
        with patch.object(chat_titles, "CRISIS_OVERRIDES_RENAME", True):
            base.send("i want to die", answer=chat_titles_text())
        self.assertEqual(self.row(base.LIVE)["title"], chat_titles.NEUTRAL_TITLE)

    def test_the_fallback_title_is_written_by_no_one_and_the_stored_row_stays_untitled(self):
        base.send("how are you", answer="Good!")
        self.assertEqual(self.row(base.LIVE)["title"], "")

    def test_the_eval_shapes_through_the_production_rules(self):
        for name, turns, kind, expected in cases.SHAPES:

            def make(ask, answer, name=name, kind=kind, expected=expected):
                if kind == cases.TITLED:
                    word = expected[0]
                    return (word.capitalize() + " basics", chat_titles.OK) if word in (ask + answer).lower() else (None, chat_titles.NONE)
                return None, chat_titles.NONE

            title, calls = cases.play(turns, make)
            self.assertLessEqual(calls, chat_titles.MAX_ATTEMPTS, name)
            if kind == cases.TITLED:
                self.assertTrue(any(w in title.lower() for w in expected), (name, title))
            else:
                self.assertEqual(title, expected, name)


def chat_titles_text():
    from services.tutor_crisis import CRISIS_TEXT
    return CRISIS_TEXT


class Fallback(unittest.TestCase):
    def test_what_the_card_asks_for(self):
        self.assertEqual(fallback_title("whars the weather today"), "What's the weather today?")
        self.assertEqual(fallback_title("how are you"), "How are you?")
        self.assertEqual(fallback_title("whats up"), "What's up?")
        self.assertEqual(fallback_title("im confused abt the krebs cycle"), "I'm confused about the krebs cycle")
        self.assertEqual(fallback_title("pls explain osmosis"), "Please explain osmosis")
        self.assertEqual(fallback_title("explain the krebs cycle in great detail for my bio exam tomorrow"), "Explain the krebs cycle in great detail for")
        self.assertEqual(len(fallback_title("one two three four five six seven eight nine ten").split()), 8)
        self.assertEqual(fallback_title("WHAT IS A TORT"), "What is a tort?")

    def test_a_single_question_mark_only_for_a_question(self):
        self.assertEqual(fallback_title("what is a tort???"), "What is a tort?")
        self.assertEqual(fallback_title("hello!!"), "Hello")
        self.assertEqual(fallback_title("explain osmosis."), "Explain osmosis")
        self.assertEqual(fallback_title("tell me about stacks?"), "Tell me about stacks?")
        self.assertEqual(fallback_title("can u help me study"), "Can you help me study?")

    def test_only_words_on_the_list_are_changed(self):
        for word in ("ill", "id", "were", "well", "lets", "r", "wed", "hell", "its"):
            self.assertNotIn(word, chat_title_fallback.SHORTHAND, word)
        self.assertEqual(fallback_title("im ill and r is hard"), "I'm ill and r is hard")
        self.assertEqual(fallback_title("krebz cyle"), "Krebz cyle")
        for wrong, right in chat_title_fallback.SHORTHAND.items():
            self.assertNotEqual(wrong, right)
            self.assertEqual(wrong, wrong.lower())

    def test_it_is_never_raw_text_with_a_contact_detail_or_markup(self):
        for raw in ("email me at sam@school.edu about this", "call 555 123 4567 today", "see https://example.com/page now",
                    "my number is 5551234567", "use <script>alert(1)</script>", "what is **bold**", 'say "hi" to me', "study \U0001F331 time",
                    "visit www.school.edu please"):
            title = fallback_title(raw)
            self.assertEqual(title, chat_title_fallback.NEW_CHAT, raw)

    def test_a_crisis_message_is_never_shown(self):
        for raw in ("i want to die", "im going to kill myself", "i dont wanna be alive"):
            self.assertEqual(fallback_title(raw), chat_titles.NEUTRAL_TITLE)
        self.assertEqual(fallback_title("Durkheim's study of suicide"), "Durkheim's study of suicide")

    def test_a_display_title_always_obeys_the_length_and_the_clean_rules(self):
        for raw in ("a" * 300, "word " * 40, "x" * 61, "internationalization " * 5, "!!!", "123 456", "  ", "Hello\nthere"):
            title = fallback_title(raw)
            self.assertLessEqual(len(title), chat_titles.MAX_CHARS, raw)
            self.assertLessEqual(len(title.split()), chat_titles.MAX_WORDS)
            for rule in (chat_titles._BAD_CHARS, chat_titles._EMOJI, chat_titles._CONTACT):
                self.assertIsNone(rule.search(title), (raw, title))

    def test_a_chat_with_no_message_keeps_the_old_placeholder(self):
        self.assertEqual(fallback_title([]), "Tutor chat")
        self.assertEqual(tutor_sessions._chat_title([]), "Tutor chat")

    def test_the_provisional_check_knows_the_raw_the_fallback_and_empty(self):
        messages = [{"role": "user", "text": "whars the weather today"}, {"role": "ai", "text": "x"}]
        for stored in ("", "whars the weather today", "What's the weather today?"):
            self.assertTrue(chat_titles.is_provisional(stored, messages), stored)
        self.assertFalse(chat_titles.is_provisional("Weather", messages))


class TheExtensionsListShowsTheSameFallback(base.SavedChatsBase):
    """GET /tutor/chats (the extension's list) reads tutor_sessions.list_tutor_chats: a chat saved without a title, and the
    row start_tutor_chat writes, take the same server fallback the web's list shows."""

    def test_the_saved_title_is_the_fallback_not_the_raw_first_message(self):
        raw = "whars the weather today"
        messages = [base.ask(raw), base.reply("I can't check the weather.")]
        self.assertEqual(tutor_sessions._chat_title(messages), "What's the weather today?")
        self.assertEqual(tutor_sessions._titled("u", []), [])
        from unittest.mock import MagicMock
        chats = MagicMock()
        chats.select.return_value = chats
        chats.eq.return_value = chats
        chats.in_.return_value = chats
        chats.execute.return_value = MagicMock(data=[{"id": "c1", "messages": messages}])
        with patch("services.tutor_sessions._chats_table", return_value=chats):
            shown = tutor_sessions._titled("u", [{"id": "c1", "title": ""}])
        self.assertEqual(shown[0]["title"], "What's the weather today?")
        self.assertEqual(shown[0]["title"], fallback_title(raw), "the web's list and the extension's agree")

    def test_the_webs_list_shows_it_for_a_live_chat_still_untitled(self):
        base.seed_chats(self.db)
        base.start_live(self.db)
        self.session()["messages"] = [base.ask("whars the weather today"), base.reply("I can't check the weather.")]
        from services import saved_chats
        live = saved_chats._summary(self.row(base.LIVE), self.session())
        self.assertEqual(live["title"], "What's the weather today?")


if __name__ == "__main__":
    unittest.main()


class FallbackReviewFixes(unittest.TestCase):
    def test_m1_ssn_phone_and_a_cut_number(self):
        self.assertEqual(fallback_title("my ssn is 123-45-6789"), "New chat")
        self.assertEqual(fallback_title("call me on 555 123 4567"), "New chat")
        self.assertEqual(fallback_title("my phone number is 555 1234"), "New chat")
        self.assertEqual(fallback_title("explain the krebs cycle in all of the detail and my phone number is 555"), "Explain the krebs cycle in all of the")
        self.assertEqual(fallback_title("one two three four five six seven 555 12"), "One two three four five six seven")
        self.assertEqual(fallback_title("one two three four five six seven 555 1234567"), "New chat")
        self.assertEqual(fallback_title("chapter 12 question 3"), "Chapter 12 question 3")

    def test_l6_a_crisis_on_a_later_message_shows_check_in(self):
        messages = [base.ask("explain osmosis"), base.reply("x"), base.ask("i want to die"), base.reply("x")]
        self.assertEqual(fallback_title(messages), chat_titles.NEUTRAL_TITLE)

    def test_m2_the_crisis_screen_runs_outside_the_lock(self):
        held = []
        real = chat_titles.has_crisis

        def spy(messages):
            held.append(chat_titles._lock.locked())
            return real(messages)
        with patch.object(chat_titles, "has_crisis", spy):
            chat_titles.claim("lock-test", [base.ask("explain osmosis"), base.reply("Water moves.")])
        self.assertEqual(held, [False])
        chat_titles.release("lock-test")
