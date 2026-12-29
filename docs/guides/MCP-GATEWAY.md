# MCP gateway integration

The gateway is an MCP server over Streamable HTTP. An MCP-capable agent connects to it with a standard MCP
client and its agent key, and calls tools. Every call is authorized against the agent's published policy
before the gateway runs it with a tool credential the agent never sees.

There is no MCP helper in the Accredited Agentic SDK and none is needed: the gateway speaks MCP.

| | Address |
|---|---|
| Local stack | `http://127.0.0.1:8792/mcp` |
| Hosted alpha | `https://accreditedagentic.web.app/mcp` |

Authentication: `Authorization: Bearer <agent key>`. A developer key or a person's token is refused.

## Connect

```js
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const mcp = new Client({ name: 'my-agent', version: '1.0.0' })
await mcp.connect(
  new StreamableHTTPClientTransport(new URL(process.env.AA_GATEWAY_URL), {
    requestInit: { headers: { authorization: `Bearer ${process.env.AA_API_KEY}` } },
  }),
)
const { tools } = await mcp.listTools()
const result = await mcp.callTool({
  name: 'invoice.refund',
  arguments: { resourceId: 'inv_2084', amountMinor: 4500, currency: 'USD', requestId: 'refund-inv_2084-1' },
})
```

The complete, runnable version is samples/mcp-agent. It uses
`@modelcontextprotocol/sdk` 1.32.3, the version the gateway itself is built on.

## What the agent sees

`tools/list` returns:

- one tool per action of the agent's **active, enforced** connections, limited to each connection's
  scopes. The tool name is the action name (`invoice.read`, `invoice.refund`, …);
- `aa.request_status`, which returns the current state of a request by `id`.

An agent in observe mode, or with no connections, sees only `aa.request_status`. A tool that belongs to
another agent or organization does not exist for this one: calling it returns
`No such tool for this agent`.

Arguments:

| Argument | For | Notes |
|---|---|---|
| `resourceId` | Read, write and money actions | The record to act on |
| `amountMinor`, `currency` | Money actions (required) | Whole minor units; ISO 4217 capitals |
| `reason`, `recipient` | Money actions | Optional |
| `requestId` | All | Your idempotency key. Reuse it when you retry the same call |

## Results

Every result carries the full request state in `structuredContent` (the same shape as the SDK's
`ActionState`) and a sentence in `content[0].text`.

| Outcome | `isError` | `structuredContent.status` | Text |
|---|---|---|---|
| Ran | `false` | `EXECUTED` | `Executed. Receipt rcpt_….` |
| Held for a person | `false` | `PENDING_APPROVAL` | `Held for approval (…). Nothing has been executed. Check aa.request_status with id …` |
| In progress | `false` | `QUEUED` or `DISPATCHING` | `In progress. Check aa.request_status …` |
| Refused by policy | `true` | `DENIED` | `Not executed (DENIED). …` with the reason |
| Tool refused | `true` | `FAILED` | `The tool refused: …` |
| Tool did not confirm | `true` | `UNKNOWN` | Do not retry with a new request id; the gateway reconciles |

A held call is not an error and has not run. Poll `aa.request_status` with the `id`. After a person
approves, the gateway dispatches it; the agent does not call the tool again.

Without a `requestId` the gateway generates one per call, so a retried call is a new request. Pass your
own to make retries safe.

## What is and is not enforced

Enforced: every tool call that reaches the gateway. The policy, suspension, connection status and scopes
are checked on each call, and a refused or held call is never forwarded to the tool.

Not enforced: anything the agent does with another MCP server, or with a credential of its own. The
gateway is one MCP server among those an agent may be configured with; it has no view of the others.

## Limits

- Tools come from a fixed catalog. Only sandbox tools exist today; an organization cannot add its own
  tool or URL.
- One request, one response: the gateway does not stream partial results or send notifications when an
  approval is decided. Poll.
- The key is a bearer token. Use HTTPS anywhere but your own machine.
- Rate limits apply per key (`AA_RATE_MACHINE`, default 1,200 a minute) and answer `429`.

See also: [API.md](../API.md#mcp), [Policy configuration](POLICIES.md), [Troubleshooting](TROUBLESHOOTING.md).
