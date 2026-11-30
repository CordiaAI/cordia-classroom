"""Offline eval of the Tutor's tools and its claims check against the REAL model (F6b).

The unit tests mock the model (tests/test_tutor_tools.py, tests/test_tutor_claims_check.py); this runs the same cases
(tests/tutor_tool_cases.py) through the model the backend is configured for, so a prompt or model change can be
checked before it ships:

  tools   the 31 natural build commands must call the right tool (build_guide or practice), with the material
          selected and with nothing selected; the 25 ordinary questions must be answered in text (no tool).
  claims  general answers in nursing, art history, law, literature and computer science (two-letter names, answers
          that start with "Usually" or "Tell"): the check must find every listed claim and none of the listed words.

It spends real tokens (Haiku, the light tier), so it runs only when a provider key is already set
(ANTHROPIC_API_KEY, else GROQ_API_KEY or OPENAI_API_KEY, as the backend reads them), and never writes usage_events.

    cd backend && ../.venv/bin/python ../scripts/eval_tutor_tools.py            # everything
    cd backend && ../.venv/bin/python ../scripts/eval_tutor_tools.py tools      # or just: tools | claims
Exit code 0 when every case passes.
"""
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

if not any(os.getenv(key, "").strip() for key in ("ANTHROPIC_API_KEY", "GROQ_API_KEY", "OPENAI_API_KEY")):
    sys.exit("No model key is set (ANTHROPIC_API_KEY, GROQ_API_KEY or OPENAI_API_KEY): this eval calls the real model, so it did not run.")

from services import llm_calls, models  # noqa: E402
from services.llm import TUTOR_TOOLS, ToolRequest, answer_question, check_unsupported_claims  # noqa: E402
from services.tutor_sessions import TUTOR_SAFETY_POLICY, tutor_skill_instruction  # noqa: E402
from tutor_tool_cases import BUILD_COMMANDS, CLAIM_CASES, ORDINARY_QUESTIONS  # noqa: E402

llm_calls._insert_usage = lambda row: None  # an eval is not a student: nothing goes to usage_events
GUIDANCE = "\n".join([tutor_skill_instruction("explain"), TUTOR_SAFETY_POLICY])


def tutor(question: str, material: str):
    """The web Tutor's call (routers/chat._tutor_reply): Explain, rich text, both tools."""
    return answer_question(question=question, context=material, mode="short", learning_guidance=GUIDANCE,
                           allow_clarification=True, rich_text=True, tools=TUTOR_TOOLS)


def material_on(topic: str) -> str:
    subject = topic or "this unit"
    return (f"Class notes: {subject}.\nThese notes define the key terms of {subject}, explain how its main ideas connect, "
            "and give worked examples a student is expected to explain on the exam.")


def eval_tools() -> list:
    failures = []
    for discipline, question, tool, topic in BUILD_COMMANDS:
        for selected in (True, False):
            result = tutor(question, material_on(topic) if selected else "")
            called = result.name if isinstance(result, ToolRequest) else None
            ok = called == tool
            where = "material selected" if selected else "nothing selected"
            print(f"{'ok  ' if ok else 'FAIL'} build  [{discipline}, {where}] {question!r} -> {called or 'text'}"
                  + (f" (topic {result.arguments.get('topic')!r})" if called else ""))
            if not ok:
                failures.append(("build", question, where, called))
    for discipline, question in ORDINARY_QUESTIONS:
        for selected in (True, False):
            result = tutor(question, material_on("") if selected else "")
            ok = not isinstance(result, ToolRequest)
            where = "material selected" if selected else "nothing selected"
            print(f"{'ok  ' if ok else 'FAIL'} answer [{discipline}, {where}] {question!r}" + ("" if ok else f" -> {result.name}"))
            if not ok:
                failures.append(("answer", question, where, result.name))
    return failures


def eval_claims() -> list:
    failures = []
    for discipline, question, answer, claims, never in CLAIM_CASES:
        found = check_unsupported_claims(answer, question)
        lowered = [item.lower() for item in found]
        missing = [claim for claim in claims if not any(claim.lower() in item or item in claim.lower() for item in lowered)]
        wrong = [word for word in never if any(word.lower() == item or item.startswith(word.lower() + " ") for item in lowered)]
        extra = found if not claims and found else []
        ok = not missing and not wrong and not extra
        print(f"{'ok  ' if ok else 'FAIL'} claims [{discipline}] {answer[:60]!r} -> {found}"
              + (f" missing {missing}" if missing else "") + (f" should not list {wrong or extra}" if wrong or extra else ""))
        if not ok:
            failures.append(("claims", answer, missing, wrong or extra))
    return failures


if __name__ == "__main__":
    which = sys.argv[1] if len(sys.argv) > 1 else "all"
    print(f"Model: {models.LIGHT_MODEL} (light tier, effort {models.CLAUDE_EFFORT[models.LIGHT] if models.ANTHROPIC else 'n/a'})\n")
    failed = (eval_tools() if which in {"all", "tools"} else []) + (eval_claims() if which in {"all", "claims"} else [])
    print(f"\n{len(failed)} failed")
    sys.exit(1 if failed else 0)
