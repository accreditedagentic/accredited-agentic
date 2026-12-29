// Accredited Agentic quickstart in TypeScript (Node 20+). The same run as quickstart.mjs, with types.
//
//   npx tsc -p quickstart-node && AA_API_KEY=aa_sbx_... node quickstart-node/dist/quickstart.js
//
// Needs a sandbox agent key for an agent whose policy allows small refunds on `sandbox_billing`, holds
// large ones and denies exports: the seeded "Collections" agent on the local stack is one.
import { init, AccreditedError, type ActionState, type AuthorizeRequest } from '@accreditedagentic/sdk'

const apiKey = process.env.AA_API_KEY
if (!apiKey) {
  console.error('Set AA_API_KEY to a sandbox agent key (it starts with aa_sbx_).')
  process.exit(2)
}
const aa = init({
  baseUrl: process.env.AA_BASE_URL ?? 'http://127.0.0.1:8791',
  apiKey,
  onError: (e: Error) => console.error('telemetry problem:', e.message),
})
const run = Date.now().toString(36)
const show = (label: string, s: ActionState): void =>
  console.log(
    `${label.padEnd(26)} ${s.decision.padEnd(17)} ${s.status.padEnd(17)} ${s.execution.receiptId ?? s.reasonCode}`,
  )

/** Ask first; run through the gateway only when the answer is ALLOW. Returns the final state. */
async function governed(request: AuthorizeRequest): Promise<ActionState> {
  const state = await aa.authorize(request)
  return state.status === 'AUTHORIZED' ? aa.execute(state.id) : state
}

try {
  // Monitoring only: this records what the agent says it did. It cannot stop anything.
  aa.observe({
    type: 'action.attempted',
    tool: 'sandbox_billing',
    action: 'invoice.read',
    resourceRef: 'inv_2084',
  })

  const small = await governed({
    requestId: `quickstart-ts-${run}-small`,
    tool: 'sandbox_billing',
    action: 'invoice.refund',
    resourceId: 'inv_2084',
    amountMinor: 4500,
    currency: 'USD',
    reason: 'Quickstart: small refund',
  })
  show('$45 refund', small)

  // Over the automatic limit: held for a person (or refused once the spend cap is used). Nothing runs.
  const large = await governed({
    requestId: `quickstart-ts-${run}-large`,
    tool: 'sandbox_billing',
    action: 'invoice.refund',
    resourceId: 'inv_2085',
    amountMinor: 45000,
    currency: 'USD',
    reason: 'Quickstart: refund over the limit',
  })
  show('$450 refund', large)

  const blocked = await governed({
    requestId: `quickstart-ts-${run}-export`,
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
  const ok =
    small.status === 'EXECUTED' &&
    small.execution.receiptId !== null &&
    large.decision !== 'ALLOW' &&
    blocked.decision === 'DENY' &&
    sent.accepted === 2
  await aa.close()
  process.exit(ok ? 0 : 1)
} catch (e) {
  if (e instanceof AccreditedError) console.error(`${e.code} (${e.status}): ${e.message}`)
  else console.error(e)
  process.exit(1)
}
