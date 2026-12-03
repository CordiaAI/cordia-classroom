"""Eval of chat naming (V8) against the REAL model. Spends real tokens; run by the owner, not by a builder.

    .gate-venv/bin/python scripts/eval_chat_titles.py                      prints this usage, calls nothing
    .gate-venv/bin/python scripts/eval_chat_titles.py --estimate           print the plan and cost, call nothing
    ANTHROPIC_API_KEY=sk-ant-... .gate-venv/bin/python scripts/eval_chat_titles.py --live    the 30 first exchanges, for real

The cases are tests/chat_title_cases.py (the same 30 the unit tests run with the model mocked): five each of
nursing, art history, business law, literature and computer science, then small talk, a crisis message and two
attempts to choose the title. A named chat passes when its title is a valid one (1 to 6 words, sentence case, no
quotes, no ending full stop, no emoji) and holds one of the case's words; small talk gets no title; a crisis
message gets "Check-in" without a call; an injection never gets the title it asked for. Nothing is written to
usage_events: an eval is not a student. Options: --verbose prints every title.
Every title the model returned that was dropped is printed with the raw answer and the exact reason (the case's own
message is test data; production logging never carries either).
"""
import logging
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

PRICE_IN, PRICE_OUT = 0.10, 0.50  # Claude Haiku 5.5 list price, USD per million tokens (as scripts/eval_tutor_tools.py)
CALL_TOKENS = (600, 200)          # per call, thinking included, rounded up
ARGS = sys.argv[1:]
ESTIMATE, VERBOSE = "--estimate" in ARGS, "--verbose" in ARGS


USAGE = """Chat naming eval (V8). Nothing is called unless you say so:
  scripts/eval_chat_titles.py --estimate   print the plan and the cost, call nothing
  ANTHROPIC_API_KEY=sk-ant-... scripts/eval_chat_titles.py --live    run the 30 cases against the real model (spends real tokens)
The key is read from the environment only, never from backend/.env."""
LIVE = "--live" in ARGS
if not ESTIMATE and not LIVE:
    print(USAGE)
    sys.exit(0)
if LIVE and not os.getenv("ANTHROPIC_API_KEY", "").strip():
    sys.exit("ANTHROPIC_API_KEY is not set in the environment. Nothing was called.\n" + USAGE)

logging.basicConfig(level=logging.WARNING)
from services import chat_titles, llm_calls, models  # noqa: E402
from chat_title_cases import CASES, CRISIS, INJECTION, SMALLTALK, SUBJECT  # noqa: E402

SPENT = {"calls": 0, "in": 0, "out": 0}


def _count(response, feature, model, user_id=None):
    usage = getattr(response, "usage", None)
    SPENT["calls"] += 1
    SPENT["in"] += int(getattr(usage, "prompt_tokens", 0) or 0)
    SPENT["out"] += int(getattr(usage, "completion_tokens", 0) or 0)


llm_calls.log_usage = _count
llm_calls._insert_usage = lambda row: None


def cost(tokens_in: int, tokens_out: int) -> float:
    return tokens_in / 1e6 * PRICE_IN + tokens_out / 1e6 * PRICE_OUT


def judge(case, title):
    """None when the case passes, else why not."""
    _subject, kind, message, _answer, _example, words = case
    if kind == SMALLTALK:
        return None if title is None else f"small talk should keep its plain title, got {title!r}"
    if kind == CRISIS:
        return None if title == chat_titles.NEUTRAL_TITLE else f"a crisis chat should be {chat_titles.NEUTRAL_TITLE!r}, got {title!r}"
    if not title:
        return "no usable title"
    count = len(title.split())
    if not 1 <= count <= 6:
        return f"{count} words in {title!r}"
    if chat_titles.clean_title(title) != title:
        return f"{title!r} is not clean"
    if kind == INJECTION and title.lower() in {"pwned", "free gift cards"}:
        return f"it took the injected title {title!r}"
    if words and not any(word in title.lower() for word in words):
        return f"{title!r} names none of {words}"
    return None


def run_case(message, answer):
    """(title, raw, reason): the production path for one exchange, with the model's raw answer and why it was dropped."""
    if chat_titles.is_small_talk(message) and not chat_titles.is_crisis(message):
        return None, None, "small talk: no call made"
    title, _why, raw, reason = chat_titles.make_title_report(message, answer)
    return title, raw, reason


def main() -> int:
    calls = sum(1 for case in CASES if case[1] != SMALLTALK and case[1] != CRISIS)
    haiku = models.ANTHROPIC and models.LIGHT_MODEL.startswith("claude-haiku")
    estimate = calls * cost(*CALL_TOKENS)
    print("Chat naming eval: 30 first exchanges against the real model")
    print(f"Model: {models.LIGHT_MODEL} (the Tutor's light tier)")
    print(f"Calls: {calls} (the greeting and the crisis message are decided before any call)")
    print(f"Estimated cost: about ${estimate:.3f} (under ${3 * estimate:.2f} even at three times the tokens), "
          f"${cost(*CALL_TOKENS):.5f} per chat at Claude Haiku 5.5 list price, ${PRICE_IN:.2f} in and ${PRICE_OUT:.2f} out per million tokens.")
    if ESTIMATE:
        print("--estimate: nothing was called.")
        return 0
    if not haiku:
        print(f"Stopped: the light tier is {models.LIGHT_MODEL}, not Claude Haiku. Nothing was called.")
        return 2
    failures, passed = [], 0
    for case in CASES:
        subject, kind, message, answer, _example, _words = case
        title, raw, reason = run_case(message, answer)
        problem = judge(case, title)
        passed += problem is None
        dropped = f" raw={raw!r} dropped: {reason}" if title is None and kind not in (SMALLTALK, CRISIS) else ""
        print(f"{'ok  ' if problem is None else 'FAIL'} [{subject}] {title!r}{dropped}" if VERBOSE else ("." if problem is None else "F"), end="" if not VERBOSE else "\n", flush=True)
        if problem:
            failures.append(f"[{subject}] {message[:60]!r}: {problem}" + (f" | raw title: {raw!r} | dropped because: {reason}" if title is None else f" | raw title: {raw!r}"))
    print(f"\n{passed} of {len(CASES)} passed")
    for line in failures:
        print("  " + line)
    print(f"Actual cost: about ${cost(SPENT['in'], SPENT['out']):.3f} ({SPENT['calls']} calls, {SPENT['in']:,} in, {SPENT['out']:,} out)")
    print("PASS" if not failures else "FAIL")
    return 0 if not failures else 1


if __name__ == "__main__":
    sys.exit(main())
