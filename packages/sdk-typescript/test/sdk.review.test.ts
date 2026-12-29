// Regression tests for the security review's SDK finding (SR-19): ids that change the request path, answers
// that declare an oversized body, and action answers that are malformed beyond `decision` and `status`.
// Everything here runs against a fake fetch: no server and no emulator. Each test failed before its fix.
import { describe, expect, it, vi } from 'vitest'
import { AccreditedError, init, isAccreditedError, type InitOptions } from '../src/index'

type Answer = { status: number; body?: unknown; headers?: Record<string, string> }

function server(answers: Answer[]) {
  const calls: Array<{ url: string; method: string; aborted: () => boolean }> = []
  const json = vi.fn()
  const fetch = vi.fn(async (url: string, request: RequestInit) => {
    calls.push({ url, method: request.method!, aborted: () => request.signal!.aborted })
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!
    const response = new Response(JSON.stringify(answer.body ?? {}), {
      status: answer.status,
      headers: answer.headers,
    })
    const read = response.json.bind(response)
    Object.defineProperty(response, 'json', { value: () => (json(), read()) })
    return response
  })
  return { calls, json, fetch: fetch as unknown as typeof globalThis.fetch }
}

const KEY = 'aa_sbx_SECRETKEYVALUE'
const state = {
  id: 'req_1',
  requestId: 'r-1',
  decision: 'ALLOW',
  reasonCode: 'POLICY_ALLOWED',
  status: 'AUTHORIZED',
  statusReason: null,
  approvalId: null,
  policyVersion: 3,
  policyVersionId: 'pv_3',
  expiresAt: '2027-01-01T00:00:00.000Z',
  execution: { outcome: 'not_started', receiptId: null, result: null, error: null },
  replayed: false,
}
const refund = { tool: 'sandbox_billing', action: 'invoice.refund', amountMinor: 100, currency: 'USD' }
const client = (s: ReturnType<typeof server>, extra: Partial<InitOptions> = {}) =>
  init({
    baseUrl: 'https://gw.test',
    apiKey: KEY,
    fetch: s.fetch,
    maxRetries: 0,
    batch: { flushIntervalMs: 0 },
    ...extra,
  })
const raised = async (promise: Promise<unknown>): Promise<AccreditedError> => {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  )
  if (!isAccreditedError(error)) throw new Error(`expected an AccreditedError, got ${String(error)}`)
  return error
}

describe('ids that would change the request path', () => {
  // Before: '..' was sent as /api/v1/actions/.., which a URL parser resolves to /api/v1/ (and
  // '../events/batch' style siblings for execute), with the key attached.
  it.each([
    ['a single dot', '.'],
    ['two dots', '..'],
    ['empty text', ''],
    ['half of a surrogate pair', '\ud800'],
    ['a number', 7],
    ['nothing', undefined],
    ['null', null],
  ])('refuses %s as an id before anything is sent', async (_name, id) => {
    const s = server([{ status: 200, body: state }])
    const c = client(s)
    const calls = [
      () => c.getStatus(id as string),
      () => c.execute(id as string),
      () => c.waitForOutcome(id as string, { timeoutMs: 1 }),
    ]
    for (const call of calls) {
      // A rejected promise, never a synchronous throw: `.catch()` on the call must see it.
      const e = await raised(call())
      expect([e.code, e.category, e.status, e.retryable]).toEqual(['INVALID_ID', 'invalid_request', 0, false])
    }
    expect(s.calls).toEqual([])
  })

  it.each([
    ['req_1', 'req_1'],
    ['...', '...'],
    ['.a', '.a'],
    ['../x', '..%2Fx'],
    ['%2e%2e', '%252e%252e'],
    ['a b?c#d', 'a%20b%3Fc%23d'],
  ])('still sends the id %s, as one path segment', async (id, segment) => {
    const s = server([{ status: 200, body: state }])
    const c = client(s)
    await c.getStatus(id)
    await c.execute(id)
    expect(s.calls.map((x) => `${x.method} ${x.url}`)).toEqual([
      `GET https://gw.test/api/v1/actions/${segment}`,
      `POST https://gw.test/api/v1/actions/${segment}/execute`,
    ])
    // The address that fetch would request is the one that was built: nothing is resolved away.
    for (const x of s.calls) expect(new URL(x.url).href).toBe(x.url)
  })
})

describe('an answer that declares an oversized body', () => {
  const LIMIT = 2 * 1024 * 1024

  it('is not read and is an error, never a state', async () => {
    const s = server([{ status: 200, body: state, headers: { 'content-length': String(LIMIT + 1) } }])
    const c = client(s)
    for (const call of [() => c.authorize(refund), () => c.getStatus('req_1'), () => c.execute('req_1')]) {
      const e = await raised(call())
      expect([e.code, e.category, e.status]).toEqual(['INVALID_RESPONSE', 'invalid_response', 200])
      expect(e.message).toContain(`over ${LIMIT} bytes`)
    }
    expect(s.json).not.toHaveBeenCalled()
    // The unread answer is let go of.
    expect(s.calls.every((x) => x.aborted())).toBe(true)
  })

  it('keeps the status of an error answer and does not read its body', async () => {
    const s = server([
      {
        status: 403,
        body: { error: { code: 'FORBIDDEN', message: 'no' } },
        headers: { 'content-length': String(LIMIT + 1) },
      },
    ])
    const e = await raised(client(s).authorize(refund))
    expect([e.code, e.category, e.status]).toEqual(['HTTP_ERROR', 'authorization', 403])
    expect(s.json).not.toHaveBeenCalled()
  })

  it('reads a body of exactly the limit, and one with no declared length', async () => {
    const s = server([
      { status: 200, body: state, headers: { 'content-length': String(LIMIT) } },
      { status: 200, body: state },
    ])
    const c = client(s)
    expect((await c.getStatus('req_1')).id).toBe('req_1')
    expect((await c.getStatus('req_1')).id).toBe('req_1')
    expect(s.json).toHaveBeenCalledTimes(2)
    expect(s.calls.some((x) => x.aborted())).toBe(false)
  })

  it('keeps the events of a batch whose answer was too large to read', async () => {
    const s = server([
      { status: 200, body: { accepted: 1 }, headers: { 'content-length': String(LIMIT + 1) } },
      { status: 200, body: { accepted: 1, duplicates: 0 } },
    ])
    const c = client(s)
    c.observe({ type: 'custom' })
    expect((await raised(c.flush())).code).toBe('INVALID_RESPONSE')
    expect(c.queued).toBe(1)
    expect(await c.flush()).toEqual({ accepted: 1, duplicates: 0, dropped: 0 })
  })
})

describe('an action answer that is malformed beyond decision and status', () => {
  const malformed: Array<[string, Record<string, unknown>]> = [
    ['no id', { ...state, id: undefined }],
    ['an empty id', { ...state, id: '' }],
    ['an id that is not text', { ...state, id: 7 }],
    ['an id that is an object', { ...state, id: { toString: 'x' } }],
    ['a requestId that is not text', { ...state, requestId: 5 }],
    ['a reasonCode that is null', { ...state, reasonCode: null }],
    ['a statusReason that is a list', { ...state, statusReason: ['AGENT_SUSPENDED'] }],
    ['an approvalId that is a number', { ...state, approvalId: 1 }],
    ['a policyVersion that is text', { ...state, policyVersion: '3' }],
    ['a policyVersionId that is a number', { ...state, policyVersionId: 3 }],
    ['an expiresAt that is a number', { ...state, expiresAt: 1798761600000 }],
    ['a replayed that is text', { ...state, replayed: 'false' }],
    ['an execution that is text', { ...state, execution: 'succeeded' }],
    ['an execution that is null', { ...state, execution: null }],
    ['an execution that is a list', { ...state, execution: [] }],
    ['an outcome that is not text', { ...state, execution: { ...state.execution, outcome: true } }],
    ['a receiptId that is a number', { ...state, execution: { ...state.execution, receiptId: 9 } }],
    ['a result that is text', { ...state, execution: { ...state.execution, result: 'ok' } }],
    ['a result that is a list', { ...state, execution: { ...state.execution, result: [] } }],
    ['an error that is an object', { ...state, execution: { ...state.execution, error: {} } }],
    ['a refusal that is authorized', { ...state, decision: 'DENY', status: 'AUTHORIZED' }],
    ['a refusal that is queued', { ...state, decision: 'DENY', status: 'QUEUED' }],
    ['a refusal that is dispatching', { ...state, decision: 'DENY', status: 'DISPATCHING' }],
    ['a refusal that is executed', { ...state, decision: 'DENY', status: 'EXECUTED' }],
    [
      'a refusal whose execution succeeded',
      {
        ...state,
        decision: 'DENY',
        status: 'DENIED',
        execution: { ...state.execution, outcome: 'succeeded' },
      },
    ],
    [
      'a refusal whose execution is in progress',
      {
        ...state,
        decision: 'DENY',
        status: 'DENIED',
        execution: { ...state.execution, outcome: 'in_progress' },
      },
    ],
  ]

  it.each(malformed)('is an error, never a state: %s', async (_name, body) => {
    const s = server([{ status: 200, body }])
    const c = client(s)
    for (const call of [() => c.authorize(refund), () => c.getStatus('req_1'), () => c.execute('req_1')]) {
      const e = await raised(call())
      expect([e.code, e.category, e.status]).toEqual(['INVALID_RESPONSE', 'invalid_response', 200])
    }
  })

  it.each<[string, Record<string, unknown>]>([
    ['every documented field', state],
    ['only id, decision and status', { id: 'req_1', decision: 'ALLOW', status: 'AUTHORIZED' }],
    ['a field this SDK does not know', { ...state, addedLater: { any: ['thing'] } }],
    ['a status this SDK does not know', { ...state, status: 'ADDED_LATER' }],
    ['an outcome this SDK does not know', { ...state, execution: { outcome: 'added_later' } }],
    ['a reason code this SDK does not know', { ...state, reasonCode: 'ADDED_LATER' }],
    ['an execution with a field this SDK does not know', { ...state, execution: { added: 1 } }],
    ['a refusal', { ...state, decision: 'DENY', status: 'DENIED', reasonCode: 'HARD_LIMIT_EXCEEDED' }],
    ['a refusal with a status this SDK does not know', { ...state, decision: 'DENY', status: 'ADDED' }],
    ['a refusal with no execution', { id: 'req_1', decision: 'DENY', status: 'DENIED' }],
    [
      'a held request that ran after approval',
      {
        ...state,
        decision: 'REQUIRE_APPROVAL',
        status: 'EXECUTED',
        approvalId: 'apr_1',
        execution: { outcome: 'succeeded', receiptId: 'rcp_1', result: { status: 'refunded' }, error: null },
        output: [1, 'any', { shape: true }],
      },
    ],
    ['a policy version with a fraction', { ...state, policyVersion: 3.5 }],
  ])('is still returned as it came: %s', async (_name, body) => {
    const s = server([{ status: 200, body }])
    expect(await client(s).getStatus('req_1')).toEqual(body)
  })
})

describe('an event batch answer with counts that are not counts', () => {
  it.each([[-1], [1.5], ['1'], [null], [Number.MAX_SAFE_INTEGER + 2]])(
    'does not take accepted: %s as delivery',
    async (accepted) => {
      const s = server([
        { status: 200, body: { accepted } },
        { status: 200, body: { accepted: 1 } },
      ])
      const c = client(s)
      c.observe({ type: 'custom' })
      const e = await raised(c.flush())
      expect([e.code, e.status]).toEqual(['INVALID_RESPONSE', 200])
      expect(c.queued).toBe(1)
      expect(await c.flush()).toEqual({ accepted: 1, duplicates: 0, dropped: 0 })
    },
  )

  it.each([[-3], [0.5], ['2'], [true], [{}]])('ignores duplicates and rejected of %s', async (value) => {
    const s = server([{ status: 200, body: { accepted: 1, duplicates: value, rejected: value } }])
    const c = client(s)
    c.observe({ type: 'custom' })
    expect(await c.flush()).toEqual({ accepted: 1, duplicates: 0, dropped: 0 })
  })

  it('still counts whole duplicates and rejected', async () => {
    const s = server([{ status: 200, body: { accepted: 1, duplicates: 2, rejected: 3 } }])
    const c = client(s)
    c.observe({ type: 'custom' })
    expect(await c.flush()).toEqual({ accepted: 1, duplicates: 2, dropped: 3 })
  })
})
