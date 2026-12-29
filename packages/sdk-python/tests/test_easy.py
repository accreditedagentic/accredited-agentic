"""Zero-configuration init (AA_API_KEY, AA_BASE_URL, the hosted default) and the wrap helper."""

import asyncio

import pytest
from support import KEY, OK_BATCH

from accredited_agentic import DEFAULT_BASE_URL, AccreditedError, init


def test_init_reads_the_key_and_the_address_from_the_environment(stub, monkeypatch):
    s = stub([OK_BATCH])
    monkeypatch.setenv("AA_API_KEY", KEY)
    monkeypatch.setenv("AA_BASE_URL", s.url)
    c = init(flush_interval_ms=0)
    c.observe(type="custom")
    c.flush()
    assert s.calls[0]["headers"]["authorization"] == f"Bearer {KEY}"


def test_init_uses_the_hosted_service_when_no_address_is_given(monkeypatch):
    monkeypatch.setenv("AA_API_KEY", KEY)
    monkeypatch.delenv("AA_BASE_URL", raising=False)
    assert DEFAULT_BASE_URL.startswith("https://")
    assert repr(init(flush_interval_ms=0)) == f"<accredited_agentic.Client {DEFAULT_BASE_URL}/api/v1>"


def test_what_is_passed_wins_over_the_environment(stub, monkeypatch):
    s = stub([OK_BATCH])
    monkeypatch.setenv("AA_API_KEY", "aa_sbx_FROM_ENV")
    monkeypatch.setenv("AA_BASE_URL", "https://env.test")
    c = init(base_url=s.url, api_key=KEY, flush_interval_ms=0)
    c.observe(type="custom")
    c.flush()
    assert s.calls[0]["headers"]["authorization"] == f"Bearer {KEY}"


def test_a_missing_key_says_how_to_supply_one(monkeypatch):
    monkeypatch.delenv("AA_API_KEY", raising=False)
    with pytest.raises(AccreditedError, match="AA_API_KEY") as info:
        init()
    assert info.value.code == "CONFIG"


def test_an_empty_argument_does_not_fall_back_to_the_environment(monkeypatch):
    monkeypatch.setenv("AA_API_KEY", KEY)
    with pytest.raises(AccreditedError, match="base_url and api_key"):
        init(api_key="")
    with pytest.raises(AccreditedError, match="base_url and api_key"):
        init(base_url="")


def test_wrap_reports_one_completed_event_and_returns_the_value(stub, client):
    s = stub([OK_BATCH])
    c = client(s)
    add = c.wrap("calc", "add", lambda a, b: a + b)
    assert add(2, 3) == 5
    c.flush()
    (event,) = s.events()
    assert (event["type"], event["tool"], event["action"]) == ("action.completed", "calc", "add")
    assert "params" not in event


def test_wrap_reports_a_failure_and_raises_the_same_error(stub, client):
    s = stub([OK_BATCH])
    c = client(s)
    boom = ValueError("card declined: 4242")

    @c.wrap("billing", "charge")
    def charge():
        raise boom

    with pytest.raises(ValueError) as info:
        charge()
    assert info.value is boom
    assert charge.__name__ == "charge"
    c.flush()
    assert [e["type"] for e in s.events()] == ["action.failed"]
    assert "4242" not in str(s.events())


def test_wrap_keeps_an_async_function_async(stub, client):
    s = stub([OK_BATCH])
    c = client(s)

    @c.wrap("billing", "refund", describe=lambda invoice, cents: {"resource_ref": invoice, "amount_minor": cents})
    async def refund(invoice, cents):
        return "receipt"

    async def failing():
        raise RuntimeError("no")

    assert asyncio.run(refund("inv_1", 500)) == "receipt"
    with pytest.raises(RuntimeError):
        asyncio.run(c.wrap("billing", "refund", failing)())
    c.flush()
    first, second = s.events()
    assert (first["type"], first["resourceRef"], first["amountMinor"]) == ("action.completed", "inv_1", 500)
    assert second["type"] == "action.failed"


def test_wrap_sends_what_describe_returns_and_nothing_else(stub, client):
    s = stub([OK_BATCH])
    c = client(s)
    refund = c.wrap(
        "billing",
        "invoice.refund",
        lambda invoice, cents, card: "ok",
        describe=lambda invoice, cents, card: {"resource_ref": invoice, "amount_minor": cents, "currency": "USD"},
        attempts=True,
    )
    assert refund("inv_1", 12_500, "4111111111111111") == "ok"
    c.flush()
    assert [e["type"] for e in s.events()] == ["action.attempted", "action.completed"]
    assert all(e["amountMinor"] == 12_500 and e["currency"] == "USD" for e in s.events())
    assert "4111" not in str(s.events())


def test_wrap_still_runs_the_call_when_describe_raises_or_renames_the_tool(stub, client):
    s = stub([OK_BATCH])
    errors = []
    c = client(s, on_error=errors.append)

    def bad(*args):
        raise KeyError("bad describe")

    assert c.wrap("t", "a", lambda: 1, describe=bad)() == 1
    assert len(errors) == 1
    assert c.wrap("t", "b", lambda: 2, describe=lambda: {"tool": "other", "type": "custom"})() == 2
    c.flush()
    assert [(e["type"], e["tool"], e["action"]) for e in s.events()] == [
        ("action.completed", "t", "a"),
        ("action.completed", "t", "b"),
    ]
