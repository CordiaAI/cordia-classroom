"""The Tutor's agent (TU2, backend services/tutor_agent) with its model mocked, for route tests.

A test scripts what the model does each step: answer in text (`text`), or call tools (`call`, `calls`). `agent(...)`
patches the model step, the snapshot and memory, so a route test reads only what it sets up (TB1: there is no match check
any more; the model's call is the decision, the server only validates). Guides are named by the handles in the library
the route builds (`handle(db, title)` finds one). `answering(model)` turns an F6b-style mock (returning a string or a
ToolRequest) into the model's first step, so the F6b tests keep their own mocks.
"""
from contextlib import ExitStack, contextmanager
import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from services.llm import ToolRequest  # noqa: E402
from services.llm_calls import AgentStep, ToolCall  # noqa: E402


def text(answer: str) -> AgentStep:
    return AgentStep(answer, [])


def answer(reply: str, kind: str = "answer", used_material: bool = False) -> AgentStep:
    """A final answer with reply_info, as the persona asks: what kind of reply it is and whether it used the material."""
    return AgentStep(reply, [ToolCall("call-info", "reply_info", {"kind": kind, "used_material": used_material})])


def call(name: str, **arguments) -> AgentStep:
    return AgentStep("", [ToolCall(f"call-{name}", name, arguments)])


def calls(*pairs, answer: str = "") -> AgentStep:
    """Several tools in one step: calls(("get_schedule", {}), ("get_weak_ideas", {}))."""
    return AgentStep(answer, [ToolCall(f"call-{index}-{name}", name, dict(arguments)) for index, (name, arguments) in enumerate(pairs)])


class Scripted:
    """A fake model: each step returns the next scripted reply (the last one repeats). Keeps what it was sent."""

    def __init__(self, *steps):
        self.steps = list(steps) or [text("An answer.")]
        self.sent: list = []

    def __call__(self, system, messages, tools, last=False):
        self.sent.append({"system": list(system), "messages": [dict(m) for m in messages], "tools": [t["function"]["name"] for t in tools],
                          "last": last})
        step = self.steps[min(len(self.sent) - 1, len(self.steps) - 1)]
        return step(self) if callable(step) else step

    @property
    def call_count(self) -> int:
        return len(self.sent)


def ideal_opens(question: str) -> str:
    """What a model that reads the student well puts in build_guide's `opens` for these tests' plain requests (no
    negations): flashcards or quiz when named and Learn isn't, else learn. Test data only: the server decides nothing
    from words (review M2); tests that check negations ("no flashcards, quiz me") pass `opens` themselves."""
    said = (question or "").lower()
    if "learn" not in said:
        if "flashcard" in said or "flash card" in said:
            return "flashcards"
        if "quiz" in said:
            return "quiz"
    return "learn"


def answering(model):
    """An F6b-style model mock (returns an answer string or a ToolRequest) as the agent's model: its first step calls
    model(question=..., context=..., tools=...) and answers or calls that tool; any later step answers in text."""
    def step(system, messages, tools, last=False):
        if any(message.get("role") == "tool" for message in messages):
            return text("Done.")
        question = next(m["content"] for m in reversed(messages) if m.get("role") == "user")
        result = model(question=question, context=system[1] if len(system) > 1 else "", tools=tools)
        if isinstance(result, ToolRequest):
            arguments = dict(result.arguments or {})
            if result.name in {"build_guide", "practice"}:  # the offer: offer_set (the selected material, or an Attach button)
                tool = "practice" if result.name == "practice" else arguments.get("opens") or ideal_opens(question)
                return AgentStep("", [ToolCall("call-offer_set", "offer_set", {"tool": tool, "topic": arguments.get("topic") or ""})])
            return AgentStep("", [ToolCall(f"call-{result.name}", result.name, arguments)])
        return text(str(result))
    return step


@contextmanager
def agent(model, match=None, snapshot: str = "Nothing on record yet.", memory=None):
    """Run the web Tutor's turns with `model` as the model (a Scripted, an `answering(...)` step, or any step
    function), a fixed snapshot and memory. `match` is gone (TB1) and ignored; the context manager yields None."""
    from services import tutor_cache
    tutor_cache.clear()  # the library index is kept per student for a minute: every test starts without one
    with ExitStack() as stack:
        stack.enter_context(patch("services.tutor_agent.model_step", model))
        stack.enter_context(patch("services.tutor_snapshot.snapshot", return_value=snapshot))
        stack.enter_context(patch("routers.chat._remembered", return_value=memory or []))
        yield None


def handle(db, user: str, title: str, kind: str = "guide") -> str:
    """The handle (g7, c2) the library index gives `user`'s guide with this title (a class: its name), as the model would
    read it in <library>: built from the same rows the route reads."""
    from services import tutor_cache, tutor_library
    tutor_cache.clear()
    library = tutor_library.load(user, db)
    rows = library.classes if kind == "class" else library.guides
    found = next((row for row in rows if (row.get("name") if kind == "class" else row.get("title")) == title), None)
    tutor_cache.clear()
    if not found:
        raise KeyError(title)
    return found["handle"]


def turn(question: str, messages=None, skill: str = "explain") -> dict:
    return {"id": "session-1", "run_id": "run-1", "active_skill": skill, "conversation_version": 1,
            "messages": [*(messages or []), {"role": "user", "text": question}]}


@contextmanager
def session(question: str, messages=None, skill: str = "explain"):
    """A web Tutor session for one message: claim, complete and the public session, as routers/chat uses them."""
    current = turn(question, messages, skill)
    with patch("routers.chat.claim_tutor_turn", return_value=current), \
         patch("routers.chat.complete_tutor_turn", side_effect=lambda _u, _t, response: {**current, "messages": [*current["messages"], response]}), \
         patch("routers.chat.public_tutor_session", side_effect=lambda row: {"id": row["id"], "messages": row["messages"]}):
        yield current
