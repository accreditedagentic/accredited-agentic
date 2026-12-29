// Adapter for the Anthropic client (`@anthropic-ai/sdk`). Optional: nothing here imports that library.
//
//   import Anthropic from '@anthropic-ai/sdk'
//   import { init } from '@accreditedagentic/sdk'
//   import { instrument } from '@accreditedagentic/sdk/anthropic'
//
//   const aa = init()
//   const anthropic = instrument(new Anthropic(), aa)
import { count, notFound, patch } from './_adapter'

/** The one method of the Accredited Agentic client the adapter uses. The client from `init()` has it. */
export interface ModelWrapper {
  wrapModel(
    fn: (...args: any[]) => any,
    options: {
      model?: (...args: any[]) => string | undefined
      provider?: string
      usage?: (
        result: any,
        ...args: any[]
      ) => { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number } | undefined
    },
  ): (...args: any[]) => any
}

export interface InstrumentOptions {
  /** The provider name on the events. Default `'anthropic'`. */
  provider?: string
}

/**
 * Makes `client.messages.create` record every call as a model call: the model named in the request, the
 * duration, and on failure the kind and class of the error. Returns the same client.
 *
 * Token counts come from `usage.input_tokens`, `usage.output_tokens` and `usage.cache_read_input_tokens`
 * of the answer, as Anthropic reports them (its `input_tokens` does not include cached tokens). With
 * `stream: true` the answer is a stream: it is handed on untouched, so no token counts are recorded, and
 * the duration is the time until the stream was returned, not until it ended.
 *
 * Not recorded: `client.messages.stream()`, `client.beta.*`, batches, token counting. The prompt, the
 * answer and the error message are never sent.
 */
export function instrument<T>(client: T, aa: ModelWrapper, options: InstrumentOptions = {}): T {
  const messages = (client as { messages?: unknown } | null | undefined)?.messages
  const done = patch(messages, 'create', aa, options.provider ?? 'anthropic', (usage) => ({
    inputTokens: count(usage.input_tokens),
    outputTokens: count(usage.output_tokens),
    cachedInputTokens: count(usage.cache_read_input_tokens),
  }))
  if (!done) throw notFound('an Anthropic', 'client.messages.create is not a function')
  return client
}
