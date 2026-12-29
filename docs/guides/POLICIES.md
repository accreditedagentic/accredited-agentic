# Policy configuration

A policy is a list of rules for `(tool, action)` pairs. It is evaluated on the server by a deterministic
function (packages/policy): the same policy and request always give
the same decision, and no model is involved. The schema is in
packages/contracts/src/policy.ts.

Policies are written by people, in the dashboard (**Policies**) or through the member API. An agent key
cannot create, change or publish one.

## The document

```json
{
  "schemaVersion": 1,
  "rules": [
    { "id": "read-invoices", "tool": "sandbox_billing", "action": "invoice.read", "effect": "allow" },
    {
      "id": "refunds",
      "tool": "sandbox_billing",
      "action": "invoice.refund",
      "effect": "allow",
      "description": "Up to $250 runs. Up to $5,000 needs a person. No more than $2,000 a day in total.",
      "money": { "currency": "USD", "autoApproveMaxMinor": 25000, "hardMaxMinor": 500000 },
      "cap": { "limitMinor": 200000, "window": "day" }
    },
    { "id": "no-exports", "tool": "sandbox_billing", "action": "customers.export", "effect": "deny" }
  ],
  "approval": { "ttlMinutes": 60 }
}
```

| Field | Rules |
|---|---|
| `schemaVersion` | Always `1` |
| `rules` | 1 to 100 rules. Rule ids must be unique |
| `approval.ttlMinutes` | How long a person has to decide a held request: 1 to 10,080 (7 days). Default 60 |
| `approval.approverUids` | Optional. If set, only these members (and owners) may decide. Up to 50 |

### A rule

| Field | Rules |
|---|---|
| `id` | Lowercase letters, digits, `-` and `_`; up to 40 characters |
| `description` | Optional, up to 200 characters |
| `tool` | A tool key such as `sandbox_billing`, or `*` |
| `action` | An action such as `invoice.refund`, a prefix such as `invoice.*`, or `*` |
| `effect` | `allow`, `deny` or `require_approval` |
| `money` | Optional. `currency` (ISO 4217 capitals: USD, CAD, EUR, GBP, AUD, JPY), `autoApproveMaxMinor`, optional `hardMaxMinor` (must be at least `autoApproveMaxMinor`). Whole minor units (cents) |
| `recipientAllowlist` | Optional, up to 200 entries. If present, the request must name a recipient on the list (compared without case) |
| `cap` | Optional. `limitMinor` and `window` (`day`, `week` or `month`). Needs `money`. Cumulative, per agent and rule, in the workspace time zone |

A `deny` rule takes no `money`, `cap` or `recipientAllowlist`.

## How a request is decided

In this order:

1. No published policy: `DENY / NO_POLICY`.
2. No rule matches the tool and action: `DENY / NO_MATCHING_RULE`. Everything not covered is refused.
3. **Any matching `deny` rule wins**, however general: `DENY / PROHIBITED_ACTION`, or
   `EXPORT_RESTRICTED` when the catalog marks the action as an export.
4. Otherwise the most specific matching rule decides. An exact name beats a prefix, which beats `*`; the
   tool counts for more than the action; ties go to the earlier rule.
5. Amount checks. A money action with no amount: `AMOUNT_REQUIRED`. An amount under a rule with no
   `money`: `MONEY_RULE_MISSING`. The wrong currency: `CURRENCY_NOT_ALLOWED`.
6. Recipient checks: `RECIPIENT_REQUIRED`, `RECIPIENT_NOT_ALLOWED`.
7. Above `hardMaxMinor`: `DENY / HARD_LIMIT_EXCEEDED`.
8. Would pass the `cap` for the window: `DENY / CAP_EXCEEDED`. Requests waiting for approval count.
9. Above `autoApproveMaxMinor`: `REQUIRE_APPROVAL / LIMIT_EXCEEDED`.
10. Effect `require_approval`: `REQUIRE_APPROVAL / APPROVAL_REQUIRED`.
11. Otherwise `ALLOW / WITHIN_POLICY`.

The limit itself is allowed: with `autoApproveMaxMinor: 25000`, $250.00 runs and $250.01 is held.

Before the policy is consulted, the server also refuses a request when the organization or agent is
suspended, the agent has no active connection to the tool, the action is outside the connection's scopes,
the tool does not offer the action, or the connection is in observe mode. The reason codes are in the
[error reference](ERROR-REFERENCE.md#reason-codes).

## Common shapes

Each of these is a file in [samples/policies](../../samples/policies) with example requests and the
expected answers. `node policies/check.mjs` sends them to `POST /policies/simulate` and compares; the
repository's developer-experience check runs it (see [samples/README.md](../../samples/README.md)).

| Need | How | File |
|---|---|---|
| Run small amounts, hold larger ones, refuse very large ones, limit the daily total | `money` with both limits and a `cap` | `refund-limits.json` |
| A hard limit with no approval step | `autoApproveMaxMinor` equal to `hardMaxMinor` | `hard-limit.json` |
| Every request needs a person | `effect: "require_approval"` | `always-approve.json` |
| Only named recipients | `recipientAllowlist` | `always-approve.json` |
| Allow a tool's actions except one family | `action: "*"` allow plus `action: "contacts.*"` deny | `wildcards.json` |

A wildcard `allow` does not cover money: a request with an amount needs a rule with `money`, or it is
refused with `MONEY_RULE_MISSING` (shown in `wildcards.json`).

## Try a policy before publishing

`POST /api/v1/policies/simulate` evaluates a document against example requests. It stores nothing and
executes nothing. A member with `policies.read`, or any API key, may call it.

```bash
curl -s "$AA_BASE_URL/api/v1/policies/simulate" \
  -H "authorization: Bearer $AA_API_KEY" -H 'content-type: application/json' \
  -d '{
    "doc": { "schemaVersion": 1, "approval": { "ttlMinutes": 60 }, "rules": [
      { "id": "orders", "tool": "sandbox_purchasing", "action": "order.create", "effect": "allow",
        "money": { "currency": "USD", "autoApproveMaxMinor": 500000, "hardMaxMinor": 500000 } } ] },
    "examples": [
      { "label": "order $5,000.01", "tool": "sandbox_purchasing", "action": "order.create",
        "amountMinor": 500001, "currency": "USD" } ] }'
```

```json
{ "warnings": [], "results": [ { "label": "order $5,000.01", "decision": "DENY",
  "reasonCode": "HARD_LIMIT_EXCEEDED", "ruleId": "orders", "limitMinor": 500000 } ] }
```

`spentMinor` on an example stands in for what the cap window already holds. `warnings` lists things a
person should look at before publishing: a rule naming an action the catalog does not have, a money
action allowed without limits (every request to it will be refused), an allowed export, or a rule that
allows everything.

## Drafts, versions and rollback

| Step | Dashboard | Member API |
|---|---|---|
| Create | **Policies** | `POST /policies` `{ name, description?, doc }` |
| Edit the draft | **Save draft** | `PUT /policies/:id/draft` `{ doc, name?, description? }` |
| Publish | **Publish…** | `POST /policies/:id/publish` |
| Roll back | Version history | `POST /policies/:id/rollback` `{ version }` |
| Assign to an agent | Agent page, **Policy** | `PATCH /agents/:id` `{ policyId }` |

- Only a published version is enforced. A saved draft changes nothing.
- Publishing creates a new immutable version. A rollback publishes an earlier version again as a new
  version.
- Each decision records the policy version that made it.
- A request held for approval is bound to the policy version it was decided under. If the policy changes
  before it is dispatched, it is cancelled with `POLICY_CHANGED`, not run under the new rules.
- Registering an agent with a connector creates and publishes a starter policy written for
  `sandbox_billing` (read allowed, refunds to the limit you enter, exports denied). For any other tool,
  replace it.
- Removing an agent's policy (`policyId: null`) makes every request `DENY / NO_POLICY`.

## Limits

- Rules match on tool, action, amount, currency and recipient only. There are no conditions on time of
  day, resource id, free-text reason or parameters.
- A cap counts per agent and rule. There is no cap across agents or across rules.
- Each request is judged on its own amount; only a `cap` limits a series of small ones.
- In observe mode the policy is what reports are compared with to raise alerts. It is not a control.

## Templates

Seven starting points ship with the policy package (`POLICY_TEMPLATES` in `@aa/policy`) and are offered
when you create a policy in the dashboard:

| Template | In one line |
| --- | --- |
| General-purpose agent | Reads freely, asks before sending anything outside, never touches credentials or money |
| Coding agent | Works inside a repository; asks before pushing or running commands; cannot deploy |
| Customer service agent | Reads customer records, replies to tickets, refunds small amounts, cannot export data |
| Financial workflow agent | Every payment has a limit and a daily cap; payees are listed; a person approves above the limit |
| Research agent | Reads the web and files, writes notes, sends nothing out |
| Data processing agent | Reads and writes its own tables; schema changes and bulk deletes need a person; no exports |
| Internal company agent | Reads internal systems, writes with approval, asks before contacting anyone outside |

A template is an ordinary policy document. Its tool and action names (`filesystem`, `git`, `shell`, `web`,
`email`, `payments`, `database`, `crm`, `tickets`, `secrets`) are conventions: **change them to the names
your agent reports or calls**, or the rules will match nothing. Each template lists what to adjust before
relying on it. A rule stops an action only on a path the gateway mediates. For activity an agent reports
about itself, the same rules decide what is flagged for a person; nothing is blocked.
