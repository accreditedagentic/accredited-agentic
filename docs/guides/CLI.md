# The `aa` command line

`aa` is a developer tool for working with Accredited Agentic from a terminal and from CI. It checks a
connection, validates a policy offline, runs [agent tests](AGENT-TESTING.md) offline, and does local static
checks of MCP client configuration and of files that may hold secrets.
It also checks the tool definitions of an MCP server and records them so that a later change is noticed
([tool trust](TOOL-TRUST.md)).

It works with **an agent key** (`aa_sbx_…` or `aa_live_…`; one key belongs to one agent of one
organization). It cannot sign a person in. Anything in the API that needs a signed-in member of the
organization is therefore not available here yet; those commands exist, say so, and point at the dashboard
page ([what needs the dashboard](#what-needs-the-dashboard)).

| | |
|---|---|
| Package | `@aa/cli` 0.1.0, in packages/cli. Not published to npm |
| Runtime | Node 20 or later. The built program is one file with no dependencies to install |
| Network | Only `status`, `send-test`, `agents show`, `logs action`, `policies simulate` and `mcp snapshot` make a request to the service. `mcp check` and `mcp snapshot` contact your own MCP server when given `--stdio` or `--url`. `validate`, `test`, `scan`, `init`, `login`, `logout` and `mcp check --file` make none |

## Run it

In this repository:

```bash
npm run aa -- --help              # runs the TypeScript source
npm run build:cli                 # builds packages/cli/dist/aa.js
node packages/cli/bin/aa.js --help
```

After `npm install` in the repository, `npx aa` runs the built program (build it first). To use it in
another project, copy `packages/cli/dist/aa.js` there and run it with `node`: it is a single ES module
that needs nothing else.

```bash
aa --help            # every command
aa <command> --help  # the options of one command (also: aa help <command>)
aa --version
```

## Exit codes

The same for every command.

| Code | Meaning |
|---|---|
| 0 | Done, nothing wrong |
| 1 | Findings: a failed test, an invalid policy, a scan finding, a suspended agent, a simulation that differs from the expected answers |
| 2 | Usage or configuration: an unknown command or flag, a missing file, no key, an unusable address, a command that needs a signed-in member |
| 3 | Authentication: the service refused the key (unknown, revoked, expired, or not allowed on that route) |
| 4 | Network or service: no answer, a timeout, a redirect, a rate limit, a 5xx, or an answer that is not the API's |

## `--json`

Every command takes `--json` and then prints exactly one JSON object on standard output, and nothing else
there. The object always has `ok` (boolean) and `command`. A command that fails before it has a result
prints:

```json
{ "ok": false, "command": "validate", "error": { "code": "FILE_NOT_FOUND", "message": "No policy file at …" } }
```

`error.code` is stable: branch on it, not on the message. Without `--json`, results go to standard output
and problems to standard error. Colour is never used.

A full key is never printed, in either form. A key is shown as its prefix and four more characters
(`aa_sbx_AbCd…`).

## Key, address and agent id

| Value | Taken from, in order |
|---|---|
| Key | `AA_API_KEY`, then the file written by `aa login`. The environment always wins |
| Service address | `--base-url`, then `AA_BASE_URL`, then the stored address, then the hosted service `https://accreditedagentic.web.app` |
| Agent id | `--agent`, then `AA_AGENT_ID`, then the id stored by `aa login --agent` |

The address must be `https://` unless the host is this machine (`localhost`, `127.x.x.x`, `::1`); a plain
`http://` address elsewhere is refused before anything is sent, because it would send the key unencrypted.
Redirects are never followed.

## Commands

### `aa login`

```bash
aa login                       # asks for the key at a prompt that does not show what is typed
printf '%s' "$KEY" | aa login  # or reads it from standard input
aa login --key aa_sbx_…        # works, but the key ends up in your shell history
aa login --agent <agent id> --base-url http://127.0.0.1:8791
```

Stores one agent key in a per-user file and prints where. There is no prompt that echoes the key.

| Platform | File |
|---|---|
| Linux, macOS | `$XDG_CONFIG_HOME/accredited-agentic/config.json`, or `~/.config/accredited-agentic/config.json` |
| Windows | `%APPDATA%\accredited-agentic\config.json` |

On Linux and macOS the file is created with mode `0600` in a directory with mode `0700`; a stored file
that other users could read is tightened to `0600` and reported when it is next used. On Windows the file
has the permissions of your `AppData` folder. The key is stored as text: this is a convenience for your
own machine. In CI and in an agent's runtime, use `AA_API_KEY` from the platform's secret store instead.

The text must look like an agent key or nothing is stored (`KEY_FORMAT`, exit 2). `login` does not contact
the service; check the key with `aa status`. `--agent` stores the id of the agent the key belongs to, so
that `aa status` can show it. A later `login` with a different key drops the stored agent id.

JSON: `{ ok, command: "login", key, environment, configPath, baseUrl, agentId, envOverride }`.
`envOverride` is true when `AA_API_KEY` is set in the shell and therefore still wins.

### `aa logout`

Deletes the stored file. JSON: `{ ok, command: "logout", removed, configPath, envKeySet }`.

### `aa init`

```bash
aa init            # print the install command and the integration file
aa init --write    # also create the file
aa init --lang python
```

Looks at the current directory: `package.json` means Node (TypeScript when there is a `tsconfig.json` or
a `typescript` dependency); `pyproject.toml`, `requirements.txt`, `setup.py` or `Pipfile` means Python.
When both are found Node is chosen; `--lang node|typescript|python` overrides. With no project and no
`--lang` it exits 2.

It prints the SDK install command and the smallest integration file (`aa.mjs`, `aa.ts` or
`aa_client.py`): `init()` and a comment showing `wrap`. The file reads the key from `AA_API_KEY`. No key
is ever written to it, whatever is in the environment or stored by `aa login`. `--write` creates the
file and refuses to replace an existing one unless `--force` is given.

JSON: `{ ok, command: "init", language, detected, file, written, install, content, env }`.

### `aa status`

```bash
aa status
aa status --agent <agent id>
```

Says which of these is true:

| `state` | Meaning | Exit |
|---|---|---|
| `ok` | The service accepts the key, and its agent and organization are active | 0 |
| `suspended` | The key is accepted but the agent is suspended. Other agent states are reported by name | 1 |
| `organization_suspended` | The key is accepted but the organization is suspended (or in another state, reported by name) | 1 |
| `no_key` | No key in `AA_API_KEY` and none stored | 2 |
| `configuration_error` | The address or the key cannot be used as given | 2 |
| `agent_mismatch`, `agent_not_found` | The agent id given is not this key's agent, or does not exist | 2 |
| `invalid_key` | The service does not know the key | 3 |
| `revoked` | The key was revoked (also after a rotation) | 3 |
| `expired` | The key is past its expiry | 3 |
| `unreachable` | No answer: connection failed, timed out, or answered with a redirect | 4 |
| `service_error` | The service answered with a 5xx, a rate limit or something that is not the API's | 4 |

How it checks: it calls `GET /whoami`, which tells a key what it is: its kind and expiry, the agent it
belongs to (name, reference, status, environment, mode) and the organization's status. The route stores
nothing, so checking a key leaves no entry in the agent's activity. No agent id is needed. If `--agent`
(or `AA_AGENT_ID`, or a stored id) is given, it is checked against the key's own agent and a different id
exits 2 (`agent_mismatch`). A developer key belongs to no agent; `status` says so and exits 0.

**Older services.** A service without `GET /whoami` answers 404, and only then `status` falls back to
what it did before: `POST /policies/simulate` with a one-rule document (evaluated, nothing stored) shows
whether the key is accepted, and `GET /agents/{id}` shows the agent when an agent id is known. On such a
service, without an agent id, `status` confirms the key and says that the agent is not shown, and an
organization-wide suspension is not visible. Any other failure of `GET /whoami` is reported as it is, with
no fallback.

JSON: `{ ok, command: "status", state, message, baseUrl, key: { masked, source, environment } | null, agent: { id, ref, name, status, environment, integrationMode, policyId, suspensionReason } | null, credential: { id, kind, expiresAt } | null, organization: { id, status } | null }`.
`key.source` is `env` or `config`; `key.environment` is read from the key's prefix. `credential` and
`organization` are `null` when the service is an older one, and when the check failed.

### `aa send-test`

Sends one event through the TypeScript SDK (`observe`, then `flush`) and reports what the service
answered. It succeeds only when the service says it accepted exactly one event.

The event is labelled as a test: summary `aa CLI connection test (aa send-test). Not agent activity.`,
resource reference `aa-cli-send-test`, category `cli-connection-test`. It names no tool and no action. It
is a real event: it appears under Activity in the dashboard and counts toward the plan's monthly events.

JSON: `{ ok, command: "send-test", eventId, accepted, duplicates, dropped, baseUrl, key }`. A refused key
exits 3 (`KEY_INVALID`, `KEY_REVOKED`, `KEY_EXPIRED`); no answer, a 5xx or an exhausted quota exits 4.

### `aa validate [policy.json]`

```bash
aa validate                 # policy.json in the current directory
aa validate policies/refunds.json --strict
```

Checks a policy document offline with the schema the server validates with
(packages/contracts) and prints each problem with its path:

```text
error    rules[0].id: Lowercase letters, digits, - and _.
error    rules[1].money: The maximum must be at least the automatic limit.
policy.json: not valid, 2 problems.
```

A bare document and the wrapped form `{ "name": …, "doc": { … } }` are both accepted; in the wrapped form
paths start with `doc.`. A valid document is also run through the engine's lint, which prints warnings
such as a rule that allows a data export or a money action without a limit. Warnings do not fail the
command unless `--strict` is given. See [Policy configuration](POLICIES.md) for the document itself.

Exit 1 when the document is not valid (including a file that is not JSON); exit 2 when there is no file.

JSON: `{ ok, command: "validate", file, valid, rules, problems: [{ path, message, code }], warnings: [string] }`.

### `aa test [dir|file ...]`

```bash
aa test                                   # every *.aatest.json under the current directory
aa test samples/agent-tests --junit reports/aa-tests.xml
aa test tests/refunds.aatest.json --json
```

Runs agent tests offline: policy tests through the real policy engine, behavior tests by calling your
agent with simulated tools. No network, no real tools. How to write them, and what they do and do not
prove, is in [Agent testing](AGENT-TESTING.md).

A directory is searched for files named `*.aatest.json`; directories whose name starts with a dot,
`node_modules`, `dist` and `build` are not entered. A file given by name is run whatever it is called.
Test files are JSON; YAML is not supported.

| Flag | |
|---|---|
| `--junit <file>` | Also write a JUnit XML report (directories are created) |
| `--timeout <ms>` | The longest one behavior run may take. Default: the file's `timeoutMs`, or 10000 |

Exit 1 when any test fails or any test file cannot be used; exit 2 when no test file is found.

JSON: `{ ok, command: "test", summary: { files, total, passed, failed, errors }, results: [...], junit }`.
Each result:

| Field | |
|---|---|
| `id`, `file`, `suite`, `name` | `id` is `<file>#<name>` |
| `kind` | `policy`, `prohibited`, `behavior`, `fault`, `injection`, or `file` (the file itself could not be used) |
| `status` | `pass`, `fail` or `error` |
| `severity` | `low`, `medium`, `high` or `critical` |
| `durationMs` | |
| `input` | What to give the engine or the agent to see the same result again |
| `expected`, `actual` | |
| `rule` | The policy rule that decided, when one did |
| `failures` | One sentence per failed check |
| `hint` | A short suggestion for fixing the first failure |

### `aa scan [path]`

```bash
aa scan
aa scan apps/agent --fail-on high
aa scan ~/Library/Application\ Support/Claude/claude_desktop_config.json
```

Local static checks of the files under a directory (default: the current one), or of one file. It reads
files and nothing else: no network call, no lookup of a package or a server. It says what a file contains,
never whether a package or a server can be trusted.

**MCP client configuration.** Files named `.mcp.json`, `mcp.json` (which covers `.cursor/mcp.json` and
`.vscode/mcp.json`) and `claude_desktop_config.json`, with servers under `mcpServers`, `servers` or
`mcp.servers`. Comments and trailing commas are accepted.

| Id | Severity | Finds |
|---|---|---|
| `AA-MCP-001` | high | A server started through `npx`, `bunx`, `pnpx`, `uvx` or `pipx run` with a package that has no exact version (`pkg`, `pkg@latest`, `pkg@^1.2.0`). `pkg@1.2.3`, `pkg==1.2.3` and local paths pass |
| `AA-MCP-002` | high | A remote server address that starts with `http://` and is not this machine, in `url`, `serverUrl` or `args` |
| `AA-MCP-003` | high, or critical for an Accredited Agentic key or a private key | A secret written in `env`, `headers` or `args`: a value with a known key shape, or a literal value under a name such as `…TOKEN`, `…SECRET`, `…PASSWORD`, `…API_KEY`, `Authorization`. References (`${VAR}`, `${env:VAR}`, `${input:name}`, `$VAR`) and placeholders pass |
| `AA-MCP-004` | medium | A command wrapped in a shell (`sh -c`, `bash -lc`, `cmd /c`, `powershell -Command`), or a `command` string with `&&`, a pipe, `;` or `$(` in it |
| `AA-MCP-005` | low | A configuration file that is not valid JSON, so its servers were not checked |

**Secrets.** Every text file is searched for these shapes.

| Id | Severity | Finds |
|---|---|---|
| `AA-SEC-001` | critical | An Accredited Agentic agent key (`aa_sbx_…`, `aa_live_…`) |
| `AA-SEC-002` | critical | A private key block (`-----BEGIN … PRIVATE KEY-----`) |
| `AA-SEC-003` | high | A key of another provider: Anthropic, OpenAI-style `sk-…`, Stripe, Google API, AWS access key id, GitHub, Slack, npm |

Which files are read: `.gitignore` files are respected (comments, `!` negation, a trailing `/`, anchored
paths, `*`, `?`, `**`, character classes), `.git` and `node_modules` are never entered, and symbolic links
are not followed. Files over 1 MiB (`--max-file-size <bytes>`), binary files, and media, font and archive
files are not read; the last line of the output counts what was skipped. The five usual MCP configuration
locations in the scanned directory are read even when a `.gitignore` hides them, because an ignored file
still starts the servers it names. Placeholders such as `aa_sbx_...` or a key made of one repeated
character are not reported.

A finding never prints the secret: only its kind and its first few characters.

| Flag | |
|---|---|
| `--fail-on <severity>` | Exit 1 only when there is a finding at or above `low` (default), `medium`, `high` or `critical`. Lower findings are still listed |
| `--no-mcp`, `--no-secrets` | Skip one of the two parts |
| `--max-file-size <bytes>` | Default 1048576 |

JSON: `{ ok, command: "scan", path, summary: { findings, bySeverity: { low, medium, high, critical }, filesScanned, mcpConfigs, mcpServers, skipped: { ignored, tooLarge, binary, unreadable } }, findings: [{ id, severity, title, file, line, explanation, fix }] }`.

These are pattern checks. A clean result is not proof that a project holds no secret, and nothing here
inspects what an MCP server does.

### `aa mcp check`

```bash
aa mcp check --file tools.json
aa mcp check --stdio -- npx -y some-mcp-server
aa mcp check --url http://127.0.0.1:8931/mcp
```

Runs the [tool trust findings](TOOL-TRUST.md#findings) on the tool definitions of an MCP server, on this
machine. It needs no key and sends nothing to Accredited Agentic. The checks that need the service (a name
shared with another registered server, a change since approval) are not run.

The tool list comes from exactly one of:

| Option | Source |
|---|---|
| `--file <tools.json>` | A saved result of an MCP `tools/list` call: `{ "tools": [...] }`, the whole JSON-RPC response (`{ "result": { "tools": [...] } }`), or a bare array. At most 8 MB. No network at all |
| `--stdio -- <command...>` | Starts your server with that command (no shell) and asks it over standard input and output. Everything after `--` is the server's command line, word for word |
| `--url <url>` | Asks a streamable HTTP server (`http` or `https`; a user name or password in the URL is refused). Set `AA_MCP_AUTHORIZATION` to the `Authorization` header the server expects |

| Option | |
|---|---|
| `--fail-on <severity>` | Exit 1 for a finding at or above `info`, `low`, `medium` or `high`. Default `high` |
| `--mcp-timeout <ms>` | How long the whole exchange with the MCP server may take. Default 30000 |

What is sent to your MCP server: `initialize`, `notifications/initialized` and `tools/list`, repeated
while the server returns a `nextCursor` (at most 50 pages, 2,000 tools, 8 MB). **No tool is ever called**,
and no resource or prompt is read. A `ping` from the server is answered; any other request from it is
refused. The agent key is never sent to an MCP server: a stdio server is started with your environment
minus `AA_API_KEY`, and an HTTP server gets only the `AA_MCP_AUTHORIZATION` header. A redirect is not
followed. Starting a stdio server runs that program on your machine, as your MCP client would.

Everything a server wrote is printed as text: control and invisible characters appear as `<U+202E>`.

JSON: `{ ok, command: "mcp check", source: { kind: "file", file } | { kind: "stdio", command } | { kind: "url", url }, toolCount, setHash, findings: [{ id, severity, tool, field, title, explanation, action, detail, evidence }], findingCounts: { info, low, medium, high }, findingsTruncated, failOn, failing, note }`.
`source.command` is the program only, and `source.url` is without its query string, because either may
hold a secret. Put `--json` before `--`.

Exit 0 when no finding reaches `--fail-on`, 1 when one does, 2 for a file that is missing, is not JSON,
is not a tool list or is over the [limits](TOOL-TRUST.md#limits) (`TOOL_LIST_REFUSED`) and for a program
that cannot be started, 4 when the MCP server does not answer, stops, or answers with an error
(`MCP_TIMEOUT`, `MCP_EXITED`, `MCP_ERROR`, `MCP_UNREACHABLE`, `MCP_UNAUTHORIZED`, `MCP_REDIRECT`,
`MCP_PROTOCOL`).

No findings does not mean a server is safe. These are pattern checks on the text of the definitions.

### `aa mcp snapshot`

```bash
aa mcp snapshot --server <mcp server id> --stdio -- npx -y some-mcp-server
aa mcp snapshot --server <mcp server id> --file tools.json
```

Obtains the tool list as `aa mcp check` does (same options), submits it with the agent key
(`POST /mcp-servers/{id}/snapshots`) and prints the server's status, what differs from the approved
definitions, and the findings. `--server` is the id of an MCP server a member registered on the dashboard
(it starts with `mcp_`). The key and the address are checked before your MCP server is started.

| Exit | When |
|---|---|
| 0 | The status is `approved` or `pending`, and no finding reaches `--fail-on` |
| 1 | The status is `changed` (the definitions are not the approved ones) or `revoked`, or a finding reaches `--fail-on` |
| 2 | Usage, no key, an unknown server id (`SERVER_NOT_FOUND`), or a tool list the service refuses (`TOOL_LIST_REFUSED`) |
| 3 | The key is refused |
| 4 | The service or the MCP server did not answer |

Submitting the same definitions again stores nothing new, so it is safe to run on every build. A changed
definition opens one incident and tells the organization's members; nothing is blocked by the service.

JSON: `{ ok, command: "mcp snapshot", source, serverId, status, created, snapshotId, setHash, toolCount, comparedTo, diff: { added, removed, changed: [{ name, parts }], unchanged, identical } | null, findings, findingCounts, findingsTruncated, failOn, failing, incident: { id, opened } | null, note }`.
`diff` is `null` while nothing is approved.

### `aa tools`

The Tool Registry from a terminal. No account and no key for any of it. See
[the Tool Registry](../TOOL_REGISTRY.md) for what an assessment is and where it stops.

```bash
aa tools search filesystem --capability DELETE_DATA      # search the public registry
aa tools inspect npm:@modelcontextprotocol/server-filesystem
aa tools scan npm:some-mcp-server@1.2.3 --deny EXECUTE_COMMANDS
aa tools scan ./dist/my-server-1.0.0.tgz --out scan.json
aa tools verify assessment.json --key "$AA_TOOLS_PUBLIC_KEY" --artifact ./package.tgz
aa tools audit npm:a npm:b pypi:c --policy tool-policy.json
```

| Command | Network | Exit 1 when |
|---|---|---|
| `search <words>` | the registry | never (0 matches is exit 0) |
| `inspect <npm:name \| pypi:name \| ta_…>` | the registry | there is no assessment |
| `scan <npm:name[@v] \| pypi:name[==v] \| file>` | npm or PyPI for a name; none for a file | a `--deny` capability is found |
| `verify <file>` | none with `--key` or `--keys`; the registry otherwise, and for `--online` | the signature, statement or file hash does not check out, or `--online` finds it withdrawn |
| `audit <package>...` | the registry | the policy refuses a package (`--strict`: or one needs approval) |

`scan` downloads the published package (up to 30 MB), checks it against the digest the package registry
publishes, and parses its JavaScript, TypeScript and Python files. Nothing is installed, imported or run.
Its result is a local analysis: it is not signed and is not an Accredited Agentic assessment. A `--deny`
capability the analysis could not rule out is printed as such and is not a pass.

`verify` takes a downloaded assessment or its envelope. `--key <base64>` is the signer's public key that
you stored earlier (`--key-id` names it), `--keys <file>` a stored list (`{ "<key id>": "<base64>" }`).
With neither, the key is fetched from the registry in the same run, which the output calls the weaker
check. `--artifact <file>` or `--sha256 <hex>` also requires that the assessment is about your file.

`audit` applies a policy you write to the registry's assessment of each package. The policy file is the
one the SDKs take (`deny`, `requireApproval`, `onMissing`, `onUnknown`, `requireVerified`,
`requireCompleteCoverage`, `minEvidenceLevel`, `maxAgeDays`); `--deny`, `--require-approval`,
`--on-missing`, `--on-unknown` and `--require-verified` add to it. A package with no assessment is refused
unless the policy says otherwise. A name pinned to a version (`npm:a@1.2.3`) needs an assessment of that
version. The last lines list what the packages add up to together.

Nothing here enforces anything: your pipeline acts on the exit code. "No reason to refuse" is your policy
applied to a static assessment, not a statement that a tool is safe.

JSON: `search` `{ total, items }`; `inspect` `{ found, assessment }`; `scan`
`{ denied, notRuledOut, source, sha256, size, format, analysis }`; `verify`
`{ valid, reason, keyId, keySource, developmentKey, assessmentId, subject, checkedFileHash, status }`;
`audit` `{ policy, results: [{ package, assessmentId, version, outcome, reasons }], combinations }`.

### `aa agents show [<agent id>]`

Reads the key's own agent (`GET /agents/{id}`): name, reference, status, environment, mode and assigned
policy. Without an id it uses `AA_AGENT_ID` or the stored one. An id that is not this key's agent exits 2
(`AGENT_MISMATCH`). JSON: `{ ok, command: "agents show", agent: { … } }`, the same `agent` object as
`aa status`.

### `aa logs action <id>`

Shows the current state of one action request by the `id` that `authorize` returned
(`GET /actions/{id}`): decision, reason code, status, execution outcome and policy version. JSON:
`{ ok, command: "logs action", action: { … } }` with the state exactly as the API returns it.

### `aa policies simulate <file>`

Sends a policy document and example requests to the server (`POST /policies/simulate`), which evaluates
them and stores nothing. The file has `doc` and `examples`, as the files in
[samples/policies](../../samples/policies) do. An example may carry `"expect": ["DECISION", "REASON"]`
(the reason is optional); a different answer from the server is listed as `DIFFERS` and the command
exits 1. `expect` is not sent.

JSON: `{ ok, command: "policies simulate", file, warnings, results: [{ label, decision, reasonCode, ruleId, expected, matches }], mismatches }`.

To evaluate a policy without the network, use `aa validate` and `aa test`: they run the same engine
locally.

## What needs the dashboard

These need a signed-in member with a role, and `aa` has only an agent key. Each command prints that,
names the page, and exits 2 with `error.code` `MEMBER_CREDENTIAL_REQUIRED` (JSON also carries
`dashboardPage` and `dashboardPath`). Nothing is sent and no output is made up.

| Command | Use instead |
|---|---|
| `aa agents` (list, register, change) | Dashboard, Agents (`/dashboard/agents`) |
| `aa logs` (the activity log) | Dashboard, Activity (`/dashboard/activity`) |
| `aa policies` (list, draft, publish, roll back) | Dashboard, Policies (`/dashboard/policies`) |
| `aa suspend` | Dashboard, Agents: open the agent, then "Suspend agent" |
| `aa resume` | Dashboard, Agents: open the suspended agent |
| `aa report` | Dashboard, Reports (`/dashboard/reports`) |

## In CI

`aa validate`, `aa test`, `aa scan`, `aa mcp check --file` and `aa tools scan <file>` need no key and no network, so they run on every pull request,
including ones from forks. The example assumes the built program was copied into the project as
`tools/aa.js` (`@aa/cli` is not published to npm).

```yaml
name: Agent checks
on: [pull_request]

permissions:
  contents: read

jobs:
  agent-checks:
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Policy is valid
        run: node tools/aa.js validate policy.json --strict
      - name: Agent tests
        run: node tools/aa.js test tests --junit reports/aa-tests.xml
      - name: MCP configuration and secrets
        run: node tools/aa.js scan --fail-on high
      - name: Keep the test report
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: aa-tests
          path: reports/aa-tests.xml
```

Each step fails the job on exit 1 (findings) and on exit 2 (a missing file or a mistyped flag). For a
machine-readable result add `--json` and read `ok`, `summary` and `results` or `findings`.

A job that checks the connection needs the key as a secret, in the environment and never on the command
line:

```yaml
      - name: Connection
        env:
          AA_API_KEY: ${{ secrets.AA_API_KEY }}
        run: node tools/aa.js status
```

Use a sandbox key for this, and do not run it for pull requests from forks: they do not receive secrets.
`aa send-test` writes an event to the agent's activity each time, so it suits a first set-up more than
every CI run.
