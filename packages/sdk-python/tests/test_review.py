"""Regression tests for the security review's SDK finding (SR-19): ids that change the request path, a
timeout that is a deadline for the whole attempt, a limit on the answer body, no proxy taken from the
environment, and action answers that are malformed beyond ``decision`` and ``status``.

Everything runs against servers on a loopback port. Each test failed before its fix.
"""

from __future__ import annotations

import json
import shutil
import socket
import ssl
import subprocess
import threading
import time

import pytest
from support import KEY, OK_BATCH, wait_until

from accredited_agentic import AccreditedError, ActionState, FlushResult, _client, init

REFUND = dict(tool="sandbox_billing", action="invoice.refund", amount_minor=100, currency="USD")
NONE = {"outcome": "not_started", "receiptId": None, "result": None, "error": None}
FULL = {
    "id": "req_1",
    "requestId": "r-1",
    "decision": "ALLOW",
    "reasonCode": "WITHIN_POLICY",
    "status": "AUTHORIZED",
    "statusReason": None,
    "approvalId": None,
    "policyVersion": 3,
    "policyVersionId": "pv_3",
    "expiresAt": "2027-01-01T00:00:00.000Z",
    "execution": NONE,
    "replayed": False,
}
LIMIT = 2 * 1024 * 1024
PROXY_VARIABLES = ("http_proxy", "https_proxy", "all_proxy", "no_proxy")


def raised(fn) -> AccreditedError:
    with pytest.raises(AccreditedError) as ctx:
        fn()
    return ctx.value


def enforced_calls(c):
    return (lambda: c.authorize(**REFUND), lambda: c.get_status("req_1"), lambda: c.execute("req_1"))


# ---- ids that would change the request path ------------------------------------------------------------


@pytest.mark.parametrize("id", [".", "..", "", "\ud800", 7, None, b"req_1"])
def test_an_id_that_would_change_the_path_is_refused_before_anything_is_sent(stub, client, id):
    # Before: ".." was sent as /api/v1/actions/.., which resolves to /api/v1/ (and to a sibling endpoint
    # for execute), with the key attached.
    s = stub([(200, FULL)])
    c = client(s)
    for call in (lambda: c.get_status(id), lambda: c.execute(id), lambda: c.wait_for_outcome(id, timeout_ms=1)):
        e = raised(call)
        assert (e.code, e.category, e.status, e.retryable) == ("INVALID_ID", "invalid_request", 0, False)
    assert s.calls == []


@pytest.mark.parametrize(
    ("id", "segment"),
    [
        ("req_1", "req_1"),
        ("...", "..."),
        (".a", ".a"),
        ("../x", "..%2Fx"),
        ("%2e%2e", "%252e%252e"),
        ("a b?c#d", "a%20b%3Fc%23d"),
    ],
)
def test_any_other_id_is_still_sent_as_one_path_segment(stub, client, id, segment):
    s = stub([(200, FULL)])
    c = client(s)
    c.get_status(id)
    c.execute(id)
    assert [(x["method"], x["path"]) for x in s.calls] == [
        ("GET", f"/api/v1/actions/{segment}"),
        ("POST", f"/api/v1/actions/{segment}/execute"),
    ]


# ---- the timeout is a deadline for the whole attempt -----------------------------------------------------


class Drip:
    """A loopback server that sends ``head`` at once and then ``tail`` one byte every ``gap`` seconds.

    Every read the client makes returns well inside a timeout that is larger than ``gap``, so only a
    deadline for the whole exchange ends the wait. ``tls`` is an ``ssl.SSLContext`` for an https server.
    """

    def __init__(self, head: bytes, tail: bytes, gap: float = 0.03, tls=None):
        self.head, self.tail, self.gap, self.tls = head, tail, gap, tls
        self.requests = 0
        self.listener = socket.socket()
        self.listener.bind(("127.0.0.1", 0))
        self.listener.listen(8)
        self.port = self.listener.getsockname()[1]
        self.url = f"{'https' if tls else 'http'}://localhost:{self.port}"
        self.open = True
        threading.Thread(target=self.accept, daemon=True).start()

    def accept(self):
        while self.open:
            try:
                conn, _ = self.listener.accept()
            except OSError:
                return
            threading.Thread(target=self.serve, args=(conn,), daemon=True).start()

    def serve(self, conn):
        try:
            if self.tls:
                conn = self.tls.wrap_socket(conn, server_side=True)
            seen = b""
            while b"\r\n\r\n" not in seen:
                seen += conn.recv(65536)
            # Read the request body too. Closing with it unread makes Linux reset the connection, and the
            # reset can reach the client before the answer does.
            head, _, rest = seen.partition(b"\r\n\r\n")
            declared = [
                line.split(b":", 1)[1] for line in head.split(b"\r\n") if line.lower().startswith(b"content-length:")
            ]
            missing = (int(declared[0]) if declared else 0) - len(rest)
            while missing > 0:
                chunk = conn.recv(65536)
                if not chunk:
                    break
                missing -= len(chunk)
            self.requests += 1
            conn.sendall(self.head)
            for byte in self.tail:
                conn.sendall(bytes([byte]))
                time.sleep(self.gap)
        except OSError:
            pass  # the client went away, which is what these tests are about
        finally:
            conn.close()

    def close(self):
        self.open = False
        self.listener.close()


@pytest.fixture
def drip():
    made = []

    def make(*args, **kwargs):
        d = Drip(*args, **kwargs)
        made.append(d)
        return d

    yield make
    for d in made:
        d.close()


def answer(status: int, body: dict, declare_length: bool = True):
    """(head, body) of an HTTP answer. Without a declared length the body ends when the connection does."""
    payload = json.dumps(body).encode()
    length = f"content-length: {len(payload)}\r\n" if declare_length else ""
    head = f"HTTP/1.1 {status} X\r\ncontent-type: application/json\r\n{length}connection: close\r\n\r\n"
    return head.encode(), payload


def timed(fn):
    started = time.monotonic()
    result = fn()
    return result, time.monotonic() - started


@pytest.mark.parametrize("declare_length", [True, False])
def test_a_body_that_trickles_in_ends_at_the_timeout_and_never_reads_as_allowed(drip, declare_length):
    # The whole body would take about 6 s; every single read returns within 30 ms.
    head, body = answer(200, FULL, declare_length)
    assert len(body) * 0.03 > 5
    d = drip(head, body)
    c = init(base_url=d.url, api_key=KEY, timeout_ms=300, max_retries=0, flush_interval_ms=0)
    for call in enforced_calls(c):
        e, took = timed(lambda: raised(call))
        assert (e.code, e.category, e.status) == ("TIMEOUT", "timeout", 0)
        assert 0.25 < took < 1.5
    assert d.requests == 3


def test_headers_that_trickle_in_end_at_the_timeout(drip):
    head, body = answer(200, FULL)
    d = drip(b"", head + body)
    c = init(base_url=d.url, api_key=KEY, timeout_ms=300, max_retries=0, flush_interval_ms=0)
    e, took = timed(lambda: raised(lambda: c.get_status("req_1")))
    assert (e.code, e.status) == ("TIMEOUT", 0)
    assert 0.25 < took < 1.5


def test_an_error_body_that_trickles_in_ends_at_the_timeout_and_keeps_its_status(drip):
    head, body = answer(403, {"error": {"code": "FORBIDDEN", "message": "no " * 60}})
    d = drip(head, body)
    c = init(base_url=d.url, api_key=KEY, timeout_ms=300, max_retries=0, flush_interval_ms=0)
    e, took = timed(lambda: raised(lambda: c.authorize(**REFUND)))
    # The status line arrived, so the answer is known to be a refusal; the unread body adds nothing.
    assert (e.code, e.category, e.status) == ("HTTP_ERROR", "authorization", 403)
    assert 0.25 < took < 1.5


def test_events_are_kept_when_the_answer_to_a_batch_trickles_in(drip):
    head, body = answer(200, {"accepted": 1, "duplicates": 0, "padding": "x" * 200})
    d = drip(head, body)
    c = init(base_url=d.url, api_key=KEY, timeout_ms=300, max_retries=0, flush_interval_ms=0)
    c.observe(type="custom")
    e, took = timed(lambda: raised(c.flush))
    assert e.code == "TIMEOUT" and took < 1.5
    assert c.queued == 1


def test_an_answer_that_arrives_slowly_but_inside_the_timeout_is_read(drip):
    head, body = answer(200, {"id": "req_1", "decision": "DENY", "status": "DENIED"})
    d = drip(head, body, gap=0.002)
    c = init(base_url=d.url, api_key=KEY, timeout_ms=5000, max_retries=0, flush_interval_ms=0)
    assert c.get_status("req_1").decision == "DENY"


def test_no_time_left_is_a_timeout_not_a_read_without_one():
    # A timeout of 0 would put the socket in non-blocking mode and a negative one is an error.
    with pytest.raises(socket.timeout):
        _client._time_left(time.monotonic() - 1)
    assert 0 < _client._time_left(time.monotonic() + 5) <= 5


def test_a_read_after_the_deadline_times_out_even_when_bytes_are_waiting():
    a, b = socket.socketpair()
    try:
        b.sendall(b"waiting")
        reader = _client._DeadlineReader(a, a.makefile("rb", buffering=0), time.monotonic() - 1)
        with pytest.raises(socket.timeout):
            reader.readinto(bytearray(7))
        live = _client._DeadlineReader(a, a.makefile("rb", buffering=0), time.monotonic() + 5)
        buffer = bytearray(7)
        assert live.readinto(buffer) == 7 and bytes(buffer) == b"waiting"
        reader.close()
        live.close()
    finally:
        a.close()
        b.close()


# ---- https goes through the same deadline ----------------------------------------------------------------


@pytest.fixture(scope="module")
def tls(tmp_path_factory):
    """A server context with a certificate for localhost made by the openssl program, and the certificate's path."""
    openssl = shutil.which("openssl")
    if not openssl:
        pytest.skip("the openssl program is needed to make a test certificate")
    folder = tmp_path_factory.mktemp("tls")
    key, cert = folder / "key.pem", folder / "cert.pem"
    made = subprocess.run(
        [openssl, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost"]
        + ["-addext", "subjectAltName=DNS:localhost", "-keyout", str(key), "-out", str(cert)],
        capture_output=True,
    )
    if made.returncode != 0:
        pytest.skip("the openssl program could not make a test certificate")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(str(cert), str(key))
    return context, str(cert)


def test_an_https_answer_is_read_through_a_verified_connection(drip, tls, monkeypatch):
    context, cert = tls
    monkeypatch.setenv("SSL_CERT_FILE", cert)
    head, body = answer(200, FULL)
    d = drip(head + body, b"", tls=context)
    c = init(base_url=d.url, api_key=KEY, max_retries=0, flush_interval_ms=0)
    assert c.authorize(**REFUND).id == "req_1"
    assert c.execute("req_1").decision == "ALLOW"


def test_an_https_server_with_an_unknown_certificate_is_refused(drip, tls, monkeypatch):
    context, cert = tls
    monkeypatch.delenv("SSL_CERT_FILE", raising=False)
    head, body = answer(200, FULL)
    d = drip(head + body, b"", tls=context)
    c = init(base_url=d.url, api_key=KEY, max_retries=0, flush_interval_ms=0)
    e = raised(lambda: c.authorize(**REFUND))
    assert (e.code, e.status) == ("NETWORK", 0)
    assert d.requests == 0  # nothing, and so no key, was sent


def test_an_https_body_that_trickles_in_ends_at_the_timeout(drip, tls, monkeypatch):
    context, cert = tls
    monkeypatch.setenv("SSL_CERT_FILE", cert)
    head, body = answer(200, FULL)
    d = drip(head, body, tls=context)
    c = init(base_url=d.url, api_key=KEY, timeout_ms=500, max_retries=0, flush_interval_ms=0)
    e, took = timed(lambda: raised(lambda: c.get_status("req_1")))
    assert (e.code, e.status) == ("TIMEOUT", 0)
    assert 0.4 < took < 2


def test_https_to_a_server_that_does_not_speak_tls_is_a_network_error(stub):
    s = stub([(200, FULL)])
    c = init(base_url=s.url.replace("http://", "https://"), api_key=KEY, max_retries=0, flush_interval_ms=0)
    e = raised(lambda: c.authorize(**REFUND))
    assert (e.code, e.status) == ("NETWORK", 0)
    assert s.calls == []


# ---- the answer body is limited ----------------------------------------------------------------------------


def padded(body: dict, size: int) -> bytes:
    """Valid JSON of exactly ``size`` bytes: the object followed by spaces."""
    payload = json.dumps(body).encode()
    return payload + b" " * (size - len(payload))


def chunked(payload: bytes) -> bytes:
    return b"%x\r\n%s\r\n0\r\n\r\n" % (len(payload), payload)


def quiet(s):
    """The client hangs up on a body it will not read; the stub's failed write is expected, not news."""
    s.server.handle_error = lambda *args: None
    return s


def test_a_body_over_the_limit_is_an_error_never_a_state(stub, client):
    # Valid JSON with a valid decision, one byte over the limit. Before, it was read whole and returned.
    payload = padded(FULL, LIMIT + 1)
    s = quiet(stub([("raw", 200, payload, {"content-type": "application/json", "content-length": str(len(payload))})]))
    c = client(s, max_retries=0)
    for call in enforced_calls(c):
        e = raised(call)
        assert (e.code, e.category, e.status) == ("INVALID_RESPONSE", "invalid_response", 200)
        assert f"over {LIMIT} bytes" in e.message


def test_a_declared_length_over_the_limit_is_refused_without_reading_the_body(stub, client):
    # Only the headers are sent. An SDK that went on to read the body would report a broken connection.
    s = stub([("raw", 200, b"", {"content-type": "application/json", "content-length": str(50 * LIMIT)})])
    e = raised(lambda: client(s, max_retries=0).get_status("req_1"))
    assert (e.code, e.status) == ("INVALID_RESPONSE", 200)


def test_a_chunked_body_over_the_limit_is_an_error_never_a_state(stub, client):
    payload = chunked(padded(FULL, LIMIT + 1))
    s = quiet(stub([("raw", 200, payload, {"content-type": "application/json", "transfer-encoding": "chunked"})]))
    e = raised(lambda: client(s, max_retries=0).authorize(**REFUND))
    assert (e.code, e.status) == ("INVALID_RESPONSE", 200)


def test_a_body_of_exactly_the_limit_is_read(stub, client):
    whole = padded(FULL, LIMIT)
    s = stub(
        [
            ("raw", 200, whole, {"content-type": "application/json", "content-length": str(len(whole))}),
            ("raw", 200, chunked(whole), {"content-type": "application/json", "transfer-encoding": "chunked"}),
        ]
    )
    c = client(s, max_retries=0)
    assert c.get_status("req_1").id == "req_1"
    assert c.get_status("req_1").id == "req_1"


@pytest.mark.parametrize("framing", ["length", "chunked"])
def test_an_error_body_over_the_limit_keeps_its_status_and_is_not_parsed(stub, client, framing):
    payload = padded({"error": {"code": "FORBIDDEN", "message": "no", "details": {"big": True}}}, LIMIT + 1)
    headers = {"content-type": "application/json", "content-length": str(len(payload))}
    if framing == "chunked":
        payload, headers = chunked(payload), {"content-type": "application/json", "transfer-encoding": "chunked"}
    s = quiet(stub([("raw", 403, payload, headers)]))
    e = raised(lambda: client(s, max_retries=0).authorize(**REFUND))
    assert (e.code, e.category, e.status, e.details) == ("HTTP_ERROR", "authorization", 403, None)


def test_events_are_kept_when_the_answer_to_a_batch_is_over_the_limit(stub, client):
    payload = padded({"accepted": 1, "duplicates": 0}, LIMIT + 1)
    s = quiet(stub([("raw", 200, payload, {"content-length": str(len(payload))}), OK_BATCH]))
    c = client(s, max_retries=0)
    c.observe(type="custom")
    assert raised(c.flush).code == "INVALID_RESPONSE"
    assert c.queued == 1
    assert c.flush() == FlushResult(accepted=1, duplicates=0, dropped=0)


# ---- no proxy from the environment ---------------------------------------------------------------------------


@pytest.fixture
def proxy_environment(monkeypatch, stub):
    """Point every proxy variable urllib reads at a loopback server that records what reaches it."""
    proxy = stub([(200, {**FULL, "id": "from_the_proxy"})])
    for name in PROXY_VARIABLES:
        monkeypatch.delenv(name, raising=False)
        monkeypatch.delenv(name.upper(), raising=False)
    for name in ("http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY"):
        monkeypatch.setenv(name, proxy.url)
    return proxy


def test_the_key_is_not_sent_to_a_proxy_named_in_the_environment(stub, client, proxy_environment):
    target = stub([(200, FULL), (200, FULL), OK_BATCH])
    c = client(target)
    assert c.authorize(**REFUND).id == "req_1"
    assert c.get_status("req_1").id == "req_1"
    c.observe(type="custom")
    assert c.flush().accepted == 1
    assert proxy_environment.calls == []
    assert len(target.calls) == 3


def test_trust_env_is_the_way_to_use_the_environment_proxy(stub, client, proxy_environment):
    target = stub([(200, FULL)])
    c = client(target, trust_env=True)
    assert c.get_status("req_1").id == "from_the_proxy"
    assert target.calls == []
    (call,) = proxy_environment.calls
    assert call["path"] == f"{target.url}/api/v1/actions/req_1"


def test_a_redirect_is_not_followed_through_a_trusted_proxy_either(stub, client, proxy_environment):
    target = stub([(200, FULL)])
    proxy_environment.answers[:] = [("raw", 307, b"", {"location": target.url + "/elsewhere", "content-length": "0"})]
    e = raised(lambda: client(target, trust_env=True).get_status("req_1"))
    assert (e.code, e.status) == ("REDIRECT", 307)
    assert target.calls == [] and len(proxy_environment.calls) == 1


@pytest.mark.parametrize("value", [None, 1, "yes", "False"])
def test_trust_env_must_be_true_or_false(value):
    e = raised(lambda: init(base_url="https://gw.test", api_key=KEY, trust_env=value))
    assert (e.code, e.category) == ("CONFIG", "configuration")


# ---- action answers malformed beyond decision and status -------------------------------------------------------


def without(body: dict, name: str) -> dict:
    return {k: v for k, v in body.items() if k != name}


@pytest.mark.parametrize(
    "body",
    [
        without(FULL, "id"),
        {**FULL, "id": ""},
        {**FULL, "id": None},
        {**FULL, "id": 7},
        {**FULL, "id": ["req_1"]},
        {**FULL, "requestId": 5},
        {**FULL, "requestId": None},
        {**FULL, "reasonCode": None},
        {**FULL, "statusReason": ["AGENT_SUSPENDED"]},
        {**FULL, "approvalId": 1},
        {**FULL, "policyVersion": "3"},
        {**FULL, "policyVersion": True},
        {**FULL, "policyVersion": float("inf")},
        {**FULL, "policyVersion": float("nan")},
        {**FULL, "policyVersionId": 3},
        {**FULL, "expiresAt": 1798761600000},
        {**FULL, "replayed": "false"},
        {**FULL, "replayed": None},
        {**FULL, "replayed": 0},
        {**FULL, "execution": "succeeded"},
        {**FULL, "execution": None},
        {**FULL, "execution": []},
        {**FULL, "execution": {**NONE, "outcome": True}},
        {**FULL, "execution": {**NONE, "outcome": None}},
        {**FULL, "execution": {**NONE, "receiptId": 9}},
        {**FULL, "execution": {**NONE, "result": "ok"}},
        {**FULL, "execution": {**NONE, "result": []}},
        {**FULL, "execution": {**NONE, "error": {}}},
        {**FULL, "decision": "DENY", "status": "AUTHORIZED"},
        {**FULL, "decision": "DENY", "status": "QUEUED"},
        {**FULL, "decision": "DENY", "status": "DISPATCHING"},
        {**FULL, "decision": "DENY", "status": "EXECUTED"},
        {**FULL, "decision": "DENY", "status": "DENIED", "execution": {**NONE, "outcome": "succeeded"}},
        {**FULL, "decision": "DENY", "status": "DENIED", "execution": {**NONE, "outcome": "in_progress"}},
    ],
)
def test_a_malformed_action_answer_is_an_error_never_a_state(stub, client, body):
    c = client(stub([(200, body)]), max_retries=0)
    for call in enforced_calls(c):
        e = raised(call)
        assert (e.code, e.category, e.status) == ("INVALID_RESPONSE", "invalid_response", 200)


@pytest.mark.parametrize(
    "body",
    [
        FULL,
        {"id": "req_1", "decision": "ALLOW", "status": "AUTHORIZED"},
        {**FULL, "addedLater": {"any": ["thing"]}},
        {**FULL, "status": "ADDED_LATER"},
        {**FULL, "reasonCode": "ADDED_LATER"},
        {**FULL, "execution": {"outcome": "added_later"}},
        {**FULL, "execution": {"added": 1}},
        {**FULL, "decision": "DENY", "status": "DENIED", "reasonCode": "HARD_LIMIT_EXCEEDED"},
        {**FULL, "decision": "DENY", "status": "ADDED_LATER"},
        {"id": "req_1", "decision": "DENY", "status": "DENIED"},
        {
            **FULL,
            "decision": "REQUIRE_APPROVAL",
            "status": "EXECUTED",
            "approvalId": "apr_1",
            "execution": {"outcome": "succeeded", "receiptId": "rc_1", "result": {"status": "refunded"}, "error": None},
            "output": [1, "any", {"shape": True}],
        },
        {**FULL, "policyVersion": 3.5},
    ],
)
def test_a_well_formed_action_answer_is_returned_whatever_else_it_carries(stub, client, body):
    state = client(stub([(200, body)])).get_status("req_1")
    assert state == ActionState.from_wire(body)
    assert state.raw == body
    assert (state.id, state.decision, state.status) == (body["id"], body["decision"], body["status"])


def test_a_negative_accepted_count_is_not_taken_as_delivery(stub, client):
    s = stub([(200, {"accepted": -1}), OK_BATCH])
    c = client(s, max_retries=0)
    c.observe(type="custom")
    e = raised(c.flush)
    assert (e.code, e.status) == ("INVALID_RESPONSE", 200)
    assert wait_until(lambda: c.queued == 1)
    assert c.flush() == FlushResult(accepted=1, duplicates=0, dropped=0)
