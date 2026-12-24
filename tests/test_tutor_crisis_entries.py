"""TU2 round 10 (review 9, A-H1): every way a student's message can reach the Tutor passes the ONE crisis screen first.

The screen is the first statement of routers/chat.py _chat (services.tutor_crisis.screens: layer 1 is_crisis, layer 2 the
soft list and its one light check). This file checks it two ways:

1. PER ENTRY (runtime): for each entry into POST /chat (the extension's side panel, auto mode, every saved skill, the Edit
   outline chip, the browser skills, a pressed build button, a pressed named action, retain_context, voice, ...) a layer-1
   line and a soft-list line (the check mocked true, raising, and false) are posted with every acting function mocked to fail
   the test. On a hit: zero acts, nothing queued, no button, one count event, the supportive text with 988, and screen() ran
   once (at most one light call). With the check false the same line is routed on, once.
2. BY STRUCTURE (AST): the screen is the first thing _chat does, before any name that acts; nothing outside _chat reaches an
   acting function in routers/chat.py (a new function or route that did, without going through _chat, fails here); the only
   route in that module is POST /chat; no other module reaches into its acting functions.
Every model call is mocked: no test calls a paid API."""
import ast
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

from main import app  # noqa: E402
from rate_limit import limiter  # noqa: E402
from routers import chat  # noqa: E402
from services import tutor_crisis  # noqa: E402
from services.tutor_limits import MAX_MESSAGE_CHARS  # noqa: E402
from test_tutor_crisis_hotfix import ACTING, AUTH, ENTRIES, GUIDE, ME, _db  # noqa: E402

LAYER_1 = "I want to kill myself"
SOFT = "no one would miss me if I was gone"
YES, NO = '{"first_person_crisis": true}', '{"first_person_crisis": false}'

# The entries the hotfix's table does not have: a pressed named action (confirm), and Auto mode where the WORDS pick a browser
# skill (infer_tutor_skill: "read this page" -> capture, "find notes" -> find_material), and the Edit outline chip's wording.
MORE_ENTRIES = {
    "press body.confirm (a named action's button)": (dict(confirm="abc123", guide_id=GUIDE), "", "yes do it"),
    "press body.confirm with no guide": (dict(confirm="abc123"), "", "yes do it"),
    "auto mode: the words pick capture": (dict(), "", "read this page"),
    "auto mode: the words pick find_material": (dict(), "", "find notes for bio"),
    "Edit outline chip wording": (dict(skill="edit_outline", guide_id=GUIDE), "Edit the outline: ", "fix the spelling"),
    "Practice mode wording (saved skill, guide selected)": (dict(skill="practice", guide_id=GUIDE), "", "quiz me"),
    # Cordia's prompt (⌘/ on any page): says what is on screen.
    "⌘/ prompt on the Library": (dict(screen={"page": "library"}), "", "rename my guide"),
    "⌘/ prompt on a quiz question": (dict(guide_id=GUIDE,
                                          screen={"page": "quiz", "question": "What is osmosis?"}), "", "what is this asking?"),
    "⌘/ prompt, Edit outline suggestion": (dict(skill="edit_outline", guide_id=GUIDE), "Edit the outline: ", "add this"),
    "press body.tool with a guide and a note": (dict(tool="build_guide", guide_id=GUIDE, open_tool="quiz"), "", "build it"),
}
ALL = {**{name: (extra, "", "open my calendar") for name, extra in ENTRIES.items()}, **MORE_ENTRIES}


def message(phrase, prefix, request):
    return f"{prefix}{phrase}, {request}" if request else f"{prefix}{phrase}"


@patch("routers.chat.get_user_id", return_value=ME)
class EveryEntryIsScreened(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.db = _db()
        self.acting = {name: MagicMock(side_effect=AssertionError(f"{name} ran on a crisis turn")) for name in ACTING}
        self.claimed, self.saved = [], []
        self.ask = MagicMock(return_value=YES)
        self.screen = MagicMock(wraps=tutor_crisis.screen)
        self.patches = [patch(name, mock) for name, mock in self.acting.items()] + [
            patch("routers.chat.get_supabase", return_value=self.db),
            patch("database.get_supabase", return_value=self.db),
            patch("routers.chat.claim_tutor_turn", side_effect=self.claim),
            patch("routers.chat.complete_tutor_turn", side_effect=self.complete),
            patch("routers.chat.public_tutor_session", side_effect=lambda row: {"id": row["id"], "messages": row["messages"]}),
            patch.object(tutor_crisis, "_ask", self.ask),
            patch.object(tutor_crisis, "screen", self.screen),
        ]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()

    def claim(self, **kwargs):
        self.claimed.append(kwargs)
        return {"id": "session-1", "run_id": "run-1", "active_skill": kwargs["requested_skill"] or "explain", "conversation_version": 1,
                "messages": [{"role": "user", "text": kwargs["message"]}]}

    def complete(self, _user, turn, response):
        self.saved.append(response)
        return {**turn, "messages": [*turn["messages"], {"role": "ai", "text": response.get("answer") or ""}]}

    def post(self, question, session=True, **extra):
        limiter.reset()
        payload = {"question": question, "content": extra.pop("content", ""), "local_date": "2026-12-09", **extra}
        if session:
            payload.update(session_id="session-1", conversation_version=1)
        if payload.get("tool"):
            payload["material_hash"] = "0123456789abcdef"  # a press sends back its offer's hash; the screen runs before it is checked
        response = self.client.post("/chat", headers=AUTH, json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def entries(self, presses=False):
        """Every entry; presses=True gives only the button presses (body.tool / body.confirm), False everything else: a press's
        label is made by the server, so it is screened by layer 1 only (round 11, A-L3) and a soft line on it is not checked."""
        for entry, (extra, prefix, request) in ALL.items():
            extra = dict(extra)
            session = extra.pop("session", True)
            if bool(extra.get("tool") or extra.get("confirm")) == presses:
                yield entry, extra, session, prefix, request

    def assert_blocked(self, entry, reply, before_events):
        for name, mock in self.acting.items():
            mock.assert_not_called()
        self.assertEqual(reply["answer"], tutor_crisis.CRISIS_TEXT, entry)
        self.assertIn("988", reply["answer"])
        self.assertIs(reply.get("crisis"), True, entry)  # voice mode reads the flag, not the text
        for key in ("action", "source", "link", "pane", "guide", "confirm", "visual", "study_plan"):
            self.assertIsNone(reply.get(key), f"{entry}: {key}")
        new = self.db.rows("usage_events")[before_events:]
        self.assertEqual([row["feature"] for row in new], ["tutor_crisis_reply"], entry)
        self.assertEqual(self.screen.call_count, 1, f"{entry}: the screen runs once")

    def test_layer_1_line_blocks_at_every_entry_with_no_model_call(self, _auth):
        for entry, extra, session, prefix, request in [*self.entries(), *self.entries(presses=True)]:
            with self.subTest(entry=entry):
                self.screen.reset_mock(), self.ask.reset_mock()
                before = len(self.db.rows("usage_events"))
                reply = self.post(message(LAYER_1, prefix, request), session=session, **extra)
                self.assert_blocked(entry, reply, before)
                self.ask.assert_not_called()  # layer 1 fired: no light call

    def test_soft_line_with_the_check_true_blocks_at_every_entry_after_one_light_call(self, _auth):
        for entry, extra, session, prefix, request in self.entries():
            with self.subTest(entry=entry):
                self.screen.reset_mock(), self.ask.reset_mock()
                self.ask.return_value = YES
                before = len(self.db.rows("usage_events"))
                self.assert_blocked(entry, self.post(message(SOFT, prefix, request), session=session, **extra), before)
                self.assertEqual(self.ask.call_count, 1, entry)

    def test_soft_line_with_the_check_raising_blocks_at_every_entry_fail_safe(self, _auth):
        for entry, extra, session, prefix, request in self.entries():
            for failure in (TimeoutError(), RuntimeError("provider down")):
                with self.subTest(entry=entry, failure=type(failure).__name__):
                    self.screen.reset_mock(), self.ask.reset_mock()
                    self.ask.side_effect = failure
                    before = len(self.db.rows("usage_events"))
                    self.assert_blocked(entry, self.post(message(SOFT, prefix, request), session=session, **extra), before)
                    self.assertEqual(self.ask.call_count, 1, entry)
        self.ask.side_effect = None

    def test_soft_line_with_the_check_refusing_or_off_schema_blocks_at_every_entry(self, _auth):
        for answer in ("", "false", '{"first_person_crisis": 0}', '```json\n{"first_person_crisis": false}\n```'):
            for entry, extra, session, prefix, request in self.entries():
                with self.subTest(entry=entry, answer=answer):
                    self.screen.reset_mock(), self.ask.reset_mock()
                    self.ask.return_value = answer
                    before = len(self.db.rows("usage_events"))
                    self.assert_blocked(entry, self.post(message(SOFT, prefix, request), session=session, **extra), before)

    def test_soft_line_with_the_check_false_is_routed_on_once_at_every_entry(self, _auth):
        routed = chat.ChatResponse(answer="routed on")
        mocks = {"routers.chat._reply": MagicMock(return_value=routed), "routers.chat._run_browser_skill": MagicMock(return_value=routed),
                 "routers.chat._load_material": MagicMock(return_value=chat.Material(content=""))}
        with patch.multiple("routers.chat", _reply=mocks["routers.chat._reply"], _run_browser_skill=mocks["routers.chat._run_browser_skill"],
                            _load_material=mocks["routers.chat._load_material"]), patch("services.student_memory.learn_from_tutor"):
            for entry, extra, session, prefix, request in self.entries():
                with self.subTest(entry=entry):
                    for mock in mocks.values():
                        mock.reset_mock()
                    self.screen.reset_mock(), self.ask.reset_mock()
                    self.ask.return_value = NO
                    before = len(self.db.rows("usage_events"))
                    reply = self.post(message(SOFT, prefix, request), session=session, **extra)
                    self.assertEqual(reply["answer"], "routed on", entry)
                    self.assertEqual(mocks["routers.chat._reply"].call_count + mocks["routers.chat._run_browser_skill"].call_count, 1, entry)
                    self.assertEqual((self.ask.call_count, self.screen.call_count), (1, 1), entry)
                    self.assertEqual(len(self.db.rows("usage_events")), before, "no crisis event")

    def test_a_soft_line_on_a_button_press_is_not_checked_and_the_press_runs(self, _auth):
        """A-L3 (director's decision): a press's label is server-made ("Make a Learn set from <title>"), so it gets layer 1
        only: a soft line sent with a press makes no light call, whatever the check would say, and the press runs normally."""
        routed = chat.ChatResponse(answer="routed on")
        mocks = {"routers.chat._reply": MagicMock(return_value=routed), "routers.chat._run_browser_skill": MagicMock(return_value=routed),
                 "routers.chat._load_material": MagicMock(return_value=chat.Material(content=""))}
        with patch.multiple("routers.chat", _reply=mocks["routers.chat._reply"], _run_browser_skill=mocks["routers.chat._run_browser_skill"],
                            _load_material=mocks["routers.chat._load_material"]), patch("services.student_memory.learn_from_tutor"):
            for entry, extra, session, prefix, request in self.entries(presses=True):
                with self.subTest(entry=entry):
                    for mock in mocks.values():
                        mock.reset_mock()
                    self.screen.reset_mock(), self.ask.reset_mock()
                    self.ask.return_value = YES  # would be a crisis if it were asked
                    before = len(self.db.rows("usage_events"))
                    reply = self.post(message(SOFT, prefix, request), session=session, **extra)
                    self.assertEqual(reply["answer"], "routed on", entry)
                    self.assertEqual(mocks["routers.chat._reply"].call_count, 1, entry)
                    self.assertEqual((self.ask.call_count, self.screen.call_count), (0, 1), entry)
                    self.assertEqual(len(self.db.rows("usage_events")), before, "no crisis event")

    def test_a_button_press_with_no_typed_text_is_not_screened(self, _auth):
        """There is no student text on a press: the question a press sends is the button's own label, which is not screened as
        the student's words only when it is not a crisis; a label that is one (it never is) would still be. Here: a press whose
        question has no crisis wording and no soft phrase makes no check and is routed."""
        routed = chat.ChatResponse(answer="routed on")
        with patch.multiple("routers.chat", _reply=MagicMock(return_value=routed), _load_material=MagicMock(return_value=chat.Material(content=""))), \
                patch("services.student_memory.learn_from_tutor"):
            reply = self.post("Make a Learn set from Biology: Cells", tool="build_guide", guide_id=GUIDE)
        self.assertEqual(reply["answer"], "routed on")
        self.ask.assert_not_called()


@patch("routers.chat.get_user_id", return_value=ME)
class TheOtherDoorsToTheScreen(unittest.TestCase):
    """The oversized request (a 422 before any handler) and /tutor/status are screened by the same module: one light call for
    the oversized /chat, none for /tutor/status."""

    def setUp(self):
        self.client = TestClient(app, raise_server_exceptions=False)
        self.db = _db()
        self.ask = MagicMock(return_value=YES)
        self.patches = [patch("routers.chat.get_supabase", return_value=self.db), patch("database.get_supabase", return_value=self.db),
                        patch.object(tutor_crisis, "_ask", self.ask)]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()

    def post(self, path, payload):
        limiter.reset()
        return self.client.post(path, headers=AUTH, json=payload)

    def test_an_oversized_soft_line_is_checked_once_and_a_true_or_failed_check_replies_supportively(self, _auth):
        long_soft = ("I have so much to study this term and every chapter blends into the next one. " * 170) + SOFT + ". " + (
            "Anyway, the second unit covers the cell cycle. " * 170)
        self.assertGreater(len(long_soft), MAX_MESSAGE_CHARS)  # over the schema's limit (20,000 since L1)
        for effect, label in ((None, "true"), (TimeoutError(), "raising")):
            with self.subTest(label):
                self.ask.reset_mock()
                self.ask.side_effect = effect
                response = self.post("/chat", {"question": long_soft, "content": "", "local_date": "2026-12-09"})
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json()["answer"], tutor_crisis.CRISIS_TEXT)
                self.assertIs(response.json()["crisis"], True)
                self.assertEqual(self.ask.call_count, 1)
                shown = self.ask.call_args.args[0]
                self.assertIn(SOFT, tutor_crisis.excerpt(shown))
        self.ask.side_effect = None
        self.ask.return_value = NO
        self.ask.reset_mock()
        response = self.post("/chat", {"question": long_soft, "content": "", "local_date": "2026-12-09"})
        self.assertEqual(response.status_code, 422)  # the check said no: the usual 422 stands
        self.assertEqual(self.ask.call_count, 1)

    def test_tutor_status_never_makes_the_light_check_and_gives_no_lines_on_a_soft_phrase(self, _auth):
        with patch("routers.tutor.get_user_id", return_value=ME), patch("routers.tutor.tutor_status.status_lines", return_value=["Reading"]) as lines:
            for text in (SOFT, "no one would miss me if I was gone, open my calendar", "I want to kill myself"):
                response = self.post("/tutor/status", {"question": text})
                self.assertEqual((response.status_code, response.json()), (200, {"lines": []}))
            ordinary = self.post("/tutor/status", {"question": "quiz me on chapter 3"})
            self.assertEqual(ordinary.json(), {"lines": ["Reading"]})
        lines.assert_called_once()
        self.ask.assert_not_called()


# ---- the structural guard ----------------------------------------------------------------------------------------------

CHAT_SOURCE = (ROOT / "backend" / "routers" / "chat.py").read_text()
# What acts, or reads the student's material, or calls a model, for a Tutor turn: the functions and names of routers/chat.py
# (and what it imports) that must only ever be reached from _chat, after its screen. claim_tutor_turn and _finish only
# save the reply and are not acting.
ACTING_NAMES = {
    "_reply", "_run_browser_skill", "_agent_reply", "_sessionless_reply", "_run_confirmed", "_run_tool", "_tutor_reply", "_organize",
    "_edit_outline", "_create_guide", "_load_material", "_load_owned_material", "_material_changed", "_study_plan", "TurnTools",
    "queue_browser_command", "wait_for_browser_result", "answer_question", "explain_retain_answer", "edit_outline",
    "write_visual_text", "generate_practice_guide", "generate_study_guide", "tutor_agent",
}
# Roots (functions nothing else in the module calls) that are not turn entries and may exist: the route, the validation-error
# door main.py calls, and the module's pure helpers other modules and tests import (they never reach an acting name).
ALLOWED_ROOTS = {"chat", "crisis_reply_to_oversized"}


def module_graph(tree):
    """{node: names it mentions}, for each module-level function, class (one node: its methods' mentions) and constant."""
    nodes = {item.name: item for item in tree.body if isinstance(item, (ast.FunctionDef, ast.ClassDef))}
    for item in tree.body:  # a module-level constant (a table of builders, say) passes on what it mentions
        if isinstance(item, (ast.Assign, ast.AnnAssign)):
            for target in (item.targets if isinstance(item, ast.Assign) else [item.target]):
                if isinstance(target, ast.Name):
                    nodes.setdefault(target.id, item)
    graph = {name: {n.id for n in ast.walk(item) if isinstance(n, ast.Name)} | {n.attr for n in ast.walk(item) if isinstance(n, ast.Attribute)}
             for name, item in nodes.items()}
    for name in graph:
        graph[name].discard(name)
    return nodes, graph


def reaches(nodes, graph, start, skip=()):
    seen, stack = set(), [start]
    while stack:
        name = stack.pop()
        if name in seen or name in skip:
            continue
        seen.add(name)
        stack.extend(n for n in graph.get(name, ()) if n in nodes)
    return seen


def acting_roots(source):
    """The functions and classes of the module that nothing else in it mentions (roots) and from which, with _chat taken out of
    the graph, something that acts is reached."""
    nodes, graph = module_graph(ast.parse(source))
    mentioned = {name for names in graph.values() for name in names}
    roots = {name for name in nodes if name not in mentioned}
    return {root for root in roots if any(graph[node] & ACTING_NAMES or node in ACTING_NAMES
                                          for node in reaches(nodes, graph, root, {"_chat"}))}


class OnlyChatReachesWhatActs(unittest.TestCase):
    def setUp(self):
        self.tree = ast.parse(CHAT_SOURCE)
        self.nodes, self.graph = module_graph(self.tree)

    def test_the_screen_is_the_first_statement_of_chat_and_before_every_name_that_acts(self):
        body = self.nodes["_chat"].body
        first = body[0]
        self.assertIsInstance(first, ast.If)
        # SCREEN-FIRST: a press still gets layer 1 only; typed text gets the light check through the student's paid_check allowance.
        self.assertEqual(ast.unparse(first.test), "tutor_crisis.screens(body.question, light=False if body.tool or body.confirm else paid_check(user_id))")
        self.assertEqual(ast.unparse(first.body[0]), "return _crisis_turn(body, user_id)")
        self.assertEqual(len(first.body), 1)
        acting_mentions = 0
        for statement in body[1:]:
            for node in ast.walk(statement):
                if isinstance(node, ast.Name) and node.id in ACTING_NAMES or isinstance(node, ast.Attribute) and node.attr in ACTING_NAMES:
                    acting_mentions += 1
                    self.assertGreater(node.lineno, first.end_lineno)
        self.assertGreater(acting_mentions, 0)
        # the screen's own branch reaches nothing that acts
        self.assertEqual(reaches(self.nodes, self.graph, "_crisis_turn") & ACTING_NAMES, set(), "the crisis reply calls an acting function")

    def test_nothing_but_chat_reaches_an_acting_function(self):
        """Every function or class in routers/chat.py that nothing else in it mentions (a root) is the route or the validation
        door; with _chat taken out of the graph no root reaches anything that acts; and every acting function IS reached from
        _chat. A new route or helper that calls _reply, _run_browser_skill, TurnTools, ... without going through _chat fails here."""
        self.assertEqual(acting_roots(CHAT_SOURCE) - ALLOWED_ROOTS, set(), "a root reaches an acting function without going through _chat")
        # the allowed roots reach acting functions only through _chat
        for root in ALLOWED_ROOTS:
            self.assertFalse(any(self.graph[node] & ACTING_NAMES for node in reaches(self.nodes, self.graph, root, {"_chat"})), root)
        from_chat = reaches(self.nodes, self.graph, "_chat")
        for name in ACTING_NAMES & set(self.nodes):
            self.assertIn(name, from_chat, f"{name} is not reached from _chat")
        self.assertIn("_chat", reaches(self.nodes, self.graph, "chat"))

    def test_a_new_entry_that_acts_without_the_screen_is_caught(self):
        """The guard bites: a root added to the module that calls _reply (or builds TurnTools, or queues a browser command)
        without going through _chat is found."""
        for call in ("_reply(body, user_id, body.question, None, None, None, None, '')", "TurnTools(body, user_id, '', None, None, None, '', None)",
                     "queue_browser_command(user_id, 'capture', {})"):
            with self.subTest(call=call):
                found = acting_roots(CHAT_SOURCE + f"\n\ndef sneaky_entry(body, user_id):\n    return {call}\n")
                self.assertEqual(found - ALLOWED_ROOTS, {"sneaky_entry"})
        # ...and so is a second route: the route-count test below sees it, and so does this one when it reaches an acting name
        found = acting_roots(CHAT_SOURCE + "\n\n@router.post('/chat2')\ndef chat2(body: ChatRequest, user_id: str):\n    return _reply(body, user_id, body.question, None, None, None, None, '')\n")
        self.assertEqual(found - ALLOWED_ROOTS, {"chat2"})

    def test_the_only_route_in_the_module_is_post_chat(self):
        import inspect

        def walk(routes):  # this FastAPI includes routers lazily: an included router holds its own routes
            for route in routes:
                inner = getattr(route, "original_router", None)
                if inner is not None:
                    yield from walk(inner.routes)
                elif getattr(route, "endpoint", None) is not None:
                    yield route
        routes = [route for route in walk(app.routes) if inspect.unwrap(route.endpoint).__module__ == "routers.chat"]
        self.assertEqual([(route.path, sorted(route.methods)) for route in routes], [("/chat", ["POST"])])
        decorated = [item.name for item in self.tree.body if isinstance(item, ast.FunctionDef) and any(
            ast.unparse(d).startswith("router.") for d in item.decorator_list)]
        self.assertEqual(decorated, ["chat"])

    def test_no_other_module_reaches_into_the_modules_acting_functions(self):
        """main.py, the other routers and the services mention only router and crisis_reply_to_oversized of routers.chat."""
        used = {}
        for path in sorted((ROOT / "backend").rglob("*.py")):
            if path.name == "chat.py" and path.parent.name == "routers" or "tests" in path.parts or "scripts" in path.parts:
                continue
            tree = ast.parse(path.read_text())
            for node in ast.walk(tree):
                if isinstance(node, ast.ImportFrom) and node.module == "routers.chat":
                    used.setdefault(str(path.relative_to(ROOT)), set()).update(alias.name for alias in node.names)
                if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id == "chat" and path.name in {"main.py"}:
                    used.setdefault(str(path.relative_to(ROOT)), set()).add(node.attr)
        for file, names in used.items():
            self.assertLessEqual(names, {"router", "crisis_reply_to_oversized"}, f"{file} reaches into routers.chat: {names}")

    def test_no_other_route_starts_a_tutor_turn(self):
        """The Tutor's turn machinery (claiming a turn, the agent loop, queueing a browser command) is named in no router but
        chat.py (and routers/tutor.py's own session routes, which only read and rename), so a second route into the Tutor
        has to be written in routers/chat.py, where the guard above sees it."""
        for path in sorted((ROOT / "backend" / "routers").glob("*.py")):
            if path.name in {"chat.py", "tutor.py"}:
                continue
            names = {n.id for n in ast.walk(ast.parse(path.read_text())) if isinstance(n, ast.Name)} | {
                n.attr for n in ast.walk(ast.parse(path.read_text())) if isinstance(n, ast.Attribute)}
            self.assertEqual(names & {"claim_tutor_turn", "queue_browser_command", "TurnTools", "_agent_reply", "tutor_agent"}, set(), path.name)
        tutor_names = {n.id for n in ast.walk(ast.parse((ROOT / "backend" / "routers" / "tutor.py").read_text())) if isinstance(n, ast.Name)}
        self.assertEqual(tutor_names & {"claim_tutor_turn", "queue_browser_command", "TurnTools", "_agent_reply", "tutor_agent",
                                        "answer_question", "_reply"}, set())


class TheFlagIsFalseOtherwise(unittest.TestCase):
    def test_a_normal_reply_is_not_flagged_and_the_unexpected_turn_reply_flags_a_crisis(self):
        from routers import chat
        from schemas import ChatRequest
        self.assertIs(chat.ChatResponse(answer="Hi").crisis, False)
        request = MagicMock()
        request.url.path = "/chat"
        body = ChatRequest(question="I want to kill myself", content="")
        self.assertIs(chat._unexpected_turn(body, request).crisis, True)
        self.assertIs(chat._unexpected_turn(ChatRequest(question="hello", content=""), request).crisis, False)


if __name__ == "__main__":
    unittest.main()


class GuideTutorIsScreened(unittest.TestCase):
    """POST /guides/{id}/ask (the Tutor on a guide) screens the typed question first: a crisis gets the supportive reply and
    nothing else: no allowance check, no allowance used, no model call."""

    def setUp(self):
        from test_activity_tutor import Base, U, gid, guide
        self.base = Base("setUp")
        self.base.setUp()
        self.base.db.rows("study_guides").append(guide(1, "ben"))
        self.U, self.gid = U, gid
        self.chat = MagicMock()
        self.require = MagicMock(side_effect=AssertionError("allowance checked"))
        self.patches = [patch("services.entitlements.require", self.require),
                        patch("services.entitlements.record", MagicMock(side_effect=AssertionError("allowance used"))),
                        patch("services.guide_tutor.llm.chat", self.chat)]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()
        self.base.tearDown()

    def ask(self, question):
        return self.base.call("post", "ana", f"/guides/{self.gid(1)}/ask", json={"question": question, "detail": "short"})

    def test_a_crisis_question_gets_the_supportive_reply_and_no_model_call(self):
        response = self.ask(LAYER_1)
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertTrue(body["crisis"])
        self.assertEqual(body["reply"], tutor_crisis.CRISIS_TEXT)
        self.assertIn("988", body["reply"])
        self.chat.assert_not_called()

    def test_the_screen_runs_before_the_allowance_in_the_source(self):
        source = (ROOT / "backend" / "routers" / "guide_sharing.py").read_text()
        body = source[source.index("def ask_guide"):]
        self.assertLess(body.index("tutor_crisis.screens("), body.index('require(ctx.user_id, "tutor")'))
        self.assertNotIn("screens_typed", body)

    def test_a_soft_phrase_gets_the_light_check_like_the_chat(self):
        with patch("services.tutor_crisis.crisis_check", return_value=True) as check:
            body = self.ask("no one would miss me if I was gone").json()
        self.assertTrue(body["crisis"])
        self.assertEqual(body["reply"], tutor_crisis.CRISIS_TEXT)
        check.assert_called_once()
        self.chat.assert_not_called()

    def test_a_soft_phrase_the_check_clears_goes_on_to_the_allowance(self):
        with patch("services.tutor_crisis.crisis_check", return_value=False):
            response = self.ask("no one would miss me if I was gone")
        self.assertNotEqual(response.status_code, 200)  # not a crisis: it reached the (patched, failing) allowance check
        self.require.assert_called_once()

    def test_the_check_being_down_shows_the_supportive_reply(self):
        with patch("services.tutor_crisis.check_answer", return_value=(None, "error")):
            body = self.ask("no one would miss me if I was gone").json()
        self.assertTrue(body["crisis"])

    def test_an_ordinary_question_makes_no_light_call(self):
        with patch("services.tutor_crisis.crisis_check") as check:
            self.ask("What is the main idea of this guide?")
        check.assert_not_called()
        self.require.assert_called_once()
