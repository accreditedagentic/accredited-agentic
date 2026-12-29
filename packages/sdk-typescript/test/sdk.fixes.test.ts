// Regression tests for five defects found in review of 0.2.0. Each failed before its fix.
import { describe, expect, it } from 'vitest'
import { AccreditedError, init, requireExecuted, type ActionState, type FetchLike } from '../src/index'

const KEY = 'aa_sbx_SECRETKEYVALUE'
const state = { id: 'req_1', requestId: 'r-1', decision: 'ALLOW', reasonCode: 'OK', status: 'EXECUTED' }
const raisedBy = (run: () => unknown): AccreditedError => {
  try {
    run()
  } catch (e) {
    return e as AccreditedError
  }
  throw new Error('expected an error')
}

describe('base URL', () => {
  it.each(['https://gw.test?', 'https://gw.test#', 'https://gw.test/?', 'https://gw.test/api/v1#'])(
    'refuses %s, which would send every request to the site root',
    (baseUrl) => {
      expect(raisedBy(() => init({ baseUrl, apiKey: KEY })).code).toBe('CONFIG')
    },
  )
})

describe('requireExecuted', () => {
  it('does not say "has not run" for EXECUTED without a confirmed outcome', () => {
    const e = raisedBy(() => requireExecuted(state as unknown as ActionState))
    expect(e.code).toBe('OUTCOME_UNCERTAIN')
    expect(e.category).toBe('uncertain_outcome')
  })

  it('still returns the state when the outcome is confirmed', () => {
    const done = { ...state, execution: { outcome: 'succeeded', receiptId: 'r', result: null, error: null } }
    expect(requireExecuted(done as unknown as ActionState)).toBe(done)
  })
})

describe('timeout', () => {
  it('ends the call when the supplied fetch ignores the abort signal', async () => {
    const never: FetchLike = () => new Promise(() => undefined)
    const c = init({ baseUrl: 'https://gw.test', apiKey: KEY, fetch: never, maxRetries: 0, timeoutMs: 50 })
    await expect(c.getStatus('req_1')).rejects.toMatchObject({ code: 'TIMEOUT' })
  })

  it('ends the call when the body never finishes arriving', async () => {
    const stuck: FetchLike = async () => ({ ok: true, status: 200, json: () => new Promise(() => undefined) })
    const c = init({ baseUrl: 'https://gw.test', apiKey: KEY, fetch: stuck, maxRetries: 0, timeoutMs: 50 })
    await expect(c.getStatus('req_1')).rejects.toMatchObject({ code: 'TIMEOUT' })
  })

  it('does not leave an unhandled rejection when the fetch fails after the deadline', async () => {
    const late: FetchLike = () => new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 120))
    const c = init({ baseUrl: 'https://gw.test', apiKey: KEY, fetch: late, maxRetries: 0, timeoutMs: 30 })
    await expect(c.getStatus('req_1')).rejects.toMatchObject({ code: 'TIMEOUT' })
    await new Promise((r) => setTimeout(r, 150))
  })
})
