# Developer guides

For people integrating an agent with Accredited Agentic, and for people operating it. Free developer
alpha (0.2.0): the SDKs are installed from a built tarball or wheel, only sandbox tools exist, and nothing
has been independently reviewed. Start with [What is Accredited Agentic](OVERVIEW.md) and
[Getting started](GETTING-STARTED.md); read [KNOWN-LIMITATIONS.md](../../KNOWN-LIMITATIONS.md) before
relying on anything. The same guides are served at `/docs` on the site. The SDK source, samples and these
guides are public at <https://github.com/accreditedagentic/accredited-agentic> under Apache-2.0.

## Start here

| Guide | For |
|---|---|
| [What is Accredited Agentic](OVERVIEW.md) | What it is, the problems it addresses, how it works, what it does not do |
| [Getting started](GETTING-STARTED.md) | Five minutes to a first reported event (account, key, SDK, `init()` and `wrap`); then a policy, an allowed and a denied action, approval, the dashboard, suspension. Hosted and local |
| [Samples](../../samples/README.md) | Seven runnable agents and tested policy examples |
| [Troubleshooting](TROUBLESHOOTING.md) | Symptom → cause → fix |

## Build an integration

| Guide | Covers |
|---|---|
| [TypeScript SDK reference](TYPESCRIPT-SDK.md) | The surface at a glance and a topic map into the package README: installation, configuration, errors, retries, security, compatibility |
| [Python SDK reference](PYTHON-SDK.md) | The same for Python |
| [MCP gateway integration](MCP-GATEWAY.md) | A standard MCP client against the gateway |
| [Authentication](AUTHENTICATION.md) | Member tokens and agent keys; issue, rotate, revoke, expiry |
| [Agent registration](AGENT-REGISTRATION.md) | Who registers an agent and how; enforced or observe; the agent lifecycle; suspension |
| [Policy configuration](POLICIES.md) | The policy document, how a request is decided, simulation, versions |
| [Error reference](ERROR-REFERENCE.md) | Every API code, SDK code, reason code and request status |
| [Migration 0.1.0 → 0.2.0](MIGRATION-0.1-TO-0.2.md) | What changed and what to check |

## Understand what you get

| Guide | Covers |
|---|---|
| [Activity and logging](ACTIVITY-AND-LOGGING.md) | Events, evidence labels (gateway confirmed, agent reported), the event schema the SDK sends, AI findings, approvals, retention |
| [Executions and costs](EXECUTIONS-AND-COSTS.md) | Runs and their timelines, failure kinds, token and cost totals (reported and estimated), budgets, runaway runs, agent health |
| [Tool trust for MCP servers](TOOL-TRUST.md) | Recording a third-party MCP server's tool definitions, approval, change detection, every static finding and its false positives, CI usage |
| [Alerting configuration](ALERTING.md) | What raises an alert and how it is delivered |
| [AI reviewer](AI-REVIEWER.md) | The optional AI check on reported activity: what it sees and what it cannot do |
| [Security architecture](SECURITY-ARCHITECTURE.md) | Components, trust boundaries, the life of a request |
| [Trust](../TRUST.md) | What is protected, what is not, data handling, third-party AI, evidence |
| [Known limitations](../../KNOWN-LIMITATIONS.md) | Everything not built, not verified or only partly true |
| [Security policy](../../SECURITY.md) | How to report a vulnerability |

## Operate it

| Guide | Covers |
|---|---|
| [Environment configuration](ENVIRONMENT.md) | Every variable: the agent's, the samples', the server's |
| [Account and data](ACCOUNT-AND-DATA.md) | Account and organization settings, usage, where data is stored, retention, deleting an organization or an account, feedback |

## Elsewhere in the repository

Owned by other parts of the project. Linked, not duplicated. Some are being written alongside these
guides; if a link is missing, the document does not exist yet.

| Document | Covers |
|---|---|
| [docs/API.md](../API.md), [docs/openapi.json](../openapi.json) | Every route |
| docs/ARCHITECTURE.md | Components, request lifecycle, data model, cost |
| docs/THREAT-MODEL.md | Threats, controls, what is not covered |
| docs/ALERTS.md | Observe and alert in full |
| docs/DEPLOYMENT.md | Deploying, secrets, rollback |
| SDK-TESTING-GUIDE.md, SDK-TEST-REPORT.md | Test commands and results |
| [CHANGELOG.md](../../CHANGELOG.md) | What changed |
| [CONTRIBUTING.md](../../CONTRIBUTING.md), [CODE_OF_CONDUCT.md](../../CODE_OF_CONDUCT.md) | Setting up, running the checks, reporting bugs, proposing changes |
| [docs/legal](../legal) | Drafts of the alpha terms and the privacy notice. Not reviewed by a lawyer and not in force |
