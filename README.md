# Accredited Agentic

Oversight for AI agents: see what an agent did, set rules for what it may do, and get alerted when
something needs a person. This repository holds the developer side of it: the TypeScript and Python SDKs,
examples and the documentation.

**Status: free developer alpha.** No independent audit, no certification, no service-level commitment. The
service can change or lose data. Read [KNOWN-LIMITATIONS.md](KNOWN-LIMITATIONS.md) before relying on it.

## Start in five minutes

1. Create a free account at <https://accreditedagentic.web.app> and follow **Get started**: it registers
   an agent and shows its key once.
2. Install the SDK. TypeScript is on npm; Python is not on PyPI yet, so it installs from the site:

   ```bash
   npm install @accreditedagentic/sdk
   ```

   ```bash
   python3 -m pip install https://accreditedagentic.web.app/sdk/accredited_agentic-0.2.0-py3-none-any.whl
   ```

   Checksum of the wheel: <https://accreditedagentic.web.app/sdk/SHA256SUMS.txt>.
3. Put the key in `AA_API_KEY` and wrap the functions your agent calls as tools:

   ```ts
   import { init } from '@accreditedagentic/sdk'

   const aa = init() // key from AA_API_KEY

   const refund = aa.wrap('billing', 'invoice.refund', refundInvoice)
   await refund('inv_3001', 10_000) // runs refundInvoice as before, and reports the call
   await aa.flush()
   ```

   ```python
   from accredited_agentic import init

   aa = init()  # key from AA_API_KEY

   refund = aa.wrap("billing", "invoice.refund", refund_invoice)
   refund("inv_3001", 10_000)
   aa.flush()
   ```

4. Open **Activity** in the dashboard: the call is there.

`wrap` and `observe` only report. They block nothing. To have a rule enforced, the agent asks first with
`authorize` and the action runs through the gateway; today that works for the sandbox tools only. What can
and cannot be prevented is set out in [docs/TRUST.md](docs/TRUST.md).

## What is here

| Path | Contents |
|---|---|
| [packages/sdk-typescript](packages/sdk-typescript) | `@accreditedagentic/sdk` 0.2.0: source, tests, README with the full reference. Node 20 or later, no dependencies |
| [packages/sdk-python](packages/sdk-python) | `accredited-agentic` 0.2.0: source, tests, README. Python 3.9 or later, no dependencies |
| [samples](samples) | Two quickstart agents and four policy documents with expected answers |
| [docs/guides](docs/guides/README.md) | The guides, also published at <https://accreditedagentic.web.app/docs> |
| [docs/API.md](docs/API.md) | The HTTP API |
| [docs/TRUST.md](docs/TRUST.md) | What is collected, what is enforced, and what is not |

The platform itself (API server, gateway, dashboard) is not in this repository and is not open source.
The `aa` command-line tool described in [docs/guides/CLI.md](docs/guides/CLI.md) is not published here yet.

## Build and test

```bash
npm install
npm test                 # TypeScript SDK unit tests
npm run build            # packages/sdk-typescript/dist

cd packages/sdk-python
python3 -m venv .venv && .venv/bin/pip install -e . pytest
.venv/bin/python -m pytest
```

## Help, bugs and security

- Something not working: [Troubleshooting](docs/guides/TROUBLESHOOTING.md), then an
  [issue](https://github.com/accreditedagentic/accredited-agentic/issues/new/choose).
- A vulnerability: do not open an issue. See [SECURITY.md](SECURITY.md).
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

Apache-2.0. See [LICENSE](LICENSE).
