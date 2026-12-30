"""One wrapper for every chat completion: picks model/max_tokens from services.models and logs usage."""

import contextlib
import functools
import json
import logging
import threading
import time
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Optional

import os

import httpx
from anthropic import NOT_GIVEN, APITimeoutError, Timeout
from postgrest.exceptions import APIError

from services import ai_budget, models, request_watch, tutor_stream

logger = logging.getLogger(__name__)


# ---- Deadlines and the busy limit (SCALE1) ----
# Every model call gets a deadline by role, and at most MODEL_SLOTS calls run at once in this process: a call that can't
# get a slot within the wait raises ModelBusy instead of piling up worker threads behind a slow provider. A route that
# doesn't catch it answers 503 with Retry-After (main.py); the Tutor catches it and says "try again"; a queued study set
# goes back in the queue (services.generation_jobs). On Claude the deadline closes a stream that runs past it (the SDK
# bounds connecting itself); on the other providers it is each attempt's timeout (the SDK may retry a failed attempt).
# The crisis check is EXEMPT from both: it is never queued, refused or given a deadline here. It keeps its own short
# timeout (services.tutor_crisis.check_request), and any failure of it is treated as a crisis, so the student gets the
# crisis reply. tests/test_model_deadlines.py fails if this set and tutor_crisis.FEATURE part ways.
EXEMPT = frozenset({"tutor_crisis_check"})
DEFAULT_DEADLINES = {models.LIGHT: 90.0, models.VISION: 240.0, models.BUILD: 900.0}
REQUEST_WAIT_SECONDS = 1.0      # a student's request waits this long for a slot (holding its worker thread), then is busy
BACKGROUND_WAIT_SECONDS = 120.0  # work outside a request (the job queue, the extension's guide builds) waits longer
RETRY_AFTER_SECONDS = 15


def _env_number(name: str, default: float) -> float:
    try:
        value = float(os.environ.get(name) or default)
        return value if value > 0 else default
    except ValueError:
        return default


# Well under the worker thread pool (WORKER_THREADS, or anyio's 40), so a slow provider can't hold every thread; a
# request waiting for a slot holds its thread for at most REQUEST_WAIT_SECONDS.
MODEL_SLOTS = int(_env_number("MODEL_SLOTS", max(4, int(_env_number("WORKER_THREADS", 40) * 0.6))))
_slots = threading.BoundedSemaphore(MODEL_SLOTS)


class ModelBusy(Exception):
    """Every model slot in this process stayed taken for the whole wait."""


class ModelDeadline(TimeoutError):
    """A model call ran past its role's whole-call deadline. A TimeoutError, so code that already handles one still does."""


def deadline_for(feature: str) -> Optional[float]:
    """The whole-call deadline in seconds (MODEL_DEADLINE_<ROLE>_SECONDS overrides), or None for an exempt feature."""
    if feature in EXEMPT:
        return None
    role = models.FEATURES[feature].role if feature in models.FEATURES else models.LIGHT
    return _env_number(f"MODEL_DEADLINE_{role.upper()}_SECONDS", DEFAULT_DEADLINES.get(role, DEFAULT_DEADLINES[models.LIGHT]))


class _Watch:
    """One deadline: .is_set() once it passed (and the stream was closed); .cancel() when the call ended first."""
    __slots__ = ("due", "stream", "fired", "cancelled")

    def __init__(self, due: float, stream):
        self.due, self.stream, self.fired, self.cancelled = due, stream, False, False

    def is_set(self) -> bool:
        return self.fired

    def cancel(self) -> None:
        self.cancelled, self.stream = True, None  # drop the stream now: the entry may wait in the heap for minutes


class _Watchdog:
    """ONE thread for every call's deadline, instead of a timer thread per model call: it closes each stream still
    running at its due time. Started when this module loads."""

    def __init__(self):
        import heapq
        self._heap, self._push, self._pop = [], heapq.heappush, heapq.heappop
        self._wake = threading.Condition()
        self._count = 0
        threading.Thread(target=self._run, name="model-deadlines", daemon=True).start()

    def watch(self, stream, seconds: float) -> _Watch:
        entry = _Watch(time.monotonic() + seconds, stream)
        with self._wake:
            self._count += 1
            self._push(self._heap, (entry.due, self._count, entry))
            self._wake.notify()
        return entry

    def _run(self) -> None:
        while True:
            with self._wake:
                while not self._heap or self._heap[0][0] > time.monotonic():
                    self._wake.wait(None if not self._heap else max(0.0, self._heap[0][0] - time.monotonic()))
                _due, _n, entry = self._pop(self._heap)
            if entry.cancelled:
                continue
            entry.fired = True
            try:
                entry.stream.close()
            except Exception:
                pass


_watchdog = _Watchdog()


@contextlib.contextmanager
def admitted(feature: str):
    """Hold one model slot for the call, or raise ModelBusy. An exempt feature never waits and never takes a slot."""
    if feature in EXEMPT:
        yield
        return
    wait = REQUEST_WAIT_SECONDS if request_watch.current_record() is not None else BACKGROUND_WAIT_SECONDS
    if not _slots.acquire(timeout=wait):
        request_watch.count_event("model_busy")
        logger.warning("model busy feature=%s waited=%.0fs", feature, wait)
        raise ModelBusy(feature)
    try:
        yield
    finally:
        _slots.release()


def _insert_usage(row: dict) -> None:
    """Write one usage row: a lost row is spend nobody sees. Tried again only when the first try can't have been written
    (the database refused it, or was never reached), so no call is counted twice. cache_write_tokens is left out when
    the database doesn't have that column yet (before the ai_budget migration)."""
    from database import get_supabase
    for attempt in range(2):
        try:
            get_supabase().table("usage_events").insert(row).execute()
            return
        except Exception as error:
            refused = isinstance(error, APIError) and len(str(error.code or "")) >= 5  # the database's own code, not a gateway's 504
            if attempt or not (refused or isinstance(error, httpx.ConnectError)):
                logger.warning("usage_events insert failed", exc_info=True)
                return
            if "cache_write_tokens" in str(error):
                row = {key: value for key, value in row.items() if key != "cache_write_tokens"}


def log_usage(response, feature: str, model: str, user_id: Optional[str] = None) -> None:
    """Record token usage for one call. Never raises and never blocks the request."""
    try:
        usage = getattr(response, "usage", None)
        if usage is None:
            return
        details = getattr(usage, "prompt_tokens_details", None)
        row = {
            "user_id": user_id or models.current_user_id.get(),
            "feature": feature,
            "model": model,
            "prompt_tokens": int(getattr(usage, "prompt_tokens", 0) or 0),
            "completion_tokens": int(getattr(usage, "completion_tokens", 0) or 0),
            "cached_tokens": int(getattr(details, "cached_tokens", 0) or 0),
        }
        written = int(getattr(details, "cache_write_tokens", 0) or 0)
        if written:
            row["cache_write_tokens"] = written
        logger.info("usage feature=%s model=%s prompt=%d completion=%d cached=%d",
                    feature, model, row["prompt_tokens"], row["completion_tokens"], row["cached_tokens"])
        threading.Thread(target=_insert_usage, args=(row,), daemon=True).start()
    except Exception:
        logger.warning("usage logging failed", exc_info=True)


def _model(feature: str, model: Optional[str]) -> str:
    """The model a call uses: the one asked for, else its feature's. Past the student's AI cap, the light one."""
    light = ai_budget.light_only(feature, models.current_user_id.get())
    role = models.FEATURES[feature].role
    if models.GROQ and role == models.VISION:  # Groq's light model can't read pictures
        light = False
    if light and role != models.LIGHT:
        return models.LIGHT_MODEL
    return model or models.model_for(feature)


# Groq's models reason before answering, and the reasoning counts against max_tokens. Keep it
# short and out of the answer, and add headroom so a feature's answer budget is still all answer.
REASONING_HEADROOM = 2048


def _reasoning_options(model: str) -> dict:
    if not models.GROQ:
        return {}
    if model.startswith("openai/gpt-oss"):
        return {"reasoning_effort": "low"}
    if model.startswith("qwen/"):
        return {"reasoning_format": "hidden"}
    return {}


def _chat(client, feature: str, *, model: Optional[str] = None, max_tokens: Optional[int] = None,
          tools: Optional[list] = None, **kwargs):
    """client.chat.completions.create with the feature's configured model and max_tokens.
    With Anthropic the same call goes to Claude and comes back in the same shape.
    tools: OpenAI-style function tools the model may call instead of answering (the Tutor's build_guide and
    practice); a call comes back as choices[0].message.tool_calls, and the usage row is logged as
    tutor_tool_<name>, so usage_events tells a tool decision apart from an answer."""
    model = _model(feature, model)
    limit = max_tokens or models.FEATURES[feature].max_tokens
    thinking = kwargs.pop("thinking", None)  # Claude only (e.g. {"type": "disabled"}); other providers never get it
    if models.ANTHROPIC:
        response = _claude(client, feature, model, limit, tools=tools, thinking=thinking, **kwargs)
    else:
        extra = _reasoning_options(model)
        if extra:
            limit += REASONING_HEADROOM
            kwargs["extra_body"] = {**extra, **(kwargs.get("extra_body") or {})}
        offered = {"tools": tools, "tool_choice": kwargs.pop("tool_choice", "auto")} if tools else {}
        if kwargs.get("timeout") is None and deadline_for(feature):
            kwargs["timeout"] = deadline_for(feature)  # not streamed, so the read timeout bounds the whole answer
        try:
            response = client.chat.completions.create(model=model, max_tokens=limit, **offered, **kwargs)
        except Exception as error:
            # Groq refuses a reply whose tool call it can't parse (400 tool_use_failed). The tools are an offer, not
            # the answer: ask once more without them, so the student still gets one.
            if not offered or not _tool_error(error):
                raise
            logger.warning("%s: the model's tool call failed (%s); asking again without tools", feature, error)
            tools = None
            response = client.chat.completions.create(model=model, max_tokens=limit, **kwargs)
    called = tool_calls(response) if tools else []
    log_usage(response, f"tutor_tool_{called[0].function.name}" if called else feature, model)
    return response


@functools.wraps(_chat)
def chat(client, feature: str, **kwargs):
    """_chat, timed: the wall time of the call is added to the request it runs for (request_watch's end line, O2)."""
    with admitted(feature), request_watch.model_call(feature):
        return _chat(client, feature, **kwargs)


def _tool_error(error: Exception) -> bool:
    """A 400 the provider gave because of the model's tool call (Groq: code tool_use_failed), not the request."""
    if getattr(error, "status_code", None) != 400:
        return False
    body = getattr(error, "body", None)
    detail = body.get("error", body) if isinstance(body, dict) else None
    return (isinstance(detail, dict) and detail.get("code") == "tool_use_failed") or "tool_use_failed" in str(error)


def tool_calls(response) -> list:
    """The tools the model called in this response ([] when it answered in text)."""
    try:
        return list(getattr(response.choices[0].message, "tool_calls", None) or [])
    except (AttributeError, IndexError, TypeError):
        return []


# ---- Claude ----
# Callers speak OpenAI chat format (system/user/assistant messages, image_url parts,
# response_format, temperature). These turn that into one Messages API request and the
# answer back into .choices[0].message.content, so no caller changes.

# Claude thinks before it answers, and the thinking counts against max_tokens.
CLAUDE_HEADROOM = {models.BUILD: 16000, models.LIGHT: 4000, models.VISION: 8000}
JSON_ONLY = "Respond with only the JSON object: no code fences and no other text."


def _claude_part(part) -> Optional[dict]:
    if isinstance(part, str):
        return {"type": "text", "text": part}
    if part.get("type") == "text":
        return {"type": "text", "text": part.get("text") or ""}
    if part.get("type") == "image_url":
        url = (part.get("image_url") or {}).get("url") or ""
        if url.startswith("data:") and ";base64," in url:
            media, data = url[5:].split(";base64,", 1)
            return {"type": "image", "source": {"type": "base64", "media_type": media, "data": data}}
        return {"type": "image", "source": {"type": "url", "url": url}}
    return None


def claude_request(messages: list, json_mode: bool) -> tuple[str, list]:
    """OpenAI-style messages -> (system, Messages API messages)."""
    system, turns = [], []
    for message in messages:
        role, content = message.get("role"), message.get("content")
        if role == "system":
            system.append(content if isinstance(content, str) else " ".join(p.get("text", "") for p in content or []))
            continue
        parts = [content] if isinstance(content, str) else list(content or [])
        blocks = [block for block in (_claude_part(part) for part in parts) if block and (block["type"] != "text" or block["text"])]
        if blocks:
            turns.append({"role": "assistant" if role == "assistant" else "user", "content": blocks})
    if turns and turns[0]["role"] == "assistant":
        turns.insert(0, {"role": "user", "content": [{"type": "text", "text": "(Earlier in this conversation:)"}]})
    if json_mode:
        system.append(JSON_ONLY)
    return "\n\n".join(part for part in system if part), turns


def claude_tools(tools: list) -> list:
    """OpenAI function tools -> Messages API tools."""
    converted = []
    for tool in tools or []:
        function = tool.get("function") or {}
        converted.append({
            "name": function.get("name"),
            "description": function.get("description") or "",
            "input_schema": function.get("parameters") or {"type": "object", "properties": {}},
        })
    return converted


def _claude_tool_call(block) -> SimpleNamespace:
    """A tool_use block in the OpenAI shape (arguments as a JSON string)."""
    return SimpleNamespace(id=getattr(block, "id", ""), type="function",
                           function=SimpleNamespace(name=block.name, arguments=json.dumps(getattr(block, "input", None) or {})))


# A call that ends early is still paid for: what the model had read and written until then.
OUTPUT_TOKENS_A_SECOND = 120  # an estimate, on the high side
IMAGE_TOKENS = 1600


def _estimated_tokens(part) -> int:
    """About how many tokens a request's text and pictures are (used only when Claude never said)."""
    if isinstance(part, str):
        return len(part) // 3 + 1
    if isinstance(part, dict):
        return IMAGE_TOKENS if part.get("type") == "image" else sum(map(_estimated_tokens, part.values()))
    return sum(map(_estimated_tokens, part)) if isinstance(part, (list, tuple)) else 0


def _log_cut_off(stream, error: Exception, feature: str, request: dict, seconds: float) -> None:
    """The usage row of a streamed call that failed part way. Nothing is logged when Claude refused the request itself."""
    try:
        usage = stream.current_message_snapshot.usage
    except Exception:  # it ended before Claude's first event
        usage = None
    if usage is None and not isinstance(error, (TimeoutError, APITimeoutError)):
        return
    cached = int(getattr(usage, "cache_read_input_tokens", 0) or 0)
    written = int(getattr(usage, "cache_creation_input_tokens", 0) or 0)
    prompt = (int(getattr(usage, "input_tokens", 0) or 0) + cached + written if usage
              else sum(_estimated_tokens(request.get(part)) for part in ("system", "messages", "tools")))
    wrote = max(int(getattr(usage, "output_tokens", 0) or 0), min(request["max_tokens"], int(seconds * OUTPUT_TOKENS_A_SECOND)))
    log_usage(SimpleNamespace(usage=SimpleNamespace(prompt_tokens=prompt, completion_tokens=wrote, prompt_tokens_details=SimpleNamespace(
        cached_tokens=cached, cache_write_tokens=written))), feature, request["model"])


@contextlib.contextmanager
def _claude_stream(client, feature: str, **request):
    """client.beta.messages.stream, with a usage row also for a call that is cut off."""
    started, stream = time.monotonic(), None
    try:
        with client.beta.messages.stream(**request) as stream:
            yield stream
    except Exception as error:
        _log_cut_off(stream, error, feature, request, time.monotonic() - started)
        raise


# ---- One step of a tool-use loop (the Tutor's agent, services/tutor_agent) ----
# Messages are OpenAI-style, so one loop works for every provider: {"role": "user"|"assistant", "content": str},
# an assistant step that called tools carries "tool_calls": [{"id", "name", "arguments": dict}] (and, from Claude,
# "_claude": its own content blocks, sent back as they came), and each tool's result is
# {"role": "tool", "tool_call_id", "content": str, "is_error": bool}.

MAX_CACHED_BLOCKS = 4  # the Messages API allows four cache breakpoints a request


@dataclass
class ToolCall:
    id: str
    name: str
    arguments: dict


@dataclass
class AgentStep:
    text: str
    calls: list
    raw: list = field(default_factory=list)  # Claude's content blocks, to send back on the next step
    prompt_tokens: int = 0
    completion_tokens: int = 0
    cached_tokens: int = 0
    cache_write_tokens: int = 0  # part of prompt_tokens


def _json_arguments(value) -> dict:
    if isinstance(value, dict):
        return value
    try:
        parsed = json.loads(value or "{}")
    except (TypeError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _claude_block(block) -> Optional[dict]:
    kind = getattr(block, "type", "")
    if kind == "text":
        return {"type": "text", "text": block.text or ""} if (block.text or "").strip() else None
    if kind == "tool_use":
        return {"type": "tool_use", "id": block.id, "name": block.name, "input": getattr(block, "input", None) or {}}
    if kind in {"thinking", "redacted_thinking"} and hasattr(block, "model_dump"):
        return block.model_dump(exclude_none=True)  # sent back unchanged, as the API asks
    return None


def claude_agent_turns(messages: list) -> list:
    """OpenAI-style loop messages -> Messages API turns: tool calls as tool_use blocks, results as tool_result
    blocks in the next user turn, neighbouring turns of one role merged."""
    turns: list = []

    def add(role: str, blocks: list) -> None:
        if not blocks:
            return
        if turns and turns[-1]["role"] == role:
            turns[-1]["content"].extend(blocks)
        else:
            turns.append({"role": role, "content": list(blocks)})

    for message in messages:
        role = message.get("role")
        if role == "tool":
            add("user", [{"type": "tool_result", "tool_use_id": message.get("tool_call_id") or "",
                          "content": str(message.get("content") or ""), **({"is_error": True} if message.get("is_error") else {})}])
        elif role == "assistant":
            blocks = message.get("_claude") or (
                ([{"type": "text", "text": message["content"]}] if str(message.get("content") or "").strip() else [])
                + [{"type": "tool_use", "id": call["id"], "name": call["name"], "input": call.get("arguments") or {}}
                   for call in message.get("tool_calls") or []])
            add("assistant", blocks)
        elif str(message.get("content") or "").strip():
            add("user", [{"type": "text", "text": str(message["content"])}])
    if turns and turns[0]["role"] == "assistant":
        turns.insert(0, {"role": "user", "content": [{"type": "text", "text": "(Earlier in this conversation:)"}]})
    return turns


def _openai_agent_messages(system: list, messages: list) -> list:
    sent = [{"role": "system", "content": "\n\n".join(block for block in system if block)}]
    for message in messages:
        role = message.get("role")
        if role == "tool":
            sent.append({"role": "tool", "tool_call_id": message.get("tool_call_id") or "", "content": str(message.get("content") or "")})
        elif role == "assistant" and message.get("tool_calls"):
            sent.append({"role": "assistant", "content": message.get("content") or None, "tool_calls": [
                {"id": call["id"], "type": "function", "function": {"name": call["name"], "arguments": json.dumps(call.get("arguments") or {})}}
                for call in message["tool_calls"]]})
        elif str(message.get("content") or "").strip():
            sent.append({"role": "assistant" if role == "assistant" else "user", "content": str(message["content"])})
    return sent


def _whole_call_cap(stream, seconds: float) -> threading.Event:
    """An event set, and the stream closed, once `seconds` have passed (its .timer is cancelled when the call ends)."""
    capped = threading.Event()

    def close():
        capped.set()
        try:
            stream.close()
        except Exception:
            pass
    capped.timer = threading.Timer(seconds, close)
    capped.timer.daemon = True
    capped.timer.start()
    return capped


def agent_call(client, feature: str, **kwargs) -> AgentStep:
    """_agent_call, holding one model slot (admitted): a busy process answers ModelBusy instead of queueing threads."""
    with admitted(feature):
        return _agent_call(client, feature, **kwargs)


def _agent_call(client, feature: str, *, system: list, messages: list, tools: list, model: Optional[str] = None,
                max_tokens: Optional[int] = None, tool_choice: str = "auto", timeout: Optional[float] = None,
                max_retries: int = 1) -> AgentStep:
    """One step of a tool-use loop: the model answers in text, or calls tools (any number at once). system: up to
    four blocks, each cached on Claude (prompt caching), so a conversation's later steps and turns read them from the
    cache. tool_choice "none" keeps the tools in the request (earlier steps used them) but asks for text. Logged to
    usage_events as `feature`, or tutor_tool_<name> when the step calls a tool. timeout: seconds for this call, which
    is tried at most 1 + max_retries times, so a slow provider can't hold a turn for the client's default ten minutes."""
    model = _model(feature, model)
    if timeout:
        client = client.with_options(max_retries=max_retries)
    limit = max_tokens or models.FEATURES[feature].max_tokens
    if models.ANTHROPIC:
        role = models.FEATURES[feature].role
        blocks = [{"type": "text", "text": block, "cache_control": {"type": "ephemeral"}}
                  for block in system if block][:MAX_CACHED_BLOCKS]
        with _claude_stream(
            client, feature,
            model=model,
            max_tokens=limit + CLAUDE_HEADROOM.get(role, 4000),
            output_config={"effort": models.CLAUDE_EFFORT.get(role, "medium")},
            **({"system": blocks} if blocks else {}),
            messages=claude_agent_turns(messages),
            **({"tools": claude_tools(tools), "tool_choice": {"type": tool_choice}} if tools else {}),
            **({"timeout": timeout} if timeout else {}),
        ) as stream:
            # The SDK's timeout bounds each network read, not the whole streamed answer; this bounds the whole call
            # (TU2 final round): at `timeout` seconds a timer closes the stream, even one stalled between events, and
            # the call counts as a timeout.
            if timeout:
                capped = _whole_call_cap(stream, timeout)
                live = tutor_stream.current(feature)  # the student sees this answer as it is written
                if live:
                    live.begin_step()
                try:
                    for event in stream:
                        if capped.is_set():
                            break
                        if live:
                            tutor_stream.forward(live, event)
                except Exception:
                    if not capped.is_set():
                        raise
                finally:
                    capped.timer.cancel()
                if capped.is_set():
                    raise TimeoutError(f"{feature}: the stream ran past {timeout:.1f}s")
            message = stream.get_final_message()
        if message.stop_reason == "refusal":
            logger.warning("claude refused feature=%s", feature)
            step = AgentStep("", [])
        else:
            raw = [block for block in map(_claude_block, message.content) if block]
            text = "".join(block["text"] for block in raw if block["type"] == "text").strip()
            calls = [ToolCall(block["id"], block["name"], _json_arguments(block["input"])) for block in raw if block["type"] == "tool_use"]
            step = AgentStep(text, calls, raw)
        usage = message.usage
        cached = int(getattr(usage, "cache_read_input_tokens", 0) or 0)
        step.cache_write_tokens = int(getattr(usage, "cache_creation_input_tokens", 0) or 0)
        step.prompt_tokens = int(usage.input_tokens or 0) + cached + step.cache_write_tokens
        step.completion_tokens = int(usage.output_tokens or 0)
        step.cached_tokens = cached
    else:
        extra = _reasoning_options(model)
        options = {"extra_body": extra} if extra else {}
        response = client.chat.completions.create(
            model=model, max_tokens=limit + (REASONING_HEADROOM if extra else 0), messages=_openai_agent_messages(system, messages),
            **({"tools": tools, "tool_choice": tool_choice} if tools else {}), **({"timeout": timeout} if timeout else {}), **options)
        reply = response.choices[0].message
        calls = [ToolCall(getattr(call, "id", "") or f"call-{index}", call.function.name, _json_arguments(call.function.arguments))
                 for index, call in enumerate(getattr(reply, "tool_calls", None) or [])]
        usage = getattr(response, "usage", None)
        details = getattr(usage, "prompt_tokens_details", None)
        step = AgentStep((reply.content or "").strip(), calls, [],
                         int(getattr(usage, "prompt_tokens", 0) or 0), int(getattr(usage, "completion_tokens", 0) or 0),
                         int(getattr(details, "cached_tokens", 0) or 0))
    logged = SimpleNamespace(usage=SimpleNamespace(prompt_tokens=step.prompt_tokens, completion_tokens=step.completion_tokens,
                                                   prompt_tokens_details=SimpleNamespace(
                                                       cached_tokens=step.cached_tokens, cache_write_tokens=step.cache_write_tokens)))
    named = [call.name for call in step.calls if call.name != "reply_info"]  # reply_info only reports on an answer
    log_usage(logged, f"tutor_tool_{named[0]}" if named else feature, model)
    return step


def _claude(client, feature: str, model: str, limit: int, *, messages: list, response_format=None,
            temperature=None, extra_body=None, timeout=None, tools=None, thinking=None, **_ignored):
    role = models.FEATURES[feature].role if feature in models.FEATURES else models.LIGHT
    json_mode = (response_format or {}).get("type") == "json_object"
    system, turns = claude_request(messages, json_mode)
    output_config = {"effort": models.CLAUDE_EFFORT.get(role, "medium")}
    # OpenAI's response_format {"type": "json_schema", "json_schema": {"schema": ...}} becomes Claude's structured output,
    # output_config.format {"type": "json_schema", "schema": ...}: the reply is then exactly one object of that schema.
    if (response_format or {}).get("type") == "json_schema":
        output_config["format"] = {"type": "json_schema", "schema": response_format["json_schema"]["schema"]}
    # Streamed, so long guides never hit the request timeout; get_final_message() collects it.
    # No server-side `fallbacks`: its targets are Opus models only, which Classroom never uses.
    with _claude_stream(
        client, feature,
        model=model,
        max_tokens=limit + CLAUDE_HEADROOM.get(role, 4000),
        output_config=output_config,
        **({"thinking": thinking} if thinking else {}),
        # As text blocks: the API answered a plain-string system prompt with
        # "system: Input should be a valid array". With no system prompt, none is sent.
        **({"system": [{"type": "text", "text": system}]} if system else {}),
        messages=turns,
        **({"tools": claude_tools(tools), "tool_choice": {"type": "auto"}} if tools else {}),
        # The SDK's own Timeout, never httpx.Timeout: it runs on another HTTP library and refuses that one before any call.
        # Each network read is bounded too (closing a socket from another thread doesn't wake a read that is stuck).
        timeout=timeout or (Timeout(min(deadline_for(feature), 120.0), connect=10.0) if deadline_for(feature) else NOT_GIVEN),
    ) as stream:
        # The SDK's timeout bounds each network read; the deadline bounds the whole streamed answer.
        cap = deadline_for(feature)
        capped = _watchdog.watch(stream, cap) if cap else None
        try:
            message = stream.get_final_message()
        except Exception:
            if capped is not None and capped.is_set():
                logger.warning("model deadline feature=%s cap=%.0fs", feature, cap)
                raise ModelDeadline(f"{feature}: the call ran past {cap:.0f}s") from None
            raise
        finally:
            if capped is not None:
                capped.cancel()
        if capped is not None and capped.is_set():  # closed at the deadline but ended quietly: a partial answer
            logger.warning("model deadline feature=%s cap=%.0fs", feature, cap)
            raise ModelDeadline(f"{feature}: the call ran past {cap:.0f}s")
    text = "".join(block.text for block in message.content if getattr(block, "type", "") == "text").strip()
    if json_mode:
        text = text.removeprefix("```json").removeprefix("```").removesuffix("```").strip()
    calls = [_claude_tool_call(block) for block in message.content if getattr(block, "type", "") == "tool_use"]
    finish = {"end_turn": "stop", "max_tokens": "length", "refusal": "content_filter", "tool_use": "tool_calls"}.get(message.stop_reason, "stop")
    if message.stop_reason == "max_tokens":
        logger.warning("claude ran out of room feature=%s max_tokens=%s", feature, limit + CLAUDE_HEADROOM.get(role, 4000))
    if message.stop_reason == "refusal":
        logger.warning("claude refused feature=%s", feature)
        text, calls = "", []
    usage = message.usage
    response = SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content=text, tool_calls=calls or None), finish_reason=finish,
                                 stop_reason=message.stop_reason)],
        usage=SimpleNamespace(
            prompt_tokens=(usage.input_tokens or 0) + (getattr(usage, "cache_read_input_tokens", 0) or 0),
            completion_tokens=usage.output_tokens or 0,
            prompt_tokens_details=SimpleNamespace(cached_tokens=getattr(usage, "cache_read_input_tokens", 0) or 0),
        ),
    )
    return response
