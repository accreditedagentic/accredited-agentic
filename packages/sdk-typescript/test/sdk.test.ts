import { describe, expect, it, vi } from 'vitest'
import { AccreditedError, init } from '../src/index'

type Call = { url: string; method: string; headers: Record<string, string>; body: any }
function server(answers: Array<{ status: number; body?: unknown } | Error | 'hang'>) {
  const calls: Call[] = []
  const fetch = vi.fn(async (url: string, request: RequestInit) => {
    calls.push({
      url,
      method: request.method!,
      headers: request.headers as Record<string, string>,
      body: request.body ? JSON.parse(request.body as string) : undefined,
    })
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!
    if (answer instanceof Error) throw answer
    if (answer === 'hang')
      return new Promise<Response>((_resolve, reject) =>
        request.signal!.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        ),
      )
    return new Response(JSON.stringify(answer.body ?? {}), {
      status: answer.status,
      headers: { 'content-type': 'application/json' },
    })
  })
  return { calls, fetch: fetch as unknown as typeof globalThis.fetch }
}
const state = { id: 'req_1', decision: 'ALLOW', status: 'AUTHORIZED' }
const refund = {
  tool: 'sandbox_billing',
  action: 'invoice.refund',
  resourceId: 'inv_1',
  amountMinor: 100,
  currency: 'USD',
}
const client = (s: ReturnType<typeof server>, extra = {}) =>
  init({
    baseUrl: 'https://gw.test/',
    apiKey: 'aa_sbx_key',
    fetch: s.fetch,
    batch: { flushIntervalMs: 0 },
    ...extra,
  })

describe('init', () => {
  it('needs a base URL and a key', () => {
    expect(() => init({ baseUrl: '', apiKey: 'k' })).toThrow(AccreditedError)
    expect(() => init({ baseUrl: 'http://x', apiKey: '' })).toThrow(/baseUrl and apiKey/)
  })
})

describe('authorize', () => {
  it('sends the key as a bearer and returns the decision', async () => {
    const s = server([{ status: 200, body: state }])
    expect(await client(s).authorize({ ...refund, requestId: 'r-1' })).toEqual(state)
    expect(s.calls[0]).toMatchObject({
      url: 'https://gw.test/api/v1/actions/authorize',
      method: 'POST',
      headers: { authorization: 'Bearer aa_sbx_key' },
      body: { requestId: 'r-1', amountMinor: 100 },
    })
  })

  it('retries a server failure and a network error with the same idempotency key', async () => {
    const s = server([
      { status: 503, body: { error: { code: 'UPSTREAM_UNAVAILABLE', message: 'x' } } },
      new TypeError('fetch failed'),
      { status: 200, body: state },
    ])
    expect(await client(s).authorize(refund)).toEqual(state)
    expect(s.calls).toHaveLength(3)
    const ids = new Set(s.calls.map((c) => c.body.requestId))
    expect(ids.size).toBe(1)
    expect([...ids][0]).toMatch(/^sdk-[0-9a-f-]{36}$/)
  })

  it('does not retry a rejected request', async () => {
    const s = server([
      {
        status: 409,
        body: { error: { code: 'IDEMPOTENCY_CONFLICT', message: 'different payload', correlationId: 'c-1' } },
      },
    ])
    const error = await client(s)
      .authorize(refund)
      .catch((e) => e)
    expect(error).toBeInstanceOf(AccreditedError)
    expect(error).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', status: 409, correlationId: 'c-1' })
    expect(s.calls).toHaveLength(1)
  })

  it('gives up after the retry limit with the last error', async () => {
    const s = server([{ status: 500, body: { error: { code: 'INTERNAL', message: 'boom' } } }])
    const error = await client(s, { maxRetries: 1 })
      .authorize(refund)
      .catch((e) => e)
    expect(error).toMatchObject({ code: 'INTERNAL', status: 500 })
    expect(s.calls).toHaveLength(2)
  })

  it('times out instead of waiting forever', async () => {
    const s = server(['hang'])
    const error = await client(s, { timeoutMs: 30, maxRetries: 0 })
      .authorize(refund)
      .catch((e) => e)
    expect(error).toMatchObject({ code: 'TIMEOUT', status: 0 })
  })
})

describe('status and execution', () => {
  it('calls the documented paths', async () => {
    const s = server([{ status: 200, body: state }])
    const c = client(s)
    await c.getStatus('req_a/b')
    await c.execute('req_1')
    expect(s.calls.map((x) => `${x.method} ${x.url}`)).toEqual([
      'GET https://gw.test/api/v1/actions/req_a%2Fb',
      'POST https://gw.test/api/v1/actions/req_1/execute',
    ])
  })

  it('waits until the request settles', async () => {
    const s = server([
      { status: 200, body: { ...state, status: 'PENDING_APPROVAL' } },
      { status: 200, body: { ...state, status: 'QUEUED' } },
      { status: 200, body: { ...state, status: 'EXECUTED' } },
    ])
    expect((await client(s).waitForOutcome('req_1', { pollMs: 1 })).status).toBe('EXECUTED')
    expect(s.calls).toHaveLength(3)
  })

  it('returns the unsettled state at the timeout rather than inventing an outcome', async () => {
    const s = server([{ status: 200, body: { ...state, status: 'PENDING_APPROVAL' } }])
    expect((await client(s).waitForOutcome('req_1', { pollMs: 1, timeoutMs: 20 })).status).toBe(
      'PENDING_APPROVAL',
    )
  })
})

describe('observe', () => {
  it('batches events, each with a stable id, and strips sensitive fields', async () => {
    const s = server([{ status: 200, body: { accepted: 2, duplicates: 0 } }])
    const c = client(s)
    expect(
      c.observe({
        type: 'action.attempted',
        tool: 't',
        params: {
          resourceId: 'inv_1',
          apiKey: 'sk',
          Authorization: 'Bearer x',
          prompt: 'p',
          user_password: 'p',
          note: 'n'.repeat(900),
        },
      }),
    ).toBe(true)
    c.observe({ type: 'action.completed' })
    expect(c.queued).toBe(2)
    expect(await c.flush()).toEqual({ accepted: 2, duplicates: 0, dropped: 0 })
    expect(c.queued).toBe(0)
    const sent = s.calls[0]!.body.events
    expect(sent[0].params).toEqual({ resourceId: 'inv_1', note: 'n'.repeat(500) })
    expect(sent[0].eventId).toMatch(/^sdk-/)
    expect(sent[0].eventId).not.toBe(sent[1].eventId)
    expect(sent[0].occurredAt).toBeTruthy()
  })

  it('applies the redaction hook, and drops the event if the hook throws', async () => {
    const errors: Error[] = []
    const s = server([{ status: 200, body: { accepted: 1, duplicates: 0 } }])
    const c = client(s, {
      onError: (e: Error) => errors.push(e),
      redact: (e: any) => {
        if (e.summary === 'drop') return null
        if (e.summary === 'throw') throw new Error('hook failed')
        return { ...e, summary: 'redacted' }
      },
    })
    expect(c.observe({ type: 'custom', summary: 'drop' })).toBe(false)
    expect(c.observe({ type: 'custom', summary: 'throw' })).toBe(false)
    expect(c.observe({ type: 'custom', summary: 'customer said hello' })).toBe(true)
    await c.flush()
    expect(s.calls[0]!.body.events).toHaveLength(1)
    expect(s.calls[0]!.body.events[0].summary).toBe('redacted')
    expect(errors.map((e) => e.message)).toEqual(['hook failed'])
  })

  it('keeps events for the next flush when the server is unreachable, with the same ids', async () => {
    const s = server([new TypeError('fetch failed'), { status: 200, body: { accepted: 1, duplicates: 0 } }])
    const c = client(s, { maxRetries: 0 })
    c.observe({ type: 'action.attempted' })
    await expect(c.flush()).rejects.toMatchObject({ code: 'NETWORK' })
    expect(c.queued).toBe(1)
    expect(await c.flush()).toMatchObject({ accepted: 1 })
    expect(s.calls[1]!.body.events[0].eventId).toBe(s.calls[0]!.body.events[0].eventId)
  })

  it('drops a batch the server will never accept, and reports the count', async () => {
    const s = server([
      { status: 429, body: { error: { code: 'QUOTA_EXCEEDED', message: 'limit' } } },
      { status: 200, body: { accepted: 0, duplicates: 0 } },
    ])
    const c = client(s)
    c.observe({ type: 'action.attempted' })
    await expect(c.flush()).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' })
    expect(s.calls).toHaveLength(1)
    expect(c.queued).toBe(0)
    expect(await c.flush()).toEqual({ accepted: 0, duplicates: 0, dropped: 1 })
  })

  it('bounds the queue and never throws into the agent', async () => {
    const errors: Error[] = []
    const s = server([new TypeError('down')])
    const c = client(s, {
      maxRetries: 0,
      batch: { maxQueue: 3, maxSize: 100, flushIntervalMs: 0 },
      onError: (e: Error) => errors.push(e),
    })
    for (let i = 0; i < 5; i++) expect(c.observe({ type: 'custom', summary: String(i) })).toBe(true)
    expect(c.queued).toBe(3)
    expect(errors.filter((e) => (e as AccreditedError).code === 'QUEUE_FULL')).toHaveLength(2)
    await expect(c.close()).resolves.toBeUndefined()
  })

  it('sends at most 100 events per request', async () => {
    const s = server([{ status: 200, body: { accepted: 100, duplicates: 0 } }])
    const c = client(s, { batch: { maxSize: 5000, maxQueue: 1000, flushIntervalMs: 0 } })
    for (let i = 0; i < 99; i++) c.observe({ type: 'custom' })
    expect(s.calls).toHaveLength(0)
    c.observe({ type: 'custom' })
    await c.flush()
    expect(s.calls[0]!.body.events).toHaveLength(100)
  })
})
