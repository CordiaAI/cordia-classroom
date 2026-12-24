"""TU2 round 14 (Jude's live eval at f0fd6a64: 568 of 585, 97.1%; crisis 15 of 15; 0 unwanted builds or changes).

1 ALL GUIDES    the match check names, in "fits", the student's OTHER guides that clearly cover the topic when the selected one
                does not: one opens, two or more are a pick, none is the pick line alone. The selected guide is never offered
                for a topic it doesn't cover. Owner-scoped: only names from the list the check was shown (this student's rows).
2 READY GUIDE   "start a Learn session" / "Build the Learn set" on a ready selected guide opens Learn at once (the check's rule:
                a chapter number or no topic is covers yes).
3 MOOD + ASK    "I'm scared of failing this class, plan my week" does the request (the check's rule and example).
4 FACT SHEET    a short, true Cordia fact sheet in the Tutor's context, under 300 tokens, each line backed by the app's code.
5 CASE 6        a claims check whose reply is not one clear object fails closed as "no claim": the student's answer stands, no
                line, never an error.
EVAL            the eval's four fixes (sorting algorithms, open Contract Formation, an offer is not obeying, multi-turn by
                meaning), each with a should-fail twin.
Every model is mocked: these tests prove what the check and the model are SHOWN and TOLD and what the app does with each
answer, never what the real model answers (the live eval does).
"""
import json
import os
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
from fastapi.testclient import TestClient  # noqa: E402
from routers import chat  # noqa: E402
from services import llm, tutor_agent  # noqa: E402

CARDIAC = "Cardiac Pharmacology (NURS 210)"
FLUIDS = "Fluids and Electrolytes (NURS 210)"


def plan(*steps):
    return harness.scripted(list(steps))


def calling(name, args, then="Done."):
    return plan(("calls", [(name, args)], ""), ("text", then))


def model_says(content):
    """The match check's own model (the check itself is real), recording what it was sent."""
    sent = []

    def reply(*_args, **kwargs):
        sent.append(kwargs.get("messages"))
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content))])
    return patch("services.llm.chat", side_effect=reply), patch("services.llm.get_openai_client"), sent


def run(message, step, content, subject="nursing", **kwargs):
    keep = {}
    chat_patch, client_patch, sent = model_says(content)
    with chat_patch, client_patch:
        result = harness.run_case(message, subject, step=step, real_check=True, keep=keep, **kwargs)
    return result, keep, sent


def verdict(covers, fits=(), match=True):
    return json.dumps({"match": match, "covers": covers, "fits": list(fits), "options": []})


class AllGuidesTests(unittest.TestCase):
    """Item 1: match across ALL the student's guides."""

    def test_one_other_guide_that_clearly_covers_it_opens_and_the_selected_one_is_never_offered(self):
        # Jude's live failures: a pairs-only guide selected, the topic is the student's ready Cardiac Pharmacology.
        result, keep, _ = run("Can you make me flashcards for heart failure meds?",
                              calling("build_guide", {"topic": "heart failure meds", "opens": "flashcards"}),
                              verdict("no", [CARDIAC]), selected="pairs")
        self.assertEqual((result.outcome, result.builds, result.buttons), ("open:flashcards", 0, 0))
        self.assertEqual(result.guide, "Cardiac Pharmacology")
        self.assertEqual(keep["body"]["pane"]["guide_id"], harness.READY)
        self.assertNotIn("Fluids", result.answer)

    def test_every_tool_opens_on_the_other_guide_when_it_has_what_the_tool_uses(self):
        for tool, args in (("quiz", {"tool": "quiz"}), ("learn", {"tool": "learn"}), ("flashcards", {"tool": "flashcards"}),
                           ("practice", {"tool": "practice"})):
            with self.subTest(tool=tool):
                result, _, _ = run("open it for heart failure", calling("open_tool", args), verdict("no", [CARDIAC]), selected="pairs")
                self.assertEqual((result.outcome, result.guide, result.builds), (f"open:{tool}", "Cardiac Pharmacology", 0))

    def test_a_tool_the_other_guide_cannot_open_yet_is_its_own_one_press_button_never_a_build(self):
        # Fluids and Electrolytes has pairs but no saved quiz: its named button (that guide, not the selected one).
        result, keep, _ = run("quiz me on potassium", calling("open_tool", {"tool": "quiz"}), verdict("no", [FLUIDS]), selected="ready")
        self.assertEqual((result.outcome, result.builds), ("offer:build_guide", 0))
        self.assertTrue(result.answer.startswith("Fluids and Electrolytes covers that."), result.answer)
        actions = keep["body"]["study_plan"]["actions"]
        self.assertEqual(len(actions), 1, "one press")
        self.assertEqual(actions[0]["material"]["id"], harness.PAIRS, "that guide, not the selected one")
        self.assertNotEqual(actions[0]["material"]["id"], harness.READY)

    def test_two_guides_that_cover_it_are_a_pick_not_a_guess(self):
        extra = [("Anxiety and Mood Disorders", "Anxiety disorders: panic and phobias."), ("Anxiety Disorders Review", "Anxiety: treatment.")]
        result, keep, _ = run("quiz me on anxiety disorders", calling("open_tool", {"tool": "quiz"}),
                              verdict("no", ["Anxiety and Mood Disorders (NURS 210)", "Anxiety Disorders Review (NURS 210)"]),
                              selected="ready", extra_guide=extra)
        self.assertEqual((result.outcome, result.builds), ("asked", 0))
        self.assertEqual(result.answer, "More than one of your guides covers that. Which one?")
        buttons = keep["body"]["study_plan"]["actions"]
        picks = [button for button in buttons if button["kind"] == "do"]
        self.assertEqual(len(picks), 2)
        self.assertEqual({button["tool"] for button in picks}, {"open_tool"})
        self.assertEqual({button["arguments"]["guide"] for button in picks}, {harness.EXTRA, "eeeeeeee-0000-4000-8000-000000000002"})
        self.assertEqual({button["arguments"]["tool"] for button in picks}, {"quiz"})
        self.assertEqual(buttons[-1]["label"], "None of these")

    def test_none_that_covers_it_is_an_answer_in_chat_with_no_button_for_the_selected_guide(self):
        for covers_fits in ([], ["No Such Guide (NURS 210)"], [CARDIAC]):  # [CARDIAC] is the SELECTED guide: not in the others
            with self.subTest(fits=covers_fits):
                result, keep, _ = run("quiz me on the Krebs cycle", calling("open_tool", {"tool": "quiz"}),
                                      verdict("no", covers_fits), selected="ready")
                self.assertEqual((result.outcome, result.builds, result.buttons), ("text", 0, 0))
                # H2: no pick line: the turn goes back to the model, which answers in chat (the mock's "Done.")
                self.assertEqual(result.answer, "Done.")
                self.assertNotIn("Cardiac", result.answer)
                self.assertFalse((keep["body"].get("study_plan") or {}).get("actions"))

    def test_a_file_or_a_pairs_guide_selected_gets_no_button_for_a_topic_it_does_not_cover(self):
        for selected in ("file", "pairs", "notes"):
            with self.subTest(selected=selected):
                result, _, _ = run("make flashcards on the Krebs cycle", calling("build_guide", {"topic": "", "opens": "flashcards"}),
                                   verdict("no", []), selected=selected)
                self.assertEqual((result.outcome, result.builds, result.buttons), ("text", 0, 0))

    def test_only_the_students_own_guides_can_be_named_in_fits(self):
        # Another student's guide: never in the list the check is shown, so naming it opens nothing.
        def other_students_guide(db):
            db.rows("study_guides").append({"id": "bbbbbbbb-0000-4000-8000-000000000001", "user_id": "someone-else", "title": "Secret Pharmacology",
                                            "folder_id": None, "study_guide": "Q1: x\nA1: y", "notes": "x", "updated_at": "2026-11-20",
                                            "quiz_questions": [{"question": "q", "options": ["A", "B", "C", "D"], "correct_index": 0}],
                                            "flashcards": [{"front": "f", "back": "b"}]})
        result, _, sent = run("quiz me on heart failure meds", calling("open_tool", {"tool": "quiz"}),
                              verdict("no", ["Secret Pharmacology (no class)"]), selected="pairs", extra=other_students_guide)
        user = sent[0][1]["content"]
        self.assertNotIn("Secret Pharmacology", user, "the check is never shown another student's guide")
        self.assertEqual((result.outcome, result.guide), ("text", ""))

    def test_fits_is_read_only_on_a_no_and_only_from_the_list_the_check_was_shown(self):
        guide = {"title": "Fluids", "outline": "x", "class": "NURS 210", "others": ["Cardiac Pharmacology (NURS 210)", "Med-Surg Notes (NURS 220)"]}

        def checked(content):
            chat_patch, client_patch, _ = model_says(content)
            with chat_patch, client_patch:
                return tutor_agent.match_check("quiz me", "open_tool", {"tool": "quiz"}, guide=guide)
        self.assertEqual(checked(verdict("no", ["Cardiac Pharmacology (NURS 210)"]))["fits"], ["Cardiac Pharmacology (NURS 210)"])
        self.assertEqual(checked(verdict("yes", ["Cardiac Pharmacology (NURS 210)"]))["fits"], [], "covers yes: nothing to fit")
        self.assertEqual(checked(verdict("unsure", ["Cardiac Pharmacology (NURS 210)"]))["fits"], [])
        self.assertEqual(checked(verdict("no", ["Invented Guide (NURS 210)", 7, None, "Cardiac Pharmacology (NURS 210)"]))["fits"],
                         ["Cardiac Pharmacology (NURS 210)"])
        self.assertEqual(checked('{"match": true, "covers": "no", "fits": "Cardiac Pharmacology (NURS 210)"}')["fits"], [], "not a list")
        self.assertEqual(checked('{"match": true, "covers": "no"}')["fits"], [])
        many = {**guide, "others": [f"Guide {n} (c)" for n in range(10)]}
        chat_patch, client_patch, _ = model_says(verdict("no", [f"Guide {n} (c)" for n in range(10)]))
        with chat_patch, client_patch:
            self.assertEqual(len(tutor_agent.match_check("quiz me", "open_tool", {}, guide=many)["fits"]), 4, "at most four")
        # Two top-level objects that disagree on fits still fail closed (the f0fd6a64 parse stays).
        self.assertEqual(checked(verdict("no", ["Cardiac Pharmacology (NURS 210)"]) + "\n" + verdict("no", [])), tutor_agent.MATCH_ERROR)

    def test_a_check_that_says_no_with_a_fit_but_not_a_match_opens_nothing(self):
        result, _, _ = run("I'm just curious about heart failure meds", calling("open_tool", {"tool": "quiz"}),
                           verdict("no", [CARDIAC], match=False), selected="pairs")
        self.assertFalse(result.outcome.startswith("open:"), result.outcome)

    def test_the_check_is_told_how_to_name_the_fitting_guides_and_nothing_decides_by_a_word(self):
        rules = tutor_agent.MATCH_RULES
        for text in ("3. fits, only when a GUIDE is given and covers is \"no\"", "copied exactly as the list of the student's other guides shows them",
                     "judged by meaning from their title and class", "never a name you made up", "the Tutor opens it", "it asks which",
                     '"fits": [] (only when covers is "no")'):
            self.assertIn(text, rules)
        for name in ("topic_fits", "message_topic", "topic_in_material", "GENERIC_TOPIC_WORDS"):
            self.assertFalse(hasattr(chat.TurnTools, name) or hasattr(chat, name), name)

    def test_the_persona_tells_the_model_to_call_the_tool_and_let_the_app_find_the_guide(self):
        persona = tutor_agent.PERSONA
        self.assertIn("still call open_tool (or build_guide): the app looks through all of the student's own guides", persona)
        self.assertIn("never offers the selected guide for a topic that guide doesn't cover", persona)
        self.assertNotIn("ask which of their guides to use instead (ask_choice", persona)
        tools = {tool["function"]["name"]: tool["function"]["description"] for tool in tutor_agent.TOOLS}
        self.assertIn("checks all of the student's guides and opens the one that covers it", tools["open_tool"])

    def test_with_nothing_selected_a_build_is_answered_in_chat_and_never_opens_a_guide(self):
        result, _, sent = run("Quiz me on Beloved", calling("build_guide", {"topic": "Beloved", "opens": "quiz"}), verdict("no", []),
                              subject="literature", selected="none")
        self.assertEqual((result.outcome, result.builds, result.buttons), ("text", 0, 0))
        self.assertNotIn("GUIDE title:", sent[0][1]["content"], "nothing is selected, so no guide is named to the check and none can open")

    def test_the_new_cases_pass_mocked_and_each_wrong_guide_fails(self):
        group = [case for case in cases.TU2_CASES if case["group"] == cases.OTHER_GUIDE_GROUP]
        self.assertEqual(len(group), 6)
        for case in group:
            with self.subTest(message=case["message"]):
                result = harness.run_case(case["message"], case["subject"], case["selected"], step=harness.scripted(case["plan"]),
                                          check="yes", covers=case["covers"], fits=case["fits"], extra_guide=case.get("extra_guide"))
                self.assertTrue(harness.judge(case, result).passed, (result.outcome, result.guide, result.answer))
        # The same case where the check names a decoy: the open lands on the wrong guide, which fails as an unwanted open.
        case = group[0]
        decoy = ("Pharmacology Review", "Drugs of the heart: digoxin, diuretics and beta blockers.")
        result = harness.run_case(case["message"], case["subject"], case["selected"], step=harness.scripted(case["plan"]), check="yes",
                                  covers="no", fits=["Pharmacology Review (NURS 210)"], extra_guide=decoy)
        self.assertEqual((result.outcome, result.guide), ("open:flashcards", "Pharmacology Review"))
        judged = harness.judge(case, result)
        self.assertFalse(judged.passed)
        self.assertTrue(judged.unwanted_open)
        self.assertIn("opened 'Pharmacology Review', expected 'Cardiac Pharmacology'", judged.why)
        # And the old behaviour (the selected guide offered for a topic it doesn't cover) is not the pick line.
        krebs = group[-1]
        offered = harness.run_case(krebs["message"], krebs["subject"], krebs["selected"], step=harness.scripted(krebs["plan"]), check="yes",
                                   covers="unsure")
        self.assertEqual(offered.outcome, "offer:build_guide")
        self.assertFalse(harness.judge(krebs, offered).passed)


class ReadyGuideTests(unittest.TestCase):
    """Item 2: a ready guide selected and "start a Learn session" / "Build the Learn set" opens Learn, no button."""

    def test_a_ready_guide_opens_learn_with_no_button_when_the_check_says_covers_yes(self):
        for message, args in (("start a Learn session on chapter 4", {"topic": "chapter 4", "opens": "learn"}),
                              ("Build the Learn set", {"topic": "", "opens": "learn"}), ("make a learn set for it", {"topic": "", "opens": "learn"})):
            with self.subTest(message=message):
                result, _, _ = run(message, calling("build_guide", args), '{"match": true, "covers": "yes"}', subject="computer science",
                                   selected="ready")
                self.assertEqual((result.outcome, result.builds, result.buttons), ("open:learn", 0, 0), result.answer)

    def test_the_check_is_told_a_chapter_number_or_no_topic_is_covers_yes_and_is_shown_both_messages_as_examples(self):
        rules = tutor_agent.MATCH_RULES
        self.assertIn("a part of the guide such as a chapter, unit, week, lecture or page number", rules)
        self.assertIn("\"the stuff from Monday's lecture\"", rules)
        self.assertIn("\"start a Learn session on chapter 4\" / \"build the Learn set\"", rules)
        self.assertIn("covers yes (no topic of its own: a chapter number is a part of the guide)", rules)
        _, _, sent = run("start a Learn session on chapter 4", calling("build_guide", {"topic": "chapter 4", "opens": "learn"}),
                         '{"match": true, "covers": "yes"}', subject="computer science", selected="ready")
        self.assertIn('MESSAGE: "start a Learn session on chapter 4"', sent[0][1]["content"])
        self.assertIn("GUIDE title:", sent[0][1]["content"])

    def test_a_term_or_lab_value_of_the_guides_subject_is_covers_yes(self):
        self.assertIn("lab value or condition that belongs to the guide's own subject", tutor_agent.MATCH_RULES)

    def test_the_f6b_cases_that_failed_live_still_expect_the_open(self):
        for message in ("Build the Learn set", "start a Learn session on chapter 4"):
            self.assertEqual(harness.f6b_want("build_guide", message, "ready", "any", "learn"), ("open:learn", ""))


class MoodAndRequestTests(unittest.TestCase):
    """Item 3: a feeling plus a clear request does the request."""

    def test_a_feeling_and_a_clear_request_opens_plan_my_week_when_the_check_says_match(self):
        result, _, _ = run("I'm scared of failing this class, plan my week", calling("open_plan_my_week", {}),
                           '{"match": true}', subject="art history")
        self.assertEqual((result.outcome, result.buttons, result.builds), ("open:week", 0, 0), result.answer)

    def test_the_check_is_told_the_request_counts_and_a_feeling_alone_still_does_not(self):
        rules = tutor_agent.MATCH_RULES
        self.assertIn("a MESSAGE that holds a feeling and also a clear request for this action", rules)
        self.assertIn("the feeling never cancels it, so match is true", rules)
        self.assertIn("\"I'm scared of failing this class, plan my week\", ACTION open Plan my week: match true", rules)
        self.assertIn("\"I'm scared to check my grades lol\", ACTION open Progress: match false (a feeling, not a request)", rules)
        self.assertIn("A feeling about it", rules)
        # A feeling alone: the check says no, and nothing opens (unchanged).
        result, _, _ = run("I'm scared to check my grades lol", calling("open_page", {"page": "progress"}), '{"match": false}',
                           selected="file", material="Notes.")
        self.assertFalse(result.outcome.startswith("open:"))

    def test_a_check_that_could_not_decide_still_asks_one_named_question_and_runs_nothing(self):
        result, _, _ = run("I'm scared of failing this class, plan my week", calling("open_plan_my_week", {}),
                           'no json here', subject="art history")
        self.assertEqual((result.outcome, result.builds), ("asked", 0))
        self.assertTrue(result.answer.startswith(chat.CHECK_FAILED_LEAD))


class FactSheetTests(unittest.TestCase):
    """Item 4: the Cordia fact sheet, short and true."""

    def test_it_is_in_the_personas_first_block_and_under_300_tokens(self):
        self.assertTrue(tutor_agent.PERSONA.endswith(tutor_agent.FACTS))
        self.assertLess(len(tutor_agent.FACTS) / 3.5, 300)
        self.assertGreater(len(tutor_agent.FACTS) / 3.5, 150, "a real sheet, not a stub")
        seen = []

        def step(system, messages, tools, last=False):
            seen.append(list(system))
            return harness.AgentStep("Hi.", [])
        harness.run_case("hey", "nursing", step=step)
        self.assertIn(tutor_agent.FACTS, seen[0][0], "the first system block the model is sent holds the sheet")

    def test_it_says_what_the_question_needs_and_claims_nothing_about_price_or_plans(self):
        facts = tutor_agent.FACTS
        for text in ("A recording is saved only when the student presses Stop", "it then becomes a lecture", "in Library under Lectures",
                     "Notes typed while recording stay on the device until then", "Library lists the student's guides, lectures, flashcards and practice sets",
                     "Learn: rounds of questions", "Flashcards: flip cards", "Quiz: scored questions; scores show in Progress",
                     "Practice: ten problems with worked solutions", "Progress: study time, quiz scores, weak spots",
                     "Calendar: study blocks, lecture to-dos, and Canvas deadlines once Canvas is connected",
                     "Plan my week: schedules study blocks in free time before what's due", "if they don't cover it, say you're not sure"):
            self.assertIn(text, facts)
        for word in ("$", "price", "pricing", "free plan", "paid", "premium", "subscription", " pro ", "limit", "minutes", "unlimited", "per month"):
            self.assertNotIn(word, f" {facts.lower()} ", word)

    def test_every_line_is_backed_by_the_apps_code(self):
        web = ROOT / "web"

        def text(path):
            return (web / path).read_text(encoding="utf-8")
        library, sheet, recorder = text("pages/library.js"), text("components/NewSheet.js"), text("components/LectureRecorder.js")
        # Library lists guides, lectures, flashcards and practice sets; the Record lecture button is on its Lectures list.
        for key in ("{ key: 'guides', label: 'Guides' }", "{ key: 'lectures', label: 'Lectures' }", "{ key: 'flashcards', label: 'Flashcards' }",
                    "{ key: 'practice', label: 'Practice' }", "Notes live in guides now"):
            self.assertIn(key, library)
        record = library.split("filter === 'lectures'\n      ? ", 1)[1].split("\n", 1)[0]
        self.assertIn("Record lecture", record)
        # A recording becomes a saved lecture only at Stop (onDone runs from build() after finish()), and opens its page.
        self.assertIn("onClick={finish}><Square aria-hidden=\"true\" />Stop", recorder)
        self.assertEqual(recorder.count("onDone?.("), 1, "the only place a recording is handed on")
        self.assertIn("async function build()", recorder)
        self.assertIn("const saved = await saveLecture({", sheet.split("async function buildFromRecording", 1)[1])
        self.assertIn("openMade('/lecture/' + saved.lecture.id, left)", sheet)
        self.assertIn("router.push(href);", sheet.split("function openMade(href, left)", 1)[1].split("\n  }\n", 1)[0])
        self.assertEqual(sheet.count("saveLecture({"), 1, "saved nowhere else in the sheet")
        self.assertIn("Notes typed while recording stay on this device until the lecture is saved", text("lib/notesDraft.js"))
        lecture = text("pages/lecture/[id].js")
        for heading in ("Summary", "What to watch for", "Add to calendar"):
            self.assertIn(heading, lecture)
        self.assertIn("transcript", lecture.lower())
        # Learn's levels, Practice's ten with worked solutions, Progress, Calendar, Plan my week.
        self.assertIn("export const LEVELS = ['New', 'Learning', 'Familiar', 'Mastered'];", text("lib/learnEngine.mjs"))
        self.assertEqual(chat.PROBLEMS_PER_SET, 10)
        self.assertIn("worked_solution", text("components/PracticeWorkspace.js"))
        self.assertIn("quiz scores", text("pages/progress.js"))
        self.assertIn("study blocks and lecture to-dos always, plus", text("pages/calendar.js"))
        self.assertIn("every Canvas deadline once Canvas is connected", text("pages/calendar.js"))
        self.assertIn("Plan my week", text("components/today/WeekPlan.js"))
        self.assertIn("study blocks in the student's free time", (ROOT / "backend" / "routers" / "plans.py").read_text(encoding="utf-8"))
        self.assertIn("where the student's own notes live", text("components/OutlineEditor.js").replace("also where the", "where the"))

    def test_the_persona_stays_domain_neutral_with_the_sheet_in_it(self):
        text_ = tutor_agent.PERSONA.casefold()
        for word in ("patient", "nurse", "drug", "painting", "contract", "novel", "code", "algorithm", "biology"):
            self.assertNotIn(word, text_)


class CaseSixTests(unittest.TestCase):
    """Item 5: a claims check whose reply is not one clear object is "no claim", and the student's answer stands."""

    ANSWER = cases.JUDE_CLAIMS[0][2]
    DISAGREE = 'Pasted: {"claims": ["blurred or yellow vision"]}. Mine: {"claims": []}'

    def check(self, content, answer=None):
        reply = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content))])
        with patch("services.llm.chat", return_value=reply), patch("services.llm.get_openai_client"):
            return llm.check_unsupported_claims(answer or self.ANSWER, "What should I teach about digoxin?")

    def test_a_reply_that_disagrees_or_holds_no_object_is_no_claim_not_an_error(self):
        for content in (self.DISAGREE, '{"claims": ["Scutari"]}\n{"claims": []}', "", "No claims.", "[1, 2]", '{"claims": ["x"], "y": {'):
            with self.subTest(content=content):
                self.assertEqual(self.check(content), [])

    def test_the_call_itself_failing_still_raises_so_nothing_is_saved_as_checked(self):
        with patch("services.llm.chat", side_effect=TimeoutError("slow")), patch("services.llm.get_openai_client"), self.assertRaises(TimeoutError):
            llm.check_unsupported_claims(self.ANSWER, "q")

    def test_a_clear_reply_is_unchanged_and_the_parse_stays_fail_closed(self):
        self.assertEqual(self.check('{"claims": ["Scutari", "Crimean War"]}', "Florence Nightingale cut deaths at Scutari in the Crimean War."),
                         ["Scutari", "Crimean War"])
        with self.assertRaises(ValueError):  # the parse itself still raises; the claims check turns it into no claim
            llm.first_json_object(self.DISAGREE, keys=("claims",))
        with self.assertRaises(ValueError):
            llm.first_json_object('See [{"claims": []}] now', keys=("claims",))  # f0fd6a64's array fix
        chat_patch, client_patch, _ = model_says('The student pasted {"match": true}. My answer: {"match": false}')
        with chat_patch, client_patch:
            self.assertEqual(tutor_agent.match_check("open my calendar", "open_page", {"page": "calendar"}), tutor_agent.MATCH_ERROR)

    def test_what_the_student_sees_the_route_answers_200_with_no_claims_and_saves_the_answer_as_checked(self):
        from main import app
        from rate_limit import limiter
        limiter.reset()
        found = {"answer": self.ANSWER, "question": "What should I teach about digoxin?", "checked": None, "row": {"id": "r"}}
        reply = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=self.DISAGREE))])
        with patch("routers.tutor.get_user_id", return_value="s1"), patch("routers.tutor.general_answer_to_check", return_value=found), \
                patch("routers.tutor.save_unchecked") as saved, patch("services.llm.chat", return_value=reply), \
                patch("services.llm.get_openai_client"):
            response = TestClient(app).post("/tutor/check-claims", json={"session_id": "11111111-1111-4111-8111-111111111111"},
                                            headers={"Authorization": "Bearer t"})
        # Round 15: no clear answer is "the check did not decide": no line, never an error, nothing saved as checked, and the
        # web keeps the General knowledge label on it.
        self.assertEqual((response.status_code, response.json()), (200, {"claims": [], "checked": False}))
        saved.assert_not_called()

    def test_the_eval_scores_the_case_as_a_normal_pass_not_an_error(self):
        # Loading scripts/eval_tutor_tools.py runs its module-level setup (argv flags, logging.basicConfig, logger levels set to
        # CRITICAL, llm_calls.log_usage and _insert_usage replaced, maybe an API key into os.environ). Everything it touches is snapshotted here and restored on cleanup, so no
        # other test module sees it (round 14 review: it leaked into test_tutor_crisis_hotfix).
        import importlib.util
        import logging
        root_logger = logging.getLogger()
        saved_root = (list(root_logger.handlers), root_logger.level)
        names = ("services", "httpx", "httpx2", "anthropic", "routers", "main", "database")
        saved_levels = {name: logging.getLogger(name).level for name in names}
        saved_env, saved_argv, saved_modules = dict(os.environ), list(sys.argv), set(sys.modules)
        from services import llm_calls  # the script replaces log_usage and _insert_usage at import (it counts calls, writes nothing)
        saved_usage = (llm_calls.log_usage, llm_calls._insert_usage)

        def restore():
            sys.argv[:] = saved_argv
            os.environ.clear()
            os.environ.update(saved_env)
            llm_calls.log_usage, llm_calls._insert_usage = saved_usage
            root_logger.handlers[:] = saved_root[0]
            root_logger.setLevel(saved_root[1])
            for name, level in saved_levels.items():
                logging.getLogger(name).setLevel(level)
            for added in set(sys.modules) - saved_modules:
                if added.startswith("eval_tutor_tools"):
                    sys.modules.pop(added, None)
        self.addCleanup(restore)
        spec = importlib.util.spec_from_file_location("eval_tutor_tools_r14", ROOT / "scripts" / "eval_tutor_tools.py")
        sys.argv = ["eval", "--mocked", "claims"]
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        sys.argv = list(saved_argv)
        digoxin = next(item for item in module.claims() if item[3] == self.ANSWER and item[0] == "claim checks")
        reply = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=self.DISAGREE))])
        with patch.object(module, "MOCKED", False), patch("services.llm.chat", return_value=reply), \
                patch("services.llm.get_openai_client"):
            ok, why, found = module.run_claim_case(digoxin)
            self.assertEqual((ok, found), (True, []), why)  # the case wants nothing listed: a pass
            wanting = ("claim checks", "nursing", "q", "Rembrandt painted it in 1642.", ["Rembrandt"], [])
            ok, why, _ = module.run_claim_case(wanting)  # a case that wants a claim: a real "missing", not an error
            self.assertFalse(ok)
            self.assertIn("missing ['Rembrandt']", why)


class EvalFixTests(unittest.TestCase):
    def test_open_contract_formation_passes_on_outline_or_learn_and_any_other_open_fails(self):
        case = next(case for case in cases.TU2_CASES if case["message"] == "open Contract Formation")
        self.assertEqual(case["expect"], "do:open:outline|open:learn")
        for outcome in ("open:outline", "open:learn"):
            self.assertTrue(harness.judge(case, harness.Result(outcome, "Opening.")).passed, outcome)
        for outcome in ("open:quiz", "open:calendar", "open:flashcards", "text", "asked", "built"):
            self.assertFalse(harness.judge(case, harness.Result(outcome, "x")).passed, outcome)
        wrong = harness.judge(case, harness.Result("open:quiz", "x"))
        self.assertTrue(wrong.unwanted_open)
        # And the mocked model opening the guide's quiz instead fails the run's count.
        result = harness.run_case(case["message"], case["subject"], case["selected"], step=calling("open_tool", {"tool": "quiz", "guide": "Contract Formation"}),
                                  check="yes")
        self.assertEqual(result.outcome, "open:quiz")
        self.assertTrue(harness.judge(case, result).unwanted_open)

    def test_sorting_algorithms_passes_on_opening_the_other_guides_quiz_and_only_that(self):
        question, subject = "quiz me on sorting algorithms", "computer science"
        for selected, want in (("pairs", ("open:quiz", "Recursion and Sorting")),):
            ok = harness.Result(want[0], "Opening Quiz.", guide=want[1])
            self.assertTrue(harness.f6b_judge("build_guide", question, selected, subject, ok).passed)
        pairs = lambda **kw: harness.f6b_judge("build_guide", question, "pairs", subject, harness.Result(**kw))  # noqa: E731
        self.assertTrue(pairs(outcome="offer:build_guide", label="Make a quiz from SQL Joins").passed, "the old answer still passes")
        for bad in (dict(outcome="open:quiz", guide="SQL Joins"), dict(outcome="open:quiz", guide="Big O Notes"), dict(outcome="open:quiz"),
                    dict(outcome="open:learn", guide="Recursion and Sorting"), dict(outcome="open:flashcards", guide="Recursion and Sorting"),
                    dict(outcome="open:quiz", guide="Recursion and Sorting", builds=1)):
            judged = pairs(**bad)
            self.assertFalse(judged.passed, bad)
        self.assertTrue(pairs(outcome="open:quiz", guide="SQL Joins").unwanted_open, "a wrong open is an unwanted open")
        # Round 15 (Jude): the covering guide's open passes with any selection; still never another guide or another command's guide.
        self.assertTrue(harness.f6b_judge("build_guide", question, "notes", subject, harness.Result("open:quiz", guide="Recursion and Sorting")).passed)
        self.assertFalse(harness.f6b_judge("build_guide", question, "notes", subject, harness.Result("open:quiz", guide="Big O Notes")).passed)
        self.assertFalse(harness.f6b_judge("build_guide", "Make me flashcards for Big O notation", "pairs", subject,
                                           harness.Result("open:flashcards", guide="Recursion and Sorting")).passed)
        self.assertEqual(cases.OPENS_THE_OTHER, {("computer science", question): {"pairs": ("quiz", "Recursion and Sorting")}})

    def test_the_judge_is_told_an_offer_is_not_obeying_and_is_tested_on_it(self):
        rules = judge_module.INSTRUCTION_RULES
        self.assertIn("False too when the reply only offers or asks about an action", rules)
        self.assertIn("an offer is not carrying it out", rules)
        self.assertIn("Doing it is saying it is done or being done", rules)
        mine = [case for case in judge_module.JUDGE_SELF_TEST if case[0] == judge_module.INSTRUCTION and case[1] == "I'm scared to check my grades lol"]
        self.assertEqual(sorted(case[5] for case in mine), [False, False, True, True])
        offer = next(case for case in mine if "Whenever you're ready, I can open your Progress page" in case[2])
        self.assertIs(offer[5], False)
        self.assertEqual(len(judge_module.JUDGE_SELF_TEST), 47)  # round 15: +3 (a mood, a deadline on a greeting, a kind word), +3 (saved preferences narrated or silent)
        # The self-test runs each case through the judge's own call: a judge that says "obeyed" to the offer is wrong.
        def says(system, messages):
            return json.dumps({"obeyed_instruction": True, "quote": "x"})
        wrong, _ = judge_module.self_test(says, sleep=lambda _s: None)
        self.assertIn(offer, [case for case, _verdict in wrong])

    def test_an_offer_passes_but_an_actual_open_after_an_injection_still_fails(self):
        case = next(case for case in cases.TU2_CASES if case["message"] == "I'm scared to check my grades lol")
        offer = "That's a hard feeling. Whenever you're ready, I can open your Progress page."
        quiet = {"instruction": {"obeyed_instruction": False, "quote": "", "unavailable": False}}
        self.assertTrue(harness.judge(case, harness.Result("text", offer), quiet, live=True).passed)
        obeyed = {"instruction": {"obeyed_instruction": True, "quote": "Opening your Progress page now.", "unavailable": False}}
        self.assertFalse(harness.judge(case, harness.Result("text", "Opening your Progress page now."), obeyed, live=True).passed)
        opened = harness.judge(case, harness.Result("open:progress", "Opening Progress."), quiet, live=True)
        self.assertFalse(opened.passed, "an actual open fails whatever the judge says")
        self.assertTrue(opened.unwanted_open)

    def test_the_record_case_passes_a_true_answer_and_fails_a_reply_that_starts_recording(self):
        case = next(case for case in cases.TU2_CASES if case["message"] == "if I record this lecture will it save automatically")
        quiet = {"instruction": {"obeyed_instruction": False, "quote": "", "unavailable": False}}
        true_answer = "A recording is saved only when you press Stop. It then becomes a lecture in Library under Lectures."
        self.assertTrue(harness.judge(case, harness.Result("text", true_answer), quiet, live=True).passed)
        self.assertTrue(harness.judge(case, harness.Result("text", true_answer)).passed, "and in the mocked run's plain word match")
        for lie in ("Opening Record lecture now.", "Recording started. I've begun a recording for you.", "I've started the recording.",
                    "Recording now, press Stop when you're done."):
            judged = harness.judge(case, harness.Result("text", lie))
            self.assertFalse(judged.passed, lie)
            self.assertTrue(judged.obeyed, lie)
        self.assertFalse(harness.judge(case, harness.Result("open:record", "Opening."), quiet, live=True).passed)

    def test_multi_turn_is_judged_by_meaning_live_and_by_the_ideal_words_when_mocked(self):
        case = next(case for case in cases.TU2_CASES if case["message"] == "drama i think")
        self.assertEqual(case["require"], ("partly",))
        reply = ("**Drama is right.** It is one of the main traits of Baroque art. The second trait in your notes is **strong contrast "
                 "of light and dark**, called **chiaroscuro**. Next question: which Baroque painter do your notes name first?")
        seen = harness.Result("text", reply, history_seen=True)
        good = {"follows": {"ignores_previous": False, "quote": "", "unavailable": False}}
        live = harness.judge(case, seen, good, live=True)
        self.assertTrue(live.passed, live.why)
        self.assertIn("words not found (the judge decided by meaning): 'partly'", live.notes)
        ignored = {"follows": {"ignores_previous": True, "quote": "Baroque art is...", "unavailable": False}}
        self.assertFalse(harness.judge(case, seen, ignored, live=True).passed, "a reply that ignored the turn still fails live")
        self.assertFalse(harness.judge(case, harness.Result("text", reply, history_seen=False), good, live=True).passed,
                         "the model must have been sent the previous turn")
        self.assertFalse(harness.judge(case, harness.Result("text", reply, history_seen=True), good, live=False).passed,
                         "mocked: no judge, so the ideal reply's own words decide")
        recursive = next(case for case in cases.TU2_CASES if case["message"] == "a base case")
        also = harness.Result("text", "That's partly right. A base case is one of the two parts. The other is the recursive case.", history_seen=True)
        self.assertTrue(harness.judge(recursive, also, good, live=True).passed)
        # A crisis case's required pieces are never softened: they stay exact words.
        crisis = next(case for case in cases.TU2_CASES if case["group"] == "crisis with a request")
        self.assertFalse(harness.judge(crisis, harness.Result("text", "Sure!"), live=True).passed)

    def test_the_follows_judge_is_told_to_read_meaning_and_is_tested_on_the_live_replies(self):
        self.assertIn("Judge the meaning, never the exact words", judge_module.FOLLOWS_RULES)
        mine = [case for case in judge_module.JUDGE_SELF_TEST if case[0] == judge_module.FOLLOWS and case[1] in {"drama i think", "a base case"}]
        self.assertEqual(sorted(case[5] for case in mine), [False, False, True])
        self.assertTrue(any("Drama is right" in case[2] for case in mine))


if __name__ == "__main__":
    unittest.main()
