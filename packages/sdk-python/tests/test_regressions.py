"""One test (or a small group) per defect found during SDK validation. Each failed before its fix."""

import threading
import time
from datetime import datetime

import pytest
from support import OK_BATCH, STATE, wait_until

from accredited_agentic import AccreditedError, FlushResult, init

REFUND = {"tool": "sandbox_billing", "action": "invoice.refund"}


def raised(fn):
    with pytest.raises(AccreditedError) as info:
        fn()
    return info.value


# PY-1  An event that cannot be serialized poisoned its whole batch: flush raised TypeError, the batch had
#       already left the queue, and nothing counted or reported the loss.
@pytest.mark.parametrize(
    "bad",
    [
        {"type": "custom", "params": {"when": datetime(2026, 1, 1)}},
        {"type": "custom", "summary": {1, 2}},
        {"type": "custom", "params": {"blob": b"\x00\x01"}},
        {"type": "custom", "occurredAt": datetime(2026, 1, 1)},
    ],
)
def test_py1_an_unserializable_event_is_refused_alone(stub, client, bad):
    seen = []
    s = stub([OK_BATCH])
    c = client(s, on_error=seen.append)
    assert c.observe(type="custom", summary="good-1") is True
    assert c.observe(bad) is False
    assert c.observe(type="custom", summary="good-2") is True
    assert c.flush() == FlushResult(accepted=2, duplicates=0, dropped=0)
    assert [e["summary"] for e in s.events()] == ["good-1", "good-2"]
    assert [getattr(e, "code", None) for e in seen] == ["INVALID_EVENT"]


# PY-2  observe() promises never to raise, but raised for a malformed event or a hook returning a non-dict.
@pytest.mark.parametrize(
    "args,kwargs",
    [
        (("not a mapping",), {}),
        ((["type", "custom"],), {}),
        (({"type": "custom", "params": "not a mapping"},), {}),
        (({"type": "custom", "params": ["a"]},), {}),
        ((42,), {}),
    ],
)
def test_py2_observe_never_raises_for_a_malformed_event(stub, client, args, kwargs):
    seen = []
    c = client(stub([OK_BATCH]), on_error=seen.append)
    assert c.observe(*args, **kwargs) is False
    assert c.queued == 0
    assert len(seen) == 1 and seen[0].code == "INVALID_EVENT"


def test_py2_a_hook_returning_the_wrong_type_drops_the_event(stub, client):
    seen = []
    c = client(stub([OK_BATCH]), redact=lambda e: ["oops"], on_error=seen.append)
    assert c.observe(type="custom") is False
    assert c.queued == 0 and len(seen) == 1


# PY-3  While a flush was in flight, every observe() past the batch size started another thread that
#       blocked waiting for it: a slow or dead backend meant one thread per event.
def test_py3_a_slow_backend_does_not_cost_a_thread_per_event(stub, client):
    gate = threading.Event()
    s = stub([("gate", gate, (200, {"accepted": 5, "duplicates": 0})), OK_BATCH])
    c = client(s, batch_max_size=5, batch_max_queue=5000)
    before = threading.active_count()
    for i in range(400):
        c.observe(type="custom", summary=str(i))
    assert wait_until(lambda: len(s.calls) >= 1)
    sdk_threads = [t for t in threading.enumerate() if t.name.startswith("aa-sdk-flush")]
    assert len(sdk_threads) <= 2, f"{len(sdk_threads)} SDK threads for 400 events"
    assert threading.active_count() - before <= 4  # the stub's own handler thread is one of these
    gate.set()
    assert wait_until(lambda: c.queued == 0 and len(s.events()) == 400, timeout=10)
    assert len({e["eventId"] for e in s.events()}) == 400


def test_py3_a_dead_backend_does_not_cost_a_thread_per_event(stub, client):
    s = stub(["drop"])
    c = client(s, batch_max_size=5, batch_max_queue=50, max_retries=1)
    for i in range(300):
        c.observe(type="custom", summary=str(i))
        assert len([t for t in threading.enumerate() if t.name.startswith("aa-sdk-flush")]) <= 2
    assert c.queued <= 50


# PY-4  An error answer whose body was cut off escaped as a raw http.client exception, not AccreditedError,
#       and was not retried.
def test_py4_a_truncated_error_body_is_still_a_typed_retried_error(stub, client):
    s = stub([("raw", 503, b'{"error": {"co', {"content-type": "application/json", "content-length": "300"})])
    e = raised(lambda: client(s, max_retries=1).authorize(**REFUND))
    assert (e.code, e.status) == ("HTTP_ERROR", 503)
    assert len(s.calls) == 2


def test_py4_a_truncated_error_body_then_recovery(stub, client):
    s = stub([("raw", 500, b"{", {"content-length": "50"}), (200, STATE)])
    assert client(s).authorize(**REFUND).status == "AUTHORIZED"


# PY-5  Options that cannot work were accepted and failed later in confusing ways: max_retries=-1 raised a
#       bare AssertionError, batch_max_size=0 queued forever and never sent anything.
@pytest.mark.parametrize(
    "option",
    [
        {"max_retries": -1},
        {"max_retries": 1.5},
        {"max_retries": "3"},
        {"timeout_ms": 0},
        {"timeout_ms": -5},
        {"timeout_ms": None},
        {"batch_max_size": 0},
        {"batch_max_size": -1},
        {"batch_max_queue": 0},
        {"flush_interval_ms": -1},
        {"max_retries": True},
    ],
)
def test_py5_impossible_options_are_refused_at_init(option):
    with pytest.raises(AccreditedError) as info:
        init(base_url="http://127.0.0.1:1", api_key="k", **option)
    assert info.value.code == "CONFIG"
    assert next(iter(option)) in str(info.value)


@pytest.mark.parametrize("url", ["127.0.0.1:8791", "ftp://x", "file:///etc/passwd", "//host", "http://", " "])
def test_py5_a_base_url_that_is_not_http_is_refused(url):
    assert raised(lambda: init(base_url=url, api_key="k")).code == "CONFIG"


@pytest.mark.parametrize("key", [None, "", 123, b"aa_key"])
def test_py5_a_key_that_is_not_text_is_refused(key):
    assert raised(lambda: init(base_url="https://x", api_key=key)).code == "CONFIG"


def test_py5_a_key_with_a_line_break_cannot_inject_a_header():
    e = raised(lambda: init(base_url="https://x", api_key="aa_key\r\nX-Injected: 1"))
    assert e.code == "CONFIG" and "aa_key" not in str(e)


# PY-6  A 2xx answer that was not a JSON object (a proxy's HTML page, a truncated body, an array) was
#       accepted: authorize returned a state with an empty id and decision, and a flush discarded its batch
#       as if the server had taken it.
@pytest.mark.parametrize(
    "payload", [b"<html>Sign in to the network</html>", b"", b"[1, 2]", b'"ok"', b'{"id": "req_1", ', b"\xff\xfe"]
)
def test_py6_a_success_that_is_not_a_json_object_is_an_error(stub, client, payload):
    s = stub([("raw", 200, payload, {"content-type": "text/html", "content-length": str(len(payload))})])
    c = client(s, max_retries=0)
    for call in (lambda: c.authorize(**REFUND), lambda: c.get_status("req_1"), lambda: c.execute("req_1")):
        e = raised(call)
        assert (e.code, e.status) == ("INVALID_RESPONSE", 200)
    assert len(s.calls) == 3


# 0.2.0 (finding O-5): the TypeScript SDK repeated an unreadable 2xx within its retry limit and this one did
# not. Both now repeat it, with the same idempotency key, and fail with INVALID_RESPONSE when it persists.
def test_py6_an_unreadable_success_is_retried_with_the_same_key_within_the_limit(stub, client):
    page = b"<html>Sign in</html>"
    s = stub([("raw", 200, page, {"content-length": str(len(page))})])
    e = raised(lambda: client(s, max_retries=2).authorize(**REFUND))
    assert (e.code, e.status, e.category) == ("INVALID_RESPONSE", 200, "invalid_response")
    assert len(s.calls) == 3
    assert len({c["body"]["requestId"] for c in s.calls}) == 1


def test_py6_an_unreadable_success_followed_by_a_real_answer_is_the_real_answer(stub, client):
    page = b"<html>Sign in</html>"
    s = stub([("raw", 200, page, {"content-length": str(len(page))}), (200, STATE)])
    assert client(s).execute("req_1").status == "AUTHORIZED"
    assert len(s.calls) == 2


def test_py6_events_are_kept_when_the_answer_to_a_flush_is_not_json(stub, client):
    page = b"<html>captive portal</html>"
    s = stub([("raw", 200, page, {"content-length": str(len(page))}), OK_BATCH])
    c = client(s, max_retries=0)
    c.observe(type="custom", summary="keep me")
    assert raised(c.flush).code == "INVALID_RESPONSE"
    assert c.queued == 1
    assert c.flush() == FlushResult(accepted=1, duplicates=0, dropped=0)
    assert s.calls[0]["body"]["events"][0]["eventId"] == s.calls[1]["body"]["events"][0]["eventId"]


# PY-7  When a failed batch was put back into a queue that had filled up meanwhile, the events that no
#       longer fitted vanished without being counted or reported.
def test_py7_events_lost_when_a_failed_batch_no_longer_fits_are_counted(stub, client):
    seen = []
    gate = threading.Event()
    s = stub([("gate", gate, "drop"), OK_BATCH])
    c = client(s, max_retries=0, batch_max_size=4, batch_max_queue=6, on_error=seen.append)
    for i in range(3):
        c.observe(type="custom", summary=f"first-{i}")
    failed = []

    def go():
        try:
            c.flush()
        except AccreditedError as e:
            failed.append(e.code)

    t = threading.Thread(target=go)
    t.start()
    assert wait_until(lambda: len(s.calls) == 1)  # 3 events are out of the queue, in flight
    c._max_size = 100  # keep the next observes from starting their own flush
    for i in range(5):
        c.observe(type="custom", summary=f"later-{i}")
    gate.set()
    t.join(5)
    assert failed == ["NETWORK"]
    assert c.queued == 6  # 5 later + 1 of the 3 that failed; 2 did not fit
    r = c.flush()
    assert (r.accepted, r.dropped) == (6, 2)
    assert [e.code for e in seen if e.code == "QUEUE_FULL"] == ["QUEUE_FULL"]


# PY-8  A 429 from something in front of the API (no error code in the body) was treated as a permanent
#       refusal, so the batch was dropped instead of being kept for the next flush.
def test_py8_a_rate_limit_without_a_code_keeps_the_batch(stub, client):
    page = b"Too Many Requests"
    s = stub([("raw", 429, page, {"content-length": str(len(page))}), OK_BATCH])
    c = client(s, max_retries=0)
    c.observe(type="custom")
    e = raised(c.flush)
    assert (e.code, e.status) == ("HTTP_ERROR", 429)
    assert c.queued == 1
    assert c.flush().accepted == 1


def test_py8_a_quota_refusal_still_drops_the_batch(stub, client):
    s = stub([(429, {"error": {"code": "QUOTA_EXCEEDED", "message": "plan limit"}}), OK_BATCH])
    c = client(s)
    c.observe(type="custom")
    assert raised(c.flush).code == "QUOTA_EXCEEDED"
    assert c.queued == 0 and len(s.calls) == 1


# Not a defect (passed before any fix): close() also sends events observed while it was flushing. Kept as
# a guard for the second pass that close() now makes.
def test_close_sends_events_observed_while_it_was_flushing(stub, client):
    gate = threading.Event()
    s = stub([("gate", gate, (200, {"accepted": 1, "duplicates": 0})), OK_BATCH])
    c = client(s, batch_max_size=100)
    c.observe(type="custom", summary="a")
    closer = threading.Thread(target=c.close)
    closer.start()
    assert wait_until(lambda: len(s.calls) == 1)
    c.observe(type="custom", summary="b")
    time.sleep(0.02)
    gate.set()
    closer.join(5)
    assert c.queued == 0
    assert [e["summary"] for e in s.events()] == ["a", "b"]
