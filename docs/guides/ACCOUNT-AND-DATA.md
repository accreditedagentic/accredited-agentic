# Account and data

Managing your account and organization, what the service stores and where, how long it keeps it, how to
delete it, and how to send feedback.

This is a free developer alpha. Use test data only: do not send real customer data, secrets or personal
information through the SDK. The privacy notice and terms on the site are drafts that have not had legal
review.

## Your account

| Task                | Where                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Create an account   | `/sign-up`: name, email address, a password of at least 10 characters                                                          |
| Confirm your email  | The link in the confirmation email. Until then the account cannot change anything (`403 EMAIL_NOT_VERIFIED`)                   |
| Sign in             | `/sign-in`, email and password. There is no multi-factor sign-in                                                               |
| Reset a password    | **Forgot password** on the sign-in page sends a reset link                                                                     |
| Notification email  | **Settings → Notifications**: email for approvals and for incidents, each on or off. In-app notifications cannot be turned off |
| Delete your account | **Settings**. See [Deleting data](#deleting-data)                                                                              |

Sign-in is handled by Firebase Authentication. The service never sees or stores your password.

## Your organization

An organization holds agents, policies, keys, events and members. Whoever creates it is its owner.

| Task                                            | Who                                                              | Where                                                       |
| ----------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------- |
| Change the name or time zone                    | Owner, admin                                                     | **Settings**                                                |
| Invite a person, change a role, remove a member | Owner                                                            | **Settings → Members**                                      |
| Set how long gateway records are kept           | Owner, admin to lengthen; owner with a recent sign-in to shorten | **Settings**                                                |
| Turn the optional AI check on or off            | Owner, admin                                                     | **Settings**. See [AI reviewer](AI-REVIEWER.md)             |
| Suspend every agent at once                     | Owner                                                            | [Agent registration](AGENT-REGISTRATION.md#agent-lifecycle) |
| Delete the organization                         | Owner                                                            | **Settings**. See [Deleting data](#deleting-data)           |

There are six roles: owner, admin, approver, operator, auditor and developer. What each may do is in
[Security architecture](SECURITY-ARCHITECTURE.md#roles).

## Usage

**Settings** shows the organization's plan and what it has used: events this month against the plan's
monthly limit, and agents and policies against their limits. The same figures come from `GET /api/v1/usage`.

| Free plan (Observe)        | Limit          | When it is reached                                                                                            |
| -------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------- |
| Agents                     | 2              | Registering another answers `402 PLAN_LIMIT`                                                                  |
| Policies                   | 3              | Creating another answers `402 PLAN_LIMIT`                                                                     |
| Reported events            | 10,000 a month | `flush` answers `429 QUOTA_EXCEEDED` until the month ends. Gateway decisions are not counted and keep working |
| History of reported events | 7 days         | Older reported events are deleted                                                                             |

The alpha is free. Paid plans are described on the pricing page as launch assumptions; no payment is taken.

## What is stored

Per organization:

- Members: email address, display name, role.
- Agents: name, stated purpose, provider, model version, status.
- API keys: a SHA-256 hash, a label, a short prefix and when the key was last used. Never the key itself.
- Policies and every published version.
- Events the SDK sends: type, tool, action, resource reference, a summary of up to 160 characters, amount
  and currency, and flat parameters after redaction. The full schema is in
  [Activity and logging](ACTIVITY-AND-LOGGING.md#what-the-sdk-sends).
- Gateway requests, approvals and the tool's receipt.
- Incidents, notifications, exported reports and usage counters.
- Feedback you send (below).

Operational logs hold one line per API request: a correlation id, the method, the route as declared, the
status, the duration, the kind of caller, the ids of the organization, agent, key and user, the error code,
and a keyed daily hash of the caller's address. They never hold a key, a request body or a query string.

What is not stored: API keys in readable form, passwords, tool credentials, and prompts or model outputs,
unless an agent itself puts them into a summary or a parameter. `wrap` never sends a function's arguments
unless your `describe` function returns them. Redaction is by parameter name; free text is not scanned.

More detail, including what the optional AI check sends to Anthropic: [Trust](../TRUST.md).

## Where it is stored

| Data                                                                   | Where                                                       |
| ---------------------------------------------------------------------- | ----------------------------------------------------------- |
| Organizations, agents, policies, events, requests, incidents, feedback | Cloud Firestore, in the `nam5` multi-region (United States) |
| Sign-in accounts                                                       | Firebase Authentication                                     |
| Exported report files                                                  | Cloud Storage for Firebase                                  |
| The API, the gateway and scheduled jobs                                | Cloud Functions in `us-central1`                            |
| The site                                                               | Firebase Hosting                                            |

All of it is one Firebase and Google Cloud project. Other providers receive data only when the matching
feature is used: Resend delivers notification email, and Anthropic receives flagged reports only when an
organization has turned the AI check on.

There is no choice of region, and backups are not configured for the alpha: treat the service as a place
for test data that may be lost.

## Retention

A scheduled job runs once a day and deletes by age.

| Data                                                                                    | Kept for                                                                                                              |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Events reported by an agent (`wrap`, `observe`)                                         | The plan's history window: 7 days on the free plan (90 and 365 on the paid plans)                                     |
| Gateway requests, approvals and the events about them                                   | The organization's retention setting: 30 to 2,555 days, 400 by default, and never less than the plan's history window |
| Notifications                                                                           | 90 days                                                                                                               |
| Hourly usage counters                                                                   | 35 days                                                                                                               |
| The AI check's sentence on an incident                                                  | Removed after the organization's retention period. The incident and its rule findings stay                            |
| Review-queue entries (report summaries waiting for, or set aside from, the alert check) | 30 days                                                                                                               |
| Records of email sent (recipient and subject)                                           | 30 days                                                                                                               |

Shortening the retention setting takes effect at the next daily run, with no waiting period, and what is
deleted cannot be recovered. Nothing in the dashboard deletes a single event.

## Deleting data

| What               | How                                                                 | Effect                                                                                                                                              |
| ------------------ | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| One key            | **Revoke** on the agent's page or **Developers**                    | The key stops working. Its record stays                                                                                                             |
| One agent's access | **Suspend agent**                                                   | Every gateway request from it is refused. Its events stay until retention removes them                                                              |
| An organization    | **Settings**, as the owner: type the organization's name to confirm | The organization and what it holds are deleted: agents, keys, policies, events, requests, approvals, incidents and memberships. It cannot be undone |
| Your account       | **Settings**: confirm the deletion                                  | Your sign-in account and profile are deleted. It cannot be undone                                                                                   |

Organization and account deletion are new in the alpha. Before you rely on them, note:

- Email already delivered stays in the recipients' mailboxes.
- If the AI check was on, text already sent to Anthropic is not recalled by deleting here.
- Operational logs hold ids, not content. They are not removed by these actions and expire with the log
  store's own retention.
- There is no single-event or single-agent delete.

If deletion in the dashboard does not work for you, say so through the feedback form.

## Feedback

The dashboard has a **Feedback** dialog. Choose a kind and write a message of up to 4,000 characters.

| Kind          | For                                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------ |
| `bug`         | Something does not work as documented                                                                              |
| `integration` | A problem connecting an agent or using an SDK                                                                      |
| `feature`     | Something you need that is missing                                                                                 |
| `docs`        | A guide that is wrong, unclear or missing                                                                          |
| `security`    | A security concern. For a vulnerability, follow [SECURITY.md](../../SECURITY.md) and do not post details in public |
| `general`     | Anything else                                                                                                      |

What is sent with it: the kind, your message and the page you were on, from your signed-in account.
Your email address is stored with the feedback only if you say that you may be contacted.
Do not paste an API key into feedback.

For a bug, include what [Troubleshooting](TROUBLESHOOTING.md#still-stuck) lists: the SDK and its version,
the error's `code`, `status`, `category` and `correlationId`.
