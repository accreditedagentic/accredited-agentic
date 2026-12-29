// Adapter for the OpenAI client (`openai`). Optional: nothing here imports that library.
//
//   import OpenAI from 'openai'
//   import { init } from '@accreditedagentic/sdk'
//   import { instrument } from '@accreditedagentic/sdk/openai'
//
//   const aa = init()
//   const openai = instrument(new OpenAI(), aa)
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
  /** The provider name on the events. Default `'openai'`. Set it for a compatible service. */
  provider?: string
}

/**
 * Makes `client.chat.completions.create` and `client.responses.create` (whichever the client has) record
 * every call as a model call: the model named in the request, the duration, and on failure the kind and
 * class of the error. Returns the same client.
 *
 * Token counts come from the answer's `usage`, as OpenAI reports them: `prompt_tokens`,
 * `completion_tokens` and `prompt_tokens_details.cached_tokens` (chat completions), or `input_tokens`,
 * `output_tokens` and `input_tokens_details.cached_tokens` (responses). Its input count includes cached
 * tokens. With `stream: true` the answer is a stream: it is handed on untouched, so no token counts are
 * recorded, and the duration is the time until the stream was returned, not until it ended.
 *
 * Not recorded: embeddings, images, audio, the legacy `completions` endpoint, the Assistants and Realtime
 * APIs, batches. The prompt, the answer and the error message are never sent.
 */
export function instrument<T>(client: T, aa: ModelWrapper, options: InstrumentOptions = {}): T {
  const root = client as { chat?: { completions?: unknown } | null; responses?: unknown } | null | undefined
  const provider = options.provider ?? 'openai'
  const usage = (found: Record<string, any>) => ({
    inputTokens: count(found.prompt_tokens) ?? count(found.input_tokens),
    outputTokens: count(found.completion_tokens) ?? count(found.output_tokens),
    cachedInputTokens:
      count(found.prompt_tokens_details?.cached_tokens) ?? count(found.input_tokens_details?.cached_tokens),
  })
  const chat = patch(root?.chat?.completions, 'create', aa, provider, usage)
  const responses = patch(root?.responses, 'create', aa, provider, usage)
  if (!chat && !responses)
    throw notFound(
      'an OpenAI',
      'neither client.chat.completions.create nor client.responses.create is a function',
    )
  return client
}
