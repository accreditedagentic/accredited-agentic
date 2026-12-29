// Behaviour under bad configuration, bad networks and bad answers. Everything here runs against a fake
// fetch: no server and no emulator. Tests marked "regression" failed against the SDK before the fix they name.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccreditedError, init, type InitOptions, type ObservedEvent } from '../src/index'

type Call = { url: string; method: string; headers: Record<string, string>; body: any; at: number }
type Answer = { status: number; body?: unknown; raw?: string } | Error | 'hang'

function server(answers: Answer[]) {
  const calls: Call[] = []
  const fetch = vi.fn(async (url: string, request: RequestInit) => {
    calls.push({
      url,
      method: request.method!,
      headers: request.headers as Record<string, string>,
      body: request.body ? JSON.parse(request.body as string) : undefined,
      at: Date.now(),
    })
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!
    if (answer instanceof Error) throw answer
    if (answer === 'hang')
      return new Promise<Response>((_resolve, reject) =>
        request.signal!.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        ),
      )
    return new Response(answer.raw ?? JSON.stringify(answer.body ?? {}), { status: answer.status })
  })
  return { calls, fetch: fetch as unknown as typeof globalThis.fetch }
}

const KEY = 'aa_sbx_SECRETKEYVALUE'
const state = { id: 'req_1', requestId: 'r-1', decision: 'ALLOW', status: 'AUTHORIZED' }
const refund = { tool: 'sandbox_billing', action: 'invoice.refund', amountMinor: 100, currency: 'USD' }
const ok = { status: 200, body: { accepted: 1, duplicates: 0 } }
const fail = (status: number, code: string) => ({ status, body: { error: { code, message: code } } })
const client = (s: ReturnType<typeof server>, extra: Partial<InitOptions> = {}) =>
  init({ baseUrl: 'https://gw.test', apiKey: KEY, fetch: s.fetch, batch: { flushIntervalMs: 0 }, ...extra })

/** Settle a promise while fake timers are on, by running the SDK's backoff sleeps instantly. */
async function settle<T>(promise: Promise<T>): Promise<T | AccreditedError> {
  let done = false
  const result = promise.catch((e) => e as AccreditedError).finally(() => (done = true))
  while (!done) await vi.advanceTimersByTimeAsync(50)
  return result
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('configuration', () => {
  it('uses the global fetch when none is given', async () => {
    const s = server([{ status: 200, body: state }])
    vi.stubGlobal('fetch', s.fetch)
    try {
      const c = init({ baseUrl: 'https://gw.test', apiKey: KEY })
      expect((await c.authorize(refund)).decision).toBe('ALLOW')
      expect(s.calls).toHaveLength(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each(['https://gw.test', 'https://gw.test/', 'https://gw.test///'])('accepts %s', async (baseUrl) => {
    const s = server([{ status: 200, body: state }])
    await client(s, { baseUrl }).getStatus('req_1')
    expect(s.calls[0]!.url).toBe('https://gw.test/api/v1/actions/req_1')
  })

  // regression: a base URL that already ended in /api/v1 produced /api/v1/api/v1 and a 404 on every call.
  it.each(['https://gw.test/api/v1', 'https://gw.test/api/v1/'])(
    'does not double the API path for %s',
    async (baseUrl) => {
      const s = server([{ status: 200, body: state }])
      await client(s, { baseUrl }).getStatus('req_1')
      expect(s.calls[0]!.url).toBe('https://gw.test/api/v1/actions/req_1')
    },
  )

  // regression: maxRetries NaN or negative skipped the request loop and rejected with `undefined`;
  // batch.maxSize 0 made flush() post empty batches in an endless loop.
  it.each([
    ['maxRetries', { maxRetries: Number.NaN }],
    ['maxRetries', { maxRetries: -1 }],
    ['maxRetries', { maxRetries: 1.5 }],
    ['timeoutMs', { timeoutMs: 0 }],
    ['timeoutMs', { timeoutMs: Number.POSITIVE_INFINITY }],
    ['batch.maxSize', { batch: { maxSize: 0 } }],
    ['batch.maxSize', { batch: { maxSize: -5 } }],
    ['batch.maxQueue', { batch: { maxQueue: 0 } }],
    ['batch.flushIntervalMs', { batch: { flushIntervalMs: -1 } }],
  ] as Array<[string, Partial<InitOptions>]>)('refuses an unusable %s', (name, extra) => {
    const s = server([{ status: 200, body: state }])
    let error: unknown
    try {
      init({ baseUrl: 'https://gw.test', apiKey: KEY, fetch: s.fetch, ...extra })
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(AccreditedError)
    expect(error).toMatchObject({ code: 'CONFIG', status: 0 })
    expect((error as Error).message).toContain(name)
  })

  it('makes exactly one attempt with maxRetries 0', async () => {
    const s = server([fail(503, 'UPSTREAM_UNAVAILABLE')])
    const error = await client(s, { maxRetries: 0 })
      .authorize(refund)
      .catch((e) => e)
    expect(error).toMatchObject({ code: 'UPSTREAM_UNAVAILABLE', status: 503 })
    expect(s.calls).toHaveLength(1)
  })
})

describe('retries are bounded', () => {
  it.each([
    ['a network error', new TypeError('fetch failed'), 'NETWORK'],
    ['a 500', fail(500, 'INTERNAL'), 'INTERNAL'],
    ['a 503', fail(503, 'UPSTREAM_UNAVAILABLE'), 'UPSTREAM_UNAVAILABLE'],
    ['a rate limit', fail(429, 'RATE_LIMITED'), 'RATE_LIMITED'],
    ['a timeout', 'hang' as const, 'TIMEOUT'],
  ] as Array<[string, Answer, string]>)(
    'stops after maxRetries + 1 attempts on %s',
    async (_name, answer, code) => {
      vi.useFakeTimers()
      const s = server([answer])
      const error = await settle(client(s, { maxRetries: 3, timeoutMs: 500 }).authorize(refund))
      expect(error).toBeInstanceOf(AccreditedError)
      expect((error as AccreditedError).code).toBe(code)
      expect(s.calls).toHaveLength(4)
      // Every attempt is the same request.
      expect(new Set(s.calls.map((c) => c.body.requestId)).size).toBe(1)
      // Nothing is left running: no further attempt however long we wait.
      await vi.advanceTimersByTimeAsync(60_000)
      expect(s.calls).toHaveLength(4)
    },
  )

  it('backs off between attempts and never waits more than about four seconds', async () => {
    vi.useFakeTimers()
    const s = server([fail(500, 'INTERNAL')])
    await settle(client(s, { maxRetries: 7 }).authorize(refund))
    expect(s.calls).toHaveLength(8)
    const gaps = s.calls.slice(1).map((c, i) => c.at - s.calls[i]!.at)
    expect(gaps[0]).toBeGreaterThanOrEqual(200)
    expect(gaps[1]).toBeGreaterThanOrEqual(400)
    expect(gaps[2]).toBeGreaterThanOrEqual(800)
    for (const gap of gaps) expect(gap).toBeLessThanOrEqual(4150)
    expect(gaps[6]).toBeGreaterThanOrEqual(4000)
  })

  it.each([
    [400, 'VALIDATION_FAILED'],
    [401, 'UNAUTHENTICATED'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [409, 'IDEMPOTENCY_CONFLICT'],
    [429, 'QUOTA_EXCEEDED'],
  ])('does not repeat a %i %s', async (status, code) => {
    const s = server([fail(status, code)])
    const error = await client(s)
      .authorize(refund)
      .catch((e) => e)
    expect(error).toMatchObject({ code, status })
    expect(s.calls).toHaveLength(1)
  })

  it('recovers when the rate limit lifts', async () => {
    vi.useFakeTimers()
    const s = server([fail(429, 'RATE_LIMITED'), { status: 200, body: state }])
    expect(await settle(client(s).authorize(refund))).toMatchObject({ decision: 'ALLOW' })
    expect(s.calls).toHaveLength(2)
  })

  it('reports an error body it cannot read by its status', async () => {
    const s = server([{ status: 404, raw: '<html>not found</html>' }])
    const error = await client(s)
      .getStatus('req_1')
      .catch((e) => e)
    expect(error).toMatchObject({ code: 'HTTP_ERROR', status: 404, message: 'HTTP 404' })
  })
})

describe('answers that are not the API', () => {
  // regression: a 200 with an HTML or empty body was returned as `{}` typed as an ActionState, so
  // `state.decision !== 'DENY'` was true for an answer that carried no decision at all.
  it.each([
    ['an HTML page', '<html>Sign in to the hotel wifi</html>'],
    ['an empty body', ''],
    ['a cut-off body', '{"id":"req_1","decis'],
    ['a JSON string', '"ok"'],
    ['a JSON null', 'null'],
    ['a JSON array', '[]'],
  ])('refuses a 200 carrying %s', async (_name, raw) => {
    const s = server([{ status: 200, raw }])
    const error = await client(s, { maxRetries: 0 })
      .authorize(refund)
      .catch((e) => e)
    expect(error).toBeInstanceOf(AccreditedError)
    expect(error).toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it.each([
    ['an empty object', {}],
    ['an object without a decision', { id: 'req_1', status: 'AUTHORIZED' }],
    ['an object without a status', { id: 'req_1', decision: 'ALLOW' }],
    ['a decision of the wrong type', { id: 'req_1', decision: true, status: 'AUTHORIZED' }],
  ])('refuses a 200 carrying %s, on every action call', async (_name, body) => {
    const s = server([{ status: 200, body }])
    const c = client(s, { maxRetries: 0 })
    for (const attempt of [c.authorize(refund), c.getStatus('req_1'), c.execute('req_1')])
      expect(await attempt.catch((e) => e)).toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('retries an unreadable 200 with the same key, within the limit', async () => {
    vi.useFakeTimers()
    const s = server([
      { status: 200, raw: 'oops' },
      { status: 200, raw: 'oops' },
      { status: 200, body: state },
    ])
    expect(await settle(client(s).authorize(refund))).toMatchObject({ decision: 'ALLOW' })
    expect(s.calls).toHaveLength(3)
    expect(new Set(s.calls.map((c) => c.body.requestId)).size).toBe(1)
  })

  // regression: an unreadable 200 to a batch was counted as delivered (accepted: NaN) and the events were gone.
  it('keeps observed events when the batch answer is unreadable', async () => {
    const s = server([{ status: 200, raw: '<html></html>' }, ok])
    const c = client(s, { maxRetries: 0 })
    c.observe({ type: 'custom', summary: 'a' })
    await expect(c.flush()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    expect(c.queued).toBe(1)
    expect(await c.flush()).toEqual({ accepted: 1, duplicates: 0, dropped: 0 })
    expect(s.calls[1]!.body.events[0].eventId).toBe(s.calls[0]!.body.events[0].eventId)
  })

  // 0.2.0: an answer without a count used to be reported as { accepted: 0 } and the batch was discarded.
  // It is not a confirmation of delivery, so the batch is kept and the flush fails.
  it.each([{}, { accepted: 'many' }, { accepted: Number.NaN }, { duplicates: 1 }])(
    'keeps the batch when the answer %j does not say how many events were accepted',
    async (body) => {
      const s = server([{ status: 200, body }, ok])
      const c = client(s, { maxRetries: 0 })
      c.observe({ type: 'custom' })
      await expect(c.flush()).rejects.toMatchObject({ code: 'INVALID_RESPONSE', status: 200 })
      expect(c.queued).toBe(1)
      expect(await c.flush()).toEqual({ accepted: 1, duplicates: 0, dropped: 0 })
    },
  )

  it('never reports NaN when the server leaves the duplicate count out', async () => {
    const s = server([{ status: 200, body: { accepted: 1 } }])
    const c = client(s)
    c.observe({ type: 'custom' })
    expect(await c.flush()).toEqual({ accepted: 1, duplicates: 0, dropped: 0 })
  })

  it('counts events the server rejected as dropped, not as delivered', async () => {
    const s = server([{ status: 200, body: { accepted: 1, duplicates: 0, rejected: 1 } }])
    const c = client(s)
    c.observe({ type: 'custom' })
    c.observe({ type: 'custom' })
    expect(await c.flush()).toEqual({ accepted: 1, duplicates: 0, dropped: 1 })
  })
})

describe('the key stays out of errors', () => {
  it('is in the authorization header and nowhere else', async () => {
    const s = server([{ status: 200, body: state }])
    await client(s).authorize(refund)
    expect(s.calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(s.calls[0]!.url).not.toContain(KEY)
    expect(JSON.stringify(s.calls[0]!.body)).not.toContain(KEY)
  })

  it.each([
    ['a refused key', fail(401, 'UNAUTHENTICATED')],
    ['a network error', new TypeError('fetch failed')],
    ['a timeout', 'hang' as const],
    ['a server failure', fail(500, 'INTERNAL')],
    ['an unreadable answer', { status: 200, raw: 'x' }],
  ] as Array<[string, Answer]>)('does not appear in the error for %s', async (_name, answer) => {
    const reported: Error[] = []
    const s = server([answer])
    const c = client(s, { maxRetries: 0, timeoutMs: 20, onError: (e) => reported.push(e) })
    const error = (await c.authorize(refund).catch((e) => e)) as AccreditedError
    c.observe({ type: 'custom' })
    await c.close()
    for (const e of [error, ...reported]) {
      expect(e).toBeInstanceOf(AccreditedError)
      expect(
        `${e.message} ${e.stack} ${JSON.stringify(e)} ${JSON.stringify((e as AccreditedError).details)}`,
      ).not.toContain(KEY)
    }
    expect(reported.length).toBeGreaterThan(0)
  })
})

describe('waiting for an outcome', () => {
  it.each([
    'EXECUTED',
    'FAILED',
    'UNKNOWN',
    'DENIED',
    'APPROVAL_DENIED',
    'EXPIRED',
    'CANCELLED',
    'AUTHORIZED',
  ])('returns at once for %s', async (status) => {
    const s = server([{ status: 200, body: { ...state, status } }])
    expect((await client(s).waitForOutcome('req_1', { pollMs: 1 })).status).toBe(status)
    expect(s.calls).toHaveLength(1)
  })

  it('polls at the interval asked for and stops at the timeout', async () => {
    vi.useFakeTimers()
    const s = server([{ status: 200, body: { ...state, status: 'DISPATCHING' } }])
    const result = await settle(client(s).waitForOutcome('req_1', { pollMs: 1000, timeoutMs: 5000 }))
    expect(result).toMatchObject({ status: 'DISPATCHING' })
    expect(s.calls.length).toBeGreaterThanOrEqual(5)
    expect(s.calls.length).toBeLessThanOrEqual(7)
    const seen = s.calls.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(s.calls).toHaveLength(seen)
  })

  it('passes on a failure instead of looping', async () => {
    const s = server([fail(404, 'NOT_FOUND')])
    await expect(client(s).waitForOutcome('nope', { pollMs: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(s.calls).toHaveLength(1)
  })

  it('encodes the id so it cannot change the path', async () => {
    const s = server([{ status: 200, body: state }])
    const c = client(s)
    await c.getStatus('../../orgs?x=1#y')
    await c.execute('a b/c')
    expect(s.calls.map((x) => x.url)).toEqual([
      'https://gw.test/api/v1/actions/..%2F..%2Forgs%3Fx%3D1%23y',
      'https://gw.test/api/v1/actions/a%20b%2Fc/execute',
    ])
  })
})

describe('event buffering', () => {
  const event = (n: number): ObservedEvent => ({ type: 'custom', summary: `e${n}` })
  const summaries = (c: Call) => c.body.events.map((e: { summary: string }) => e.summary)

  it('sends nothing until asked when below the batch size and the timer is off', async () => {
    const s = server([ok])
    const c = client(s)
    for (let i = 0; i < 24; i++) c.observe(event(i))
    await Promise.resolve()
    expect(s.calls).toHaveLength(0)
    expect(c.queued).toBe(24)
  })

  it('flushes on its own at the batch size, in order', async () => {
    const s = server([ok])
    const c = client(s, { batch: { maxSize: 3, flushIntervalMs: 0 } })
    for (let i = 0; i < 7; i++) c.observe(event(i))
    await c.flush()
    expect(s.calls.map(summaries)).toEqual([['e0', 'e1', 'e2'], ['e3', 'e4', 'e5'], ['e6']])
    expect(c.queued).toBe(0)
  })

  it('flushes on the timer and the timer stops on close', async () => {
    vi.useFakeTimers()
    const s = server([ok])
    const c = client(s, { batch: { flushIntervalMs: 2000 } })
    c.observe(event(1))
    await vi.advanceTimersByTimeAsync(1999)
    expect(s.calls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(2)
    expect(s.calls).toHaveLength(1)
    await c.close()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(s.calls).toHaveLength(1)
  })

  it('runs one flush at a time', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const s = server([ok])
    const slow = vi.fn(async (url: string, request: RequestInit) => {
      await gate
      return s.fetch(url, request)
    }) as unknown as typeof globalThis.fetch
    const c = init({ baseUrl: 'https://gw.test', apiKey: KEY, fetch: slow, batch: { flushIntervalMs: 0 } })
    c.observe(event(1))
    const first = c.flush()
    const second = c.flush()
    expect(second).toBe(first)
    release()
    await first
    expect(s.calls).toHaveLength(1)
  })

  it('gives every event a different id and its own timestamp, and keeps a caller-supplied time', async () => {
    const s = server([ok])
    const c = client(s)
    for (let i = 0; i < 50; i++) c.observe(event(i))
    c.observe({ type: 'custom', occurredAt: '2026-01-02T03:04:05.000Z' })
    await c.flush()
    const events = s.calls.flatMap((x) => x.body.events)
    expect(events).toHaveLength(51)
    expect(new Set(events.map((e: { eventId: string }) => e.eventId)).size).toBe(51)
    for (const e of events) {
      expect(e.eventId).toMatch(/^[A-Za-z0-9._:-]{8,128}$/)
      expect(Number.isNaN(Date.parse(e.occurredAt))).toBe(false)
    }
    expect(events[50].occurredAt).toBe('2026-01-02T03:04:05.000Z')
  })

  it('drops the oldest when the queue is full and says how many were lost', async () => {
    const errors: AccreditedError[] = []
    const s = server([ok])
    const c = client(s, {
      batch: { maxQueue: 3, maxSize: 100, flushIntervalMs: 0 },
      onError: (e) => errors.push(e as AccreditedError),
    })
    for (let i = 0; i < 5; i++) c.observe(event(i))
    expect(errors.map((e) => e.code)).toEqual(['QUEUE_FULL', 'QUEUE_FULL'])
    const result = await c.flush()
    expect(summaries(s.calls[0]!)).toEqual(['e2', 'e3', 'e4'])
    expect(result.dropped).toBe(2)
    // The count is reported once.
    expect((await c.flush()).dropped).toBe(0)
  })

  it.each([
    ['the network is down', new TypeError('fetch failed'), 'NETWORK'],
    ['the server fails', fail(502, 'BAD_GATEWAY'), 'BAD_GATEWAY'],
    ['the request times out', 'hang' as const, 'TIMEOUT'],
    ['the rate limit is hit', fail(429, 'RATE_LIMITED'), 'RATE_LIMITED'],
    // regression: a 429 from a proxy, with no API error code, was treated as a permanent refusal and dropped.
    ['a proxy answers 429', { status: 429, raw: 'slow down' }, 'HTTP_ERROR'],
  ] as Array<[string, Answer, string]>)('keeps the events when %s', async (_name, answer, code) => {
    const s = server([answer, ok])
    const c = client(s, { maxRetries: 0, timeoutMs: 20 })
    c.observe(event(1))
    c.observe(event(2))
    await expect(c.flush()).rejects.toMatchObject({ code })
    expect(c.queued).toBe(2)
    expect(await c.flush()).toMatchObject({ dropped: 0 })
    expect(summaries(s.calls[1]!)).toEqual(['e1', 'e2'])
    expect(s.calls[1]!.body.events.map((e: any) => e.eventId)).toEqual(
      s.calls[0]!.body.events.map((e: any) => e.eventId),
    )
  })

  it.each([
    [400, 'VALIDATION_FAILED'],
    [401, 'UNAUTHENTICATED'],
    [403, 'FORBIDDEN'],
    [429, 'QUOTA_EXCEEDED'],
  ])('drops the batch on a %i %s and does not send it again', async (status, code) => {
    const s = server([fail(status, code), ok])
    const c = client(s)
    c.observe(event(1))
    c.observe(event(2))
    await expect(c.flush()).rejects.toMatchObject({ code })
    expect(c.queued).toBe(0)
    expect(await c.flush()).toEqual({ accepted: 0, duplicates: 0, dropped: 2 })
    expect(s.calls).toHaveLength(1)
  })

  it('stops at the failing batch and leaves later batches queued in order', async () => {
    const s = server([ok, new TypeError('down'), ok])
    const c = client(s, { maxRetries: 0, batch: { maxSize: 2, maxQueue: 100, flushIntervalMs: 0 } })
    for (let i = 0; i < 2; i++) c.observe(event(i))
    await c.flush().catch(() => undefined)
    expect(s.calls).toHaveLength(1)
    for (let i = 2; i < 6; i++) c.observe(event(i))
    await new Promise((resolve) => setTimeout(resolve, 5))
    // The automatic flush hit the outage on its first batch; nothing after it was attempted or lost.
    expect(c.queued).toBe(4)
    await c.flush()
    expect(c.queued).toBe(0)
    expect(s.calls.slice(2).flatMap(summaries)).toEqual(['e2', 'e3', 'e4', 'e5'])
  })

  // regression: when events arrived during a failed flush and the queue was full, the part of the failed
  // batch that no longer fitted vanished without being counted.
  it('counts what cannot be put back after a failed flush', async () => {
    let failNow!: () => void
    const gate = new Promise<void>((resolve) => (failNow = resolve))
    const s = server([ok])
    let first = true
    const fetch = vi.fn(async (url: string, request: RequestInit) => {
      if (first) {
        first = false
        await gate
        throw new TypeError('fetch failed')
      }
      return s.fetch(url, request)
    }) as unknown as typeof globalThis.fetch
    const c = init({
      baseUrl: 'https://gw.test',
      apiKey: KEY,
      fetch,
      maxRetries: 0,
      batch: { maxSize: 100, maxQueue: 4, flushIntervalMs: 0 },
    })
    for (let i = 0; i < 4; i++) c.observe(event(i))
    const flushing = c.flush()
    for (let i = 4; i < 7; i++) c.observe(event(i)) // 3 arrive while the batch of 4 is in flight
    failNow()
    await expect(flushing).rejects.toMatchObject({ code: 'NETWORK' })
    expect(c.queued).toBe(4)
    const result = await c.flush()
    expect(summaries(s.calls[0]!)).toEqual(['e0', 'e4', 'e5', 'e6'])
    expect(result.dropped).toBe(3)
  })

  it('never grows past the limit however long the outage lasts', async () => {
    const s = server([new TypeError('down')])
    const c = client(s, {
      maxRetries: 0,
      batch: { maxSize: 10, maxQueue: 50, flushIntervalMs: 0 },
      onError() {},
    })
    for (let round = 0; round < 40; round++) {
      for (let i = 0; i < 25; i++) c.observe(event(round * 25 + i))
      await c.flush().catch(() => undefined)
      expect(c.queued).toBeLessThanOrEqual(50)
    }
    expect(c.queued).toBe(50)
  })

  it('close sends what is queued, swallows a failure and can be called twice', async () => {
    const reported: Error[] = []
    const s = server([new TypeError('down'), ok])
    const c = client(s, { maxRetries: 0, onError: (e) => reported.push(e) })
    c.observe(event(1))
    await expect(c.close()).resolves.toBeUndefined()
    expect(reported).toHaveLength(1)
    expect(c.queued).toBe(1)
    await expect(c.close()).resolves.toBeUndefined()
    expect(c.queued).toBe(0)
  })

  it('still accepts and delivers an event observed after close', async () => {
    const s = server([ok])
    const c = client(s)
    await c.close()
    expect(c.observe(event(1))).toBe(true)
    await c.close()
    expect(s.calls).toHaveLength(1)
  })

  it('an error handler that throws does not break observe, flush or close', async () => {
    const s = server([new TypeError('down')])
    const c = client(s, {
      maxRetries: 0,
      batch: { maxQueue: 1, flushIntervalMs: 0 },
      onError: () => {
        throw new Error('handler bug')
      },
    })
    expect(c.observe(event(1))).toBe(true)
    expect(() => c.observe(event(2))).not.toThrow()
    await expect(c.close()).resolves.toBeUndefined()
  })

  it('reports a failed background flush to onError instead of an unhandled rejection', async () => {
    vi.useFakeTimers()
    const reported: AccreditedError[] = []
    const s = server([fail(401, 'UNAUTHENTICATED')])
    const c = client(s, {
      batch: { flushIntervalMs: 100 },
      onError: (e) => reported.push(e as AccreditedError),
    })
    c.observe(event(1))
    await vi.advanceTimersByTimeAsync(150)
    expect(reported.map((e) => e.code)).toEqual(['UNAUTHENTICATED'])
    await c.close()
  })
})

describe('redaction', () => {
  it('strips sensitive keys whatever their case or separator, and keeps the rest', async () => {
    const s = server([ok])
    const c = client(s)
    c.observe({
      type: 'action.attempted',
      params: {
        api_key: 'a',
        'API-KEY': 'a',
        apikey: 'a',
        accessToken: 'a',
        refresh_token: 'a',
        client_secret: 'a',
        PASSWORD: 'a',
        passwd: 'a',
        Cookie: 'a',
        credentials: 'a',
        system_prompt: 'a',
        reasoning: 'a',
        authorization: 'a',
        invoice: 'inv_1',
        count: 3,
        paid: false,
        note: null,
      },
    })
    await c.flush()
    expect(s.calls[0]!.body.events[0].params).toEqual({ invoice: 'inv_1', count: 3, paid: false, note: null })
  })

  it('runs the hook before the built-in redaction, so the hook cannot put a secret back', async () => {
    const s = server([ok])
    const c = client(s, {
      redact: (e) => ({ ...e, params: { ...e.params, token: 'added-by-hook', kept: 'yes' } }),
    })
    c.observe({ type: 'custom', params: { a: 1 } })
    await c.flush()
    expect(s.calls[0]!.body.events[0].params).toEqual({ a: 1, kept: 'yes' })
  })

  it('does not change the caller object', () => {
    const s = server([ok])
    const params = { token: 't', a: 'x'.repeat(600) }
    const mine: ObservedEvent = { type: 'custom', summary: 's'.repeat(300), params }
    client(s).observe(mine)
    expect(mine.params).toBe(params)
    expect(params).toEqual({ token: 't', a: 'x'.repeat(600) })
    expect(mine.summary).toHaveLength(300)
  })

  it('a hook that throws loses the event, never the redaction', async () => {
    const reported: Error[] = []
    const s = server([ok])
    const c = client(s, {
      onError: (e) => reported.push(e),
      redact: () => {
        throw new Error('hook failed')
      },
    })
    expect(c.observe({ type: 'custom', summary: 'card 4111 1111 1111 1111' })).toBe(false)
    expect(c.queued).toBe(0)
    await c.flush()
    expect(s.calls).toHaveLength(0)
    expect(reported).toHaveLength(1)
  })

  // regression: only `params` values were cut to the server's limits. A summary over 160 characters (or a
  // tool, action or resourceRef over theirs) made the server refuse the whole batch, and the SDK then
  // dropped every event in it.
  it('cuts every text field to the limit the server enforces', async () => {
    const s = server([ok])
    const c = client(s)
    c.observe({
      type: 'custom',
      tool: 't'.repeat(100),
      action: 'a'.repeat(100),
      resourceRef: 'r'.repeat(300),
      summary: 's'.repeat(1000),
      params: { ['k'.repeat(65)]: 'dropped', ok: 'v'.repeat(501) },
    })
    await c.flush()
    const sent = s.calls[0]!.body.events[0]
    expect(sent.tool).toHaveLength(64)
    expect(sent.action).toHaveLength(64)
    expect(sent.resourceRef).toHaveLength(128)
    expect(sent.summary).toHaveLength(160)
    expect(sent.params).toEqual({ ok: 'v'.repeat(500) })
  })

  it('documents what the built-in redaction does not do: it matches key names, not values', async () => {
    const s = server([ok])
    const c = client(s)
    c.observe({ type: 'custom', summary: 'Bearer abc123', params: { note: 'password is hunter2' } })
    await c.flush()
    const sent = s.calls[0]!.body.events[0]
    // A secret inside free text is sent as written. Use the `redact` hook for that.
    expect(sent.summary).toBe('Bearer abc123')
    expect(sent.params.note).toBe('password is hunter2')
  })
})
