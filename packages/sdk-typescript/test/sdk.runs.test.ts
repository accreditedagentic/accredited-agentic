// Runs, model calls, failure classification and the local run limits.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AccreditedError,
  classifyError,
  init,
  isRunLimitExceeded,
  RunLimitExceeded,
  type FetchLike,
  type InitOptions,
} from '../src/index'

const KEY = 'aa_sbx_SECRETKEYVALUE'
const ID = /^[A-Za-z0-9._:-]{8,64}$/
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function make(extra: InitOptions = {}) {
  const bodies: string[] = []
  const fetch: FetchLike = async (_url, request) => {
    bodies.push(request.body ?? '')
    const sent = JSON.parse(request.body ?? '{}')
    return { ok: true, status: 200, json: async () => ({ accepted: sent.events.length, duplicates: 0 }) }
  }
  const errors: Error[] = []
  const aa = init({
    baseUrl: 'https://gateway.test',
    apiKey: KEY,
    fetch,
    batch: { flushIntervalMs: 0, maxSize: 100 },
    onError: (e) => errors.push(e),
    ...extra,
  })
  /** Flushes and returns every event the server was sent, as it was sent. */
  const sent = async (): Promise<any[]> => {
    await aa.flush()
    return bodies.flatMap((b) => JSON.parse(b).events)
  }
  return { aa, errors, sent, bodies }
}
afterEach(() => vi.restoreAllMocks())

describe('run', () => {
  it('reports the start and the end of a function and returns what it returns', async () => {
    const { aa, sent } = make()
    expect(aa.run('nightly-report', () => 42)).toBe(42)
    const [started, completed] = await sent()
    expect(started).toMatchObject({ type: 'run.started', name: 'nightly-report' })
    expect(started.runId).toMatch(ID)
    expect(started.spanId).toMatch(ID)
    expect(started.durationMs).toBeUndefined()
    expect(completed).toMatchObject({ type: 'run.completed', name: 'nightly-report', runId: started.runId })
    expect(Number.isInteger(completed.durationMs)).toBe(true)
    expect(completed.errorKind).toBeUndefined()
    expect(await sent()).toHaveLength(2)
  })

  it('hands back the function’s own promise and reports when it settles', async () => {
    const { aa, sent } = make()
    const promise = Promise.resolve('done')
    expect(aa.run('job', () => promise)).toBe(promise)
    expect((await sent()).map((e) => e.type)).toEqual(['run.started', 'run.completed'])
  })

  it('reports a failure by kind and class and rethrows the same error', async () => {
    const { aa, sent } = make()
    const boom = new TypeError('the customer is jane@example.com')
    expect(() =>
      aa.run('sync', () => {
        throw boom
      }),
    ).toThrow(boom)
    const rejected = aa.run('async', async () => {
      await sleep(1)
      throw boom
    })
    await expect(rejected).rejects.toBe(boom)
    const events = await sent()
    const failed = events.filter((e) => e.type === 'run.failed')
    expect(failed).toHaveLength(2)
    for (const e of failed) expect(e).toMatchObject({ errorKind: 'application', errorType: 'TypeError' })
    expect(Number.isInteger(failed[1].durationMs)).toBe(true)
  })

  it('never sends the error message', async () => {
    const { aa, sent, bodies } = make()
    const refund = aa.wrap('billing', 'invoice.refund', () => {
      throw new Error('card 4242 4242 4242 4242 declined')
    })
    expect(() => aa.run('r', () => refund())).toThrow(/declined/)
    aa.modelCall({ model: 'm', error: new Error('prompt was: tell me a secret') })
    await sent()
    expect(bodies.join('')).not.toMatch(/4242|declined|secret/)
  })

  it('carries the run to wrapped calls made inside, across await', async () => {
    const { aa, sent } = make()
    const inner = aa.wrap('crm', 'contact.read', async () => 'c')
    const outer = aa.wrap('crm', 'contact.sync', async () => {
      await sleep(1)
      return inner()
    })
    await aa.run('sync-contacts', async () => {
      await sleep(1)
      expect(aa.currentRun()).toMatchObject({ name: 'sync-contacts' })
      await outer()
    })
    const events = await sent()
    const run = events.find((e) => e.type === 'run.started')
    const read = events.find((e) => e.action === 'contact.read')
    const sync = events.find((e) => e.action === 'contact.sync')
    expect(sync).toMatchObject({ type: 'action.completed', runId: run.runId, parentSpanId: run.spanId })
    expect(read).toMatchObject({ type: 'action.completed', runId: run.runId, parentSpanId: sync.spanId })
    expect(new Set([run.spanId, sync.spanId, read.spanId]).size).toBe(3)
    expect(aa.currentRun()).toBeUndefined()
  })

  it('keeps two runs that overlap apart', async () => {
    const { aa, sent } = make()
    const step = aa.wrap('t', 'step', async (label: string) => label)
    const job = (label: string, wait: number) =>
      aa.run(label, async () => {
        await sleep(wait)
        await step(label)
      })
    await Promise.all([job('a', 5), job('b', 1)])
    const events = await sent()
    const runOf = (name: string) => events.find((e) => e.type === 'run.started' && e.name === name).runId
    const steps = events.filter((e) => e.type === 'action.completed')
    expect(steps).toHaveLength(2)
    expect(runOf('a')).not.toBe(runOf('b'))
    for (const s of steps) expect([runOf('a'), runOf('b')]).toContain(s.runId)
    expect(steps[0].runId).not.toBe(steps[1].runId)
  })

  it('links a run started inside a run to its parent and passes the session on', async () => {
    const { aa, sent } = make()
    aa.run(
      'parent',
      () => {
        aa.run('child', () => {
          expect(aa.currentRun()).toMatchObject({ name: 'child', sessionId: 'session-0001' })
        })
        aa.run('other-session', () => undefined, { sessionId: 'session-0002' })
      },
      { sessionId: 'session-0001' },
    )
    const events = await sent()
    const started = Object.fromEntries(events.filter((e) => e.type === 'run.started').map((e) => [e.name, e]))
    expect(started.parent.parentRunId).toBeUndefined()
    expect(started.parent.sessionId).toBe('session-0001')
    expect(started.child).toMatchObject({
      parentRunId: started.parent.runId,
      parentSpanId: started.parent.spanId,
      sessionId: 'session-0001',
    })
    expect(started['other-session'].sessionId).toBe('session-0002')
    expect(aa.currentRun()).toBeUndefined()
  })

  it('reports an unusable session id or limit instead of throwing, and leaves it out', async () => {
    const { aa, errors, sent } = make()
    const tool = aa.wrap('t', 'a', () => 1)
    const value = aa.run('r', () => tool() + tool(), {
      sessionId: 'no',
      maxToolCalls: -1,
      maxDurationMs: Number.NaN,
    })
    expect(value).toBe(2)
    expect(errors.map((e) => (e as AccreditedError).code)).toEqual(['CONFIG', 'CONFIG', 'CONFIG'])
    const events = await sent()
    expect(events.map((e) => e.type)).toContain('run.completed')
    for (const e of events) expect(e.sessionId).toBeUndefined()
  })

  it('says why the run failed when a tool error ends it', async () => {
    const { aa, sent } = make()
    const flaky = aa.wrap('search', 'query', () => {
      throw new Error('boom')
    })
    const limited = aa.wrap('search', 'query', async () => {
      throw Object.assign(new Error('slow down'), { status: 429 })
    })
    expect(() => aa.run('one', () => flaky())).toThrow('boom')
    await expect(aa.run('two', () => limited())).rejects.toThrow('slow down')
    // The outer run ends with the same error as the inner one, so it carries the same kind.
    expect(() => aa.run('outer', () => aa.run('inner', () => flaky()))).toThrow('boom')
    const failed = (await sent()).filter((e) => e.type === 'run.failed')
    expect(Object.fromEntries(failed.map((e) => [e.name, e.errorKind]))).toEqual({
      one: 'tool',
      two: 'resource_limit',
      inner: 'tool',
      outer: 'tool',
    })
  })

  it('runs the function unreported when the run cannot be started', async () => {
    const { aa, errors, sent } = make()
    vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(() => {
      throw new Error('no entropy')
    })
    const tool = aa.wrap('t', 'a', (n: number) => n * 2)
    expect(aa.run('r', () => tool(21))).toBe(42)
    expect(aa.modelCall({ model: 'm' })).toBe(false)
    expect(errors.length).toBeGreaterThan(0)
    expect(errors.every((e) => e.message === 'no entropy')).toBe(true)
    vi.restoreAllMocks()
    expect(await sent()).toEqual([])
  })

  it('passes the result through when reporting fails in the middle of a run', async () => {
    const { aa, errors } = make()
    const tool = aa.wrap('t', 'a', (n: number) => n + 1)
    const model = aa.wrapModel(() => ({ text: 'hi' }))
    const value = aa.run('r', () => {
      vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(() => {
        throw new Error('no entropy')
      })
      return [tool(1), model()]
    })
    expect(value).toEqual([2, { text: 'hi' }])
    expect(errors.length).toBeGreaterThan(0)
  })
})

describe('wrap', () => {
  it('outside a run sends the duration and no run ids, one event per call', async () => {
    const { aa, sent } = make()
    const ok = aa.wrap('billing', 'invoice.read', () => 'inv')
    const bad = aa.wrap('billing', 'invoice.refund', async () => {
      throw new RangeError('nope')
    })
    ok()
    await expect(bad()).rejects.toThrow('nope')
    const events = await sent()
    expect(events).toHaveLength(2)
    const [read, refund] = events
    expect(read).toMatchObject({ type: 'action.completed', tool: 'billing', action: 'invoice.read' })
    expect(Number.isInteger(read.durationMs)).toBe(true)
    expect(read.errorKind).toBeUndefined()
    expect(refund).toMatchObject({ type: 'action.failed', errorKind: 'tool', errorType: 'RangeError' })
    for (const e of events)
      for (const field of ['runId', 'spanId', 'parentSpanId', 'sessionId']) expect(e[field]).toBeUndefined()
  })

  it('gives the attempt and the outcome of one call the same span', async () => {
    const { aa, sent } = make()
    const tool = aa.wrap('t', 'a', () => 1, { attempts: true, describe: () => ({ resourceRef: 'r_1' }) })
    aa.run('r', () => tool(), { sessionId: 'session-0001' })
    const [, attempted, completed] = await sent()
    expect(attempted).toMatchObject({ type: 'action.attempted', resourceRef: 'r_1' })
    expect(attempted.durationMs).toBeUndefined()
    expect(completed).toMatchObject({
      type: 'action.completed',
      spanId: attempted.spanId,
      runId: attempted.runId,
      sessionId: 'session-0001',
      resourceRef: 'r_1',
    })
  })

  it('does not let describe overwrite the ids of the run', async () => {
    const { aa, sent } = make()
    const tool = aa.wrap('t', 'a', () => 1, { describe: () => ({ runId: 'forged-run-id' }) as object })
    aa.run('r', () => tool())
    const [started, action] = await sent()
    expect(action.runId).toBe(started.runId)
  })
})

describe('modelCall and wrapModel', () => {
  it('records a finished call with exactly the fields given', async () => {
    const { aa, sent } = make()
    expect(
      aa.modelCall({
        model: 'claude-sonnet-4-5',
        provider: 'anthropic',
        inputTokens: 1200,
        outputTokens: 300,
        cachedInputTokens: 1000,
        durationMs: 812.4,
        costMicros: 5400,
        attempt: 2,
      }),
    ).toBe(true)
    const [event] = await sent()
    const { eventId, occurredAt, ...rest } = event
    expect(eventId).toMatch(/^sdk-/)
    expect(occurredAt).toBeTruthy()
    expect(rest).toEqual({
      type: 'model.completed',
      model: 'claude-sonnet-4-5',
      provider: 'anthropic',
      inputTokens: 1200,
      outputTokens: 300,
      cachedInputTokens: 1000,
      durationMs: 812,
      costMicros: 5400,
      attempt: 2,
    })
  })

  it('records a failed call by kind and class, inside the run it happened in', async () => {
    const { aa, sent } = make()
    class RateLimitError extends Error {}
    aa.run('r', () => {
      aa.modelCall({ model: 'gpt-x', provider: 'openai', error: new RateLimitError('later') })
      aa.modelCall({ model: 'gpt-x', error: Object.assign(new Error('bad'), { status: 400 }) })
    })
    const [started, limited, bad] = await sent()
    expect(limited).toMatchObject({
      type: 'model.failed',
      errorKind: 'resource_limit',
      errorType: 'RateLimitError',
      runId: started.runId,
      parentSpanId: started.spanId,
    })
    expect(limited.spanId).toMatch(ID)
    expect(bad).toMatchObject({ type: 'model.failed', errorKind: 'model', errorType: 'Error' })
  })

  it('wraps a model function: same arguments, same result, one event', async () => {
    const { aa, sent } = make()
    const service = {
      prefix: 'echo:',
      complete(this: { prefix: string }, request: { model: string; prompt: string }) {
        return { text: this.prefix + request.prompt, usage: { in: 7, out: 3 } }
      },
    }
    service.complete = aa.wrapModel(service.complete, {
      provider: 'local',
      model: (request) => request.model,
      usage: (result, request) => ({
        inputTokens: result.usage.in,
        outputTokens: result.usage.out + request.prompt.length * 0,
      }),
    })
    expect(service.complete({ model: 'tiny-1', prompt: 'hi' }).text).toBe('echo:hi')
    const events = await sent()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: 'model.completed',
      model: 'tiny-1',
      provider: 'local',
      inputTokens: 7,
      outputTokens: 3,
    })
    expect(JSON.stringify(events)).not.toContain('echo:hi')
  })

  it('hands back the function’s own promise and takes the model from usage when none was named', async () => {
    const { aa, sent } = make()
    const promise = Promise.resolve({ model: 'served-model' })
    const call = aa.wrapModel(() => promise, { usage: (r) => ({ model: r.model, costMicros: 12 }) })
    expect(call()).toBe(promise)
    await promise
    expect((await sent())[0]).toMatchObject({
      type: 'model.completed',
      model: 'served-model',
      costMicros: 12,
    })
  })

  it('reports a failure and rethrows it, sync and async, whatever was thrown', async () => {
    const { aa, sent } = make()
    const timeout = Object.assign(new Error('x'), { name: 'APIConnectionTimeoutError' })
    const sync = aa.wrapModel(
      () => {
        throw timeout
      },
      { model: 'm1' },
    )
    const async_ = aa.wrapModel(async () => {
      throw undefined
    })
    expect(() => sync()).toThrow(timeout)
    await expect(async_()).rejects.toBeUndefined()
    const [first, second] = await sent()
    expect(first).toMatchObject({
      type: 'model.failed',
      model: 'm1',
      errorKind: 'infrastructure',
      errorType: 'APIConnectionTimeoutError',
    })
    expect(second).toMatchObject({ type: 'model.failed', errorKind: 'model', errorType: 'Error' })
  })

  it('still reports the call when usage or model throws', async () => {
    const { aa, errors, sent } = make()
    const call = aa.wrapModel(() => 'answer', {
      model: () => {
        throw new Error('model reader')
      },
      usage: () => {
        throw new Error('usage reader')
      },
    })
    expect(call()).toBe('answer')
    expect(errors.map((e) => e.message).sort()).toEqual(['model reader', 'usage reader'])
    const [event] = await sent()
    expect(event.type).toBe('model.completed')
    expect(event.model).toBeUndefined()
    expect(Number.isInteger(event.durationMs)).toBe(true)
  })

  it('says the run failed because of the model when a model error ends it', async () => {
    const { aa, sent } = make()
    const call = aa.wrapModel(async () => {
      throw Object.assign(new Error('bad request'), { status: 400 })
    })
    await expect(aa.run('r', () => call())).rejects.toThrow('bad request')
    const failed = (await sent()).find((e) => e.type === 'run.failed')
    expect(failed).toMatchObject({ errorKind: 'model', errorType: 'Error' })
  })
})

describe('run limits', () => {
  it('stops the tool call after the limit before the function is called', async () => {
    const { aa, sent } = make()
    let calls = 0
    const described = vi.fn(() => ({}))
    const tool = aa.wrap('t', 'a', () => ++calls, { describe: described })
    let thrown: unknown
    try {
      aa.run(
        'capped',
        () => {
          tool()
          tool()
          tool()
        },
        { maxToolCalls: 2 },
      )
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(RunLimitExceeded)
    expect(isRunLimitExceeded(thrown)).toBe(true)
    expect(isRunLimitExceeded(new Error('other'))).toBe(false)
    const limit = thrown as RunLimitExceeded
    expect(limit).toMatchObject({ limit: 'maxToolCalls', value: 2 })
    expect(limit.message).toMatch(/2 tool calls/)
    expect(calls).toBe(2)
    expect(described).toHaveBeenCalledTimes(2)
    const events = await sent()
    expect(events.map((e) => e.type)).toEqual([
      'run.started',
      'action.completed',
      'action.completed',
      'run.failed',
    ])
    expect(events[3]).toMatchObject({ errorKind: 'resource_limit', errorType: 'RunLimitExceeded' })
    expect(limit.runId).toBe(events[0].runId)
  })

  it('ends the run as failed even when the agent caught the error, and returns its value', async () => {
    const { aa, sent } = make()
    const tool = aa.wrap('t', 'a', async () => 'ok')
    const model = aa.wrapModel(async () => 'text')
    const value = await aa.run(
      'capped',
      async () => {
        await tool()
        const second = await tool().catch((e: unknown) => e)
        // Once a limit is passed, model calls of the run are stopped as well.
        await expect(model()).rejects.toBeInstanceOf(RunLimitExceeded)
        return second
      },
      { maxToolCalls: 1 },
    )
    expect(value).toBeInstanceOf(RunLimitExceeded)
    const events = await sent()
    expect(events.at(-1)).toMatchObject({ type: 'run.failed', errorKind: 'resource_limit' })
    expect(events.filter((e) => e.type.startsWith('model.'))).toEqual([])
  })

  it('does not count model calls as tool calls', async () => {
    const { aa, sent } = make()
    const model = aa.wrapModel(() => 'text')
    aa.run('r', () => [model(), model(), model()], { maxToolCalls: 0 })
    expect((await sent()).map((e) => e.type)).toEqual([
      'run.started',
      'model.completed',
      'model.completed',
      'model.completed',
      'run.completed',
    ])
  })

  it('stops the first tool or model call after the time is up', async () => {
    const { aa, sent } = make()
    let modelCalls = 0
    const model = aa.wrapModel(async () => ++modelCalls)
    const run = aa.run(
      'timed',
      async () => {
        await model()
        await sleep(15)
        await model()
      },
      { maxDurationMs: 5 },
    )
    await expect(run).rejects.toMatchObject({ name: 'RunLimitExceeded', limit: 'maxDurationMs', value: 5 })
    await expect(run).rejects.toThrow(/5 ms/)
    expect(modelCalls).toBe(1)
    expect((await sent()).at(-1)).toMatchObject({ type: 'run.failed', errorKind: 'resource_limit' })
  })

  it('counts the calls of a run started inside against the outer run', async () => {
    const { aa, sent } = make()
    const tool = aa.wrap('t', 'a', () => 1)
    expect(() =>
      aa.run(
        'outer',
        () => {
          tool()
          aa.run('inner', () => tool())
        },
        { maxToolCalls: 1 },
      ),
    ).toThrow(RunLimitExceeded)
    const failed = (await sent()).filter((e) => e.type === 'run.failed')
    expect(failed.map((e) => [e.name, e.errorKind])).toEqual([
      ['inner', 'resource_limit'],
      ['outer', 'resource_limit'],
    ])
  })

  it('throws from a function that is not declared async, whatever it returns', () => {
    const { aa } = make()
    const tool = aa.wrap('t', 'a', () => Promise.resolve(1))
    const model = aa.wrapModel(() => Promise.resolve('text'))
    aa.run(
      'r',
      () => {
        expect(() => tool()).toThrow(RunLimitExceeded)
        expect(() => model()).toThrow(RunLimitExceeded)
      },
      { maxToolCalls: 0 },
    )
  })

  it('applies no limit outside a run', () => {
    const { aa } = make()
    const tool = aa.wrap('t', 'a', () => 1)
    expect([tool(), tool(), tool()]).toEqual([1, 1, 1])
  })
})

describe('classifyError', () => {
  const named = (name: string, more: object = {}) => Object.assign(new Error('m'), { name }, more)
  const cases: Array<[string, unknown, 'model' | 'tool' | undefined, string]> = [
    ['HTTP 429', { status: 429 }, 'model', 'resource_limit'],
    ['a quota code', named('Error', { code: 'insufficient_quota' }), 'model', 'resource_limit'],
    ['a rate limit class', named('RateLimitError'), undefined, 'resource_limit'],
    ['a run limit', new RunLimitExceeded('maxToolCalls', 1, 'run_12345678'), 'tool', 'resource_limit'],
    ['HTTP 401', { statusCode: 401 }, 'model', 'permission'],
    ['HTTP 403 on the response', { response: { status: 403 } }, 'tool', 'permission'],
    ['a permission class', named('PermissionDeniedError'), 'tool', 'permission'],
    ['HTTP 503', { status_code: 503 }, 'model', 'infrastructure'],
    ['a connection reset', named('Error', { code: 'ECONNRESET' }), 'tool', 'infrastructure'],
    ['a DNS failure', named('Error', { code: 'ENOTFOUND' }), undefined, 'infrastructure'],
    ['a class that only contains a system code', named('ResourceNotFoundError'), undefined, 'application'],
    ['a permission code', named('Error', { code: 'EACCES' }), 'tool', 'permission'],
    ['a DNS class', named('DNSError'), undefined, 'infrastructure'],
    ['a timeout', named('TimeoutError'), 'model', 'infrastructure'],
    [
      'fetch failed, by its cause',
      Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }),
      'model',
      'infrastructure',
    ],
    ['JSON.parse', new SyntaxError('Unexpected token'), 'model', 'invalid_response'],
    ['a validation class', named('ZodError'), 'tool', 'invalid_response'],
    ['a provider 400 from a model call', { status: 400, type: 'invalid_request_error' }, 'model', 'model'],
    ['any other error in a tool', new Error('x'), 'tool', 'tool'],
    ['any other error', new Error('x'), undefined, 'application'],
    ['a thrown string', 'rate limit quota timeout', undefined, 'application'],
    ['null', null, undefined, 'application'],
    ['the SDK’s own timeout', new AccreditedError('t', 'TIMEOUT', 0), undefined, 'infrastructure'],
    ['the SDK’s own 403', new AccreditedError('t', 'FORBIDDEN', 403), undefined, 'permission'],
  ]
  it.each(cases)('%s', (_label, error, context, expected) => {
    expect(classifyError(error, context)).toBe(expected)
  })

  it('goes by the status, the name and the code, never by the message', () => {
    expect(classifyError(new Error('429 rate limit timeout permission json'))).toBe('application')
  })

  it('answers with the context for an error that cannot be read', () => {
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('do not touch')
        },
      },
    )
    expect(classifyError(hostile, 'tool')).toBe('tool')
    const { aa } = make()
    const tool = aa.wrap('t', 'a', () => {
      throw hostile
    })
    let thrown: unknown
    try {
      tool()
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBe(hostile)
  })

  it('names an error by its class or code and a thrown value by its type', async () => {
    const { aa, sent } = make()
    class Custom extends Error {}
    const throws = (value: unknown) =>
      aa.wrap('t', 'a', () => {
        throw value
      })
    const values = [
      new Custom('x'),
      Object.assign(new Error('x'), { code: 'E_CUSTOM' }),
      Object.assign(new Error('x'), { name: 'has spaces and a secret' }),
      'a thrown message',
      null,
      Object.create(null),
    ]
    for (const v of values) expect(throws(v)).toThrow()
    expect((await sent()).map((e) => e.errorType)).toEqual([
      'Custom',
      'E_CUSTOM',
      'Error',
      'string',
      'object',
      'Error',
    ])
  })
})

describe('events are fitted to the server’s limits', () => {
  it('leaves out an id or a number the server would refuse and cuts long text', async () => {
    const { aa, sent } = make()
    aa.observe({
      type: 'custom',
      runId: 'short',
      spanId: 'has spaces in it',
      parentRunId: 12345678 as unknown as string,
      sessionId: 'session-0001',
      name: 'n'.repeat(200),
      model: 'm'.repeat(200),
      provider: 'p'.repeat(200),
      errorType: 'e'.repeat(200),
      errorKind: 'nonsense' as 'tool',
      durationMs: -5,
      inputTokens: 12.6,
      outputTokens: Number.POSITIVE_INFINITY,
      cachedInputTokens: 5e12,
      attempt: 0,
    })
    const [event] = await sent()
    const { eventId: _id, occurredAt: _at, ...rest } = event
    expect(rest).toEqual({
      type: 'custom',
      sessionId: 'session-0001',
      name: 'n'.repeat(80),
      model: 'm'.repeat(80),
      provider: 'p'.repeat(40),
      errorType: 'e'.repeat(80),
      durationMs: 0,
      inputTokens: 13,
      cachedInputTokens: 1_000_000_000,
      attempt: 1,
    })
  })
})

describe('where AsyncLocalStorage is not available', () => {
  const without = (replacement: unknown) => {
    const proc = globalThis.process as unknown as { getBuiltinModule: unknown }
    const original = proc.getBuiltinModule
    proc.getBuiltinModule = replacement
    try {
      return make()
    } finally {
      proc.getBuiltinModule = original
    }
  }

  it.each([
    ['is missing', undefined],
    [
      'throws',
      () => {
        throw new Error('not allowed')
      },
    ],
    ['knows no such module', () => undefined],
  ])('the run still covers the synchronous part when getBuiltinModule %s', async (_label, replacement) => {
    const { aa, sent } = without(replacement)
    const tool = aa.wrap('t', 'a', () => aa.currentRun()?.name)
    expect(aa.run('outer', () => aa.run('inner', () => tool()) + '/' + tool())).toBe('inner/outer')
    expect(aa.currentRun()).toBeUndefined()
    expect(() =>
      aa.run('failing', () => {
        throw new Error('x')
      }),
    ).toThrow('x')
    expect(aa.currentRun()).toBeUndefined()
    const events = await sent()
    const outer = events.find((e) => e.type === 'run.started' && e.name === 'outer')
    const actions = events.filter((e) => e.type === 'action.completed')
    expect(actions.map((e) => e.runId)).toEqual([expect.not.stringMatching(outer.runId), outer.runId])
  })

  it('does not follow the function past its first await', async () => {
    const { aa, sent } = without(undefined)
    const tool = aa.wrap('t', 'a', () => 1)
    await aa.run('r', async () => {
      tool()
      await sleep(1)
      tool()
    })
    const actions = (await sent()).filter((e) => e.type === 'action.completed')
    expect(actions[0].runId).toMatch(ID)
    expect(actions[1].runId).toBeUndefined()
  })
})
