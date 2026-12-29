// Run every policy example in this folder through POST /policies/simulate and compare the answers with
// the `expect` in the file. Nothing is stored and nothing is executed: simulate is pure evaluation.
//
//   AA_API_KEY=aa_sbx_... node policies/check.mjs
//
// Any agent or developer key works. Uses only `fetch`.
import { readdirSync, readFileSync } from 'node:fs'

const base = (process.env.AA_BASE_URL ?? 'http://127.0.0.1:8791').replace(/\/+$/, '')
const key = process.env.AA_API_KEY
if (!key) {
  console.error('Set AA_API_KEY to an agent or developer key.')
  process.exit(2)
}
let ok = true
for (const file of readdirSync(new URL('.', import.meta.url))
  .filter((f) => f.endsWith('.json'))
  .sort()) {
  const { name, doc, examples } = JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
  const response = await fetch(`${base}/api/v1/policies/simulate`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ doc, examples: examples.map(({ expect: _expect, ...example }) => example) }),
  })
  const body = await response.json()
  console.log(`\n${file}: ${name}`)
  if (!response.ok) {
    ok = false
    console.log(
      `FAIL ${body.error?.code}: ${body.error?.message} ${JSON.stringify(body.error?.details ?? '')}`,
    )
    continue
  }
  for (const warning of body.warnings) console.log(`     warning: ${warning}`)
  body.results.forEach((r, i) => {
    const [decision, reasonCode] = examples[i].expect
    const pass = r.decision === decision && r.reasonCode === reasonCode
    ok &&= pass
    console.log(
      `${pass ? 'ok  ' : 'FAIL'} ${r.label.padEnd(52)} ${r.decision} / ${r.reasonCode}` +
        (pass ? '' : `   expected ${decision} / ${reasonCode}`),
    )
  })
}
process.exit(ok ? 0 : 1)
