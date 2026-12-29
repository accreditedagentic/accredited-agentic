// Accredited Agentic TypeScript SDK.
//
// Two ways to use it, and they are not equivalent:
//   - observe()  reports what the agent did. Monitoring only: it cannot stop the agent from acting through
//                another path. Connections fed this way are labelled Observe.
//   - authorize() then execute()  asks the gateway first and lets the gateway run the tool. This is the
//                enforced path: the tool credential stays behind the gateway.
//
// No dependencies. Uses the global fetch, AbortController and crypto (Node 20+ and browsers).

/** The version of this package. Sent as the User-Agent outside browsers. */
export const VERSION = '0.2.0'
/** The server API this SDK speaks. Every request goes to `<baseUrl>/api/v1`. */
export const API_VERSION = 'v1'
/** The hosted service. Used when neither `baseUrl` nor the AA_BASE_URL environment variable is set. */
export const DEFAULT_BASE_URL = 'https://accreditedagentic.web.app'

export type Decision = 'ALLOW' | 'DENY' | 'REQUIRE_APPROVAL'
export type RequestStatus =
  | 'DENIED'
  | 'PENDING_APPROVAL'
  | 'AUTHORIZED'
  | 'QUEUED'
  | 'DISPATCHING'
  | 'EXECUTED'
  | 'FAILED'
  | 'UNKNOWN'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'APPROVAL_DENIED'
export type ExecutionOutcome = 'not_started' | 'in_progress' | 'succeeded' | 'failed' | 'unknown'

export interface AuthorizeRequest {
  /** Your idempotency key. Generated if omitted; pass your own to make a retry after a crash safe. */
  requestId?: string
  tool: string
  action: string
  resourceId?: string
  recipient?: string
  /** Whole minor units (cents). Send with `currency`. */
  amountMinor?: number
  /** ISO 4217, capitals. */
  currency?: string
  reason?: string
  params?: Record<string, string | number | boolean | null>
}

export interface ActionState {
  id: string
  requestId: string
  /** What the policy decided. */
  decision: Decision
  reasonCode: string
  /** Where the request is now. Authorization, delivery and execution are separate facts. */
  status: RequestStatus
  statusReason: string | null
  approvalId: string | null
  policyVersion: number | null
  policyVersionId: string | null
  expiresAt: string | null
  execution: {
    outcome: ExecutionOutcome
    receiptId: string | null
    result: Record<string, unknown> | null
    error: string | null
  }
  replayed: boolean
  /** The tool's own response, present only on the execute call that ran it. */
  output?: unknown
}

/**
 * Why a run, a model call or a tool call failed. See {@link classifyError}.
 *
 * - `resource_limit`    HTTP 429, a rate limit or a used-up quota, or a run limit ({@link RunLimitExceeded}).
 * - `permission`        HTTP 401 or 403, or an authentication or permission error.
 * - `infrastructure`    HTTP 5xx, a connection or DNS failure, a timeout.
 * - `invalid_response`  an answer that could not be parsed or did not pass validation.
 * - `model`             any other error from a model call.
 * - `tool`              any other error from a wrapped tool call.
 * - `application`       anything else.
 */
export type ErrorKind =
  'model' | 'tool' | 'permission' | 'infrastructure' | 'invalid_response' | 'resource_limit' | 'application'
const ERROR_KINDS: readonly string[] = [
  'model',
  'tool',
  'permission',
  'infrastructure',
  'invalid_response',
  'resource_limit',
  'application',
]

export interface ObservedEvent {
  type:
    | 'action.attempted'
    | 'action.completed'
    | 'action.failed'
    | 'run.started'
    | 'run.completed'
    | 'run.failed'
    | 'model.completed'
    | 'model.failed'
    | 'custom'
  /**
   * Your own id for this event: 8 to 128 letters, digits, `.`, `_`, `:` or `-`. Generated if omitted.
   * The server counts a second event with the same id as a duplicate, so reporting it again after a
   * crash is safe.
   */
  eventId?: string
  tool?: string
  action?: string
  resourceRef?: string
  summary?: string
  amountMinor?: number
  currency?: string
  params?: Record<string, string | number | boolean | null>
  occurredAt?: string
  costMicros?: number
  /**
   * Tracing. `run`, `wrap`, `modelCall` and `wrapModel` fill these in; set them yourself only when you
   * report a run by hand. Ids are 8 to 64 letters, digits, `.`, `_`, `:` or `-`; one that is not is left out.
   */
  runId?: string
  spanId?: string
  parentSpanId?: string
  parentRunId?: string
  sessionId?: string
  /** A short name for the run or step. Cut to 80 characters. */
  name?: string
  /** Whole milliseconds. */
  durationMs?: number
  /** The model id and the provider, as you name them. Cut to 80 and 40 characters. */
  model?: string
  provider?: string
  inputTokens?: number
  outputTokens?: number
  cachedInputTokens?: number
  errorKind?: ErrorKind
  /** The error's class name or code, never its message. Cut to 80 characters. */
  errorType?: string
  /** Which attempt this is, counted from 1, when you retried. */
  attempt?: number
}
type QueuedEvent = ObservedEvent & { eventId: string }

/**
 * What the SDK sends to `fetch`. Declared here, structurally, so these typings need neither the DOM
 * library nor `@types/node`: the standard `RequestInit` accepts every value of this type.
 */
export interface FetchRequest {
  method: 'GET' | 'POST'
  /** An `AbortSignal`: the request is aborted at `timeoutMs`. */
  // `any`, because the global type may not exist where these typings are compiled.
  signal: any
  /** Redirects are never followed: one would carry the key to wherever it points. */
  redirect: 'manual'
  headers: Record<string, string>
  body?: string
}
/** The parts of a `fetch` response the SDK reads. The standard `Response` has all of them. */
export interface FetchResponse {
  readonly ok: boolean
  readonly status: number
  readonly type?: string
  readonly headers?: { get(name: string): string | null }
  json(): Promise<unknown>
}
/** A function with the shape of `fetch`, as far as the SDK uses it. The global `fetch` is one. */
export type FetchLike = (url: string, init: FetchRequest) => Promise<FetchResponse>

export interface InitOptions {
  /**
   * Left out, it is read from the AA_BASE_URL environment variable, and failing that it is the hosted
   * service ({@link DEFAULT_BASE_URL}). For the local stack: http://127.0.0.1:8791. Must be https:// unless the host is this machine
   * (localhost, 127.x.x.x, ::1) or `allowInsecureHttp` is set.
   */
  baseUrl?: string
  /** The agent's key. Left out, it is read from the AA_API_KEY environment variable. */
  apiKey?: string
  /**
   * Allow http:// to a host that is not this machine. The key and every request then travel unencrypted.
   * Only for a private network you trust (a container network in CI, for example). Default false.
   */
  allowInsecureHttp?: boolean
  /** Per request. Default 10 000 ms. */
  timeoutMs?: number
  /** Retries after a network error, 429 or 5xx. Default 3. Every retry sends the same idempotency key. */
  maxRetries?: number
  /**
   * The longest `Retry-After` (on a 429 or 503) the SDK will wait out before the next attempt, in ms.
   * Default 10 000. If the server asks for longer, the call fails at once with `retryAfterMs` on the error.
   */
  maxRetryAfterMs?: number
  /**
   * The fetch to use instead of the global one (a proxy-aware fetch, a test double). The global `fetch`
   * and any function with its shape are accepted; only the parts described by `FetchLike` are used.
   */
  fetch?: FetchLike
  /** Change or drop (return null) an event before it is queued. Runs before the built-in redaction. */
  redact?: (event: ObservedEvent) => ObservedEvent | null
  batch?: { maxSize?: number; maxQueue?: number; flushIntervalMs?: number }
  /** Called when events are dropped or a background flush fails. Never throws into your agent. */
  onError?: (error: Error) => void
}

/**
 * What kind of failure an error is. Stable: branch on this instead of on messages.
 *
 * - `configuration`      init options are unusable (code CONFIG). Nothing was sent.
 * - `authentication`     the key is missing, unknown, revoked or expired (HTTP 401).
 * - `authorization`      the key is valid but may not do this (HTTP 403).
 * - `invalid_request`    the request itself was refused (HTTP 400, 402, 404, 409, 413 ...), or an id given
 *                        to `getStatus`, `execute` or `waitForOutcome` is unusable (code INVALID_ID; not sent).
 * - `rate_limit`         too many requests or the quota is used up (HTTP 429).
 * - `server`             the server failed (HTTP 5xx).
 * - `connection`         no answer because the connection failed (code NETWORK).
 * - `timeout`            no answer within `timeoutMs` (code TIMEOUT).
 * - `invalid_response`   an answer that is not this API's (codes INVALID_RESPONSE, REDIRECT).
 * - `policy_denial`      thrown by `requireExecuted`: the policy or a reviewer refused the action.
 * - `agent_suspension`   thrown by `requireExecuted`: the agent or its organization is suspended.
 * - `uncertain_outcome`  thrown by `requireExecuted`: the tool did not confirm. It may have run.
 * - `execution_failed`   thrown by `requireExecuted`: the tool refused or failed the action.
 * - `not_executed`       thrown by `requireExecuted`: the request has not run (yet).
 * - `event_dropped`      passed to `onError`: an observed event was not kept (QUEUE_FULL, INVALID_EVENT).
 * - `unknown`            anything else.
 */
export type ErrorCategory =
  | 'configuration'
  | 'authentication'
  | 'authorization'
  | 'invalid_request'
  | 'rate_limit'
  | 'server'
  | 'connection'
  | 'timeout'
  | 'invalid_response'
  | 'policy_denial'
  | 'agent_suspension'
  | 'uncertain_outcome'
  | 'execution_failed'
  | 'not_executed'
  | 'event_dropped'
  | 'unknown'

const CODE_CATEGORY: Record<string, ErrorCategory> = {
  CONFIG: 'configuration',
  TIMEOUT: 'timeout',
  NETWORK: 'connection',
  INVALID_RESPONSE: 'invalid_response',
  REDIRECT: 'invalid_response',
  QUEUE_FULL: 'event_dropped',
  INVALID_EVENT: 'event_dropped',
  INVALID_ID: 'invalid_request',
  POLICY_DENIED: 'policy_denial',
  AGENT_SUSPENDED: 'agent_suspension',
  OUTCOME_UNCERTAIN: 'uncertain_outcome',
  EXECUTION_FAILED: 'execution_failed',
  NOT_EXECUTED: 'not_executed',
  UNAUTHENTICATED: 'authentication',
  RATE_LIMITED: 'rate_limit',
  QUOTA_EXCEEDED: 'rate_limit',
}

function categoryOf(code: string, status: number): ErrorCategory {
  // The status wins for the two that matter most, so a new server code for a 401 is still authentication.
  if (status === 401) return 'authentication'
  if (status === 403) return 'authorization'
  const known = CODE_CATEGORY[code]
  if (known) return known
  if (status === 429) return 'rate_limit'
  if (status >= 500) return 'server'
  if (status >= 400) return 'invalid_request'
  return 'unknown'
}

export class AccreditedError extends Error {
  /** The kind of failure. See {@link ErrorCategory}. */
  readonly category: ErrorCategory
  /**
   * True when sending the same request again (same `requestId`) may succeed: a connection failure, a
   * timeout, a 5xx, a rate limit that is not an exhausted quota, or an unreadable answer.
   */
  readonly retryable: boolean
  constructor(
    message: string,
    /** For example VALIDATION_FAILED, IDEMPOTENCY_CONFLICT, UNAUTHENTICATED, QUOTA_EXCEEDED, TIMEOUT, NETWORK. */
    readonly code: string,
    /** The HTTP status, or 0 when the error did not come from an HTTP answer. */
    readonly status: number,
    readonly correlationId?: string,
    readonly details?: unknown,
    /** How long the server asked the client to wait (`Retry-After` on a 429 or 503), in ms. */
    readonly retryAfterMs?: number,
  ) {
    super(message)
    this.name = 'AccreditedError'
    this.category = categoryOf(code, status)
    this.retryable =
      code !== 'QUOTA_EXCEEDED' &&
      code !== 'REDIRECT' &&
      ['connection', 'timeout', 'server', 'rate_limit', 'invalid_response'].includes(this.category)
  }
}

/** True for an error from this SDK, including one from a second copy of the package (ESM next to CommonJS). */
export function isAccreditedError(error: unknown): error is AccreditedError {
  if (error instanceof AccreditedError) return true
  if (!(error instanceof Error) || error.name !== 'AccreditedError') return false
  const e = error as { code?: unknown; category?: unknown }
  return typeof e.code === 'string' && typeof e.category === 'string'
}

/**
 * True when the gateway does not know whether the tool ran the action (status UNKNOWN). This is not
 * success and not failure. Do not send the action again under a new `requestId`: it may run twice.
 */
export function isUncertain(state: Pick<ActionState, 'status' | 'execution'>): boolean {
  return state.status === 'UNKNOWN' || state.execution?.outcome === 'unknown'
}

/** True only when the gateway confirmed that the tool ran the action. */
export function isExecuted(state: Pick<ActionState, 'status' | 'execution'>): boolean {
  return state.status === 'EXECUTED' && state.execution?.outcome === 'succeeded'
}

const SUSPENDED = ['AGENT_SUSPENDED', 'ORG_SUSPENDED']
const REFUSED = ['DENIED', 'APPROVAL_DENIED', 'EXPIRED', 'CANCELLED']

/**
 * Returns the state when the action is confirmed executed, and throws otherwise. For callers who prefer
 * an exception to checking `status`. The error's `category` says why: `policy_denial`,
 * `agent_suspension`, `uncertain_outcome`, `execution_failed` or `not_executed`; `details` carries the
 * request's `id`, `requestId`, `decision`, `status`, `reasonCode` and `statusReason`.
 */
export function requireExecuted(state: ActionState): ActionState {
  if (isExecuted(state)) return state
  const details = {
    id: state.id,
    requestId: state.requestId,
    decision: state.decision,
    status: state.status,
    reasonCode: state.reasonCode,
    statusReason: state.statusReason,
  }
  const fail = (message: string, code: string) => new AccreditedError(message, code, 0, undefined, details)
  // EXECUTED without a confirmed outcome is not "has not run": the gateway says it ran.
  if (isUncertain(state) || state.status === 'EXECUTED')
    throw fail(
      'The tool did not confirm the outcome. The action may or may not have run. Do not send it again under a new requestId.',
      'OUTCOME_UNCERTAIN',
    )
  if (SUSPENDED.includes(state.reasonCode) || SUSPENDED.includes(state.statusReason ?? ''))
    throw fail('The agent or its organization is suspended. The action did not run.', 'AGENT_SUSPENDED')
  if (state.decision === 'DENY' || REFUSED.includes(state.status))
    throw fail(
      `The action was refused (${state.status}, ${state.reasonCode}). It did not run.`,
      'POLICY_DENIED',
    )
  if (state.status === 'FAILED') throw fail('The tool refused or failed the action.', 'EXECUTION_FAILED')
  throw fail(`The action has not run. Its status is ${state.status}.`, 'NOT_EXECUTED')
}

const SENSITIVE =
  /(secret|token|password|passwd|authorization|api[-_]?key|credential|prompt|reasoning|cookie)/i
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const uuid = () => globalThis.crypto.randomUUID()

// The server's limits. A value over a limit would get the whole batch rejected, so it is cut here.
const TEXT_LIMITS = {
  tool: 64,
  action: 64,
  resourceRef: 128,
  summary: 160,
  name: 80,
  model: 80,
  provider: 40,
  errorType: 80,
} as const
const TRACE_ID = /^[A-Za-z0-9._:-]{8,64}$/
const TRACE_FIELDS = ['runId', 'spanId', 'parentSpanId', 'parentRunId', 'sessionId'] as const
// Whole numbers from the least to the most the server takes. A value outside is brought inside; one that
// is not a number is left out.
const NUMBER_LIMITS = {
  durationMs: [0, 604_800_000],
  inputTokens: [0, 1_000_000_000],
  outputTokens: [0, 1_000_000_000],
  cachedInputTokens: [0, 1_000_000_000],
  attempt: [1, 1000],
} as const

function scrub(event: ObservedEvent): ObservedEvent {
  const out: ObservedEvent = { ...event }
  for (const [field, max] of Object.entries(TEXT_LIMITS) as Array<[keyof typeof TEXT_LIMITS, number]>) {
    const value = out[field]
    if (typeof value === 'string' && value.length > max) out[field] = value.slice(0, max)
  }
  for (const field of TRACE_FIELDS) {
    const value = out[field]
    if (value !== undefined && (typeof value !== 'string' || !TRACE_ID.test(value))) delete out[field]
  }
  for (const [field, [min, max]] of Object.entries(NUMBER_LIMITS) as Array<
    [keyof typeof NUMBER_LIMITS, readonly [number, number]]
  >) {
    const value = out[field]
    if (value === undefined) continue
    if (typeof value === 'number' && Number.isFinite(value))
      out[field] = Math.min(max, Math.max(min, Math.round(value)))
    else delete out[field]
  }
  if (out.errorKind !== undefined && !ERROR_KINDS.includes(out.errorKind)) delete out.errorKind
  if (!event.params) return out
  const params: NonNullable<ObservedEvent['params']> = {}
  for (const [k, v] of Object.entries(event.params))
    if (!SENSITIVE.test(k) && k.length <= 64) params[k] = typeof v === 'string' ? v.slice(0, 500) : v
  return { ...out, params }
}

/** A whole number option, or the default when it is left out. Anything else is a configuration mistake. */
function option(name: string, value: number | undefined, fallback: number, min: number): number {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value < min)
    throw new AccreditedError(`${name} must be a whole number of at least ${min}.`, 'CONFIG', 0)
  return value
}

const EVENT_ID = /^[A-Za-z0-9._:-]{8,128}$/
const DECISIONS = ['ALLOW', 'DENY', 'REQUIRE_APPROVAL']
// A refusal can only come with a status that says nothing will run. Any other pairing is not an answer.
const GOING_AHEAD = ['AUTHORIZED', 'QUEUED', 'DISPATCHING', 'EXECUTED']
const UNDER_WAY = ['in_progress', 'succeeded']
// An answer that declares a body larger than this is not read. The API's answers are a few kilobytes.
const MAX_BODY_BYTES = 2 * 1024 * 1024

type Check = (value: unknown) => boolean
const isObject: Check = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const text: Check = (v) => typeof v === 'string'
const textOrNull: Check = (v) => v === null || typeof v === 'string'
// The fields of an action answer that the SDK hands on as typed data. One that is absent is tolerated;
// one of the wrong type is not. Fields not listed here, and status values not known yet, pass through.
const EXECUTION_SHAPE: Record<string, Check> = {
  outcome: text,
  receiptId: textOrNull,
  result: (v) => v === null || isObject(v),
  error: textOrNull,
}
const STATE_SHAPE: Record<string, Check> = {
  requestId: text,
  reasonCode: text,
  statusReason: textOrNull,
  approvalId: textOrNull,
  policyVersion: (v) => v === null || (typeof v === 'number' && Number.isFinite(v)),
  policyVersionId: textOrNull,
  expiresAt: textOrNull,
  replayed: (v) => typeof v === 'boolean',
  execution: (v) => isObject(v) && wellFormed(v as Record<string, unknown>, EXECUTION_SHAPE),
}
function wellFormed(object: Record<string, unknown>, shape: Record<string, Check>): boolean {
  return Object.entries(shape).every(([name, ok]) => object[name] === undefined || ok(object[name]))
}
/** A count in an answer: a whole number, not negative. Anything else is undefined. */
const count = (v: unknown): number | undefined =>
  Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : undefined

/**
 * The path of one request. `.` and `..` pass through encodeURIComponent unchanged and a URL parser then
 * resolves them, so `/actions/..` would be another endpoint. Such an id is refused before anything is sent.
 */
function actionPath(id: unknown, suffix = ''): string {
  let segment = ''
  try {
    if (typeof id === 'string' && id !== '.' && id !== '..') segment = encodeURIComponent(id)
  } catch {
    /* text that cannot be encoded (half of a surrogate pair) is not an id */
  }
  if (!segment)
    throw new AccreditedError('The id is not usable. Pass the id that authorize returned.', 'INVALID_ID', 0)
  return `/actions/${segment}${suffix}`
}
const LOOPBACK = /^(localhost|.+\.localhost|127(\.\d{1,3}){3}|\[::1\])$/i
// A background flush that was told to come back later waits at most this long before trying again.
const MAX_PAUSE_MS = 60_000

/** Checks the address and returns it with the API path. Fails closed: a doubtful address is refused. */
function apiBase(raw: unknown, allowInsecureHttp: boolean): string {
  const config = (message: string) => new AccreditedError(message, 'CONFIG', 0)
  if (typeof raw !== 'string') throw config('baseUrl must be text.')
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw config('baseUrl must be an absolute URL such as https://gateway.example.com.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw config('baseUrl must start with https:// (or http:// for this machine).')
  if (url.username || url.password) throw config('baseUrl must not contain a user name or password.')
  // The parser reports a bare "?" or "#" as empty, but it would still cut the API path off every request.
  if (url.search || url.hash || /[?#]/.test(raw))
    throw config('baseUrl must not contain a query or a fragment.')
  if (url.protocol === 'http:' && !LOOPBACK.test(url.hostname) && !allowInsecureHttp)
    throw config(
      'baseUrl uses http:// for a host that is not this machine, which would send the key unencrypted. ' +
        'Use https://, or set allowInsecureHttp for a private network you trust.',
    )
  // Accept the address with or without the API path, so a pasted endpoint does not become /api/v1/api/v1.
  return `${raw
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api\/v1$/, '')}/api/v1`
}

/** `Retry-After` as milliseconds from now: a number of seconds or an HTTP date. */
function retryAfter(response: FetchResponse): number | undefined {
  if (response.status !== 429 && response.status !== 503) return undefined
  const raw = response.headers?.get('retry-after')?.trim()
  if (!raw) return undefined
  const ms = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - Date.now()
  return Number.isFinite(ms) ? Math.max(0, Math.ceil(ms)) : undefined
}

/** Thrown inside a run that has a limit, by the wrapped tool or model call that would pass it. */
export class RunLimitExceeded extends Error {
  constructor(
    /** Which limit of the run was reached. */
    readonly limit: 'maxToolCalls' | 'maxDurationMs',
    /** The limit as it was set on the run. */
    readonly value: number,
    readonly runId: string,
  ) {
    super(
      limit === 'maxToolCalls'
        ? `The run reached its limit of ${value} tool calls. The call was not made.`
        : `The run passed its limit of ${value} ms. The call was not made.`,
    )
    this.name = 'RunLimitExceeded'
  }
}

/** True for a {@link RunLimitExceeded}, including one from a second copy of the package. */
export function isRunLimitExceeded(error: unknown): error is RunLimitExceeded {
  return error instanceof Error && error.name === 'RunLimitExceeded'
}

const RESOURCE_ERROR = /rate.?limit|quota|too.?many|RunLimitExceeded/i
const PERMISSION_ERROR = /permission|unauthori[sz]ed|forbidden|authentication/i
const INFRASTRUCTURE_ERROR =
  /time.?out|timed.?out|connect|network|unreach|socket|(?:^|[^a-z])dns|unavailable|overloaded|server.?error/i
// System error codes, as written: "ENOTFOUND" inside "ResourceNotFoundError" is not one.
const PERMISSION_CODE = /\b(EACCES|EPERM)\b/
const INFRASTRUCTURE_CODE = /\b(ECONN[A-Z]*|ENOTFOUND|EAI_AGAIN|EPIPE|UND_ERR_[A-Z_]+)\b/
const INVALID_RESPONSE_ERROR = /json|parse|syntax|validation|schema|zod|decode|invalid.?response/i

/** The HTTP status and the names an error goes by: its class, `name`, `code` and `type`. Never its message. */
function errorFacts(error: unknown): { status: number; label: string } {
  if (error === null || typeof error !== 'object') return { status: 0, label: '' }
  const e = error as Record<string, unknown>
  const response = e.response as { status?: unknown } | null | undefined
  const status = [e.status, e.statusCode, e.status_code, response?.status].find((v) => typeof v === 'number')
  const constructor = e.constructor as { name?: unknown } | null | undefined
  const label = [e.name, constructor?.name, e.code, e.type].filter((v) => typeof v === 'string').join(' ')
  return { status: (status as number | undefined) ?? 0, label }
}

/**
 * The kind of failure an error is, for the `errorKind` of an event. Reads the error's HTTP status
 * (`status`, `statusCode`, `status_code`, `response.status`) and its class, `name`, `code` and `type`, and the
 * same of its `cause`. It never reads the message.
 *
 * `context` says where the error came from and is the answer when nothing more specific is found:
 * `'model'` for a model call, `'tool'` for a tool call. Without it that answer is `'application'`.
 */
export function classifyError(error: unknown, context?: 'model' | 'tool'): ErrorKind {
  try {
    const own = errorFacts(error)
    const cause = errorFacts((error as { cause?: unknown } | null | undefined)?.cause)
    const status = own.status || cause.status
    const label = `${own.label} ${cause.label}`
    if (status === 429 || RESOURCE_ERROR.test(label)) return 'resource_limit'
    if (status === 401 || status === 403 || PERMISSION_ERROR.test(label) || PERMISSION_CODE.test(label))
      return 'permission'
    if (status >= 500 || INFRASTRUCTURE_ERROR.test(label) || INFRASTRUCTURE_CODE.test(label))
      return 'infrastructure'
    if (INVALID_RESPONSE_ERROR.test(label)) return 'invalid_response'
  } catch {
    /* an error object that cannot be read says nothing more than where it came from */
  }
  return context ?? 'application'
}

const TYPE_NAME = /^[A-Za-z_$][\w.$:-]{0,79}$/
/** What an event calls the error: its class name or code. Never the message, so never a thrown string. */
function errorTypeOf(error: unknown): string {
  try {
    if (error === null || typeof error !== 'object') return typeof error
    const e = error as { name?: unknown; code?: unknown; constructor?: { name?: unknown } }
    for (const candidate of [e.name === 'Error' ? undefined : e.name, e.code, e.constructor?.name])
      if (typeof candidate === 'string' && TYPE_NAME.test(candidate)) return candidate
  } catch {
    /* fall through */
  }
  return 'Error'
}

/** What `run` accepts besides the name and the function. */
export interface RunOptions {
  /** A conversation or job that groups several runs. 8 to 64 letters, digits, `.`, `_`, `:` or `-`. */
  sessionId?: string
  /**
   * The most wrapped tool calls (`wrap`) the run may make. The call after that throws
   * {@link RunLimitExceeded} before the tool function is called. A local guard: see `run`.
   */
  maxToolCalls?: number
  /**
   * How long the run may take, in ms. It is checked when a wrapped tool call or model call starts: the
   * first one after the time is up throws {@link RunLimitExceeded}. Nothing is interrupted.
   */
  maxDurationMs?: number
}

/** The run the current code is in. */
export interface RunInfo {
  readonly runId: string
  readonly name: string
  readonly sessionId?: string
  readonly parentRunId?: string
}

interface RunState extends RunInfo {
  parent?: RunState
  startedAt: number
  maxToolCalls?: number
  maxDurationMs?: number
  toolCalls: number
  /** Set by the first call that passed a limit. The run then ends as failed whatever its function does. */
  limit?: RunLimitExceeded
  /** The last failed tool or model call, so the run can say why it failed if that error ends it. */
  failure?: { error: unknown; kind: ErrorKind }
}
/** Where the current code is: in which run and under which step. */
interface Scope {
  run: RunState
  spanId: string
}

interface ContextStorage<T> {
  getStore(): T | undefined
  run<R>(store: T, fn: () => R): R
}
type BuiltinModules = (id: string) => { AsyncLocalStorage?: new () => ContextStorage<never> } | undefined

/**
 * Carries the current run to the code a function calls, across `await`. Node's AsyncLocalStorage where
 * the runtime hands it out without an import (`process.getBuiltinModule`: Node 20.16+, 22.3+). Elsewhere
 * (older Node, browsers) a plain variable that covers the synchronous part of the function only.
 */
function contextStorage<T>(): ContextStorage<T> {
  try {
    const builtin = (globalThis as { process?: { getBuiltinModule?: BuiltinModules } }).process
      ?.getBuiltinModule
    const Storage = builtin?.('node:async_hooks')?.AsyncLocalStorage
    if (Storage) return new Storage() as ContextStorage<T>
  } catch {
    /* fall through */
  }
  let current: T | undefined
  return {
    getStore: () => current,
    run(store, fn) {
      const before = current
      current = store
      try {
        return fn()
      } finally {
        current = before
      }
    },
  }
}

/** A function declared `async`: one that reports every failure through its promise. */
const isAsyncFunction = (fn: unknown): boolean =>
  (fn as { constructor?: { name?: unknown } } | null | undefined)?.constructor?.name === 'AsyncFunction'

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  value !== null && typeof value === 'object' && typeof (value as { then?: unknown }).then === 'function'

/** One model call, as `modelCall` records it. Every field is optional. */
export interface ModelCall {
  /** The model id and the provider, as you name them: `'claude-sonnet-4-5'`, `'anthropic'`. */
  model?: string
  provider?: string
  inputTokens?: number
  outputTokens?: number
  cachedInputTokens?: number
  durationMs?: number
  /** What the call cost, in millionths of the account currency, if you know it. */
  costMicros?: number
  /** A short name for the step. */
  name?: string
  /** Which attempt this is, counted from 1, when you retried. */
  attempt?: number
  /**
   * The error the call failed with. Given, the event is `model.failed` with the error's kind and class
   * name. The error's message is not sent.
   */
  error?: unknown
}

/** What `usage` may return for a finished model call. */
export type ModelUsage = Pick<
  ModelCall,
  'inputTokens' | 'outputTokens' | 'cachedInputTokens' | 'costMicros' | 'model'
>

export interface WrapModelOptions<A extends unknown[], R> {
  /** The model id, or a function that reads it from the call's arguments. */
  model?: string | ((...args: A) => string | undefined)
  provider?: string
  /**
   * Read the token counts from what the call returned (or what its promise resolved with). Without it no
   * counts are reported; the result is never sent on its own. If it throws, the call is reported without
   * counts.
   */
  usage?: (result: Awaited<R>, ...args: A) => ModelUsage | undefined | null
}

/** What `describe` may add to the events of a wrapped call. */
export type CallDetails = Pick<
  ObservedEvent,
  'resourceRef' | 'summary' | 'amountMinor' | 'currency' | 'params'
>

export interface WrapOptions<A extends unknown[]> {
  /**
   * Turn the call's arguments into what the event should say: an amount and currency, the record it
   * touches, a short summary. Without it only the tool and action names are reported; arguments are never
   * sent on their own. If it throws, the call still runs and is reported without details.
   */
  describe?: (...args: A) => CallDetails | undefined | null
  /** Also report `action.attempted` before the call. Default false: one event per call. */
  attempts?: boolean
}

export interface Client {
  /** Ask whether an action may run. Never throws for DENY or REQUIRE_APPROVAL: those are answers. */
  authorize(request: AuthorizeRequest): Promise<ActionState>
  /** The current state of a request, by the `id` that authorize returned. */
  getStatus(id: string): Promise<ActionState>
  /** Run an authorized action through the gateway. Safe to call again: it cannot run the action twice. */
  execute(id: string): Promise<ActionState>
  /** Poll until the request leaves PENDING_APPROVAL, QUEUED and DISPATCHING, or the timeout passes. */
  waitForOutcome(id: string, options?: { timeoutMs?: number; pollMs?: number }): Promise<ActionState>
  /** Queue an observed event (monitoring only). Returns false if it was dropped. Never throws. */
  observe(event: ObservedEvent): boolean
  /** Send queued events now. Resolves with what the server accepted. */
  flush(): Promise<{ accepted: number; duplicates: number; dropped: number }>
  /**
   * Wrap a function the agent calls as a tool, so every call is reported without further code: one
   * `action.completed` event when it returns (or its promise resolves) and one `action.failed` when it
   * throws (or rejects). The wrapped function takes the same arguments, returns the same value and throws
   * the same error. Monitoring only: it reports the call and cannot stop it.
   */
  wrap<A extends unknown[], R>(
    tool: string,
    action: string,
    fn: (...args: A) => R,
    options?: WrapOptions<A>,
  ): (...args: A) => R
  /**
   * Run `fn` as one execution ("run") of the agent. Reports `run.started`, then `run.completed` when `fn`
   * returns (or its promise resolves) or `run.failed` when it throws (or rejects). Returns what `fn`
   * returns and throws what it throws, unchanged. Wrapped tool calls and model calls made inside carry the
   * run's id; a run started inside a run carries `parentRunId`.
   *
   * `maxToolCalls` and `maxDurationMs` are a local guard, not enforcement: they stop only calls that go
   * through `wrap`, `wrapModel` or an adapter of this client inside this run, by throwing
   * {@link RunLimitExceeded} before the call. A run that passed a limit ends as `run.failed` with
   * `errorKind: 'resource_limit'` even if `fn` caught that error.
   */
  run<R>(name: string, fn: () => R, options?: RunOptions): R
  /** The run the calling code is in, if any. */
  currentRun(): RunInfo | undefined
  /**
   * Record one model call you made yourself: `model.completed`, or `model.failed` when `error` is given.
   * Only the fields of {@link ModelCall} are sent: no prompt, no output, no error message. Returns false
   * if the event was dropped. Never throws.
   */
  modelCall(call: ModelCall): boolean
  /**
   * Wrap a function that calls a model, so every call is recorded with its duration: `model.completed`
   * when it returns (or its promise resolves), `model.failed` when it throws (or rejects). The wrapped
   * function takes the same arguments, returns the same value and throws the same error.
   */
  wrapModel<A extends unknown[], R>(
    fn: (...args: A) => R,
    options?: WrapModelOptions<A, R>,
  ): (...args: A) => R
  /** Flush and stop the background timer. */
  close(): Promise<void>
  readonly queued: number
}

/** An environment variable where there is an environment (Node, Bun, Deno); undefined in a browser. */
const fromEnv = (name: string): string | undefined =>
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name] || undefined

export function init(options: InitOptions = {}): Client {
  // An option that is given wins, even when it is empty: an empty value is a mistake, not a request for
  // the default.
  const givenUrl =
    options.baseUrl === undefined ? (fromEnv('AA_BASE_URL') ?? DEFAULT_BASE_URL) : options.baseUrl
  const givenKey = options.apiKey === undefined ? fromEnv('AA_API_KEY') : options.apiKey
  if (!givenUrl || !givenKey)
    throw new AccreditedError(
      'init needs baseUrl and apiKey. Pass apiKey, or set the AA_API_KEY environment variable to the key issued for this agent on the Developers page.',
      'CONFIG',
      0,
    )
  // The key is sent as a header. Whitespace or a control character in it could add a second header, and
  // the runtime's own complaint about such a header would quote the key.
  if (typeof givenKey !== 'string' || !/^[\x21-\x7e]+$/.test(givenKey))
    throw new AccreditedError('apiKey contains a space or a control character.', 'CONFIG', 0)
  const apiKey = givenKey
  const base = apiBase(givenUrl, options.allowInsecureHttp === true)
  const doFetch: FetchLike = options.fetch ?? globalThis.fetch
  const timeoutMs = option('timeoutMs', options.timeoutMs, 10_000, 1)
  const maxRetries = option('maxRetries', options.maxRetries, 3, 0)
  const maxRetryAfterMs = option('maxRetryAfterMs', options.maxRetryAfterMs, 10_000, 0)
  const maxSize = Math.min(100, option('batch.maxSize', options.batch?.maxSize, 25, 1))
  const maxQueue = option('batch.maxQueue', options.batch?.maxQueue, 1000, 1)
  const flushIntervalMs = option('batch.flushIntervalMs', options.batch?.flushIntervalMs, 2000, 0)
  const report = (e: Error) => {
    try {
      options.onError?.(e)
    } catch {
      /* a failing error handler must not break the agent */
    }
  }
  const headers: Record<string, string> = {
    authorization: `Bearer ${apiKey}`,
    'content-type': 'application/json',
  }
  // Browsers do not let a page set User-Agent, and an extra header would need the server's CORS consent.
  if ((globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node)
    headers['user-agent'] = `accredited-agentic-sdk-typescript/${VERSION}`
  // Whatever text ends up in an error, the key is not in it.
  const clean = (text: unknown) => String(text).split(apiKey).join('[key]').slice(0, 500)

  /** One attempt. Resolves with the API's JSON object or throws an AccreditedError. */
  async function attempt(method: 'GET' | 'POST', path: string, payload: string | undefined) {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    // Rejects at the deadline, so the call ends on time even when the supplied fetch ignores the signal.
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      }, timeoutMs)
    })
    expired.catch(() => undefined)
    try {
      const sent = (async () =>
        doFetch(`${base}${path}`, {
          method,
          signal: controller.signal,
          // A redirect would carry the key to wherever it points. Never follow one.
          redirect: 'manual',
          headers,
          body: payload,
        }))()
      // An answer that arrives after the deadline has nobody waiting for it.
      sent.catch(() => undefined)
      const response = await Promise.race([sent, expired])
      if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400))
        throw new AccreditedError(
          'The server answered with a redirect, which is not followed. Check baseUrl.',
          'REDIRECT',
          response.status,
        )
      // A declared length over the limit is not read into memory. An answer without a declared length is
      // limited by timeoutMs only.
      const tooLarge = Number(response.headers?.get('content-length')) > MAX_BODY_BYTES
      const parsed: unknown = tooLarge
        ? undefined
        : await Promise.race([response.json().catch(() => undefined), expired])
      if (controller.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      // The body was left unread: let go of the connection.
      if (tooLarge) controller.abort()
      const object = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      if (response.ok) {
        // A success that is not the API's JSON (a proxy page, a cut-off body) is not an answer.
        // Returning it would hand the caller an empty state with no decision in it.
        if (!object)
          throw new AccreditedError(
            tooLarge
              ? `The server answered ${response.status} with a body over ${MAX_BODY_BYTES} bytes, which is not read.`
              : `The server answered ${response.status} without a readable JSON body.`,
            'INVALID_RESPONSE',
            response.status,
          )
        return parsed as Record<string, unknown>
      }
      const found = object ? (parsed as { error?: unknown }).error : undefined
      const error = (found !== null && typeof found === 'object' ? found : {}) as {
        code?: unknown
        message?: unknown
        correlationId?: unknown
        details?: unknown
      }
      throw new AccreditedError(
        typeof error.message === 'string' && error.message ? clean(error.message) : `HTTP ${response.status}`,
        typeof error.code === 'string' && error.code ? error.code : 'HTTP_ERROR',
        response.status,
        typeof error.correlationId === 'string' ? error.correlationId : undefined,
        error.details,
        retryAfter(response),
      )
    } catch (e) {
      if (e instanceof AccreditedError) throw e
      const failure = e as { name?: unknown; message?: unknown } | null
      if (controller.signal.aborted || failure?.name === 'AbortError')
        throw new AccreditedError(`No answer within ${timeoutMs} ms.`, 'TIMEOUT', 0)
      throw new AccreditedError(clean(failure?.message ?? e), 'NETWORK', 0)
    } finally {
      clearTimeout(timer)
    }
  }

  // Bounded: at most maxRetries + 1 attempts, each with the same body, so the same idempotency key.
  // Only a connection failure, a timeout, a rate limit, a server-side failure or an unreadable answer is
  // repeated. Any other answer will not change.
  async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    let asked = 0
    for (let n = 0; ; n++) {
      if (n > 0) {
        const backoff = Math.min(4000, 200 * 2 ** (n - 1)) + Math.floor(Math.random() * 100)
        await sleep(Math.max(backoff, asked))
      }
      try {
        return (await attempt(method, path, payload)) as T
      } catch (e) {
        const error = e as AccreditedError
        if (!error.retryable || n >= maxRetries) throw error
        // The server said when to come back. Longer than the caller is willing to wait: say so now.
        if (error.retryAfterMs !== undefined && error.retryAfterMs > maxRetryAfterMs) throw error
        asked = error.retryAfterMs ?? 0
      }
    }
  }

  const queue: QueuedEvent[] = []
  let dropped = 0
  let flushing: Promise<{ accepted: number; duplicates: number; dropped: number }> | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  // Set when the server asked for a pause. Background flushes wait for it; an explicit flush() does not.
  let pausedUntil = 0
  const background = () => {
    if (Date.now() >= pausedUntil) void client.flush().catch(report)
  }

  async function flushNow() {
    let accepted = 0
    let duplicates = 0
    while (queue.length > 0) {
      const batch = queue.splice(0, maxSize)
      try {
        const r = await call<{ accepted?: unknown; duplicates?: unknown; rejected?: unknown }>(
          'POST',
          '/events/batch',
          { events: batch },
        )
        // An answer that does not say how many events were taken is not a confirmation of delivery.
        const took = count(r.accepted)
        if (took === undefined)
          throw new AccreditedError(
            'The server answer does not say how many events it accepted.',
            'INVALID_RESPONSE',
            200,
          )
        accepted += took
        duplicates += count(r.duplicates) ?? 0
        // Events the server refused are gone; they are reported, not counted as delivered.
        dropped += count(r.rejected) ?? 0
      } catch (e) {
        const err = e as AccreditedError
        if (err.retryAfterMs !== undefined)
          pausedUntil = Date.now() + Math.min(err.retryAfterMs, MAX_PAUSE_MS)
        // Keep the batch for the next flush unless the server said it will never accept it.
        if (err.retryable) {
          // Events observed while this batch was in flight may have filled the queue: keep what fits, newest
          // first to go, and count the rest as dropped instead of losing them silently.
          const kept = batch.slice(0, Math.max(0, maxQueue - queue.length))
          queue.unshift(...kept)
          dropped += batch.length - kept.length
        } else dropped += batch.length
        throw err
      }
    }
    const result = { accepted, duplicates, dropped }
    dropped = 0
    return result
  }

  // Fail closed: a body with no decision in it must never reach code that branches on `decision !== 'DENY'`.
  async function action(method: 'GET' | 'POST', path: string, body?: unknown): Promise<ActionState> {
    const state = await call<ActionState>(method, path, body)
    if (!DECISIONS.includes(state.decision) || typeof state.status !== 'string' || !state.status)
      throw new AccreditedError('The server answer carries no decision.', 'INVALID_RESPONSE', 200)
    // The rest of what the caller acts on: the id that execute and getStatus are called with, the types of
    // the documented fields, and a refusal that does not also say the action is going ahead.
    const contradicts =
      state.decision === 'DENY' &&
      (GOING_AHEAD.includes(state.status) || UNDER_WAY.includes(state.execution?.outcome))
    if (
      typeof state.id !== 'string' ||
      !state.id ||
      !wellFormed(state as unknown as Record<string, unknown>, STATE_SHAPE) ||
      contradicts
    )
      throw new AccreditedError(
        'The server answer is not a well-formed request state.',
        'INVALID_RESPONSE',
        200,
      )
    return state
  }

  // Nothing in the reporting below may reach the agent: a failure goes to onError and the call goes on.
  const safely = <T>(fn: () => T, fallback: T): T => {
    try {
      return fn()
    } catch (err) {
      report(err as Error)
      return fallback
    }
  }
  const storage = contextStorage<Scope>()
  const newId = (prefix: string) => `${prefix}_${uuid().replace(/-/g, '')}`
  const elapsed = (since: number) => Math.round(globalThis.performance.now() - since)
  /** The ids an event of a new step under `scope` carries. Nothing outside a run. */
  const traceOf = (scope: Scope | undefined): Partial<ObservedEvent> =>
    scope
      ? {
          runId: scope.run.runId,
          spanId: newId('spn'),
          parentSpanId: scope.spanId,
          sessionId: scope.run.sessionId,
        }
      : {}
  /** Remember the failure on every run it happened in. */
  const note = (scope: Scope | undefined, error: unknown, kind: ErrorKind) => {
    for (let run = scope?.run; run; run = run.parent) run.failure = { error, kind }
  }
  /** The limit a run the call is in has passed, if any. Otherwise counts the call. */
  function passed(scope: Scope | undefined, kind: 'tool' | 'model'): RunLimitExceeded | undefined {
    for (let run = scope?.run; run; run = run.parent) {
      if (!run.limit) {
        if (
          run.maxDurationMs !== undefined &&
          globalThis.performance.now() - run.startedAt > run.maxDurationMs
        )
          run.limit = new RunLimitExceeded('maxDurationMs', run.maxDurationMs, run.runId)
        else if (kind === 'tool' && run.maxToolCalls !== undefined && run.toolCalls >= run.maxToolCalls)
          run.limit = new RunLimitExceeded('maxToolCalls', run.maxToolCalls, run.runId)
      }
      if (run.limit) return run.limit
    }
    if (kind === 'tool') for (let run = scope?.run; run; run = run.parent) run.toolCalls++
    return undefined
  }
  /** Fails the call the way the function itself would: an `async` function rejects, any other throws. */
  function refuse(fn: unknown, limit: RunLimitExceeded): Promise<never> {
    if (isAsyncFunction(fn)) return Promise.reject(limit)
    throw limit
  }
  /** A limit that is usable, or none. A bad one is reported and not applied: `run` does not throw for it. */
  const limitOf = (name: string, value: unknown, whole: boolean): number | undefined => {
    if (value === undefined) return undefined
    if (typeof value === 'number' && value >= 0 && (whole ? Number.isInteger(value) : Number.isFinite(value)))
      return value
    report(
      new AccreditedError(
        `${name} must be a ${whole ? 'whole ' : ''}number that is not negative. The limit is not applied.`,
        'CONFIG',
        0,
      ),
    )
    return undefined
  }
  function beginRun(name: string, runOptions: RunOptions, outer: Scope | undefined): Scope {
    let sessionId = outer?.run.sessionId
    if (runOptions.sessionId !== undefined) {
      if (typeof runOptions.sessionId === 'string' && TRACE_ID.test(runOptions.sessionId))
        sessionId = runOptions.sessionId
      else
        report(
          new AccreditedError(
            'sessionId must be 8 to 64 letters, digits, ".", "_", ":" or "-". It is not sent.',
            'CONFIG',
            0,
          ),
        )
    }
    const run: RunState = {
      runId: newId('run'),
      name: typeof name === 'string' ? name.slice(0, TEXT_LIMITS.name) : '',
      sessionId,
      parentRunId: outer?.run.runId,
      parent: outer?.run,
      startedAt: globalThis.performance.now(),
      maxToolCalls: limitOf('maxToolCalls', runOptions.maxToolCalls, true),
      maxDurationMs: limitOf('maxDurationMs', runOptions.maxDurationMs, false),
      toolCalls: 0,
    }
    const scope: Scope = { run, spanId: newId('spn') }
    client.observe({ type: 'run.started', ...runFields(scope, outer) })
    return scope
  }
  const runFields = (scope: Scope, outer: Scope | undefined): Partial<ObservedEvent> => ({
    runId: scope.run.runId,
    name: scope.run.name || undefined,
    spanId: scope.spanId,
    parentSpanId: outer?.spanId,
    parentRunId: scope.run.parentRunId,
    sessionId: scope.run.sessionId,
  })
  function endRun(scope: Scope, outer: Scope | undefined, threw: boolean, error?: unknown): void {
    const { run } = scope
    const fields = { ...runFields(scope, outer), durationMs: elapsed(run.startedAt) }
    if (!threw && !run.limit) {
      client.observe({ type: 'run.completed', ...fields })
      return
    }
    // A run that passed a limit failed for that reason, even when its function caught the error.
    const cause = run.limit ?? error
    const errorKind = run.failure && run.failure.error === cause ? run.failure.kind : classifyError(cause)
    note(outer, cause, errorKind)
    client.observe({ type: 'run.failed', ...fields, errorKind, errorType: errorTypeOf(cause) })
  }
  function recordModel(call: ModelCall, scope: Scope | undefined): boolean {
    const failed = call.error !== undefined && call.error !== null
    const event: ObservedEvent = {
      type: failed ? 'model.failed' : 'model.completed',
      ...traceOf(scope),
      name: call.name,
      model: call.model,
      provider: call.provider,
      inputTokens: call.inputTokens,
      outputTokens: call.outputTokens,
      cachedInputTokens: call.cachedInputTokens,
      durationMs: call.durationMs,
      costMicros: call.costMicros,
      attempt: call.attempt,
    }
    if (failed) {
      event.errorKind = classifyError(call.error, 'model')
      event.errorType = errorTypeOf(call.error)
      note(scope, call.error, event.errorKind)
    }
    return client.observe(event)
  }

  const client: Client = {
    async authorize(request) {
      // The key is fixed before the first attempt so that every retry is the same request.
      const requestId = request.requestId ?? `sdk-${uuid()}`
      return action('POST', '/actions/authorize', { ...request, requestId })
    },
    getStatus: async (id) => action('GET', actionPath(id)),
    execute: async (id) => action('POST', actionPath(id, '/execute'), {}),
    async waitForOutcome(id, wait = {}) {
      const deadline = Date.now() + (wait.timeoutMs ?? 60_000)
      for (;;) {
        const state = await client.getStatus(id)
        if (!['PENDING_APPROVAL', 'QUEUED', 'DISPATCHING'].includes(state.status) || Date.now() >= deadline)
          return state
        await sleep(wait.pollMs ?? 1000)
      }
    },
    observe(event) {
      let e: ObservedEvent | null = event
      try {
        if (options.redact) e = options.redact(event)
      } catch (err) {
        // A broken redaction hook must not leak the unredacted event.
        report(err as Error)
        return false
      }
      if (!e) return false
      // An id the server would refuse would get the whole batch refused with it.
      if (e.eventId !== undefined && (typeof e.eventId !== 'string' || !EVENT_ID.test(e.eventId))) {
        report(
          new AccreditedError(
            'The event was not queued: eventId must be 8 to 128 letters, digits, ".", "_", ":" or "-".',
            'INVALID_EVENT',
            0,
          ),
        )
        return false
      }
      if (queue.length >= maxQueue) {
        queue.shift()
        dropped++
        report(new AccreditedError('Event queue is full. The oldest event was dropped.', 'QUEUE_FULL', 0))
      }
      queue.push({
        ...scrub(e),
        occurredAt: e.occurredAt ?? new Date().toISOString(),
        eventId: e.eventId ?? `sdk-${uuid()}`,
      })
      if (!timer && flushIntervalMs > 0) {
        timer = setInterval(background, flushIntervalMs)
        ;(timer as { unref?: () => void }).unref?.()
      }
      if (queue.length >= maxSize) background()
      return true
    },
    wrap(tool, action, fn, wrapOptions = {}) {
      const client_ = client
      return function (this: unknown, ...args: Parameters<typeof fn>) {
        const outer = storage.getStore()
        // The one thing here that is meant to stop the call: a limit of the run it is in.
        const limit = passed(outer, 'tool')
        if (limit) return refuse(fn, limit) as ReturnType<typeof fn>
        let details: CallDetails = {}
        try {
          details = wrapOptions.describe?.(...args) ?? {}
        } catch (err) {
          report(err as Error)
        }
        const trace = safely(() => traceOf(outer), {})
        const started = globalThis.performance.now()
        const tell = (type: ObservedEvent['type'], extra: Partial<ObservedEvent> = {}) =>
          safely(
            () => void client_.observe({ ...details, ...trace, ...extra, type, tool, action }),
            undefined,
          )
        const completed = () => tell('action.completed', { durationMs: elapsed(started) })
        const failed = (err: unknown) =>
          safely(() => {
            const errorKind = classifyError(err, 'tool')
            note(outer, err, errorKind)
            tell('action.failed', { durationMs: elapsed(started), errorKind, errorType: errorTypeOf(err) })
          }, undefined)
        if (wrapOptions.attempts) tell('action.attempted')
        let result: ReturnType<typeof fn>
        try {
          // Calls made by the function are steps under this one.
          result =
            outer && trace.spanId
              ? storage.run({ run: outer.run, spanId: trace.spanId }, () => fn.apply(this, args))
              : fn.apply(this, args)
        } catch (err) {
          failed(err)
          throw err
        }
        if (isThenable(result)) {
          // Report when it settles, on a side branch: the caller gets the function's own promise back.
          result.then(completed, failed)
          return result
        }
        completed()
        return result
      } as typeof fn
    },
    run(name, fn, runOptions = {}) {
      const outer = storage.getStore()
      const scope = safely(() => beginRun(name, runOptions, outer), undefined)
      // The run could not be started: the function still runs, unreported.
      if (!scope) return fn()
      const end = (threw: boolean, error?: unknown) =>
        safely(() => endRun(scope, outer, threw, error), undefined)
      let result: ReturnType<typeof fn>
      try {
        result = storage.run(scope, fn)
      } catch (err) {
        end(true, err)
        throw err
      }
      if (isThenable(result)) {
        result.then(
          () => end(false),
          (err: unknown) => end(true, err),
        )
        return result
      }
      end(false)
      return result
    },
    currentRun() {
      const run = storage.getStore()?.run
      return (
        run && {
          runId: run.runId,
          name: run.name,
          sessionId: run.sessionId,
          parentRunId: run.parentRunId,
        }
      )
    },
    modelCall(call) {
      return safely(() => recordModel(call, storage.getStore()), false)
    },
    wrapModel(fn, modelOptions = {}) {
      return function (this: unknown, ...args: Parameters<typeof fn>) {
        const scope = storage.getStore()
        const limit = passed(scope, 'model')
        if (limit) return refuse(fn, limit) as ReturnType<typeof fn>
        const started = globalThis.performance.now()
        const record = (more: ModelCall) =>
          safely(() => {
            const durationMs = elapsed(started)
            const named = modelOptions.model
            const model = safely(() => (typeof named === 'function' ? named(...args) : named), undefined)
            recordModel(
              { ...more, model: model ?? more.model, provider: modelOptions.provider, durationMs },
              scope,
            )
          }, undefined)
        const completed = (value: unknown) => {
          const usage = safely(
            () => modelOptions.usage?.(value as Awaited<ReturnType<typeof fn>>, ...args),
            undefined,
          )
          record({
            inputTokens: usage?.inputTokens,
            outputTokens: usage?.outputTokens,
            cachedInputTokens: usage?.cachedInputTokens,
            costMicros: usage?.costMicros,
            model: usage?.model,
          })
        }
        // `null` and `undefined` can be thrown too; the event is still a failure.
        const failed = (error: unknown) => record({ error: error ?? new Error('unknown') })
        let result: ReturnType<typeof fn>
        try {
          result = fn.apply(this, args)
        } catch (err) {
          failed(err)
          throw err
        }
        if (isThenable(result)) {
          result.then(completed, failed)
          return result
        }
        completed(result)
        return result
      } as typeof fn
    },
    flush() {
      flushing ??= flushNow().finally(() => {
        flushing = null
      })
      return flushing
    },
    async close() {
      if (timer) clearInterval(timer)
      timer = null
      await client.flush().catch(report)
    },
    get queued() {
      return queue.length
    },
  }
  return client
}
