# 2. Basic Python agent

[quickstart.py](quickstart.py): the same run as the TypeScript quickstart, with the Python SDK. It reports
two monitoring events, runs a $45 refund through the gateway, has a $450 refund held for a person, and has
a customer export refused.

```bash
python3 -m venv .venv
.venv/bin/pip install /path/to/accredited_agentic-0.2.0-py3-none-any.whl
AA_API_KEY=aa_sbx_… .venv/bin/python quickstart-python/quickstart.py
```

```
$45 refund                 ALLOW             EXECUTED          rcpt_…
$450 refund                REQUIRE_APPROVAL  PENDING_APPROVAL  LIMIT_EXCEEDED
customer export            DENY              DENIED            EXPORT_RESTRICTED

2 monitoring events delivered.
```

**Needs:** Python 3.9 or later and a sandbox agent key for an agent connected to `sandbox_billing` with
the starter policy (locally, the seeded "Collections" agent). Works against any `AA_BASE_URL`. The SDK has
no dependencies.

The spend-cap note in [the TypeScript quickstart](../quickstart-node/README.md) applies here too: both use
the same agent and the same daily cap.

Reference: [Python SDK](../../docs/guides/PYTHON-SDK.md).
