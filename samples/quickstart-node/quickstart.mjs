// Accredited Agentic quickstart (Node 20+). A complete, monitored and enforced agent run in one file.
//
//   AA_API_KEY=aa_sbx_...  node quickstart.mjs
//
// Needs the local stack (`npm run dev` in the Accredited Agentic repository) and a sandbox agent key for
// the seeded "Collections" agent: copy it from .runtime/sandbox.json, or issue one on the dashboard's
// Developers page. Everything it touches is fictional sandbox data.
import { init, AccreditedError } from '@accreditedagentic/sdk'

const apiKey = process.env.AA_API_KEY
if (!apiKey) {
  console.error('Set AA_API_KEY to a sandbox agent key (it starts with aa_sbx_).')
  process.exit(2)
}
const aa = init({
  baseUrl: process.env.AA_BASE_URL ?? 'http://127.0.0.1:8791',
  apiKey,
  onError: (e) => console.error('telemetry problem:', e.message),
})
const run = Date.now().toString(36)
const show = (label, s) =>
  console.log(
    `${label.padEnd(26)} ${s.decision.padEnd(17)} ${s.status.padEnd(17)} ${s.execution.receiptId ?? s.reasonCode}`,
  )

try {
  // 1. Monitoring only: report what the agent is doing. This records; it cannot stop anything.
  aa.observe({
    type: 'action.attempted',
    tool: 'sandbox_billing',
    action: 'invoice.read',
    resourceRef: 'inv_2084',
  })

  // 2. Enforced: ask first, then let the gateway run the tool. A $45 refund is inside the $250 limit.
  const small = await aa.authorize({
    requestId: `quickstart-${run}-small`,
    tool: 'sandbox_billing',
    action: 'invoice.refund',
    resourceId: 'inv_2084',
    amountMinor: 4500,
    currency: 'USD',
    reason: 'Quickstart: small refund',
  })
  show('$45 refund', small.status === 'AUTHORIZED' ? await aa.execute(small.id) : small)

  // 3. A policy violation: $450 is over the limit, so a person has to decide. Nothing runs.
  const large = await aa.authorize({
    requestId: `quickstart-${run}-large`,
    tool: 'sandbox_billing',
    action: 'invoice.refund',
    resourceId: 'inv_2085',
    amountMinor: 45000,
    currency: 'USD',
    reason: 'Quickstart: refund over the limit',
  })
  show('$450 refund', large)
  // After a few runs the answer becomes DENY / CAP_EXCEEDED: held requests count against the agent's
  // spend cap. That is the policy working. `npm run seed:reset` starts the sandbox afresh.

  // 4. A prohibited action is refused outright.
  const blocked = await aa.authorize({
    requestId: `quickstart-${run}-export`,
    tool: 'sandbox_billing',
    action: 'customers.export',
  })
  show('customer export', blocked)

  aa.observe({
    type: 'action.completed',
    tool: 'sandbox_billing',
    action: 'invoice.read',
    resourceRef: 'inv_2084',
  })
  const sent = await aa.flush()
  console.log(`\n${sent.accepted} monitoring events delivered.`)
  console.log('See them, and approve or deny the $450 request, at http://127.0.0.1:5183/dashboard/activity')
  const ok =
    small.decision === 'ALLOW' &&
    large.decision !== 'ALLOW' &&
    blocked.decision === 'DENY' &&
    sent.accepted === 2
  await aa.close()
  process.exit(ok ? 0 : 1)
} catch (e) {
  if (e instanceof AccreditedError) {
    const hint =
      e.code === 'NETWORK'
        ? 'Is the local stack running? Start it with `npm run dev`.'
        : e.status === 401
          ? 'The key was not accepted. Keys are shown once; issue a new one on the Developers page.'
          : e.status === 403
            ? 'This key cannot do that. Use an agent key, not a developer key.'
            : ''
    console.error(`${e.code} (${e.status}): ${e.message} ${hint}`)
  } else console.error(e)
  process.exit(1)
}
