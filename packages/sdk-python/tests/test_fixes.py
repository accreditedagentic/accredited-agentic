"""Regression tests for defects found in review of 0.2.0. Each failed before its fix."""

import threading
import time

import pytest
from support import KEY, STATE, wait_until

from accredited_agentic import AccreditedError, ActionState, init


def raised(call):
    with pytest.raises(AccreditedError) as info:
        call()
    return info.value


def test_no_thread_is_started_per_event_while_the_server_asked_for_a_pause(stub, client, monkeypatch):
    limited = ("raw", 429, b'{"error":{"code":"RATE_LIMITED","message":"slow"}}', {"Retry-After": "30"})
    s = stub([limited])
    c = client(s, batch_max_size=5, max_retries=0, on_error=lambda e: None)
    for n in range(5):
        c.observe(type="custom", summary=str(n))
    assert wait_until(lambda: len(s.calls) == 1 and not c._kicked)
    started = []
    start = threading.Thread.start

    def counting(self):
        if self.name.startswith("aa-sdk"):
            started.append(self.name)
        start(self)

    monkeypatch.setattr(threading.Thread, "start", counting)
    for n in range(200):
        assert c.observe(type="custom", summary=str(n))
    time.sleep(0.1)
    assert started == []
    assert len(s.calls) == 1
    assert c.queued == 205


def test_executed_without_a_confirmed_outcome_is_not_reported_as_not_run():
    state = ActionState.from_wire({**STATE, "status": "EXECUTED"})
    e = raised(state.require_executed)
    assert (e.code, e.category) == ("OUTCOME_UNCERTAIN", "uncertain_outcome")


def test_executed_with_a_confirmed_outcome_is_returned():
    state = ActionState.from_wire({**STATE, "status": "EXECUTED", "execution": {"outcome": "succeeded"}})
    assert state.require_executed() is state


@pytest.mark.parametrize(
    "url", ["https://gw.test/\nx", "https://gw.te\tst", "https://gw.test/a b", "https://gw.test/\x7f"]
)
def test_a_base_url_with_a_space_or_control_character_is_refused_at_init(url):
    assert raised(lambda: init(base_url=url, api_key=KEY)).code == "CONFIG"


def test_surrounding_whitespace_in_a_base_url_is_still_accepted():
    init(base_url="  https://gw.test/\n", api_key=KEY)
