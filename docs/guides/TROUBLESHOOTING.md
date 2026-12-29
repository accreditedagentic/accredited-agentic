# Troubleshooting

Find the symptom, then the fix. Every code here is explained in the [error reference](ERROR-REFERENCE.md).
Every API error has a `correlationId`: quote it when asking for help.

## Installing

| Symptom | Cause | Fix |
|---|---|---|
| `npm install @accreditedagentic/sdk` fails with 404 | A private registry or mirror is configured that does not carry it | `npm install @accreditedagentic/sdk --registry https://registry.npmjs.org`, or install the tarball the site serves: `npm install https://accreditedagentic.web.app/sdk/accreditedagentic-sdk-0.2.0.tgz` |
| `pip install accredited-agentic` finds nothing | Not published | Build the wheel (`python3 -m build packages/sdk-python`) and install the `.whl` file |
| `Cannot find module '…/packages/sdk-typescript/src/index.ts'`, or `Unknown file extension ".ts"` | Running a sample inside the repository, where `@accreditedagentic/sdk` resolves to TypeScript source | Run it from a project that installed the tarball. See [samples/README.md](../../samples/README.md) |
| `npm pack` produced a tarball that does not import | Inside the workspace the manifest points at `./src` | Use `npm run sdk:pack` |
| TypeScript: `Cannot find name 'fetch'` | No DOM lib and no Node types | Add `@types/node`, or `"lib": ["DOM"]` |
| TypeScript: cannot find the declarations for `@accreditedagentic/sdk` | `moduleResolution` is `node` (the old one) | Use `NodeNext`, `Node16` or `Bundler` |
| `python -m build` fails on `license` | setuptools older than 77 | `python3 -m pip install --upgrade build setuptools` |
| `npm install` of the tarball warns `EBADENGINE`, or `fetch is not defined` at run time | Node older than 20 | Use Node 20 or later |
| `pip install` of the wheel says it requires a different Python | Python older than 3.9 | Use Python 3.9 or later |

## SDK versions

| Symptom | Cause | Fix |
|---|---|---|
| `init()` with no arguments fails although `AA_API_KEY` is set, or `aa.wrap` is not a function | An SDK build from before zero-argument `init` and `wrap` were added to 0.2.0 | Rebuild the tarball or wheel from the current repository and reinstall. Check `VERSION` (TypeScript) or `__version__` (Python) |
| Not sure which SDK works with which server | There is one API version, `v1`. SDK 0.2.x speaks it; both SDKs export `API_VERSION` | Nothing to configure. There is no version negotiation. See the compatibility sections of the [TypeScript](../../packages/sdk-typescript/README.md#compatibility) and [Python](../../packages/sdk-python/README.md#compatibility) references |
| Code written for 0.1.0 behaves differently | 0.2.0 changed some defaults | [Migration 0.1.0 → 0.2.0](MIGRATION-0.1-TO-0.2.md) |

## Starting the local stack

| Symptom | Cause | Fix |
|---|---|---|
| `npm run dev` stops at the emulators | Java missing or too old | Install a current Java. This was run with OpenJDK 21; the root README states 17 or later |
| A port is in use | Another stack or emulator is running | Stop it. Ports: 5183, 8791, 8792, 8793, 9129, 8280, 9229, 4020 |
| `.runtime/sandbox.json` is missing or has no keys | The workspace already existed, so the seed did not issue keys again (keys are shown once) | `npm run seed:reset`, or issue a key in the dashboard |
| A test command prints "Waiting for another emulator run" | One emulator-backed run at a time on a machine | Wait |

## `init` throws `CONFIG`

| Message is about | Fix |
|---|---|
| `baseUrl` and `apiKey` | No key was found. Pass `apiKey`, or set `AA_API_KEY` in the shell that starts the agent (`echo $AA_API_KEY`). The address defaults to the hosted service, so this message is almost always about the key. An option passed as an empty string is refused too: it does not fall back to the environment |
| Plain `http://` | Use `https://`. `http://` is accepted only for `localhost`, `*.localhost`, `127.x.x.x` and `[::1]`. For a private network you trust, `allowInsecureHttp: true` (Python: `allow_insecure_http=True`) |
| The URL | It must be absolute, with no user name, password, query or fragment |
| The key | Printable characters with no spaces: a line break was probably pasted with it |
| A number | `timeoutMs`, `maxRetries` and the batch options are whole numbers |

## Connecting

| Symptom | Cause | Fix |
|---|---|---|
| `NETWORK` (status 0) | Nothing answered at `baseUrl`: the address is wrong, the local stack is stopped, or the machine has no route out (offline, DNS, a firewall or a proxy the SDK is not using) | Local: is the stack running, and is it the right port (8791 for the API, not 5183 or 8792)? Hosted: can the machine reach `https://accreditedagentic.web.app/api/v1/health`? The Python SDK ignores proxy variables unless `trust_env=True`; Node's `fetch` uses a proxy only if the process opts in |
| `TIMEOUT` | No answer within `timeoutMs` (10 s) | The service is slow or unreachable. The SDK retried already (3 times by default). Queued events stay queued for the next flush; an enforced call throws and nothing runs |
| `INVALID_RESPONSE` | Something other than the API answered with 2xx | `baseUrl` points at the dashboard, a proxy or a login page |
| `REDIRECT` | The address redirects | Use the final `https://` address |
| `NOT_FOUND` on every call | `baseUrl` has an extra path | Give the origin, with or without `/api/v1`, and nothing else |

## Keys

Every `401` has the SDK category `authentication` and is not retried: the same key gets the same answer.

| Symptom | Cause | Fix |
|---|---|---|
| The local stack answers `401` to a key from the hosted dashboard, or the reverse | `AA_BASE_URL` and the key belong to different deployments. With `AA_BASE_URL` unset the SDK uses the hosted service | Unset `AA_BASE_URL` for a hosted key; set it to `http://127.0.0.1:8791` for a local key |
| `CONFIG`, "apiKey contains a space or a control character" | A line break or quote was pasted with the key | Copy it again; check with `printf %s "$AA_API_KEY" \| wc -c` (a key is 50 or 51 characters) |
| `401 UNAUTHENTICATED`, "Unknown API key" | Mistyped, truncated, or from another deployment (a local key against the hosted API, or the emulators were reset) | Copy it again, or issue a new one |
| `401 UNAUTHENTICATED`, "has been revoked" | Revoked or rotated | A person issues a new key |
| `401 CREDENTIAL_EXPIRED` | Past its expiry | A person rotates it |
| `403 SCOPE_VIOLATION` on `authorize` | A developer key | Use an agent key |
| `VALIDATION_FAILED` "That agent runs in the … environment" when issuing | Sandbox key for a live agent or the reverse | Match the environment |

More: [Authentication](AUTHENTICATION.md).

## Requests

| Symptom | Cause | Fix |
|---|---|---|
| `400 VALIDATION_FAILED` | A field is the wrong shape; `details` names it | `amountMinor` is whole cents (4500, not 45.00); `currency` is capitals; send both or neither; `requestId` is letters, digits, `. _ : -` |
| `409 IDEMPOTENCY_CONFLICT` | A `requestId` reused with different content | New action, new `requestId` |
| `replayed: true` and an old answer | The same `requestId` and content as before | Intended: that is how a retry is made safe. Use a new id for a new action |
| `execute` returns without running anything | The request is not `AUTHORIZED` (denied, pending, already run). `execute` then returns the current state; it does not throw | Check the returned `status`. After an approval the gateway runs it; do not call `execute` |
| `DENY / NO_MATCHING_RULE` right after registering | The starter policy is written for `sandbox_billing` and the agent uses another tool | Publish a policy for that tool. See [Policy configuration](POLICIES.md) |
| `DENY / NO_POLICY` | No published policy, or only a draft | **Publish…** |
| `DENY / MONEY_RULE_MISSING` | The matching rule has no `money` | Add limits to the rule. A wildcard allow does not cover money |
| `DENY / AMOUNT_REQUIRED` | A money action without `amountMinor` and `currency` | Send both |
| `DENY / CAP_EXCEEDED` on something that worked earlier | The cumulative cap for the window is used. Requests waiting for approval count | Decide the pending approvals, wait for the window, or locally `npm run seed:reset` |
| `DENY / OBSERVE_ONLY` | The agent's connection is in observe mode | Register or reconnect it as enforced |
| `DENY / CONNECTION_INACTIVE` | The tool was disconnected, or never connected | Connect it (**Integrations**) |
| `DENY / AGENT_SUSPENDED` or `ORG_SUSPENDED` | A person suspended it | **Resume agent** |
| `waitForOutcome` returns `PENDING_APPROVAL` | Its timeout passed and nobody decided | Call it again, or raise `timeoutMs`. It never invents an outcome |
| An approved request shows `CANCELLED` | The key was revoked, the policy changed, or the agent was suspended before dispatch | Send a new request |
| Status `UNKNOWN` after `execute` | The tool did not confirm | **Do not retry with a new `requestId`.** Keep the `id` and check `getStatus` later; the gateway reconciles |
| `429 RATE_LIMITED` | More than the per-minute limit for the key (1,200 a minute by default, API and MCP gateway together) | The SDK waits for `Retry-After` (up to 10 s by default) and retries. Spread the load. Details: [API.md](../API.md#rate-limits) |

## Agents not appearing

| Symptom | Cause | Fix |
|---|---|---|
| The agent you registered is not under **Agents** | You are looking at another deployment (hosted and local are separate), or at another organization you belong to | Check the address bar and the organization name |
| **Register agent** is missing | Your role cannot register agents (owner and admin can) | Ask an owner |
| Registering answers `402 PLAN_LIMIT` | The free plan holds 2 agents | Use an existing agent, or change plan |
| An agent that is sending events shows no recent activity | The events were sent with another agent's key, or to another deployment | Each key belongs to one agent. Issue a key on this agent's page |
| You expected the SDK to create the agent | It cannot. A person registers an agent | [Agent registration](AGENT-REGISTRATION.md) |

## Monitoring events

Check in this order: did `flush()` report `accepted` of at least 1; which address did the SDK send to; which
agent does the key belong to.

| Symptom | Cause | Fix |
|---|---|---|
| Events never appear | The process exited before a flush | `await aa.close()` (Python: `aa.close()`, or `with init(...) as aa:`) before exit |
| `flush()` reports `accepted` but **Activity** is empty | The events went to another deployment: `AA_BASE_URL` is unset (hosted) while you look at the local dashboard, or the reverse | Set or unset `AA_BASE_URL` to match the dashboard you are looking at |
| `flush()` reports `duplicates` and nothing new | The same `eventId` was sent before | Intended. Leave `eventId` out, or use a new one for a new event |
| A wrapped function runs but reports nothing about its arguments | `wrap` never sends arguments on its own, or `describe` threw (the call still runs and is reported without details; the error goes to `onError`) | Return the fields you want from `describe` |
| Old events are gone | The free plan keeps agent-reported events for 7 days | [Account and data](ACCOUNT-AND-DATA.md#retention) |
| `flush()` reports `dropped` | The queue overflowed, or the server refused a batch for good | Handle `onError`; flush more often |
| `429 QUOTA_EXCEEDED` on `flush` | The plan's monthly events are used (10,000 on the free plan). This is not a rate limit: it has no `Retry-After` and is not retried | Telemetry pauses until the month ends or the plan changes; the batch is dropped. Enforcement continues. **Settings** shows the usage |
| A parameter is missing from the stored event | Its key looked secret, or it is not an evidence field for that action | Intended. See [Activity and logging](ACTIVITY-AND-LOGGING.md) |
| No incident for a reported problem | No rule flagged it, or it repeats an open incident (the count rises instead) | See docs/ALERTS.md |
| Incidents say "AI check: not run" | No Claude API key is configured, or the check failed or hit its daily limit | Expected without a key. See [AI reviewer](AI-REVIEWER.md) |
| No email arrives | `AA_MAIL_PROVIDER` is `local` | Locally read `http://127.0.0.1:8791/api/v1/dev/inbox` |

## MCP

| Symptom | Cause | Fix |
|---|---|---|
| `tools/list` returns only `aa.request_status` | The agent has no active **enforced** connection | Connect a tool in enforced mode |
| `No such tool for this agent` | The tool is not in this agent's connections or scopes | Use a name from `tools/list` |
| `401` on connect | Missing or wrong bearer | Pass the agent key in `requestInit.headers.authorization` |
| `isError: true` with `DENIED` | The policy refused it | The reason is in `structuredContent.reasonCode` |
| A retried call ran twice | No `requestId` in the arguments, so each call was a new request | Pass your own `requestId` |

More: [MCP gateway integration](MCP-GATEWAY.md).

## Dashboard

| Symptom | Cause | Fix |
|---|---|---|
| "Verify your email address first" | Unverified account | Follow the emailed link; locally **Verify now (emulator)** |
| A button is missing | Your role does not hold the permission | Ask an owner. Roles: [Security architecture](SECURITY-ARCHITECTURE.md#roles) |
| `402 PLAN_LIMIT` when registering | The free plan holds 2 agents and 3 policies | Remove one, or change plan |

## Common configuration mistakes

| Mistake | What happens | Instead |
|---|---|---|
| `AA_API_KEY` set in one terminal, the agent started in another | `CONFIG` | Export it in the shell (or the service definition) that starts the agent |
| A local key with `AA_BASE_URL` unset, or a hosted key with it set to `127.0.0.1` | `401`, "Unknown API key" | Key and address must come from the same deployment |
| `AA_BASE_URL` set to the dashboard path, the MCP address or a local port other than 8791 | `NOT_FOUND`, `INVALID_RESPONSE` or `NETWORK` | The origin only: `https://accreditedagentic.web.app` or `http://127.0.0.1:8791` |
| `http://` to a host that is not this machine | `CONFIG` | `https://`, or `allowInsecureHttp` on a private network you trust |
| The key in source, a `VITE_` variable or a browser bundle | Anyone who can read it can act as the agent | Environment or a secret manager, on a server |
| Expecting `wrap` or `observe` to block something | Nothing is blocked | Enforcement is `authorize` then `execute`, for tools connected to the gateway |
| Calling your own tool after `authorize` returned `ALLOW` | The policy was consulted, not enforced | Let the gateway run it with `execute` |
| Amounts as dollars (`45.00`) | `400 VALIDATION_FAILED`, or a wrong amount in a report | Whole minor units (`4500`) with `currency` |
| No `close()` before the process exits | Queued events are lost | `await aa.close()` / `aa.close()` |
| A new `requestId` for each retry of the same action | The action can run twice | Reuse the `requestId` when you retry |

## Still stuck

Collect: the SDK and its version (`VERSION` / `__version__`), the `code`, `status`, `category` and
`correlationId` of the error, the `id` of the request if there is one, and whether you are on the local
stack or a hosted address. Never include the key. Send it with the **Feedback** form in the dashboard (kind: bug, or integration for
a problem connecting an agent). Security problems go through [SECURITY.md](../../SECURITY.md), not the
public issue tracker.
