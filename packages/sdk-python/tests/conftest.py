import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))

from support import KEY, Stub  # noqa: E402

from accredited_agentic import init  # noqa: E402


@pytest.fixture
def stub():
    """stub(answers) -> a running Stub, closed after the test."""
    made = []

    def make(answers):
        s = Stub(answers)
        made.append(s)
        return s

    yield make
    for s in made:
        s.close()


@pytest.fixture
def client():
    """client(stub, **options) -> a Client with the background timer off unless asked for."""
    made = []

    def make(s, **extra):
        options = {"base_url": s.url, "api_key": KEY, "flush_interval_ms": 0}
        options.update(extra)
        c = init(**options)
        made.append(c)
        return c

    yield make
    for c in made:
        c._stop.set()  # stop a timer without a network flush
