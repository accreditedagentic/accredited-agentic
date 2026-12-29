# Alerting configuration

When an agent reports activity that matters, or a gateway request needs a decision, people are told. The
full description of how a report becomes an alert is in docs/ALERTS.md. This page is the
short version and what to configure.

## What raises an alert

| Source | Trigger | Where it appears |
|---|---|---|
| Gateway | A request is held for approval | **Approvals**, in-app notification, email to members who can decide |
| Gateway | Blocked attempts, a failed execution, an outcome the tool did not confirm, or an integrity check that failed | **Incidents** |
| Reported activity (`observe`) | A deterministic rule flags the report (outside policy, would need approval, reported failure, large amount, sensitive action, unrecognized activity), and the decision table in ALERTS.md says to alert | **Incidents**, labelled "Reported by the agent"; in-app notification; email |
| Reported cost and tokens | A month's reported plus estimated cost reaches 50, 80 or 100 percent of the budget an owner or admin set ([Executions and costs](EXECUTIONS-AND-COSTS.md)) | **Incidents** (`cost_budget`); in-app notification; email. Once per threshold per month |
| Reported runs | A run goes past a per-run limit an owner or admin set (tool calls, duration, cost) | **Incidents** (`runaway_execution`), one per agent while open; in-app notification; email |

An alert from reported activity never blocks or undoes anything. It tells a person.

Repeats of the same thing from the same agent raise the incident's count and send no further email until
the incident is resolved and it happens again.

## Per person

**Settings → Notifications**, or `PATCH /api/v1/me/preferences`:

```json
{ "emailApprovals": true, "emailIncidents": true }
```

In-app notifications cannot be turned off. Incident alerts go to members who can manage incidents (owner,
admin, operator); approval alerts go to members who can decide (owner, approver).

## Per deployment

Set by the operator. See [Environment configuration](ENVIRONMENT.md) and
DEPLOYMENT.md.

| Setting | Default | Meaning |
|---|---|---|
| `AA_REVIEW_ENABLED` | `true` | `false` turns off the review of reported activity |
| `AA_REVIEW_LARGE_AMOUNT_MINOR` | `100000` | The "large amount" threshold ($1,000) |
| `AA_MAIL_PROVIDER` | `local` | `local` stores mail without sending; `resend` sends through Resend; `http` posts JSON to `AA_MAIL_ENDPOINT` |
| `AA_MAIL_API_KEY`, `AA_MAIL_FROM` | unset | Needed for `resend` |
| `AA_MAIL_ORG_HOURLY_CAP` | `30` | Alert emails per organization per hour. Past it they are recorded as suppressed; the in-app notification is still written |
| `AA_MAIL_TIMEOUT_MS`, `AA_MAIL_MAX_RETRIES` | `10000`, `2` | Per message to the provider |
| `AA_ANTHROPIC_API_KEY` | unset | Makes the [AI reviewer](AI-REVIEWER.md) available. Each organization must also turn it on |

With the default `local` provider **no email leaves the machine**. Locally, read what would have been
sent at `http://127.0.0.1:8791/api/v1/dev/inbox`.

## Try it

samples/observe-only reports a $9,000 refund from an agent whose policy
stops at $5,000. On the local stack an incident "Reported by the agent" opens within a few seconds at
`http://127.0.0.1:5183/dashboard/incidents`.

## Limits

- Email through Resend has only been exercised against a stubbed response.
- Each incident records what happened when people were told: how many in-app notifications, and how
  many emails were sent, failed, uncertain or suppressed by the hourly cap.
- There are no webhooks, Slack or pager integrations.
- An agent that does not report an action raises no alert for it.
