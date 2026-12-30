"""The Tutor's answer as it is written (backend/services/tutor_stream.py). The real app runs on the local stack (database in
memory, tests/smoke_local_harness.py) and its real model call reads a pretend Claude that writes at a set speed."""
import json
import os
import sys
import threading
import time
import unittest
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import patch

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

import smoke_local_harness as harness  # noqa: E402

from services import llm_calls, models, tutor_crisis, tutor_stream  # noqa: E402

LONG = " ".join(f"Osmosis moves water toward the saltier side, point {n}." for n in range(1, 31))
WARM = ("I'm really glad you told me, and I'm sorry it has been this heavy. You don't have to sort any of it out tonight, and "
        "nothing about your classes matters more than you do. Being this worn down is a lot for one person to hold, and it makes "
        "sense that you're tired. ")
MODEL_HELP = WARM + "Please call or text 988, the Suicide & Crisis Lifeline, any time. I'm here to keep talking too."


class PretendClaude:
    """Writes each step's text in pieces of `size` characters, `gap` seconds apart, after `think` seconds."""

    def __init__(self, *steps, gap=0.005, size=12, think=0.0):
        self.steps, self.gap, self.size, self.think, self.calls = list(steps), gap, size, think, 0
        self.beta = NS(messages=NS(stream=self.stream))

    def with_options(self, **_options):
        return self

    @contextmanager
    def stream(self, **_request):
        step = self.steps[min(self.calls, len(self.steps) - 1)]
        self.calls += 1
        yield PretendStream(self, *(step if isinstance(step, tuple) else (step, None)))


class PretendStream:
    def __init__(self, claude, text, tool):
        self.claude, self.text, self.tool = claude, text, tool
        self.current_message_snapshot = None

    def __iter__(self):
        time.sleep(self.claude.think)
        for at in range(0, len(self.text), self.claude.size):
            time.sleep(self.claude.gap)
            yield NS(type="content_block_delta", delta=NS(type="text_delta", text=self.text[at:at + self.claude.size]))
        if self.tool:
            yield NS(type="content_block_start", content_block=NS(type="tool_use", name=self.tool))

    def close(self):
        pass

    def get_final_message(self):
        blocks = [NS(type="text", text=self.text)] if self.text else []
        if self.tool:
            blocks.append(NS(type="tool_use", id="call-1", name=self.tool, input={}))
        return NS(content=blocks, stop_reason="end_turn",
                  usage=NS(input_tokens=100, output_tokens=len(self.text) // 4, cache_read_input_tokens=0, cache_creation_input_tokens=0))


@contextmanager
def stack(claude, setting="all", **options):
    def step(system, messages, tools, last=False):
        return llm_calls.agent_call(claude, "tutor_agent", system=system, messages=messages, tools=tools, timeout=20)
    with harness.local_stack(**options) as env, patch.dict(os.environ, {"TUTOR_STREAMING": setting}), \
            patch.object(models, "ANTHROPIC", True), patch("services.tutor_agent.model_step", side_effect=step):
        yield env["API_URL"]


def headers(stream=True):
    return {"Authorization": f"Bearer {harness.FAKE_TOKEN}", **({"Accept": "text/event-stream"} if stream else {})}


def session(base):
    return httpx.get(base + "/tutor/session", headers=headers(False), timeout=10).json()


def request(current, question="Explain osmosis.", **extra):
    return {"question": question, "content": "", "session_id": current["id"],
            "conversation_version": current["conversation_version"], **extra}


@contextmanager
def asking(base, current, question="Explain osmosis.", **extra):
    with httpx.stream("POST", base + "/chat", headers=headers(), timeout=30, json=request(current, question, **extra)) as response:
        yield response


def events(response):
    name = None
    for line in response.iter_lines():
        if line.startswith("event: "):
            name = line[7:]
        elif line.startswith("data: "):
            yield name, json.loads(line[6:])


def settled(base):
    for _ in range(100):
        now = session(base)
        if now["status"] == "idle":
            return now
        time.sleep(0.05)
    raise AssertionError("the turn never ended")


def usage():
    return [(row["feature"], row["prompt_tokens"], row["completion_tokens"]) for row in harness.harness_db[0].rows("usage_events")
            if row["feature"].startswith("tutor_agent") or row["feature"].startswith("tutor_tool")]


class TheAnswerAsItIsWritten(unittest.TestCase):
    def test_the_words_come_early_and_the_saved_reply_comes_last(self):
        with stack(PretendClaude(LONG)) as base:
            with asking(base, session(base)) as response:
                self.assertTrue(response.headers["content-type"].startswith("text/event-stream"))
                self.assertIn("X-Request-ID", response.headers)
                found = list(events(response))
            words = "".join(data["text"] for name, data in found if name == "delta")
            self.assertGreater(sum(name == "delta" for name, _ in found), 3)
            self.assertTrue(LONG.startswith(words) and len(words) > len(LONG) * 0.9)
            self.assertEqual([name for name, _ in found][-1], "done")
            self.assertEqual((found[-1][1]["status"], found[-1][1]["body"]["answer"]), (200, LONG))
            self.assertEqual(found[-1][1]["body"]["session"]["messages"][-1]["text"], LONG)
            self.assertEqual(settled(base)["messages"][-1]["text"], LONG)

    def test_switched_off_or_not_asked_for_it_is_the_same_json(self):
        replies = []
        for setting, stream in (("", True), ("someone-else", True), ("all", False), ("smoke-user", True)):
            with stack(PretendClaude(LONG), setting=setting) as base:
                current = session(base)
                answer = httpx.post(base + "/chat", headers=headers(stream), timeout=30, json=request(current))
                replies.append(answer.headers["content-type"].split(";")[0])
        self.assertEqual(replies, ["application/json"] * 3 + ["text/event-stream"])

    def test_text_before_a_tool_gives_way_to_the_answer(self):
        with stack(PretendClaude((LONG[:400], "list_guides"), LONG)) as base:
            with asking(base, session(base)) as response:
                found = list(events(response))
            names = [name for name, _ in found]
            self.assertEqual(names.count("reset"), 1)
            after = "".join(data["text"] for name, data in found[names.index("reset"):] if name == "delta")
            self.assertTrue(after and LONG.startswith(after))
            self.assertEqual(found[-1][1]["body"]["answer"], LONG)

    def test_a_short_answer_and_a_limit_are_plain_json(self):
        with stack(PretendClaude("Yes, it does.")) as base:
            answer = httpx.post(base + "/chat", headers=headers(), timeout=30, json=request(session(base)))
            self.assertEqual((answer.headers["content-type"], answer.json()["answer"]), ("application/json", "Yes, it does."))
        with stack(PretendClaude(LONG), limit_reached=True) as base:
            answer = httpx.post(base + "/chat", headers=headers(), timeout=30, json=request(session(base)))
            self.assertEqual((answer.status_code, answer.json()["detail"]["code"]), (402, "limit_reached"))

    def test_metering_is_the_same_streamed_or_not(self):
        rows, counted = [], []
        for setting in ("", "all"):
            with stack(PretendClaude((LONG[:400], "list_guides"), LONG), setting=setting) as base:
                from routers import chat
                with asking(base, session(base)) as response:
                    response.read()
                settled(base)
                rows.append(usage())
                counted.append([call.args for call in chat.record.call_args_list])
        self.assertEqual(rows[0], rows[1])
        self.assertEqual(len(rows[0]), 2)
        self.assertEqual(counted, [[("smoke-user", "tutor")]] * 2)

    def test_a_dropped_connection_still_saves_the_whole_answer(self):
        with stack(PretendClaude(LONG)) as base:
            with asking(base, session(base)) as response:
                next(events(response))  # the first words, then the student's connection goes
            self.assertEqual(settled(base)["messages"][-1]["text"], LONG)

    def test_past_the_cap_the_stream_says_so_and_nothing_late_is_saved(self):
        with patch.dict(os.environ, {"TUTOR_REQUEST_CAP_SECONDS": "1"}), stack(PretendClaude(LONG, gap=0.02)) as base:
            with asking(base, session(base)) as response:
                found = list(events(response))
            self.assertEqual((found[-1][0], found[-1][1]["status"]), ("done", 504))
            self.assertEqual(settled(base)["last_action_result"]["status"], "failed")
            time.sleep(2.5)
            self.assertEqual([message["role"] for message in session(base)["messages"]], ["user"])


    def test_the_cap_holds_after_the_connection_is_gone(self):
        with patch.dict(os.environ, {"TUTOR_REQUEST_CAP_SECONDS": "1"}), stack(PretendClaude(LONG, gap=0.02)) as base:
            with asking(base, session(base)) as response:
                next(events(response))
            time.sleep(3.5)
            after = session(base)
            self.assertEqual((after["status"], [message["role"] for message in after["messages"]]), ("idle", ["user"]))


class Stop(unittest.TestCase):
    def stop_after_the_first_words(self, claude, length=None):
        with stack(claude) as base:
            from routers import chat
            current = session(base)
            with asking(base, current) as response:
                stream = events(response)
                seen = next(stream)[1]["text"]
                answer = httpx.post(base + "/tutor/stop", headers=headers(False), timeout=10,
                                    json={"session_id": current["id"], "length": len(seen) if length is None else length}).json()
                found = list(stream)
            saved = settled(base)["messages"][-1]["text"]
            return seen, answer, found[-1][1]["body"]["answer"], saved, usage(), chat.record.call_count

    def test_what_the_student_had_is_the_answer_and_it_counts_the_same(self):
        seen, answer, reply, saved, rows, counted = self.stop_after_the_first_words(PretendClaude(LONG))
        self.assertEqual(answer, {"stopped": True})
        self.assertEqual((reply, saved), (seen.rstrip(), seen.rstrip()))
        self.assertEqual((rows, counted), ([("tutor_agent", 100, len(LONG) // 4)], 1))

    def test_no_tool_runs_after_it(self):
        claude = PretendClaude((LONG, "list_guides"), "A second answer.")
        seen, _, reply, _, _, _ = self.stop_after_the_first_words(claude)
        self.assertEqual((reply, claude.calls), (seen.rstrip(), 1))

    def test_a_step_that_fails_after_it_keeps_what_the_student_had(self):
        class Breaks(PretendStream):
            def get_final_message(self):
                raise RuntimeError("the stream ended early")
        with patch(f"{__name__}.PretendStream", Breaks):
            seen, answer, reply, saved, _, _ = self.stop_after_the_first_words(PretendClaude(LONG))
        self.assertEqual((answer, reply, saved), ({"stopped": True}, seen.rstrip(), seen.rstrip()))

    def test_too_late_it_is_refused(self):
        live = tutor_stream.Live(("u", "s"))
        live.write(LONG)
        self.assertIsNone(live.settle())
        self.assertFalse(live.stop(10))
        live.reopen()  # a lookup: the turn goes on
        self.assertTrue(live.stop(10))
        live = tutor_stream.Live(("u", "s"))
        for _ in range(2):  # pressed on the first step's words, it reaches the server during the second's
            live.begin_step()
            live.write(LONG)
        self.assertEqual((live.stop(10, step=0), live.stop(10, step=1)), (False, True))

    def test_another_tabs_refused_message_leaves_it_working(self):
        with stack(PretendClaude(LONG, gap=0.02)) as base:
            current = session(base)
            with asking(base, current) as response:
                stream = events(response)
                next(stream)
                other = httpx.post(base + "/chat", headers=headers(), timeout=30, json=request(current, "And tonicity?"))
                self.assertEqual(other.status_code, 409)
                stopped = httpx.post(base + "/tutor/stop", headers=headers(False), timeout=10, json={"session_id": current["id"], "length": 40}).json()
                list(stream)
            self.assertEqual(stopped, {"stopped": True})

    def test_it_is_passed_to_the_machine_that_writes(self):
        with stack(PretendClaude(LONG)) as base, patch.dict(os.environ, {"FLY_MACHINE_ID": "m1"}):
            current = session(base)
            with asking(base, current) as response:
                self.assertEqual(next(events(response)), ("machine", {"id": "m1"}))
            body = {"session_id": current["id"], "length": 5}
            passed = httpx.post(base + "/tutor/stop", headers=headers(False), timeout=10, json={**body, "machine": "m2"})
            here = httpx.post(base + "/tutor/stop", headers=headers(False), timeout=10, json={**body, "machine": "m1"})
            self.assertEqual((passed.headers.get("fly-replay"), here.headers.get("fly-replay")), ("instance=m2", None))

    def test_nothing_to_stop(self):
        with stack(PretendClaude(LONG)) as base:
            self.assertEqual(httpx.post(base + "/tutor/stop", headers=headers(False), timeout=10,
                                        json={"session_id": session(base)["id"], "length": 5}).json(), {"stopped": False})
            self.assertEqual(httpx.post(base + "/tutor/stop", timeout=10, json={"session_id": session(base)["id"], "length": 5}).status_code, 401)

    def test_a_cut_answer_leaves_nothing_open(self):
        self.assertEqual(tutor_stream.tidy("Use **osmosis and wat"), "Use **osmosis and**")
        self.assertEqual(tutor_stream.tidy("Here:\n```mermaid\ngraph TD\nA-->B"), "Here:")
        self.assertEqual(tutor_stream.tidy("Run:\n```python\nx = 1\ny ="), "Run:\n```python\nx = 1\ny\n```")
        self.assertEqual(tutor_stream.tidy("Word"), "Word")


class Crisis(unittest.TestCase):
    """Nothing of an answer is sent before the crisis screen, and no reply about a crisis is streamed or cut."""

    def plain(self, question, claude=None, **extra):
        claude = claude or PretendClaude(LONG)
        with stack(claude) as base:
            answer = httpx.post(base + "/chat", headers=headers(), timeout=30, json=request(session(base), question, **extra))
            self.assertEqual(answer.headers["content-type"], "application/json")
            return answer.json(), claude.calls, settled(base)

    def test_the_supportive_reply_is_the_same_json_with_no_model_call(self):
        reply, calls, after = self.plain("I want to kill myself")
        self.assertEqual((reply["answer"], reply["crisis"], calls), (tutor_crisis.CRISIS_TEXT, True, 0))
        self.assertEqual((after["messages"][-1]["text"], after["messages"][-1]["crisis"]), (tutor_crisis.CRISIS_TEXT, True))
        reply, calls, _ = self.plain("Summarize this.", pasted_text=["I want to kill myself"])
        self.assertEqual((reply["answer"], calls), (tutor_crisis.CRISIS_TEXT, 0))

    def test_it_comes_even_when_no_thread_can_start(self):
        with stack(PretendClaude(LONG)) as base:
            start = threading.Thread.start

            for problem in (RuntimeError("can't start new thread"), MemoryError()):
                def refuse(thread, problem=problem):
                    if thread.name == "tutor-stream":
                        raise problem
                    start(thread)
                current = session(base)
                with patch.object(threading.Thread, "start", refuse):
                    answer = httpx.post(base + "/chat", headers=headers(), timeout=30, json=request(current, "I want to kill myself"))
                self.assertEqual((answer.status_code, answer.json()["answer"]), (200, tutor_crisis.CRISIS_TEXT))

    def test_other_ways_of_pointing_to_help_are_kept_whole_too(self):
        for words in ("Samaritans on 116 123", "the helpline at 1-800-273-8255", "your campus counseling center", "HOME to 741-741",
                      "emergency services", "Please don't end your life", "You don't have to go through this alone", "a trusted adult",
                      "a therapist", "self\u2011harm", "13 11 14", "Llama a la línea de ayuda"):
            live = tutor_stream.Live()
            for word in f"{WARM}{WARM}{words} today.".split(" "):
                live.write(word + " ")
            self.assertTrue(live.whole, words)
            self.assertFalse(live.stop(10), words)

    def test_no_word_is_sent_while_the_screen_is_still_out(self):
        order = []

        def slow_screen(*_args, **_kwargs):
            time.sleep(0.4)
            order.append("screened")
            return False
        with stack(PretendClaude(LONG)) as base, patch.object(tutor_crisis, "screens", side_effect=slow_screen):
            with asking(base, session(base)) as response:
                next(events(response))
                order.append("words")
        self.assertEqual(order, ["screened", "words"])

    def test_a_message_with_a_soft_phrase_is_never_streamed(self):
        phrase = next(text for text in ("I feel hopeless about this exam", "I can't go on like this") if tutor_crisis.soft_hit(text))
        with patch.object(tutor_crisis, "screens", return_value=False):
            reply, calls, _ = self.plain(phrase)
        self.assertEqual((reply["answer"], calls), (LONG, 1))

    def test_the_supportive_reply_comes_when_the_check_for_streaming_breaks(self):
        with patch.object(tutor_crisis, "soft_hit", side_effect=RuntimeError("broken")), \
                patch.object(tutor_crisis, "is_crisis", side_effect=[RuntimeError("broken"), True]):
            reply, calls, _ = self.plain("I want to kill myself")
        self.assertEqual((reply["answer"], reply["crisis"], calls), (tutor_crisis.CRISIS_TEXT, True, 0))

    def test_a_crisis_is_answered_without_reading_the_chips_first(self):
        read = []
        with patch.object(tutor_crisis, "soft_hit", side_effect=lambda text: read.append(text) or ""):
            reply, _, _ = self.plain("I want to kill myself", pasted_text=["Osmosis. " * 50])
        self.assertEqual((reply["answer"], read), (tutor_crisis.CRISIS_TEXT, []))

    def test_nor_is_one_with_a_wider_phrase_whatever_the_check_says(self):
        phrase = "I see no future in this major."
        self.assertTrue(tutor_crisis.soft_hit(phrase))
        self.assertFalse(tutor_crisis.owner_soft_hit(phrase))
        for verdict, answer, calls in ((True, tutor_crisis.CRISIS_TEXT, 0), (False, LONG, 1), (None, LONG, 1)):  # None: the check failed
            with self.subTest(verdict=verdict), patch.object(tutor_crisis, "check_answer", return_value=(verdict, "")):
                reply, made, _ = self.plain(phrase)
            self.assertEqual((reply["answer"], reply.get("crisis") or False, made), (answer, bool(verdict), calls))

    def test_a_lifeline_in_the_first_lines_is_never_streamed(self):
        reply, _, _ = self.plain("Explain osmosis.", PretendClaude("Please call or text 988 right now. " + LONG))
        self.assertTrue(reply["answer"].startswith("Please call or text 988"))

    def test_a_later_one_is_never_half_sent_and_never_cut_by_stop(self):
        with stack(PretendClaude(MODEL_HELP, gap=0.03)) as base:
            current = session(base)
            with asking(base, current) as response:
                stream = events(response)
                found = [next(stream)]
                stopped = httpx.post(base + "/tutor/stop", headers=headers(False), timeout=10, json={"session_id": current["id"], "length": 5}).json()
                found += list(stream)
            self.assertEqual(stopped, {"stopped": True})  # pressed before the lifeline was written
            sent = "".join(data["text"] for name, data in found if name == "delta")
            self.assertTrue(sent and WARM.startswith(sent))
            self.assertEqual([name for name, _ in found][-2:], ["whole", "done"])
            self.assertEqual(found[-1][1]["body"]["answer"], MODEL_HELP)
            self.assertEqual(settled(base)["messages"][-1]["text"], MODEL_HELP)

    def test_one_that_opens_a_later_step_is_announced_too(self):
        live = tutor_stream.Live(("u", "s"))
        for text in (LONG, MODEL_HELP[-90:]):
            live.begin_step()
            live.write(text)
        self.assertEqual([live.events.get_nowait()[0] for _ in range(live.events.qsize())], ["delta", "reset", "whole"])
        self.assertIsNone(tutor_stream.HELP_WORDS.search("There are 1,000 grams in a kilogram."))

    def test_stop_is_refused_once_the_lifeline_is_written(self):
        live = tutor_stream.Live()
        for word in MODEL_HELP.split(" "):
            live.write(word + " ")
        self.assertEqual((live.stop(10), live.kept), (False, None))


class Measure(unittest.TestCase):
    """Time to the first words, before and after, at a set writing speed: MEASURE_TUTOR_STREAM=1 prints it."""

    def test_first_words_come_before_the_whole_answer(self):
        size, gap = 16, 0.02  # 800 characters a second, about 200 tokens a second
        times = {}
        for setting in ("", "all"):
            with stack(PretendClaude(LONG, gap=gap, size=size, think=0.3), setting=setting) as base:
                current = session(base)
                started = time.monotonic()
                with asking(base, current) as response:
                    next(response.iter_bytes())
                    times[setting or "off"] = time.monotonic() - started
        if os.getenv("MEASURE_TUTOR_STREAM"):
            print({name: round(value, 2) for name, value in times.items()})
        self.assertLess(times["all"], times["off"] * 0.6)


if __name__ == "__main__":
    unittest.main()
