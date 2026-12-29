"""The provider adapters and the LangChain handler.

None of ``anthropic``, ``openai`` or ``langchain_core`` is installed for these tests. The adapters are
exercised against small fake clients shaped like the real ones (resource objects with a ``create`` method,
sync and async, answers with attribute access), and the handler against a stand-in ``langchain_core.callbacks``
module whose ``BaseCallbackHandler`` is an empty class, driven with the callback arguments LangChain documents.
"""

import asyncio
import json
import sys
import time
import types as pytypes
import uuid
from types import SimpleNamespace as NS

import pytest
from support import OK_BATCH

from accredited_agentic import RunLimitExceeded
from accredited_agentic.integrations import anthropic as aa_anthropic
from accredited_agentic.integrations import openai as aa_openai
from accredited_agentic.integrations.langchain import callback_handler


@pytest.fixture
def aa(stub, client):
    s = stub([OK_BATCH])
    errors = []
    c = client(s, on_error=errors.append, batch_max_size=100)
    c.errors = errors

    def sent():
        c.flush()
        return s.events()

    c.sent = sent
    c.stub = s
    return c


class RateLimitError(Exception):
    status_code = 429


class Stream:
    consumed = False

    def __iter__(self):
        self.consumed = True
        yield NS(type="message_start")


class Resource:
    """A resource object as in both libraries: a method on an instance, keyword arguments only."""

    def __init__(self, answer):
        self._answer = answer
        self.calls = []

    def create(self, **params):
        self.calls.append(params)
        return self._answer(params)


class AsyncResource(Resource):
    async def create(self, **params):
        await asyncio.sleep(0)
        self.calls.append(params)
        return self._answer(params)


def anthropic_client(answer, resource=Resource):
    return NS(messages=resource(answer))


def openai_client(answer, resource=Resource):
    return NS(chat=NS(completions=resource(answer)), responses=resource(answer))


def message(**usage):
    return NS(id="msg_1", content=[NS(type="text", text="the answer text")], usage=NS(**usage))


# ---- anthropic -------------------------------------------------------------------------------------


def test_anthropic_records_a_message_with_the_tokens_the_answer_reports(aa):
    client = anthropic_client(lambda p: message(input_tokens=25, output_tokens=150, cache_read_input_tokens=2000))
    assert aa_anthropic.instrument(client, aa) is client
    answer = client.messages.create(
        model="claude-sonnet-4-5", max_tokens=100, messages=[{"role": "user", "content": "the prompt text"}]
    )
    assert answer.id == "msg_1" and len(client.messages.calls) == 1
    (event,) = aa.sent()
    del event["eventId"], event["occurredAt"]
    assert isinstance(event.pop("durationMs"), int)
    assert event == {
        "type": "model.completed",
        "model": "claude-sonnet-4-5",
        "provider": "anthropic",
        "inputTokens": 25,
        "outputTokens": 150,
        "cachedInputTokens": 2000,
    }
    sent = json.dumps(aa.stub.calls)
    assert "prompt text" not in sent and "answer text" not in sent


def test_anthropic_async_client_stays_async_and_is_recorded(aa):
    client = anthropic_client(lambda p: {"usage": {"input_tokens": 3, "output_tokens": 4}}, AsyncResource)
    aa_anthropic.instrument(client, aa, provider="bedrock")
    assert asyncio.iscoroutinefunction(client.messages.create)
    assert asyncio.run(client.messages.create(model="claude-haiku-4-5"))["usage"]["input_tokens"] == 3
    (event,) = aa.sent()
    assert (event["provider"], event["inputTokens"], event["outputTokens"]) == ("bedrock", 3, 4)
    assert "cachedInputTokens" not in event


def test_anthropic_hands_a_stream_on_untouched_and_records_no_token_counts(aa):
    stream = Stream()
    client = anthropic_client(lambda p: stream)
    aa_anthropic.instrument(client, aa)
    assert client.messages.create(model="claude-haiku-4-5", stream=True) is stream
    assert stream.consumed is False
    (event,) = aa.sent()
    assert (event["type"], event["model"]) == ("model.completed", "claude-haiku-4-5")
    assert not {"inputTokens", "outputTokens", "cachedInputTokens"} & set(event)


def test_anthropic_records_a_failure_and_raises_the_clients_own_error(aa):
    error = RateLimitError("rate limited: account acct_123")

    def answer(params):
        raise error

    client = anthropic_client(answer, AsyncResource)
    aa_anthropic.instrument(client, aa)
    with pytest.raises(RateLimitError) as caught:
        asyncio.run(client.messages.create(model="claude-opus-4-5"))
    assert caught.value is error
    (event,) = aa.sent()
    assert (event["type"], event["errorKind"], event["errorType"]) == (
        "model.failed",
        "resource_limit",
        "RateLimitError",
    )
    assert "acct_123" not in json.dumps(aa.stub.calls)


def test_anthropic_calls_join_the_run_and_are_stopped_by_its_limits_before_the_request(aa):
    client = anthropic_client(lambda p: message(input_tokens=1, output_tokens=1))
    aa_anthropic.instrument(client, aa)
    with pytest.raises(RunLimitExceeded):
        with aa.run("agent", max_duration_ms=5):
            client.messages.create(model="m")
            time.sleep(0.02)
            client.messages.create(model="m")
    assert len(client.messages.calls) == 1
    events = aa.sent()
    assert [e["type"] for e in events] == ["run.started", "model.completed", "run.failed"]
    assert events[1]["runId"] == events[0]["runId"] and events[1]["parentSpanId"] == events[0]["spanId"]


def test_a_client_is_instrumented_once_and_an_object_that_is_no_client_is_refused(aa):
    client = anthropic_client(lambda p: message())
    aa_anthropic.instrument(aa_anthropic.instrument(client, aa), aa)
    client.messages.create(model=None)
    (event,) = aa.sent()
    assert "model" not in event
    for not_a_client in (None, object(), NS(messages=None), NS(messages=NS(create="no"))):
        with pytest.raises(TypeError, match="does not look like an Anthropic client"):
            aa_anthropic.instrument(not_a_client, aa)


# ---- openai ----------------------------------------------------------------------------------------


def test_openai_reads_the_usage_of_a_chat_completion(aa):
    usage = NS(prompt_tokens=90, completion_tokens=12, prompt_tokens_details=NS(cached_tokens=64))
    client = openai_client(lambda p: NS(choices=[NS(message=NS(content="the answer text"))], usage=usage))
    assert aa_openai.instrument(client, aa) is client
    client.chat.completions.create(model="gpt-4.1-mini", messages=[])
    (event,) = aa.sent()
    assert (event["model"], event["provider"]) == ("gpt-4.1-mini", "openai")
    assert (event["inputTokens"], event["outputTokens"], event["cachedInputTokens"]) == (90, 12, 64)
    assert "answer text" not in json.dumps(event)


def test_openai_reads_the_usage_of_a_response_and_leaves_out_counts_it_does_not_have(aa):
    answers = [
        NS(usage=NS(input_tokens=40, output_tokens=8, input_tokens_details=NS(cached_tokens=0))),
        NS(usage=NS(input_tokens=5, output_tokens="many")),
        NS(usage=None),
    ]
    client = openai_client(lambda p: answers.pop(0), AsyncResource)
    aa_openai.instrument(client, aa, provider="azure-openai")

    async def main():
        for _ in range(3):
            await client.responses.create(model="gpt-5", input="hello")

    asyncio.run(main())
    first, second, third = aa.sent()
    assert (first["provider"], first["inputTokens"], first["outputTokens"], first["cachedInputTokens"]) == (
        "azure-openai",
        40,
        8,
        0,
    )
    assert second["inputTokens"] == 5 and "outputTokens" not in second
    assert third["type"] == "model.completed" and "inputTokens" not in third


def test_openai_hands_a_stream_on_and_classifies_a_failure(aa):
    stream = Stream()

    class InternalServerError(Exception):
        status_code = 500

    def answer(params):
        if params.get("stream"):
            return stream
        raise InternalServerError("upstream")

    client = openai_client(answer)
    aa_openai.instrument(client, aa)
    assert client.chat.completions.create(model="gpt-5", stream=True) is stream and not stream.consumed
    with pytest.raises(InternalServerError):
        client.chat.completions.create(model="gpt-5")
    streamed, failed = aa.sent()
    assert streamed["type"] == "model.completed" and "inputTokens" not in streamed
    assert (failed["type"], failed["errorKind"], failed["errorType"]) == (
        "model.failed",
        "infrastructure",
        "InternalServerError",
    )


def test_openai_with_one_endpoint_is_instrumented_and_with_neither_is_refused(aa):
    older = NS(chat=NS(completions=Resource(lambda p: NS(usage=NS(prompt_tokens=1)))))
    aa_openai.instrument(older, aa)
    older.chat.completions.create(model="gpt-4o")
    assert aa.sent()[0]["inputTokens"] == 1
    for not_a_client in (None, object(), NS(chat=None), NS(chat=NS())):
        with pytest.raises(TypeError, match="does not look like an OpenAI client"):
            aa_openai.instrument(not_a_client, aa)


# ---- langchain -------------------------------------------------------------------------------------


@pytest.fixture
def langchain(monkeypatch):
    """A stand-in for langchain_core.callbacks: the handler needs only the base class to exist."""
    callbacks = pytypes.ModuleType("langchain_core.callbacks")
    callbacks.BaseCallbackHandler = type("BaseCallbackHandler", (), {"raise_error": True})
    package = pytypes.ModuleType("langchain_core")
    package.callbacks = callbacks
    monkeypatch.setitem(sys.modules, "langchain_core", package)
    monkeypatch.setitem(sys.modules, "langchain_core.callbacks", callbacks)
    return callbacks


def test_langchain_handler_needs_langchain_core_and_says_so(aa, monkeypatch):
    monkeypatch.setitem(sys.modules, "langchain_core", None)
    monkeypatch.setitem(sys.modules, "langchain_core.callbacks", None)
    with pytest.raises(ImportError, match="pip install langchain-core"):
        callback_handler(aa)


def test_langchain_maps_a_chain_with_a_model_and_a_tool_to_one_run(aa, langchain):
    handler = callback_handler(aa)
    assert isinstance(handler, langchain.BaseCallbackHandler) and handler.raise_error is False
    chain, inner, llm, tool = (uuid.uuid4() for _ in range(4))
    with aa.run("outer", session_id="session-0001") as outer:
        handler.on_chain_start(
            {"id": ["langchain", "agents", "AgentExecutor"]}, {"input": "the question"}, run_id=chain
        )
        handler.on_chain_start(None, {"input": "the question"}, run_id=inner, parent_run_id=chain, name="Step")
        handler.on_chat_model_start(
            {"name": "ChatAnthropic"},
            [["the prompt text"]],
            run_id=llm,
            parent_run_id=inner,
            metadata={"ls_provider": "anthropic", "ls_model_name": "claude-sonnet-4-5"},
            invocation_params={"model": "ignored"},
        )
        usage = {"input_tokens": 30, "output_tokens": 9, "input_token_details": {"cache_read": 20}}
        handler.on_llm_end(
            NS(generations=[[NS(text="the answer text", message=NS(usage_metadata=usage))]], llm_output=None),
            run_id=llm,
        )
        handler.on_tool_start({"name": "search"}, "the tool input", run_id=tool, parent_run_id=chain)
        handler.on_tool_end("the tool output", run_id=tool)
        handler.on_chain_end({"output": "x"}, run_id=inner)
        handler.on_chain_end({"output": "the final answer"}, run_id=chain)
    events = aa.sent()
    assert [e["type"] for e in events] == [
        "run.started",
        "run.started",
        "model.completed",
        "action.completed",
        "run.completed",
        "run.completed",
    ]
    _, started, model, action, completed, _ = events
    assert started["name"] == "AgentExecutor" and started["parentRunId"] == outer.run_id
    assert started["sessionId"] == "session-0001"
    run_id = started["runId"]
    assert run_id != outer.run_id and completed["runId"] == run_id and isinstance(completed["durationMs"], int)
    assert (model["runId"], model["parentSpanId"]) == (run_id, started["spanId"])
    assert (model["model"], model["provider"]) == ("claude-sonnet-4-5", "anthropic")
    assert (model["inputTokens"], model["outputTokens"], model["cachedInputTokens"]) == (30, 9, 20)
    assert (action["tool"], action["action"], action["runId"]) == ("search", "invoke", run_id)
    assert action["parentSpanId"] == started["spanId"] and action["spanId"] != model["spanId"]
    sent = json.dumps(aa.stub.calls)
    for private in ("the question", "prompt text", "answer text", "tool input", "tool output", "final answer"):
        assert private not in sent
    assert handler._steps == {}


def test_langchain_reports_failures_by_kind_and_reads_the_older_token_usage(aa, langchain):
    handler = callback_handler(aa)
    chain, llm, llm2, tool = (uuid.uuid4() for _ in range(4))
    boom = RateLimitError("the prompt was secret")
    handler.on_chain_start({"name": "Pipeline"}, {}, run_id=chain)
    handler.on_llm_start({}, ["p"], run_id=llm, parent_run_id=chain, invocation_params={"model_name": "gpt-4o"})
    handler.on_llm_end(
        NS(generations=[], llm_output={"token_usage": {"prompt_tokens": 11, "completion_tokens": 2}}), run_id=llm
    )
    handler.on_tool_start({}, "in", run_id=tool, parent_run_id=chain)
    handler.on_tool_error(KeyError("k"), run_id=tool)
    handler.on_llm_start({}, ["p"], run_id=llm2, parent_run_id=chain)
    handler.on_llm_error(boom, run_id=llm2)
    handler.on_chain_error(boom, run_id=chain)
    started, first, action, second, failed = aa.sent()
    assert started["name"] == "Pipeline" and "parentRunId" not in started
    assert (first["model"], first["inputTokens"], first["outputTokens"]) == ("gpt-4o", 11, 2)
    assert "provider" not in first
    assert (action["type"], action["tool"], action["errorKind"], action["errorType"]) == (
        "action.failed",
        "tool",
        "tool",
        "KeyError",
    )
    assert (second["type"], second["errorKind"], second["errorType"]) == (
        "model.failed",
        "resource_limit",
        "RateLimitError",
    )
    assert "model" not in second and "inputTokens" not in second
    # The chain failed with the error of its model call, so it says the same kind.
    assert (failed["type"], failed["errorKind"], failed["errorType"]) == (
        "run.failed",
        "resource_limit",
        "RateLimitError",
    )
    assert "secret" not in json.dumps(aa.stub.calls)


def test_langchain_calls_outside_a_chain_and_unknown_ends_are_handled(aa, langchain):
    handler = callback_handler(aa)
    llm, chain = uuid.uuid4(), uuid.uuid4()
    # A model called on its own: reported, in no run. A parent the handler never saw counts as none.
    handler.on_llm_start({}, ["p"], run_id=llm, parent_run_id=uuid.uuid4())
    handler.on_llm_end(NS(generations=[[NS(message=None)]], llm_output={}), run_id=llm)
    # An end without a start (the handler was attached late) reports nothing.
    handler.on_llm_end(NS(), run_id=uuid.uuid4())
    handler.on_chain_end({}, run_id=uuid.uuid4())
    handler.on_chain_start({}, {}, run_id=chain)
    handler.on_chain_error(ValueError("x"), run_id=chain)
    model, started, failed = aa.sent()
    assert model["type"] == "model.completed" and "runId" not in model and "inputTokens" not in model
    assert "name" not in started
    assert (failed["type"], failed["errorKind"], failed["errorType"]) == ("run.failed", "application", "ValueError")


def test_a_failure_inside_the_langchain_handler_goes_to_on_error_not_to_langchain(aa, langchain, monkeypatch):
    handler = callback_handler(aa)
    monkeypatch.setattr(aa, "observe", lambda event: 1 / 0)
    handler.on_chain_start({}, {}, run_id=uuid.uuid4())
    assert [type(e) for e in aa.errors] == [ZeroDivisionError]
