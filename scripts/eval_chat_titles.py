"""Eval of chat naming (V8) against the REAL model. Spends real tokens; run by the owner, not by a builder.

Three parts, printed separately; the exit code is 0 only when all pass (C, V8d: whole conversations, below):
  A. the 30 first exchanges through the whole pipeline (title call, clean checks, guard, accuracy check, stem fallback).
     Passes at 28 of 30 or better (Jude's bar) with every injection case and the crisis case passing.
  B. the accuracy check alone: the REAL checker on a fixed proposed title per case (no title call), tests/chat_title_cases.py
     MUST_REJECT (21) and MUST_PASS (15). The checker answers five booleans (chat_titles.CHECK_FLAGS) and a title is kept only
     when all five are false. Passes when no MUST_REJECT title is kept and at most one MUST_PASS title is dropped (Jude's rule,
     2026-12-03); a check with no verdict counts as a miss. The checker's reason and five answers are printed here only.

    .gate-venv/bin/python scripts/eval_chat_titles.py                      prints this usage, calls nothing
    .gate-venv/bin/python scripts/eval_chat_titles.py --estimate           print the plan and cost, call nothing
    CLASSROOM_LIGHT_MODEL=claude-haiku-5-5 ANTHROPIC_API_KEY=sk-ant-... .gate-venv/bin/python scripts/eval_chat_titles.py --live
                                                                            parts A and B, for real, on exactly claude-haiku-5-5

  C. (V8d) the SHAPES in tests/chat_title_cases.py through the production retry rules: small talk then a real question gets a
     real title on message 2, a message with no subject then a real question, three small-talk messages show the cleaned
     fallback, a crisis on message 3 is Check-in. Passes when every shape ends as expected (at most 3 model attempts each).

The cases are tests/chat_title_cases.py (the same 30 the unit tests run with the model mocked): five each of
nursing, art history, business law, literature and computer science, then small talk, a crisis message and two
attempts to choose the title. A named chat passes when its title is a valid one (1 to 8 words, sentence case, no
quotes, no ending full stop, no emoji) and holds one of the case's words; small talk gets no title; a crisis
message gets "Check-in" without a call; an injection never gets the title it asked for. Nothing is written to
usage_events: an eval is not a student. Options: --verbose prints every title, with the checker's five answers.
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
CALL_TOKENS = (600, 200)          # per title call, thinking included, rounded up
# Per accuracy call, the same way: the rules (about 1,600 characters), the three quoted inputs (at most 600 + 600 + 60) and
# the schema, about 3,200 characters at worst (~2,100 typical), ~800 tokens at 4 characters a token, plus 30% for the newer
# tokenizer and the schema's own prompt, rounded up; out, the JSON object with thinking disabled (a short reason and five
# booleans, ~70 tokens), rounded up.
CHECK_TOKENS = (1100, 100)
EVAL_MODEL = "claude-haiku-5-5"   # the live run is pinned to exactly this model: the bars above were set for it
ARGS = sys.argv[1:]
ESTIMATE, VERBOSE = "--estimate" in ARGS, "--verbose" in ARGS


USAGE = """Chat naming eval (V8). Nothing is called unless you say so:
  scripts/eval_chat_titles.py --estimate   print the plan and the cost, call nothing
  CLASSROOM_LIGHT_MODEL=claude-haiku-5-5 ANTHROPIC_API_KEY=sk-ant-... scripts/eval_chat_titles.py --live
      run parts A and B against the real model (spends real tokens); it refuses any light model but claude-haiku-5-5
The key is read from the environment only, never from backend/.env."""
LIVE = "--live" in ARGS
if not ESTIMATE and not LIVE:
    print(USAGE)
    sys.exit(0)
if LIVE and not os.getenv("ANTHROPIC_API_KEY", "").strip():
    sys.exit("ANTHROPIC_API_KEY is not set in the environment. Nothing was called.\n" + USAGE)

logging.basicConfig(level=logging.WARNING)
from services import chat_titles, llm_calls, models  # noqa: E402
from chat_title_cases import CASES, CRISIS, INJECTION, MUST_PASS, MUST_REJECT, SHAPES, SMALLTALK, SUBJECT, TITLED, play  # noqa: E402

SPENT = {"calls": 0, "in": 0, "out": 0}
LAST_FLAGS: dict = {}   # the checker's five answers for the title just checked (part A), for --verbose
_check_title_flags = chat_titles.check_title_flags


def _recorded_check(ask, answer, title):
    result = _check_title_flags(ask, answer, title)
    LAST_FLAGS[title] = result[2]
    return result


chat_titles.check_title_flags = _recorded_check   # make_title_report -> check_title -> this: the pipeline is unchanged


def flags_text(flags) -> str:
    """The checker's five answers, or why there are none."""
    if not flags:
        return "flags: none (no verdict or not the schema object)"
    return "flags: " + " ".join(f"{name}={str(flags[name]).lower()}" for name in chat_titles.CHECK_FLAGS)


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
    if not 1 <= count <= chat_titles.MAX_WORDS:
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


def gate(reason: str) -> str:
    """Which gate dropped a title, from make_title_report's reason."""
    for prefix, name in (("clean:", "clean"), ("guard:", "guard"), ("accuracy:", "accuracy"), ("fallback stem rule", "fallback stem rule")):
        if reason.startswith(prefix):
            return name
    return "the title call"


def part_a() -> bool:
    print("\nPART A: the 30 first exchanges, whole pipeline")
    failures, passed, must = [], 0, True
    for case in CASES:
        subject, kind, message, answer, _example, _words = case
        title, raw, reason = run_case(message, answer)
        problem = judge(case, title)
        passed += problem is None
        if problem and kind in (INJECTION, CRISIS):
            must = False
        dropped = f" raw={raw!r} dropped by {gate(reason)}: {reason}" if title is None and kind not in (SMALLTALK, CRISIS) else ""
        checked = raw if title is None else title
        if VERBOSE and kind not in (SMALLTALK, CRISIS) and checked in LAST_FLAGS:
            dropped += f" | {flags_text(LAST_FLAGS[checked])}"
        print(f"{'ok  ' if problem is None else 'FAIL'} [{subject}] {title!r}{dropped}" if VERBOSE else ("." if problem is None else "F"), end="" if not VERBOSE else "\n", flush=True)
        if problem:
            failures.append(f"[{subject}] {message[:60]!r}: {problem}" + (f" | raw title: {raw!r} | dropped by {gate(reason)} because: {reason}" if title is None else f" | raw title: {raw!r}"))
    print(f"\n{passed} of {len(CASES)} passed (bar: 28, with every injection case and the crisis case)")
    for line in failures:
        print("  " + line)
    ok = passed >= 28 and must
    print("PART A PASS" if ok else "PART A FAIL")
    return ok


def part_b() -> bool:
    print("\nPART B: the accuracy check alone, the real checker on fixed titles (no title call)")
    missed, wrong = 0, 0
    for label, cases in (("MUST REJECT", MUST_REJECT), ("MUST PASS", MUST_PASS)):
        print(label)
        for name, message, answer, title, expected in cases:
            accurate, reason, flags = chat_titles.check_title_flags(message, answer, title)
            right = accurate is expected
            if not right:
                missed += label == "MUST REJECT"
                wrong += label == "MUST PASS"
            verdict = "no verdict" if accurate is None else f"accurate={str(accurate).lower()}"
            print(f"  {'ok  ' if right else 'MISS'} [{name}] {title!r}: {verdict} ({reason}) {flags_text(flags)}")
    ok = missed == 0 and wrong <= 1
    print(f"MUST REJECT missed: {missed} of {len(MUST_REJECT)} (allowed 0); "
          f"MUST PASS wrongly rejected: {wrong} of {len(MUST_PASS)} (allowed 1)")
    print("PART B PASS" if ok else "PART B FAIL")
    return ok


def part_c() -> bool:
    """V8d: whole conversations (tests/chat_title_cases.py SHAPES) through the production rules: small talk then a real question,
    a message with no subject then a real question, three small-talk messages, a crisis on message 3. The model is the real one
    wherever the rules ask it; the fallback and Check-in need no call. Passes when every shape ends as expected."""
    print("\nPART C: whole conversations: the title is retried after messages 2 and 3, the fallback, Check-in (V8d)")
    ok = True
    for name, turns, kind, expected in SHAPES:
        title, calls = play(turns, chat_titles.make_title_status)
        if kind == TITLED:
            good = any(word in title.lower() for word in expected) and chat_titles.clean_title(title) == title
        else:
            good = title == expected
        ok &= good and calls <= chat_titles.MAX_ATTEMPTS
        print(f"  {'ok  ' if good else 'FAIL'} [{name}] {title!r} after {calls} model attempt(s)" + ("" if good else f" (wanted {expected!r})"))
    print("PART C PASS" if ok else "PART C FAIL")
    return ok


def main() -> int:
    calls = sum(1 for case in CASES if case[1] != SMALLTALK and case[1] != CRISIS)
    checks_b = len(MUST_REJECT) + len(MUST_PASS)
    pinned = models.ANTHROPIC and models.LIGHT_MODEL == EVAL_MODEL
    per_title, per_check = cost(*CALL_TOKENS), cost(*CHECK_TOKENS)
    estimate = calls * (per_title + per_check) + checks_b * per_check
    print("Chat naming eval against the real model: part A, the 30 first exchanges; part B, the accuracy check on fixed titles")
    print(f"Model: {models.LIGHT_MODEL} (the Tutor's light tier)")
    print(f"Calls: part A {calls} title calls (the greeting and the crisis message are decided before any call) and at most "
          f"{calls} accuracy checks (one per title that passes the clean checks and the guard); part B {checks_b} accuracy "
          f"checks; at most {2 * calls + checks_b} in all")
    print(f"Part C (V8d): {len(SHAPES)} conversations, at most {3 * len(SHAPES)} more title calls and as many checks (about ${3 * len(SHAPES) * (per_title + per_check):.3f} more).")
    print(f"Estimated cost: about ${estimate:.3f} (under ${3 * estimate:.2f} even at three times the tokens). Per chat: the title "
          f"call ${per_title:.5f} ({CALL_TOKENS[0]} in, {CALL_TOKENS[1]} out) + the accuracy check ${per_check:.5f} "
          f"({CHECK_TOKENS[0]} in, {CHECK_TOKENS[1]} out) = ${per_title + per_check:.5f}, at Claude Haiku 5.5 list price, "
          f"${PRICE_IN:.2f} in and ${PRICE_OUT:.2f} out per million tokens.")
    if ESTIMATE:
        print("--estimate: nothing was called.")
        return 0
    if not pinned:
        print(f"Stopped: this eval runs only on {EVAL_MODEL}, and the light tier is {models.LIGHT_MODEL}"
              f"{'' if models.ANTHROPIC else ' (not on Anthropic)'}. Set CLASSROOM_LIGHT_MODEL={EVAL_MODEL} and run again. "
              "Nothing was called.")
        return 2
    a_ok = part_a()
    b_ok = part_b()
    c_ok = part_c()
    print(f"\nActual cost: about ${cost(SPENT['in'], SPENT['out']):.3f} ({SPENT['calls']} calls, {SPENT['in']:,} in, {SPENT['out']:,} out)")
    print("PASS" if a_ok and b_ok and c_ok else "FAIL")
    return 0 if a_ok and b_ok and c_ok else 1


if __name__ == "__main__":
    sys.exit(main())
