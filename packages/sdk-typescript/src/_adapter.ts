// Shared by the provider adapters (./anthropic, ./openai). Not an entry point of the package.
//
// An adapter replaces one method on the client object the developer passes in. It imports no provider
// library and nothing from the core: it needs only an object with `wrapModel`, which the client returned
// by `init()` is.

/** The token counts an adapter reads from a provider's answer. */
export interface Usage {
  inputTokens?: number
  outputTokens?: number
  cachedInputTokens?: number
}

/** The one method of the Accredited Agentic client an adapter uses. */
export interface ModelWrapper {
  wrapModel(
    fn: (...args: any[]) => any,
    options: {
      model?: (...args: any[]) => string | undefined
      provider?: string
      usage?: (result: any, ...args: any[]) => Usage | undefined
    },
  ): (...args: any[]) => any
}

const PATCHED = Symbol.for('accredited-agentic.instrumented')

export const count = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined)

/**
 * Replaces `owner[method]` with a version that records each call. Returns false when there is no such
 * method. A method that is already instrumented is left as it is.
 */
export function patch(
  owner: unknown,
  method: string,
  aa: ModelWrapper,
  provider: string,
  usage: (usage: Record<string, any>) => Usage,
): boolean {
  if (owner === null || typeof owner !== 'object') return false
  const target = owner as Record<string | symbol, any>
  const original = target[method]
  if (typeof original !== 'function') return false
  if (original[PATCHED]) return true
  const wrapped = aa.wrapModel(original.bind(target), {
    provider,
    // The model as the caller named it in the request.
    model: (params) => (typeof params?.model === 'string' ? params.model : undefined),
    // A streamed answer has no `usage` on the object that is returned, and the stream is not read here.
    usage: (result) => {
      const found = result?.usage
      return found !== null && typeof found === 'object' ? usage(found) : undefined
    },
  })
  Object.defineProperty(wrapped, PATCHED, { value: true })
  target[method] = wrapped
  return true
}

export function notFound(what: string, missing: string): TypeError {
  return new TypeError(`instrument: this does not look like ${what} client: ${missing}.`)
}
