"""Runs, model calls, failure classification and the local run limits."""

import asyncio
import io
import json
import re
import socket
import threading
import time
import urllib.error
import uuid

import pytest
from support import OK_BATCH

import accredited_agentic
from accredited_agentic import AccreditedError, RunInfo, RunLimitExceeded, classify_error

ID = re.compile(r"[A-Za-z0-9._:-]{8,64}")


@pytest.fixture
def aa(stub, client):
    """A client with its stub server, the errors given to on_error, and sent() -> the events as sent."""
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


def types(events):
    return [e["type"] for e in events]


# ---- run -------------------------------------------------------------------------------------------


def test_run_reports_the_start_and_the_end_and_returns_what_the_function_returns(aa):
    assert aa.run("nightly-report", lambda: 42) == 42
    started, completed = aa.sent()
    assert started["type"] == "run.started" and started["name"] == "nightly-report"
    assert ID.fullmatch(started["runId"]) and ID.fullmatch(started["spanId"])
    assert "durationMs" not in started
    assert completed["type"] == "run.completed" and completed["runId"] == started["runId"]
    assert isinstance(completed["durationMs"], int) and "errorKind" not in completed


def test_run_as_a_context_manager_gives_the_run_and_does_not_swallow_the_error(aa):
    boom = TypeError("the customer is jane@example.com")
    with pytest.raises(TypeError) as caught:
        with aa.run("job", session_id="session-0001") as run:
            assert isinstance(run, RunInfo) and run == aa.current_run()
            assert run.name == "job" and run.session_id == "session-0001" and run.parent_run_id is None
            raise boom
    assert caught.value is boom
    assert aa.current_run() is None
    started, failed = aa.sent()
    assert failed["type"] == "run.failed" and failed["runId"] == started["runId"] == run.run_id
    assert failed["errorKind"] == "application" and failed["errorType"] == "TypeError"
    assert failed["sessionId"] == "session-0001"
    assert "jane@example.com" not in json.dumps(aa.stub.calls[0]["body"])


def test_run_as_a_decorator_makes_every_call_a_run_and_keeps_the_function(aa):
    @aa.run("triage")
    def triage(ticket, urgent=False):
        """Sorts a ticket."""
        return (ticket, urgent, aa.current_run().name)

    assert triage.__name__ == "triage" and triage.__doc__ == "Sorts a ticket."
    assert triage("t_1", urgent=True) == ("t_1", True, "triage")
    assert triage("t_2") == ("t_2", False, "triage")
    events = aa.sent()
    assert types(events) == ["run.started", "run.completed"] * 2
    assert events[0]["runId"] != events[2]["runId"]


def test_run_follows_async_code_and_keeps_concurrent_runs_apart(aa):
    step = aa.wrap("t", "step", lambda label: label)

    @aa.wrap("t", "outer")
    async def outer(label):
        await asyncio.sleep(0.001)
        return step(label)

    async def job(label, wait):
        async with aa.run(label) as run:
            await asyncio.sleep(wait)
            assert await outer(label) == label
            assert aa.current_run() == run
        return run.run_id

    @aa.run("decorated")
    async def decorated():
        await asyncio.sleep(0)
        return step("d")

    async def main():
        ids = await asyncio.gather(job("a", 0.01), job("b", 0.001))
        assert await decorated() == "d"
        assert await aa.run("passed", decorated) == "d"
        return ids

    run_a, run_b = asyncio.run(main())
    events = aa.sent()
    spans = {e["name"]: e["spanId"] for e in events if e["type"] == "run.started"}
    for label, run_id in (("a", run_a), ("b", run_b)):
        mine = [e for e in events if e.get("runId") == run_id and e["type"] == "action.completed"]
        outer_event = next(e for e in mine if e["action"] == "outer")
        step_event = next(e for e in mine if e["action"] == "step")
        assert outer_event["parentSpanId"] == spans[label]
        assert step_event["parentSpanId"] == outer_event["spanId"]
    # A run started inside a decorated run is its child.
    inner = [e for e in events if e["type"] == "run.started" and e["name"] == "decorated"][-1]
    passed = next(e for e in events if e["type"] == "run.started" and e["name"] == "passed")
    assert inner["parentRunId"] == passed["runId"] and inner["parentSpanId"] == passed["spanId"]
    assert types(events).count("run.completed") == 5


def test_a_run_inside_a_run_carries_its_parent_and_inherits_the_session(aa):
    with aa.run("parent", session_id="session-0001") as parent:
        with aa.run("child") as child:
            assert child.parent_run_id == parent.run_id and child.session_id == "session-0001"
        with aa.run("other", session_id="session-0002") as other:
            assert other.session_id == "session-0002"
        assert aa.current_run() == parent
    started = {e["name"]: e for e in aa.sent() if e["type"] == "run.started"}
    assert "parentRunId" not in started["parent"]
    assert started["child"]["parentRunId"] == parent.run_id
    assert started["child"]["parentSpanId"] == started["parent"]["spanId"]


def test_two_clients_do_not_share_a_run(aa, stub, client):
    other = client(stub([OK_BATCH]))
    with aa.run("mine"):
        assert other.current_run() is None
        other.wrap("t", "a", lambda: 1)()
    other.flush()
    assert "runId" not in other._queue and all("runId" not in e for e in other._queue)


def test_an_unusable_session_id_or_limit_is_reported_and_left_out(aa):
    tool = aa.wrap("t", "a", lambda: 1)
    with aa.run("r", session_id="no", max_tool_calls=-1, max_duration_ms=float("nan")):
        assert tool() + tool() == 2
    with aa.run("r", max_tool_calls=True, max_duration_ms="soon"):
        assert tool() == 1
    assert [e.code for e in aa.errors] == ["CONFIG"] * 5
    events = aa.sent()
    assert types(events).count("run.completed") == 2 and all("sessionId" not in e for e in events)


def test_the_run_says_why_it_failed_when_a_tool_error_ends_it(aa):
    class Throttled(Exception):
        status_code = 429

    @aa.wrap("search", "query")
    def flaky():
        raise RuntimeError("boom")

    @aa.wrap("search", "query")
    def limited():
        raise Throttled("slow down")

    with pytest.raises(RuntimeError):
        aa.run("one", flaky)
    with pytest.raises(Throttled):
        aa.run("two", limited)
    with pytest.raises(RuntimeError):
        with aa.run("outer"):
            aa.run("inner", flaky)
    failed = {e["name"]: e["errorKind"] for e in aa.sent() if e["type"] == "run.failed"}
    assert failed == {"one": "tool", "two": "resource_limit", "inner": "tool", "outer": "tool"}


def test_a_thread_started_inside_a_run_does_not_inherit_it_but_to_thread_does(aa):
    seen = {}

    def look(key):
        seen[key] = aa.current_run()

    async def main():
        async with aa.run("r") as run:
            await asyncio.to_thread(look, "to_thread")
            t = threading.Thread(target=look, args=("thread",))
            t.start()
            t.join()
            return run

    run = asyncio.run(main())
    assert seen == {"to_thread": run, "thread": None}


def test_the_code_runs_unreported_when_the_run_cannot_be_started(aa, monkeypatch):
    def broken():
        raise OSError("no entropy")

    tool = aa.wrap("t", "a", lambda n: n * 2)
    model = aa.wrap_model(lambda: "text")
    monkeypatch.setattr(uuid, "uuid4", broken)
    with aa.run("r") as run:
        assert run == RunInfo("", "r") and aa.current_run() is None
        assert tool(21) == 42
    assert aa.run("r", lambda: tool(1)) == 2
    assert aa.model_call(model="m") is False
    assert model() == "text"
    monkeypatch.undo()
    assert aa.errors and aa.queued == 0


def test_the_result_is_passed_through_when_reporting_fails_in_the_middle_of_a_run(aa, monkeypatch):
    tool = aa.wrap("t", "a", lambda n: n + 1)
    model = aa.wrap_model(lambda: "text", usage=lambda r: {"input_tokens": 1})

    def failing():
        raise ValueError("x")

    with aa.run("r"):
        monkeypatch.setattr(accredited_agentic._client, "_new_id", lambda prefix: 1 / 0)
        assert tool(1) == 2 and model() == "text"
        with pytest.raises(ValueError):
            aa.wrap("t", "b", failing)()
    assert any(isinstance(e, ZeroDivisionError) for e in aa.errors)


def test_a_run_left_in_another_context_than_it_was_entered_in_still_ends(aa):
    import contextvars

    # Entered in one context and left in a copy of it, as when a task finishes what another one began.
    scope = aa.run("moved")
    entered = contextvars.copy_context()
    entered.run(scope.__enter__)
    left = entered.copy()

    def leave():
        scope.__exit__(None, None, None)
        return aa.current_run()

    assert left.run(leave) is None
    assert types(aa.sent()) == ["run.started", "run.completed"]
    # In a context that is not in the run there is nothing to end, and nothing breaks.
    scope.__exit__(None, None, None)
    assert aa.queued == 0


# ---- wrap ------------------------------------------------------------------------------------------


def test_wrap_outside_a_run_sends_the_duration_and_no_run_ids(aa):
    ok = aa.wrap("billing", "invoice.read", lambda: "inv")

    @aa.wrap("billing", "invoice.refund")
    async def bad():
        raise LookupError("nope")

    assert ok() == "inv"
    with pytest.raises(LookupError):
        asyncio.run(bad())
    read, refund = aa.sent()
    assert read["type"] == "action.completed" and isinstance(read["durationMs"], int)
    assert "errorKind" not in read
    assert (refund["type"], refund["errorKind"], refund["errorType"]) == ("action.failed", "tool", "LookupError")
    for e in (read, refund):
        assert not {"runId", "spanId", "parentSpanId", "sessionId"} & set(e)


def test_the_attempt_and_the_outcome_of_one_call_share_a_span_and_describe_cannot_forge_ids(aa):
    tool = aa.wrap(
        "t", "a", lambda: 1, attempts=True, describe=lambda: {"resource_ref": "r_1", "run_id": "forged-run-id"}
    )
    with aa.run("r", session_id="session-0001") as run:
        tool()
    _, attempted, completed = aa.sent()[:3]
    assert attempted["type"] == "action.attempted" and "durationMs" not in attempted
    assert attempted["resourceRef"] == completed["resourceRef"] == "r_1"
    assert attempted["spanId"] == completed["spanId"]
    assert attempted["runId"] == completed["runId"] == run.run_id
    assert completed["sessionId"] == "session-0001"


# ---- model calls -----------------------------------------------------------------------------------


def test_model_call_records_exactly_the_fields_given(aa):
    assert aa.model_call(
        model="claude-sonnet-4-5",
        provider="anthropic",
        input_tokens=1200,
        output_tokens=300,
        cached_input_tokens=1000,
        duration_ms=812.4,
        cost_micros=5400,
        attempt=2,
        name="draft",
    )
    (event,) = aa.sent()
    assert event.pop("eventId").startswith("sdk-") and event.pop("occurredAt")
    assert event == {
        "type": "model.completed",
        "model": "claude-sonnet-4-5",
        "provider": "anthropic",
        "inputTokens": 1200,
        "outputTokens": 300,
        "cachedInputTokens": 1000,
        "durationMs": 812,
        "costMicros": 5400,
        "attempt": 2,
        "name": "draft",
    }


def test_model_call_records_a_failure_by_kind_and_class_inside_the_run(aa):
    class RateLimitError(Exception):
        pass

    class BadRequestError(Exception):
        status_code = 400

    with aa.run("r"):
        aa.model_call(model="gpt-x", provider="openai", error=RateLimitError("prompt was: a secret"))
        aa.model_call(model="gpt-x", error=BadRequestError("bad"))
    started, limited, bad = aa.sent()[:3]
    assert (limited["type"], limited["errorKind"], limited["errorType"]) == (
        "model.failed",
        "resource_limit",
        "RateLimitError",
    )
    assert limited["runId"] == started["runId"] and limited["parentSpanId"] == started["spanId"]
    assert ID.fullmatch(limited["spanId"])
    assert (bad["errorKind"], bad["errorType"]) == ("model", "BadRequestError")
    assert "secret" not in json.dumps(aa.stub.calls)


def test_wrap_model_keeps_the_function_and_reports_one_event_per_call(aa):
    @aa.wrap_model(provider="local", model=lambda request: request["model"], usage=lambda r: r["usage"])
    def complete(request):
        """Completes."""
        return {"text": "echo:" + request["prompt"], "usage": {"input_tokens": 7, "outputTokens": 3, "other": 1}}

    assert complete.__doc__ == "Completes."
    assert complete({"model": "tiny-1", "prompt": "hi"})["text"] == "echo:hi"
    (event,) = aa.sent()
    assert event["type"] == "model.completed" and isinstance(event["durationMs"], int)
    assert (event["model"], event["provider"], event["inputTokens"], event["outputTokens"]) == ("tiny-1", "local", 7, 3)
    assert "other" not in event and "echo:hi" not in json.dumps(event)


def test_wrap_model_keeps_an_async_function_async_and_takes_the_model_from_usage(aa):
    async def complete():
        await asyncio.sleep(0)
        return {"model": "served-model"}

    wrapped = aa.wrap_model(complete, usage=lambda r: {"model": r["model"], "cost_micros": 12})
    assert asyncio.iscoroutinefunction(wrapped)
    assert asyncio.run(wrapped()) == {"model": "served-model"}
    (event,) = aa.sent()
    assert (event["type"], event["model"], event["costMicros"]) == ("model.completed", "served-model", 12)


def test_wrap_model_reports_a_failure_and_raises_the_same_error(aa):
    class APITimeoutError(Exception):
        pass

    boom = APITimeoutError("x")

    def sync():
        raise boom

    async def async_():
        raise KeyboardInterrupt()

    with pytest.raises(APITimeoutError) as caught:
        aa.wrap_model(sync, model="m1")()
    assert caught.value is boom
    with pytest.raises(KeyboardInterrupt):
        asyncio.run(aa.wrap_model(async_)())
    first, second = aa.sent()
    assert (first["type"], first["model"], first["errorKind"], first["errorType"]) == (
        "model.failed",
        "m1",
        "infrastructure",
        "APITimeoutError",
    )
    assert (second["type"], second["errorKind"], second["errorType"]) == ("model.failed", "model", "KeyboardInterrupt")


def test_wrap_model_still_reports_the_call_when_usage_or_model_raises(aa):
    call = aa.wrap_model(lambda: "answer", model=lambda: 1 / 0, usage=lambda r: [][1])
    assert call() == "answer"
    assert sorted(type(e).__name__ for e in aa.errors) == ["IndexError", "ZeroDivisionError"]
    (event,) = aa.sent()
    assert event["type"] == "model.completed" and "model" not in event and isinstance(event["durationMs"], int)


def test_the_run_says_the_model_failed_when_a_model_error_ends_it(aa):
    class BadRequestError(Exception):
        status_code = 400

    @aa.wrap_model
    def call():
        raise BadRequestError("bad request")

    with pytest.raises(BadRequestError):
        aa.run("r", call)
    failed = next(e for e in aa.sent() if e["type"] == "run.failed")
    assert (failed["errorKind"], failed["errorType"]) == ("model", "BadRequestError")


# ---- limits ----------------------------------------------------------------------------------------


def test_the_tool_call_after_the_limit_is_stopped_before_the_function_is_called(aa):
    calls = []
    described = []
    tool = aa.wrap("t", "a", lambda: calls.append(1), describe=lambda: described.append(1))
    with pytest.raises(RunLimitExceeded) as caught:
        with aa.run("capped", max_tool_calls=2) as run:
            tool()
            tool()
            tool()
    limit = caught.value
    assert (limit.limit, limit.value, limit.run_id) == ("max_tool_calls", 2, run.run_id)
    assert "2 tool calls" in str(limit)
    assert len(calls) == 2 and len(described) == 2
    events = aa.sent()
    assert types(events) == ["run.started", "action.completed", "action.completed", "run.failed"]
    assert (events[3]["errorKind"], events[3]["errorType"]) == ("resource_limit", "RunLimitExceeded")


def test_the_run_ends_as_failed_even_when_the_agent_caught_the_error(aa):
    @aa.wrap("t", "a")
    async def tool():
        return "ok"

    @aa.wrap_model
    async def model():
        return "text"

    async def agent():
        await tool()
        try:
            await tool()
        except RunLimitExceeded as caught:
            # Once a limit is passed, model calls of the run are stopped as well.
            with pytest.raises(RunLimitExceeded):
                await model()
            return caught

    value = asyncio.run(aa.run("capped", max_tool_calls=1)(agent)())
    assert isinstance(value, RunLimitExceeded)
    events = aa.sent()
    assert (events[-1]["type"], events[-1]["errorKind"]) == ("run.failed", "resource_limit")
    assert not [e for e in events if e["type"].startswith("model.")]


def test_model_calls_do_not_count_as_tool_calls(aa):
    model = aa.wrap_model(lambda: "text")
    with aa.run("r", max_tool_calls=0):
        assert [model(), model()] == ["text", "text"]
    assert types(aa.sent()) == ["run.started", "model.completed", "model.completed", "run.completed"]


def test_the_first_tool_or_model_call_after_the_time_is_up_is_stopped(aa):
    calls = []
    model = aa.wrap_model(lambda: calls.append(1))
    tool = aa.wrap("t", "a", lambda: calls.append(1))
    with pytest.raises(RunLimitExceeded) as caught:
        with aa.run("timed", max_duration_ms=5):
            model()
            tool()
            time.sleep(0.02)
            model()
    assert (caught.value.limit, caught.value.value) == ("max_duration_ms", 5)
    assert "5 ms" in str(caught.value) and len(calls) == 2
    assert aa.sent()[-1]["errorKind"] == "resource_limit"


def test_the_calls_of_a_run_inside_count_against_the_outer_run(aa):
    tool = aa.wrap("t", "a", lambda: 1)
    with pytest.raises(RunLimitExceeded):
        with aa.run("outer", max_tool_calls=1):
            tool()
            aa.run("inner", tool)
    failed = [(e["name"], e["errorKind"]) for e in aa.sent() if e["type"] == "run.failed"]
    assert failed == [("inner", "resource_limit"), ("outer", "resource_limit")]


def test_no_limit_applies_outside_a_run(aa):
    tool = aa.wrap("t", "a", lambda: 1)
    assert [tool(), tool(), tool()] == [1, 1, 1]


# ---- classification --------------------------------------------------------------------------------


def _error(name, **attributes):
    return type(name, (Exception,), attributes)("m")


class _Response:
    status_code = 403


def _chained():
    try:
        try:
            raise ConnectionResetError("reset")
        except ConnectionResetError as cause:
            raise RuntimeError("wrapper") from cause
    except RuntimeError as err:
        return err


@pytest.mark.parametrize(
    ("error", "context", "expected"),
    [
        (_error("ApiError", status_code=429), "model", "resource_limit"),
        (_error("ApiError", code="insufficient_quota"), "model", "resource_limit"),
        (_error("RateLimitError"), None, "resource_limit"),
        (RunLimitExceeded("max_tool_calls", 1, "run_12345678"), "tool", "resource_limit"),
        (_error("ApiError", status=401), "model", "permission"),
        (_error("ApiError", response=_Response()), "tool", "permission"),
        (PermissionError("x"), "tool", "permission"),
        (_error("AuthenticationError"), "model", "permission"),
        (_error("ApiError", status_code=503), "model", "infrastructure"),
        (urllib.error.HTTPError("http://x", 502, "Bad Gateway", {}, io.BytesIO(b"")), None, "infrastructure"),
        (urllib.error.HTTPError("http://x", 404, "Not Found", {}, io.BytesIO(b"")), "tool", "tool"),
        (urllib.error.URLError("refused"), "tool", "infrastructure"),
        (ConnectionResetError("x"), "tool", "infrastructure"),
        (socket.gaierror(8, "nodename nor servname provided"), None, "infrastructure"),
        (TimeoutError("x"), "model", "infrastructure"),
        (_error("APIConnectionError"), "model", "infrastructure"),
        (_error("ApiError", code="ECONNRESET"), "tool", "infrastructure"),
        (_error("ApiError", code="EACCES"), "tool", "permission"),
        (_error("DNSError"), None, "infrastructure"),
        (_chained(), "tool", "infrastructure"),
        (json.JSONDecodeError("bad", "{", 0), "model", "invalid_response"),
        (_error("ValidationError"), "tool", "invalid_response"),
        (_error("OutputParserException"), "model", "invalid_response"),
        (_error("BadRequestError", status_code=400, type="invalid_request_error"), "model", "model"),
        (RuntimeError("x"), "tool", "tool"),
        (RuntimeError("x"), None, "application"),
        (RuntimeError("x"), "somewhere", "application"),
        (FileNotFoundError("x"), None, "application"),
        (None, None, "application"),
        (AccreditedError("t", "TIMEOUT", 0), None, "infrastructure"),
        (AccreditedError("t", "FORBIDDEN", 403), None, "permission"),
        (AccreditedError("t", "QUOTA_EXCEEDED", 429), None, "resource_limit"),
    ],
)
def test_classify_error(error, context, expected):
    assert classify_error(error, context) == expected
    assert expected in accredited_agentic.ERROR_KINDS


def test_classification_goes_by_status_and_names_never_by_the_message():
    assert classify_error(RuntimeError("429 rate limit timeout permission json")) == "application"


def test_an_error_that_cannot_be_read_is_classified_by_its_context():
    class Hostile(Exception):
        def __getattribute__(self, name):
            raise RuntimeError("do not touch")

    assert classify_error(Hostile(), "tool") == "tool"


def test_an_error_is_named_by_its_class(aa):
    odd = type("has spaces and a secret", (Exception,), {})

    def throws(value):
        def tool():
            raise value

        return aa.wrap("t", "a", tool)

    for value in (KeyError("k"), odd("x")):
        with pytest.raises(Exception):
            throws(value)()
    assert [e["errorType"] for e in aa.sent()] == ["KeyError", "Exception"]


# ---- limits of the event fields --------------------------------------------------------------------


def test_fields_the_server_would_refuse_are_left_out_or_fitted(aa):
    aa.observe(
        type="custom",
        run_id="short",
        span_id="has spaces in it",
        parent_run_id=12345678,
        session_id="session-0001",
        name="n" * 200,
        model="m" * 200,
        provider="p" * 200,
        error_type="e" * 200,
        error_kind="nonsense",
        duration_ms=-5,
        input_tokens=12.6,
        output_tokens=float("inf"),
        cached_input_tokens=5 * 10**12,
        attempt=True,
    )
    (event,) = aa.sent()
    del event["eventId"], event["occurredAt"]
    assert event == {
        "type": "custom",
        "sessionId": "session-0001",
        "name": "n" * 80,
        "model": "m" * 80,
        "provider": "p" * 40,
        "errorType": "e" * 80,
        "durationMs": 0,
        "inputTokens": 13,
        "cachedInputTokens": 1_000_000_000,
    }
