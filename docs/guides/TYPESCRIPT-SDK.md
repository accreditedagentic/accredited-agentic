# TypeScript SDK reference

The reference is the package README, which ships inside the tarball:
**[packages/sdk-typescript/README.md](../../packages/sdk-typescript/README.md)**. It covers installation,
every `init` option, every method, `ActionState`, the error categories, retries and buffering, security
behaviour and compatibility. This page is the map; it does not repeat the reference.

| | |
|---|---|
| Package | `@aa/sdk` 0.2.0 (beta). Not published to npm; the published name is the owner's decision |
| Runtime | Node 20 or later. ES module and CommonJS. No dependencies |
| Server API | v1 |
| Changes | [packages/sdk-typescript/CHANGELOG.md](../../packages/sdk-typescript/CHANGELOG.md), [migration from 0.1.0](MIGRATION-0.1-TO-0.2.md) |

## The surface at a glance

```ts
import { init, isExecuted, isUncertain, requireExecuted, isAccreditedError, AccreditedError } from '@aa/sdk'

const aa = init() // AA_API_KEY; AA_BASE_URL or the hosted service. Or: init({ baseUrl, apiKey })

// Monitoring only
const reported = aa.wrap(tool, action, fn, { describe, attempts }) // one event per call of fn
aa.observe({ type: 'action.completed', tool, action, resourceRef, summary })
await aa.flush()
await aa.close()

// Enforced path (tools connected to the gateway; sandbox tools only today)
const state = await aa.authorize({ tool, action, requestId, resourceId, amountMinor, currency, reason })
await aa.execute(state.id)
await aa.getStatus(state.id)
await aa.waitForOutcome(state.id, { timeoutMs, pollMs })
```

## Topics

| Topic | In short | Full text |
|---|---|---|
| Installation | From the site (`npm install https://accreditedagentic.web.app/sdk/aa-sdk-0.2.0.tgz`). Not on npm | [Install](../../packages/sdk-typescript/README.md#install) |
| Configuration | `init()` reads `AA_API_KEY` and `AA_BASE_URL`; the address defaults to the hosted service. Options passed to `init` win | [Configuration](../../packages/sdk-typescript/README.md#configuration), [Environment](ENVIRONMENT.md#1-your-agent) |
| Authentication | One agent key, sent as a bearer token. A `401` is category `authentication` and is not retried | [Authentication](AUTHENTICATION.md) |
| API reference | `wrap`, `observe`, `flush`, `close`, `authorize`, `execute`, `getStatus`, `waitForOutcome`, `ActionState`, the outcome helpers | [API reference](../../packages/sdk-typescript/README.md#api-reference) |
| Event schema | `type` is `action.attempted`, `action.completed`, `action.failed` or `custom`; optional `eventId`, `tool`, `action`, `resourceRef`, `summary`, `amountMinor`, `currency`, `params`, `occurredAt`, `costMicros` | [API reference](../../packages/sdk-typescript/README.md#api-reference), [Activity and logging](ACTIVITY-AND-LOGGING.md#what-the-sdk-sends) |
| Error handling | Every failure is an `AccreditedError` with a stable `category`, a `code` and `retryable`. A denial is an answer, not an error | [Errors](../../packages/sdk-typescript/README.md#errors), [Error reference](ERROR-REFERENCE.md) |
| Retry behaviour | Up to 3 retries with backoff for connection failures, timeouts, 5xx, `429 RATE_LIMITED` and unreadable answers, always with the same idempotency key. Enforced calls fail closed | [Retries and buffering](../../packages/sdk-typescript/README.md#retries-and-buffering) |
| Agent lifecycle | The SDK does not register, suspend or delete agents. A suspended agent gets `DENY / AGENT_SUSPENDED`; a revoked key gets `401` | [Agent registration](AGENT-REGISTRATION.md#agent-lifecycle) |
| Security | The key goes only to `baseUrl`, never into errors; no redirects; no plain `http://` to other hosts; parameters redacted by key name | [Security behaviour](../../packages/sdk-typescript/README.md#security-behaviour) |
| Version compatibility | SDK 0.2.x speaks server API v1, the only version. Node 20 or later; 20 and 22 tested | [Compatibility](../../packages/sdk-typescript/README.md#compatibility) |

## Where to look

| Question | Where |
|---|---|
| First run | [Getting started](GETTING-STARTED.md) |
| Runnable code | [samples/quickstart-node](../../samples/quickstart-node) (`quickstart.mjs`, `quickstart.ts`) and the other [samples](../../samples/README.md) |
| What a decision or reason code means | [Error reference](ERROR-REFERENCE.md) |
| An error you are seeing | [Troubleshooting](TROUBLESHOOTING.md) |
| Keys | [Authentication](AUTHENTICATION.md) |
| MCP instead of the SDK | [MCP gateway integration](MCP-GATEWAY.md) |
| What is and is not enforced | [KNOWN-LIMITATIONS.md](../../KNOWN-LIMITATIONS.md) |

Not in the SDK: registering an agent, publishing a policy, issuing a key, approving a request, and an MCP
helper. A person does the first four; a standard MCP client does the last.
