"""Accredited Agentic quickstart (Python 3.9+). The same run as the Node quickstart.

    AA_API_KEY=aa_sbx_...  python quickstart.py

Needs the local stack (`npm run dev`) and a sandbox key for the seeded "Collections" agent.
"""
import os
import sys
import time

from accredited_agentic import AccreditedError, init

api_key = os.environ.get("AA_API_KEY")
if not api_key:
    sys.exit("Set AA_API_KEY to a sandbox agent key (it starts with aa_sbx_).")

aa = init(base_url=os.environ.get("AA_BASE_URL", "http://127.0.0.1:8791"), api_key=api_key)
run = format(int(time.time()), "x")


def show(label, s):
    print(f"{label:<26} {s.decision:<17} {s.status:<17} {s.execution.receipt_id or s.reason_code}")


try:
    # 1. Monitoring only: this records what the agent did; it cannot stop anything.
    aa.observe(type="action.attempted", tool="sandbox_billing", action="invoice.read", resource_ref="inv_2084")

    # 2. Enforced: ask first, then let the gateway run the tool.
    small = aa.authorize(
        request_id=f"quickstart-py-{run}-small",
        tool="sandbox_billing",
        action="invoice.refund",
        resource_id="inv_2084",
        amount_minor=4500,
        currency="USD",
        reason="Quickstart: small refund",
    )
    show("$45 refund", aa.execute(small.id) if small.status == "AUTHORIZED" else small)

    # 3. A policy violation: over the limit, so a person decides. Nothing runs.
    large = aa.authorize(
        request_id=f"quickstart-py-{run}-large",
        tool="sandbox_billing",
        action="invoice.refund",
        resource_id="inv_2085",
        amount_minor=45000,
        currency="USD",
        reason="Quickstart: refund over the limit",
    )
    show("$450 refund", large)

    # 4. A prohibited action is refused outright.
    blocked = aa.authorize(request_id=f"quickstart-py-{run}-export", tool="sandbox_billing", action="customers.export")
    show("customer export", blocked)

    aa.observe(type="action.completed", tool="sandbox_billing", action="invoice.read", resource_ref="inv_2084")
    sent = aa.flush()
    print(f"\n{sent.accepted} monitoring events delivered.")
    print("See them at http://127.0.0.1:5183/dashboard/activity")
    # After a few runs the $450 answer becomes DENY / CAP_EXCEEDED: held requests count against the spend cap.
    ok = small.decision == "ALLOW" and large.decision != "ALLOW" and blocked.decision == "DENY" and sent.accepted == 2
    aa.close()
    sys.exit(0 if ok else 1)
except AccreditedError as e:
    hint = ""
    if e.code == "NETWORK":
        hint = "Is the local stack running? Start it with `npm run dev`."
    elif e.status == 401:
        hint = "The key was not accepted. Keys are shown once; issue a new one on the Developers page."
    sys.exit(f"{e.code} ({e.status}): {e.message} {hint}")
