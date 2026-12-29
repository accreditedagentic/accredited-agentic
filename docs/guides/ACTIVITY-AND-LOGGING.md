# Activity and logging

Everything that happens in an organization is written as an event. Events are append-only through the API
and the security rules: nothing in the product edits or deletes one, and a correction is a new event that
points at the one it corrects. They are ordinary database records, **not tamper-evident** against someone
with direct database access.

## Evidence labels

Every event says how far it can be trusted.

| `evidence` | Shown as | Meaning |
|---|---|---|
| `gateway_confirmed` | Gateway confirmed | The gateway decided or performed it. An execution carries the tool's receipt |
| `agent_reported` | Agent reported | The agent said so through `observe` or `wrap`. Nobody verified it, and the agent can omit or misreport |
| `system` | System | The platform recorded something a person or the platform did |

A reported event is never upgraded to confirmed. Reports and exports state which connections were
enforced and which were only observed.

`source` says which path wrote the event: `gateway`, `sdk`, `dashboard`, `system` or `billing`.

### Provenance

`GET /activity` adds one derived label to each entry, `provenance`. The server computes it on the way out
from fields only it writes; nothing a caller sends can set it.

| `provenance` | Meaning |
|---|---|
| `gateway_verified` | The gateway decided or did it: a policy decision, a dispatch, a tool outcome, an expiry or a cancellation |
| `human_decision` | A signed-in member approved or denied a held request. The member is named in `principal` |
| `agent_reported` | The agent's own account, through `observe`. Not verified by anything |
| `system_record` | Configuration and administration: registration, policy publication, keys, suspension, membership, corrections, reports |

AI review findings are not activity entries. They are attached to incidents.

## Event types

| Type | Written when | Evidence |
|---|---|---|
| `action.requested` | An agent calls `authorize` or an MCP tool. Carries the decision and reason code | `gateway_confirmed` |
| `action.approved`, `action.denied_by_reviewer` | A person decides a held request. Carries who and why | `gateway_confirmed` |
| `action.expired`, `action.cancelled` | Nobody decided in time, or suspension, disconnection or a policy change cancelled it | `gateway_confirmed` |
| `action.dispatched`, `action.executed`, `action.failed`, `action.unknown`, `action.reconciled` | The gateway called the tool, and what came back | `gateway_confirmed` |
| `action.observed` | The agent reported an attempt (`observe` with `action.attempted`) | `agent_reported` |
| `action.reported` | The agent reported a completion, a failure or a custom event | `agent_reported` |
| `agent.registered`, `agent.updated`, `agent.suspended`, `agent.resumed` | Changes to an agent | `system` |
| `org.suspended`, `org.resumed` | Organization-wide suspension | `system` |
| `connection.created`, `connection.disconnected`, `connection.reconnected` | Tool connections | `system` |
| `credential.issued`, `credential.revoked` | Keys. A rotation writes both | `system` |
| `policy.published`, `policy.assigned` | Policies | `system` |
| `member.changed` | Invitations, roles, removals | `system` |
| `correction` | A member annotated an event | `system` |
| `report.generated` | An evidence report was exported | `system` |

The authoritative list is `EVENT_TYPES` in
packages/contracts/src/models.ts.

## What an event holds

`type`, `agentId` / `agentRef` / `agentName`, `principal` (the member, key or system that caused it),
`tool`, `action`, `summary`, `resourceRef`, `amountMinor`, `currency`, `params`, `decision`,
`reasonCode`, `policyVersion`, `source`, `evidence`, `downstream` (`receiptId` and `outcome`, for
executions), `corrects`, `reportedAt` (the agent's own clock, for reports), `costMicros`, and the server's
timestamp.

Parameters are filtered before they are stored:

- For a catalogued action the server keeps only that action's evidence fields (for example `resourceId`,
  `amountMinor`, `currency`, `reason` for a refund) and drops the rest.
- The SDK removes `observe` parameters whose **key** looks secret (`secret`, `token`, `password`,
  `authorization`, `apiKey`, `credential`, `prompt`, `reasoning`, `cookie`) before sending.
- Nothing scans free text. A secret in `summary`, `reason` or a value is stored as written.

## Reading activity

**Dashboard.** **Activity** lists events newest first with filters; an event opens to its detail and its
request's whole history. **Approvals** and **Incidents** have their own pages.

**Member API.**

```http
GET /api/v1/activity?agentId=agt_…&limit=50
Authorization: Bearer <Firebase ID token>
X-AA-Org: <organization id>
```

```json
{ "items": [ { "id": "…", "type": "action.executed", "evidence": "gateway_confirmed",
               "provenance": "gateway_verified",
               "downstream": { "receiptId": "rcpt_…", "outcome": "succeeded" }, "…": "…" } ],
  "nextCursor": null }
```

Filters: `agentId`, `tool`, `action`, `decision`, `requestId`, `from`, `to` (ISO 8601), `limit` (1 to 100,
default 25), `cursor`. Needs the `activity.read` permission. An agent key cannot read activity; it can read
the state of its own requests with `getStatus`.

**Reports.** `POST /api/v1/reports` `{ from, to, agentId? }` exports a period as JSON, CSV and PDF
(Protect plan and above). They are system-generated evidence, not an audit.

## Reporting from the agent

`observe` in the [TypeScript](TYPESCRIPT-SDK.md) and [Python](PYTHON-SDK.md) SDKs queues events and sends
them in batches. `wrap` calls `observe` for you: one `action.completed` or `action.failed` event per call
of the wrapped function (and `action.attempted` before it with `attempts`). Four types exist:
`action.attempted`, `action.completed`, `action.failed` and `custom`. You do not report policy decisions,
approvals or gateway executions: the server records those itself.

### What the SDK sends

One event, as the server accepts it (`POST /api/v1/events/batch`, 1 to 100 events per request). Python
uses the same fields in snake_case.

| Field | Type and limit | Notes |
|---|---|---|
| `eventId` | 8 to 128 letters, digits, `.`, `_`, `:` or `-` | Generated by the SDK if you leave it out. A second event with the same id from the same agent is counted as a duplicate |
| `type` | `action.attempted`, `action.completed`, `action.failed` or `custom` | Required. Stored as `action.observed` (attempted) or `action.reported` (the others) |
| `tool`, `action` | Text, up to 64 characters each | The system acted on and what was done: `billing`, `invoice.refund` |
| `resourceRef` | Text, up to 128 | The record touched |
| `summary` | Text, up to 160 | Free text. Not scanned for secrets |
| `amountMinor`, `currency` | Whole minor units (cents); ISO 4217 capitals | Send them together |
| `params` | Flat map: names up to 64 characters; values text (up to 500), number, boolean or null | Filtered twice: by key name in the SDK, then to the action's evidence fields on the server. For an action that is not in the tool catalog the server keeps `resourceId`, `status`, `category` and `durationMs` |
| `occurredAt` | ISO 8601 date and time | The agent's own clock. Set by the SDK if you leave it out |
| `costMicros` | Whole number, 0 or more | Optional cost of the step |

Anything else in the event is dropped. The agent cannot set the evidence label, the source, the decision
or the policy fields: the server writes those. With `wrap`, an event carries the tool and action names and
only what your `describe` function returns (`resourceRef`, `summary`, `amountMinor`, `currency`, `params`);
the wrapped function's arguments and return value are never sent on their own.

### Delivery

Delivery is at least once with de-duplication: each event has an id fixed when it is queued, so a retried
batch is not counted twice. The queue is in memory. Events are lost if the process is killed or exits
without `close()`.

## AI findings and human approvals

- **AI findings** live on the incident, not on the event: the model's one-sentence note (labelled as the
  model's), the model, the prompt version, the provider's request id, and a status that says why when no
  verdict came back. They are advice; they never execute, block or change a policy.
  See [AI reviewer](AI-REVIEWER.md).
- **Human approvals** are `action.approved` / `action.denied_by_reviewer` events (`provenance:
  "human_decision"`) with the member's name and the reason they typed, plus the approval record itself
  (who, when, one-time use).

## Corrections

`POST /api/v1/events/corrections` `{ eventId, note }` (permission `incidents.manage`) appends a
`correction` event that points at the original. The original is unchanged.

## Retention

Agent-reported events are kept for the plan's history window (7, 90 or 365 days). Gateway records are kept
for the organization's retention setting (**Settings**; 30 to 2,555 days), never shorter than the plan
window. A scheduled job deletes by age.

What else the job removes, and how to delete an organization or an account:
[Account and data](ACCOUNT-AND-DATA.md).
