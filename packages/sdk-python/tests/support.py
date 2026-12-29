"""A scriptable stub of the Accredited Agentic API on a loopback port. Shared by the pytest files.

An answer is one of:
    (status, body)                      a JSON answer
    "drop"                              close the socket without answering (a network error for the client)
    ("hang", seconds)                   say nothing for that long, then close
    ("raw", status, bytes, headers)     exact bytes; headers may lie about content-length
    ("gate", threading.Event, answer)   hold the request until the event is set, then give `answer`
    callable(call) -> answer            decide from the recorded call
Answers are used in order and the last one repeats.
"""

from __future__ import annotations

import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

KEY = "aa_sbx_SECRETKEYVALUE0123456789"
STATE = {"id": "req_1", "decision": "ALLOW", "status": "AUTHORIZED"}
OK_BATCH = lambda call: (200, {"accepted": len(call["body"]["events"]), "duplicates": 0})  # noqa: E731


class Stub:
    def __init__(self, answers):
        self.answers = list(answers)
        self.calls = []
        self.in_flight = 0
        self.max_in_flight = 0
        self.lock = threading.Lock()
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def handle_one(self):
                length = int(self.headers.get("content-length") or 0)
                raw = self.rfile.read(length) if length else b""
                call = {
                    "method": self.command,
                    "path": self.path,
                    "headers": {k.lower(): v for k, v in self.headers.items()},
                    "body": json.loads(raw) if raw else None,
                }
                with stub.lock:
                    stub.calls.append(call)
                    answer = stub.answers.pop(0) if len(stub.answers) > 1 else stub.answers[0]
                    stub.in_flight += 1
                    stub.max_in_flight = max(stub.max_in_flight, stub.in_flight)
                self.counted = True
                try:
                    self.answer(answer, call)
                finally:
                    self.leave()

            def leave(self):
                # Called before the last bytes of an answer are written, and again when the handler ends.
                # The client may send its next request as soon as it has the answer, which can be before
                # this thread runs again; counting this request as over only afterwards would report two
                # in flight for a client that sends one at a time.
                with stub.lock:
                    if self.counted:
                        self.counted = False
                        stub.in_flight -= 1

            def answer(self, answer, call):
                if callable(answer):
                    answer = answer(call)
                if isinstance(answer, tuple) and answer[0] == "gate":
                    answer[1].wait(10)
                    answer = answer[2]
                if answer == "drop":
                    self.close_connection = True
                    self.connection.close()
                    return
                if isinstance(answer, tuple) and answer[0] == "hang":
                    time.sleep(answer[1])
                    self.close_connection = True
                    return
                if isinstance(answer, tuple) and answer[0] == "raw":
                    _, status, payload, headers = answer
                    self.send_response(status)
                    for k, v in headers.items():
                        self.send_header(k, v)
                    self.end_headers()
                    self.leave()
                    self.wfile.write(payload)
                    self.wfile.flush()
                    self.close_connection = True
                    return
                status, body = answer
                payload = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                self.leave()
                self.wfile.write(payload)

            do_GET = do_POST = handle_one

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True).start()

    def events(self):
        """Every event of every /events/batch call the stub received, in arrival order."""
        with self.lock:
            return [e for c in self.calls if c["path"].endswith("/events/batch") for e in c["body"]["events"]]

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def wait_until(predicate, timeout=3.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.005)
    return predicate()
