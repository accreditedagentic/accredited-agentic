# What is Accredited Agentic

Accredited Agentic is oversight infrastructure for AI agents. It sits outside the agent and does three
things: it records what an agent reports doing, it alerts a person when a report or a request matters, and,
for tools connected to its gateway, it decides whether an action may run before the tool is called.

It is a free developer alpha (version 0.2.0). Use test data only. Nothing in it has been independently
audited and no certification is held; see [Known limitations](../../KNOWN-LIMITATIONS.md).

## The problems it addresses

An agent that can call tools can issue a refund, send an email, change a record or export data. The people
responsible for it usually want four things that the agent's own code does not give them:

| Problem                                                                   | What the product offers                                                                                                                                                                        | Limit                                                                                                   |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Nobody outside the agent's process can see what it did                    | The agent reports each action through the SDK. Reports appear in one activity log per organization                                                                                             | The report is the agent's own account. It can be incomplete or wrong, and is labelled as agent reported |
| Nobody is told when something unusual happens                             | Rules check each report and each gateway request, open an incident and notify members. An optional AI check, off unless an organization turns it on, gives a second opinion on flagged reports | A rule can only flag what was reported. The AI check is advice and decides nothing                      |
| A limit written in the agent's prompt or code can be skipped by the agent | A policy evaluated on the server, with spending limits, caps and human approval, for actions sent through the gateway                                                                          | Only for tools connected to the gateway. Today those are sandbox tools with fictional data              |
| Stopping a misbehaving agent means finding and stopping its process       | A person suspends the agent in the dashboard; every later gateway request is refused                                                                                                           | It does not stop the agent's process or anything the agent does outside the gateway                     |

## How it works

```
 your agent ── SDK: wrap / observe ───────────► API ──► activity log ──► rules ──► incident, notification
 your agent ── SDK: authorize, then execute ──► API ──► policy ──► gateway ──► tool (sandbox only today)
 your agent ── MCP client ────────────────────► MCP gateway ──► the same policy ──► tool
 a person ──── dashboard ─────────────────────► register agents, issue keys, write policies, approve, suspend
```

1. A person creates an account and an organization, registers an agent and issues it an API key. The key
   belongs to that one agent.
2. The agent uses the [TypeScript](TYPESCRIPT-SDK.md) or [Python](PYTHON-SDK.md) SDK with that key.
3. **Monitoring.** `wrap` (or `observe`) reports actions after the fact. The server stores each report,
   checks it against rules, and may open an incident and notify people. Nothing is blocked.
4. **Enforcement.** For a tool connected to the gateway, the agent calls `authorize`. The server evaluates
   the published policy and answers `ALLOW`, `DENY` or `REQUIRE_APPROVAL`. The agent then calls `execute`
   and the gateway runs the tool with a credential the agent never holds. A held request waits for a
   person in **Approvals**. An agent that speaks MCP can use the [MCP gateway](MCP-GATEWAY.md) instead of
   the SDK.
5. People use the dashboard to read activity, decide approvals, handle incidents and suspend an agent.

The policy decision is made by a deterministic function: the same policy and request give the same
answer, and no model takes part in it.

## The parts

| Part                                          | What it is                                                                                                                                          | Guide                                                                  |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Agent registry                                | The agents of an organization, each with a reference, a status and its keys. Registration is self-registration; nothing about the agent is verified | [Agent registration](AGENT-REGISTRATION.md)                            |
| Monitoring                                    | Events the agent reports through `wrap` and `observe`, including tool calls                                                                         | [Activity and logging](ACTIVITY-AND-LOGGING.md)                        |
| Gateway                                       | The enforced path over HTTP (`authorize`, `execute`) and MCP                                                                                        | [MCP gateway integration](MCP-GATEWAY.md), [API](../API.md)            |
| Policies                                      | Rules per tool and action: allow, deny, money limits, caps, approval                                                                                | [Policy configuration](POLICIES.md)                                    |
| Approvals                                     | A person approves or denies a held request once, with a reason                                                                                      | [Getting started](GETTING-STARTED.md#11-view-results-in-the-dashboard) |
| Alerts                                        | Rules on reports and requests, incidents, in-app and email notification, and the optional AI check                                                  | [Alerting configuration](ALERTING.md), [AI reviewer](AI-REVIEWER.md)   |
| Emergency suspension                          | Suspend one agent or the whole organization                                                                                                         | [Agent registration](AGENT-REGISTRATION.md#agent-lifecycle)            |
| Activity log ("audit trail" in the interface) | Every event, labelled by where it came from. Append-only through the product; not tamper-evident                                                    | [Activity and logging](ACTIVITY-AND-LOGGING.md)                        |
| Account and data                              | Usage, retention, deletion, feedback                                                                                                                | [Account and data](ACCOUNT-AND-DATA.md)                                |

## Monitoring is not enforcement

The two modes are different, and the difference is the most important thing to understand.

|                                       | Monitoring (`wrap`, `observe`)                  | Enforcement (`authorize` then `execute`, or MCP through the gateway) |
| ------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------- |
| When the server hears about an action | After the agent did it, if the agent reports it | Before the tool is called                                            |
| Can it stop the action                | No                                              | Yes, for that request                                                |
| Who holds the tool's credential       | The agent                                       | The gateway                                                          |
| Works with                            | Any tool the agent uses                         | Tools connected to the gateway: sandbox tools only today             |
| Label in the activity log             | Agent reported                                  | Gateway confirmed                                                    |

## What it does not do

- It does not control anything an agent does outside the gateway. An agent that holds its own credential
  for a tool can call that tool directly, and the platform neither sees nor stops it.
- It does not connect to real tools yet. Only the bundled sandbox tools exist, with fictional invoices and
  customers. An organization cannot point the gateway at its own system.
- It does not verify that a report is true or complete.
- It does not inspect prompts, model outputs or model behaviour, and it does not detect prompt injection.
- It does not certify, accredit or endorse an agent. Registering an agent proves nothing about it, and no
  seal is issued.
- It is not an independent audit and its log is not tamper-proof. Someone with direct database access as
  the project owner could change records.
- It has no service-level commitment. The alpha may change, lose data or end.
- The SDK packages are not on npm or PyPI. They are installed from a tarball or wheel built from the
  repository.

The complete list is [Known limitations](../../KNOWN-LIMITATIONS.md). What is protected and what evidence
exists for it is in [Trust](../TRUST.md).

## Next

[Getting started](GETTING-STARTED.md): an account, a key and a first reported event in about five minutes,
then a policy, an allowed action, a refused one and an approval.
