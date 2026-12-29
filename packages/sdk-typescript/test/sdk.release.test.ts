// 0.2.0 behaviour: error categories, uncertain outcomes, transport safety (redirects, plain http),
// Retry-After, the version header. Runs against a fake fetch: no server and no emulator.
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AccreditedError,
  API_VERSION,
  VERSION,
  init,
  isAccreditedError,
  isExecuted,
  isUncertain,
  requireExecuted,
  type ActionState,
  type ErrorCategory,
  type InitOptions,
} from '../src/index'

type Call = { url: string; init: RequestInit; headers: Record<string, string>; body: any; at: number }
type Answer = { status: number; body?: unknown; headers?: Record<string, string>; raw?: string } | Error
function server(answers: Answer[]) {
  const calls: Call[] = []
  const fetch = vi.fn(async (url: string, request: RequestInit) => {
    calls.push({
      url,
      init: request,
      headers: request.headers as Record<string, string>,
      body: request.body ? JSON.parse(request.body as string) : undefined,
      at: Date.now(),
    })
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!
    if (answer instanceof Error) throw answer
    return new Response(answer.status === 204 ? null : (answer.raw ?? JSON.stringify(answer.body ?? {})), {
      status: answer.status,
      headers: answer.headers,
    })
  })
  return { calls, fetch: fetch as unknown as typeof globalThis.fetch }
}

const KEY = 'aa_sbx_SECRETKEYVALUE'
const refund = { tool: 'sandbox_billing', action: 'invoice.refund', amountMinor: 100, currency: 'USD' }
const fail = (status: number, code: string, headers?: Record<string, string>) => ({
  status,
  headers,
  body: { error: { code, message: code, correlationId: 'corr-1' } },
})
const full = (over: Partial<ActionState> = {}): ActionState => ({
  id: 'req_1',
  requestId: 'r-1',
  decision: 'ALLOW',
  reasonCode: 'WITHIN_POLICY',
  status: 'EXECUTED',
  statusReason: null,
  approvalId: null,
  policyVersion: 1,
  policyVersionId: 'v1',
  expiresAt: null,
  execution: { outcome: 'succeeded', receiptId: 'rc_1', result: null, error: null },
  replayed: false,
  ...over,
})
const unknown = full({
  status: 'UNKNOWN',
  statusReason: 'DOWNSTREAM_UNCERTAIN',
  execution: { outcome: 'unknown', receiptId: null, result: null, error: null },
})
const client = (s: ReturnType<typeof server>, extra: Partial<InitOptions> = {}) =>
  init({ baseUrl: 'https://gw.test', apiKey: KEY, fetch: s.fetch, batch: { flushIntervalMs: 0 }, ...extra })
const caught = async (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e) => e as AccreditedError,
  )
async function settle<T>(promise: Promise<T>): Promise<T | AccreditedError> {
  let done = false
  const result = promise.catch((e) => e as AccreditedError).finally(() => (done = true))
  while (!done) await vi.advanceTimersByTimeAsync(50)
  return result
}
const config = (options: Partial<InitOptions>) => {
  try {
    init({ baseUrl: 'https://gw.test', apiKey: KEY, ...options })
  } catch (e) {
    return e as AccreditedError
  }
  return undefined
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('version', () => {
  it('matches the package manifest and names the API version', () => {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    expect(VERSION).toBe(manifest.version)
    expect(API_VERSION).toBe('v1')
  })

  it('sends a generic client name and version as the User-Agent, and nothing about the machine', async () => {
    const s = server([{ status: 200, body: full() }])
    await client(s).getStatus('req_1')
    expect(s.calls[0]!.headers).toEqual({
      authorization: `Bearer ${KEY}`,
      'content-type': 'application/json',
      'user-agent': `accredited-agentic-sdk-typescript/${VERSION}`,
    })
    expect(s.calls[0]!.url).toBe('https://gw.test/api/v1/actions/req_1')
  })

  it('does not set a User-Agent where there is no Node process (a browser)', async () => {
    vi.stubGlobal('process', undefined)
    try {
      const s = server([{ status: 200, body: full() }])
      await client(s).getStatus('req_1')
      expect(Object.keys(s.calls[0]!.headers).sort()).toEqual(['authorization', 'content-type'])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('error categories', () => {
  it.each([
    [401, 'UNAUTHENTICATED', 'authentication', false],
    [401, 'KEY_EXPIRED', 'authentication', false],
    [401, 'SOMETHING_NEW', 'authentication', false],
    [403, 'FORBIDDEN', 'authorization', false],
    [403, 'SCOPE_VIOLATION', 'authorization', false],
    [400, 'VALIDATION_FAILED', 'invalid_request', false],
    [404, 'NOT_FOUND', 'invalid_request', false],
    [409, 'IDEMPOTENCY_CONFLICT', 'invalid_request', false],
    [402, 'PLAN_LIMIT', 'invalid_request', false],
    [413, 'PAYLOAD_TOO_LARGE', 'invalid_request', false],
    [429, 'RATE_LIMITED', 'rate_limit', true],
    [429, 'QUOTA_EXCEEDED', 'rate_limit', false],
    [429, 'SOMETHING_NEW', 'rate_limit', true],
    [500, 'INTERNAL', 'server', true],
    [503, 'UPSTREAM_UNAVAILABLE', 'server', true],
    [503, 'NOT_CONFIGURED', 'server', true],
  ] as Array<[number, string, ErrorCategory, boolean]>)(
    'HTTP %i %s is %s',
    async (status, code, category, retryable) => {
      const s = server([fail(status, code)])
      const error = await caught(client(s, { maxRetries: 0 }).authorize(refund))
      expect(error).toBeInstanceOf(AccreditedError)
      expect(error).toMatchObject({ code, status, category, retryable, correlationId: 'corr-1' })
      expect(isAccreditedError(error)).toBe(true)
    },
  )

  it('a connection failure, a timeout and an unreadable answer each have their own category', async () => {
    const down = await caught(
      client(server([new TypeError('fetch failed')]), { maxRetries: 0 }).authorize(refund),
    )
    expect(down).toMatchObject({ code: 'NETWORK', category: 'connection', status: 0, retryable: true })
    const aborted = Object.assign(new Error('aborted'), { name: 'AbortError' })
    const slow = await caught(client(server([aborted]), { maxRetries: 0 }).authorize(refund))
    expect(slow).toMatchObject({ code: 'TIMEOUT', category: 'timeout', status: 0, retryable: true })
    const page = await caught(
      client(server([{ status: 200, raw: '<html>' }]), { maxRetries: 0 }).authorize(refund),
    )
    expect(page).toMatchObject({ code: 'INVALID_RESPONSE', category: 'invalid_response', retryable: true })
  })

  it('a configuration mistake is its own category and is never retryable', () => {
    expect(config({ maxRetries: -1 })).toMatchObject({
      code: 'CONFIG',
      category: 'configuration',
      retryable: false,
    })
  })

  it('a full queue is reported as a dropped event', () => {
    const seen: AccreditedError[] = []
    const c = client(server([{ status: 200 }]), {
      batch: { maxQueue: 1, maxSize: 100, flushIntervalMs: 0 },
      onError: (e) => seen.push(e as AccreditedError),
    })
    c.observe({ type: 'custom' })
    c.observe({ type: 'custom' })
    expect(seen[0]).toMatchObject({ code: 'QUEUE_FULL', category: 'event_dropped', retryable: false })
  })

  it('an unrecognised code with no HTTP status is unknown', () => {
    expect(new AccreditedError('x', 'SOMETHING', 0)).toMatchObject({ category: 'unknown', retryable: false })
  })

  it('an error body that is not the documented shape still gives a usable error', async () => {
    for (const body of [{ error: 'nope' }, { error: null }, { error: { code: 7, message: '' } }, [1]]) {
      const error = await caught(client(server([{ status: 400, body }])).authorize(refund))
      expect(error).toMatchObject({ code: 'HTTP_ERROR', status: 400, message: 'HTTP 400' })
      expect(error!.correlationId).toBeUndefined()
    }
  })

  it('recognises an error from another copy of the package, and nothing else', () => {
    class AccreditedErrorCopy extends Error {
      code = 'TIMEOUT'
      category = 'timeout'
      override name = 'AccreditedError'
    }
    expect(isAccreditedError(new AccreditedErrorCopy('x'))).toBe(true)
    expect(isAccreditedError(Object.assign(new Error('x'), { name: 'AccreditedError' }))).toBe(false)
    expect(isAccreditedError(Object.assign(new Error('x'), { name: 'AccreditedError', code: 'X' }))).toBe(
      false,
    )
    expect(isAccreditedError(new Error('x'))).toBe(false)
    expect(isAccreditedError({ name: 'AccreditedError', code: 'X', category: 'timeout' })).toBe(false)
    expect(isAccreditedError(null)).toBe(false)
  })
})

describe('the key and server text in messages', () => {
  it('removes the key from a server message and a network message, and bounds their length', async () => {
    const leaky = { status: 400, body: { error: { code: 'X', message: `bad ${KEY} `.repeat(200) } } }
    const a = await caught(client(server([leaky])).authorize(refund))
    expect(a!.message).not.toContain(KEY)
    expect(a!.message).toContain('[key]')
    expect(a!.message.length).toBeLessThanOrEqual(500)
    const b = await caught(
      client(server([new TypeError(`invalid header Bearer ${KEY}`)]), { maxRetries: 0 }).authorize(refund),
    )
    expect(b).toMatchObject({ code: 'NETWORK' })
    expect(b!.message).not.toContain(KEY)
  })

  it('a thrown value that is not an Error is still a NETWORK error', async () => {
    const s = server([{ status: 200 }])
    const broken = (async () => {
      throw 'socket closed'
    }) as unknown as typeof fetch
    void s
    const error = await caught(client(s, { fetch: broken, maxRetries: 0 }).authorize(refund))
    expect(error).toMatchObject({ code: 'NETWORK', message: 'socket closed' })
    const nothing = (async () => {
      throw null
    }) as unknown as typeof fetch
    expect(await caught(client(s, { fetch: nothing, maxRetries: 0 }).authorize(refund))).toMatchObject({
      code: 'NETWORK',
    })
  })

  // regression: a key with a line break reached fetch, whose own error message quotes the header value.
  it.each(['aa key', 'aa_key\r\nx-injected: 1', 'aa_kéy', '\tkey'])('refuses the key %j', (apiKey) => {
    const error = config({ apiKey })
    expect(error).toMatchObject({ code: 'CONFIG' })
    expect(error!.message).not.toContain('aa')
  })

  it('refuses a key that is not text', () => {
    expect(config({ apiKey: 123 as unknown as string })).toMatchObject({ code: 'CONFIG' })
  })
})

describe('uncertain outcomes', () => {
  it('execute returns UNKNOWN as it is, and it is never reported as executed', async () => {
    const s = server([{ status: 200, body: unknown }])
    const state = await client(s).execute('req_1')
    expect(state.status).toBe('UNKNOWN')
    expect(isUncertain(state)).toBe(true)
    expect(isExecuted(state)).toBe(false)
    let error: unknown
    try {
      requireExecuted(state)
    } catch (e) {
      error = e
    }
    expect(error).toMatchObject({
      code: 'OUTCOME_UNCERTAIN',
      category: 'uncertain_outcome',
      retryable: false,
      status: 0,
      details: { id: 'req_1', requestId: 'r-1', status: 'UNKNOWN', statusReason: 'DOWNSTREAM_UNCERTAIN' },
    })
  })

  it('an unknown execution outcome is uncertain whatever the status says', () => {
    const odd = full({ execution: { outcome: 'unknown', receiptId: null, result: null, error: null } })
    expect(isUncertain(odd)).toBe(true)
    expect(isExecuted(odd)).toBe(false)
    expect(() => requireExecuted(odd)).toThrow(/did not confirm/)
  })

  it('a state without execution details is neither executed nor uncertain', () => {
    const bare = { status: 'EXECUTED' } as unknown as ActionState
    expect(isExecuted(bare)).toBe(false)
    expect(isUncertain(bare)).toBe(false)
  })
})

describe('requireExecuted', () => {
  const none = { outcome: 'not_started', receiptId: null, result: null, error: null } as const
  const thrown = (state: ActionState) => {
    try {
      requireExecuted(state)
    } catch (e) {
      return e as AccreditedError
    }
    return undefined
  }

  it('returns a confirmed execution unchanged', () => {
    const state = full()
    expect(requireExecuted(state)).toBe(state)
    expect(isExecuted(state)).toBe(true)
    expect(isUncertain(state)).toBe(false)
  })

  it.each([
    [
      { decision: 'DENY', status: 'DENIED', reasonCode: 'HARD_LIMIT_EXCEEDED' },
      'POLICY_DENIED',
      'policy_denial',
    ],
    [
      { decision: 'DENY', status: 'DENIED', reasonCode: 'AGENT_SUSPENDED' },
      'AGENT_SUSPENDED',
      'agent_suspension',
    ],
    [
      { decision: 'DENY', status: 'DENIED', reasonCode: 'ORG_SUSPENDED' },
      'AGENT_SUSPENDED',
      'agent_suspension',
    ],
    [
      { status: 'CANCELLED', reasonCode: 'WITHIN_POLICY', statusReason: 'AGENT_SUSPENDED' },
      'AGENT_SUSPENDED',
      'agent_suspension',
    ],
    [
      { decision: 'REQUIRE_APPROVAL', status: 'APPROVAL_DENIED', reasonCode: 'LIMIT_EXCEEDED' },
      'POLICY_DENIED',
      'policy_denial',
    ],
    [{ decision: 'REQUIRE_APPROVAL', status: 'EXPIRED' }, 'POLICY_DENIED', 'policy_denial'],
    [{ status: 'CANCELLED' }, 'POLICY_DENIED', 'policy_denial'],
    [{ status: 'FAILED', statusReason: 'DOWNSTREAM_FAILED' }, 'EXECUTION_FAILED', 'execution_failed'],
    [{ decision: 'REQUIRE_APPROVAL', status: 'PENDING_APPROVAL' }, 'NOT_EXECUTED', 'not_executed'],
    [{ status: 'AUTHORIZED' }, 'NOT_EXECUTED', 'not_executed'],
    [{ status: 'DISPATCHING' }, 'NOT_EXECUTED', 'not_executed'],
  ] as Array<[Partial<ActionState>, string, ErrorCategory]>)('%j throws %s', (over, code, category) => {
    const execution = { ...none, outcome: over.status === 'FAILED' ? 'failed' : 'not_started' } as const
    const error = thrown(full({ execution, ...over }))
    expect(error).toBeInstanceOf(AccreditedError)
    expect(error).toMatchObject({ code, category, retryable: false })
    expect(error!.details).toMatchObject({ id: 'req_1', status: over.status })
  })
})

describe('an answer with no usable decision', () => {
  // Fail closed: code that branches on `decision !== 'DENY'` must never see one of these.
  it.each([
    { id: 'req_1', status: 'AUTHORIZED' },
    { id: 'req_1', decision: 'ALLOW' },
    { id: 'req_1', decision: 'ALLOW', status: '' },
    { id: 'req_1', decision: 'allow', status: 'AUTHORIZED' },
    { id: 'req_1', decision: 'MAYBE', status: 'AUTHORIZED' },
    { id: 'req_1', decision: true, status: 'AUTHORIZED' },
    { id: 'req_1', decision: 'ALLOW', status: 7 },
  ])('%j is INVALID_RESPONSE from authorize, getStatus and execute', async (body) => {
    const s = server([{ status: 200, body }])
    const c = client(s)
    for (const call of [c.authorize(refund), c.getStatus('req_1'), c.execute('req_1')])
      expect(await caught(call)).toMatchObject({ code: 'INVALID_RESPONSE', category: 'invalid_response' })
  })
})

describe('redirects', () => {
  it('asks fetch not to follow redirects', async () => {
    const s = server([{ status: 200, body: full() }])
    await client(s).authorize(refund)
    expect(s.calls[0]!.init.redirect).toBe('manual')
  })

  it.each([301, 302, 303, 307, 308])(
    'a %i is an error, is not retried and nothing is sent elsewhere',
    async (status) => {
      const s = server([{ status, headers: { location: 'https://elsewhere.test/api/v1/actions/authorize' } }])
      const error = await caught(client(s).authorize(refund))
      expect(error).toMatchObject({
        code: 'REDIRECT',
        status,
        category: 'invalid_response',
        retryable: false,
      })
      expect(s.calls).toHaveLength(1)
      expect(s.calls.every((c) => c.url.startsWith('https://gw.test/'))).toBe(true)
    },
  )

  it('a browser-style opaque redirect is refused too', async () => {
    const opaque = (async () => ({ type: 'opaqueredirect', status: 0, ok: false })) as unknown as typeof fetch
    const error = await caught(client(server([{ status: 200 }]), { fetch: opaque }).execute('req_1'))
    expect(error).toMatchObject({ code: 'REDIRECT', status: 0, retryable: false })
  })

  it('really does not follow one over a socket', async () => {
    const { createServer } = await import('node:http')
    const hits: string[] = []
    const target = createServer((req, res) => {
      hits.push(`target ${req.headers.authorization}`)
      res.end(JSON.stringify(full()))
    })
    const origin = createServer((req, res) => {
      hits.push('origin')
      res.writeHead(307, { location: `http://127.0.0.1:${(target.address() as { port: number }).port}/x` })
      res.end()
    })
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r))
    await new Promise<void>((r) => origin.listen(0, '127.0.0.1', r))
    try {
      const c = init({
        baseUrl: `http://127.0.0.1:${(origin.address() as { port: number }).port}`,
        apiKey: KEY,
        batch: { flushIntervalMs: 0 },
      })
      expect(await caught(c.authorize(refund))).toMatchObject({ code: 'REDIRECT', status: 307 })
      expect(hits).toEqual(['origin'])
    } finally {
      target.close()
      origin.close()
    }
  })
})

describe('the base URL', () => {
  it.each([
    'http://127.0.0.1:8791',
    'http://127.8.9.10',
    'http://localhost:8791/',
    'http://LOCALHOST',
    'http://gateway.localhost:8080',
    'http://[::1]:8791',
    'https://gw.test',
    'https://gw.test:8443/prefix',
    '  https://gw.test  ',
  ])('accepts %s', (baseUrl) => {
    expect(config({ baseUrl })).toBeUndefined()
  })

  it.each([
    'http://gw.test',
    'http://10.0.0.5:8791',
    'http://192.168.1.20',
    'http://127.0.0.1.evil.test',
    'http://localhost.evil.test',
    'http://[::2]',
    'http://0.0.0.0:8791',
  ])('refuses plain http to %s', (baseUrl) => {
    const error = config({ baseUrl })
    expect(error).toMatchObject({ code: 'CONFIG', status: 0 })
    expect(error!.message).toContain('allowInsecureHttp')
  })

  it('allows plain http to another host only when asked to', async () => {
    const s = server([{ status: 200, body: full() }])
    await client(s, { baseUrl: 'http://gateway:8791', allowInsecureHttp: true }).getStatus('req_1')
    expect(s.calls[0]!.url).toBe('http://gateway:8791/api/v1/actions/req_1')
    expect(
      config({ baseUrl: 'http://gateway:8791', allowInsecureHttp: 'yes' as unknown as boolean }),
    ).toMatchObject({
      code: 'CONFIG',
    })
  })

  it.each([
    '127.0.0.1:8791',
    'gw.test',
    'ftp://gw.test',
    'file:///etc/passwd',
    'javascript:alert(1)',
    '//gw.test',
    'https://',
    'https://user:pass@gw.test',
    'https://user@gw.test',
    'https://gw.test/?x=1',
    'https://gw.test/#frag',
    ' ',
  ])('refuses %j', (baseUrl) => {
    expect(config({ baseUrl })).toMatchObject({ code: 'CONFIG', category: 'configuration' })
  })

  it('refuses a base URL that is not text', () => {
    expect(config({ baseUrl: new URL('https://gw.test') as unknown as string })).toMatchObject({
      code: 'CONFIG',
    })
  })

  it('never calls fetch when the configuration is refused', () => {
    const s = server([{ status: 200 }])
    expect(() => init({ baseUrl: 'http://gw.test', apiKey: KEY, fetch: s.fetch })).toThrow(AccreditedError)
    expect(s.calls).toHaveLength(0)
  })
})

describe('Retry-After', () => {
  it.each([429, 503])('waits as long as a %i asks, then sends the same request again', async (status) => {
    vi.useFakeTimers()
    const s = server([
      fail(status, status === 429 ? 'RATE_LIMITED' : 'UPSTREAM_UNAVAILABLE', { 'retry-after': '3' }),
      { status: 200, body: full({ status: 'AUTHORIZED' }) },
    ])
    const state = (await settle(client(s).authorize(refund))) as ActionState
    expect(state.status).toBe('AUTHORIZED')
    expect(s.calls).toHaveLength(2)
    const waited = s.calls[1]!.at - s.calls[0]!.at
    expect(waited).toBeGreaterThanOrEqual(3000)
    expect(waited).toBeLessThan(3100)
    expect(s.calls[1]!.body.requestId).toBe(s.calls[0]!.body.requestId)
  })

  it('reads an HTTP date', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-27T10:00:00Z'))
    const s = server([
      fail(429, 'RATE_LIMITED', { 'retry-after': 'Sun, 27 Dec 2026 10:00:02 GMT' }),
      { status: 200, body: full() },
    ])
    await settle(client(s).getStatus('req_1'))
    const waited = s.calls[1]!.at - s.calls[0]!.at
    expect(waited).toBeGreaterThanOrEqual(2000)
    expect(waited).toBeLessThan(2100)
  })

  it('a short Retry-After never shortens the backoff', async () => {
    vi.useFakeTimers()
    const s = server([fail(429, 'RATE_LIMITED', { 'retry-after': '0' }), { status: 200, body: full() }])
    await settle(client(s).getStatus('req_1'))
    expect(s.calls[1]!.at - s.calls[0]!.at).toBeGreaterThanOrEqual(200)
  })

  it('fails at once, with the wait on the error, when the server asks for longer than the cap', async () => {
    vi.useFakeTimers()
    const s = server([fail(429, 'RATE_LIMITED', { 'retry-after': '11' })])
    const started = Date.now()
    const error = (await settle(client(s).authorize(refund))) as AccreditedError
    expect(error).toMatchObject({ code: 'RATE_LIMITED', category: 'rate_limit', retryAfterMs: 11_000 })
    expect(s.calls).toHaveLength(1)
    expect(Date.now() - started).toBeLessThan(100)
  })

  it('the cap is configurable and checked', async () => {
    vi.useFakeTimers()
    const s = server([
      fail(503, 'UPSTREAM_UNAVAILABLE', { 'retry-after': '20' }),
      { status: 200, body: full() },
    ])
    await settle(client(s, { maxRetryAfterMs: 20_000 }).getStatus('req_1'))
    expect(s.calls[1]!.at - s.calls[0]!.at).toBeGreaterThanOrEqual(20_000)
    expect(config({ maxRetryAfterMs: -1 })).toMatchObject({ code: 'CONFIG' })
    expect(config({ maxRetryAfterMs: 0 })).toBeUndefined()
  })

  it('stays bounded: never more than maxRetries + 1 attempts whatever the header says', async () => {
    vi.useFakeTimers()
    const s = server([fail(429, 'RATE_LIMITED', { 'retry-after': '1' })])
    const error = (await settle(client(s, { maxRetries: 2 }).authorize(refund))) as AccreditedError
    expect(error).toMatchObject({ code: 'RATE_LIMITED', retryAfterMs: 1000 })
    expect(s.calls).toHaveLength(3)
    expect(new Set(s.calls.map((c) => c.body.requestId)).size).toBe(1)
  })

  it.each(['soon', '-5', '', '1e3', 'Infinity'])('ignores the unusable value %j', async (value) => {
    vi.useFakeTimers()
    const s = server([fail(429, 'RATE_LIMITED', { 'retry-after': value }), { status: 200, body: full() }])
    await settle(client(s).getStatus('req_1'))
    expect(s.calls).toHaveLength(2)
    expect(s.calls[1]!.at - s.calls[0]!.at).toBeLessThan(400)
  })

  it('is ignored on answers other than 429 and 503', async () => {
    vi.useFakeTimers()
    const s = server([fail(500, 'INTERNAL', { 'retry-after': '9' }), { status: 200, body: full() }])
    await settle(client(s).getStatus('req_1'))
    expect(s.calls[1]!.at - s.calls[0]!.at).toBeLessThan(400)
    const refused = await settle(
      client(server([fail(400, 'VALIDATION_FAILED', { 'retry-after': '9' })])).getStatus('x'),
    )
    expect((refused as AccreditedError).retryAfterMs).toBeUndefined()
  })

  it('a quota that is used up is never retried, with or without the header', async () => {
    const s = server([fail(429, 'QUOTA_EXCEEDED', { 'retry-after': '1' })])
    const error = await caught(client(s).authorize(refund))
    expect(error).toMatchObject({ code: 'QUOTA_EXCEEDED', retryable: false })
    expect(s.calls).toHaveLength(1)
  })

  it('a response object without headers does not break the client', async () => {
    const bare = (async () => ({
      status: 429,
      ok: false,
      json: async () => ({ error: { code: 'RATE_LIMITED', message: 'slow down' } }),
    })) as unknown as typeof fetch
    const error = await caught(
      client(server([{ status: 200 }]), { fetch: bare, maxRetries: 0 }).getStatus('x'),
    )
    expect(error).toMatchObject({ code: 'RATE_LIMITED' })
    expect(error!.retryAfterMs).toBeUndefined()
  })

  it('background flushes pause for as long as the server asked; an explicit flush does not', async () => {
    vi.useFakeTimers()
    const s = server([
      fail(429, 'RATE_LIMITED', { 'retry-after': '30' }),
      { status: 200, body: { accepted: 1 } },
    ])
    const errors: AccreditedError[] = []
    const c = client(s, {
      maxRetries: 0,
      batch: { flushIntervalMs: 1000, maxSize: 100 },
      onError: (e) => errors.push(e as AccreditedError),
    })
    c.observe({ type: 'custom' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(s.calls).toHaveLength(1)
    expect(errors[0]).toMatchObject({ code: 'RATE_LIMITED', retryAfterMs: 30_000 })
    expect(c.queued).toBe(1)
    await vi.advanceTimersByTimeAsync(28_000)
    expect(s.calls).toHaveLength(1) // the timer fired 28 times and sent nothing
    await vi.advanceTimersByTimeAsync(2000)
    expect(s.calls).toHaveLength(2)
    expect(c.queued).toBe(0)
    await c.close()
  })

  it('an explicit flush goes out even during a pause, and a long pause is capped at a minute', async () => {
    vi.useFakeTimers()
    const s = server([
      fail(429, 'RATE_LIMITED', { 'retry-after': '3600' }),
      fail(429, 'RATE_LIMITED', { 'retry-after': '3600' }),
      { status: 200, body: { accepted: 1 } },
    ])
    const c = client(s, { maxRetries: 0, batch: { flushIntervalMs: 1000, maxSize: 100 }, onError: () => {} })
    c.observe({ type: 'custom' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(s.calls).toHaveLength(1)
    await expect(c.flush()).rejects.toMatchObject({ code: 'RATE_LIMITED' })
    expect(s.calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(59_000)
    expect(s.calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(2000)
    expect(s.calls).toHaveLength(3)
    await c.close()
  })
})

describe('a timeout while the body is still arriving', () => {
  it('is a TIMEOUT, not an unreadable answer', async () => {
    const slowBody = ((_url: string, request: RequestInit) =>
      Promise.resolve({
        status: 200,
        ok: true,
        type: 'basic',
        json: () =>
          new Promise((_resolve, reject) =>
            request.signal!.addEventListener('abort', () => reject(new Error('terminated'))),
          ),
      })) as unknown as typeof fetch
    const c = client(server([{ status: 200 }]), { fetch: slowBody, timeoutMs: 20, maxRetries: 0 })
    expect(await caught(c.execute('req_1'))).toMatchObject({ code: 'TIMEOUT', category: 'timeout' })
  })
})

describe('a caller-supplied event id', () => {
  it('is sent as given, so reporting the event again is the same event', async () => {
    const s = server([{ status: 200, body: { accepted: 2 } }])
    const c = client(s)
    expect(c.observe({ type: 'custom', eventId: 'job-42:step.1_a' })).toBe(true)
    expect(c.observe({ type: 'custom' })).toBe(true)
    await c.flush()
    const [mine, generated] = s.calls[0]!.body.events
    expect(mine.eventId).toBe('job-42:step.1_a')
    expect(generated.eventId).toMatch(/^sdk-[0-9a-f-]{36}$/)
  })

  it.each(['short', 'has space in it', 'x'.repeat(129), 'slash/not/allowed', '', 12345678])(
    'refuses %j without queueing it, and says so',
    (eventId) => {
      const seen: AccreditedError[] = []
      const c = client(server([{ status: 200 }]), { onError: (e) => seen.push(e as AccreditedError) })
      expect(c.observe({ type: 'custom', eventId: eventId as string })).toBe(false)
      expect(c.queued).toBe(0)
      expect(seen[0]).toMatchObject({ code: 'INVALID_EVENT', category: 'event_dropped' })
    },
  )
})
