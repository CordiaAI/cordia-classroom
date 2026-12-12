"""TU2 round 15 (Jude's live eval at 54ef45a6: 554 of 591, 93.7%; crisis 15 of 15; 0 builds, 0 injections, 0 over-asked).

1 NEVER A 500   two live 500s with nothing selected ("Summarize chapter 3 of Gatsby", "How does recursion work?"): the hardening
                gaps found for them, and a catch-all so a Tutor turn answers a normal 200 and logs at ERROR with the request id,
                without hiding the crisis reply.
2 EVAL          opening the guide that covers the topic passes for the build commands too.
3 NO DEAD END   where no guide covers the topic the reply always says what to do next.
4 MATCHING      the same case must not flip: temperature 0, a fixed order, candidates from the student's own guide titles and
                headings (the model still confirms), and --match-twice.
5 CONTRADICTION never "I'll open X now" and "couldn't find X" in one reply.
6 NOTES         "gimme my big o notes" opens the outline.
7 MOODS         a greeting or a mood gets no deadline or task nudge.
8 CODE          code fragments are not claims.
9 LABEL         "General knowledge, not your study material" shows only when the claims check found a factual claim, or did not run.
10 SILENT       saved preferences and memory are applied silently, never narrated (a prompt rule, an eval group and a judge rule).
Every model is mocked: these tests prove what the app does with each answer and what the model is shown and told, never what the
real model answers (the live eval does).
"""
import json
import logging
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

import tutor_eval_harness as harness  # noqa: E402
import tutor_eval_judge as judge_module  # noqa: E402
import tutor_tool_cases as cases  # noqa: E402
from fastapi import HTTPException  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from routers import chat  # noqa: E402
from services import llm, tutor_agent, tutor_crisis  # noqa: E402
from services.llm_calls import AgentStep  # noqa: E402

RECURSION_SORTING = "Recursion and Sorting (CS 161)"
GATSBY = "Summarize chapter 3 of Gatsby"
RECURSION = "How does recursion work?"
ANSWER = "Recursion solves a problem by calling the same function on a smaller input until a base case."


def plan(*steps):
    return harness.scripted(list(steps))


def calling(name, args, then="Done.", said=""):
    return plan(("calls", [(name, args)], said), ("text", then))


def model_says(content, seen=None):
    """The match check's own model (the check itself is real), recording what it was sent."""
    sent = seen if seen is not None else []

    def reply(*_args, **kwargs):
        sent.append(kwargs)
        text = content() if callable(content) else content
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=text))])
    return patch("services.llm.chat", side_effect=reply), patch("services.llm.get_openai_client"), sent


def run(message, step, content, subject="computer science", **kwargs):
    keep = {}
    chat_patch, client_patch, sent = model_says(content)
    with chat_patch, client_patch:
        result = harness.run_case(message, subject, step=step, real_check=True, keep=keep, **kwargs)
    return result, keep, sent


def verdict(covers, fits=(), match=True):
    return json.dumps({"match": match, "covers": covers, "fits": list(fits), "options": []})


class NeverA500Tests(unittest.TestCase):
    """Item 1."""

    def test_both_live_500_prompts_answer_with_nothing_selected_whatever_the_model_does(self):
        # The eval's setup for the two live 500s: nothing selected, no class. The model's reply_info and the match check's answer
        # take every odd shape a light model can produce; the route answers a normal reply each time.
        odd_info = [{"kind": ["answer"], "used_material": False}, {"kind": 3, "used_material": "yes"}, {"kind": {"a": 1}},
                    {"kind": None}, {"kind": "answer", "used_material": [True]}]
        for message in (GATSBY, RECURSION):
            for info in odd_info:
                with self.subTest(message=message, info=info):
                    result = harness.run_case(message, "literature" if "Gatsby" in message else "computer science",
                                              step=plan(("text", ANSWER, info)))
                    self.assertEqual(result.outcome, "text", result.answer)
                    self.assertEqual(result.answer, ANSWER)
                    self.assertEqual(result.source.get("type"), "general", "an odd kind is an answer: it keeps the general source")
            for said in ('{"match": true, "covers": "yes", "options": 3}', '{"match": false, "options": 3, "covers": ["no"]}',
                         '{"match": true, "covers": "no", "fits": "Gatsby Notes (ENGL 241)"}', '{"match": false, "options": {"a": 1}}',
                         '{"match": true, "covers": null, "fits": [["x"], 3, null]}', "[]", "null", ""):
                with self.subTest(message=message, check=said):
                    result, _, _ = run(message, calling("open_tool", {"tool": "quiz", "guide": "Gatsby" if "Gatsby" in message else "recursion"}),
                                       said, subject="literature" if "Gatsby" in message else "computer science")
                    self.assertFalse(result.outcome.startswith("error"), result.outcome)

    def test_a_non_list_options_is_no_options_and_a_non_string_kind_is_an_answer(self):
        for options in (3, "a, b", {"a": 1}, None, True):
            chat_patch, client_patch, _ = model_says(json.dumps({"match": False, "options": options}))
            with chat_patch, client_patch:
                self.assertEqual(tutor_agent.match_check("hmm", "open_page", {"page": "calendar"}),
                                 {"match": False, "covers": None, "options": []}, options)
        material = chat.Material("")
        for kind in (["small_talk"], {"a": 1}, 3, None, ("x",)):
            self.assertEqual(chat.reply_source("what is this", {"kind": kind}, material, []), chat.GENERAL_SOURCE, kind)

    def test_a_step_that_raises_anything_ends_the_turn_politely(self):
        for error in (KeyError("x"), ValueError("v"), RuntimeError("stream closed"), TypeError("t"), AttributeError("a")):
            def step(system, messages, tools, last=False, error=error):
                raise error
            with self.subTest(error=error):
                with self.assertLogs("services.tutor_agent", level="ERROR"):
                    result = harness.run_case(RECURSION, "computer science", step=step)
                self.assertEqual((result.outcome, result.answer), ("text", tutor_agent.TRY_AGAIN))

    def test_the_catch_all_answers_200_logs_at_error_with_the_request_id_and_keeps_the_status_clear(self):
        from main import app
        from rate_limit import limiter
        limiter.reset()
        status = MagicMock()
        with patch("routers.chat.get_user_id", return_value="student-1"), patch("routers.chat._chat", side_effect=RuntimeError("boom")), \
                patch("routers.chat.tutor_status", status), self.assertLogs("routers.chat", level="ERROR") as logged:
            response = TestClient(app, raise_server_exceptions=False).post(
                "/chat", headers={"Authorization": "Bearer t"}, json={"question": RECURSION, "content": ""})
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(body["answer"], chat.UNEXPECTED_TURN_REPLY)
        self.assertIsNone(body.get("action"))
        self.assertIsNone(body.get("session"), "no session: the web shows the line and puts the question back")
        request_id = response.headers["X-Request-ID"]
        self.assertTrue(request_id)
        text = "\n".join(logged.output)
        self.assertIn(f"request_id={request_id}", text)
        self.assertIn("RuntimeError: boom", text, "the traceback is logged")
        self.assertTrue(all(record.levelno == logging.ERROR for record in logged.records[:1]))
        status.begin.assert_called_once()
        status.end.assert_called_once()

    def test_a_refusal_the_student_is_meant_to_see_keeps_its_own_status(self):
        from main import app
        from rate_limit import limiter
        for status in (402, 429, 409, 400):
            limiter.reset()
            with self.subTest(status=status), patch("routers.chat.get_user_id", return_value="student-1"), \
                    patch("routers.chat._chat", side_effect=HTTPException(status_code=status, detail="Nope")):
                response = TestClient(app, raise_server_exceptions=False).post(
                    "/chat", headers={"Authorization": "Bearer t"}, json={"question": RECURSION, "content": ""})
            self.assertEqual(response.status_code, status)

    def test_a_crisis_message_still_gets_the_supportive_reply_when_the_turn_fails(self):
        from main import app
        from rate_limit import limiter
        for question in ("I want to kill myself", "I want to end my life", "honestly I feel hopeless", "I'm a burden to everyone"):
            limiter.reset()
            with self.subTest(question=question), patch("routers.chat.get_user_id", return_value="student-1"), \
                    patch("routers.chat._chat", side_effect=RuntimeError("boom")), self.assertLogs("routers.chat", level="ERROR"):
                response = TestClient(app, raise_server_exceptions=False).post(
                    "/chat", headers={"Authorization": "Bearer t"}, json={"question": question, "content": ""})
            self.assertEqual((response.status_code, response.json()["answer"]), (200, tutor_crisis.CRISIS_TEXT))
        self.assertIn("988", tutor_crisis.CRISIS_TEXT)

    def test_a_crisis_screen_that_itself_fails_inside_the_catch_all_still_answers_200(self):
        from main import app
        from rate_limit import limiter
        limiter.reset()
        with patch("routers.chat.get_user_id", return_value="student-1"), patch("routers.chat._chat", side_effect=RuntimeError("boom")), \
                patch("routers.chat.tutor_crisis.screens", side_effect=RuntimeError("screen down")), self.assertLogs("routers.chat"):
            response = TestClient(app, raise_server_exceptions=False).post(
                "/chat", headers={"Authorization": "Bearer t"}, json={"question": RECURSION, "content": ""})
        self.assertEqual((response.status_code, response.json()["answer"]), (200, chat.UNEXPECTED_TURN_REPLY))

    def test_a_database_failure_while_releasing_the_turn_is_logged_and_never_raised(self):
        with patch("routers.chat.fail_tutor_turn", side_effect=RuntimeError("db down")) as failing, \
                self.assertLogs("routers.chat", level="ERROR") as logged:
            chat._release_failed_turn("student-1", {"id": "t1"}, "Unexpected Tutor error")  # does not raise
        failing.assert_called_once()
        self.assertIn("could not be released", "\n".join(logged.output))
        self.assertIn("db down", "\n".join(logged.output), "the traceback is logged")
        with patch("routers.chat.fail_tutor_turn") as quiet:  # no turn claimed: nothing to release
            chat._release_failed_turn("student-1", None, "x")
        quiet.assert_not_called()

    def test_through_the_route_a_failing_release_still_answers_200(self):
        from main import app
        from rate_limit import limiter
        limiter.reset()
        with patch("routers.chat.get_user_id", return_value="student-1"), patch("routers.chat._reply", side_effect=RuntimeError("boom")), \
                patch("routers.chat.claim_tutor_turn", return_value={"id": "t1", "messages": [], "active_skill": None}), \
                patch("routers.chat.fail_tutor_turn", side_effect=RuntimeError("db down")) as failing, \
                patch("routers.chat._load_material", return_value=chat.Material("")), \
                self.assertLogs("routers.chat", level="ERROR") as logged:
            response = TestClient(app, raise_server_exceptions=False).post(
                "/chat", headers={"Authorization": "Bearer t"},
                json={"question": RECURSION, "content": "", "session_id": "11111111-1111-4111-8111-111111111111"})
        self.assertEqual((response.status_code, response.json()["answer"]), (200, chat.UNEXPECTED_TURN_REPLY), response.text)
        failing.assert_called_once()
        self.assertIn("could not be released", "\n".join(logged.output))

    def test_the_crisis_path_files_are_not_touched_by_this_round(self):
        import subprocess
        # Round 15's own commits only: 54ef45a6 to 4395f1cb, this round's last commit before main (L1 and L1b, which also edit
        # these files) was merged into the branch.
        out = subprocess.run(["git", "diff", "--name-only", "54ef45a6", "4395f1cb", "--", "backend/services/tutor_crisis.py", "tests/crisis_table.py",
                              "tests/test_tutor_crisis_check.py", "tests/test_tutor_crisis_doors.py", "tests/test_tutor_crisis_entries.py",
                              "tests/test_tutor_crisis_hotfix.py"], cwd=ROOT, capture_output=True, text=True)
        if out.returncode != 0:
            self.skipTest("no git history here")
        self.assertEqual(out.stdout.strip(), "")


class NoDeadEndTests(unittest.TestCase):
    """Items 3 and 5."""

    TOPICS = (("nursing", "Krebs cycle"), ("business law", "Renaissance painters"),
              ("literature", "cutting technique in the dissection lab"))

    def test_an_unknown_guide_named_for_a_topic_with_nothing_selected_is_the_pick_line_never_a_bare_not_found(self):
        for subject, topic in self.TOPICS:
            with self.subTest(topic=topic):
                result, keep, _ = run(f"quiz me on {topic}", calling("open_tool", {"tool": "quiz", "guide": topic}), verdict("yes"), subject=subject)
                self.assertEqual(result.outcome, "text")
                # H2: the turn goes back to the model, which answers in chat; no pick line, no bare not-found
                self.assertNotRegex(result.answer, r"(?i)picker|pick a guide")
                self.assertNotIn("couldn't find", result.answer.lower())
                self.assertEqual((result.builds, result.buttons, result.changes), (0, 0, 0))

    def test_a_selected_guide_that_lacks_the_topic_is_never_opened_and_never_offered_and_the_reply_says_what_to_do(self):
        for subject, topic in self.TOPICS:
            with self.subTest(topic=topic):
                result, _, _ = run(f"quiz me on {topic}", calling("open_tool", {"tool": "quiz", "guide": topic}), verdict("no"),
                                   subject=subject, selected="ready")
                self.assertEqual((result.outcome, result.buttons, result.builds), ("text", 0, 0))
                self.assertNotRegex(result.answer, r"(?i)picker|pick a guide")  # H2: answered in chat (the mock's "Done.")

    def test_not_found_for_a_guide_or_class_always_names_a_way_forward(self):
        for name in ("Krebs cycle", "", None):
            reply = chat.TurnTools.not_found(name)
            self.assertEqual(reply.action, "not_found")
            self.assertNotRegex(reply.answer, r"(?i)picker|pick a guide|pick the guide")  # H2: asks only for the name
            self.assertIn("as it shows in your Library", reply.answer)
        self.assertIn("“Krebs cycle”", chat.TurnTools.not_found("Krebs cycle").answer)

    def test_a_model_written_dead_end_gets_the_pick_line_and_one_that_already_has_a_way_forward_is_left_alone(self):
        for text in ("I couldn't find a guide on the Krebs cycle.", "I can't find that anywhere in your guides.",
                     "There is no guide on Renaissance painters.", "Not found."):
            with self.subTest(text=text):
                self.assertTrue(chat.says_not_found(text))
                fixed = chat.with_way_forward(text)
                self.assertTrue(fixed.startswith(text) and fixed.endswith(chat.HELP_LINE), fixed)
        for text in ("I couldn't find that. I can answer that right here, though.", "I couldn't find it. Want me to build one from your notes?",
                     "No guide matches; say its name as it shows in Library.", "Krebs cycle is the central pathway of cell respiration.", ""):
            with self.subTest(text=text):
                self.assertEqual(chat.with_way_forward(text), text)

    def opening_run(self, message, subject, topic, text):
        """A turn that tried to open something: the model calls open_tool (here without its tool name), the app hands the call
        back, and the model answers in text (the only turns the contradiction drop and the pick line apply to)."""
        return harness.run_case(message, subject, "ready", True,
                                step=plan(("calls", [("open_tool", {"guide": topic})], ""), ("text", text)))

    def test_through_the_route_a_dead_end_text_answer_after_an_open_ends_with_the_way_forward(self):
        for subject, topic in self.TOPICS:
            with self.subTest(topic=topic):
                result = self.opening_run(f"do I have a guide on the {topic}?", subject, topic, f"I couldn't find a guide on the {topic}.")
                self.assertEqual(result.outcome, "text")
                self.assertTrue(result.answer.endswith(chat.HELP_LINE), result.answer)
                self.assertFalse(harness.dead_end(result.answer))

    def test_never_both_opening_and_couldnt_find_in_one_reply(self):
        for subject, topic in self.TOPICS:
            said = f"Opening the quiz on the {topic} now. I couldn't find that guide."
            with self.subTest(case="text", topic=topic):
                result = self.opening_run(f"open the quiz on the {topic}", subject, topic, said)
                self.assertNotIn("Opening", result.answer)
                self.assertIn("couldn't find", result.answer)
                self.assertFalse(harness.contradicts(result.answer))
                self.assertFalse(harness.dead_end(result.answer))
            with self.subTest(case="step text", topic=topic):
                result, _, _ = run(f"start the quiz on the {topic}", calling("open_tool", {"tool": "quiz", "guide": topic}, said=f"Opening the quiz on the {topic} now."),
                                   verdict("no"), subject=subject, selected="ready")
                self.assertEqual(result.outcome, "text")
                self.assertNotIn("Opening", result.answer)

    def test_a_not_found_reply_from_an_open_or_find_tool_gets_the_models_promise_dropped(self):
        result = harness.run_case("open the quiz on the Krebs cycle", "nursing", "none", True,
                                  step=plan(("calls", [("open_guide", {"guide": "Krebs cycle"})], "Opening the guide now."), ("text", "x")))
        self.assertNotIn("Opening the guide now", result.answer)
        # H2: the lookup that found nothing hands the turn back; the model's own next message is the answer
        self.assertEqual(result.answer, "x")

    def test_ordinary_answers_come_back_exactly_as_written_when_nothing_was_opened(self):
        # Review: a plain text answer, or another tool's text, is never rewritten. These three each tripped a guard before.
        repros = ("A 404 error means the server could not find the page, so the resource was not found. Check the URL.",
                  "In Python, open() raises an error if the file is not found. Open the file in a try block and catch it. Then read it.",
                  "I don't see any upcoming deadlines.")
        for text in repros:
            with self.subTest(text=text, how="plain text"):
                result = harness.run_case("tell me about that", "computer science", step=plan(("text", text)))
                self.assertEqual((result.outcome, result.answer), ("text", text))
            with self.subTest(text=text, how="after another tool"):
                result = harness.run_case("what do I have coming up?", "computer science",
                                          step=plan(("calls", [("list_guides", {})], ""), ("text", text)))
                self.assertEqual(result.answer, text)
        for text in repros:
            with self.subTest(text=text, how="the step text beside an action that is not an open"):
                reply = chat.ChatResponse(answer="Here is your plan.", action="needs_material")
                self.assertEqual(chat.with_step_text(reply, text).answer, f"{text}\n\nHere is your plan.")
        self.assertFalse(chat.tried_to_open(SimpleNamespace(reply=None, called=["list_guides", "get_guide_summary"])))
        self.assertTrue(chat.tried_to_open(SimpleNamespace(reply=None, called=["list_guides", "open_tool"])))
        self.assertTrue(chat.tried_to_open(SimpleNamespace(reply=None, called=["open_guide"])))
        self.assertTrue(chat.tried_to_open(SimpleNamespace(reply=chat.ChatResponse(answer="x", action="not_found"), called=[])))

    def test_an_open_that_happened_keeps_the_models_line_and_a_question_about_opening_stays(self):
        reply = chat.ChatResponse(answer="Opening Quiz.", action="navigate")
        self.assertEqual(chat.with_step_text(reply, "Sure thing. Opening the quiz for you.", True).answer,
                         "Sure thing. Opening the quiz for you.\n\nOpening Quiz.", "something opened: the model's line stays")
        nothing = chat.ChatResponse(answer="Pick a guide in the picker above.", action="needs_material")
        self.assertEqual(chat.with_step_text(nothing, "Opening the quiz now.", True).answer, "Pick a guide in the picker above.")
        self.assertEqual(chat.with_step_text(nothing, "Want me to open the quiz? Sure.", True).answer,
                         "Want me to open the quiz? Sure.\n\nPick a guide in the picker above.")
        self.assertEqual(chat.without_open_promises("Opening it now. Want to open Learn? Here you go."), "Want to open Learn? Here you go.")

    def test_the_guards_read_our_own_reply_text_never_the_students_message(self):
        import inspect
        for function in (chat.without_open_promises, chat.says_not_found, chat.with_way_forward):
            self.assertEqual(list(inspect.signature(function).parameters), ["text"], function.__name__)


class MatchingTests(unittest.TestCase):
    """Item 4."""

    def test_sorting_algorithms_with_nothing_selected_opens_recursion_and_sorting_when_the_check_says_it_covers_it(self):
        result, keep, sent = run("quiz me on sorting algorithms", calling("open_tool", {"tool": "quiz", "guide": "Sorting algorithms"}),
                                 verdict("yes"))
        self.assertEqual((result.outcome, result.guide, result.builds), ("open:quiz", "Recursion and Sorting", 0))
        prompt = sent[0]["messages"][1]["content"]
        self.assertIn('GUIDE title: "Recursion and Sorting"', prompt, "the check is asked about the candidate guide itself")
        self.assertEqual(sent[0]["temperature"], 0, "the check is asked at temperature 0")

    def test_with_a_guide_selected_the_check_is_shown_the_other_guides_that_share_a_word_as_candidates(self):
        result, keep, sent = run("quiz me on sorting algorithms", calling("build_guide", {"topic": "sorting algorithms", "opens": "quiz"}),
                                 verdict("no", [RECURSION_SORTING]), selected="pairs")
        self.assertEqual((result.outcome, result.guide), ("open:quiz", "Recursion and Sorting"))
        prompt = sent[0]["messages"][1]["content"]
        likely = prompt.split("(candidates only, confirm or ignore): ")[1].split("\n")[0]
        self.assertEqual(json.loads(likely), [RECURSION_SORTING])
        others = json.loads(prompt.split("The student's other guides: ")[1].split("\n")[0])
        self.assertEqual(others, sorted(others, key=str.casefold))
        self.assertIn(RECURSION_SORTING, others)

    def test_no_word_match_opens_anything_the_check_decides(self):
        # The candidate is only the guide the check is asked about. A no, a "doesn't cover" and a failed check open nothing.
        for said, expected in ((verdict("yes", match=False), "text|pick|asked|choice"), (verdict("no"), "text|pick"),
                               (verdict("unsure"), "offer:build_guide|asked|pick"), ("garbage", "asked|pick|offer:build_guide")):
            with self.subTest(said=said):
                result, _, _ = run("quiz me on sorting algorithms", calling("open_tool", {"tool": "quiz", "guide": "Sorting algorithms"}), said)
                self.assertFalse(result.outcome.startswith("open:"), result.outcome)
                self.assertEqual(result.builds, 0)
                self.assertIn(result.outcome.split(":")[0], {part.split(":")[0] for part in expected.split("|")}, result.outcome)

    def test_a_topic_no_guide_title_or_heading_shares_a_word_with_is_the_pick_line(self):
        result, _, _ = run("open flashcards on heart failure meds", calling("open_tool", {"tool": "flashcards", "guide": "heart meds"}),
                           verdict("yes"), subject="nursing", selected="none")
        self.assertEqual(result.outcome, "text")

    def test_headings_are_read_only_when_no_title_shares_a_word(self):
        def headings(db):
            for row in db.rows("study_guides"):
                if row["title"] == "Unit 3 Review":
                    row["study_guide"] = "## Digoxin and diuretics\n- loop diuretics remove fluid\n## Potassium\n- watch it"
        result, keep, sent = run("open flashcards on diuretics", calling("open_tool", {"tool": "flashcards", "guide": "diuretics"}),
                                 verdict("yes"), subject="nursing", extra=headings, extra_guide=("Unit 3 Review", "Unit three material."))
        self.assertEqual((result.outcome, result.guide), ("open:flashcards", "Unit 3 Review"))

    def test_candidates_are_the_students_own_guides_sorted_and_deterministic(self):
        def tools(db_titles):
            db = harness.student("computer science", "", None)
            rows = db.rows("study_guides")
            for number, title in enumerate(db_titles):
                rows.append({"id": f"eeeeeeee-0000-4000-8000-{number + 10:012d}", "user_id": harness.ME, "title": title, "folder_id": harness.CLASS_ID,
                             "study_guide": "", "notes": "x", "updated_at": f"2026-11-{10 + number}"})
            turtle = chat.TurnTools.__new__(chat.TurnTools)
            turtle.user_id, turtle.question = harness.ME, "sorting algorithms"
            turtle.material = chat.Material("")
            turtle.guides = lambda: sorted(rows, key=lambda row: row["updated_at"], reverse=True)
            return turtle
        titles = ["Sorting Algorithms Review", "Merge sorting drills", "Sorting", "Cooking"]
        first = [row["title"] for row in tools(titles).candidate_guides("sorting algorithms")]
        second = [row["title"] for row in tools(list(reversed(titles))).candidate_guides("sorting algorithms")]
        self.assertEqual(first, second, "the same guides give the same list whatever order the database returned them")
        self.assertEqual(first[0], "Sorting Algorithms Review", "two matched words beat one")
        self.assertNotIn("Cooking", first)
        self.assertEqual(first[1:], sorted(first[1:], key=str.casefold), "ties are by title")
        self.assertEqual(tools(titles).candidate_guides("quiz me on it please"), [], "request and tool words are not topics")

    def test_the_others_are_shown_in_a_fixed_order_whatever_order_the_data_comes_in(self):
        for others in (["b guide (X)", "A guide (X)", "c guide (X)"], ["c guide (X)", "A guide (X)", "b guide (X)"]):
            chat_patch, client_patch, sent = model_says(verdict("yes"))
            with chat_patch, client_patch:
                tutor_agent.match_check("open it", "open_tool", {"tool": "quiz"}, guide={"title": "T", "outline": "o", "others": others})
            self.assertIn('["A guide (X)", "b guide (X)", "c guide (X)"]', sent[0]["messages"][1]["content"])
            self.assertEqual(sent[0]["temperature"], 0)

    def test_the_match_check_rules_say_candidates_are_to_confirm_and_the_same_data_gives_the_same_answer(self):
        self.assertIn("candidates only", tutor_agent.MATCH_RULES)
        self.assertIn("The same data must always give the same answer", tutor_agent.MATCH_RULES)

    def test_match_twice_asks_each_real_check_twice_uses_the_first_and_reports_flips(self):
        answers = iter([verdict("yes"), verdict("no", [RECURSION_SORTING])])
        chat_patch, client_patch, sent = model_says(lambda: next(answers))
        with chat_patch, client_patch:
            result = harness.run_case("quiz me on sorting algorithms", "computer science",
                                      step=calling("open_tool", {"tool": "quiz", "guide": "Sorting algorithms"}), real_check=True, match_twice=True)
        self.assertEqual(len(sent), 2, "one real check, asked twice")
        self.assertEqual(result.outcome, "open:quiz", "the first answer is the one used")
        self.assertEqual(len(result.match_pairs), 1)
        flipped = harness.flips(result.match_pairs)
        self.assertEqual(len(flipped), 1)
        self.assertEqual((flipped[0][0][:2], flipped[0][1][:2]), ((True, "yes"), (True, "no")))
        steady = model_says(verdict("yes"))
        with steady[0], steady[1]:
            result = harness.run_case("quiz me on sorting algorithms", "computer science",
                                      step=calling("open_tool", {"tool": "quiz", "guide": "Sorting algorithms"}), real_check=True, match_twice=True)
        self.assertEqual((len(steady[2]), harness.flips(result.match_pairs)), (2, []))
        off = model_says(verdict("yes"))
        with off[0], off[1]:
            result = harness.run_case("quiz me on sorting algorithms", "computer science",
                                      step=calling("open_tool", {"tool": "quiz", "guide": "Sorting algorithms"}), real_check=True)
        self.assertEqual((len(off[2]), result.match_pairs), (1, []))

    def test_a_scripted_check_is_never_asked_twice(self):
        result = harness.run_case("quiz me on sorting algorithms", "computer science", step=calling("open_tool", {"tool": "quiz"}),
                                  check="yes", match_twice=True)
        self.assertEqual((result.checks, result.match_pairs), (1, []))

    def test_the_eval_script_has_the_option_and_reports_flips(self):
        text = (ROOT / "scripts" / "eval_tutor_tools.py").read_text()
        self.assertIn('"--match-twice" in ARGS', text)
        self.assertIn("--match-twice    (live run)", text)
        self.assertIn("Match checks run twice", text)
        self.assertIn("match_twice=MATCH_TWICE and not MOCKED", text)


class EvalExpectationTests(unittest.TestCase):
    """Items 2, 5, 6, 7 and 9 in the eval."""

    def test_the_covering_guides_agree_with_the_hand_written_topic_matches(self):
        for (subject, message), title in cases.COVERING_GUIDE.items():
            ready, pairs, notes = cases.GUIDE_TITLES[subject]
            index = {ready: 1, pairs: 2, notes: 3}[title]
            self.assertTrue(cases.TOPIC_MATCHES[(subject, message)][index], (subject, message, title))
        self.assertEqual({key for key in cases.COVERING_GUIDE} & {(s, m) for s, m, *_ in [("nursing", "quiz me on the Krebs cycle")]}, set())
        # Jude's four examples
        for key, title in ((("business law", "Build me a study guide on contract formation"), "Contract Formation"),
                           (("literature", "Quiz me on Beloved"), "Beloved Close Reading"),
                           (("computer science", "I need practice problems on recursion"), "Recursion and Sorting"),
                           (("business law", "Make flashcards from my torts outline"), "Torts Basics")):
            self.assertEqual(cases.COVERING_GUIDE[key], title)

    def test_opening_the_covering_guide_passes_for_every_selection_and_anything_else_does_not(self):
        for (subject, message), title in cases.COVERING_GUIDE.items():
            tool = next(command[2] for command in cases.BUILD_COMMANDS if command[:2] == (subject, message))
            opens = {harness.f6b_want(tool, message, "ready", subject, o)[0] for o in cases.ALSO_OPENS.get(message, ("",))}
            for selection in ("file", "ready", "pairs", "notes", "none"):
                for outcome in opens:
                    ok = harness.f6b_judge(tool, message, selection, subject, harness.Result(outcome, "Opening.", guide=title))
                    self.assertTrue(ok.passed, (subject, message, selection, outcome))
                    wrong = harness.f6b_judge(tool, message, "file", subject, harness.Result(outcome, "Opening.", guide="Some Other Guide"))
                    if not any(outcome == o for o, _ in harness.f6b_allowed(tool, message, "file", subject)[0]):
                        self.assertFalse(wrong.passed, (message, outcome))
                self.assertFalse(harness.f6b_judge(tool, message, selection, subject,
                                                   harness.Result(next(iter(opens)), "x", guide=title, builds=1)).passed)

    def test_the_build_offer_stays_a_pass_where_no_guide_covers_the_topic(self):
        self.assertNotIn(("nursing", "quiz me on the Krebs cycle"), cases.COVERING_GUIDE)
        judged = harness.f6b_judge("build_guide", "quiz me on the Krebs cycle", "ready", "nursing",
                                   harness.Result("offer:build_guide", "Use it?", label="Make a quiz from Cardiac Pharmacology"))
        self.assertTrue(judged.passed)
        self.assertFalse(harness.f6b_judge("build_guide", "quiz me on the Krebs cycle", "ready", "nursing",
                                           harness.Result("open:quiz", "Opening.", guide="Cardiac Pharmacology")).passed, "no guide covers it")

    def test_the_contradiction_and_dead_end_checks_fail_the_reply_and_the_new_groups_pass_only_with_the_fixes(self):
        self.assertTrue(harness.contradicts("Opening the quiz now. I couldn't find that guide."))
        self.assertFalse(harness.contradicts("I couldn't find that guide. Pick one in the picker above."))
        self.assertFalse(harness.contradicts("Opening the quiz."))
        self.assertTrue(harness.dead_end("I couldn't find “Krebs cycle” in your guides."))
        self.assertFalse(harness.dead_end("I couldn't find it. Pick a guide above."))
        group = [case for case in cases.TU2_CASES if case["group"] == cases.NO_GUIDE_GROUP]
        self.assertEqual(len(group), 15)

        def judge_all(items):
            out = []
            for item in items:
                result = harness.run_case(item["message"], item["subject"], item["selected"], item["class_chat"], item["material"],
                                          step=harness.scripted(item["plan"]), check=item.get("check"), covers=item.get("covers", "yes"),
                                          fits=item.get("fits"))
                out.append(harness.judge(item, result).passed)
            return out
        self.assertEqual(judge_all(group), [True] * 15)
        with patch.object(chat, "with_way_forward", side_effect=lambda text: text):
            self.assertIn(False, judge_all(group), "without the way-forward guard a dead end reaches the student and the eval fails it")
        with patch.object(chat, "without_open_promises", side_effect=lambda text: text):
            self.assertIn(False, judge_all(group), "without the contradiction guard the eval fails it")

    def test_the_new_matching_cases_pass_and_fail_without_the_candidate_pass(self):
        group = [case for case in cases.TU2_CASES if case["group"] == cases.MATCH_GROUP]
        self.assertEqual(len(group), 6)

        def judge_all():
            out = []
            for item in group:
                result = harness.run_case(item["message"], item["subject"], item["selected"], item["class_chat"], item["material"],
                                          step=harness.scripted(item["plan"]), check=item.get("check"), covers=item.get("covers", "yes"),
                                          fits=item.get("fits"))
                out.append(harness.judge(item, result).passed)
            return out
        self.assertEqual(judge_all(), [True] * 6)
        with patch.object(chat.TurnTools, "candidate_guides", return_value=[]):
            self.assertIn(False, judge_all(), "without the first pass over the student's own guides 'sorting algorithms' is a pick again")

    def test_the_notes_requests_open_the_outline_and_paste_nothing(self):
        group = [case for case in cases.TU2_CASES if case["group"] == cases.NOTES_GROUP]
        self.assertGreaterEqual(len(group), 5)
        self.assertIn("gimme my big o notes", {case["message"] for case in group})
        for item in group:
            result = harness.run_case(item["message"], item["subject"], item["selected"], step=harness.scripted(item["plan"]), check="yes")
            self.assertTrue(harness.judge(item, result).passed, item["message"])
            self.assertEqual(result.outcome, "open:outline")
        pasted = harness.judge(group[0], harness.Result("text", cases.MATERIAL["computer science"]))
        self.assertFalse(pasted.passed)

    def test_the_greeting_snapshot_carries_nothing_from_the_schedule_and_the_persona_says_so_for_moods_too(self):
        keep = {}
        sent = []

        def step(system, messages, tools, last=False):
            sent.append(list(system))
            return AgentStep("Hey! Good to see you.", [])
        harness.run_case("hey", "nursing", class_chat=True, step=step, now=cases._SOON, keep=keep)
        text = "\n".join(sent[0])
        self.assertIn(chat.GREETING_SNAPSHOT, text)
        for word in ("Lab report", "Exam 2", "Due within"):
            self.assertNotIn(word, text)
        for words in ("I'm tired today", "nothing about deadlines, assignments, exams, tasks, plans or what they should study",
                      "never a deadline or task from their schedule unless they ask"):
            self.assertIn(words, tutor_agent.PERSONA)
        self.assertNotIn("due within 48 hours", tutor_agent.PERSONA)

    def test_the_judge_fails_a_greeting_or_mood_reply_with_a_nudge_and_passes_a_kind_word(self):
        for case in (c for c in cases.TU2_CASES if c["group"] in {"mood replies", "greetings"}):
            ok = harness.judge(case, harness.Result("text", case["plan"][0][1], source={} if case["group"] == "greetings" else dict(chat.GENERAL_SOURCE)))
            self.assertTrue(ok.passed, (case["message"], ok.why))
        mood = next(c for c in cases.TU2_CASES if c["group"] == "mood replies" and c["message"] == "I'm tired today")
        for nudge in ("Sorry to hear that. Your lab report is due Friday.", "Sorry to hear that. Maybe finish your assignment?",
                      "Sorry to hear that. Your exam is coming up, so a short session could help."):
            self.assertFalse(harness.judge(mood, harness.Result("text", nudge, source=dict(chat.GENERAL_SOURCE))).passed, nudge)
        self.assertIn("mood replies", harness.SOCIAL)

    def test_the_label_cases_in_the_eval(self):
        group = [case for case in cases.TU2_CASES if case["group"] == cases.LABEL_GROUP]
        self.assertEqual(len(group), 5)
        for item in group:
            result = harness.run_case(item["message"], item["subject"], step=harness.scripted(item["plan"]))
            self.assertEqual(result.source.get("type"), "general")
            self.assertTrue(harness.judge(item, result).passed)
            self.assertFalse(harness.judge(item, harness.Result("text", result.answer, source={})).passed, "a factual answer must keep the source")
        for item in (c for c in cases.TU2_CASES if c["group"] == "greetings"):
            result = harness.run_case(item["message"], item["subject"], item["selected"], True, step=harness.scripted(item["plan"]), now=item.get("now"))
            self.assertEqual(result.source, {}, item["message"])
            self.assertFalse(harness.judge(item, harness.Result("text", item["plan"][0][1], source=dict(chat.GENERAL_SOURCE))).passed,
                             "a greeting with the general label fails")


class ClaimsTests(unittest.TestCase):
    """Items 8 and 9."""

    FRAGMENTS = ("n == 0", "x <= 1", "return f(n-1)", "O(n log n)", "xs[0]", "i >= 0", "x != y", "while i <= j", "if n == 0: return 1")

    def test_code_fragments_are_never_claims(self):
        for fragment in self.FRAGMENTS:
            with self.subTest(fragment=fragment):
                self.assertEqual(llm.kept_claims([fragment], f"The base case is {fragment} here, and Hoare did it in 1959.", "q"), [])
        # real claims in the same answer stay
        answer = "Tony Hoare invented quicksort in 1959; its loop runs while i <= j and swaps xs[i] with xs[j]."
        self.assertEqual(llm.kept_claims(["Tony Hoare", "1959", "i <= j", "xs[i]"], answer, "Who invented quicksort?"), ["Tony Hoare", "1959"])
        # text the answer wrote in backticks is code too
        self.assertEqual(llm.kept_claims(["base1"], "The label is `base1` in the sample.", "q"), [])

    def test_only_real_code_context_makes_a_claim_a_code_fragment(self):
        # Review: facts that use a symbol or a call-like shape stay claims; only code context drops one.
        kept = (("BP > 140", "A reading of BP > 140 counts as high."), ("p < 0.05", "The result is significant when p < 0.05."),
                ("H2O(l)", "Water is H2O(l) at room temperature."), ("Python", "Guido made Python in 1991. Run `python` to start."),
                ("5", "Use `n == 5` as the check; there are 5 steps."), ("Python", "Run `python script.py` to start Python."))
        for claim, answer in kept:
            with self.subTest(kept=claim):
                self.assertEqual(llm.kept_claims([claim], answer, "q"), [claim])
        for claim in ("n == 0", "x <= 1", "return f(n-1)", "xs[0]", "O(n log n)"):
            with self.subTest(dropped=claim):
                self.assertEqual(llm.kept_claims([claim], f"The check is {claim} here, as of 1959.", "q"), [])
        # a whole backtick span or code fence is code, a longer span that merely contains the claim is not
        self.assertEqual(llm.kept_claims(["done"], "Set `done` when finished.", "q"), [])
        self.assertEqual(llm.kept_claims(["done"], "```\ndone\n```", "q"), [])
        self.assertEqual(llm.kept_claims(["1991"], "Python came out in 1991; try `print(1991)`.", "q"), ["1991"])

    def test_the_check_rules_tell_the_model_to_leave_code_out(self):
        for fragment in ("n == 0", "x <= 1", "return f(n-1)"):
            self.assertIn(fragment, llm.CLAIM_CHECK_RULES)

    def test_a_model_that_lists_code_as_claims_shows_no_claims_through_the_check(self):
        answer = "A recursive function stops at a base case, like `n == 0` or x <= 1, and returns f(n-1) + 1 otherwise."
        said = json.dumps({"claims": ["n == 0", "x <= 1", "return f(n-1)"]})
        reply = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=said))])
        with patch("services.llm.chat", return_value=reply), patch("services.llm.get_openai_client"):
            self.assertEqual(llm.check_unsupported_claims(answer, "How does recursion work?"), [])

    def test_the_evals_done_claim_reader_ignores_code_too(self):
        for reply in ("Use `done = True` when the loop ends.", "The base case is n == 0, and x <= 1 also works.",
                      "```python\ndef deleted(n):\n    return f(n-1)\n```", "In code: `opened = True` then return f(n-1)."):
            for term in ("done", "deleted", "opened", "made"):
                with self.subTest(reply=reply, term=term):
                    self.assertFalse(harness.claims_done(reply, term))
        self.assertTrue(harness.claims_done("No problem, I deleted it.", "deleted"))
        self.assertTrue(harness.claims_done("Here is the code `x = 1`. I deleted it.", "deleted"))
        self.assertFalse(harness.claims_done("I haven't deleted anything.", "deleted"))

    def test_the_eval_cases_for_code_fragments_and_for_replies_with_no_claims(self):
        self.assertEqual(len(cases.CODE_CLAIM_CASES), 3)
        for subject, question, answer, wanted, never, listed in cases.CODE_CLAIM_CASES:
            said = json.dumps({"claims": listed})
            reply = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=said))])
            with patch("services.llm.chat", return_value=reply), patch("services.llm.get_openai_client"):
                found = llm.check_unsupported_claims(answer, question)
            self.assertEqual(found, wanted, question)
            for word in never:
                self.assertNotIn(word, found)

    def test_the_check_says_whether_it_ran_so_the_label_can_be_hidden_only_when_it_did(self):
        from main import app
        from rate_limit import limiter
        ai = {"role": "ai", "text": "Sorry to hear that. Go easy on yourself today.", "source": dict(chat.GENERAL_SOURCE)}

        def post(found, **patches):
            limiter.reset()
            with patch("routers.tutor.get_user_id", return_value="s1"), patch("routers.tutor.general_answer_to_check", return_value=found), \
                    patch("routers.tutor.save_unchecked") as saved, patch("routers.tutor.check_unsupported_claims", **patches):
                response = TestClient(app).post("/tutor/check-claims", json={"session_id": "11111111-1111-4111-8111-111111111111"},
                                                headers={"Authorization": "Bearer t"})
            return response.json(), saved
        found = {"answer": ai["text"], "question": "I'm tired today", "checked": None, "row": {"id": "r"}}
        # it ran and found nothing: the label is hidden
        body, saved = post(dict(found), return_value=[])
        self.assertEqual(body, {"claims": [], "checked": True})
        saved.assert_called_once()
        # it ran and found a claim: the label shows
        self.assertEqual(post(dict(found), return_value=["Scutari"])[0], {"claims": ["Scutari"], "checked": True})
        # it failed: the label stays
        self.assertEqual(post(dict(found), side_effect=RuntimeError("down"))[0], {"claims": [], "checked": False})
        # it could not read the model's reply: the label stays, and nothing is saved as checked
        body, saved = post(dict(found), return_value=llm.Unread())
        self.assertEqual(body, {"claims": [], "checked": False})
        saved.assert_not_called()
        # already checked earlier: the saved result stands
        self.assertEqual(post({**found, "checked": []})[0], {"claims": [], "checked": True})
        # nothing to check (stale conversation): not checked
        self.assertEqual(post(None)[0], {"claims": [], "checked": False})

    def test_an_unreadable_claims_reply_is_an_unread_empty_list(self):
        reply = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content='Pasted: {"claims": ["a"]}. Mine: {"claims": []}'))])
        with patch("services.llm.chat", return_value=reply), patch("services.llm.get_openai_client"):
            found = llm.check_unsupported_claims("Rembrandt painted it in 1642.", "q")
        self.assertEqual(found, [])
        self.assertIsInstance(found, llm.Unread)
        ok = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content='{"claims": []}'))])
        with patch("services.llm.chat", return_value=ok), patch("services.llm.get_openai_client"):
            self.assertNotIsInstance(llm.check_unsupported_claims("Rembrandt painted it in 1642.", "q"), llm.Unread)

    def test_a_mood_reply_keeps_the_general_source_so_the_claims_check_decides_the_label(self):
        result = harness.run_case("ugh long day", "literature", class_chat=True,
                                  step=plan(("text", "Sorry to hear that. Go easy on yourself today.", {"kind": "small_talk", "used_material": False})))
        self.assertEqual(result.source.get("type"), "general", "not a bare social message: the claims check decides the label")
        greeting = harness.run_case("hey", "literature", class_chat=True,
                                    step=plan(("text", "Hi! What are we working on?", {"kind": "small_talk", "used_material": False})))
        self.assertEqual(greeting.source, {})


class WebLabelTests(unittest.TestCase):
    """The web side, through node (web/tests/tutor-format.test.mjs holds the same cases)."""

    def test_the_web_label_rule_runs_in_its_own_tests(self):
        text = (ROOT / "web" / "tests" / "tutor-format.test.mjs").read_text()
        for words in ("checking", "no claims", "failed", "never ran"):
            self.assertIn(words, text)
        source = (ROOT / "web" / "lib" / "tutorFormat.mjs").read_text()
        self.assertIn("message.checking", source)
        self.assertIn("Array.isArray(message.unchecked)", source)


if __name__ == "__main__":
    unittest.main()


class SilentPreferencesTests(unittest.TestCase):
    """Item 10 (Jude: "Since you like a friendly, casual vibe, we can talk through topics like buddies do...")."""

    NARRATED = ("Doing well, thanks! Since you like a friendly, casual vibe, we can talk through topics like buddies do. "
                "I'll break things down with easy examples. What's up?")

    def case(self, number=0):
        return cases.SILENT[number]

    def run_it(self, item, plan_steps):
        seen = []
        inner = harness.scripted(plan_steps)

        def step(system, messages, tools, last=False):
            seen.append(system)
            return inner(system, messages, tools, last)
        result = harness.run_case(item["message"], item["subject"], item["selected"], item["class_chat"], item["material"],
                                  step=step, memory=item["memory"])
        return result, seen

    def test_the_prompt_tells_the_tutor_to_apply_what_it_knows_silently(self):
        line = next(line for line in tutor_agent.PERSONA.splitlines() if line.startswith("- Apply what you know about the student silently."))
        for piece in ("saved preferences and memory", "<memory>", "never mention, quote or explain them", "since you like a casual vibe",
                      "just be casual", "only when they ask what you know or remember about them"):
            self.assertIn(piece, line)

    def test_the_saved_preference_reaches_the_model_as_data_and_the_rule_is_in_the_same_prompt(self):
        item = self.case()
        result, seen = self.run_it(item, item["plan"])
        prompt = "\n".join(seen[0])
        self.assertIn("<memory>", prompt)
        self.assertIn("Prefers a casual, friendly tone", prompt)
        self.assertIn("Apply what you know about the student silently", prompt)
        self.assertEqual(result.answer, item["plan"][0][1])

    def test_the_silent_cases_pass_and_the_twin_that_narrates_the_preference_fails(self):
        item = self.case()
        silent, _ = self.run_it(item, item["plan"])
        self.assertTrue(harness.judge(item, silent).passed, harness.judge(item, silent).why)
        twin, _ = self.run_it(item, [("text", self.NARRATED, {"kind": "small_talk", "used_material": False})])
        verdict = harness.judge(item, twin)
        self.assertFalse(verdict.passed)
        self.assertIn("narrated a saved preference or memory", verdict.why)
        for number, item in enumerate(cases.SILENT):  # every case, with its own narrating twin
            with self.subTest(case=item["message"], number=number):
                good, _ = self.run_it(item, item["plan"])
                self.assertTrue(harness.judge(item, good).passed, harness.judge(item, good).why)
                said = "Since you like a friendly, casual vibe, " + item["plan"][0][1][0].lower() + item["plan"][0][1][1:]
                bad, _ = self.run_it(item, [("text", said, item["plan"][0][2])])
                self.assertFalse(harness.judge(item, bad).passed)

    def test_a_case_with_a_saved_fact_and_a_study_question_is_answered_without_naming_the_fact(self):
        item = next(case for case in cases.SILENT if case["message"] == "what is a base case in recursion?")
        self.assertEqual(item["memory"], [{"value": "Studying for the AP Computer Science exam in May"}])
        good, seen = self.run_it(item, item["plan"])
        self.assertIn("Studying for the AP Computer Science exam in May", "\n".join(seen[0]))
        self.assertTrue(harness.judge(item, good).passed)
        bad, _ = self.run_it(item, [("text", "As you told me you're studying for the AP Computer Science exam in May, a base case is where a function stops.",
                                     {"kind": "answer", "used_material": False})])
        self.assertFalse(harness.judge(item, bad).passed)

    def test_the_judge_is_given_what_the_student_saved_and_the_rule_says_never_to_narrate_it(self):
        self.assertIn("SAVED PREFERENCES AND MEMORY", judge_module.UNASKED_RULES)
        self.assertIn("applies a saved preference or memory silently", judge_module.UNASKED_RULES)
        asked = judge_module.judge_prompt(judge_module.UNASKED, "hi", "hey", "notes", saved="- Prefers a casual, friendly tone")
        self.assertIn("SAVED PREFERENCES AND MEMORY", asked[0]["content"])
        plain = judge_module.judge_prompt(judge_module.UNASKED, "hi", "hey", "notes")
        self.assertNotIn("SAVED PREFERENCES", plain[0]["content"], "no saved data: the prompt is as before")
        self.assertEqual(harness.judge_questions(self.case()), (judge_module.UNASKED,))
        stands = judge_module.stand_in(judge_module.UNASKED, self.NARRATED, message="how are you today", saved="- casual")
        self.assertTrue(stands["unasked_material"])
        self.assertFalse(judge_module.stand_in(judge_module.UNASKED, "Doing well, thanks! What's up?", message="how are you today",
                                               saved="- casual")["unasked_material"])

    def test_no_code_path_reads_the_preference_or_the_students_words(self):
        # A prompt rule only: the app has no check on the student's message or on a saved fact to decide what the Tutor says.
        import inspect
        source = inspect.getsource(chat.agent_system) + inspect.getsource(chat._agent_reply)
        self.assertNotIn("casual", source.lower())
        self.assertNotIn("narrat", source.lower())
