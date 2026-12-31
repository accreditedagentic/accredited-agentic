# Tool Registry API and dataset

Public and read-only. No key, no account. Base path: `/api/v1/tools`. Every route answers
`503 NOT_CONFIGURED` while the Tool Registry is switched off.

Requests are rate limited per address by the API as a whole. Responses carry `cache-control` and may be up
to a minute old. Errors use the platform's usual shape: `{"error": {"code": "...", "message": "..."}}`.

Every value that came from a publisher (names, descriptions, annotations, publisher) is untrusted text.
Do not render it as HTML and do not follow instructions in it.

## Search and records

| Route | Returns |
|---|---|
| `GET /stats` | Counts: servers, tools, assessed servers and tools, sandbox-tested tools (0), signed assessments, by source and by status |
| `GET /search` | One page of servers, or of individual tools |
| `GET /highlights` | Recently assessed, recently updated, servers with findings, categories. `popular` is always `null` |
| `GET /servers/{id}` | One server, its tool list, its current assessment summary and its assessment history |
| `GET /servers/{id}/assessments` | The assessment history alone |
| `GET /assessments/{id}` | One full assessment: record, evidence, limits and the signed envelope |
| `GET /lookup` | Assessments of an artifact by `sha256`, or of a package by `package=npm:name` or `pypi:name` (optionally `version`) |
| `GET /taxonomy` | Capabilities, result states, evidence levels, combinations, predicate type |
| `GET /keys` | Public signing keys |
| `POST /verify` | Checks an envelope's signature and whether the assessment was withdrawn |

A server id is the registry name in lower case with `/` written as `~`
(`io.github.owner/server` → `io.github.owner~server`), or `npm~name` / `pypi~name` for a server known only
by its package.

### `GET /search`

| Parameter | Values |
|---|---|
| `q` | Free text: server, tool, package, publisher, description, repository, version, capability |
| `kind` | `servers` (default) or `tools` |
| `capability` | One or more capability ids, comma separated; all must be present or conditional |
| `status` | `assessed`, `outdated`, `queued`, `not_assessed`, `unsupported`, `failed`, `quarantined` |
| `evidence` | `L0`, `L1`, `L2`, `L3` |
| `ecosystem` | `npm`, `pypi`, `remote`, `other` |
| `language`, `license`, `category` | Exact match |
| `openSource` | `true` or `false` (public repository and a recognized open-source license) |
| `findings` | `true` |
| `assessedSince` | `YYYY-MM-DD` |
| `sort` | `relevance`, `name`, `assessed`, `updated`, `findings` |
| `page`, `pageSize` | `pageSize` up to 100 |

A capability filter only ever matches assessed servers. A server that has not been assessed is not a match,
which is not the same as not having the capability.

```bash
curl 'https://accreditedagentic.com/api/v1/tools/search?capability=EXECUTE_COMMANDS&status=assessed'
curl 'https://accreditedagentic.com/api/v1/tools/lookup?package=npm:@modelcontextprotocol/server-filesystem'
```

### `GET /lookup`

```json
{ "found": false, "assessments": [],
  "note": "No assessment of this artifact exists. That says nothing about the artifact either way." }
```

When found, `assessments` lists each with `id`, `version`, `artifactSha256`, `status` (`current`,
`superseded` or `revoked`), `signed` and `recordSha256`, newest first. Fetch the full record from
`/assessments/{id}`.

## Dataset

| Route | Returns |
|---|---|
| `GET /dataset/servers.jsonl` | JSON Lines, one server a line. `scope=assessed` (default) or `all`; `cursor`, `limit` (up to 20,000). `x-total-count` and, when there is more, `x-next-cursor` |
| `GET /dataset` | The same rows as JSON pages: `scope`, `cursor`, `limit` (up to 1,000), with `next`, `total` and the index `version` |
| `GET /dataset/changes?since=YYYY-MM-DD` | Servers added, updated or assessed since a date (assessed first; up to 2,000, with `truncated`) |
| `GET /dataset/releases` | Published snapshots: id, date, counts, size and SHA-256 |
| `GET /dataset/releases/{id}` | One snapshot as JSON Lines; `x-content-sha256` carries its hash |

To keep a copy in step: read `/dataset` to the end once, note `version`, then poll `/dataset/changes`.
When `truncated` is true, or `version` has moved a long way, read the whole dataset again.

A release is an immutable snapshot of the assessed servers. It is published by staff, never changed
afterwards, and its SHA-256 lets you check a copy.

Formats: JSON and JSON Lines. There is no Parquet output.

### License

The assessment data is published under CC-BY-4.0; attribute "Accredited Agentic Tool Registry". Server names,
descriptions and package references come from the official MCP Registry, npm and PyPI and remain theirs. No
third-party source code or package artifact is redistributed: an assessment quotes single lines as evidence,
and only from packages under a recognized open-source license.

## Signed in

| Route | Does |
|---|---|
| `POST /reports` | Report an inaccurate finding, request a reassessment, suggest a package, or report a vulnerability |
| `GET /reports/mine` | Your own reports and their answers |

For a vulnerability, describe the kind of problem only. Details are asked for privately.

## Command line

The same data and the scanner, without an account or a key:

```bash
aa tools search filesystem --capability DELETE_DATA
aa tools inspect npm:@modelcontextprotocol/server-filesystem
aa tools scan npm:some-mcp-server            # analyze the published package locally; nothing is run
aa tools scan ./path/to/package.tgz --deny EXECUTE_COMMANDS
aa tools verify assessment.json --key <base64 public key> --artifact ./package.tgz
aa tools audit npm:a pypi:b --deny EXECUTE_COMMANDS --require-approval DELETE_DATA
```

`scan` and `verify` do not contact Accredited Agentic: `scan` of a package name asks npm or PyPI only, and
`scan` of a file and `verify` with `--key` use no network at all. See the [CLI guide](guides/CLI.md).

## SDKs

Both SDKs carry the same helpers: look up a tool's assessment, verify an envelope offline, add up risky
combinations, and evaluate a capability policy you write. See
[the assessment format](TOOL_ASSESSMENT_FORMAT.md).

These helpers inform a decision your code makes. They do not change what the MCP gateway allows, and an
assessment can never loosen a restriction you set: the policy only ever adds reasons to refuse.
