// Zero-configuration init (AA_API_KEY, AA_BASE_URL, the hosted default) and the wrap helper.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccreditedError, DEFAULT_BASE_URL, init, type FetchLike } from '../src/index'

const KEY = 'aa_sbx_SECRETKEYVALUE'
function server() {
  const calls: Array<{ url: string; headers: Record<string, string>; body: any }> = []
  const fetch: FetchLike = async (url, request) => {
    const body = request.body ? JSON.parse(request.body) : undefined
    calls.push({ url, headers: request.headers, body })
    return {
      ok: true,
      status: 200,
      json: async () => ({ accepted: body?.events?.length ?? 0, duplicates: 0 }),
    }
  }
  const events = () => calls.flatMap((c) => c.body?.events ?? [])
  return { calls, fetch, events }
}
const quiet = { batch: { flushIntervalMs: 0 } }
afterEach(() => vi.unstubAllEnvs())

describe('init without arguments', () => {
  it('reads the key from AA_API_KEY and uses the hosted service', async () => {
    vi.stubEnv('AA_API_KEY', KEY)
    vi.stubEnv('AA_BASE_URL', '')
    const s = server()
    const c = init({ fetch: s.fetch, ...quiet })
    c.observe({ type: 'custom' })
    await c.flush()
    expect(s.calls[0]!.url).toBe(`${DEFAULT_BASE_URL}/api/v1/events/batch`)
    expect(s.calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`)
  })

  it('reads the address from AA_BASE_URL', async () => {
    vi.stubEnv('AA_API_KEY', KEY)
    vi.stubEnv('AA_BASE_URL', 'http://127.0.0.1:8791')
    const s = server()
    const c = init({ fetch: s.fetch, ...quiet })
    c.observe({ type: 'custom' })
    await c.flush()
    expect(s.calls[0]!.url).toBe('http://127.0.0.1:8791/api/v1/events/batch')
  })

  it('prefers what is passed over the environment', async () => {
    vi.stubEnv('AA_API_KEY', 'aa_sbx_FROM_ENV')
    vi.stubEnv('AA_BASE_URL', 'https://env.test')
    const s = server()
    const c = init({ baseUrl: 'https://given.test', apiKey: KEY, fetch: s.fetch, ...quiet })
    c.observe({ type: 'custom' })
    await c.flush()
    expect(s.calls[0]!.url).toBe('https://given.test/api/v1/events/batch')
    expect(s.calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`)
  })

  it('says how to supply the key when there is none', () => {
    vi.stubEnv('AA_API_KEY', '')
    let error: unknown
    try {
      init()
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(AccreditedError)
    expect((error as AccreditedError).code).toBe('CONFIG')
    expect((error as AccreditedError).message).toMatch(/AA_API_KEY/)
  })

  it('does not fall back to the environment for an empty option', () => {
    vi.stubEnv('AA_API_KEY', KEY)
    expect(() => init({ apiKey: '' })).toThrow(/baseUrl and apiKey/)
    expect(() => init({ baseUrl: '' })).toThrow(/baseUrl and apiKey/)
  })
})

describe('wrap', () => {
  const make = () => {
    const s = server()
    const errors: Error[] = []
    const c = init({
      baseUrl: 'https://gw.test',
      apiKey: KEY,
      fetch: s.fetch,
      onError: (e) => errors.push(e),
      ...quiet,
    })
    return { s, c, errors }
  }

  it('reports one completed event per call and returns the value unchanged', async () => {
    const { s, c } = make()
    const add = c.wrap('calc', 'add', (a: number, b: number) => a + b)
    expect(add(2, 3)).toBe(5)
    await c.flush()
    expect(s.events()).toMatchObject([{ type: 'action.completed', tool: 'calc', action: 'add' }])
    expect(s.events()[0]).not.toHaveProperty('params')
  })

  it('reports a failure and rethrows the same error', async () => {
    const { s, c } = make()
    const boom = new Error('card declined: 4242')
    const charge = c.wrap('billing', 'charge', () => {
      throw boom
    })
    expect(() => charge()).toThrow(boom)
    await c.flush()
    expect(s.events()).toMatchObject([{ type: 'action.failed', tool: 'billing', action: 'charge' }])
    expect(JSON.stringify(s.events())).not.toContain('4242')
  })

  it('reports an async call when it settles and hands back the same promise', async () => {
    const { s, c } = make()
    const inner = Promise.resolve('receipt')
    const ok = c.wrap('billing', 'refund', () => inner)
    const returned = ok()
    expect(returned).toBe(inner)
    expect(c.queued).toBe(0)
    expect(await returned).toBe('receipt')
    const bad = c.wrap('billing', 'refund', async () => {
      throw new Error('no')
    })
    await expect(bad()).rejects.toThrow('no')
    await c.flush()
    expect(s.events().map((e) => e.type)).toEqual(['action.completed', 'action.failed'])
  })

  it('adds what describe returns, and only that', async () => {
    const { s, c } = make()
    const refund = c.wrap(
      'billing',
      'invoice.refund',
      (_invoice: string, _cents: number, _card: string) => 'ok',
      {
        describe: (invoice, cents) => ({ resourceRef: invoice, amountMinor: cents, currency: 'USD' }),
        attempts: true,
      },
    )
    refund('inv_1', 12_500, '4111111111111111')
    await c.flush()
    expect(s.events()).toMatchObject([
      { type: 'action.attempted', resourceRef: 'inv_1', amountMinor: 12_500, currency: 'USD' },
      { type: 'action.completed', resourceRef: 'inv_1', amountMinor: 12_500, currency: 'USD' },
    ])
    expect(JSON.stringify(s.events())).not.toContain('4111')
  })

  it('still runs the call when describe throws, and when describe tries to rename the tool', async () => {
    const { s, c, errors } = make()
    const a = c.wrap('t', 'a', () => 1, {
      describe: () => {
        throw new Error('bad describe')
      },
    })
    expect(a()).toBe(1)
    expect(errors.map((e) => e.message)).toEqual(['bad describe'])
    const b = c.wrap('t', 'b', () => 2, { describe: () => ({ tool: 'other', type: 'custom' }) as never })
    expect(b()).toBe(2)
    await c.flush()
    expect(s.events()).toMatchObject([
      { type: 'action.completed', tool: 't', action: 'a' },
      { type: 'action.completed', tool: 't', action: 'b' },
    ])
  })

  it('keeps `this` and never lets reporting break the call', async () => {
    const { c } = make()
    const account = {
      balance: 7,
      read: c.wrap('bank', 'read', function (this: { balance: number }) {
        return this.balance
      }),
    }
    expect(account.read()).toBe(7)
    const full = init({
      baseUrl: 'https://gw.test',
      apiKey: KEY,
      fetch: server().fetch,
      batch: { flushIntervalMs: 0, maxQueue: 1 },
      redact: () => {
        throw new Error('redact broke')
      },
    })
    expect(full.wrap('t', 'a', () => 'fine')()).toBe('fine')
  })
})
