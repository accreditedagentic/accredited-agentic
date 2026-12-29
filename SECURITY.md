# Security policy

How to report a vulnerability in Accredited Agentic: the hosted service at
`https://accreditedagentic.web.app` and the SDKs in this repository.

## Status of the project

Accredited Agentic is a free developer alpha. It has had **no external security audit, no penetration test
and no compliance assessment**, and holds no certification. What it protects and what it does not are
described in [docs/TRUST.md](docs/TRUST.md) and [KNOWN-LIMITATIONS.md](KNOWN-LIMITATIONS.md). Something
listed there is not a new finding, but a way to make it worse than described is.

## Reporting

Use **Report a vulnerability** under this repository's
[Security tab](https://github.com/accreditedagentic/accredited-agentic/security/advisories/new). The
report is private.

A signed-in user can also send it through the **Feedback** dialog in the dashboard with the kind
`security`. Do not paste an API key into either.

Do not open a public issue, and do not include a working exploit, a credential or anyone's personal data in
a public place.

Include, as far as you can:

- What is affected: the route, SDK function or page, and the version.
- What an attacker gains: for example reading another organization's data, running a denied action,
  reusing an approval, or recovering a key.
- Steps to reproduce, with the request and the response. A `correlationId` from an error response helps.
- How you would like to be credited, or that you would rather not be.

## What to expect

These are intentions, not a service-level commitment. The project is small and has no on-call rotation. We
aim to acknowledge a report within a few days, to tell you whether we can reproduce it, and to tell you
when it is fixed.

## Out of scope

- An agent calling a tool directly with a credential it holds itself. This is the documented boundary of
  the product, not a vulnerability.
- Agent-reported events (`observe`, `wrap`) being incomplete or untrue. They are labelled as
  agent-reported for that reason.
- Denial of service by volume, automated scanner output without a demonstrated impact, missing
  best-practice headers without an attack, and social engineering.
- Third-party services. Report those to their owners.

## Testing rules

- Test only with your own account and your own data on the hosted service. Do not access, change or delete
  data that is not yours, and do not degrade the service for others.
- If you come across someone else's data, stop, do not keep it, and tell us.

We do not intend to take legal action against someone who finds and reports a problem in good faith and
within these rules. This statement is not a legal agreement, does not bind third parties, and does not
authorize anything the law forbids.

## Supported versions

Only the latest version of each SDK is maintained. There are no backports.
