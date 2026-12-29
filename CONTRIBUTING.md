# Contributing

Thank you for looking. This repository holds the SDKs, samples and documentation of Accredited Agentic, a
free developer alpha maintained by a very small team. There is no commitment on response times.

## Before you start

- **Security problems do not go in issues or pull requests.** Follow [SECURITY.md](SECURITY.md).
- **Licence.** Everything here is Apache-2.0. A contribution is accepted under the same licence.
- Open an issue before doing substantial work, so it is not wasted.
- The platform (API, gateway, dashboard) is developed elsewhere. A bug in the hosted service is welcome as
  an issue here; its code is not in this repository.

## Set up and check

```bash
npm install
npm test          # TypeScript SDK unit tests
npm run build     # builds packages/sdk-typescript/dist

cd packages/sdk-python
python3 -m venv .venv && .venv/bin/pip install -e . pytest
.venv/bin/python -m pytest
```

Neither suite needs an account, a key or the network.

## Changes

- A change in behaviour comes with a test. A change to one SDK has its counterpart in the other, or the
  pull request says why not.
- Neither SDK has a runtime dependency. Please keep it that way.
- Documentation describes only what exists. No claim of an audit, a certification, compliance or a
  security guarantee.
- No secrets, keys, `.env` files or personal data in a commit.
- TypeScript: no semicolons, single quotes, 110 columns. Python: `ruff` and `mypy` clean.

## Conduct

See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
