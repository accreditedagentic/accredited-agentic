"""Mirrors packages/sdk-typescript/test/sdk.test.ts, against a stub HTTP server on a loopback port."""

import io
import json
import logging
import re
import sys
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from accredited_agentic import AccreditedError, FlushResult, init  # noqa: E402

KEY = "aa_sbx_key"
STATE = {"id": "req_1", "decision": "ALLOW", "status": "AUTHORIZED"}
REFUND = dict(tool="sandbox_billing", action="invoice.refund", resource_id="inv_1", amount_minor=100, currency="USD")


class Stub:
    """Answers in order; the last answer repeats. An answer is (status, body), 'drop' or 'hang'."""

    def __init__(self, answers):
        self.answers = list(answers)
        self.calls = []
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def handle_one(self):
                length = int(self.headers.get("content-length") or 0)
                raw = self.rfile.read(length) if length else b""
                stub.calls.append(
                    {
                        "method": self.command,
                        "path": self.path,
                        "headers": {k.lower(): v for k, v in self.headers.items()},
                        "body": json.loads(raw) if raw else None,
                    }
                )
                answer = stub.answers.pop(0) if len(stub.answers) > 1 else stub.answers[0]
                if answer == "drop":  # close without answering: a network error for the client
                    self.close_connection = True
                    self.connection.close()
                    return
                if answer == "hang":
                    time.sleep(1)
                    return
                status, body = answer
                payload = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(payload)))
                if status in (301, 302, 307):
                    self.send_header("location", body["location"])
                self.end_headers()
                self.wfile.write(payload)

            do_GET = do_POST = handle_one

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class Case(unittest.TestCase):
    def stub(self, answers):
        s = Stub(answers)
        self.addCleanup(s.close)
        return s

    def client(self, s, **extra):
        options = dict(base_url=s.url + "/", api_key=KEY, flush_interval_ms=0)
        options.update(extra)
        return init(**options)

    def raised(self, fn):
        with self.assertRaises(AccreditedError) as ctx:
            fn()
        return ctx.exception


class InitTest(Case):
    def test_needs_a_base_url_and_a_key(self):
        with self.assertRaises(AccreditedError):
            init(base_url="", api_key="k")
        with self.assertRaisesRegex(AccreditedError, "base_url and api_key"):
            init(base_url="https://x", api_key="")
        self.assertEqual(self.raised(lambda: init(base_url="file:///etc", api_key="k")).code, "CONFIG")

    def test_never_shows_the_key(self):
        c = init(base_url="https://x", api_key=KEY)
        self.assertNotIn(KEY, repr(c))
        self.assertNotIn(KEY, str(c))


class AuthorizeTest(Case):
    def test_sends_the_key_as_a_bearer_and_returns_the_decision(self):
        s = self.stub([(200, STATE)])
        state = self.client(s).authorize(**REFUND, request_id="r-1")
        self.assertEqual(state.raw, STATE)
        self.assertEqual((state.id, state.decision, state.status), ("req_1", "ALLOW", "AUTHORIZED"))
        call = s.calls[0]
        self.assertEqual((call["method"], call["path"]), ("POST", "/api/v1/actions/authorize"))
        self.assertEqual(call["headers"]["authorization"], f"Bearer {KEY}")
        self.assertEqual(
            call["body"],
            {
                "requestId": "r-1",
                "tool": "sandbox_billing",
                "action": "invoice.refund",
                "resourceId": "inv_1",
                "amountMinor": 100,
                "currency": "USD",
            },
        )

    def test_retries_a_server_failure_and_a_network_error_with_the_same_idempotency_key(self):
        s = self.stub([(503, {"error": {"code": "UPSTREAM_UNAVAILABLE", "message": "x"}}), "drop", (200, STATE)])
        self.assertEqual(self.client(s).authorize(**REFUND).raw, STATE)
        self.assertEqual(len(s.calls), 3)
        ids = {c["body"]["requestId"] for c in s.calls}
        self.assertEqual(len(ids), 1)
        self.assertRegex(ids.pop(), r"^sdk-[0-9a-f-]{36}$")

    def test_does_not_retry_a_rejected_request(self):
        s = self.stub(
            [(409, {"error": {"code": "IDEMPOTENCY_CONFLICT", "message": "different payload", "correlationId": "c-1"}})]
        )
        e = self.raised(lambda: self.client(s).authorize(**REFUND))
        self.assertEqual((e.code, e.status, e.correlation_id, str(e)), ("IDEMPOTENCY_CONFLICT", 409, "c-1", "different payload"))
        self.assertEqual(len(s.calls), 1)

    def test_gives_up_after_the_retry_limit_with_the_last_error(self):
        s = self.stub([(500, {"error": {"code": "INTERNAL", "message": "boom"}})])
        e = self.raised(lambda: self.client(s, max_retries=1).authorize(**REFUND))
        self.assertEqual((e.code, e.status), ("INTERNAL", 500))
        self.assertEqual(len(s.calls), 2)

    def test_times_out_instead_of_waiting_forever(self):
        s = self.stub(["hang"])
        started = time.monotonic()
        e = self.raised(lambda: self.client(s, timeout_ms=30, max_retries=0).authorize(**REFUND))
        self.assertEqual((e.code, e.status), ("TIMEOUT", 0))
        self.assertLess(time.monotonic() - started, 0.5)

    def test_an_unreachable_server_is_a_network_error(self):
        s = self.stub([(200, STATE)])
        s.close()
        e = self.raised(lambda: self.client(s, max_retries=0).authorize(**REFUND))
        self.assertEqual((e.code, e.status), ("NETWORK", 0))

    def test_does_not_follow_a_redirect_with_the_key(self):
        # A GET answered 307: urllib's own handler would follow it and send the Authorization header
        # along. (It never follows a 307 to a POST, so authorize would pass here either way.)
        other = self.stub([(200, STATE)])
        s = self.stub([(307, {"location": other.url + "/api/v1/actions/req_1"})])
        e = self.raised(lambda: self.client(s).get_status("req_1"))
        self.assertEqual((e.code, e.status), ("REDIRECT", 307))
        self.assertEqual(len(s.calls), 1)
        self.assertEqual(other.calls, [])

    def test_errors_and_logs_do_not_contain_the_key(self):
        stream = io.StringIO()
        handler = logging.StreamHandler(stream)
        logging.getLogger().addHandler(handler)
        self.addCleanup(logging.getLogger().removeHandler, handler)
        s = self.stub([(401, {"error": {"code": "UNAUTHENTICATED", "message": "Unknown key."}})])
        e = self.raised(lambda: self.client(s).authorize(**REFUND))
        self.assertNotIn(KEY, repr(e) + str(e) + repr(e.details) + stream.getvalue())


class StatusTest(Case):
    def test_calls_the_documented_paths(self):
        s = self.stub([(200, STATE)])
        c = self.client(s)
        c.get_status("req_a/b")
        c.execute("req_1")
        self.assertEqual(
            [f"{x['method']} {x['path']}" for x in s.calls],
            ["GET /api/v1/actions/req_a%2Fb", "POST /api/v1/actions/req_1/execute"],
        )
        self.assertEqual(s.calls[1]["body"], {})

    def test_maps_the_full_state(self):
        wire = {
            **STATE,
            "requestId": "r-1",
            "reasonCode": "WITHIN_LIMIT",
            "statusReason": None,
            "approvalId": "apr_1",
            "policyVersion": 3,
            "policyVersionId": "pv_3",
            "expiresAt": "2026-01-01T00:00:00.000Z",
            "execution": {"outcome": "succeeded", "receiptId": "rcpt_1", "result": {"ok": True}, "error": None},
            "replayed": True,
            "output": {"refundId": "re_1"},
        }
        st = self.client(self.stub([(200, wire)])).execute("req_1")
        self.assertEqual(
            (st.request_id, st.reason_code, st.approval_id, st.policy_version, st.policy_version_id, st.expires_at),
            ("r-1", "WITHIN_LIMIT", "apr_1", 3, "pv_3", "2026-01-01T00:00:00.000Z"),
        )
        self.assertEqual((st.execution.outcome, st.execution.receipt_id, st.execution.result), ("succeeded", "rcpt_1", {"ok": True}))
        self.assertTrue(st.replayed)
        self.assertEqual(st.output, {"refundId": "re_1"})

    def test_waits_until_the_request_settles(self):
        s = self.stub(
            [(200, {**STATE, "status": "PENDING_APPROVAL"}), (200, {**STATE, "status": "QUEUED"}), (200, {**STATE, "status": "EXECUTED"})]
        )
        self.assertEqual(self.client(s).wait_for_outcome("req_1", poll_ms=1).status, "EXECUTED")
        self.assertEqual(len(s.calls), 3)

    def test_returns_the_unsettled_state_at_the_timeout(self):
        s = self.stub([(200, {**STATE, "status": "PENDING_APPROVAL"})])
        self.assertEqual(self.client(s).wait_for_outcome("req_1", poll_ms=1, timeout_ms=20).status, "PENDING_APPROVAL")


class ObserveTest(Case):
    def test_batches_events_with_stable_ids_and_strips_sensitive_fields(self):
        s = self.stub([(200, {"accepted": 2, "duplicates": 0})])
        c = self.client(s)
        self.assertTrue(
            c.observe(
                {
                    "type": "action.attempted",
                    "tool": "t",
                    "params": {
                        "resourceId": "inv_1",
                        "apiKey": "sk",
                        "Authorization": "Bearer x",
                        "prompt": "p",
                        "user_password": "p",
                        "note": "n" * 900,
                    },
                }
            )
        )
        c.observe(type="action.completed", resource_ref="c_19", amount_minor=5, cost_micros=7)
        self.assertEqual(c.queued, 2)
        self.assertEqual(c.flush(), FlushResult(accepted=2, duplicates=0, dropped=0))
        self.assertEqual(c.queued, 0)
        sent = s.calls[0]["body"]["events"]
        self.assertEqual(s.calls[0]["path"], "/api/v1/events/batch")
        self.assertEqual(sent[0]["params"], {"resourceId": "inv_1", "note": "n" * 500})
        self.assertRegex(sent[0]["eventId"], r"^sdk-")
        self.assertNotEqual(sent[0]["eventId"], sent[1]["eventId"])
        self.assertTrue(re.match(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$", sent[0]["occurredAt"]))
        self.assertEqual((sent[1]["resourceRef"], sent[1]["amountMinor"], sent[1]["costMicros"]), ("c_19", 5, 7))

    def test_applies_the_redaction_hook_and_drops_the_event_if_the_hook_raises(self):
        errors = []

        def redact(e):
            if e.get("summary") == "drop":
                return None
            if e.get("summary") == "throw":
                raise RuntimeError("hook failed")
            return {**e, "summary": "redacted"}

        s = self.stub([(200, {"accepted": 1, "duplicates": 0})])
        c = self.client(s, on_error=errors.append, redact=redact)
        self.assertFalse(c.observe(type="custom", summary="drop"))
        self.assertFalse(c.observe(type="custom", summary="throw"))
        self.assertTrue(c.observe(type="custom", summary="customer said hello"))
        c.flush()
        events = s.calls[0]["body"]["events"]
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["summary"], "redacted")
        self.assertEqual([str(e) for e in errors], ["hook failed"])

    def test_keeps_events_for_the_next_flush_when_the_server_is_unreachable(self):
        s = self.stub(["drop", (200, {"accepted": 1, "duplicates": 0})])
        c = self.client(s, max_retries=0)
        c.observe(type="action.attempted")
        self.assertEqual(self.raised(c.flush).code, "NETWORK")
        self.assertEqual(c.queued, 1)
        self.assertEqual(c.flush().accepted, 1)
        self.assertEqual(s.calls[1]["body"]["events"][0]["eventId"], s.calls[0]["body"]["events"][0]["eventId"])

    def test_drops_a_batch_the_server_will_never_accept_and_reports_the_count(self):
        s = self.stub([(429, {"error": {"code": "QUOTA_EXCEEDED", "message": "limit"}}), (200, {"accepted": 0, "duplicates": 0})])
        c = self.client(s)
        c.observe(type="action.attempted")
        self.assertEqual(self.raised(c.flush).code, "QUOTA_EXCEEDED")
        self.assertEqual(len(s.calls), 1)
        self.assertEqual(c.queued, 0)
        self.assertEqual(c.flush(), FlushResult(accepted=0, duplicates=0, dropped=1))

    def test_bounds_the_queue_and_never_raises_into_the_agent(self):
        errors = []
        s = self.stub(["drop"])
        c = self.client(s, max_retries=0, batch_max_queue=3, batch_max_size=100, on_error=errors.append)
        for i in range(5):
            self.assertTrue(c.observe(type="custom", summary=str(i)))
        self.assertEqual(c.queued, 3)
        self.assertEqual(len([e for e in errors if getattr(e, "code", "") == "QUEUE_FULL"]), 2)
        self.assertIsNone(c.close())
        self.assertEqual(errors[-1].code, "NETWORK")

    def test_sends_at_most_100_events_per_request(self):
        s = self.stub([(200, {"accepted": 100, "duplicates": 0})])
        c = self.client(s, batch_max_size=5000, batch_max_queue=1000)
        for _ in range(99):
            c.observe(type="custom")
        time.sleep(0.05)
        self.assertEqual(len(s.calls), 0)
        c.observe(type="custom")  # reaching the batch size starts a background flush
        deadline = time.monotonic() + 2
        while not s.calls and time.monotonic() < deadline:
            time.sleep(0.01)
        c.flush()
        self.assertEqual(len(s.calls[0]["body"]["events"]), 100)
        self.assertEqual(c.queued, 0)

    def test_the_background_timer_flushes_and_close_stops_it(self):
        s = self.stub([(200, {"accepted": 1, "duplicates": 0})])
        with self.client(s, flush_interval_ms=20) as c:
            c.observe(type="custom")
            deadline = time.monotonic() + 2
            while not s.calls and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertEqual(len(s.calls), 1)
        time.sleep(0.1)
        self.assertFalse(any(t.name == "aa-sdk-flush" and t.is_alive() for t in threading.enumerate()))


if __name__ == "__main__":
    unittest.main()
