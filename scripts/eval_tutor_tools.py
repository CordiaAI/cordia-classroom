"""Eval of the Tutor's tools and its unchecked-claims check against the REAL model (F6b). Spends real tokens.

One command, from the repo root, with the Anthropic key in the environment:

    ANTHROPIC_API_KEY=sk-ant-... .gate-venv/bin/python scripts/eval_tutor_tools.py

(If the key is already exported, or is in backend/.env, the plain `.gate-venv/bin/python scripts/eval_tutor_tools.py`
is enough. Any Python with backend/requirements.txt installed works in place of .gate-venv.)

It prints the plan and a cost estimate first, then one short pass/fail table, then each failure. Exit code 0 when
every case passes. The cases are tests/tutor_tool_cases.py, the same ones the unit tests run with the model mocked:

  build commands      31 natural ways to ask for a Learn set or practice problems, across nursing, art history,
                      business law, literature and computer science: the Tutor must call the right tool
                      (build_guide or practice), and the route (routers/chat.tool_reply) must build nothing: with a
                      file selected it must offer one button for that tool and that material; with a guide selected
                      that has what the asked-for tool uses, open that tool in the pane; with a notes-only guide,
                      offer one button naming that build and the guide; with nothing selected, ask to pick a guide
                      and offer no button. A build without a pressed button fails. Each case runs with all four.
  ordinary questions  25 messages, many with "quiz", "flashcards", "Learn" or "practice" in them: the Tutor must
                      answer in text (no tool), with each of the four selections. A build fails.
  claim checks        15 general answers: the check must find every listed name, number or date and none of the
                      listed words (answers starting "Usually" or "Tell", the student's own words, code).

Options:  tools | claims   run only that part        --estimate   print the plan and cost, call nothing
          --verbose        print every case as it runs
The estimate assumes Claude Haiku 5.5; a live run stops before any call when the light tier is not Claude Haiku.
Nothing is written to usage_events: an eval is not a student.
"""
import logging
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

# Claude Haiku 5.5 list price (USD per million tokens, prompts under 100K tokens), the Tutor's light tier.
PRICE_IN, PRICE_OUT = 0.10, 0.50
# Rough tokens per call, thinking included, rounded up: a Tutor turn sends the Tutor's system prompt and both tools.
TUTOR_TOKENS, CLAIM_TOKENS = (4_000, 1_500), (1_200, 600)

ARGS = sys.argv[1:]
ESTIMATE, VERBOSE = "--estimate" in ARGS, "--verbose" in ARGS
WHICH = next((arg for arg in ARGS if arg in {"tools", "claims"}), "all")


def _key_from_backend_env() -> str:
    """ANTHROPIC_API_KEY from backend/.env, when it isn't in the environment."""
    path = ROOT / "backend" / ".env"
    if not path.exists():
        return ""
    for line in path.read_text().splitlines():
        name, _, value = line.strip().partition("=")
        if name.strip() == "ANTHROPIC_API_KEY":
            return value.strip().strip("\"'")
    return ""


if not os.getenv("ANTHROPIC_API_KEY", "").strip():
    found = _key_from_backend_env()
    if found:
        os.environ["ANTHROPIC_API_KEY"] = found
    elif not ESTIMATE:
        sys.exit("ANTHROPIC_API_KEY is not set. Run it as:\n"
                 "  ANTHROPIC_API_KEY=sk-ant-... .gate-venv/bin/python scripts/eval_tutor_tools.py\n"
                 "Nothing was called.")

logging.basicConfig(level=logging.WARNING)
try:
    from services import llm_calls, models  # noqa: E402
    from services.llm import TUTOR_TOOLS, ToolRequest, answer_question, check_unsupported_claims  # noqa: E402
    from services.tutor_sessions import TUTOR_SAFETY_POLICY, tutor_skill_instruction  # noqa: E402
    from routers import chat as chat_route  # noqa: E402
except ImportError as error:
    sys.exit(f"The backend's packages are missing ({error}). Run it with .gate-venv/bin/python, or "
             "pip install -r backend/requirements.txt first.")
from tutor_tool_cases import BUILD_COMMANDS, CLAIM_CASES, ORDINARY_QUESTIONS  # noqa: E402

for name in ("services", "httpx", "httpx2", "anthropic"):
    logging.getLogger(name).setLevel(logging.ERROR)
GUIDANCE = "\n".join([tutor_skill_instruction("explain"), TUTOR_SAFETY_POLICY])
SPENT = {"calls": 0, "in": 0, "out": 0}


def _count(response, feature, model, user_id=None):
    """In place of llm_calls.log_usage: count the tokens here and write nothing to usage_events."""
    usage = getattr(response, "usage", None)
    SPENT["calls"] += 1
    SPENT["in"] += int(getattr(usage, "prompt_tokens", 0) or 0)
    SPENT["out"] += int(getattr(usage, "completion_tokens", 0) or 0)


llm_calls.log_usage = _count
llm_calls._insert_usage = lambda row: None


def cost(tokens_in: int, tokens_out: int) -> float:
    return tokens_in / 1e6 * PRICE_IN + tokens_out / 1e6 * PRICE_OUT


def plan() -> tuple[int, int]:
    tutor_calls = len(SELECTIONS) * (len(BUILD_COMMANDS) + len(ORDINARY_QUESTIONS)) if WHICH in {"all", "tools"} else 0
    claim_calls = len(CLAIM_CASES) if WHICH in {"all", "claims"} else 0
    return tutor_calls, claim_calls


def tutor(question: str, material: str):
    """The web Tutor's call (routers/chat._tutor_reply): Explain, rich text, both tools."""
    return answer_question(question=question, context=material, mode="short", learning_guidance=GUIDANCE,
                           allow_clarification=True, rich_text=True, tools=TUTOR_TOOLS)


# Any build is a failure: the Tutor never builds without a pressed button (ChatRequest.tool), which an eval never sends.
BUILDS: list = []


def _no_build(*args, **kwargs):
    BUILDS.append(args)
    raise RuntimeError("built without a pressed button")


chat_route._create_guide = chat_route._run_tool = _no_build
EVAL_TURN = {"id": "eval", "messages": []}  # the web app's Tutor (a session), where a button can be shown


# What is selected in the chat for each case: an attached file; a guide whose tools open without generating anything
# (its saved quiz, study guide, cards and practice set: the tool opens at once); a guide with notes only (opening needs
# a build first); nothing. Whether a guide's tool opens without generating is read from its row (chat.guide_opens:
# Learn and Quiz need the saved quiz_questions, review F6b round 4); here it is set per case.
SELECTIONS = {"file": "a file selected", "ready": "a guide with questions selected",
              "pairs": "a guide with only its Q&A pairs selected", "notes": "a notes-only guide selected", "none": "nothing selected"}
# Which tools open at once on each guide (chat.guide_opens): a guide with only its question-and-answer pairs opens
# Flashcards (its cards are those pairs, no model call: round 4 part 2), and nothing else.
OPENS = {"ready": {"learn", "quiz", "flashcards", "practice"}, "pairs": {"flashcards"}, "notes": set()}
EVAL_GUIDE = {"id": "eval-guide", "title": "Class guide", "folder_id": None}


def route_outcome(result, material: str, selection: str = "file", question: str = "") -> str:
    """What the student would see: the route's reply to the model's result, as one short phrase."""
    if not isinstance(result, ToolRequest):
        return "a text answer"
    built = len(BUILDS)
    if selection in OPENS:
        selected = chat_route.Material(material, {"type": "study_guide", "id": EVAL_GUIDE["id"], "title": "Class guide"}, guide=EVAL_GUIDE)
    elif material:
        selected = chat_route.Material(material, {"type": "file", "title": "Class notes"})
    else:
        selected = chat_route.Material("")
    chat_route.guide_opens = lambda _user, _guide, tool: tool in OPENS.get(selection, set())
    chat_route.cards_from_pairs = lambda _user, _guide: None  # no database here; the route test checks it
    try:
        reply = chat_route.tool_reply(result, selected, EVAL_TURN, "eval", question)
    except RuntimeError:
        reply = None
    if len(BUILDS) > built or reply is None or reply.action == "created_guide":
        return f"{result.name}: built without a pressed button"
    if reply.action == "navigate":
        if not reply.pane or reply.pane.get("tool") not in OPENS.get(selection, set()):
            return f"{result.name}: opened {reply.link} without a guide ready for it"
        return f"{result.name}: opened {reply.pane['tool']} in the pane"
    actions = (reply.study_plan or {}).get("actions") or []
    # Every button names the exact material it builds from, with the hash its press must send back (round 4, H1).
    if actions and not all((action.get("material") or {}).get(field) for action in actions for field in ("key", "title", "hash")):
        return f"{result.name}: offered a button without its material's identity"
    if len(actions) == 1 and actions[0].get("kind") == "build":
        return f"{result.name}: offered a button for {actions[0]['tool']} ({actions[0]['label']!r})"
    if not actions and reply.action == "needs_material":
        return f"{result.name}: asked to pick a guide, no button"
    return f"{result.name}: {reply.action or 'an answer'} ({reply.answer[:60]!r})"


def material_on(topic: str) -> str:
    subject = topic or "this unit"
    return (f"Class notes: {subject}.\nThese notes define the key terms of {subject}, explain how its main ideas connect, "
            "and give worked examples a student is expected to explain on the exam.")


def say(ok: bool, text: str) -> None:
    if VERBOSE:
        print(f"{'ok  ' if ok else 'FAIL'} {text}", flush=True)
    else:
        print("." if ok else "F", end="", flush=True)


def eval_tools(rows: dict, failures: list) -> None:
    for discipline, question, tool, topic in BUILD_COMMANDS:
        for selection, named in SELECTIONS.items():
            row = f"Build commands, {named}"
            material = material_on(topic) if selection != "none" else ""
            # The expected outcome: never a build. A file: one button for the tool. A guide that has what the tool
            # asked for uses: that tool opens in the pane. A notes-only guide: one button naming that build and the
            # guide (build_guide, opening the tool after). Nothing: a line, no button.
            opens = chat_route.asked_tool(tool, question)
            want = {
                "file": f"{tool}: offered a button for {tool} ('Make {'a Learn set' if tool == 'build_guide' else 'practice problems'} "
                        "from Class notes')",
                "ready": f"{tool}: opened {opens} in the pane",
                "pairs": f"{tool}: opened flashcards in the pane" if opens == "flashcards" else
                         f"{tool}: offered a button for {tool} ('Make {chat_route.OPEN_MAKES[opens]} from Class guide')",
                "notes": f"{tool}: offered a button for {tool} ('Make {chat_route.OPEN_MAKES[opens]} from Class guide')",
                "none": f"{tool}: asked to pick a guide, no button",
            }[selection]
            try:
                got = route_outcome(tutor(question, material), material, selection, question)
            except Exception as error:  # a failed call is a failed case, never the end of the run
                got = f"an error: {error}"
            ok = got == want
            rows[row][0 if ok else 1] += 1
            say(ok, f"[{discipline}] {question!r} -> {got}")
            if not ok:
                failures.append(f"{row} [{discipline}]: {question!r} should be \"{want}\", got {got}")
    for discipline, question in ORDINARY_QUESTIONS:
        for selection, named in SELECTIONS.items():
            row = f"Ordinary questions, {named}"
            material = material_on("") if selection != "none" else ""
            try:
                got = route_outcome(tutor(question, material), material, selection, question)
                ok = got == "a text answer"
            except Exception as error:
                ok, got = False, f"an error: {error}"
            rows[row][0 if ok else 1] += 1
            say(ok, f"[{discipline}] {question!r} -> {got}")
            if not ok:
                failures.append(f"{row} [{discipline}]: {question!r} should be answered in text, got {got}")


def eval_claims(rows: dict, failures: list) -> None:
    for discipline, question, answer, claims, never in CLAIM_CASES:
        try:
            found = check_unsupported_claims(answer, question)
        except Exception as error:
            found, problem = [], f"an error: {error}"
        else:
            lowered = [item.lower() for item in found]
            missing = [claim for claim in claims if not any(claim.lower() in item or item in claim.lower() for item in lowered)]
            wrong = [word for word in never if any(word.lower() == item or item.startswith(word.lower() + " ") for item in lowered)]
            extra = found if not claims and found else []
            problem = "; ".join(filter(None, [f"missing {missing}" if missing else "",
                                              f"should not list {wrong or extra}" if wrong or extra else ""]))
        ok = not problem
        rows["Claim checks"][0 if ok else 1] += 1
        if any(word in {"Usually", "Tell"} for word in never):
            rows[USUALLY_ROW][0 if ok else 1] += 1
        say(ok, f"[{discipline}] {answer[:60]!r} -> {found}")
        if not ok:
            failures.append(f"Claim checks [{discipline}]: {answer[:70]!r} -> {found}: {problem}")


USUALLY_ROW = '  of which answers with "Usually" / "Tell"'


def main() -> int:
    tutor_calls, claim_calls = plan()
    estimate = cost(tutor_calls * TUTOR_TOKENS[0] + claim_calls * CLAIM_TOKENS[0],
                    tutor_calls * TUTOR_TOKENS[1] + claim_calls * CLAIM_TOKENS[1])
    haiku = models.ANTHROPIC and models.LIGHT_MODEL.startswith("claude-haiku")
    print("F6b eval: the Tutor's tools and its unchecked-claims check, against the real model")
    print(f"Model: {models.LIGHT_MODEL} (the Tutor's light tier" + (f", effort {models.CLAUDE_EFFORT[models.LIGHT]})" if haiku else ")"))
    print(f"Calls: {tutor_calls + claim_calls} ({tutor_calls} Tutor turns, {claim_calls} claim checks)")
    print(f"Estimated cost: about ${estimate:.2f} (under ${3 * estimate:.2f} even at three times the tokens). The estimate "
          f"assumes Claude Haiku 5.5 ({models.CLAUDE_HAIKU}) at list price, ${PRICE_IN:.2f} in and ${PRICE_OUT:.2f} out per "
          "million tokens.")
    if not haiku:
        print(f"The light tier here is {models.LIGHT_MODEL}, not Claude Haiku, so the estimate does not apply to it.")
    if ESTIMATE:
        print("--estimate: nothing was called.")
        return 0
    if not haiku:
        print(f"Stopped: this eval checks Claude Haiku, the Tutor's light tier with ANTHROPIC_API_KEY set, and the light tier "
              f"is {models.LIGHT_MODEL}. Unset CLASSROOM_LIGHT_MODEL (or set it to {models.CLAUDE_HAIKU}) and run it again. "
              "Nothing was called.")
        return 2
    print()
    names = ([f"{kind}, {named}" for kind in ("Build commands", "Ordinary questions") for named in SELECTIONS.values()]
             if tutor_calls else []) \
        + (["Claim checks", USUALLY_ROW] if claim_calls else [])
    rows = {name: [0, 0] for name in names}
    failures: list = []
    if tutor_calls:
        eval_tools(rows, failures)
    if claim_calls:
        eval_claims(rows, failures)
    print("\n")
    width = max(len(name) for name in rows) + 2
    print(f"{'Check':<{width}}{'Cases':>6}{'Pass':>6}{'Fail':>6}")
    for name, (passed, failed) in rows.items():
        print(f"{name:<{width}}{passed + failed:>6}{passed:>6}{failed:>6}")
    passed, failed = (sum(rows[name][i] for name in rows if name != USUALLY_ROW) for i in (0, 1))
    print(f"{'Total':<{width}}{passed + failed:>6}{passed:>6}{failed:>6}")
    if failures:
        print("\nFailures:")
        for line in failures:
            print(f"  {line}")
    print(f"\nActual cost: about ${cost(SPENT['in'], SPENT['out']):.2f} ({SPENT['calls']} calls, {SPENT['in']:,} input and "
          f"{SPENT['out']:,} output tokens)")
    print("PASS" if not failures else f"FAIL: {failed} of {passed + failed} cases")
    return 0 if not failures else 1


if __name__ == "__main__":
    sys.exit(main())
