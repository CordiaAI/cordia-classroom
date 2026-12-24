"""
Quiz router for CordiaClassroom.
Generates MCQ quizzes from study guide Q&A pairs and tracks attempts.
"""

import re
import hashlib
import json
import random
import logging
import threading
from fastapi import APIRouter, HTTPException, Header, Depends, Request
from rate_limit import ai_rate_limit, failed_sign_in, route_limit
from pydantic import BaseModel, Field
from typing import List, Literal, Optional
from database import get_supabase
from services.llm import explain_miss_briefly, get_openai_client, grade_written_answer, memory_hook
from services.llm_calls import chat
from services.models import current_user_id
from auth_utils import get_user_id
from ids import require_uuid
from services import print_items, retain, tutor_crisis, tutor_deadline
from services import blanks
from services.choice_shapes import conform, is_value, repair, shape
from services.distractor_check import giveaway, keep_valid, stem_overlap, trimmed_options
from services.entitlements import LIMITS, next_reset, plan_for, record, remaining, require, subscription_row, tier_for, upgrade_tier


logger = logging.getLogger(__name__)
router = APIRouter(prefix="/quiz", tags=["quiz"])


class QuizAnswer(BaseModel):
    """A single quiz answer with validation."""
    question_index: int = Field(..., ge=0, le=100)
    selected_index: int = Field(..., ge=0, le=10)
    is_correct: bool = False


class RetainAttempt(BaseModel):
    """A first try at one idea; the server re-checks it against the saved question."""
    concept: int = Field(..., ge=0, le=100)
    type: Literal["mc", "written", "fill", "matching"]
    response: str = Field(default="", max_length=4000)
    credit: Optional[float] = None
    token: Optional[str] = Field(default=None, max_length=128)
    self_marked: bool = False  # a typed answer the student counted as right after seeing the answer


class QuizSubmission(BaseModel):
    answers: List[QuizAnswer] = Field(default_factory=list, max_length=50)
    attempts: List[RetainAttempt] = Field(default_factory=list, max_length=100)
    # "Show if I'm right": after each question, or only when the whole quiz is submitted.
    feedback: Literal["each", "submit"] = "each"


class RetryResult(BaseModel):
    """"Retry my misses" after a When-I-submit quiz: how many missed ideas were cleared."""
    cleared: int = Field(..., ge=0, le=100)
    of: int = Field(..., ge=0, le=100)


class SessionRequest(BaseModel):
    types: List[Literal["mc", "written", "fill", "matching"]] = Field(default_factory=lambda: ["mc"], max_length=4)
    # How many questions to ask (picked at random); none asks every question. Order is always shuffled.
    count: Optional[int] = Field(default=None, ge=1, le=retain.MAX_QUIZ_QUESTIONS)
    # Learn (LEARN_LADDER_V2): Fill in the blank is charged once per Learn session when the student may
    # use it; with none left the session says so (fill_available false) instead of a 402, and Learn
    # masters in Written. Never an upgrade dialog mid-round.
    learn: bool = False


class WrittenAnswer(BaseModel):
    concept: int = Field(..., ge=0, le=100)
    answer: str = Field(..., min_length=1, max_length=4000)


class MissRequest(BaseModel):
    concept: int = Field(..., ge=0, le=100)
    chosen: str = Field(..., min_length=1, max_length=4000)


class PrintRequest(BaseModel):
    # The first printable-quiz clients' field: the same as write=["fill"], except that with none left it
    # answers 200 with fill_locked instead of a 402. A request with `write` is always the 402 kind.
    fill: bool = False
    # Types to write now when they aren't cached: the guide had too few ready matching terms, or
    # fill-in sentences are wanted. All of it is one AI quiz. Short answers are never written.
    write: List[Literal["fill", "matching"]] = Field(default_factory=list, max_length=2)


class RememberRequest(BaseModel):
    concept: int = Field(..., ge=0, le=100)
    previous: Optional[str] = Field(default=None, max_length=600)


def _parse_qa_pairs(text: str) -> list:
    """Parse Question 1: ... Answer 1: ... format into list of {question, answer}."""
    pairs = []
    lines = text.split('\n')
    current_q = None
    for line in lines:
        line = line.strip()
        q_match = re.match(r'^Q(\d+):\s*(.+)', line)
        a_match = re.match(r'^A(\d+):\s*(.+)', line)
        if q_match:
            current_q = q_match.group(2).strip()
        elif a_match and current_q:
            pairs.append({"question": current_q, "answer": a_match.group(2).strip()})
            current_q = None
    return pairs


# Abbreviations whose closing period stays (see choice_text).
_KEEP_PERIOD = {"etc", "vs", "inc", "jr", "sr", "dr", "st", "mr", "mrs", "ms", "no", "approx", "co", "ltd", "al"}


def choice_text(text) -> str:
    """One choice as shown: without a lone closing period. The correct answer is the guide's own
    sentence ("... in the mitochondria.") while wrong choices are written without one, so the period
    gave the answer away. Abbreviations ("etc.", "U.S.") and ellipses keep theirs. Mirrors
    web/lib/retainEngine.mjs choiceText; grading ignores periods either way."""
    value = str(text if text is not None else "").strip()
    if not value.endswith(".") or value.endswith(".."):
        return value
    last = value[:-1].split()[-1] if value[:-1].split() else ""
    if "." in last or last.lower() in _KEEP_PERIOD:
        return value
    return value[:-1].rstrip()


def _choices(answer: str, distractors: list, rng=None, seed=None) -> tuple:
    """(options, correct_index): the answer and its distractors with matching endings, shuffled,
    dropping a distractor that becomes the answer once the period goes. rng: a seeded Random for
    a quiz that must come out the same every time (another student's version of a shared guide).
    seed: the question's text; its choices are placed the same way every time it is built, with
    every position equally likely across questions."""
    shown = choice_text(answer)
    rest, seen = [], {shown.casefold()}
    for value in distractors:
        value = choice_text(value)
        if value and value.casefold() not in seen:
            seen.add(value.casefold())
            rest.append(value)
    options = [shown, *rest]
    if seed is not None and rng is None:
        rng = random.Random(int(hashlib.sha256(str(seed).encode("utf-8")).hexdigest()[:16], 16))
    (rng or random).shuffle(options)
    return options, options.index(shown)


def even_choices(question: dict) -> dict:
    """A saved question with its choices' endings matched (quizzes saved before this kept them),
    and, when the answer is a year, date or amount, every wrong choice written the same way
    (choice_shapes.repair; the right answer and its position never change)."""
    options = question.get("options")
    if not isinstance(options, list):
        return question
    shown = [choice_text(option) for option in options]
    return {**question, "options": repair(question.get("question") or "", shown, question.get("correct_index"))}


def _other_answers(qa_pairs: list, index: int) -> list:
    """Return distinct guide answers, closest in length to the correct answer."""
    answer = qa_pairs[index]["answer"]
    seen = {answer.casefold()}
    candidates = []
    for candidate in qa_pairs:
        value = candidate["answer"].strip()
        key = value.casefold()
        if value and key not in seen:
            seen.add(key)
            candidates.append(value)
    return sorted(candidates, key=lambda value: abs(len(value) - len(answer)))


def _not_longest(answer: str, chosen: list, pool: list) -> list:
    """Keep the correct answer from being the visibly longest option.

    If no chosen distractor is at least 90% of the answer's length, swap the shortest one for
    the closest-length pool value that is (when the pool has one)."""
    if not chosen or any(len(str(value)) >= 0.9 * len(answer) for value in chosen):
        return chosen
    taken = {str(value).casefold() for value in chosen} | {answer.casefold()}
    longer = sorted((str(value).strip() for value in pool if len(str(value).strip()) >= 0.9 * len(answer) and str(value).strip().casefold() not in taken),
                    key=lambda value: len(value) - len(answer))
    if not longer:
        return chosen
    shortest = min(range(len(chosen)), key=lambda i: len(str(chosen[i])))
    return [longer[0] if i == shortest else value for i, value in enumerate(chosen)]


def _same_kind(answer: str, values: list) -> list:
    kind = shape(answer).kind
    return [value for value in values if shape(value).kind == kind]


def _standard_questions(qa_pairs: list, rng=None) -> list:
    """Build an instant free Retain quiz from answers already in the guide. Wrong choices look like
    the answer: a date gets dates in its style (made up nearby when the guide has too few), and a
    short term gets short terms before longer answers (services/choice_shapes.py). A pair's
    idea_id rides along; rng (a seeded Random) makes the same quiz every time."""
    rng = rng or random
    questions = []
    others = _pairs(qa_pairs)
    for index, pair in enumerate(qa_pairs):
        answer = pair["answer"]
        candidates = _free_candidates(qa_pairs, index, others)
        if is_value(answer):
            distractors = conform(answer, [], candidates, seed=pair["question"])
        else:
            same = _same_kind(answer, candidates)
            shortlist = same[:min(6, len(same))]
            picked = conform(answer, rng.sample(shortlist, min(3, len(shortlist))), candidates, seed=pair["question"])
            distractors = _not_longest(answer, picked, same or [c for c in candidates if not is_value(c)])
        if not distractors:
            continue
        options, correct_index = _choices(answer, distractors, rng, seed=pair["question"])
        questions.append({
            "question": pair["question"],
            "options": options,
            "correct_index": correct_index,
            **({"idea_id": pair["idea_id"]} if pair.get("idea_id") else {}),
        })
    return questions


def _free_candidates(qa_pairs: list, index: int, others: list) -> list:
    """Wrong-choice candidates for a free question: the guide's other answers that pass the
    distractor check first, then (only to reach three) the ones it rejected. A free quiz's wrong
    choices all come from the guide's own answers, so when every answer is a description the check
    rejects them all; topping up keeps the question instead of dropping it."""
    pair = qa_pairs[index]
    kept, rejected = keep_valid(_other_answers(qa_pairs, index), pair["question"], pair["answer"], others)
    return kept if len(kept) >= 3 else kept + rejected[:3 - len(kept)]


def _pairs(qa_pairs: list) -> list:
    return [(pair["question"], pair["answer"]) for pair in qa_pairs]


def _balanced_distractors(answer: str, generated: list, fallback: list, seed: str = "") -> list:
    """Prefer distinct model choices close to the correct answer's visible length, in the answer's
    format: a year, date or amount only ever gets the same kind of value written the same way
    (off-format model choices are rewritten or replaced), and text prefers text of its own kind."""
    if is_value(answer):
        return conform(answer, generated, fallback, seed=seed or answer)
    generated = [str(value) for value in generated]
    same_generated, same_fallback = _same_kind(answer, generated), _same_kind(answer, fallback)
    lower = max(1, round(len(answer) * 0.65))
    upper = max(lower, round(len(answer) * 1.35))
    seen = {answer.casefold()}
    accepted = []

    def add(values, enforce_length=False):
        for raw in values:
            value = str(raw).strip()
            key = value.casefold()
            if not value or key in seen:
                continue
            if enforce_length and not lower <= len(value) <= upper:
                continue
            seen.add(key)
            accepted.append(value)
            if len(accepted) == 3:
                return

    add(same_generated, enforce_length=True)
    add(same_fallback, enforce_length=True)
    add(sorted([*same_generated, *same_fallback], key=lambda value: abs(len(str(value)) - len(answer))))
    text = [value for value in [*generated, *fallback] if not is_value(value)]
    add(sorted(text, key=lambda value: abs(len(str(value)) - len(answer))))
    return _not_longest(answer, accepted[:3], [*same_generated, *same_fallback] or text)


def _replacement_distractors(client, wanted: list, pairs: list) -> dict:
    """{question: [new wrong choices]} from Haiku for the questions in `wanted` ({"question",
    "answer", "have"}). Every choice is checked again by the caller; {} when the call fails."""
    guide = "\n".join(f"Q: {question}\nA: {answer}" for question, answer in pairs)
    needs = "\n".join(
        f"{i}. Q: {item['question']}\n   Correct answer: {item['answer']}\n   Needs: {3 - len(item['have'])}"
        + (f"\n   Already used: {' | '.join(item['have'])}" if item["have"] else "")
        + (f"\n   Note: {item['note']}" if item.get("note") else "")
        for i, item in enumerate(wanted)
    )
    prompt = f"""Write replacement wrong answer choices for the numbered quiz questions below.
Return a JSON object {{"items": [{{"id": <number>, "distractors": [...]}}]}} with as many choices as each item needs.

Rules:
1. Each choice is false for its question, plausible to a student with an incomplete understanding, and matches the correct answer's form, specificity and approximate length, and reuses the question's own wording as much as the correct answer does.
2. Never use the correct answer of any question in the guide (or a rewording of one), and never write a statement about another question's subject.
3. Stay within the question's own topic. No "None of the above", "All of the above" or filler.
4. Don't repeat a choice listed under "Already used".

The guide's questions and answers:
{guide}

Questions that need choices:
{needs}"""
    try:
        response = chat(client, "quiz_distractors_fix",
                        messages=[{"role": "system", "content": "Write quiz answer choices. Return valid JSON only."},
                                  {"role": "user", "content": prompt}],
                        temperature=0.5, response_format={"type": "json_object"})
        items = json.loads(response.choices[0].message.content or "{}").get("items", [])
    except Exception:
        logger.warning("Replacement distractors unavailable", exc_info=True)
        return {}
    out = {}
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict) or not isinstance(item.get("distractors"), list):
            continue
        try:
            index = int(item.get("id"))
        except (TypeError, ValueError):
            continue
        if 0 <= index < len(wanted):
            out[wanted[index]["question"]] = [str(value).strip() for value in item["distractors"] if str(value).strip()]
    return out


def _top_up(client, questions: list, pairs: list, targets: Optional[set] = None) -> list:
    """Questions left with fewer than three wrong choices once rejected ones were dropped get new
    ones from Haiku, checked the same way (distractor_check). `pairs` is every (question, answer) in
    the guide; `targets` limits which questions may be topped up (default: all, including guide
    questions that had no usable choice at all). A question still without a wrong choice stays out.
    Returns the questions in guide order."""
    built = {question["question"]: question for question in questions}
    wanted = []
    for question, answer in pairs:
        if targets is not None and question not in targets:
            continue
        current = built.get(question)
        have = [] if current is None else [str(option) for i, option in enumerate(current["options"]) if i != current["correct_index"]]
        if len(have) < 3:
            wanted.append({"question": question, "answer": answer, "have": have})
    if wanted:
        fresh = _replacement_distractors(client, wanted, pairs)
        for item in wanted:
            question, answer, have = item["question"], item["answer"], item["have"]
            seen = {choice_text(value).casefold() for value in [answer, *have]}
            extra = []
            for value in keep_valid(fresh.get(question, []), question, answer, pairs)[0]:
                key = choice_text(value).casefold()
                if key and key not in seen:
                    seen.add(key)
                    extra.append(value)
            if not extra:
                continue
            options, correct_index = _choices(answer, (have + extra)[:3], seed=question)
            built[question] = {**built.get(question, {}), "question": question, "options": options, "correct_index": correct_index}
    order = [question for question, _ in pairs]
    return sorted((question for question in built.values() if len(question.get("options") or []) >= 2),
                  key=lambda question: order.index(question["question"]) if question["question"] in order else len(order))


_GIVEAWAY_NOTES = {
    "length": "The correct answer is much longer than wrong choices should be; write choices of about its length.",
    "overlap": "The question repeats the correct answer's key words ({words}); the wrong choices should use that same wording too.",
}


def _fix_giveaways(client, questions: list, pairs: list, only: Optional[set] = None) -> tuple:
    """(questions, changed): a right choice that is easy to spot without knowing it is repaired.
    Clearly the longest: cut to its core claim (its first sentence) when that fixes it. Still a
    giveaway, or repeating the question's own distinctive words: its wrong choices are written
    again (one Haiku request for all of them, checked like any wrong choice) and kept only when the
    new set is no longer a giveaway. The right answer is never reworded beyond that cut. `only`
    limits which questions are looked at (by question text)."""
    fixed, pending = list(questions), []
    for position, question in enumerate(fixed):
        if not isinstance(question, dict) or (only is not None and question.get("question") not in only):
            continue
        options, index = question.get("options"), question.get("correct_index")
        reason = giveaway(question.get("question") or "", options, index)
        if not reason:
            continue
        cut = trimmed_options(options, index)
        if cut is not options:
            fixed[position] = question = {**question, "options": cut}
            reason = giveaway(question.get("question") or "", cut, index)
        if reason:
            pending.append((position, reason))
    if pending:
        wanted = []
        for position, reason in pending:
            question = fixed[position]
            answer = str(question["options"][question["correct_index"]])
            words = ", ".join(stem_overlap(question["question"], answer, [o for i, o in enumerate(question["options"]) if i != question["correct_index"]]))
            wanted.append({"question": question["question"], "answer": answer, "have": [], "note": _GIVEAWAY_NOTES[reason].format(words=words)})
        fresh = _replacement_distractors(client, wanted, pairs)
        for (position, _), item in zip(pending, wanted):
            question = fixed[position]
            valid = keep_valid(fresh.get(item["question"], []), item["question"], item["answer"], pairs)[0]
            distractors = _balanced_distractors(item["answer"], valid, [], seed=item["question"])
            if len(distractors) < 3:
                continue
            options, correct_index = _choices(item["answer"], distractors, seed=item["question"])
            if not giveaway(item["question"], options, correct_index):
                fixed[position] = {**question, "options": options, "correct_index": correct_index}
    changed = sum(1 for before, after in zip(questions, fixed) if before is not after)
    return fixed, changed


def _save_quiz(supabase, guide_id: str, user_id: str, questions: list) -> None:
    """Attach the quiz to its guide so returning to Retain shows the same questions."""
    try:
        supabase.table("study_guides") \
            .update({"quiz_questions": questions}) \
            .eq("id", guide_id) \
            .eq("user_id", user_id) \
            .execute()
    except Exception:
        logger.warning("Failed to cache quiz questions for guide %s", guide_id, exc_info=True)


def _guide_columns(supabase, guide_id: str, user_id: str, columns: str) -> dict:
    result = supabase.table("study_guides").select(columns).eq("id", guide_id).eq("user_id", user_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail="Guide not found")
    return result.data[0]


def _quiz_for_guide(guide_id: str, authorization: str, regenerate: bool = False):
    """Load or generate a Retain quiz, optionally replacing saved distractors."""
    require_uuid(guide_id, "guide ID")
    user_id = get_user_id(authorization)
    return {"questions": _load_quiz(get_supabase(), guide_id, user_id, regenerate)[0]}


CHOICES_VERSION = 2  # questions checked (and, if needed, rebuilt) by _rebuild_standouts


def _stands_out(question: dict) -> bool:
    """Whether a saved question's right answer is easy to spot without knowing it: a different
    kind of thing from the wrong ones (a year among phrases, a phrase among years), or clearly
    the longest option. These are the quizzes built before every wrong choice came from the model."""
    options = question.get("options") or []
    index = question.get("correct_index")
    if not isinstance(index, int) or not 0 <= index < len(options) or len(options) < 2:
        return False
    answer = str(options[index])
    wrong = [str(option) for i, option in enumerate(options) if i != index]
    if is_value(answer) != is_value(wrong[0]) or any(is_value(value) != is_value(wrong[0]) for value in wrong):
        return True
    longest = max(len(value) for value in wrong)
    return len(answer) > longest * 1.35 and len(answer) - longest >= 8


def _rebuild_standouts(supabase, guide_id: str, user_id: str, questions: list) -> list:
    """Old cached quizzes, fixed lazily: questions whose answer stands out get model-written wrong
    choices once (Haiku, checked like new ones) and are marked so it is tried only once. A question
    the model can't fix keeps its old choices. A quiz with nothing standing out is never written."""
    standouts = [q for q in questions if isinstance(q, dict) and q.get("choices_v") != CHOICES_VERSION and _stands_out(q)]
    if not standouts:
        return questions  # the usual case: nothing to fix, nothing written
    pairs = [(q["question"], str(q["options"][q["correct_index"]])) for q in questions
             if isinstance(q, dict) and isinstance(q.get("correct_index"), int) and 0 <= q["correct_index"] < len(q.get("options") or [])]
    fixed = {}
    if standouts:
        wanted = [{"question": q["question"], "answer": str(q["options"][q["correct_index"]]), "have": []} for q in standouts]
        try:
            fresh = _replacement_distractors(get_openai_client(), wanted, pairs)
        except Exception:
            logger.warning("Choice rebuild unavailable", exc_info=True)
            return questions  # try again next time
        for item in wanted:
            valid = keep_valid(fresh.get(item["question"], []), item["question"], item["answer"], pairs)[0]
            distractors = _balanced_distractors(item["answer"], valid, [], seed=item["question"])
            if len(distractors) >= 2:
                options, correct_index = _choices(item["answer"], distractors, seed=item["question"])
                fixed[item["question"]] = {"options": options, "correct_index": correct_index}
    tried = {q["question"] for q in standouts}
    out = [({**q, **fixed.get(q["question"], {}), "choices_v": CHOICES_VERSION} if isinstance(q, dict) and q["question"] in tried else q)
           for q in questions]
    try:
        _save_quiz(supabase, guide_id, user_id, out)
    except Exception:
        logger.warning("Rebuilt choices not saved", exc_info=True)
    return out


_DISTRACTOR_PROMPT = """For each question and answer below, write exactly 3 wrong answer choices.
Return a JSON object {{"items": [...]}} with one element per pair, in order, each {{"distractors": [wrong1, wrong2, wrong3]}}.

Every wrong choice must:
1. Be the same type of thing as the correct answer (a person for a person, a term for a term, a date for a date, a process for a process) in the same grammatical form, level of detail and format, within about 20% of its length. Dates, years, numbers, percentages and amounts get the same kind of value written the same way (for "July 4, 1776": "June 21, 1788", never "1788" or "the late 1700s"). The correct answer must never stand out as the longest, most specific or only precisely worded option, and the question's own key words must appear in the wrong choices as often as in the correct one.
2. Be plausible to a student who half-knows the material: a common confusion, an incorrect mechanism or relationship, incorrect terminology, value, actor, direction or sequence, or the answer with one essential factor missing or altered. Use a different mistake for each of the three.
3. Be unambiguously false for this question. Never a rewording of the correct answer, never another question's answer, and never a true statement.
4. Stay in the same topic as the question. No "None of the above", "All of the above", "Both A and B" or filler.

{pairs}

Return ONLY the JSON object."""


def _load_quiz(supabase, guide_id: str, user_id: str, regenerate: bool = False) -> tuple:
    """(questions, saved): the guide's Retain quiz, built on first use. saved is False only
    when the questions are an unsaved fallback, so the next visit retries the model's choices."""
    # A quiz is generated once, then stays attached to its guide until the user regenerates it.
    # Read the small question set first; the guide text is only needed to build one.
    if not regenerate:
        cached = _guide_columns(supabase, guide_id, user_id, "quiz_questions").get("quiz_questions")
        if cached:
            return _rebuild_standouts(supabase, guide_id, user_id, [even_choices(q) if isinstance(q, dict) else q for q in cached]), True

    study_guide_text = _guide_columns(supabase, guide_id, user_id, "study_guide").get("study_guide", "")
    if not study_guide_text:
        raise HTTPException(status_code=400, detail="No study guide content to generate quiz from")

    qa_pairs = _parse_qa_pairs(study_guide_text)
    if not qa_pairs:
        raise HTTPException(status_code=400, detail="No Q&A pairs found in study guide")

    qa_pairs = retain.spread(qa_pairs)  # a long guide is quizzed from its whole length, not its first 50 pairs

    # Every quiz's wrong choices come from the model (Haiku, quiz_distractors), so they look like
    # the answer (feedback 12). A paid allowance is still counted; an explicit "Refresh answer
    # choices" at 0 remains a paid action and opens the upgrade.
    counted = remaining(user_id, "ai_quiz") > 0
    if regenerate and not counted:
        require(user_id, "ai_quiz")
    qa_text = "\n".join(f"Q: {p['question']}\nA: {p['answer']}" for p in qa_pairs)

    # JSON mode keeps escaping valid (e.g. LaTeX backslashes in math guides). An unusable reply
    # falls back to guide-derived choices, unsaved, so the next visit asks the model again.
    try:
        client = get_openai_client()
        response = chat(client, "quiz_distractors",
            messages=[
                {"role": "system", "content": "Write quiz answer choices. Return valid JSON only."},
                {"role": "user", "content": _DISTRACTOR_PROMPT.format(pairs=qa_text)},
            ],
            temperature=0.5,
            response_format={"type": "json_object"},
        )
        distractors_list = json.loads(response.choices[0].message.content or "{}").get("items", [])
    except Exception:
        logger.warning(f"Distractors unavailable for guide {guide_id}; using guide-derived options", exc_info=True)
        distractors_list = []
    if not isinstance(distractors_list, list) or not distractors_list:
        questions = _standard_questions(qa_pairs)
        if not questions:
            raise HTTPException(status_code=502, detail="Could not create balanced Retain options")
        return questions, False

    questions = []
    others = _pairs(qa_pairs)
    for i, pair in enumerate(qa_pairs):
        correct_answer = pair["answer"]
        item = distractors_list[i] if i < len(distractors_list) and isinstance(distractors_list[i], dict) else {}
        generated = item.get("distractors", [])
        if not isinstance(generated, list):
            generated = []
        # A wrong choice that is another question's answer, or answers another question, is dropped
        # here and replaced by the model below (_top_up), never shown. No guide answers fill in.
        distractors = _balanced_distractors(
            correct_answer,
            keep_valid([str(value) for value in generated], pair["question"], correct_answer, others)[0],
            [],
            seed=pair["question"],
        )
        if not distractors:
            continue
        options, correct_index = _choices(correct_answer, distractors, seed=pair["question"])
        questions.append({"question": pair["question"], "options": options, "correct_index": correct_index})

    questions = [{**q, "choices_v": CHOICES_VERSION} for q in _fix_giveaways(client, _top_up(client, questions, others), others)[0]]
    if not questions:
        raise HTTPException(status_code=502, detail="Could not create balanced Retain options")
    tutor_deadline.raise_if_expired()  # a Tutor press past its cap saves and charges nothing (no-op elsewhere)
    _save_quiz(supabase, guide_id, user_id, questions)

    # A guide's first quiz is charged once, even if the save-time warm-up and a first Learn race.
    if counted:
        tutor_deadline.raise_if_expired()
        record(user_id, "ai_quiz", None if regenerate else f"first:{guide_id}")
    return questions, True


def prewarm_quiz(guide_id: str, user_id: str) -> None:
    """Build a just-saved guide's Retain quiz so the first Learn opens instantly.

    Only for accounts with more AI quizzes than the free monthly preview: a free student keeps
    that one AI quiz for the guide they choose to study (their first Learn builds it, as before).
    """
    current_user_id.set(user_id)  # usage rows name the student, as in a request
    try:
        if remaining(user_id, "ai_quiz") <= LIMITS["free"]["ai_quiz"]:
            return
        supabase = get_supabase()
        _load_quiz(supabase, guide_id, user_id)
        if blanks.learn_ladder_v2():
            # Next to the wrong-answer options: the Fill in the blank span for each question.
            blanks.ensure_blanks(supabase, guide_id, user_id)
    except Exception:
        # The first Learn simply builds it instead.
        logger.warning("Quiz warm-up failed for guide %s", guide_id, exc_info=True)


def start_quiz_warmup(guide: Optional[dict], user_id: str) -> None:
    """After a guide with Q&A is saved, build its quiz on a background thread (never delays the save)."""
    guide = guide or {}
    if guide.get("id") and _parse_qa_pairs(guide.get("study_guide") or ""):
        threading.Thread(target=prewarm_quiz, args=(guide["id"], user_id), daemon=True).start()


@router.post("/{guide_id}/regenerate", dependencies=[Depends(ai_rate_limit())])
def regenerate_quiz(guide_id: str, authorization: str = Header(default="")):
    """Replace the current distractors using the user's plan rules."""
    return _quiz_for_guide(guide_id, authorization, regenerate=True)


def _saved_questions(supabase, guide_id: str, user_id: str) -> list:
    result = supabase.table("study_guides").select("quiz_questions") \
        .eq("id", guide_id).eq("user_id", user_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail="Guide not found")
    questions = result.data[0].get("quiz_questions")
    if not isinstance(questions, list) or not questions:
        raise HTTPException(status_code=409, detail="Start Retain again to load this guide's questions")
    return questions


# Someone else's guide (Stage 4): routers/study.py registers how to find the version a student is
# on. Registered rather than imported so the guide save path (also the MCP worker's) never reaches
# the visibility and class-membership code; with nothing registered, other people's guides are 404s.
_viewer_lookup = None


def set_viewer_lookup(lookup) -> None:
    global _viewer_lookup
    _viewer_lookup = lookup


def _viewer_questions(supabase, guide_id: str, user_id: str) -> tuple:
    """(questions, content) for someone else's guide the student may study: the version they're on,
    built the same way every time and never saved to the author's guide. Otherwise the usual 404."""
    if _viewer_lookup is None:
        raise HTTPException(status_code=404, detail="Guide not found")
    questions, content = _viewer_lookup(supabase, guide_id, user_id)
    if not questions:
        raise HTTPException(status_code=400, detail="This guide has no questions to quiz yet")
    return questions, content


def _questions_for(supabase, guide_id: str, user_id: str) -> tuple:
    """(questions, is_viewer): the owner's saved quiz, or a studier's version of someone else's."""
    try:
        return _saved_questions(supabase, guide_id, user_id), False
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
    return _viewer_questions(supabase, guide_id, user_id)[0], True


@router.post("/{guide_id}/session", dependencies=[Depends(ai_rate_limit())])
def start_session(guide_id: str, body: SessionRequest, authorization: str = Header(default="")):
    """The questions plus which format asks each idea, from the types the student turned on."""
    require_uuid(guide_id, "guide ID")
    user_id = get_user_id(authorization)
    supabase = get_supabase()
    viewer = False
    try:
        questions, saved = _load_quiz(supabase, guide_id, user_id)
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        # Someone else's shared guide: the version this student is on (AI use is theirs).
        questions, _ = _viewer_questions(supabase, guide_id, user_id)
        saved, viewer = True, True
    if not saved:
        # Answers are checked against the saved questions, so a session always starts from them.
        _save_quiz(supabase, guide_id, user_id, questions)
    if body.learn and blanks.learn_ladder_v2():
        return _learn_session(supabase, guide_id, user_id, questions, body.types, viewer=viewer)
    # A random set of the size the student chose, asked in random order. Only those questions count
    # toward Pro types and the score (submit divides by the questions answered).
    cards = retain.shuffled_cards(retain.plan_session(questions, body.types, retain.pick_questions(questions, body.count)))
    uses_pro_types = any(card["type"] in retain.PRO_TYPES for card in cards)
    if uses_pro_types:
        require(user_id, "retain_types")
        record(user_id, "retain_types")
    return {
        "questions": questions,
        "cards": cards,
        "types": sorted({card["type"] for card in cards}),
        "pro": plan_for(subscription_row(user_id)) == "pro",
    }


def _learn_session(supabase, guide_id: str, user_id: str, questions: list, types: list, viewer: bool = False) -> dict:
    """Learn's session: the questions, whether Fill in the blank is available (charged once here when
    asked for, as Quiz charges its Pro types), and blanks built in the background for older guides
    (only the owner's: a studier never writes to someone else's guide)."""
    fill_available = False
    if "fill" in types and remaining(user_id, "retain_types") > 0:
        require(user_id, "retain_types")
        record(user_id, "retain_types")
        fill_available = True
    building = blanks.start_blanks(supabase, guide_id, user_id, questions) if fill_available and not viewer else False
    return {
        "questions": questions,
        "cards": [],
        "types": [],
        "pro": plan_for(subscription_row(user_id)) == "pro",
        "fill_available": fill_available,
        "blanks_building": building,
    }


@router.post("/{guide_id}/refresh-choices", dependencies=[Depends(ai_rate_limit())])
def refresh_choices(guide_id: str, authorization: str = Header(default="")):
    """"Refresh answer choices": the saved quiz is checked again and only the wrong choices that are
    another question's answer, or answer another question, are replaced. It runs when the student
    asks; saved quizzes are never rewritten on their own. A question whose bad choices can't be
    replaced keeps its old ones."""
    require_uuid(guide_id, "guide ID")
    user_id = get_user_id(authorization)
    supabase = get_supabase()
    questions = _saved_questions(supabase, guide_id, user_id)
    pairs = [(str(q.get("question") or ""), retain.concept_answer(q)) for q in questions if isinstance(q, dict)]
    trimmed, flagged = {}, set()
    for question in questions:
        if not isinstance(question, dict) or not isinstance(question.get("options"), list):
            continue
        text, answer = str(question.get("question") or ""), retain.concept_answer(question)
        wrong = [str(option) for i, option in enumerate(question["options"]) if i != question.get("correct_index")]
        kept, rejected = keep_valid(wrong, text, answer, pairs)
        if rejected:
            flagged.add(text)
            trimmed[text] = {**question, "options": [answer, *kept], "correct_index": 0}
    # A right choice that is the longest by a clear margin, or that repeats the question's own words,
    # is a giveaway too (distractor_check.giveaway): repaired here like a rejected wrong choice.
    standing = {str(q.get("question") or "") for q in questions
                if isinstance(q, dict) and giveaway(str(q.get("question") or ""), q.get("options"), q.get("correct_index"))}
    if not flagged and not standing:
        return {"changed": 0, "questions": questions}
    require(user_id, "light")
    client = get_openai_client()
    fixed = {q["question"]: q for q in _top_up(client, list(trimmed.values()), pairs, targets=flagged)} if flagged else {}
    updated = []
    for question in questions:
        text = str(question.get("question") or "") if isinstance(question, dict) else ""
        replacement = fixed.get(text) if text in flagged else None
        if replacement and len(replacement["options"]) >= min(3, len(question["options"])):
            updated.append({**question, "options": replacement["options"], "correct_index": replacement["correct_index"]})
        else:
            updated.append(question)
    updated, _ = _fix_giveaways(client, updated, pairs, only=standing)
    changed = sum(1 for before, after in zip(questions, updated) if before != after)
    if changed:
        _save_quiz(supabase, guide_id, user_id, updated)
    record(user_id, "light")
    return {"changed": changed, "flagged": len(flagged | standing), "questions": updated}


def _print_write(client, pairs: list, indexes: list, prompt: str, build) -> Optional[list]:
    """Checked items written by Haiku (task print_fill) from the guide's Q/A, or None when the call fails."""
    if not indexes:
        return []
    try:
        response = chat(client, "print_fill",
                        messages=[{"role": "system", "content": "Write printed-test items. Return valid JSON only."},
                                  {"role": "user", "content": prompt}],
                        temperature=0.3, response_format={"type": "json_object"})
        generated = json.loads(response.choices[0].message.content or "{}").get("items", [])
    except Exception:
        logger.warning("Printed-test items unavailable", exc_info=True)
        return None
    return build(pairs, indexes, generated)


def _print_fill(client, pairs: list) -> Optional[list]:
    """Checked fill-in items written by Haiku from the guide's Q/A, or None when the call fails."""
    indexes = print_items.fill_candidates(pairs)
    return _print_write(client, pairs, indexes, print_items.fill_prompt(pairs, indexes) if indexes else "", print_items.fill_items)


def _print_matching(client, pairs: list) -> Optional[list]:
    indexes = print_items.matching_candidates(pairs)
    return _print_write(client, pairs, indexes, print_items.matching_prompt(pairs, indexes) if indexes else "", print_items.matching_items)


# What each writable type is cached under, and what writes it.
_PRINT_WRITERS = {
    "fill": ("fill", lambda client, pairs: _print_fill(client, pairs)),
    "matching": ("ai_matching", lambda client, pairs: _print_matching(client, pairs)),
}


def _can_write(user_id: str) -> bool:
    """Whether the student has an AI quiz left. Only a count we could read and found at zero says no:
    if the plan lookup hiccups the sheet still offers to write, and the write itself checks again."""
    try:
        return remaining(user_id, "ai_quiz") > 0
    except Exception:
        logger.warning("Could not read AI quiz allowance for print items", exc_info=True)
        return True


def _print_upgrade(user_id: str) -> dict:
    """With no AI quiz left: the plan that gives more ({"upgrade_tier": None} on the top plan, so the
    sheet leaves Upgrade out). Nothing when the plan can't be read: the sheet then offers Upgrade."""
    try:
        return {"upgrade_tier": upgrade_tier(tier_for(subscription_row(user_id)), "ai_quiz")}
    except Exception:
        logger.warning("Could not read the plan for print items", exc_info=True)
        return {}


@router.post("/{guide_id}/print-items", dependencies=[Depends(ai_rate_limit())])
def printable_items(guide_id: str, body: PrintRequest, authorization: str = Header(default="")):
    """Everything a printable quiz can use, per type, from the guide's own questions and answers.
    Multiple choice comes from the saved quiz (built first if the guide has none yet); ready matching
    terms and short-answer questions are picked without AI, and short answers are only ever the
    guide's own stored questions (the ones Quiz can ask in Written). Fill-in sentences, and matching terms beyond the ready ones, are
    written by Haiku only when asked for (write) and not cached yet. Everything written in one request counts as one AI quiz, and with none left that
    request is a 402 before any AI spend (the free types come from a request without write). Written
    items are cached on the guide, so reprinting or changing the format reuses them."""
    require_uuid(guide_id, "guide ID")
    user_id = get_user_id(authorization)
    supabase = get_supabase()
    row = _guide_columns(supabase, guide_id, user_id, "title, folder_id, study_guide, print_items")
    pairs = _parse_qa_pairs(row.get("study_guide") or "")
    if len(pairs) < 2:
        raise HTTPException(status_code=400, detail="This guide needs questions and answers before it can be printed.")
    mc, flagged = print_items.multiple_choice(_load_quiz(supabase, guide_id, user_id)[0], pairs)
    cache = print_items.cached(row.get("print_items"), pairs)
    items = {"v": print_items.VERSION, "source": print_items.source_hash(pairs),
             "matching": print_items.matching(pairs), "short": print_items.short_answer(pairs)}
    for key, _writer in _PRINT_WRITERS.values():
        if cache.get(key):  # a cached empty list is no result: the next print may try again
            items[key] = cache[key]
    wanted = set(body.write) | ({"fill"} if body.fill else set())
    candidates = {"fill": print_items.fill_candidates(pairs), "matching": print_items.matching_candidates(pairs)}
    to_write = [kind for kind in _PRINT_WRITERS if kind in wanted and _PRINT_WRITERS[kind][0] not in items and candidates[kind]]
    fill_locked = False
    if body.fill and not body.write and "fill" in to_write and not _can_write(user_id):
        to_write.remove("fill")  # an old client asking only for fill-in sentences gets a 200 and fill_locked
        fill_locked = True
    write_failed = []
    if to_write:
        require(user_id, "ai_quiz")  # a 402 with the plan's limit details, like a Quiz refresh, before any AI spend
        client = get_openai_client()
        wrote = False
        for kind in to_write:
            key, writer = _PRINT_WRITERS[kind]
            written = writer(client, pairs)
            if not written:
                # The call failed (None) or nothing it wrote passed the checks ([]): nothing is saved,
                # so the next print can try again, and nothing is charged for it.
                write_failed.append(kind)
            else:
                items[key] = written
                wrote = True
        if wrote:
            record(user_id, "ai_quiz")
    if items != cache:
        try:
            supabase.table("study_guides").update({"print_items": items}).eq("id", guide_id).eq("user_id", user_id).execute()
        except Exception:
            logger.warning("Could not cache print items for guide %s", guide_id, exc_info=True)
    class_name = ""
    if row.get("folder_id"):
        folder = supabase.table("folders").select("name").eq("id", row["folder_id"]).eq("user_id", user_id).execute().data or []
        class_name = (folder[0].get("name") if folder else "") or ""
    can_write = _can_write(user_id)
    return {
        "title": row.get("title") or "",
        "class_name": class_name,
        "mc": mc,
        "mc_flagged": flagged,
        "matching": [*items["matching"], *items.get("ai_matching", [])],
        "short": items["short"],
        "fill": items.get("fill"),
        "fill_possible": len(candidates["fill"]),
        # How many more the guide could have written, while not yet written: 0 once they are.
        "matching_possible": 0 if "ai_matching" in items else len(candidates["matching"]),
        # Whether a write would go ahead, so the sheet can say so before anything is requested.
        "can_write": can_write,
        # When it can't: the date the plan's AI quizzes come back, for the sheet's "Resets Dec 1".
        "resets_at": None if can_write else next_reset(),
        **({} if can_write else _print_upgrade(user_id)),
        "fill_locked": fill_locked,
        "write_failed": write_failed,
    }


@router.post("/{guide_id}/grade")
def grade_written(guide_id: str, body: WrittenAnswer, authorization: str = Header(default=""), request: Request = None):
    """Mark one written answer with full, partial or no credit, signed so the score can be trusted."""
    require_uuid(guide_id, "guide ID")
    try:
        user_id = get_user_id(authorization)
    except HTTPException as error:
        raise failed_sign_in(request, error)
    # Hotfix C2: the typed answer gets the POST /chat crisis screen before anything is read or any model is called.
    if tutor_crisis.screens_typed(body.answer):
        return tutor_crisis.crisis_response(user_id)
    route_limit(request, 30)  # after the screen: a crisis answer is never refused by the limit
    questions, _ = _questions_for(get_supabase(), guide_id, user_id)
    if body.concept >= len(questions):
        raise HTTPException(status_code=400, detail="Unknown question")
    question = questions[body.concept]
    require(user_id, "light")  # the student's own allowance, also on someone else's guide
    result = grade_written_answer(question.get("question", ""), retain.concept_answer(question), body.answer.strip())
    if not result:
        raise HTTPException(status_code=502, detail="Cordia could not check this answer right now. Please try again.")
    record(user_id, "light")
    credit = result["credit"]
    return {
        "credit": credit,
        "explanation": result["explanation"],
        "answer": retain.concept_answer(question),
        "token": retain.sign_grade(user_id, guide_id, body.concept, credit),
    }


@router.post("/{guide_id}/why")
def explain_miss(guide_id: str, body: MissRequest, authorization: str = Header(default=""), request: Request = None):
    """Feedback under a missed question: why the answer is right and why the choice was not."""
    require_uuid(guide_id, "guide ID")
    try:
        user_id = get_user_id(authorization)
    except HTTPException as error:
        raise failed_sign_in(request, error)
    # Hotfix C2: the chosen answer text gets the POST /chat crisis screen before any lookup or model call.
    if tutor_crisis.screens_typed(body.chosen):
        return tutor_crisis.crisis_response(user_id)
    route_limit(request, 30)  # after the screen
    supabase = get_supabase()
    try:
        questions, content = _saved_questions(supabase, guide_id, user_id), None
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        questions, content = _viewer_questions(supabase, guide_id, user_id)
    if body.concept >= len(questions):
        raise HTTPException(status_code=400, detail="Unknown question")
    question = questions[body.concept]
    correct = retain.concept_answer(question)
    # The guide's own answer to this question, when the quiz wording matches it.
    if content is not None:
        pairs = content.get("qa") or []
    else:
        guide = supabase.table("study_guides").select("study_guide").eq("id", guide_id).eq("user_id", user_id).execute()
        pairs = _parse_qa_pairs(((guide.data or [{}])[0].get("study_guide")) or "")
    passage = next((pair["answer"] for pair in pairs if pair["question"].strip() == str(question.get("question") or "").strip()), "")
    require(user_id, "light")
    result = explain_miss_briefly(question.get("question", ""), correct, body.chosen.strip(), passage)
    if not result:
        raise HTTPException(status_code=502, detail="Cordia could not explain this one right now.")
    record(user_id, "light")
    return result


def _memory_preferences(supabase, user_id: str) -> tuple:
    """The student's newest memory_style and interests answers (About-you screen), or defaults.
    memory_style is a list since version 2 and one value in version 1; either way, a list here."""
    styles, interests = ["link"], []
    try:
        rows = (supabase.table("onboarding_answers").select("question_id, answer, answered_at")
                .eq("user_id", user_id).in_("question_id", ["memory_style", "interests"])
                .order("answered_at", desc=True).limit(20).execute()).data or []
    except Exception:
        logger.warning("Memory preferences unavailable", exc_info=True)
        return styles, interests
    seen = set()
    for row in rows:
        question_id, answer = row.get("question_id"), row.get("answer") or {}
        if question_id in seen:
            continue
        seen.add(question_id)
        value = answer.get("value") if isinstance(answer, dict) else None
        if question_id == "memory_style" and isinstance(value, (str, list)) and value:
            styles = [value] if isinstance(value, str) else [str(item) for item in value]
        elif question_id == "interests" and isinstance(value, list):
            interests = [str(item) for item in value[:3]]
    return styles, interests


@router.post("/{guide_id}/remember", dependencies=[Depends(ai_rate_limit(max_calls=30))])
def help_me_remember(guide_id: str, body: RememberRequest, authorization: str = Header(default="")):
    """A memory hook for a missed question, in the student's style ("Help me remember")."""
    require_uuid(guide_id, "guide ID")
    user_id = get_user_id(authorization)
    # `previous` is the server's own earlier hook, not student typing, so it is not crisis-screened (hotfix C2).
    supabase = get_supabase()
    questions, _ = _questions_for(supabase, guide_id, user_id)
    if body.concept >= len(questions):
        raise HTTPException(status_code=400, detail="Unknown question")
    question = questions[body.concept]
    styles, interests = _memory_preferences(supabase, user_id)
    from services.adult_content import crude_allowed
    from services.memory_context import related_material
    require(user_id, "light")
    answer = retain.concept_answer(question)[:retain.ANSWER_MAX_CHARS]  # bounded before any search or check on it
    context = related_material(supabase, user_id, guide_id, question.get("question", ""), answer)
    result = memory_hook(question.get("question", ""), answer, styles, interests,
                         (body.previous or "").strip(), crude=crude_allowed(supabase, user_id), context=context)
    if not result:
        raise HTTPException(status_code=502, detail="Cordia couldn't come up with one right now. Try again.")
    record(user_id, "light")
    return result


def _checked_attempts(supabase, guide_id: str, user_id: str, attempts: list) -> list:
    """First try per idea, re-checked on the server; returns the stored answer records."""
    questions, _ = _questions_for(supabase, guide_id, user_id)
    checked, seen = [], set()
    for attempt in attempts:
        if attempt.concept in seen or attempt.concept >= len(questions):
            continue
        seen.add(attempt.concept)
        credit = retain.first_try_credit(questions[attempt.concept], attempt.model_dump(), user_id, guide_id)
        checked.append({
            "question_index": attempt.concept,
            "type": attempt.type,
            "credit": credit,
            "is_correct": credit == 1.0,
        })
    return checked


# One request per finished session (a quiz takes minutes, and the app sends it once), so 30 a minute per
# student is far above real use. It spends no AI, but each call re-checks up to 100 typed answers.
@router.post("/{guide_id}/submit", dependencies=[Depends(ai_rate_limit(max_calls=30))])
def submit_quiz(guide_id: str, submission: QuizSubmission, authorization: str = Header(default="")):
    """Save a finished session. The score is first-try credit; practice after a miss never lowers it."""
    require_uuid(guide_id, "guide ID")
    user_id = get_user_id(authorization)
    supabase = get_supabase()

    if submission.attempts:
        answers = _checked_attempts(supabase, guide_id, user_id, submission.attempts)
    else:  # sessions started before question types shipped
        answers = [a.model_dump() for a in submission.answers]
    total = len(answers)
    if total == 0:
        raise HTTPException(status_code=400, detail="No answers submitted")
    correct = sum(1 for a in answers if a["is_correct"])
    earned = sum(a.get("credit", 1.0 if a["is_correct"] else 0.0) for a in answers)
    score = round((earned / total) * 100)

    saved = supabase.table("quiz_attempts").insert({
        "user_id": user_id,
        "guide_id": guide_id,
        "score": score,
        "total_questions": total,
        "correct_answers": correct,
        "answers": answers,
        "metadata": {"feedback": submission.feedback},
    }).execute()
    attempt_id = (saved.data or [{}])[0].get("id")
    from services.tutor_cache import forget
    forget(user_id)  # the Tutor's snapshot reads quiz results (TU2 review L4)

    # Log study session
    supabase.table("study_sessions").insert({
        "user_id": user_id,
        "guide_id": guide_id,
        "session_type": "quiz",
        "duration_seconds": 0,
        "metadata": {"score": score, "total": total, "correct": correct}
    }).execute()

    # Update streak
    from routers.stats import _update_streak
    _update_streak(user_id)

    return {"score": score, "total": total, "correct": correct, "earned": earned, "attempt_id": attempt_id}


@router.post("/{guide_id}/attempts/{attempt_id}/retry")
def record_retry(guide_id: str, attempt_id: str, result: RetryResult, authorization: str = Header(default="")):
    """Keeps the "Retry my misses" result with its attempt. The score stays first-try only."""
    require_uuid(guide_id, "guide ID")
    require_uuid(attempt_id, "attempt ID")
    user_id = get_user_id(authorization)
    supabase = get_supabase()
    rows = (supabase.table("quiz_attempts").select("metadata").eq("id", attempt_id)
            .eq("user_id", user_id).eq("guide_id", guide_id).execute()).data or []
    if not rows:
        raise HTTPException(status_code=404, detail="Attempt not found")
    metadata = {**(rows[0].get("metadata") or {}), "retry": {"cleared": min(result.cleared, result.of), "of": result.of}}
    supabase.table("quiz_attempts").update({"metadata": metadata}).eq("id", attempt_id).eq("user_id", user_id).execute()
    return {"ok": True}


@router.get("/{guide_id}/history")
def quiz_history(guide_id: str, authorization: str = Header(default="")):
    """Get quiz attempt history for a guide."""
    require_uuid(guide_id, "guide ID")
    user_id = get_user_id(authorization)
    supabase = get_supabase()

    result = supabase.table("quiz_attempts") \
        .select("id, score, total_questions, correct_answers, completed_at") \
        .eq("user_id", user_id) \
        .eq("guide_id", guide_id) \
        .order("completed_at", desc=True) \
        .limit(10) \
        .execute()

    return {"attempts": result.data or []}
