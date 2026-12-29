# Samples

Two small agents and a set of policy examples. They use the SDK as an installed package.

| Folder | Shows | Runs as |
|---|---|---|
| [quickstart-node](quickstart-node) | Basic TypeScript agent: observe, authorize, execute, a held request, a denial | `node quickstart-node/quickstart.mjs` |
| [quickstart-python](quickstart-python) | The same in Python | `python quickstart-python/quickstart.py` |
| [policies](policies) | Four policy documents with example requests and expected answers | `node policies/check.mjs` |

## Set up

```bash
npm install
npm install --no-save https://accreditedagentic.web.app/sdk/aa-sdk-0.2.0.tgz

python3 -m venv .venv
.venv/bin/pip install https://accreditedagentic.web.app/sdk/accredited_agentic-0.2.0-py3-none-any.whl
```

## Run

The samples default to a local address. Point them at the hosted service and give them the key of an agent
you registered in the dashboard, connected to `sandbox_billing` with the starter policy
([Getting started](../docs/guides/GETTING-STARTED.md)):

```bash
export AA_BASE_URL=https://accreditedagentic.web.app
export AA_API_KEY=aa_sbx_…
node quickstart-node/quickstart.mjs
.venv/bin/python quickstart-python/quickstart.py
node policies/check.mjs
```

Everything the sandbox tools touch is fictional: fictional invoices, fictional money.

Some sample READMEs mention a "local stack" and `npm run` commands. Those belong to the platform's own
development environment, which is not in this repository; use the hosted service as above.

If something fails: [Troubleshooting](../docs/guides/TROUBLESHOOTING.md).
