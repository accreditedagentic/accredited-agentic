# Executions and costs

An agent can report more than single tool calls. It can say which **run** each event belongs to, how long
a step took, which model it called and how many tokens that used. From those reports the server keeps one
**execution** per run, a timeline of its events, daily cost totals, and alerts for budgets and runaway
runs.

Status: **Beta**, tested on the local emulators only. Read the limits at the end before relying on it.

Everything on this page is **agent-reported**. It is the agent's own account, labelled `agent_reported`
everywhere, and nothing verified it. An agent that does not report a step leaves no trace of it here.
Budgets and limits are **alerts**: they tell people. The server never stops, refuses or undoes
agent-reported activity because of them.

## What an agent sends

`POST /api/v1/events/batch` accepts the same events as before, with optional tracing fields. An event
without any of them is stored exactly as it always was.

| Field | Meaning |
|---|---|
| `runId` | The run this event belongs to. The same id on every event of the run. 8 to 64 characters: letters, digits, `.`, `_`, `:`, `-` |
| `spanId`, `parentSpanId` | This step, and the step that started it |
| `parentRunId` | The run that started this run (an agent that calls another agent) |
| `sessionId` | A conversation or job that groups several runs |
| `name` | A short name. On `run.*` events it names the run; on a step it names the step |
| `durationMs` | How long the run, model call or tool call took (0 to 7 days) |
| `model`, `provider` | The model id and provider, as the caller names them |
| `inputTokens`, `outputTokens`, `cachedInputTokens` | Token counts of one model call (0 to 1,000,000,000 each) |
| `errorKind` | `model`, `tool`, `permission`, `infrastructure`, `invalid_response`, `resource_limit` or `application` |
| `errorType` | The exception class or the provider's error code, for example `RateLimitError`. Error messages are not sent |
| `attempt` | Which attempt this is, from 1 |
| `costMicros` | A cost the agent measured itself, in millionths of a US dollar |

Event types: `run.started`, `run.completed`, `run.failed` open and close a run; `model.completed` and
`model.failed` are one call to a model; `action.attempted`, `action.completed`, `action.failed` and `custom`
are what they were.

```json
{
  "events": [
    { "eventId": "evt-0001-start", "type": "run.started", "runId": "run-7f3a2c9e", "name": "nightly-report" },
    {
      "eventId": "evt-0002-model",
      "type": "model.completed",
      "runId": "run-7f3a2c9e",
      "spanId": "span-0001",
      "model": "claude-opus-5-5",
      "provider": "anthropic",
      "inputTokens": 1000,
      "outputTokens": 500,
      "durationMs": 800
    },
    {
      "eventId": "evt-0003-tool",
      "type": "action.completed",
      "runId": "run-7f3a2c9e",
      "spanId": "span-0002",
      "parentSpanId": "span-0001",
      "tool": "crm",
      "action": "contact.read",
      "durationMs": 20
    },
    { "eventId": "evt-0004-end", "type": "run.completed", "runId": "run-7f3a2c9e", "durationMs": 7000 }
  ]
}
```

Rules that matter when you build an integration:

- **Every event's tokens and cost are added to the run.** Put tokens and `costMicros` on the step that
  incurred them (the model call). Do not repeat a total on `run.completed`: it would be counted twice.
- `inputTokens` are priced at the input price. `cachedInputTokens` are counted separately and are priced
  only when your organization has set a cached-input price for the model (see below). Report cached
  tokens in `cachedInputTokens`, not also inside `inputTokens`.
- A tool call is counted when it finishes (`action.completed` or `action.failed`). `action.attempted` does
  not count as a call.
- Events may arrive in any order, in any number of batches, and more than once. An event id is stored
  once; a repeat is answered as a duplicate and changes nothing.
- The monthly event limit of the plan counts every event, tracing events included.

## Executions

One document per run: `organizations/{orgId}/executions/{id}`, where the id is `exe_` and a hash of the
agent id and the run id. It is written **once per batch**, in the same transaction that stores the batch's
events, however many events the batch holds. An event that names no run creates no execution.

| Field | Meaning |
|---|---|
| `status` | `running` until `run.completed` (`succeeded`) or `run.failed` (`failed`) arrives |
| `startedAt`, `endedAt`, `durationMs` | As the agent reported them. Before `run.started` arrives, the start is the earliest event seen |
| `eventCount`, `toolCalls`, `toolFailures`, `modelCalls`, `modelFailures`, `retries` | Counts. `retries` are events with `attempt` above 1 |
| `inputTokens`, `outputTokens`, `cachedInputTokens`, `models` | Token totals and the distinct models (at most 20) |
| `reportedCostMicros`, `estimatedCostMicros`, `costBasis` | See Cost below. `costBasis` is `reported`, `estimated`, `mixed` or `none` |
| `errorKind`, `errorType` | Why the run failed. If the run failed without saying, the last step that failed |
| `flags`, `runaway` | `runaway` when the run went past one of your per-run limits, with the reasons |
| `firstEventAt`, `lastEventAt` | When the server first and last received an event of the run |

**A run with no end.** The server never ends a run itself and never writes on a timer. A run that
reported a start and nothing since stays `running` in storage. When you read it, `state` says
`no_end_reported` once nothing has arrived for the quiet period (30 minutes by default,
`AA_EXECUTION_QUIET_MINUTES` on the server, or `quietMinutes` on the request). The agent may have crashed,
lost its connection or simply not closed the run; the server does not guess which.

**Late and out-of-order events.** A step that arrives after the closing event is counted and does not
reopen the run. If two closing events arrive, the later one by its reported time stands.

### Reading

All of these need a signed-in member and the `x-aa-org` header. Another organization's execution id is
`404`.

`GET /api/v1/executions?agentId=&status=&errorKind=&sessionId=&from=&to=&limit=&cursor=&quietMinutes=`
returns runs newest first by start time. `status` is `running`, `succeeded` or `failed`; `from` and `to`
are ISO 8601 times bounding the start; `limit` is 1 to 100 (default 25). Pass `nextCursor` back as `cursor`
for the next page.

```json
{
  "items": [{ "id": "exe_…", "state": "succeeded", "totalCostMicros": 16500, "…": "the execution fields" }],
  "nextCursor": null,
  "historyDays": 365,
  "quietAfterMs": 1800000,
  "evidence": "agent_reported"
}
```

`GET /api/v1/executions/:id` returns the run, its events in time order, the runs it started and the run
that started it:

```json
{
  "execution": { "id": "exe_…", "status": "succeeded", "state": "succeeded", "…": "…" },
  "timeline": [
    {
      "id": "obs_…",
      "type": "model.completed",
      "reported": "model.completed",
      "time": "2026-12-28T10:00:01.000Z",
      "receivedAt": "2026-12-28T10:00:09.120Z",
      "tool": null,
      "action": null,
      "name": null,
      "spanId": "span-0001",
      "parentSpanId": null,
      "durationMs": 800,
      "model": "claude-opus-5-5",
      "provider": "anthropic",
      "tokens": { "input": 1000, "output": 500, "cachedInput": 0 },
      "cost": { "micros": 14000, "basis": "estimated", "priceSource": "public_table" },
      "errorKind": null,
      "errorType": null,
      "attempt": null,
      "summary": "model.completed"
    }
  ],
  "children": [],
  "parent": null,
  "truncated": { "timeline": false, "children": false },
  "limits": { "timeline": 500, "children": 50 },
  "quietAfterMs": 1800000,
  "evidence": "agent_reported"
}
```

`type` is the stored event type (tool reports are `action.reported` or `action.observed`); `reported` is
the type the agent sent. `time` is when the agent says it happened, or when the server received it. The
timeline holds at most 500 events and the children at most 50; `truncated` says when there were more.

`GET /api/v1/agents/:id/health?windowDays=7` summarizes an agent's runs over the last 1 to 30 days (at
most its 1,000 latest): `lastSeenAt`, `runs`, `succeeded`, `failed`, `running`, `noEndReported`,
`failureRate` (failed as a share of runs that reported an end, 0 to 1, or `null`), `failuresByKind`,
`durationMs.median` and `durationMs.p95` (nearest rank, over runs that ended), tool and model call counts,
`retries`, `runaway`, tokens and cost.

## Cost

Two numbers, always kept apart:

- **Reported**: a `costMicros` the agent sent with an event. Used as it is.
- **Estimated**: for an event with token counts and no `costMicros`, tokens multiplied by a list price.
  An estimate is **not billing data**. Your provider's invoice is the record of what you were charged;
  discounts, batch and cache pricing, taxes and later price changes are not in an estimate.

Where the price comes from, in this order:

1. **Your organization's own price** for exactly that model id (`settings.modelPrices`). This is how to
   price other providers, fine-tunes, or a model served through a cloud partner.
2. **The built-in table**, used only when the event names no provider or names `anthropic`. It holds
   Anthropic first-party API list prices as read on **3 November 2026**, per million tokens (input /
   output, USD):

   | Model | Input | Output |
   |---|---|---|
   | `claude-fable-5-2` | 8 | 40 |
   | `claude-fable-5-1`, `claude-fable-5` | 10 | 50 |
   | `claude-opus-5-5` | 4 | 20 |
   | `claude-opus-5`, `claude-opus-4-8`, `claude-opus-4-7`, `claude-opus-4-6` | 5 | 25 |
   | `claude-sonnet-5-5`, `claude-sonnet-5` | 2 | 10 |
   | `claude-sonnet-4-6` | 3 | 15 |
   | `claude-haiku-5-5` | 0.10 | 0.50 |
   | `claude-haiku-4-5` | 1 | 5 |

   A dated snapshot id of a listed model (the id followed by `-` and eight digits) uses the listed price.
   The table has no cached-token, batch or long-context prices.
3. **Otherwise there is no estimate.** The tokens are counted, the cost is left empty, and the call is
   counted in `unpricedModelCalls`. No price is guessed for a model that is not listed.

The table lives in `packages/contracts/src/pricing.ts` with its date and source. Every answer that shows
an estimate carries the table's `asOf`.

### Daily rollups

`organizations/{orgId}/costDaily/{yyyy-mm-dd}_{agentId}` holds what one agent reported on one day: model
calls, tokens and both kinds of cost in total and per model, and how many runs started, succeeded and
failed. It is updated once per batch. The day is the day in the **organization's time zone** on which the
server received the events (UTC when the organization has none). One document holds at most 50 models;
anything beyond that is added under `(other)`, so totals stay right. Cost reported on an event without a
model is under `(none)`.

`GET /api/v1/costs?from=2026-12-01&to=2026-12-28&groupBy=day|agent|model&agentId=` reads them. `from` and
`to` are days in the organization's time zone, both included, at most 92 days apart; the default is the
current month so far.

```json
{
  "from": "2026-12-01",
  "to": "2026-12-28",
  "timezone": "UTC",
  "groupBy": "model",
  "agentId": null,
  "groups": [
    {
      "key": "claude-opus-5-5",
      "label": "claude-opus-5-5",
      "day": null,
      "agentId": null,
      "agentName": null,
      "model": "claude-opus-5-5",
      "provider": "anthropic",
      "priceSource": "public_table",
      "runs": null,
      "modelCalls": 3,
      "modelFailures": 1,
      "inputTokens": 101000,
      "outputTokens": 10000,
      "cachedInputTokens": 0,
      "reportedCostMicros": 12345,
      "estimatedCostMicros": 600000,
      "unpricedModelCalls": 0,
      "totalCostMicros": 612345
    }
  ],
  "totals": { "…": "the same numbers, plus runsStarted, runsSucceeded, runsFailed" },
  "basis": { "reported": "…", "estimated": "… not billing data …" },
  "prices": { "asOf": "2026-11-03", "currency": "USD", "unit": "USD per million tokens", "source": "…", "note": "…", "models": {}, "organization": {} },
  "budget": {
    "month": "2026-12",
    "configured": true,
    "monthlyMicros": 50000000,
    "perAgentMonthlyMicros": null,
    "spentMicros": 624745,
    "reportedMicros": 12745,
    "estimatedMicros": 612000,
    "remainingMicros": 49375255,
    "percent": 1,
    "thresholds": [50, 80, 100],
    "thresholdsReached": [],
    "agents": [{ "agentId": "agt_…", "spentMicros": 624745, "percent": null, "thresholdsReached": [] }],
    "enforcement": "alert_only"
  },
  "historyDays": 365,
  "truncated": false,
  "evidence": "agent_reported"
}
```

Grouped by `day` or `agent`, each group has `runs: { runsStarted, runsSucceeded, runsFailed }`; grouped by
`model` it is `null`, because a run is not attributed to one model. `priceSource` on a model group says
which price an estimate for it would use today (`organization`, `public_table`, or `null` for none).

## Settings

An owner or an admin sets these with `PATCH /api/v1/org` (the `org.update` permission). Each replaces
what was stored; `null` removes it. Every change is recorded in the activity log.

```json
{
  "costBudget": { "monthlyMicros": 50000000, "perAgentMonthlyMicros": 10000000 },
  "executionLimits": { "maxToolCalls": 200, "maxDurationMs": 600000, "maxCostMicros": 5000000 },
  "modelPrices": {
    "gpt-5": { "inputUsdPerMTok": 1.25, "outputUsdPerMTok": 10, "cachedInputUsdPerMTok": 0.125 }
  }
}
```

| Setting | Bounds |
|---|---|
| `costBudget.monthlyMicros` | 1 to 10,000,000,000,000 (ten million dollars). Required when a budget is set |
| `costBudget.perAgentMonthlyMicros` | Optional. The same budget applied to each agent. Not larger than the monthly budget |
| `executionLimits.maxToolCalls` | 1 to 100,000 |
| `executionLimits.maxDurationMs` | 1,000 to 604,800,000 (one second to seven days) |
| `executionLimits.maxCostMicros` | 1 to 1,000,000,000,000 |
| `modelPrices` | At most 100 models. Prices are US dollars per million tokens, 0 to 10,000. Model ids are stored in lower case |

Amounts are millionths of a US dollar: `50000000` is $50.00. A price change applies to events received
after it; earlier estimates are not recalculated.

## Alerts

Both kinds open an **incident** and notify the members who work incidents (owner, admin, operator) in the
app and by email, through the same path as every other alert. Both say in their text that nothing was
stopped.

**Cost budget** (`cost_budget`). When a month's reported plus estimated cost reaches **50, 80 and 100
percent** of the organization's budget, one incident is opened per threshold. With
`perAgentMonthlyMicros`, the same happens for each agent against its own budget. The month is the calendar
month in the organization's time zone.

- One incident and one email per threshold, budget and month. Further spending at the same level sends
  nothing.
- Reaching several thresholds in one step (straight to 100 percent) is one alert, for the highest.
- Changing the budget amount starts the thresholds again for the new amount.
- An agent over budget keeps running and its reports keep being accepted.

**Runaway run** (`runaway_execution`). When a run goes past `maxToolCalls`, `maxDurationMs` or
`maxCostMicros`, the run is flagged `runaway` and one incident is opened for the agent. For a run that is
still going, the duration is how long the server has been receiving its events. The check happens when
events arrive: a run that goes silent is not flagged for duration until its next event.

- One incident per agent. While it is open, further runaway runs of the same agent raise its count and
  send no more email. The incident names the latest run.
- Nothing is stopped. To stop a run, set limits in the SDK so the agent stops itself, or suspend the
  agent (which stops gateway access, not an agent that only reports).

## Retention and deletion

Executions and daily rollups are agent-reported telemetry and follow the plan's history period, like
reported events: an execution is removed once nothing has been received for it for that long, a rollup
once its day is that old. Deleting the organization removes all of them.

## Security rules

Members can read their own organization's `executions` and `costDaily` documents directly. Nobody can
write them from a browser, and the month's cost counter (which holds budget state) is server only.

## Limits

- Tested on the local emulators only. The composite indexes are declared in `firestore.indexes.json` and
  checked by `node scripts/check-indexes.mjs`, and have not been exercised against a deployed database.
- Everything here is what agents report. It is not evidence that anything ran, and it is not billing data.
- The built-in price table is a dated copy. It is not updated automatically.
- Alerts for budgets and runaway runs are sent by the request that crossed the line. If that process dies
  between storing the events and sending, the incident exists and shows in the app, and the email is not
  retried.
- A budget alert is evaluated when a batch with a cost arrives. Changing a budget does not alert by
  itself; the next such batch does.
- A reported cost of zero is shown as cost basis `none` on the execution.
- Events are counted on the day and month the server received them, not when the agent says they
  happened. Changing the organization's time zone mid-month moves the boundaries from then on.
- Health reads at most 1,000 runs and the timeline at most 500 events.
