"""0.2.0 behaviour: error categories, uncertain outcomes, transport safety (redirects, plain http),
Retry-After, the version header. Runs against the loopback stub in support.py."""

from __future__ import annotations

import json
import re
import time
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from pathlib import Path

import pytest
from support import KEY, OK_BATCH, STATE, wait_until

import accredited_agentic
from accredited_agentic import (
    API_VERSION,
    ERROR_CATEGORIES,
    AccreditedError,
    ActionState,
    FlushResult,
    __version__,
    _client,
    init,
    is_executed,
    is_uncertain,
    require_executed,
)

REFUND = dict(tool="sandbox_billing", action="invoice.refund", amount_minor=100, currency="USD")
FULL = {
    "id": "req_1",
    "requestId": "r-1",
    "decision": "ALLOW",
    "reasonCode": "WITHIN_POLICY",
    "status": "EXECUTED",
    "statusReason": None,
    "approvalId": None,
    "policyVersion": 1,
    "policyVersionId": "v1",
    "expiresAt": None,
    "execution": {"outcome": "succeeded", "receiptId": "rc_1", "result": None, "error": None},
    "replayed": False,
}
NONE = {"outcome": "not_started", "receiptId": None, "result": None, "error": None}
UNKNOWN = {
    **FULL,
    "status": "UNKNOWN",
    "statusReason": "DOWNSTREAM_UNCERTAIN",
    "execution": {**NONE, "outcome": "unknown"},
}


def raised(fn) -> AccreditedError:
    with pytest.raises(AccreditedError) as ctx:
        fn()
    return ctx.value


def fail(status, code, headers=None):
    """An error answer with extra response headers."""
    payload = json.dumps({"error": {"code": code, "message": code, "correlationId": "corr-1"}}).encode()
    return ("raw", status, payload, {"content-length": str(len(payload)), **(headers or {})})


class Clock:
    """Stands in for the ``time`` module inside the client: records sleeps instead of waiting."""

    def __init__(self):
        self.sleeps = []
        self.offset = 0.0

    def sleep(self, seconds):
        self.sleeps.append(seconds)

    def monotonic(self):
        return time.monotonic() + self.offset


@pytest.fixture
def clock(monkeypatch):
    c = Clock()
    monkeypatch.setattr(_client, "time", c)
    return c


# ---- version -----------------------------------------------------------------------------------------


def test_the_version_matches_the_package_metadata_and_names_the_api_version():
    text = (Path(__file__).resolve().parents[1] / "pyproject.toml").read_text()
    assert re.search(r'^version = "(.+)"$', text, re.M).group(1) == __version__ == _client.VERSION
    assert API_VERSION == "v1"
    assert accredited_agentic.__version__ == "0.2.0"
    for name in accredited_agentic.__all__:
        assert hasattr(accredited_agentic, name)


def test_sends_a_generic_client_name_and_version_as_the_user_agent(stub, client):
    s = stub([(200, FULL)])
    client(s).get_status("req_1")
    headers = s.calls[0]["headers"]
    assert headers["user-agent"] == f"accredited-agentic-sdk-python/{__version__}"
    assert headers["authorization"] == f"Bearer {KEY}"
    # Nothing about the machine or the interpreter.
    assert set(headers) <= {"user-agent", "authorization", "content-type", "host", "accept-encoding", "connection"}


# ---- error categories --------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "status,code,category,retryable",
    [
        (401, "UNAUTHENTICATED", "authentication", False),
        (401, "KEY_EXPIRED", "authentication", False),
        (401, "SOMETHING_NEW", "authentication", False),
        (403, "FORBIDDEN", "authorization", False),
        (403, "SCOPE_VIOLATION", "authorization", False),
        (400, "VALIDATION_FAILED", "invalid_request", False),
        (404, "NOT_FOUND", "invalid_request", False),
        (409, "IDEMPOTENCY_CONFLICT", "invalid_request", False),
        (402, "PLAN_LIMIT", "invalid_request", False),
        (413, "PAYLOAD_TOO_LARGE", "invalid_request", False),
        (429, "RATE_LIMITED", "rate_limit", True),
        (429, "QUOTA_EXCEEDED", "rate_limit", False),
        (429, "SOMETHING_NEW", "rate_limit", True),
        (500, "INTERNAL", "server", True),
        (503, "UPSTREAM_UNAVAILABLE", "server", True),
        (503, "NOT_CONFIGURED", "server", True),
    ],
)
def test_an_http_error_has_a_category(stub, client, status, code, category, retryable):
    s = stub([fail(status, code)])
    e = raised(lambda: client(s, max_retries=0).authorize(**REFUND))
    assert (e.code, e.status, e.category, e.retryable) == (code, status, category, retryable)
    assert e.correlation_id == "corr-1" and e.retry_after_ms is None
    assert e.category in ERROR_CATEGORIES


def test_connection_timeout_and_unreadable_answers_each_have_their_own_category(stub, client):
    gone = stub([(200, STATE)])
    gone.close()
    e = raised(lambda: client(gone, max_retries=0).authorize(**REFUND))
    assert (e.code, e.category, e.status, e.retryable) == ("NETWORK", "connection", 0, True)
    e = raised(lambda: client(stub([("hang", 0.3)]), timeout_ms=30, max_retries=0).authorize(**REFUND))
    assert (e.code, e.category, e.status, e.retryable) == ("TIMEOUT", "timeout", 0, True)
    page = b"<html>"
    s = stub([("raw", 200, page, {"content-length": str(len(page))})])
    e = raised(lambda: client(s, max_retries=0).authorize(**REFUND))
    assert (e.code, e.category, e.retryable) == ("INVALID_RESPONSE", "invalid_response", True)


def test_configuration_dropped_events_and_unrecognised_codes():
    e = raised(lambda: init(base_url="https://x", api_key=KEY, max_retries=-1))
    assert (e.code, e.category, e.retryable) == ("CONFIG", "configuration", False)
    seen = []
    c = init(base_url="https://x", api_key=KEY, batch_max_queue=1, batch_max_size=100, flush_interval_ms=0, on_error=seen.append)
    c.observe(type="custom")
    c.observe(type="custom")
    c.observe(type="custom", params={"x": object()})
    assert [(x.code, x.category) for x in seen] == [("QUEUE_FULL", "event_dropped"), ("INVALID_EVENT", "event_dropped")]
    odd = AccreditedError("x", "SOMETHING", 0)
    assert (odd.category, odd.retryable) == ("unknown", False)
    assert set(_client._CODE_CATEGORY.values()) <= set(ERROR_CATEGORIES)


@pytest.mark.parametrize("body", [{"error": "nope"}, {"error": None}, {"error": {"code": 7, "message": ""}}, [1]])
def test_an_error_body_that_is_not_the_documented_shape_still_gives_a_usable_error(stub, client, body):
    e = raised(lambda: client(stub([(400, body)])).authorize(**REFUND))
    assert (e.code, e.status, e.message, e.correlation_id) == ("HTTP_ERROR", 400, "HTTP 400", None)


def test_the_key_is_removed_from_a_server_message_and_the_message_is_bounded(stub, client):
    s = stub([(400, {"error": {"code": "X", "message": f"bad {KEY} " * 200, "correlationId": 5}})])
    e = raised(lambda: client(s).authorize(**REFUND))
    assert KEY not in e.message and "[key]" in e.message and len(e.message) <= 500
    assert e.correlation_id is None


# ---- uncertain outcomes ------------------------------------------------------------------------------


def test_execute_returns_unknown_as_it_is_and_never_as_executed(stub, client):
    state = client(stub([(200, UNKNOWN)])).execute("req_1")
    assert state.status == "UNKNOWN"
    assert state.uncertain and is_uncertain(state)
    assert not state.executed and not is_executed(state)
    e = raised(state.require_executed)
    assert (e.code, e.category, e.retryable, e.status) == ("OUTCOME_UNCERTAIN", "uncertain_outcome", False, 0)
    assert e.details == {
        "id": "req_1",
        "request_id": "r-1",
        "decision": "ALLOW",
        "status": "UNKNOWN",
        "reason_code": "WITHIN_POLICY",
        "status_reason": "DOWNSTREAM_UNCERTAIN",
    }


def test_an_unknown_execution_outcome_is_uncertain_whatever_the_status_says():
    odd = ActionState.from_wire({**FULL, "execution": {**NONE, "outcome": "unknown"}})
    assert odd.uncertain and not odd.executed
    assert raised(lambda: require_executed(odd)).code == "OUTCOME_UNCERTAIN"


def test_a_state_without_execution_details_is_neither_executed_nor_uncertain():
    for execution in (None, "done", []):
        bare = ActionState.from_wire({"status": "EXECUTED", "decision": "ALLOW", "execution": execution})
        assert not bare.executed and not bare.uncertain


def test_require_executed_returns_a_confirmed_execution_unchanged():
    state = ActionState.from_wire(FULL)
    assert require_executed(state) is state and state.require_executed() is state
    assert state.executed and not state.uncertain


@pytest.mark.parametrize(
    "over,code,category",
    [
        ({"decision": "DENY", "status": "DENIED", "reasonCode": "HARD_LIMIT_EXCEEDED"}, "POLICY_DENIED", "policy_denial"),
        ({"decision": "DENY", "status": "DENIED", "reasonCode": "AGENT_SUSPENDED"}, "AGENT_SUSPENDED", "agent_suspension"),
        ({"decision": "DENY", "status": "DENIED", "reasonCode": "ORG_SUSPENDED"}, "AGENT_SUSPENDED", "agent_suspension"),
        ({"status": "CANCELLED", "statusReason": "AGENT_SUSPENDED"}, "AGENT_SUSPENDED", "agent_suspension"),
        ({"decision": "REQUIRE_APPROVAL", "status": "APPROVAL_DENIED"}, "POLICY_DENIED", "policy_denial"),
        ({"decision": "REQUIRE_APPROVAL", "status": "EXPIRED"}, "POLICY_DENIED", "policy_denial"),
        ({"status": "CANCELLED"}, "POLICY_DENIED", "policy_denial"),
        ({"status": "FAILED", "execution": {**NONE, "outcome": "failed"}}, "EXECUTION_FAILED", "execution_failed"),
        ({"decision": "REQUIRE_APPROVAL", "status": "PENDING_APPROVAL"}, "NOT_EXECUTED", "not_executed"),
        ({"status": "AUTHORIZED"}, "NOT_EXECUTED", "not_executed"),
        ({"status": "DISPATCHING"}, "NOT_EXECUTED", "not_executed"),
    ],
)
def test_require_executed_says_why_an_action_did_not_run(over, code, category):
    state = ActionState.from_wire({**FULL, "execution": NONE, **over})
    e = raised(state.require_executed)
    assert (e.code, e.category, e.retryable) == (code, category, False)
    assert e.details["id"] == "req_1" and e.details["status"] == over["status"]


# Before 0.2.0 an answer without a decision became an ActionState with decision "" (see the report).
@pytest.mark.parametrize(
    "body",
    [
        {},
        {"id": "req_1", "status": "AUTHORIZED"},
        {"id": "req_1", "decision": "ALLOW"},
        {"id": "req_1", "decision": "ALLOW", "status": ""},
        {"id": "req_1", "decision": "allow", "status": "AUTHORIZED"},
        {"id": "req_1", "decision": "MAYBE", "status": "AUTHORIZED"},
        {"id": "req_1", "decision": True, "status": "AUTHORIZED"},
        {"id": "req_1", "decision": ["ALLOW"], "status": "AUTHORIZED"},
        {"id": "req_1", "decision": "ALLOW", "status": 7},
    ],
)
def test_an_answer_with_no_usable_decision_is_an_error_never_a_state(stub, client, body):
    c = client(stub([(200, body)]))
    for call in (lambda: c.authorize(**REFUND), lambda: c.get_status("req_1"), lambda: c.execute("req_1")):
        e = raised(call)
        assert (e.code, e.category, e.status) == ("INVALID_RESPONSE", "invalid_response", 200)


# ---- redirects ---------------------------------------------------------------------------------------


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
def test_a_redirect_is_an_error_is_not_retried_and_is_not_followed(stub, client, status):
    other = stub([(200, FULL)])
    payload = b"{}"
    s = stub([("raw", status, payload, {"location": other.url + "/api/v1/actions/authorize", "content-length": "2"})])
    e = raised(lambda: client(s).authorize(**REFUND))
    assert (e.code, e.status, e.category, e.retryable) == ("REDIRECT", status, "invalid_response", False)
    assert len(s.calls) == 1 and other.calls == []


def test_events_are_dropped_and_counted_when_the_server_redirects(stub, client):
    s = stub([("raw", 302, b"", {"location": "https://elsewhere.test/", "content-length": "0"}), OK_BATCH])
    c = client(s)
    c.observe(type="custom")
    assert raised(c.flush).code == "REDIRECT"
    assert c.queued == 0
    assert c.flush() == FlushResult(accepted=0, duplicates=0, dropped=1)


# ---- the base URL ------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1:8791",
        "http://127.8.9.10",
        "http://localhost:8791/",
        "http://LOCALHOST",
        "http://localhost.",
        "http://gateway.localhost:8080",
        "http://[::1]:8791",
        "https://gw.test",
        "https://gw.test:8443/prefix",
        "  https://gw.test  ",
    ],
)
def test_accepts_https_anywhere_and_http_to_this_machine(url):
    assert init(base_url=url, api_key=KEY, flush_interval_ms=0) is not None


@pytest.mark.parametrize(
    "url",
    [
        "http://gw.test",
        "http://10.0.0.5:8791",
        "http://192.168.1.20",
        "http://127.0.0.1.evil.test",
        "http://localhost.evil.test",
        "http://[::2]",
        "http://0.0.0.0:8791",
        "http://127.1",
    ],
)
def test_refuses_plain_http_to_another_host(url):
    e = raised(lambda: init(base_url=url, api_key=KEY))
    assert (e.code, e.status) == ("CONFIG", 0) and "allow_insecure_http" in e.message


def test_allows_plain_http_to_another_host_only_when_asked_to():
    c = init(base_url="http://gateway:8791", api_key=KEY, allow_insecure_http=True, flush_interval_ms=0)
    assert "http://gateway:8791/api/v1" in repr(c)
    e = raised(lambda: init(base_url="http://gateway:8791", api_key=KEY, allow_insecure_http="yes"))
    assert e.code == "CONFIG"


@pytest.mark.parametrize(
    "url",
    [
        "127.0.0.1:8791",
        "gw.test",
        "ftp://gw.test",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "//gw.test",
        "https://",
        "https://user:pass@gw.test",
        "https://user@gw.test",
        "https://gw.test/?x=1",
        "https://gw.test/?",
        "https://gw.test/#frag",
        "https://gw.test:port",
        "https://[::1",
        " ",
    ],
)
def test_refuses_a_base_url_that_is_not_a_plain_http_address(url):
    e = raised(lambda: init(base_url=url, api_key=KEY))
    assert (e.code, e.category) == ("CONFIG", "configuration")


@pytest.mark.parametrize("suffix", ["", "/", "///", "/api/v1", "/api/v1/"])
def test_the_api_path_is_not_doubled(stub, suffix):
    s = stub([(200, FULL)])
    init(base_url=s.url + suffix, api_key=KEY, flush_interval_ms=0).get_status("req_1")
    assert s.calls[0]["path"] == "/api/v1/actions/req_1"


def test_max_retry_after_ms_is_checked():
    assert raised(lambda: init(base_url="https://x", api_key=KEY, max_retry_after_ms=-1)).code == "CONFIG"
    assert raised(lambda: init(base_url="https://x", api_key=KEY, max_retry_after_ms=1.5)).code == "CONFIG"
    init(base_url="https://x", api_key=KEY, max_retry_after_ms=0)


# ---- Retry-After -------------------------------------------------------------------------------------


@pytest.mark.parametrize("status,code", [(429, "RATE_LIMITED"), (503, "UPSTREAM_UNAVAILABLE")])
def test_waits_as_long_as_the_server_asks_then_sends_the_same_request_again(stub, client, clock, status, code):
    s = stub([fail(status, code, {"retry-after": "3"}), (200, STATE)])
    assert client(s).authorize(**REFUND).status == "AUTHORIZED"
    assert clock.sleeps == [3.0]
    assert s.calls[0]["body"]["requestId"] == s.calls[1]["body"]["requestId"]


def test_reads_an_http_date(stub, client, clock):
    when = format_datetime(datetime.now(timezone.utc) + timedelta(seconds=5), usegmt=True)
    s = stub([fail(429, "RATE_LIMITED", {"retry-after": when}), (200, FULL)])
    client(s).get_status("req_1")
    assert 3.0 < clock.sleeps[0] <= 5.0


def test_a_date_in_the_past_or_without_a_zone_does_not_break_the_wait(stub, client, clock):
    s = stub(
        [
            fail(429, "RATE_LIMITED", {"retry-after": "Sun, 27 Dec 2020 10:00:02 GMT"}),
            fail(429, "RATE_LIMITED", {"retry-after": "Sun, 27 Dec 2020 10:00:02"}),
            (200, FULL),
        ]
    )
    client(s).get_status("req_1")
    assert len(clock.sleeps) == 2 and all(0.2 <= x < 0.6 for x in clock.sleeps)


def test_a_short_retry_after_never_shortens_the_backoff(stub, client, clock):
    s = stub([fail(429, "RATE_LIMITED", {"retry-after": "0"}), (200, FULL)])
    client(s).get_status("req_1")
    assert 0.2 <= clock.sleeps[0] < 0.3


def test_fails_at_once_when_the_server_asks_for_longer_than_the_cap(stub, client, clock):
    s = stub([fail(429, "RATE_LIMITED", {"retry-after": "11"})])
    e = raised(lambda: client(s).authorize(**REFUND))
    assert (e.code, e.category, e.retry_after_ms) == ("RATE_LIMITED", "rate_limit", 11_000)
    assert len(s.calls) == 1 and clock.sleeps == []


def test_the_cap_is_configurable(stub, client, clock):
    s = stub([fail(503, "UPSTREAM_UNAVAILABLE", {"retry-after": "20"}), (200, FULL)])
    client(s, max_retry_after_ms=20_000).get_status("req_1")
    assert clock.sleeps == [20.0]


def test_retries_stay_bounded_whatever_the_header_says(stub, client, clock):
    s = stub([fail(429, "RATE_LIMITED", {"retry-after": "1"})])
    e = raised(lambda: client(s, max_retries=2).authorize(**REFUND))
    assert (e.code, e.retry_after_ms) == ("RATE_LIMITED", 1000)
    assert len(s.calls) == 3 and clock.sleeps == [1.0, 1.0]
    assert len({c["body"]["requestId"] for c in s.calls}) == 1


@pytest.mark.parametrize("value", ["soon", "-5", "1e3", "Infinity", " ", "9" * 400])
def test_an_unusable_retry_after_is_ignored(stub, client, clock, value):
    s = stub([fail(429, "RATE_LIMITED", {"retry-after": value}), (200, FULL)])
    client(s).get_status("req_1")
    assert len(s.calls) == 2 and clock.sleeps[0] < 0.4


def test_retry_after_is_ignored_on_other_answers(stub, client, clock):
    s = stub([fail(500, "INTERNAL", {"retry-after": "9"}), (200, FULL)])
    client(s).get_status("req_1")
    assert clock.sleeps[0] < 0.4
    e = raised(lambda: client(stub([fail(400, "VALIDATION_FAILED", {"retry-after": "9"})])).get_status("x"))
    assert e.retry_after_ms is None
    assert _client._retry_after(429, None) is None


def test_an_exhausted_quota_is_never_retried(stub, client, clock):
    s = stub([fail(429, "QUOTA_EXCEEDED", {"retry-after": "1"})])
    e = raised(lambda: client(s).authorize(**REFUND))
    assert (e.code, e.retryable) == ("QUOTA_EXCEEDED", False)
    assert len(s.calls) == 1 and clock.sleeps == []


def test_backoff_grows_has_jitter_and_stops_at_four_seconds(stub, client, clock):
    s = stub([fail(503, "UPSTREAM_UNAVAILABLE")])
    raised(lambda: client(s, max_retries=7).authorize(**REFUND))
    assert len(s.calls) == 8
    floors = [0.2, 0.4, 0.8, 1.6, 3.2, 4.0, 4.0]
    assert all(low <= got < low + 0.1 for low, got in zip(floors, clock.sleeps))


def test_background_flushes_pause_as_long_as_the_server_asked_an_explicit_flush_does_not(stub, client, clock):
    s = stub([fail(429, "RATE_LIMITED", {"retry-after": "30"}), fail(429, "RATE_LIMITED", {"retry-after": "3600"}), OK_BATCH])
    seen = []
    c = client(s, max_retries=0, flush_interval_ms=10, batch_max_size=2, on_error=seen.append)
    c.observe(type="custom")
    assert wait_until(lambda: len(s.calls) == 1 and seen)
    assert (seen[0].code, seen[0].retry_after_ms) == ("RATE_LIMITED", 30_000)
    time.sleep(0.15)  # the timer fires several times and sends nothing
    assert len(s.calls) == 1 and c.queued == 1
    c.observe(type="custom")  # reaches the batch size: the size-triggered flush waits as well
    time.sleep(0.1)
    assert len(s.calls) == 1 and c.queued == 2
    assert raised(c.flush).code == "RATE_LIMITED"  # an explicit flush is sent
    assert len(s.calls) == 2
    clock.offset += 59  # an hour was asked for; the pause is capped at a minute
    time.sleep(0.1)
    assert len(s.calls) == 2
    clock.offset += 2
    # The queue is empty from the moment the batch is taken, which is before the stub records the call.
    assert wait_until(lambda: c.queued == 0 and len(s.calls) == 3)
    assert len(s.calls) == 3
    c.close()


# ---- delivery is never claimed without confirmation ------------------------------------------------------


@pytest.mark.parametrize("body", [{}, {"accepted": "many"}, {"accepted": True}, {"accepted": 1.5}, {"duplicates": 1}])
def test_a_batch_is_kept_when_the_answer_does_not_say_how_many_were_accepted(stub, client, body):
    s = stub([(200, body), OK_BATCH])
    c = client(s, max_retries=0)
    c.observe(type="custom")
    e = raised(c.flush)
    assert (e.code, e.status) == ("INVALID_RESPONSE", 200)
    assert c.queued == 1
    assert c.flush() == FlushResult(accepted=1, duplicates=0, dropped=0)


def test_events_the_server_rejected_are_counted_as_dropped_not_delivered(stub, client):
    s = stub([(200, {"accepted": 1, "duplicates": "x", "rejected": 1})])
    c = client(s)
    c.observe(type="custom")
    c.observe(type="custom")
    assert c.flush() == FlushResult(accepted=1, duplicates=0, dropped=1)


# ---- events are fitted to the server's limits ----------------------------------------------------------


def test_text_fields_are_cut_to_the_limits_the_server_enforces(stub, client):
    s = stub([OK_BATCH])
    c = client(s)
    long = "x" * 600
    event = {"type": "custom", "tool": long, "action": long, "resourceRef": long, "summary": long}
    assert c.observe(event, params={"note": long, "k" * 65: "left out", "k" * 64: "kept", 7: "kept"})
    assert c.observe(type="custom", tool="short", summary=None, amount_minor=5)
    assert c.flush().accepted == 2
    sent, small = s.events()
    assert [len(sent[k]) for k in ("tool", "action", "resourceRef", "summary")] == [64, 64, 128, 160]
    assert len(sent["params"]["note"]) == 500
    assert set(sent["params"]) == {"note", "k" * 64, "7"}
    assert (small["tool"], small["amountMinor"]) == ("short", 5) and "summary" not in small
    assert len(event["tool"]) == 600  # the caller's object is not changed


# ---- a caller-supplied event id ------------------------------------------------------------------------


def test_a_caller_supplied_event_id_is_sent_as_given(stub, client):
    s = stub([OK_BATCH])
    c = client(s)
    assert c.observe(type="custom", event_id="job-42:step.1_a")
    assert c.observe({"type": "custom", "eventId": "job-42:step.2_a"})
    assert c.observe(type="custom")
    c.flush()
    ids = [e["eventId"] for e in s.events()]
    assert ids[:2] == ["job-42:step.1_a", "job-42:step.2_a"]
    assert re.fullmatch(r"sdk-[0-9a-f-]{36}", ids[2])


@pytest.mark.parametrize("event_id", ["short", "has space in it", "x" * 129, "slash/not/allowed", "", 12345678])
def test_an_event_id_the_server_would_refuse_is_not_queued(stub, client, event_id):
    seen = []
    c = client(stub([OK_BATCH]), on_error=seen.append)
    assert c.observe(type="custom", event_id=event_id) is False
    assert c.queued == 0
    assert (seen[0].code, seen[0].category) == ("INVALID_EVENT", "event_dropped")
