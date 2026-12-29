"""The sample collections agent, in Python. Needs the local stack: `npm run dev`.

    python3 packages/sdk-python/examples/refund_agent.py

Uses the sandbox key the seed writes to .runtime/sandbox.json, or AA_API_KEY.
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from accredited_agentic import init  # noqa: E402


def api_key() -> str:
    if os.environ.get("AA_API_KEY"):
        return os.environ["AA_API_KEY"]
    try:
        seed = json.loads((Path(__file__).resolve().parents[3] / ".runtime" / "sandbox.json").read_text())
        return seed["keys"]["Collections"]["key"]
    except (OSError, KeyError, ValueError):
        sys.exit("No key. Run `npm run seed` first (with the local stack up), or set AA_API_KEY.")


run = format(int(time.time()), "x")
failed = 0


def show(label: str, state, expect: str) -> None:
    global failed
    ok = state.status == expect
    failed += 0 if ok else 1
    detail = state.execution.receipt_id or (state.reason_code if state.decision != "ALLOW" else "")
    print(f"{'ok  ' if ok else 'FAIL'} {label:<24} decision {state.decision:<16} status {state.status:<16} {detail or ''}")


with init(base_url=os.environ.get("AA_BASE_URL", "http://127.0.0.1:8791"), api_key=api_key()) as aa:
    read = aa.authorize(request_id=f"py-read-{run}", tool="sandbox_billing", action="invoice.read", resource_id="inv_2085")
    show("read invoice", aa.execute(read.id) if read.status == "AUTHORIZED" else read, "EXECUTED")

    small = aa.authorize(
        request_id=f"py-refund-{run}", tool="sandbox_billing", action="invoice.refund",
        resource_id="inv_3001", amount_minor=1200, currency="USD", reason="Python SDK check",
    )
    show("refund $12", aa.execute(small.id) if small.status == "AUTHORIZED" else small, "EXECUTED")
    show("same request again", aa.execute(small.id), "EXECUTED")

    held = aa.authorize(
        request_id=f"py-big-{run}", tool="sandbox_billing", action="invoice.refund",
        resource_id="inv_3001", amount_minor=45000, currency="USD", reason="Python SDK check",
    )
    show("refund $450", held, "PENDING_APPROVAL")

    export = aa.authorize(request_id=f"py-export-{run}", tool="sandbox_billing", action="customers.export")
    show("export customers", export, "DENIED")

    aa.observe(type="action.attempted", tool="crm", action="contact.read", resource_ref="c_19")
    result = aa.flush()
    print(f"{'ok  ' if result.accepted == 1 else 'FAIL'} monitoring event         accepted {result.accepted}")
    failed += 0 if result.accepted == 1 else 1

sys.exit(1 if failed else 0)
