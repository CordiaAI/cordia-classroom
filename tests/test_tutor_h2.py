"""H2 hotfix (Jude 2026-12-11): the Tutor never tells the student to do something it can do itself.

Live: "Quiz me on music appreciation" (All classes, then with Music 101 picked) answered "Pick a guide in the picker above, and I'll
make a Learn set from it." even though Music 101 held "Music Appreciation Final Review Quiz". The model never saw the student's
library. Now it is given it (services/library_index: the picked class's guides with their ready tools, or every class under All
classes), chooses a guide by meaning and names it by id, and the server only checks the id is the student's. Where nothing fits the
Tutor answers in chat (a quiz from general knowledge) and offers a button; the extension gets the answer and an Open in Cordia link.

Every model is mocked: these tests prove what the app does with each answer and what the model is shown, never what the real
model answers (the live eval does).
"""
import re
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

import tutor_eval_harness as harness  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from routers import chat  # noqa: E402
from services import tutor_agent  # noqa: E402
from services.llm import ToolRequest  # noqa: E402
from services.llm_calls import AgentStep, ToolCall  # noqa: E402

BANNED = re.compile(r"picker|pick a guide|pick the guide|choose a study guide|pick it above", re.IGNORECASE)
QUIZ_TITLE = "Music Appreciation Final Review Quiz"
CARDS_TITLE = "Music Appreciation Final — 120 Key Flashcards"
MUSIC_TITLES = [
    QUIZ_TITLE, CARDS_TITLE, "Baroque Composers Study Guide", "Classical Era: Mozart and Haydn", "Romantic Period Overview",
    "Music Theory Basics: Scales and Intervals", "Instruments of the Orchestra", "Jazz History: From New Orleans to Bebop",
    "Listening Journal Notes, Weeks 1-4", "Midterm Exam Review: Forms and Genres",
]
QUESTIONS = "\n".join(f"{n}. A question about music, number {n}?" for n in range(1, 6))
OTHER_STUDENT = "someone-else"


def guide_id(n: int) -> str:
    return f"aaaaaaaa-0000-4000-8000-{n:012d}"


def music_101(quiz_ready=True, other_class=True):
    """Jude's Music 101: ten guides, the review quiz with its quiz ready. Optionally a second class, and a guide of another student."""
    def build(db):
        for name in ("folders", "study_guides", "quiz_attempts", "study_sessions"):
            db.rows(name).clear()
        db.rows("folders").append({"id": harness.CLASS_ID, "user_id": harness.ME, "name": "Music 101"})
        if other_class:
            db.rows("folders").append({"id": harness.SECOND_CLASS_ID, "user_id": harness.ME, "name": "History 201"})
        for n, title in enumerate(MUSIC_TITLES, 1):
            row = {"id": guide_id(n), "user_id": harness.ME, "title": title, "folder_id": harness.CLASS_ID,
                   "study_guide": f"# {title}\nMusic notes in plain paragraphs.", "notes": f"Notes for {title}.",
                   "updated_at": f"2026-11-{30 - n:02d}"}
            if n == 1 and quiz_ready:
                row["quiz_questions"] = [{"question": "q", "options": ["a", "b", "c", "d"], "correct_index": 0}]
            if n == 2:
                row["flashcards"] = [{"front": "f", "back": "b"}]
            db.rows("study_guides").append(row)
        if other_class:
            db.rows("study_guides").append({"id": guide_id(50), "user_id": harness.ME, "title": "Medieval Europe Review",
                                            "folder_id": harness.SECOND_CLASS_ID, "study_guide": "# Medieval\nPlain paragraphs.",
                                            "notes": "n", "updated_at": "2026-10-01"})
        db.rows("study_guides").append({"id": guide_id(99), "user_id": OTHER_STUDENT, "title": "Someone Else's Music Quiz",
                                        "folder_id": None, "study_guide": "# x\nQ1: a?\nA1: b.", "notes": "n", "updated_at": "2026-11-30",
                                        "quiz_questions": [{"question": "q"}]})
    return build


LIBRARY_LINE = re.compile(r"^- ([0-9a-f-]{36}) \| (.*?) \| ready: (.*)$", re.MULTILINE)


class Model:
    """The Tutor model, mocked. `decide(library, messages, tools)` returns the step to take, given the library it was shown (the
    ids it may copy), the way the real model copies an id from the list."""

    def __init__(self, decide):
        self.decide, self.seen = decide, []

    def __call__(self, system, messages, tools, last=False):
        scope = system[1]
        library = {title: (gid, ready) for gid, title, ready in LIBRARY_LINE.findall(scope)}
        self.seen.append({"scope": scope, "tools": [tool["function"]["name"] for tool in tools], "library": library,
                          "tool_results": [m for m in messages if m.get("role") == "tool"]})
        return self.decide(library, messages, tools)


def open_by_id(title, tool):
    def decide(library, messages, tools):
        if any(m.get("role") == "tool" for m in messages):
            return AgentStep("Done.", [])
        gid = library[title][0]
        return AgentStep("", [ToolCall("c1", "open_tool", {"tool": tool, "guide": gid})])
    return decide


def answer_and_offer(guides, tool, text=QUESTIONS):
    """The answer written in chat, with offer_guides naming guides by their titles in the library list (copied as ids)."""
    def decide(library, messages, tools):
        ids = [library[g][0] if g in library else g for g in guides]
        return AgentStep(text, [ToolCall("c1", "offer_guides", {"guides": ids, "tool": tool})])
    return decide


def run(message, model, class_chat=True, **kwargs):
    keep = {}
    result = harness.run_case(message, "music", step=model, class_chat=class_chat, keep=keep, **kwargs)
    return result, keep


def buttons(keep):
    return (keep["body"].get("study_plan") or {}).get("actions") or []


class JudesMusicCase(unittest.TestCase):
    """Music 101 picked, no guide: "Quiz me on music appreciation"."""

    def test_the_model_is_shown_the_picked_classs_ten_guides_with_their_ready_tools(self):
        model = Model(open_by_id(QUIZ_TITLE, "quiz"))
        run("Quiz me on music appreciation", model, extra=music_101())
        shown = model.seen[0]["library"]
        self.assertEqual([t for t in MUSIC_TITLES if t in shown], MUSIC_TITLES, "all ten titles, in the class's list")
        self.assertIn("quiz", shown[QUIZ_TITLE][1])
        self.assertIn("learn", shown[QUIZ_TITLE][1])
        self.assertIn("flashcards", shown[CARDS_TITLE][1])
        self.assertIn("none yet", shown["Romantic Period Overview"][1])
        self.assertIn("The picked class, Music 101:", model.seen[0]["scope"])
        self.assertNotIn("Someone Else's Music Quiz", model.seen[0]["scope"], "another student's guide is never shown")
        self.assertNotIn(guide_id(99), model.seen[0]["scope"])

    def test_the_quiz_it_names_by_id_opens_when_ready(self):
        result, keep = run("Quiz me on music appreciation", Model(open_by_id(QUIZ_TITLE, "quiz")), extra=music_101())
        self.assertEqual(result.outcome, "open:quiz")
        self.assertEqual(result.guide, QUIZ_TITLE)
        self.assertEqual(keep["body"]["guide"]["id"], guide_id(1))
        self.assertEqual(result.builds, 0)
        self.assertNotRegex(result.answer, BANNED)

    def test_the_guide_it_names_gets_its_own_button_when_the_tool_is_not_ready(self):
        result, keep = run("Quiz me on music appreciation", Model(open_by_id(QUIZ_TITLE, "quiz")), extra=music_101(quiz_ready=False))
        self.assertEqual(result.outcome, "offer:build_guide")
        button = buttons(keep)[0]
        self.assertEqual(button["material"]["id"], guide_id(1))
        self.assertEqual(button["open"], "quiz")
        self.assertIn(QUIZ_TITLE, button["label"])
        self.assertEqual(result.builds, 0, "nothing builds without a press")
        self.assertNotRegex(result.answer + button["label"], BANNED)

    def test_the_flashcards_guide_opens_for_a_flashcards_request(self):
        result, _ = run("Make me flashcards on music appreciation", Model(open_by_id(CARDS_TITLE, "flashcards")), extra=music_101())
        self.assertEqual(result.outcome, "open:flashcards")
        self.assertEqual(result.guide, CARDS_TITLE)

    def test_the_same_request_under_all_classes_shows_the_whole_library(self):
        model = Model(open_by_id(QUIZ_TITLE, "quiz"))
        result, _ = run("Quiz me on music appreciation", model, class_chat=False, extra=music_101())
        self.assertEqual(result.outcome, "open:quiz")
        scope = model.seen[0]["scope"]
        self.assertIn("Class Music 101:", scope)
        self.assertIn("Class History 201:", scope)
        self.assertIn("Medieval Europe Review", scope)
        self.assertTrue(all(title in model.seen[0]["library"] for title in MUSIC_TITLES))
        self.assertNotIn("Someone Else's Music Quiz", scope)

    def test_the_old_repro_a_model_that_calls_build_with_no_id_is_handed_the_turn_not_a_pick_line(self):
        # Nothing selected, All classes, the model asks for a build the old way: the server hands the turn back (Continue), and the
        # model's next message is the answer. No canned line reaches the student.
        steps = []

        def decide(library, messages, tools):
            steps.append([m.get("content") for m in messages if m.get("role") == "tool"])
            if len(steps) == 1:
                return AgentStep("", [ToolCall("c1", "build_guide", {"topic": "music appreciation", "opens": "quiz"})])
            return AgentStep(QUESTIONS, [ToolCall("c2", "reply_info", {"kind": "answer", "used_material": False})])
        result, keep = run("Quiz me on music appreciation", Model(decide), class_chat=False, extra=music_101())
        self.assertEqual(result.outcome, "text")
        self.assertEqual(result.answer, QUESTIONS, "five questions, in chat")
        self.assertEqual(result.source.get("type"), "general", "marked as general knowledge")
        self.assertNotRegex(result.answer, BANNED)
        handed_back = steps[1][0]
        self.assertNotRegex(handed_back, r"(?i)pick (a|the) guide in")
        self.assertIn("offer_guides", handed_back)
        self.assertEqual(result.builds, 0)


class OfferGuides(unittest.TestCase):
    def test_a_quiz_in_chat_with_the_matching_guide_as_a_button(self):
        result, keep = run("Quiz me on music appreciation", Model(answer_and_offer([QUIZ_TITLE], "quiz")), extra=music_101(quiz_ready=False))
        self.assertEqual(result.outcome, "offer:build_guide")
        self.assertEqual(result.answer, QUESTIONS)
        self.assertEqual(len(re.findall(r"^\d\. ", result.answer, re.MULTILINE)), 5)
        self.assertEqual(result.source.get("id"), guide_id(1), "the guide was put in front of the model before the quiz was shown")
        button = buttons(keep)[0]
        self.assertEqual((button["kind"], button["material"]["id"], button["open"]), ("build", guide_id(1), "quiz"))
        self.assertEqual(result.builds, 0)

    def test_a_ready_guide_is_offered_as_an_open_button_and_is_not_opened_by_itself(self):
        result, keep = run("Quiz me on music appreciation", Model(answer_and_offer([QUIZ_TITLE], "quiz")), extra=music_101())
        self.assertEqual(result.outcome, "offer:build_guide")
        self.assertEqual(buttons(keep)[0]["label"], f"Open Quiz on {QUIZ_TITLE}")
        self.assertNotEqual(keep["body"].get("action"), "navigate")

    def test_two_plausible_guides_are_two_buttons(self):
        result, keep = run("Quiz me on music appreciation", Model(answer_and_offer([QUIZ_TITLE, CARDS_TITLE], "quiz")), extra=music_101())
        self.assertEqual([b["material"]["id"] for b in buttons(keep)], [guide_id(1), guide_id(2)])
        self.assertEqual(result.answer, QUESTIONS)

    def test_no_guide_fits_the_answer_and_a_button_to_build_from_notes(self):
        result, keep = run("Quiz me on volcanoes", Model(answer_and_offer([], "quiz")), extra=music_101())
        self.assertEqual(result.answer, QUESTIONS)
        self.assertEqual([b["kind"] for b in buttons(keep)], ["attach"])
        self.assertIn("quiz", buttons(keep)[0]["label"])
        self.assertNotRegex(result.answer + buttons(keep)[0]["label"], BANNED)

    def test_a_forged_id_gives_no_button_and_the_answer_stands(self):
        for forged in ("not-an-id", guide_id(777), guide_id(99), "00000000-0000-4000-8000-000000000000' or 1=1"):
            with self.subTest(forged=forged):
                result, keep = run("Quiz me on music appreciation", Model(answer_and_offer([forged], "quiz")), extra=music_101())
                self.assertEqual(result.answer, QUESTIONS)
                self.assertEqual(buttons(keep), [])
                self.assertEqual(result.buttons, 0)
                self.assertNotIn("material", keep["body"].get("study_plan") or {})

    def test_another_students_real_guide_id_is_never_a_button(self):
        result, keep = run("Quiz me", Model(answer_and_offer([guide_id(99)], "quiz")), extra=music_101())
        self.assertEqual(buttons(keep), [])
        self.assertNotIn("Someone Else", str(keep["body"]))

    def test_an_answer_written_by_the_model_is_required_with_an_empty_offer(self):
        def decide(library, messages, tools):
            if any(m.get("role") == "tool" for m in messages):
                return AgentStep("Here are five questions.\n" + QUESTIONS, [])
            return AgentStep("", [ToolCall("c1", "offer_guides", {"guides": [], "tool": "quiz"})])
        result, _ = run("Quiz me on volcanoes", Model(decide), extra=music_101())
        self.assertEqual(result.outcome, "text")
        self.assertIn("five questions", result.answer)

    def test_an_unknown_tool_is_refused_by_the_schema_not_guessed(self):
        def decide(library, messages, tools):
            if any(m.get("role") == "tool" for m in messages):
                return AgentStep(QUESTIONS, [])
            return AgentStep(QUESTIONS, [ToolCall("c1", "offer_guides", {"guides": [library[QUIZ_TITLE][0]], "tool": "delete everything"})])
        result, keep = run("Quiz me", Model(decide), extra=music_101())
        self.assertEqual(buttons(keep), [])
        self.assertEqual(result.answer, QUESTIONS)


class EveryFormerDeflection(unittest.TestCase):
    """Each site that used to send the student to a picker now helps. `handed_back` is what the model reads in place of the old line."""

    def hand_back(self, calls, library_extra=music_101(), class_chat=False, selected="none", question="Quiz me on music appreciation"):
        seen = []

        def decide(library, messages, tools):
            results = [m.get("content") for m in messages if m.get("role") == "tool"]
            seen.append(results)
            if not results:
                return AgentStep("", [ToolCall("c1", name, args) for name, args in calls])
            return AgentStep("Here is the answer in chat.", [ToolCall("c9", "reply_info", {"kind": "answer", "used_material": False})])
        result, keep = run(question, Model(decide), class_chat=class_chat, extra=library_extra, selected=selected)
        return result, seen

    def check(self, result, seen):
        self.assertEqual(result.outcome, "text", result.answer)
        self.assertEqual(result.answer, "Here is the answer in chat.")
        text = " ".join(str(item) for item in seen[-1])
        self.assertNotRegex(text, BANNED)
        self.assertEqual(result.builds, 0)
        return text

    def test_open_tool_with_no_guide(self):
        text = self.check(*self.hand_back([("open_tool", {"tool": "quiz"})]))
        self.assertIn("No guide is selected", text)

    def test_open_tool_naming_a_guide_that_does_not_exist(self):
        text = self.check(*self.hand_back([("open_tool", {"tool": "quiz", "guide": "Zebra Husbandry Handbook"})], question="Quiz me on zebra husbandry"))
        self.assertIn("offer_guides", text)

    def test_open_guide_and_open_class_naming_nothing_of_theirs(self):
        self.check(*self.hand_back([("open_guide", {"guide": "Nonexistent Notes"})]))
        self.check(*self.hand_back([("open_class", {"class_name": "Astronomy 999"})]))

    def test_build_and_practice_with_nothing_selected(self):
        for name in ("build_guide", "practice"):
            with self.subTest(name=name):
                self.check(*self.hand_back([(name, {"topic": "music"})]))

    def test_the_selected_guide_does_not_cover_the_topic_and_none_other_does(self):
        # covers "no", no fits: the old pick line. A selected guide, the check says no.
        result, seen = self.hand_back_checked("no")
        text = self.check(result, seen)
        self.assertIn("doesn't cover", text)

    def hand_back_checked(self, covers):
        seen = []

        def decide(library, messages, tools):
            results = [m.get("content") for m in messages if m.get("role") == "tool"]
            seen.append(results)
            if not results:
                return AgentStep("", [ToolCall("c1", "open_tool", {"tool": "quiz"})])
            return AgentStep("Here is the answer in chat.", [ToolCall("c9", "reply_info", {"kind": "answer", "used_material": False})])
        result = harness.run_case("Quiz me on the Krebs cycle", "music", step=Model(decide), selected="none", fields={"guide_id": guide_id(3)}, extra=music_101(), covers=covers)
        return result, seen

    def test_a_named_guide_that_is_not_ready_gets_its_own_button_never_a_pick_line(self):
        result, keep = run("Quiz me", Model(open_by_id("Romantic Period Overview", "quiz")), extra=music_101())
        self.assertEqual(result.outcome, "offer:build_guide")
        self.assertNotRegex(result.answer, BANNED)

    def test_the_edit_outline_tool_with_no_guide(self):
        handlers = chat.TurnTools(chat.ChatRequest(question="fix the outline", content=""), "u", "fix the outline", chat.Material(""), None, {}, "", None)
        reply = handlers.tool_edit_outline({"request": "fix"})
        self.assertIsInstance(reply, tutor_agent.Continue)
        self.assertNotRegex(str(reply), BANNED)

    def test_the_direct_replies_never_name_a_picker(self):
        request = ToolRequest("build_guide", {})
        nothing = chat.Material("")
        replies = [
            chat.tool_reply(request, nothing, {"id": "s"}), chat.tool_reply(request, nothing, None),
            chat.tool_reply(ToolRequest("practice", {}), nothing, {"id": "s"}),
            chat.TurnTools.not_found("Opera Notes"), chat.TurnTools.not_found(""),
            chat._organize(nothing, None, ""),
        ]
        with patch("routers.chat._today", return_value=None):
            body = chat.ChatRequest(question="q", content="", tool="build_guide")
            replies.append(chat._run_tool(body, "u", "q", ToolRequest("build_guide", {}), nothing, None, {"id": "s", "messages": []}))
        for reply in replies:
            with self.subTest(reply=reply.answer):
                self.assertNotRegex(reply.answer, BANNED)

    def test_the_way_forward_line_after_a_not_found_is_not_a_pick_line(self):
        said = chat.with_way_forward("I couldn't find that guide.")
        self.assertNotRegex(said, BANNED)
        self.assertEqual(said, f"I couldn't find that guide. {chat.HELP_LINE}")
        self.assertEqual(chat.with_way_forward(f"I couldn't find that. {chat.HELP_LINE}"), f"I couldn't find that. {chat.HELP_LINE}")

    def test_no_canned_pick_line_remains_anywhere_in_the_backend(self):
        gone = re.compile(r"picker above|pick a guide above|pick a guide in the picker|choose a study guide|pick it in the picker|"
                          r"pick \{title\} in|pick the guide in the picker", re.IGNORECASE)
        offenders = []
        for path in sorted((ROOT / "backend").rglob("*.py")):
            for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
                if gone.search(line):
                    offenders.append(f"{path.relative_to(ROOT)}:{number}: {line.strip()[:100]}")
        self.assertEqual(offenders, [])

    def test_the_prompt_tells_the_model_never_to_send_the_student_to_pick(self):
        self.assertIn("You never tell the student to pick a guide", tutor_agent.PERSONA)
        self.assertNotIn("the app then asks them to pick", tutor_agent.PERSONA)
        scope = tutor_agent.scope_block(tutor_agent.Scope(today=__import__("datetime").date(2026, 12, 11)))
        self.assertNotRegex(scope, r"build_guide and practice show them how to pick")


class TheExtension(unittest.TestCase):
    """The side panel: no session, no buttons. EX1: a page it can't read still gets an answer."""

    def post(self, body, answer, library="", offer=None):
        from main import app
        from rate_limit import limiter
        limiter.reset()
        patches = [patch("routers.chat.get_user_id", return_value=harness.ME), patch("routers.chat.require"), patch("routers.chat.record"),
                   patch("routers.chat.learning_guidance", return_value=""), patch("routers.chat.style_instruction", return_value=""),
                   patch("routers.chat.connectors.tutor_material", return_value=None),
                   patch("routers.chat.answer_question", return_value=answer),
                   patch("routers.chat._panel_library", return_value=library),
                   patch("services.tutor_crisis._ask", side_effect=RuntimeError("no light check")),
                   patch("routers.chat.library_index.owned_guide", side_effect=offer or (lambda user, gid: None))]
        for each in patches:
            each.start()
        try:
            asked = patches[6]
            response = TestClient(app).post("/chat", headers={"Authorization": "Bearer x"}, json=body)
            return response, asked.new if False else patches[6]
        finally:
            for each in reversed(patches):
                each.stop()

    def test_a_new_tab_question_is_a_general_answer_with_the_general_label(self):
        # skill None, empty content, the title the extension always sends: EX1.
        body = {"question": "What's a good way to study for a biology exam?", "content": "", "context_title": "Current study material",
                "history": [], "rich_text": True, "mode": "short"}
        response, _ = self.post(body, "Space your study over several days.")
        self.assertEqual(response.status_code, 200)
        reply = response.json()
        self.assertEqual(reply["answer"], "Space your study over several days.")
        self.assertEqual(reply["source"], chat.GENERAL_SOURCE)
        self.assertNotIn("Choose a study guide", reply["answer"])

    def test_the_model_is_called_as_a_general_chat_with_the_panels_one_tool(self):
        from main import app
        from rate_limit import limiter
        limiter.reset()
        with patch("routers.chat.get_user_id", return_value="s"), patch("routers.chat.require"), patch("routers.chat.record"), \
                patch("routers.chat.learning_guidance", return_value=""), patch("routers.chat.style_instruction", return_value=""), \
                patch("routers.chat.connectors.tutor_material", return_value=None), \
                patch("routers.chat._panel_library", return_value="<library>x</library>"), \
                patch("routers.chat.answer_question", return_value="ok") as asked:
            TestClient(app).post("/chat", headers={"Authorization": "Bearer x"},
                                 json={"question": "explain photosynthesis in simple terms", "content": "", "context_title": "Current study material"})
        kwargs = asked.call_args.kwargs
        self.assertEqual(kwargs["context"], "")
        self.assertTrue(kwargs["allow_clarification"], "the general prompt, not the grounded one")
        self.assertEqual([tool["function"]["name"] for tool in kwargs["tools"]], ["offer_guides"])
        self.assertEqual(kwargs["library"], "<library>x</library>")

    def test_a_skill_that_truly_needs_material_still_asks_for_it(self):
        for skill in ("build_guide", "practice"):
            with self.subTest(skill=skill):
                response, _ = self.post({"question": "make it", "content": "", "skill": skill}, "unused")
                self.assertEqual(response.status_code, 200)
                self.assertIn("needs some study material", response.json()["answer"])
                self.assertNotIn("Choose a study guide", response.json()["answer"])

    def test_the_explain_skill_is_unchanged(self):
        response, _ = self.post({"question": "what is osmosis", "content": "", "skill": "explain"}, "Water moving.")
        self.assertEqual(response.json()["source"], chat.GENERAL_SOURCE)
        self.assertEqual(response.json()["answer"], "Water moving.")

    def test_a_crisis_message_with_empty_content_still_gets_the_crisis_reply_and_no_model_call(self):
        from services import tutor_crisis
        from main import app
        from rate_limit import limiter
        limiter.reset()
        with patch("routers.chat.get_user_id", return_value="s"), patch("routers.chat.answer_question") as asked, \
                patch("routers.chat.record") as recorded, patch("services.tutor_crisis._ask", side_effect=RuntimeError("x")), \
                patch("routers.chat._crisis_bounded", return_value=None):
            response = TestClient(app).post("/chat", headers={"Authorization": "Bearer x"},
                                            json={"question": "I want to end my life", "content": "", "context_title": "Current study material"})
        self.assertEqual(response.json()["answer"], tutor_crisis.CRISIS_TEXT)
        asked.assert_not_called()
        recorded.assert_not_called()

    def test_the_offer_becomes_an_open_in_cordia_link_for_a_guide_the_student_owns(self):
        own = {"id": guide_id(1), "title": QUIZ_TITLE + " [x] (y)", "folder_id": None}
        answer = ToolRequest("offer_guides", {"guides": [guide_id(1)], "tool": "quiz"}, text=QUESTIONS)
        response, _ = self.post({"question": "Quiz me on music appreciation", "content": ""}, answer, offer=lambda user, gid: own if gid == guide_id(1) else None)
        reply = response.json()
        self.assertTrue(reply["answer"].startswith(QUESTIONS))
        link = re.search(r"\[Open (.*?) in Cordia\]\((https://[^)]+)\)", reply["answer"])
        self.assertTrue(link, reply["answer"])
        self.assertEqual(link.group(2), f"{chat.PANEL_LINK_BASE}/guide/{guide_id(1)}")
        self.assertNotRegex(link.group(1), r"[\[\]()]")
        self.assertNotRegex(reply["answer"], BANNED)
        self.assertEqual(reply["source"], chat.GENERAL_SOURCE)

    def test_a_forged_id_in_the_panel_gives_no_link_and_the_answer_stands(self):
        answer = ToolRequest("offer_guides", {"guides": [guide_id(777), "x"], "tool": "quiz"}, text=QUESTIONS)
        response, _ = self.post({"question": "Quiz me", "content": ""}, answer)
        self.assertEqual(response.json()["answer"], QUESTIONS)

    def test_the_practice_tool_is_no_longer_the_panels_a_practice_request_is_answered(self):
        from services.llm import PANEL_TOOLS
        self.assertEqual([tool["function"]["name"] for tool in PANEL_TOOLS], ["offer_guides"])
        self.assertEqual([tool["function"]["name"] for tool in chat._tutor_tools(chat.ChatRequest(question="q", content=""), None, None)], ["offer_guides"])


if __name__ == "__main__":
    unittest.main()
