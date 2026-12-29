# Python SDK reference

The reference is the package README, which ships inside the wheel's metadata:
**[packages/sdk-python/README.md](../../packages/sdk-python/README.md)**. It covers installation, every
`init` option, every method, `ActionState`, the error categories, retries and buffering, security
behaviour, the differences from the TypeScript SDK, and compatibility. This page is the map; it does not
repeat the reference.

| | |
|---|---|
| Package | `accredited-agentic` 0.2.0 (beta), imported as `accredited_agentic`. Not published to PyPI |
| Runtime | Python 3.9 or later. Standard library only. Synchronous and thread-safe. Typed |
| Server API | v1 |
| Changes | [packages/sdk-python/CHANGELOG.md](../../packages/sdk-python/CHANGELOG.md), [migration from 0.1.0](MIGRATION-0.1-TO-0.2.md) |

## The surface at a glance

```python
from accredited_agentic import init, AccreditedError

aa = init()  # AA_API_KEY; AA_BASE_URL or the hosted service. Or: init(base_url=..., api_key=...)

# Monitoring only
reported = aa.wrap(tool, action, fn, describe=describe, attempts=False)  # one event per call of fn
aa.observe(type="action.completed", tool=tool, action=action, resource_ref=resource_ref, summary=summary)
aa.flush()
aa.close()  # or: with init() as aa:

# Enforced path (tools connected to the gateway; sandbox tools only today)
state = aa.authorize(tool=tool, action=action, request_id=request_id, resource_id=resource_id,
                     amount_minor=amount_minor, currency=currency, reason=reason)
state = aa.execute(state.id)
state = aa.get_status(state.id)
state = aa.wait_for_outcome(state.id, timeout_ms=60_000, poll_ms=1000)
state.executed, state.uncertain, state.require_executed()
```

`wrap` is also a decorator, `@aa.wrap(tool, action, describe=...)`, and an `async def` function stays
`async`. Names are snake_case in Python (`request_id`, `reason_code`, `execution.receipt_id`) and camelCase
on the wire and in TypeScript.

## Topics

| Topic | In short | Full text |
|---|---|---|
| Installation | From the site (`pip install https://accreditedagentic.web.app/sdk/accredited_agentic-0.2.0-py3-none-any.whl`). Not on PyPI | [Install](../../packages/sdk-python/README.md#install) |
| Configuration | `init()` reads `AA_API_KEY` and `AA_BASE_URL`; the address defaults to the hosted service. Arguments passed to `init` win | [Configuration](../../packages/sdk-python/README.md#configuration), [Environment](ENVIRONMENT.md#1-your-agent) |
| Authentication | One agent key, sent as a bearer token. A `401` is category `authentication` and is not retried | [Authentication](AUTHENTICATION.md) |
| API reference | `wrap`, `observe`, `flush`, `close`, `authorize`, `execute`, `get_status`, `wait_for_outcome`, `ActionState`, `FlushResult` | [API reference](../../packages/sdk-python/README.md#api-reference) |
| Event schema | `type` is `action.attempted`, `action.completed`, `action.failed` or `custom`; optional `event_id`, `tool`, `action`, `resource_ref`, `summary`, `amount_minor`, `currency`, `params`, `occurred_at`, `cost_micros` | [Activity and logging](ACTIVITY-AND-LOGGING.md#what-the-sdk-sends) |
| Error handling | Every failure is an `AccreditedError` with a stable `category`, a `code` and `retryable`. A denial is an answer, not an error | [Errors](../../packages/sdk-python/README.md#errors), [Error reference](ERROR-REFERENCE.md) |
| Retry behaviour | Up to 3 retries with backoff for connection failures, timeouts, 5xx, `429 RATE_LIMITED` and unreadable answers, always with the same idempotency key. Enforced calls fail closed | [Retries and buffering](../../packages/sdk-python/README.md#retries-and-buffering) |
| Agent lifecycle | The SDK does not register, suspend or delete agents. A suspended agent gets `DENY / AGENT_SUSPENDED`; a revoked key gets `401` | [Agent registration](AGENT-REGISTRATION.md#agent-lifecycle) |
| Security | The key goes only to `base_url`, never into errors or `repr`; no redirects; no plain `http://` to other hosts; no proxy unless `trust_env=True`; parameters redacted by key name | [Security behaviour](../../packages/sdk-python/README.md#security-behaviour) |
| Version compatibility | SDK 0.2.x speaks server API v1, the only version. Python 3.9 or later | [Compatibility](../../packages/sdk-python/README.md#compatibility) |

## Where to look

| Question | Where |
|---|---|
| First run | [Getting started](GETTING-STARTED.md) |
| Runnable code | [samples/quickstart-python](../../samples/quickstart-python) and `packages/sdk-python/examples` |
| What a decision or reason code means | [Error reference](ERROR-REFERENCE.md) |
| An error you are seeing | [Troubleshooting](TROUBLESHOOTING.md) |
| Keys | [Authentication](AUTHENTICATION.md) |
| What is and is not enforced | [KNOWN-LIMITATIONS.md](../../KNOWN-LIMITATIONS.md) |

Not in the SDK: registering an agent, publishing a policy, issuing a key, approving a request, an MCP
helper, and an async client.
