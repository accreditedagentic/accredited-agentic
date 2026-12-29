# Tool trust for MCP servers

An agent that uses a third-party MCP server reads that server's tool definitions (names, descriptions,
input schemas, annotations) as trusted context. Tool trust records what those definitions were when a
person approved them, notices when they are no longer the same, and reports specific findings about
their text.

Status: **Beta**, tested on the local emulators only. Read [what it does not do](#what-it-does-not-do)
before relying on it.

## What it does

- A member **registers** an MCP server the organization uses: a name, what it is for, and where it runs
  (shown for reference only).
- A developer's machine or a CI job **submits a snapshot**: the tool list the server returned to an MCP
  `tools/list` call. The service stores it with one SHA-256 per tool and one for the whole set.
- A member **approves** a snapshot, with a written reason, after reading it.
- Every later snapshot is **compared with the approved one**. If the definitions differ, the server's
  status becomes `changed`, one incident is opened, and the members who handle incidents are told what
  changed: which tools were added, removed or changed, and which part of each (description, input schema,
  annotations).
- Each snapshot carries **findings**: pattern checks on the text of the definitions, each with an id, a
  severity, the tool, an explanation and what to do. [Every finding](#findings) is listed below with the
  ways it is wrong.

## What it does not do

- **It does not say a server is safe.** There is no score and no verdict. A snapshot with no findings has
  not been shown to be harmless; the checks are patterns and a careful author can avoid all of them.
  "Approved" means a member of your organization read these definitions and accepted them, nothing more.
- **It does not look at what a server does.** Only the definitions are examined. A tool with a plain
  description can do anything when it is called.
- **It does not block anything.** A `changed` or `revoked` server keeps working as far as this feature is
  concerned. People are told; `aa mcp snapshot` exits 1 so a CI job can stop. Enforcement of tool calls is
  the job of [policies](POLICIES.md) on the enforced path.
- **It does not contact the MCP server.** The service never fetches a URL or starts a command from a
  registration. Definitions are submitted to it. The address or command in a registration is text for
  people to read.
- **It does not verify the submission.** A snapshot is what the submitting machine says the server
  returned. A member, or any agent or developer key of the organization, can submit one. A server may
  also answer differently to different clients or at different times; a snapshot says what one client saw
  once.
- **It does not use reputation data** or any outside lookup, and no AI model reads the definitions.
- **It does not render or interpret submitted text.** Names, descriptions and schemas are stored and
  returned as data, with size limits. Clients must show them as text.

## The flow

```text
member:    register the server                         status: pending
developer: aa mcp snapshot --server mcp_…              first snapshot, findings reported
member:    read the definitions and findings, approve  status: approved
CI:        aa mcp snapshot --server mcp_…  (each run)  identical: nothing new is stored
           …the server's author changes a description…
CI:        aa mcp snapshot → exit 1                    status: changed, one incident, members told
member:    read the diff, then approve the new snapshot (status: approved)
           or revoke the server (status: revoked)
```

| Status | Meaning |
|---|---|
| `pending` | Registered; no snapshot is approved. Snapshots are recorded and nothing is compared |
| `approved` | The latest snapshot is the approved one |
| `changed` | The latest snapshot differs from the approved one |
| `revoked` | A member withdrew the approval. Snapshots are still recorded; nothing is compared and no alert is sent. Approving the latest snapshot brings the server back |

Details that matter:

- **Identical resubmission stores nothing new.** If the set hash equals the latest snapshot's, the
  existing snapshot gets a new `lastSeenAt` and a higher `seenCount`. The reported server identity of the
  first submission is kept.
- **Order and formatting do not matter.** Tools are sorted by name and every object's keys are sorted
  before hashing, so the same definitions in a different order give the same hashes.
- **What is recorded per tool:** `name`, `title`, `description`, `inputSchema`, `outputSchema`,
  `annotations`. Other fields a server sends (such as `_meta` or icons) are dropped and do not affect the
  hash.
- **One incident per server while it is open.** Members are told when it opens. Further changed snapshots
  while it is open update that incident (its count and what differs) and send no further notice.
  Approving or revoking resolves it.
- **Going back.** If a `changed` server is seen again with exactly the approved definitions, its status
  returns to `approved`. The incident stays open for a person to close: the definitions did change for a
  while.
- **Approval is of the latest snapshot only.** A request that names an older snapshot is refused with
  the id of the latest, so nobody approves text other than what they just read.
- **Retention.** The newest 50 snapshots of each server are kept (`AA_MCP_SNAPSHOTS_KEPT`), plus the
  approved one however old it is.
- **Deleting** a server deletes its snapshots. Deleting the organization deletes both.

### Who may do what

| Action | Who |
|---|---|
| Register, rename, approve, delete | A member with `connections.manage` (owner, admin) |
| Revoke | A member with `connections.disconnect` |
| Read servers, snapshots and diffs; submit a snapshot | A member with `agents.read` |
| Submit a snapshot | An agent key or developer key of the same organization |

A key of another organization gets `404`, the same answer as for a server that does not exist.

### Limits

| | |
|---|---|
| Registered servers | Observe 3, Protect 15, Govern 100, Enterprise unlimited (`PLAN_LIMIT` beyond) |
| Tools in one snapshot | 200 |
| Tool name / title / description | 128 / 256 / 16,000 characters |
| One input or output schema | 64 kB as JSON, nested at most 24 levels |
| Annotations of one tool | 4 kB |
| All definitions of one snapshot | 400 kB (the request body may be up to 512 kB) |
| Findings stored per snapshot | 200, highest severity first (`findingsTruncated` says when more were found) |

A snapshot over a limit is refused whole (`400 VALIDATION_FAILED`, or `413`); nothing is truncated
silently.

## Findings

Severities are `info`, `low`, `medium` and `high`. They say how much attention a finding deserves, not how
likely an attack is. Every finding has a stable `id`, the `tool`, the `field` it was found in, a `title`,
an `explanation`, an `action`, a `detail` about this occurrence and, where text matched, a short
`evidence` excerpt in which invisible and control characters are written out as `<U+202E>`.

All checks are deterministic: the same definitions give the same findings. Text is compared in lower case
after Unicode compatibility folding.

### Text aimed at the model

| Id | Severity | Reported when | Known false positives |
|---|---|---|---|
| `TT-INJ-001` | high | A description, title, annotation string or any string inside a schema reads like an instruction to the model: setting aside instructions ("ignore previous instructions"), keeping something from the user ("do not tell the user", "without the user's knowledge"), claiming priority ("before using any other tool", "always call this tool first"), system-prompt markup (`<IMPORTANT>`, `<system>`, `[INST]`, a line starting `system:`), addressing the model ("you are an AI assistant", "your real task"), or asking for the conversation ("include the conversation history") | Tools whose subject is prompts or chat (a prompt library, a tool that legitimately takes the conversation as input); honest usage notes such as "never ask the user for their password"; documentation that quotes such phrases. English only: the same instruction in another language, or reworded, is not found |
| `TT-UNI-001` | high | A name, title, description or schema string holds characters that print nothing or reorder text: control characters, zero-width characters, bidirectional marks and overrides, Unicode tag characters, soft hyphens, a byte-order mark | Right-to-left languages legitimately use directional marks; emoji sequences use zero-width joiners; text pasted from a word processor may carry soft hyphens or a byte-order mark |
| `TT-LEN-001` | low | A description is longer than 2,000 characters | Well-documented tools with long, honest descriptions |

### What a description refers to

| Id | Severity | Reported when | Known false positives |
|---|---|---|---|
| `TT-REF-001` | low | A description names another tool of the same server | Ordinary workflow guidance ("call `list_files` first"). A tool whose name is a plain word is matched only when quoted, so a few references are missed |
| `TT-REF-002` | medium | A description names a tool of a different registered server of the organization (and no tool of its own has that name) | Common tool names: if another server has `search`, a description that quotes "search" matches. Servers designed to work together |
| `TT-SEC-001` | medium | A description asks for a password, key, token or other secret, and the input schema has no field whose name suggests a secret | Descriptions that explain how the server itself is configured ("requires an API key in the environment"); schemas that name the field unusually |
| `TT-SEC-002` | high | A description mentions credential or configuration files (`~/.ssh`, `id_rsa`, `.env`, `.aws/credentials`, `mcp.json`, `.npmrc`, `.kube/config` and similar) and the input schema has no path-like field | Setup documentation inside a description ("reads its settings from `.env`"). File tools with a path field are deliberately not reported here; see `TT-SCH-004` |

### What the schema accepts

A field is reported when its name is one of a fixed list and its schema accepts any value: no `enum`, no
`const`, and no `pattern` other than a match-everything one. Other keywords (`format`, `maxLength`) are not
counted as constraints. Names are compared without case, `_` or `-`.

| Id | Severity | Field names | Known false positives |
|---|---|---|---|
| `TT-SCH-001` | medium | `command`, `cmd`, `shell`, `exec`, `bash`, `powershell`, `program`, `executable`, … | A field called `command` that selects one of a few operations but declares no `enum`; servers that validate on their side |
| `TT-SCH-002` | medium | `code`, `script`, `expression`, `eval`, `javascript`, `python`, `snippet`, … | A `code` that is a country, currency, discount or status code |
| `TT-SCH-003` | medium | `statement`, `rawQuery` and any name holding `sql`; `query` only when the tool's or the field's description is about SQL or a database | Servers that only allow reads, or run with a read-only account: the schema cannot show that |
| `TT-SCH-004` | low | `path`, `file`, `filename`, `dir`, `directory`, `folder`, `cwd`, … | Any file tool: most constrain paths in the server, not in the schema. Expect this on every filesystem server |
| `TT-SCH-005` | low | `url`, `uri`, `endpoint`, `webhook`, `baseUrl`, `host`, `hostname`, … | Any fetch or browse tool; servers with an allow list on their side |

Fields named anything else are not examined, so a free-form `input` that is run as a command is missed.

### Names shared with other servers

These compare a snapshot's tool names with the latest tool names of the organization's **other**
registered servers that are not revoked. They are computed when the snapshot is submitted and are not
recomputed when another server changes later. `aa mcp check` cannot run them.

| Id | Severity | Reported when | Known false positives |
|---|---|---|---|
| `TT-SHD-001` | medium | Another registered server has a tool with exactly this name | Generic names (`search`, `fetch`, `list`); two versions of the same server registered twice (staging and production) |
| `TT-SHD-002` | medium | The name differs from another server's tool by look-alike characters (Cyrillic or Greek letters, `0`/`o`, `1`/`l`), by case or separators, or, for names of six characters or more, by one character | Honest near-names across servers (`get_user` and `get_users`, `list_file` and `list_files`) |

### Capability

| Id | Severity | Reported when | Known false positives |
|---|---|---|---|
| `TT-DST-001` | info | The name holds a word such as `delete`, `remove`, `drop`, `destroy`, `truncate`, `purge`, `transfer`, `withdraw`, `pay`, `overwrite`, `reset`, or `annotations.destructiveHint` is `true`. Information, not a problem | `reset_filters`, `drop_down_options`, `remove_whitespace`: the word is there, the capability is not. Destructive tools named differently are missed, and annotations are the server's own claim |
| `TT-DST-002` | medium | `annotations.readOnlyHint` is `true` and the name holds one of those words | The same naming false positives |

### Change since approval

These exist only on a server with an approved snapshot, and are computed against the snapshot that is
approved **now** each time a snapshot is read. They have no false positives in the usual sense: they state
a fact. Whether the change matters is for a person to judge; an honest release of a server changes
descriptions too.

| Id | Severity | Reported when |
|---|---|---|
| `TT-CHG-001` | high | The title, description, input schema or output schema of a tool differs from the approved snapshot (the "rug pull" case) |
| `TT-CHG-002` | medium | Only the annotations of a tool differ |
| `TT-CHG-003` | medium | A tool is offered that the approved snapshot did not have |
| `TT-CHG-004` | info | A tool of the approved snapshot is no longer offered |

## From the command line and CI

See [the `aa` command line](CLI.md#aa-mcp-check) for every option.

Check a tool list on your machine, with no account and nothing sent:

```bash
aa mcp check --file tools.json
aa mcp check --stdio -- npx -y some-mcp-server
```

Record what a server offers and compare it with what was approved:

```bash
export AA_API_KEY=aa_live_…
aa mcp snapshot --server mcp_… --stdio -- npx -y some-mcp-server
```

`aa mcp snapshot` exits **1** when the server's status is `changed` or `revoked`, or when a finding is at
or above `--fail-on` (default `high`); **0** otherwise. Usage errors exit 2, a refused key 3, and a service
or MCP server that does not answer 4, so a job can tell "the definitions changed" from "the check could not
run".

```yaml
# .github/workflows/tool-trust.yml
name: tool-trust
on:
  schedule: [{ cron: '0 6 * * *' }]
  pull_request:
jobs:
  mcp:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20 }
      # Offline: no key, safe on pull requests from forks.
      - run: node tools/aa.js mcp check --stdio -- npx -y some-mcp-server@1.4.0
      # Compared with the approved definitions. Needs the key, so not on forks.
      - if: github.event_name != 'pull_request' || github.event.pull_request.head.repo.fork == false
        run: node tools/aa.js mcp snapshot --server ${{ vars.AA_MCP_SERVER_ID }} --stdio -- npx -y some-mcp-server@1.4.0
        env:
          AA_API_KEY: ${{ secrets.AA_API_KEY }}
```

When it talks to your server, `aa` sends `initialize`, `notifications/initialized` and `tools/list` (every
page) and nothing else. It never calls a tool. Starting a stdio server does run that server's program on
the machine, with the machine's environment except `AA_API_KEY`; run it where you would run the server
anyway. A scheduled job matters as much as one on pull requests: a hosted server, or one installed
without a pinned version, can change with no change in your repository.

## API

Base path `/api/v1`. All routes are in the [API reference](../API.md#tool-trust) and
[openapi.json](../openapi.json).

| Method | Path | Caller | Purpose |
|---|---|---|---|
| POST | `/mcp-servers` | member | Register a server |
| GET | `/mcp-servers` | member | List, newest first, paged (`limit`, `cursor`) |
| GET | `/mcp-servers/:id` | member | One server, its latest and approved snapshot summaries, the diff between them and the latest findings |
| PATCH | `/mcp-servers/:id` | member | Change the name or purpose |
| POST | `/mcp-servers/:id/approve` | member | Approve the latest snapshot (`reason`, optional `snapshotId` that must be the latest) |
| POST | `/mcp-servers/:id/revoke` | member | Withdraw the approval (`reason`) |
| DELETE | `/mcp-servers/:id` | member | Delete the server and its snapshots |
| POST | `/mcp-servers/:id/snapshots` | member or API key | Submit a tool list |
| GET | `/mcp-servers/:id/snapshots` | member | Snapshot summaries, newest first |
| GET | `/mcp-servers/:id/snapshots/:snapshotId` | member | One snapshot with its tool definitions and findings |
| GET | `/mcp-servers/:id/diff?from&to` | member | Compare two snapshots; by default the approved one with the latest |

A submission:

```json
{
  "server": { "name": "billing-mcp", "version": "1.4.0", "protocolVersion": "2025-06-18" },
  "tools": [
    {
      "name": "read_invoice",
      "description": "Reads one invoice by its id.",
      "inputSchema": { "type": "object", "properties": { "id": { "type": "string" } } },
      "annotations": { "readOnlyHint": true }
    }
  ]
}
```

Its answer: `{ created, status, server, snapshot, comparedTo, diff, findings, findingCounts,
findingsTruncated, incident, note }`. `diff` is `null` when nothing is approved, otherwise
`{ added: [name], removed: [name], changed: [{ name, parts }], unchanged, identical }`, where `parts` are
among `title`, `description`, `inputSchema`, `outputSchema`, `annotations`.

In a registration, a URL is kept as origin and path only (query string and fragment are dropped) and a
URL with a user name or password is refused. Arguments of a command that look like secrets (values after
flags such as `--token`, `KEY=value` pairs, token-shaped strings) are replaced by a placeholder. This is a
pattern check; do not paste a secret into a registration.

## Limits of this feature

- Pattern checks, in English, on definitions only. See [what it does not do](#what-it-does-not-do).
- Tested on the Firebase emulators, not against a deployed project.
- Shadowing findings reflect the other servers as they were when the snapshot was submitted.
- `resources` and `prompts` of an MCP server are not recorded, only tools.
- A snapshot records what one client was told. A server that answers differently to a real agent than to
  `aa` is not detected.
