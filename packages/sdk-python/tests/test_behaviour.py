"""Transport, retry, buffering and thread-safety behaviour, against the stub in support.py."""

import json
import subprocess
import sys
import textwrap
import threading
import time

import pytest
from support import KEY, OK_BATCH, SRC, STATE, wait_until

from accredited_agentic import AccreditedError, ActionState, FlushResult

REFUND = {"tool": "sandbox_billing", "action": "invoice.refund", "resource_id": "inv_1"}
ERR = lambda code, status=400: (status, {"error": {"code": code, "message": code.lower()}})  # noqa: E731


def raised(fn):
    with pytest.raises(AccreditedError) as info:
        fn()
    return info.value


# ---- requests ------------------------------------------------------------------------------------


def test_every_call_carries_the_key_and_json_content_type(stub, client):
    s = stub([(200, STATE)])
    c = client(s)
    c.authorize(**REFUND)
    c.get_status("req_1")
    c.execute("req_1")
    assert [x["headers"]["authorization"] for x in s.calls] == [f"Bearer {KEY}"] * 3
    assert {x["headers"]["content-type"] for x in s.calls} == {"application/json"}


def test_authorize_sends_every_given_field_and_omits_the_rest(stub, client):
    s = stub([(200, STATE)])
    client(s).authorize(
        tool="t",
        action="a.b",
        request_id="r-9",
        recipient="acct_9",
        amount_minor=0,
        currency="USD",
        reason="because",
        params={"sku": "x", "qty": 2, "rush": False, "note": None},
    )
    assert s.calls[0]["body"] == {
        "tool": "t",
        "action": "a.b",
        "requestId": "r-9",
        "recipient": "acct_9",
        "amountMinor": 0,  # zero is a value, not "missing"
        "currency": "USD",
        "reason": "because",
        "params": {"sku": "x", "qty": 2, "rush": False, "note": None},
    }


def test_a_generated_request_id_is_unique_per_call(stub, client):
    s = stub([(200, STATE)])
    c = client(s)
    for _ in range(20):
        c.authorize(**REFUND)
    assert len({x["body"]["requestId"] for x in s.calls}) == 20


def test_ids_are_escaped_so_they_cannot_change_the_path(stub, client):
    s = stub([(200, STATE)])
    c = client(s)
    c.get_status("../../admin?x=1#f")
    c.execute("a b/c%2F")
    assert s.calls[0]["path"] == "/api/v1/actions/..%2F..%2Fadmin%3Fx%3D1%23f"
    assert s.calls[1]["path"] == "/api/v1/actions/a%20b%2Fc%252F/execute"


def test_a_denial_is_an_answer_not_an_error(stub, client):
    s = stub([(200, {"id": "req_2", "decision": "DENY", "status": "DENIED", "reasonCode": "LIMIT_EXCEEDED"})])
    st = client(s).authorize(**REFUND)
    assert isinstance(st, ActionState)
    assert (st.decision, st.status, st.reason_code) == ("DENY", "DENIED", "LIMIT_EXCEEDED")
    assert st.execution.outcome == "not_started"


# ---- retries are bounded -------------------------------------------------------------------------


@pytest.mark.parametrize("retries", [0, 1, 2])
def test_a_rate_limit_is_retried_exactly_max_retries_times(stub, client, retries):
    s = stub([ERR("RATE_LIMITED", 429)])
    e = raised(lambda: client(s, max_retries=retries).authorize(**REFUND, request_id="same"))
    assert (e.code, e.status) == ("RATE_LIMITED", 429)
    assert len(s.calls) == retries + 1
    assert {c["body"]["requestId"] for c in s.calls} == {"same"}


def test_a_dead_backend_costs_a_bounded_number_of_attempts_and_time(stub, client):
    s = stub(["drop"])
    started = time.monotonic()
    e = raised(lambda: client(s, max_retries=3).get_status("req_1"))
    assert (e.code, e.status) == ("NETWORK", 0)
    assert len(s.calls) == 4
    # Backoff is 200 + 400 + 800 ms plus at most 100 ms of jitter each.
    assert 1.4 <= time.monotonic() - started < 3.0


@pytest.mark.parametrize("status", [500, 502, 503, 504])
def test_a_server_failure_is_retried_then_succeeds(stub, client, status):
    s = stub([ERR("INTERNAL", status), (200, STATE)])
    assert client(s).execute("req_1").status == "AUTHORIZED"
    assert len(s.calls) == 2


@pytest.mark.parametrize(
    "code,status",
    [
        ("VALIDATION_FAILED", 400),
        ("UNAUTHENTICATED", 401),
        ("FORBIDDEN", 403),
        ("NOT_FOUND", 404),
        ("IDEMPOTENCY_CONFLICT", 409),
        ("PAYLOAD_TOO_LARGE", 413),
        ("QUOTA_EXCEEDED", 429),
    ],
)
def test_an_answer_that_will_not_change_is_not_retried(stub, client, code, status):
    s = stub([ERR(code, status)])
    e = raised(lambda: client(s).authorize(**REFUND))
    assert (e.code, e.status) == (code, status)
    assert len(s.calls) == 1


def test_a_timeout_is_retried_and_reported_as_timeout(stub, client):
    s = stub([("hang", 0.3)])
    e = raised(lambda: client(s, timeout_ms=40, max_retries=1).authorize(**REFUND))
    assert (e.code, e.status) == ("TIMEOUT", 0)
    assert "40 ms" in str(e)
    assert len(s.calls) == 2


# ---- answers that are not what the API promises ---------------------------------------------------


def test_an_error_page_that_is_not_json_still_gives_a_typed_error(stub, client):
    html = b"<html><body>Bad gateway</body></html>"
    s = stub([("raw", 502, html, {"content-type": "text/html", "content-length": str(len(html))})])
    e = raised(lambda: client(s, max_retries=1).authorize(**REFUND))
    assert (e.code, e.status, str(e)) == ("HTTP_ERROR", 502, "HTTP 502")
    assert len(s.calls) == 2


def test_an_error_body_of_the_wrong_shape_is_tolerated(stub, client):
    s = stub([(400, {"error": "just a string"})])
    e = raised(lambda: client(s).authorize(**REFUND))
    assert (e.code, e.status, e.details, e.correlation_id) == ("HTTP_ERROR", 400, None, None)


def test_a_success_cut_off_mid_body_is_a_network_error(stub, client):
    s = stub([("raw", 200, b'{"id": "req_1", "deci', {"content-type": "application/json", "content-length": "400"})])
    e = raised(lambda: client(s, max_retries=0).authorize(**REFUND))
    assert (e.code, e.status) == ("NETWORK", 0)


def test_error_details_and_correlation_id_are_kept(stub, client):
    s = stub([(400, {"error": {"code": "VALIDATION_FAILED", "message": "bad", "correlationId": "c-7", "details": [{"path": "tool"}]}})])
    e = raised(lambda: client(s).authorize(**REFUND))
    assert (e.correlation_id, e.details, e.message) == ("c-7", [{"path": "tool"}], "bad")


# ---- the key stays out of everything a caller might log ------------------------------------------


@pytest.mark.parametrize("answer", ["drop", ("hang", 0.2), ERR("INTERNAL", 500), ERR("UNAUTHENTICATED", 401)])
def test_the_key_is_in_no_error_text(stub, client, answer):
    seen = []
    s = stub([answer])
    c = client(s, max_retries=0, timeout_ms=50, on_error=seen.append)
    e = raised(lambda: c.authorize(**REFUND))
    c.observe(type="custom")
    c.close()  # the failed flush goes to on_error
    assert seen
    for err in [e, *seen]:
        text = "|".join([repr(err), str(err), repr(err.args), repr(getattr(err, "details", None))])
        assert KEY not in text
    assert KEY not in repr(c) and KEY not in str(c)


# ---- waiting -------------------------------------------------------------------------------------


def test_waiting_stops_at_each_settled_status(stub, client):
    for final in ["DENIED", "AUTHORIZED", "EXECUTED", "FAILED", "UNKNOWN", "CANCELLED", "EXPIRED", "APPROVAL_DENIED"]:
        s = stub([(200, {**STATE, "status": "DISPATCHING"}), (200, {**STATE, "status": final})])
        assert client(s).wait_for_outcome("req_1", poll_ms=1).status == final
        assert len(s.calls) == 2


def test_waiting_is_bounded_and_invents_no_outcome(stub, client):
    s = stub([(200, {**STATE, "status": "PENDING_APPROVAL"})])
    started = time.monotonic()
    st = client(s).wait_for_outcome("req_1", poll_ms=10, timeout_ms=80)
    assert st.status == "PENDING_APPROVAL"
    assert st.execution.outcome == "not_started"
    assert 0.07 <= time.monotonic() - started < 1.0
    assert 3 <= len(s.calls) <= 12


def test_an_error_while_waiting_is_raised_not_swallowed(stub, client):
    s = stub([(200, {**STATE, "status": "QUEUED"}), ERR("NOT_FOUND", 404)])
    e = raised(lambda: client(s).wait_for_outcome("req_1", poll_ms=1))
    assert e.code == "NOT_FOUND"


# ---- monitoring: buffering and batching ----------------------------------------------------------


def test_observe_makes_no_network_call_until_a_flush(stub, client):
    s = stub([OK_BATCH])
    c = client(s, batch_max_size=10)
    for i in range(9):
        assert c.observe(type="custom", summary=str(i)) is True
    time.sleep(0.05)
    assert s.calls == [] and c.queued == 9


def test_a_flush_splits_the_queue_into_batches_in_order(stub, client):
    s = stub([OK_BATCH])
    c = client(s, batch_max_size=100)  # nothing is sent until flush
    for i in range(60):
        c.observe(type="custom", summary=str(i))
    c._max_size = 25
    assert c.flush() == FlushResult(accepted=60, duplicates=0, dropped=0)
    assert [len(x["body"]["events"]) for x in s.calls] == [25, 25, 10]
    assert [e["summary"] for e in s.events()] == [str(i) for i in range(60)]


def test_the_servers_duplicate_count_is_passed_on(stub, client):
    s = stub([(200, {"accepted": 1, "duplicates": 2})])
    c = client(s)
    for _ in range(3):
        c.observe(type="custom")
    assert c.flush() == FlushResult(accepted=1, duplicates=2, dropped=0)


def test_a_flush_of_nothing_calls_nothing(stub, client):
    s = stub([OK_BATCH])
    assert client(s).flush() == FlushResult(0, 0, 0)
    assert s.calls == []


def test_a_rate_limited_batch_is_kept_and_resent_with_the_same_event_ids(stub, client):
    s = stub([ERR("RATE_LIMITED", 429), OK_BATCH])
    c = client(s, max_retries=0)
    c.observe(type="action.attempted", tool="t")
    c.observe(type="action.completed", tool="t")
    assert raised(c.flush).code == "RATE_LIMITED"
    assert c.queued == 2
    assert c.flush().accepted == 2
    first, second = (x["body"]["events"] for x in s.calls)
    assert [e["eventId"] for e in first] == [e["eventId"] for e in second]
    assert [e["type"] for e in second] == ["action.attempted", "action.completed"]


def test_a_failed_batch_goes_back_in_front_of_newer_events(stub, client):
    s = stub(["drop", OK_BATCH])
    c = client(s, max_retries=0)
    c.observe(type="custom", summary="old")
    with pytest.raises(AccreditedError):
        c.flush()
    c.observe(type="custom", summary="new")
    c.flush()
    assert [e["summary"] for e in s.calls[1]["body"]["events"]] == ["old", "new"]


@pytest.mark.parametrize("code,status", [("VALIDATION_FAILED", 400), ("UNAUTHENTICATED", 401), ("FORBIDDEN", 403)])
def test_a_refused_batch_is_dropped_counted_and_not_resent(stub, client, code, status):
    s = stub([ERR(code, status), OK_BATCH])
    c = client(s)
    for _ in range(3):
        c.observe(type="custom")
    assert raised(c.flush).code == code
    assert c.queued == 0
    assert c.flush() == FlushResult(accepted=0, duplicates=0, dropped=3)
    assert c.flush().dropped == 0  # the count is reported once
    assert len(s.calls) == 1


def test_a_full_queue_drops_the_oldest_and_says_so(stub, client):
    seen = []
    s = stub([OK_BATCH])
    c = client(s, batch_max_queue=4, batch_max_size=100, on_error=seen.append)
    for i in range(10):
        assert c.observe(type="custom", summary=str(i)) is True
    assert c.queued == 4
    assert [e.code for e in seen] == ["QUEUE_FULL"] * 6
    r = c.flush()
    assert (r.accepted, r.dropped) == (4, 6)
    assert [e["summary"] for e in s.events()] == ["6", "7", "8", "9"]


def test_an_on_error_hook_that_raises_does_not_reach_the_agent(stub, client):
    def boom(_):
        raise RuntimeError("handler bug")

    s = stub(["drop"])
    c = client(s, max_retries=0, batch_max_queue=1, on_error=boom)
    assert c.observe(type="custom") is True
    assert c.observe(type="custom") is True  # overflow -> on_error -> raises inside the SDK only
    assert c.close() is None


def test_close_sends_what_is_queued_and_is_safe_to_repeat(stub, client):
    s = stub([OK_BATCH])
    c = client(s)
    c.observe(type="custom")
    c.close()
    c.close()
    assert len(s.calls) == 1 and c.queued == 0


def test_an_event_observed_after_close_is_still_delivered_by_the_next_flush(stub, client):
    s = stub([OK_BATCH])
    c = client(s)
    c.close()
    assert c.observe(type="custom", summary="late") is True
    assert c.flush().accepted == 1


def test_the_timer_restarts_for_an_event_observed_after_close(stub, client):
    s = stub([OK_BATCH])
    c = client(s, flush_interval_ms=20)
    c.observe(type="custom")
    c.close()
    c.observe(type="custom", summary="late")
    assert wait_until(lambda: len(s.events()) == 2)
    c.close()
    assert wait_until(lambda: not any(t.name == "aa-sdk-flush" and t.is_alive() for t in threading.enumerate()))


# ---- monitoring: redaction -----------------------------------------------------------------------


def test_built_in_redaction_removes_sensitive_param_keys_in_any_case(stub, client):
    s = stub([OK_BATCH])
    c = client(s)
    secret = {
        "client_secret": 1,
        "accessToken": 1,
        "PASSWORD": 1,
        "passwd": 1,
        "Authorization": 1,
        "api-key": 1,
        "api_key": 1,
        "APIKEY": 1,
        "credentials": 1,
        "system_prompt": 1,
        "reasoning": 1,
        "session_cookie": 1,
    }
    c.observe(type="custom", params={**secret, "invoice": "inv_1", "amount": 12, "ok": True, "none": None})
    c.flush()
    assert s.events()[0]["params"] == {"invoice": "inv_1", "amount": 12, "ok": True, "none": None}
    assert not any(k in json.dumps(s.calls[0]["body"]) for k in secret)


def test_redaction_does_not_change_the_callers_event(stub, client):
    s = stub([OK_BATCH])
    mine = {"type": "custom", "params": {"token": "t", "note": "n" * 600}}
    client(s).observe(mine)
    assert mine == {"type": "custom", "params": {"token": "t", "note": "n" * 600}}


def test_the_hook_runs_before_built_in_redaction_and_cannot_reintroduce_a_secret(stub, client):
    s = stub([OK_BATCH])
    c = client(s, redact=lambda e: {**e, "params": {**e.get("params", {}), "password": "added-by-hook"}})
    c.observe(type="custom", params={"a": 1})
    c.flush()
    assert s.events()[0]["params"] == {"a": 1}


def test_a_raising_hook_sends_nothing_at_all(stub, client):
    seen = []

    def hook(e):
        raise ValueError("card 4111 1111 1111 1111")  # even the hook's own message stays local

    s = stub([OK_BATCH])
    c = client(s, redact=hook, on_error=seen.append)
    assert c.observe(type="custom", summary="card 4111 1111 1111 1111") is False
    assert c.queued == 0
    c.flush()
    assert s.calls == [] and len(seen) == 1


def test_event_shape(stub, client):
    s = stub([OK_BATCH])
    c = client(s)
    c.observe(type="action.failed", tool="crm", action="contact.read", resource_ref="c_1", occurred_at="2026-01-02T03:04:05.000Z")
    c.observe({"type": "custom", "resourceRef": "wire"}, summary="kw wins", tool=None)
    c.flush()
    a, b = s.events()
    assert a["occurredAt"] == "2026-01-02T03:04:05.000Z"  # the caller's time is kept
    assert {k for k in a} == {"type", "tool", "action", "resourceRef", "occurredAt", "eventId"}
    assert b["resourceRef"] == "wire" and b["summary"] == "kw wins" and "tool" not in b


# ---- threads -------------------------------------------------------------------------------------


def test_fifty_threads_observing_lose_and_duplicate_nothing(stub, client):
    s = stub([OK_BATCH])
    c = client(s, batch_max_size=25, batch_max_queue=10_000)
    per_thread = 40
    start = threading.Barrier(50)

    def work(n):
        start.wait()
        for i in range(per_thread):
            assert c.observe(type="custom", summary=f"{n}-{i}")

    threads = [threading.Thread(target=work, args=(n,)) for n in range(50)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert wait_until(lambda: c.flush() is not None and c.queued == 0 and len(s.events()) == 2000, timeout=10)
    events = s.events()
    assert len({e["eventId"] for e in events}) == 2000
    assert {e["summary"] for e in events} == {f"{n}-{i}" for n in range(50) for i in range(per_thread)}
    assert max(len(x["body"]["events"]) for x in s.calls) <= 25
    assert s.max_in_flight == 1  # one flush at a time, so batches cannot overtake each other
    # Within one thread, events arrive in the order they were observed.
    for n in (0, 17, 49):
        mine = [int(e["summary"].split("-")[1]) for e in events if e["summary"].startswith(f"{n}-")]
        assert mine == sorted(mine)


def test_concurrent_flushes_share_one_request_and_one_result(stub, client):
    gate = threading.Event()
    s = stub([("gate", gate, (200, {"accepted": 3, "duplicates": 0}))])
    c = client(s)
    for _ in range(3):
        c.observe(type="custom")
    results = []
    threads = [threading.Thread(target=lambda: results.append(c.flush())) for _ in range(8)]
    for t in threads:
        t.start()
    assert wait_until(lambda: len(s.calls) == 1)
    time.sleep(0.05)
    gate.set()
    for t in threads:
        t.join(5)
    assert len(s.calls) == 1
    assert results == [FlushResult(3, 0, 0)] * 8


def test_concurrent_flushes_all_see_the_same_failure(stub, client):
    gate = threading.Event()
    s = stub([("gate", gate, ERR("FORBIDDEN", 403))])
    c = client(s)
    c.observe(type="custom")
    codes = []

    def go():
        try:
            c.flush()
        except AccreditedError as e:
            codes.append(e.code)

    threads = [threading.Thread(target=go) for _ in range(4)]
    for t in threads:
        t.start()
    assert wait_until(lambda: len(s.calls) == 1)
    time.sleep(0.05)
    gate.set()
    for t in threads:
        t.join(5)
    assert codes == ["FORBIDDEN"] * 4 and len(s.calls) == 1


def test_authorize_is_safe_from_many_threads(stub, client):
    s = stub([lambda call: (200, {**STATE, "requestId": call["body"]["requestId"]})])
    c = client(s)
    got = []
    threads = [threading.Thread(target=lambda n=n: got.append((n, c.authorize(**REFUND, request_id=f"r-{n}").request_id))) for n in range(30)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(got) == [(n, f"r-{n}") for n in range(30)]


# ---- what happens to queued events when the process ends -----------------------------------------

EXIT_SCRIPT = """
import os, sys
sys.path.insert(0, {src!r})
from accredited_agentic import init
aa = init(base_url={url!r}, api_key="k", flush_interval_ms=60000, max_retries=0)
for i in range(3):
    aa.observe(type="custom", summary=str(i))
{ending}
"""


def run_child(stub_url, ending):
    script = textwrap.dedent(EXIT_SCRIPT).format(src=str(SRC), url=stub_url, ending=ending)
    return subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=20)


def test_close_before_exit_delivers_the_queue(stub):
    s = stub([OK_BATCH])
    assert run_child(s.url, "aa.close()").returncode == 0
    assert len(s.events()) == 3


def test_a_normal_exit_without_close_loses_the_queue(stub):
    # Documented limitation: flushing runs on daemon threads and there is no exit hook.
    s = stub([OK_BATCH])
    done = run_child(s.url, "")
    assert done.returncode == 0 and done.stderr == ""
    assert s.events() == []


def test_a_sudden_exit_loses_the_queue_and_does_not_hang(stub):
    s = stub([OK_BATCH])
    assert run_child(s.url, "os._exit(7)").returncode == 7
    assert s.events() == []


def test_a_restarted_process_resends_nothing_from_before(stub):
    # The queue is in memory only: a second process starts empty.
    s = stub([OK_BATCH])
    run_child(s.url, "os._exit(0)")
    run_child(s.url, "aa.close()")
    assert [e["summary"] for e in s.events()] == ["0", "1", "2"]
