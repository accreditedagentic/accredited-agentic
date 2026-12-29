# Agent registration

An agent is a record in your organization that a key, a policy and tool connections hang from. **A person
registers it.** The SDK cannot: an agent key can only act as the agent it already belongs to.

Registration is self-registration. Nothing about the agent is checked. Its record says
`verification: "self_registered"` and no seal or badge is issued.

## In the dashboard

A new organization can use the **Get started** page (`/dashboard/get-started`), which registers a first agent
and issues its key in one step. For any later agent, or to choose the fields yourself:

1. **Agents** → **Register agent**.
2. Fill in:

   | Field | Notes |
   |---|---|
   | Agent name | Up to 60 characters |
   | Purpose | What it does and for whom, up to 300. The AI reviewer, when enabled, reads this |
   | Provider, Model version | Free text, for your records |
   | Environment | `Sandbox` or `Live`. A key works only for agents in its own environment |
   | Integration mode | `Enforced (through the gateway)` or `Observe (reports only)`. See below |
   | Connector | A tool from the catalog, or none. Today only sandbox tools are available |
   | Automatic refund limit ($) | Shown for a tool with money actions. Sets the starter policy's automatic limit |

3. **Register agent**. The agent gets a reference such as `AA-10485`.
4. **Issue a sandbox key** in the same dialog, and copy it. It is shown once.

Roles that can register: owner and admin (`agents.manage`). The member's email must be verified.

## Through the member API

Authenticate as a person: `Authorization: Bearer <Firebase ID token>` and `X-AA-Org: <organization id>`
(see [Authentication](AUTHENTICATION.md)).

```http
POST /api/v1/agents
{ "name": "Collections", "purpose": "Reads invoices and issues small refunds.",
  "provider": "Acme", "modelVersion": "model-2026-10",
  "environment": "sandbox", "integrationMode": "enforced",
  "toolKey": "sandbox_billing", "autoLimitMinor": 25000 }
```

```json
{ "id": "agt_…", "ref": "AA-10485", "policyId": "pol_…" }
```

Optional fields: `policyId` (attach an existing policy instead of a starter one) and `permissions`
(action names; defaults to all of the connector's actions).

samples/local-admin.mjs does exactly this against the local stack, then
publishes a policy and issues a key. Every sample that needs its own agent uses it.

## Enforced or observe

| | Enforced | Observe |
|---|---|---|
| The agent calls | `authorize` then `execute`, or MCP tools on the gateway | Its own tools, then `observe` |
| Who holds the tool credential | The gateway | The agent |
| Can a request be refused or held | Yes | **No. Nothing is prevented** |
| Evidence label | `gateway_confirmed` | `agent_reported` |
| `authorize` for this connection | Policy decision | `DENY / OBSERVE_ONLY` |

The mode is a property of each connection (agent and tool). An enforced agent can also call `observe` for
things it does elsewhere; those entries are still `agent_reported`.

Enforced mode is only as strong as your credential handling: if the agent also holds a credential for the
tool, it can go around the gateway.

## What registration creates

- The agent record, status `active`.
- With a connector: a connection in the chosen mode, scoped to the connector's actions.
- With a connector and no `policyId`: a starter policy, already published. It is written for
  `sandbox_billing`. For another tool, [publish your own](POLICIES.md) before sending requests, or they
  are refused with `NO_MATCHING_RULE`.
- `agent.registered` and `connection.created` events.

## Afterwards

| Task | Dashboard | Member API |
|---|---|---|
| Issue, rotate or revoke a key | Agent page → **Credentials**, or **Developers** | [Authentication](AUTHENTICATION.md) |
| Assign a different policy | Agent page → **Policy** | `PATCH /agents/:id` `{ "policyId": "pol_…" }` |
| Connect another tool | **Integrations** | `POST /connections` `{ agentId, toolKey, mode, scopes }` |
| Disconnect a tool | Connection page | `POST /connections/:id/disconnect` `{ reason }` |
| Suspend | Agent page → **Suspend agent** | `POST /agents/:id/suspend` `{ reason }` |
| Resume | Agent page → **Resume agent** | `POST /agents/:id/resume` `{ reason }` |

**Suspension** makes every later request from the agent `DENY / AGENT_SUSPENDED` and cancels its pending
approvals and queued work. Cancelled work is not replayed on resume. It does not stop the agent's own
process and does not reach tools the agent calls directly. Owners can also suspend the whole organization
(`POST /org/suspend`).

## Agent lifecycle

| State | How it gets there | What the agent's key can do |
|---|---|---|
| Registered, `active`, no key | Registration | Nothing: there is no key yet |
| `active` with a key | A person issues a key | Report events; `authorize` and `execute` on its enforced connections |
| Key revoked, rotated away or expired | A person revokes or rotates it, or its expiry passes | That key gets `401`. The agent record is unchanged; a new key restores it |
| `suspended` | A person suspends the agent, or an owner suspends the organization | Every gateway request gets `DENY / AGENT_SUSPENDED` (or `ORG_SUSPENDED`). Pending approvals and queued work are cancelled |
| `active` again | **Resume agent** | As before. Cancelled work is not replayed |

An agent has two statuses, `active` and `suspended`. There is no separate "deleted" or "archived" state
for one agent: to retire an agent, revoke its keys and suspend it. Its events stay until retention removes
them. Deleting the whole organization removes its agents; see [Account and data](ACCOUNT-AND-DATA.md).

The SDK takes no part in any of this. It holds a key and finds out about a change from the next answer.

## Plan limits

| Plan | Agents | Policies |
|---|---|---|
| Observe (free) | 2 | 3 |
| Protect | 10 | 25 |
| Govern | 50 | Unlimited |

Past the limit, registration answers `402 PLAN_LIMIT`. Managed enforcement in the **live** environment
needs Protect or above; sandbox enforcement is available on every plan. Plans and prices are launch
assumptions (plans.ts).
