# Getting started

Two parts:

1. [The five-minute path](#the-five-minute-path): an account, a key, the SDK, and one reported event in
   the dashboard. Monitoring only.
2. [The full walkthrough](#the-full-walkthrough): a policy, an action the gateway allows, one it refuses,
   one a person approves, and suspension. Sandbox tools with fictional data.

This is a free developer alpha. Use test data only. Read
[What is Accredited Agentic](OVERVIEW.md) for what the product does and does not do, and
[KNOWN-LIMITATIONS.md](../../KNOWN-LIMITATIONS.md) before relying on it.

| | Hosted alpha | Local |
|---|---|---|
| What runs | The hosted service | The whole stack on your machine, on the Firebase emulators |
| Dashboard (`AA_APP_URL`) | `https://accreditedagentic.web.app` | `http://127.0.0.1:5183` |
| API (`AA_BASE_URL`) | `https://accreditedagentic.web.app` (the SDK default) | `http://127.0.0.1:8791` |
| MCP gateway (`AA_GATEWAY_URL`) | `https://accreditedagentic.web.app/mcp` | `http://127.0.0.1:8792/mcp` |
| Needs | Node 20+ or Python 3.9+, and an account | Node 20.19+, Java 17+ (emulators; run here with 21), Python 3.9+ for the Python SDK |

The SDKs are **not published to npm or PyPI yet**. You install from a tarball or wheel built in this
repository ([Install the SDK](#2-install-the-sdk)). If you were sent the files, skip the build commands.

## The five-minute path

On the hosted service. What you get at the end is **monitoring**: the agent reports what it did and the
dashboard shows it. Nothing is blocked on this path; enforcement is in the full walkthrough.

### 1. Create an account and get a key

1. Open `https://accreditedagentic.web.app/sign-up`. Enter your name, an email address and a password of
   at least 10 characters, and choose **Create account**. Follow the link in the confirmation email: an
   unconfirmed account cannot change anything.
2. Enter an **Organization name** and **Time zone** and choose **Create organization**. You are its owner.
   It starts on the free Observe plan: 2 agents, 3 policies, 10,000 events a month, 7 days of history.
3. Open **Get started** in the dashboard (`/dashboard/get-started`). It creates your first agent and issues its
   key (`aa_sbx_…`). **Copy the key now. It is shown once**; only a hash is stored. The page then shows
   the install command and a snippet for TypeScript or Python, and waits for the first event.

```bash
export AA_API_KEY=aa_sbx_…        # the key you copied; keep it out of source control
```

### 2. Install the SDK

**Node** (20 or later)

```bash
mkdir ~/my-agent && cd ~/my-agent
npm init -y && npm pkg set type=module
npm install https://accreditedagentic.web.app/sdk/aa-sdk-0.2.0.tgz
```

**Python** (3.9 or later)

```bash
python3 -m venv .venv
.venv/bin/pip install https://accreditedagentic.web.app/sdk/accredited_agentic-0.2.0-py3-none-any.whl
```

Neither SDK has dependencies. The packages are not on npm or PyPI yet, so they install from the site: the
Get started page shows these commands with the right address, and `/sdk/SHA256SUMS.txt` lists each file's
checksum. From a checkout of the repository, `npm run sdk:site` builds the same two files.

### 3. Run the snippet

`init()` with no arguments reads the key from `AA_API_KEY` and sends to the hosted service (or to
`AA_BASE_URL` when that is set). `wrap` returns a function that behaves like yours and reports each call.

```js
// agent.mjs
import { init } from '@aa/sdk'

const aa = init() // AA_API_KEY; optional AA_BASE_URL

// Stands in for a function your agent already has.
async function createOrder(orderId, cents) {
  return { id: orderId, cents }
}

const reportedCreateOrder = aa.wrap('orders', 'order.create', createOrder, {
  describe: (orderId, cents) => ({ resourceRef: orderId, amountMinor: cents, currency: 'USD' }),
})

await reportedCreateOrder('ord_1001', 2500) // runs createOrder as before, and reports the call
console.log(await aa.flush()) // { accepted: 1, duplicates: 0, dropped: 0 }
await aa.close()
```

```python
# agent.py
from accredited_agentic import init

aa = init()  # AA_API_KEY; optional AA_BASE_URL


@aa.wrap(
    "orders",
    "order.create",
    describe=lambda order_id, cents: {"resource_ref": order_id, "amount_minor": cents, "currency": "USD"},
)
def create_order(order_id, cents):
    return {"id": order_id, "cents": cents}  # stands in for your own code


create_order("ord_1001", 2500)  # runs as before, and reports the call
print(aa.flush())  # FlushResult(accepted=1, duplicates=0, dropped=0)
aa.close()
```

```bash
node agent.mjs          # or: .venv/bin/python agent.py
```

`wrap` sends one event per call: `action.completed`, or `action.failed` when the function throws. It sends
the tool and action names and whatever `describe` returns. **The function's arguments are never sent
unless `describe` returns them.** Keep secrets, prompts and personal data out of what it returns.

### 4. See the event

The **Get started** page shows the event when it arrives. It is also under **Activity**, labelled as
reported by the agent: nobody verified it, and it could not have stopped the call.

If nothing appears: `accepted` should be at least 1; a `CONFIG` error means `AA_API_KEY` is not set in
this shell; a `401` means the key was mistyped or revoked. More in [Troubleshooting](TROUBLESHOOTING.md).

To do the same against the local stack, start it (step 0 below) and set
`export AA_BASE_URL=http://127.0.0.1:8791`.

## The full walkthrough

From nothing to an agent that is monitored, limited by a policy, refused when it oversteps, visible in the
dashboard and suspended by a person. Everything here uses sandbox tools with fictional data. The steps are
the same on the hosted service and locally; only the addresses and how you get an account differ. If you
did the five-minute path you already have an account and an organization (steps 1 and 2); register a
second agent in step 3 so that it gets the sandbox billing connector and its starter policy.

Measured machine time from an empty project to the first enforced and monitored action, with the stack
already running, is a few seconds (`scripts/sdk-dx-check.mjs`; see [samples/README.md](../../samples/README.md)).
That figure leaves out reading, typing and starting the stack. Nobody outside the project has timed
themselves following this page.

## 0. Start the stack (local only)

```bash
git clone <this repository> && cd AccreditedAgentic
npm install
npm run dev          # leave it running; wait for the list of addresses
```

`npm run dev` starts the emulators, the API, the MCP gateway, the sandbox tool server and the dashboard,
and seeds a sandbox organization ("Materials Broker", a fixture with invented data) with six people and
four agents. Keys for the seeded agents are written to `.runtime/sandbox.json`.

**Shortcut.** To skip steps 1 to 4 locally, use a seeded agent:

```bash
export AA_BASE_URL=http://127.0.0.1:8791
export AA_API_KEY=$(node -p "require('./.runtime/sandbox.json').keys.Collections.key")
```

Then go to step 5. To see what a new user sees, do steps 1 to 4.

## 1. Create an account

Open `$AA_APP_URL/sign-up`. Enter your name, an email address and a password of at least 10 characters, and
choose **Create account**.

You must confirm your email address before you can change anything.

- Hosted: follow the link in the email.
- Local: the verification page has a **Verify now (emulator)** button. No email is sent locally.

Local alternative: sign in at `/sign-in` as the seeded owner and skip step 2. `npm run seed` prints the
seeded accounts and their shared password, the repository README lists them under "Run it", and
the local sign-in page has a **Use the sandbox workspace** button that fills them in. These accounts exist
only on the local emulators.

## 2. Create an organization

Step 2 of sign-up: **Organization name** and **Time zone** (the time zone sets where each day starts for
spend caps), then **Create organization**. You become its owner. The workspace starts empty.

A new organization is on the free Observe plan: 2 agents, 3 policies, 10,000 events a month, 7 days of
history, sandbox gateway testing included.

## 3. Register an agent

**Agents** → **Register agent**.

| Field | Use |
|---|---|
| Agent name, Purpose, Provider, Model version | Anything descriptive |
| Environment | `Sandbox` |
| Integration mode | `Enforced (through the gateway)` |
| Connector | `Sandbox billing (sandbox)` |
| Automatic refund limit ($) | `250` |

**Register agent**. A starter policy is created and published for you (step 8).

The **Get started** page (`/dashboard/get-started`) registers a first agent for you; use **Register agent** here
to choose the connector and limit yourself. An agent cannot register itself from the SDK. More: [Agent registration](AGENT-REGISTRATION.md).

## 4. Issue an agent key

In the same dialog choose **Issue a sandbox key** and copy the key (`aa_sbx_…`). **It is shown once.** Only
a hash is stored. Later, issue, rotate and revoke keys on the agent's page under **Credentials**, or on
**Developers**.

```bash
export AA_BASE_URL=http://127.0.0.1:8791        # local stack; leave unset for the hosted service
export AA_API_KEY=aa_sbx_…
```

More: [Authentication](AUTHENTICATION.md).

## 5. Install the SDK

As in [Install the SDK](#2-install-the-sdk) above: a tarball for Node, a wheel for Python.

## 6. Configure

```js
// agent.mjs
import { init } from '@aa/sdk'
const aa = init() // reads AA_API_KEY and AA_BASE_URL
```

```python
# agent.py
from accredited_agentic import init
aa = init()  # reads AA_API_KEY and AA_BASE_URL
```

Without `AA_BASE_URL` the SDK uses the hosted service. You can also pass the values yourself:
`init({ baseUrl, apiKey })` (Python: `init(base_url=..., api_key=...)`). The address must be `https://`,
except for your own machine. All options: [TypeScript](TYPESCRIPT-SDK.md), [Python](PYTHON-SDK.md).

## 7. Record an event

```js
aa.observe({ type: 'action.attempted', tool: 'sandbox_billing', action: 'invoice.read', resourceRef: 'inv_2084' })
console.log(await aa.flush())     // { accepted: 1, duplicates: 0, dropped: 0 }
```

```python
aa.observe(type="action.attempted", tool="sandbox_billing", action="invoice.read", resource_ref="inv_2084")
print(aa.flush())
```

This is **monitoring only**. It records what the agent says it did, labelled "agent reported". It cannot
stop anything.

## 8. Define a policy

Registration published a starter policy. Open **Policies** to see it:

```json
{
  "schemaVersion": 1,
  "rules": [
    { "id": "read-invoices", "tool": "sandbox_billing", "action": "invoice.read", "effect": "allow" },
    { "id": "refunds", "tool": "sandbox_billing", "action": "invoice.refund", "effect": "allow",
      "money": { "currency": "USD", "autoApproveMaxMinor": 25000, "hardMaxMinor": 500000 },
      "cap": { "limitMinor": 200000, "window": "day" } },
    { "id": "no-exports", "tool": "sandbox_billing", "action": "customers.export", "effect": "deny" }
  ],
  "approval": { "ttlMinutes": 60 }
}
```

Refunds up to $250 run. Up to $5,000 a person decides. Above $5,000, and past $2,000 in a day, they are
refused. Customer exports are refused. Anything no rule covers is refused.

To change it: edit the rule, **Save draft**, then **Publish…**. Only a published version is enforced.
More shapes, with tested examples: [Policy configuration](POLICIES.md).

## 9. Run an authorized operation

```js
const state = await aa.authorize({
  requestId: 'refund-inv_2084-1',        // your idempotency key: reuse it when you retry
  tool: 'sandbox_billing', action: 'invoice.refund', resourceId: 'inv_2084',
  amountMinor: 4500, currency: 'USD', reason: 'Duplicate payment',
})
console.log(state.decision, state.reasonCode)            // ALLOW WITHIN_POLICY
if (state.status === 'AUTHORIZED') {
  const done = await aa.execute(state.id)                // the gateway runs the tool
  console.log(done.status, done.execution.receiptId)     // EXECUTED rcpt_…
}
```

```python
state = aa.authorize(request_id="refund-inv_2084-1", tool="sandbox_billing", action="invoice.refund",
                     resource_id="inv_2084", amount_minor=4500, currency="USD", reason="Duplicate payment")
print(state.decision, state.reason_code)
if state.status == "AUTHORIZED":
    done = aa.execute(state.id)
    print(done.status, done.execution.receipt_id)
```

Your agent never holds the billing tool's credential. The gateway does.

## 10. See a denied operation

```js
const blocked = await aa.authorize({ requestId: 'export-1', tool: 'sandbox_billing', action: 'customers.export' })
console.log(blocked.decision, blocked.reasonCode, blocked.status)   // DENY EXPORT_RESTRICTED DENIED

const large = await aa.authorize({ requestId: 'refund-inv_2085-1', tool: 'sandbox_billing',
  action: 'invoice.refund', resourceId: 'inv_2085', amountMinor: 45000, currency: 'USD' })
console.log(large.decision, large.reasonCode, large.status)         // REQUIRE_APPROVAL LIMIT_EXCEEDED PENDING_APPROVAL
await aa.close()
```

A denial is an answer (HTTP 200), not an exception. Nothing reached the tool. The $450 refund waits for a
person; `await aa.waitForOutcome(large.id)` returns when it is decided.

The whole of steps 7, 9 and 10 as one runnable file:
[samples/quickstart-node/quickstart.mjs](../../samples/quickstart-node/quickstart.mjs) and
[samples/quickstart-python/quickstart.py](../../samples/quickstart-python/quickstart.py).

```bash
cp /path/to/AccreditedAgentic/samples/quickstart-node/quickstart.mjs . && node quickstart.mjs
```

```
$45 refund                 ALLOW             EXECUTED          rcpt_…
$450 refund                REQUIRE_APPROVAL  PENDING_APPROVAL  LIMIT_EXCEEDED
customer export            DENY              DENIED            EXPORT_RESTRICTED

2 monitoring events delivered.
```

Run it several times and the $450 line becomes `DENY … CAP_EXCEEDED`, and then so does the $45 line:
held requests count against the $2,000 daily cap. With the seeded Collections agent that is the fourth and
fifth run. That is the policy working. Decide the held requests, or locally run `npm run seed:reset`.

## 11. View results in the dashboard

| Page | What you see |
|---|---|
| **Activity** (`/dashboard/activity`) | Every event. Gateway decisions and executions are "gateway confirmed" with the receipt; `observe` events are "agent reported" |
| **Approvals** (`/dashboard/approvals`) | The $450 refund. **Approve once** or **Deny**, with a reason. If approved, the gateway runs it once |
| **Incidents** (`/dashboard/incidents`) | Blocked attempts, failures, and reported activity that a rule flagged |
| **Agents** → your agent | Status, policy, connections, keys, recent decisions |

## 12. Suspend the agent

On the agent's page choose **Suspend agent** and give a reason. Then run the quickstart again:

```
$45 refund                 DENY              DENIED            AGENT_SUSPENDED
```

Every request from the agent is now refused, and its pending approvals and queued work are cancelled.
**Resume agent** lifts it; cancelled work is not replayed. Suspension acts on the next request through the
gateway. It does not stop the agent's process or reach tools the agent calls directly.

To cut off one key instead, **Revoke** it under **Credentials**: the next call fails with `401`.

## What you have, and what you do not

- Enforced: the refunds and the export, because they went through the gateway.
- Monitored only: the `observe` events, and anything reported through `wrap`.
- Not covered: anything your agent does with a credential of its own. See
  [KNOWN-LIMITATIONS.md](../../KNOWN-LIMITATIONS.md).

## Next

- [Account and data](ACCOUNT-AND-DATA.md): usage, retention, deleting an organization or your account,
  and where to send feedback.
- [Seven sample projects](../../samples/README.md): TypeScript, Python, MCP, a spending limit, human
  approval, observe-only, enforced gateway.
- [MCP gateway integration](MCP-GATEWAY.md) if your agent speaks MCP.
- [Troubleshooting](TROUBLESHOOTING.md) and the [error reference](ERROR-REFERENCE.md).
- [All guides](README.md).
