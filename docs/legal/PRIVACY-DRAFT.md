# Privacy notice (draft)

> **DRAFT — not reviewed by a lawyer; not in force.** This is a working text for the founder to review.
> It describes what the software does as of version 0.2.0, checked against the code. It is not yet a
> binding notice. Every `[TO BE DECIDED BY FOUNDER]` is an open decision.

This notice would cover the free developer alpha of Accredited Agentic at
`https://accreditedagentic.web.app`.

**Who is responsible for your data:** [TO BE DECIDED BY FOUNDER: legal entity]  
**Address:** [TO BE DECIDED BY FOUNDER: business address]  
**Privacy contact:** [TO BE DECIDED BY FOUNDER: contact address]  
**Effective date:** [TO BE DECIDED BY FOUNDER]

The alpha is for test data. Please do not send real customer data, personal data or secrets through the
SDK. What you send is stored as described below.

## What we collect

| Data                        | What it is                                                                                                                                                                                                        | Where it comes from          |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Account                     | Your name, email address and password. The password is handled by Firebase Authentication; our servers do not receive or store it                                                                                 | You, at sign-up              |
| Organization                | Its name and time zone, its members with their roles, invitations (the invited email address), settings                                                                                                           | You and other members        |
| Agents and keys             | An agent's name, stated purpose, provider and model version; for each API key a hash, a label, a short prefix, who issued it and when it was last used                                                            | Members of the organization  |
| Policies                    | The policy documents you write and every published version                                                                                                                                                        | Members                      |
| Events the SDK sends        | For each event: its type, tool and action names, a resource reference, a summary of up to 160 characters, an amount and currency, a few flat parameters, the agent's timestamp                                    | Your agent, through the SDK  |
| Gateway requests            | The tool, action, resource, recipient, amount, reason, allowed parameters, the decision, any approval (who decided and the reason they gave) and the tool's receipt                                               | Your agent and your members  |
| Incidents and notifications | Alerts raised from the above, who handled them and their notes                                                                                                                                                    | The service and your members |
| Feedback                    | The kind, your message, the page you sent it from, and your email address only if you agree to be contacted                                                                                                       | You                          |
| Operational logs            | One line per API request: an id for the request, the method, the route, the status, the duration, the ids of the organization, agent, key and user, the error code, and a keyed daily hash of the network address | Automatically                |
| Email records               | For each email the service sends: the recipient and the subject                                                                                                                                                   | Automatically                |

The browser stores your sign-in session and which organization you last opened. The dashboard has no
advertising or analytics trackers.

[TO BE DECIDED BY FOUNDER: confirm that no analytics is added before launch, and whether funnel
measurement of onboarding steps is described here. The server records when an organization first
registers an agent, issues a key and sends an event.]

## What we do not collect

- API keys in readable form. A key is shown once; only its SHA-256 hash is stored.
- Credentials for your tools.
- Prompts, model outputs or model reasoning. The SDK does not read them. They are stored only if your
  agent itself writes them into an event's summary or parameters.
- The arguments of a function you wrap with the SDK's `wrap`, unless your own `describe` function returns
  them.
- Request bodies, query strings or keys in operational logs. Network addresses are logged only as a keyed
  hash that changes each day.
- Payment details. The alpha is free and takes no payment.

The SDK removes parameters whose names look sensitive (for example `password`, `token`, `secret`), and
the server keeps only a short list of fields per action. Neither scans free text: something written into
a summary is stored as written.

## What we use it for

- To run the service for your organization: showing activity, evaluating policies, routing approvals,
  raising alerts and producing reports.
- To send service email: confirming your address, password resets, invitations, and alerts you have
  not turned off.
- To keep the service secure and working: rate limiting, investigating errors and abuse.
- To improve the product, using feedback you send and aggregate usage.

[TO BE DECIDED BY FOUNDER, WITH LEGAL ADVICE: the legal bases for processing, if a law that requires
them applies.]

We do not sell personal information and do not use your data for advertising.

## Who else processes it

| Provider                           | What for                                                                                                                                                                                                    | When                                                                                           |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Google Cloud and Firebase (Google) | Hosting, the database (Cloud Firestore), sign-in (Firebase Authentication, which also sends the address-confirmation and password-reset emails), file storage, the servers that run the API, and their logs | Always                                                                                         |
| Resend                             | Delivering invitation and notification email. An alert email contains the alert's title and summary, which include text your agent reported                                                                 | When the service sends you email                                                               |
| Anthropic (the Claude API)         | An optional second opinion on agent-reported activity that a rule has already flagged                                                                                                                       | **Only if an owner or admin of your organization turns the AI check on.** It is off by default |

When the AI check is on, what is sent is the agent's name and stated purpose and, for each flagged report,
its type, tool, action, amount and currency, its summary and the rule flags. Parameters, resource
references, member names and email addresses, keys and policies are not sent. A pattern filter replaces
email addresses, card-like numbers, keys and tokens first. It reduces what is sent and is not a guarantee:
ordinary words such as a person's name pass through.

[TO BE DECIDED BY FOUNDER: confirm that data processing terms are in place with each provider, and how
each provider's own retention of this data is described.]

## Where it is stored

The database is Cloud Firestore in Google's `nam5` multi-region, in the United States. The servers run in
`us-central1`, in the United States. There is no choice of region. If you are outside the United States,
your data is transferred there.

[TO BE DECIDED BY FOUNDER, WITH LEGAL ADVICE: international transfer terms, if required.]

## How long it is kept

A scheduled job runs once a day and deletes by age.

| Data                                                          | Kept for                                                                      |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Events reported by an agent through the SDK                   | The plan's history window: 7 days on the free plan                            |
| Gateway requests, approvals and the events about them         | The organization's retention setting: 30 to 2,555 days, 400 by default        |
| Notifications                                                 | 90 days                                                                       |
| Hourly usage counters                                         | 35 days                                                                       |
| Queue entries of the alert check (they hold report summaries) | 30 days                                                                       |
| The AI check's sentence on an incident                        | Until the organization's retention period has passed                          |
| Email records (recipient and subject)                         | 30 days                                                                       |
| Account, organization, agents, keys, policies, incidents      | Until you delete them, or the organization or account is deleted              |
| Feedback                                                      | [TO BE DECIDED BY FOUNDER: no retention period is implemented for feedback]   |
| Operational logs                                              | [TO BE DECIDED BY FOUNDER: the retention configured for Google Cloud Logging] |

No backups are configured for the alpha.

## Deleting your data

- An owner can delete their organization in **Settings** by typing its name. This removes the
  organization and what it holds.
- You can delete your account in **Settings**.
- An owner can shorten the retention setting; the next daily run deletes what is then too old.
- There is no way to delete a single event, request or agent.

Deleting does not recall email already delivered to a mailbox, or text already sent to Anthropic while
the AI check was on, and it does not remove operational log lines, which hold ids and not content.

[TO BE DECIDED BY FOUNDER: confirm exactly what organization deletion and account deletion remove once
that code is integrated (for example feedback, email records, files in storage, and what happens to an
organization when its only owner deletes their account), and correct this section to match.]

## Your choices and rights

You can see and change your profile and notification settings in **Settings**, and delete your data as
above. Depending on where you live you may have further rights, such as to get a copy of your data or to
object to some uses.

[TO BE DECIDED BY FOUNDER, WITH LEGAL ADVICE: the rights offered, how requests are made and answered, and
the complaint route.]

## Security

How the service protects data, and what it does not protect against, is described in `docs/TRUST.md` and
`KNOWN-LIMITATIONS.md`. The service has not been independently audited and holds no certification.
There is no multi-factor sign-in. To report a vulnerability, see `SECURITY.md`.

## Children

[TO BE DECIDED BY FOUNDER: minimum age. The service is intended for developers and is not directed at
children.]

## Changes

We will post changes to this notice with a new date.

## Governing law

[TO BE DECIDED BY FOUNDER]

---

Notes for the founder (remove before publishing):

- The privacy page in the web app (`apps/web/src/public/PrivacyPage.vue`) is a separate, older draft. It
  says there is no self-service way to delete a workspace, mentions Stripe, and gives
  `privacy@accreditedagentic.com` as a contact; check that mailbox exists. Bring the two texts into
  agreement before launch.
- Retention figures above were read from `packages/server/src/maintenance.ts` and the plan table in
  `packages/contracts/src/plans.ts`. Re-check them if either changes.
