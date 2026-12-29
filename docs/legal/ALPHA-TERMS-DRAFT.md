# Alpha terms (draft)

> **DRAFT — not reviewed by a lawyer; not in force.** This is a working text for the founder to review.
> It binds nobody until it has had legal review and has been published as the terms of the service. Every
> `[TO BE DECIDED BY FOUNDER]` is an open decision.

These terms would cover the free developer alpha of Accredited Agentic: the hosted service at
`https://accreditedagentic.web.app`, the SDKs and the documentation.

**Provider:** [TO BE DECIDED BY FOUNDER: legal entity]  
**Address:** [TO BE DECIDED BY FOUNDER: business address]  
**Contact:** [TO BE DECIDED BY FOUNDER: contact address]  
**Effective date:** [TO BE DECIDED BY FOUNDER]

## 1. What the alpha is

Accredited Agentic lets you register AI agents, have them report what they do, be alerted about those
reports, and, for tools connected to its gateway, apply a policy before an action runs.

The alpha is unfinished software offered so that developers can try it and tell us what is wrong with it.

- **Monitoring only reports.** Events sent through the SDK are the agent's own account. The service does
  not verify them and cannot stop the actions they describe.
- **Enforcement is limited to the gateway.** A policy is applied only to actions sent through the gateway,
  and today only sandbox tools with fictional data are connected to it. The service cannot stop an agent
  that acts through any other path.
- Registering an agent is not a certification, accreditation or endorsement of that agent.
- The service has not been independently audited and holds no certification.

The current list of what it does not do is in `KNOWN-LIMITATIONS.md`.

## 2. Free, with no service level

The alpha is free. There is no commitment to availability, performance, support or response times.
Limits on agents, policies, events and history apply as shown in the dashboard and may change.

## 3. Test data only

Use the alpha with test data. Do not send real customer data, personal data you are not entitled to
share, payment card data, health data, credentials, or secrets through the SDK, the API, the dashboard or
the feedback form.

There are no configured backups. Data may be lost, and may be deleted when the alpha changes or ends.

## 4. It may change or end

We may change, limit, suspend or end the alpha, or any part of it, at any time, including in ways that
break an existing integration. We will try to give notice in the dashboard or the changelog. We may
suspend or remove an account or organization that breaks these terms or puts the service or other users
at risk.

You may stop using the alpha at any time and delete your organization and your account in **Settings**.

## 5. Your account and keys

You are responsible for what is done with your account and with the API keys issued in your
organization. Keep keys secret and revoke any key that may have been exposed. You must be able to enter
into these terms on behalf of the organization you create.

[TO BE DECIDED BY FOUNDER: minimum age and whether personal (non-business) use is allowed.]

## 6. Acceptable use

Do not:

- break the law or infringe anyone's rights with the service;
- try to access data that is not yours, or get around authentication, rate limits or plan limits;
- probe or attack the hosted service outside the rules in `SECURITY.md`;
- send volumes of traffic meant to degrade the service for others;
- send malware, or content that is unlawful to store or transmit;
- use the service to make decisions about people that have legal or similarly significant effects, or
  rely on it as the only control over an agent that can cause real-world harm;
- resell the alpha or present it as certified, audited or accredited.

## 7. The software

The SDKs and other code are provided for use with the alpha.
[TO BE DECIDED BY FOUNDER: the licence. The `LICENSE` files in the SDK packages currently say that no
licence has been chosen and no permission is granted. These terms need either a licence or a limited
permission to install and use the SDKs with the service before the alpha is opened.]

## 8. Your data

You keep whatever rights you have in the data you send. You give us permission to store and process it
to run the service for you, as described in the privacy notice. If your organization turns on the
optional AI check, flagged reports are sent to the model provider named in the privacy notice.

## 9. Feedback

If you send feedback, suggestions or bug reports, you give us a perpetual, worldwide, royalty-free
permission to use them to improve the product, without any obligation to you. Do not send feedback that
contains confidential information you cannot share.

## 10. No warranty

The alpha is provided "as is" and "as available", without warranties of any kind, express or implied,
including fitness for a particular purpose, merchantability, non-infringement, security, accuracy and
uninterrupted operation, to the extent the law allows. In particular we do not promise that the service
will detect, report or prevent any action by an agent.

## 11. Limit of liability

[TO BE DECIDED BY FOUNDER, WITH LEGAL ADVICE: the limitation of liability and its cap. A free alpha
would usually exclude indirect and consequential loss and cap total liability at a small fixed amount, to
the extent the law allows. Some liability cannot be excluded in some places.]

## 12. Changes to these terms

We may change these terms. We will post the new version and its date. Continuing to use the alpha after a
change means you accept it.

## 13. Governing law and disputes

**Governing law:** [TO BE DECIDED BY FOUNDER]  
**Courts or dispute process:** [TO BE DECIDED BY FOUNDER]

## 14. Contact

[TO BE DECIDED BY FOUNDER: contact address for questions about these terms.]

---

Notes for the founder (remove before publishing):

- The terms page in the web app (`apps/web/src/public/TermsPage.vue`) is a separate, older draft. It
  mentions paid subscriptions and gives `legal@accreditedagentic.com` as a contact; check that mailbox
  exists before it is shown to the public. Decide which text is the one users agree to, and whether
  sign-up records their agreement.
- Section 6 refers to the testing rules in `SECURITY.md`, which currently ask people not to test against
  a hosted environment without written permission. Decide whether testing your own organization on the
  hosted alpha is allowed.
