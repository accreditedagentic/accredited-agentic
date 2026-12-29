// The provider adapters, against small fake clients shaped like the real ones. Neither `@anthropic-ai/sdk`
// nor `openai` is imported: what is checked is the patching and the reading of the documented fields.
import { describe, expect, it } from 'vitest'
import { instrument as instrumentAnthropic } from '../src/anthropic'
import { init, RunLimitExceeded, type FetchLike } from '../src/index'
import { instrument as instrumentOpenAI } from '../src/openai'

function make() {
  const bodies: string[] = []
  const fetch: FetchLike = async (_url, request) => {
    bodies.push(request.body ?? '')
    return { ok: true, status: 200, json: async () => ({ accepted: 1, duplicates: 0 }) }
  }
  const aa = init({
    baseUrl: 'https://gateway.test',
    apiKey: 'aa_sbx_SECRETKEYVALUE',
    fetch,
    batch: { flushIntervalMs: 0, maxSize: 100 },
  })
  const sent = async (): Promise<any[]> => {
    await aa.flush().catch(() => undefined)
    return bodies.flatMap((b) => JSON.parse(b).events)
  }
  return { aa, sent, bodies }
}

/** Like the provider clients' APIPromise: a promise with extra methods, which callers rely on. */
class ApiPromise<T> extends Promise<T> {
  withResponse() {
    return this.then((data) => ({ data, response: { status: 200 } }))
  }
}
class Stream {
  consumed = false
  async *[Symbol.asyncIterator]() {
    this.consumed = true
    yield { type: 'message_start' }
  }
}
class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
class RateLimitError extends ApiError {}

// Resources are objects with prototype methods that use `this`, as in both libraries.
class Messages {
  calls: any[] = []
  constructor(private readonly answer: (params: any) => unknown) {}
  create(params: any) {
    this.calls.push(params)
    return new ApiPromise((resolve, reject) => {
      try {
        resolve(this.answer(params))
      } catch (e) {
        reject(e)
      }
    })
  }
}
const anthropicClient = (answer: (params: any) => unknown) => ({ messages: new Messages(answer) })
const openaiClient = (answer: (params: any) => unknown) => ({
  chat: { completions: new Messages(answer) },
  responses: new Messages(answer),
})

describe('@accreditedagentic/sdk/anthropic', () => {
  it('records a message with the tokens the answer reports and returns the client’s own promise', async () => {
    const { aa, sent, bodies } = make()
    const client = anthropicClient(() => ({
      id: 'msg_1',
      model: 'claude-sonnet-4-5-20250929',
      content: [{ type: 'text', text: 'the answer text' }],
      usage: {
        input_tokens: 25,
        output_tokens: 150,
        cache_read_input_tokens: 2000,
        cache_creation_input_tokens: 0,
      },
    }))
    expect(instrumentAnthropic(client, aa)).toBe(client)
    const pending = client.messages.create({
      model: 'claude-sonnet-4-5',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'the prompt text' }],
    })
    expect(pending).toBeInstanceOf(ApiPromise)
    const { data, response } = await pending.withResponse()
    expect((data as any).id).toBe('msg_1')
    expect(response.status).toBe(200)
    expect(client.messages.calls).toHaveLength(1)
    const events = await sent()
    expect(events).toHaveLength(1)
    const { eventId: _id, occurredAt: _at, durationMs, ...rest } = events[0]
    expect(Number.isInteger(durationMs)).toBe(true)
    expect(rest).toEqual({
      type: 'model.completed',
      model: 'claude-sonnet-4-5',
      provider: 'anthropic',
      inputTokens: 25,
      outputTokens: 150,
      cachedInputTokens: 2000,
    })
    expect(bodies.join('')).not.toMatch(/prompt text|answer text/)
  })

  it('hands a stream on untouched and records the call without token counts', async () => {
    const { aa, sent } = make()
    const stream = new Stream()
    const client = anthropicClient(() => stream)
    instrumentAnthropic(client, aa, { provider: 'bedrock' })
    expect(await client.messages.create({ model: 'claude-haiku-4-5', stream: true })).toBe(stream)
    expect(stream.consumed).toBe(false)
    const [event] = await sent()
    expect(event).toMatchObject({ type: 'model.completed', model: 'claude-haiku-4-5', provider: 'bedrock' })
    for (const field of ['inputTokens', 'outputTokens', 'cachedInputTokens'])
      expect(event[field]).toBeUndefined()
  })

  it('records a failure by kind and class and rejects with the client’s own error', async () => {
    const { aa, sent, bodies } = make()
    const error = new RateLimitError(429, 'rate limited: account acct_123')
    const client = anthropicClient(() => {
      throw error
    })
    instrumentAnthropic(client, aa)
    await expect(client.messages.create({ model: 'claude-opus-4-5' })).rejects.toBe(error)
    const [event] = await sent()
    expect(event).toMatchObject({
      type: 'model.failed',
      model: 'claude-opus-4-5',
      provider: 'anthropic',
      errorKind: 'resource_limit',
      errorType: 'RateLimitError',
    })
    expect(bodies.join('')).not.toContain('acct_123')
  })

  it('attaches calls to the run and is stopped by its limits before the request is made', async () => {
    const { aa, sent } = make()
    const client = anthropicClient(() => ({ usage: { input_tokens: 1, output_tokens: 1 } }))
    instrumentAnthropic(client, aa)
    const run = aa.run(
      'agent',
      async () => {
        await client.messages.create({ model: 'm' })
        await new Promise((resolve) => setTimeout(resolve, 15))
        await client.messages.create({ model: 'm' })
      },
      { maxDurationMs: 5 },
    )
    await expect(run).rejects.toBeInstanceOf(RunLimitExceeded)
    expect(client.messages.calls).toHaveLength(1)
    const events = await sent()
    expect(events.map((e) => e.type)).toEqual(['run.started', 'model.completed', 'run.failed'])
    expect(events[1]).toMatchObject({ runId: events[0].runId, parentSpanId: events[0].spanId })
  })

  it('instruments a client once, however often it is asked', async () => {
    const { aa, sent } = make()
    const client = anthropicClient(() => ({ usage: {} }))
    instrumentAnthropic(instrumentAnthropic(client, aa), aa)
    await client.messages.create({})
    const events = await sent()
    expect(events).toHaveLength(1)
    expect(events[0].model).toBeUndefined()
  })

  it('refuses an object that is not such a client', () => {
    const { aa } = make()
    for (const notAClient of [null, {}, { messages: null }, { messages: { create: 'no' } }, 'client'])
      expect(() => instrumentAnthropic(notAClient, aa)).toThrow(/does not look like an Anthropic client/)
  })
})

describe('@accreditedagentic/sdk/openai', () => {
  it('reads the usage of a chat completion', async () => {
    const { aa, sent } = make()
    const client = openaiClient(() => ({
      choices: [{ message: { content: 'the answer text' } }],
      usage: { prompt_tokens: 90, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 64 } },
    }))
    expect(instrumentOpenAI(client, aa)).toBe(client)
    await client.chat.completions.create({ model: 'gpt-4.1-mini', messages: [] })
    const [event] = await sent()
    expect(event).toMatchObject({
      type: 'model.completed',
      model: 'gpt-4.1-mini',
      provider: 'openai',
      inputTokens: 90,
      outputTokens: 12,
      cachedInputTokens: 64,
    })
    expect(JSON.stringify(event)).not.toContain('answer text')
  })

  it('reads the usage of a response, and leaves out counts the answer does not have', async () => {
    const { aa, sent } = make()
    const answers = [
      { usage: { input_tokens: 40, output_tokens: 8, input_tokens_details: { cached_tokens: 0 } } },
      { usage: { input_tokens: 5, output_tokens: 'many' } },
      { usage: null },
    ]
    const client = openaiClient(() => answers.shift())
    instrumentOpenAI(client, aa, { provider: 'azure-openai' })
    for (let i = 0; i < 3; i++) await client.responses.create({ model: 'gpt-5', input: 'hello' })
    const events = await sent()
    expect(events[0]).toMatchObject({
      provider: 'azure-openai',
      inputTokens: 40,
      outputTokens: 8,
      cachedInputTokens: 0,
    })
    expect(events[1].inputTokens).toBe(5)
    expect(events[1].outputTokens).toBeUndefined()
    expect(events[2].type).toBe('model.completed')
    expect(events[2].inputTokens).toBeUndefined()
  })

  it('hands a stream on untouched and classifies a failure', async () => {
    const { aa, sent } = make()
    const stream = new Stream()
    const answers: Array<() => unknown> = [
      () => stream,
      () => {
        throw new ApiError(500, 'upstream')
      },
    ]
    const client = openaiClient(() => answers.shift()!())
    instrumentOpenAI(client, aa)
    expect(await client.chat.completions.create({ model: 'gpt-5', stream: true })).toBe(stream)
    expect(stream.consumed).toBe(false)
    await expect(client.chat.completions.create({ model: 'gpt-5' })).rejects.toThrow('upstream')
    const [streamed, failed] = await sent()
    expect(streamed).toMatchObject({ type: 'model.completed', model: 'gpt-5' })
    expect(streamed.inputTokens).toBeUndefined()
    expect(failed).toMatchObject({ type: 'model.failed', errorKind: 'infrastructure', errorType: 'ApiError' })
  })

  it('instruments a client that has only one of the two endpoints, and refuses one with neither', async () => {
    const { aa, sent } = make()
    const older = { chat: { completions: new Messages(() => ({ usage: { prompt_tokens: 1 } })) } }
    instrumentOpenAI(older, aa)
    await older.chat.completions.create({ model: 'gpt-4o' })
    expect((await sent())[0]).toMatchObject({ model: 'gpt-4o', inputTokens: 1 })
    for (const notAClient of [undefined, {}, { chat: null }, { chat: {} }])
      expect(() => instrumentOpenAI(notAClient, aa)).toThrow(/does not look like an OpenAI client/)
  })
})
