// Tool Registry helpers: look up what static analysis found in an MCP server's published package, check a
// signed assessment offline, and evaluate a capability policy that you write.
//
// What these do not do: they do not change what the Accredited Agentic gateway allows, and they do not make
// a tool safe. An assessment is evidence about one package file. The policy is yours and runs where you
// call it; an assessment can only ever add reasons to refuse, never remove one.
//
// No dependencies. Verification uses the platform's own Ed25519 (WebCrypto, or Node's crypto module).
import { verifyEd25519 } from './reports'

const DEFAULT_BASE_URL = 'https://accreditedagentic.com'
const MAX_BODY_BYTES = 8 * 1024 * 1024

export const TOOL_ASSESSMENT_PAYLOAD_TYPE = 'application/vnd.in-toto+json'
export const TOOL_ASSESSMENT_STATEMENT_TYPE = 'https://in-toto.io/Statement/v1'
export const TOOL_ASSESSMENT_PREDICATE_TYPE = 'https://accreditedagentic.com/attestations/tool-assessment/v1'

/** Taxonomy 1.0.0. A policy that names anything else is refused, so a typing mistake cannot pass quietly. */
export const TOOL_CAPABILITIES = [
  'READ_PUBLIC_DATA',
  'READ_PRIVATE_DATA',
  'READ_LOCAL_FILES',
  'READ_UNTRUSTED_CONTENT',
  'WRITE_LOCAL_DATA',
  'WRITE_EXTERNAL_DATA',
  'DELETE_DATA',
  'ACCESS_NETWORK',
  'ACCESS_DATABASE',
  'SEND_EXTERNAL_COMMUNICATION',
  'TRANSMIT_SENSITIVE_DATA',
  'ACCESS_ENVIRONMENT',
  'ACCESS_CREDENTIALS',
  'EXECUTE_COMMANDS',
  'EXECUTE_CODE',
  'SPEND_MONEY',
  'INITIATE_FINANCIAL_TRANSACTION',
  'MODIFY_INFRASTRUCTURE',
  'ACCESS_ADMINISTRATIVE_FUNCTIONS',
  'DELEGATE_AUTHORITY',
] as const
export type ToolCapability = (typeof TOOL_CAPABILITIES)[number]

/**
 * `present` and `conditional` mean evidence was found. `absent_in_scope` means it was not found in the
 * files that were analyzed. `unknown` and `not_assessed` mean exactly that, and never "no".
 */
export type ToolCapabilityState = 'present' | 'conditional' | 'absent_in_scope' | 'unknown' | 'not_assessed'

/** Capabilities that are worth knowing about together. Informational: they decide nothing by themselves. */
export const TOOL_RISKY_COMBINATIONS: {
  id: string
  all: ToolCapability[]
  any: ToolCapability[]
  why: string
}[] = [
  {
    id: 'untrusted-content-with-exfiltration-path',
    all: ['READ_UNTRUSTED_CONTENT'],
    any: ['ACCESS_CREDENTIALS', 'READ_LOCAL_FILES', 'READ_PRIVATE_DATA', 'ACCESS_DATABASE'],
    why: 'Content from outside can carry instructions, and the same agent can read private data. If it can also reach the network, the data can leave.',
  },
  {
    id: 'untrusted-content-with-execution',
    all: ['READ_UNTRUSTED_CONTENT'],
    any: ['EXECUTE_COMMANDS', 'EXECUTE_CODE'],
    why: 'Content from outside can carry instructions, and the same agent can run commands or code.',
  },
  {
    id: 'untrusted-content-with-money',
    all: ['READ_UNTRUSTED_CONTENT'],
    any: ['SPEND_MONEY', 'INITIATE_FINANCIAL_TRANSACTION'],
    why: 'Content from outside can carry instructions, and the same agent can move money.',
  },
  {
    id: 'untrusted-content-with-destruction',
    all: ['READ_UNTRUSTED_CONTENT'],
    any: ['DELETE_DATA', 'MODIFY_INFRASTRUCTURE'],
    why: 'Content from outside can carry instructions, and the same agent can delete data or change infrastructure.',
  },
]

export interface ToolAssessmentEnvelope {
  payloadType: string
  /** Base64 of the statement JSON. These exact bytes are what is signed. */
  payload: string
  signatures: { keyid: string; sig: string }[]
}

export interface ToolAssessmentCapability {
  capability: string
  state: ToolCapabilityState
  evidenceLevels?: string[]
  [key: string]: unknown
}

/** The predicate of a tool assessment. Only the fields the helpers read are typed; the rest is passed on. */
export interface ToolAssessmentRecord {
  id: string
  issuedAt: string
  artifact: { ecosystem: string; name: string; version: string; sha256: string; [key: string]: unknown }
  evidenceLevels: string[]
  analysis: {
    coverage: { complete: boolean; [key: string]: unknown }
    capabilities: ToolAssessmentCapability[]
    [key: string]: unknown
  }
  [key: string]: unknown
}

/** An assessment as the registry returns it. `status` is the registry's word at the time you asked. */
export interface ToolAssessment {
  id: string
  serverId: string
  version: string
  artifactSha256: string
  status: 'current' | 'superseded' | 'revoked'
  revocation: { reason?: string; at?: string } | null
  createdAt: string
  signed: boolean
  keyId: string | null
  recordSha256: string
  record: ToolAssessmentRecord
  envelope: ToolAssessmentEnvelope | null
}

export interface ToolAssessmentRef {
  id: string
  serverId: string
  version: string
  artifactSha256: string
  status: 'current' | 'superseded' | 'revoked'
  createdAt: string
  signed: boolean
  keyId: string | null
  recordSha256: string
}

export type ToolVerificationReason =
  | 'ok'
  | 'malformed'
  | 'wrong_payload_type'
  | 'unknown_key'
  | 'bad_signature'
  | 'wrong_statement_type'
  | 'digest_mismatch'

export interface ToolVerification {
  /** True only when the signature is good, the statement is a tool assessment and any expected hash matches. */
  valid: boolean
  reason: ToolVerificationReason
  keyId: string | null
  /** The assessment record, only when `valid`. */
  record: ToolAssessmentRecord | null
  /** The file the assessment is about, only when `valid`. */
  subject: { name: string; sha256: string } | null
}

export class ToolRegistryError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = 'ToolRegistryError'
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0

function fromBase64(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) return null
  try {
    const binary = (globalThis as any).atob(text) as string
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

/** DSSE pre-authentication encoding: "DSSEv1" SP len(type) SP type SP len(payload) SP payload. */
function pae(payloadType: string, payload: Uint8Array): Uint8Array {
  const head = new TextEncoder().encode(
    `DSSEv1 ${new TextEncoder().encode(payloadType).length} ${payloadType} ${payload.length} `,
  )
  const out = new Uint8Array(head.length + payload.length)
  out.set(head)
  out.set(payload, head.length)
  return out
}

/**
 * Check a signed tool assessment against public keys you already hold (key id → base64 of the 32-byte
 * Ed25519 key). Nothing is fetched. Pass `expectSha256` to also require that the assessment is about the
 * file you actually have.
 *
 * A valid result shows who issued the record and that it has not been changed. It does not show that the
 * findings are complete or correct, and it cannot show that the assessment was later withdrawn: ask the
 * registry for that (`fetchToolAssessment(id).status`).
 *
 * Throws ToolRegistryError `UNSUPPORTED` when the runtime has no Ed25519, so "could not check" is never
 * read as "invalid".
 */
export async function verifyToolAssessment(
  envelope: unknown,
  publicKeys: Record<string, string>,
  options: { expectSha256?: string } = {},
): Promise<ToolVerification> {
  const fail = (reason: ToolVerificationReason, keyId: string | null = null): ToolVerification => ({
    valid: false,
    reason,
    keyId,
    record: null,
    subject: null,
  })
  if (!isObject(envelope) || !isText(envelope.payload) || !Array.isArray(envelope.signatures))
    return fail('malformed')
  if (envelope.payloadType !== TOOL_ASSESSMENT_PAYLOAD_TYPE) return fail('wrong_payload_type')
  const payload = fromBase64(envelope.payload)
  if (!payload) return fail('malformed')
  const message = pae(TOOL_ASSESSMENT_PAYLOAD_TYPE, payload)
  let known: string | null = null
  let good: string | null = null
  for (const s of envelope.signatures.slice(0, 8)) {
    if (!isObject(s) || !isText(s.keyid) || !isText(s.sig)) continue
    const key = Object.prototype.hasOwnProperty.call(publicKeys ?? {}, s.keyid)
      ? publicKeys[s.keyid]
      : undefined
    if (!isText(key)) continue
    known = s.keyid
    const keyBytes = fromBase64(key)
    const sigBytes = fromBase64(s.sig)
    if (!keyBytes || !sigBytes) continue
    let ok: boolean
    try {
      ok = await verifyEd25519(keyBytes, message, sigBytes)
    } catch (e) {
      throw new ToolRegistryError(String((e as Error)?.message ?? e), 'UNSUPPORTED')
    }
    if (ok) {
      good = s.keyid
      break
    }
  }
  if (!good) return fail(known ? 'bad_signature' : 'unknown_key', known)
  let statement: unknown
  try {
    statement = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload))
  } catch {
    return fail('malformed', good)
  }
  if (
    !isObject(statement) ||
    statement._type !== TOOL_ASSESSMENT_STATEMENT_TYPE ||
    statement.predicateType !== TOOL_ASSESSMENT_PREDICATE_TYPE ||
    !isObject(statement.predicate)
  )
    return fail('wrong_statement_type', good)
  const first = Array.isArray(statement.subject) ? statement.subject[0] : null
  const sha256 = isObject(first) && isObject(first.digest) ? first.digest.sha256 : null
  if (!isObject(first) || !isText(sha256) || !/^[0-9a-f]{64}$/.test(sha256)) return fail('malformed', good)
  if (options.expectSha256 !== undefined && String(options.expectSha256).toLowerCase() !== sha256)
    return fail('digest_mismatch', good)
  return {
    valid: true,
    reason: 'ok',
    keyId: good,
    record: statement.predicate as unknown as ToolAssessmentRecord,
    subject: { name: String(first.name ?? ''), sha256 },
  }
}

// ---- Policy ---------------------------------------------------------------------------------------------

export interface ToolPolicy {
  /** Capabilities you do not accept. Found (present or conditional) → deny. */
  deny?: string[]
  /** Capabilities a person must approve. Found → approval. */
  requireApproval?: string[]
  /**
   * What an `unknown` or `not_assessed` result means for a capability you listed. `approval` (default): a
   * person decides. `present`: treat it as found. `ignore`: treat it as not found.
   */
  onUnknown?: 'approval' | 'present' | 'ignore'
  /**
   * What to do when there is no usable assessment: none at all, a withdrawn one, one that is too old, one
   * for a different version or file, or one that fails a requirement below. Default `deny`.
   */
  onMissing?: 'deny' | 'approval' | 'allow'
  /** Require that `verified` was passed and is valid. Default false. */
  requireVerified?: boolean
  /** Require that every source file was analyzed and tool definitions were found. Default false. */
  requireCompleteCoverage?: boolean
  /** The lowest evidence level you accept. Only L0 and L1 exist today. */
  minEvidenceLevel?: 'L0' | 'L1' | 'L2' | 'L3'
  /** An assessment older than this many days counts as missing. */
  maxAgeDays?: number
}

export interface ToolPolicyReason {
  code:
    | 'no_assessment'
    | 'revoked'
    | 'stale'
    | 'version_mismatch'
    | 'artifact_mismatch'
    | 'not_verified'
    | 'incomplete_coverage'
    | 'evidence_level'
    | 'denied_capability'
    | 'approval_capability'
    | 'unknown_capability'
  outcome: 'deny' | 'approval' | 'allow'
  capability?: string
  message: string
}

export interface ToolPolicyDecision {
  /** The strictest outcome among the reasons; `allow` when there are none that restrict. */
  outcome: 'allow' | 'approval' | 'deny'
  reasons: ToolPolicyReason[]
  /**
   * Always present, to be read with the outcome: `allow` means your policy found no reason to refuse in
   * this assessment. It does not mean the tool is safe.
   */
  note: string
}

const RANK = { allow: 0, approval: 1, deny: 2 } as const
const LEVELS = ['L0', 'L1', 'L2', 'L3']
const POLICY_NOTE =
  'This is your policy applied to a static assessment of one package file. "allow" means the policy found no reason to refuse; it does not mean the tool is safe.'

function checkPolicy(policy: ToolPolicy): void {
  const bad = (message: string) => new ToolRegistryError(message, 'INVALID_POLICY')
  if (!isObject(policy)) throw bad('The policy must be an object.')
  for (const list of ['deny', 'requireApproval'] as const) {
    const value = policy[list]
    if (value === undefined) continue
    if (!Array.isArray(value)) throw bad(`${list} must be a list of capability ids.`)
    for (const c of value)
      if (!(TOOL_CAPABILITIES as readonly string[]).includes(c as string))
        throw bad(`${list} names "${String(c).slice(0, 60)}", which is not a capability in the taxonomy.`)
  }
  const oneOf = (name: keyof ToolPolicy, allowed: string[]) => {
    if (policy[name] !== undefined && !allowed.includes(policy[name] as string))
      throw bad(`${name} must be one of: ${allowed.join(', ')}.`)
  }
  oneOf('onUnknown', ['approval', 'present', 'ignore'])
  oneOf('onMissing', ['deny', 'approval', 'allow'])
  oneOf('minEvidenceLevel', LEVELS)
  const age: unknown = policy.maxAgeDays
  if (age !== undefined && !(typeof age === 'number' && Number.isFinite(age) && age > 0))
    throw bad('maxAgeDays must be a positive number.')
}

/**
 * Apply your policy to an assessment (or to `null` when there is none). Pure: nothing is fetched, nothing
 * is enforced. Your code acts on the outcome.
 *
 * Every rule can only make the outcome stricter. There is no rule by which an assessment turns a refusal
 * into an allow.
 */
export function evaluateToolPolicy(
  assessment: ToolAssessment | null | undefined,
  policy: ToolPolicy,
  options: {
    /** The result of `verifyToolAssessment` for this assessment's envelope. */
    verified?: ToolVerification | null
    /** The version you are about to run. A different assessed version counts as missing. */
    expectVersion?: string
    /** The SHA-256 of the file you are about to run. A different assessed file counts as missing. */
    expectSha256?: string
    now?: Date
  } = {},
): ToolPolicyDecision {
  checkPolicy(policy)
  const reasons: ToolPolicyReason[] = []
  const onMissing = policy.onMissing ?? 'deny'
  const missing = (code: ToolPolicyReason['code'], message: string) =>
    reasons.push({ code, outcome: onMissing, message })
  const decide = (): ToolPolicyDecision => ({
    outcome: reasons.reduce<'allow' | 'approval' | 'deny'>(
      (worst, r) => (RANK[r.outcome] > RANK[worst] ? r.outcome : worst),
      'allow',
    ),
    reasons,
    note: POLICY_NOTE,
  })

  const record = assessment?.record
  if (!assessment || !isObject(record) || !Array.isArray(record.analysis?.capabilities)) {
    missing('no_assessment', 'There is no assessment of this tool. That says nothing about it either way.')
    return decide()
  }
  if (assessment.status === 'revoked')
    missing(
      'revoked',
      `The assessment was withdrawn${assessment.revocation?.reason ? `: ${assessment.revocation.reason}` : '.'}`,
    )
  if (options.expectVersion !== undefined && assessment.version !== options.expectVersion)
    missing(
      'version_mismatch',
      `The assessment is of version ${assessment.version}, not ${options.expectVersion}.`,
    )
  if (
    options.expectSha256 !== undefined &&
    String(assessment.artifactSha256).toLowerCase() !== String(options.expectSha256).toLowerCase()
  )
    missing('artifact_mismatch', 'The assessment is of a different file than the one expected.')
  if (policy.maxAgeDays !== undefined) {
    const at = Date.parse(assessment.createdAt)
    const age = ((options.now ?? new Date()).getTime() - at) / 86_400_000
    if (!Number.isFinite(at) || age > policy.maxAgeDays)
      missing('stale', `The assessment is older than ${policy.maxAgeDays} days.`)
  }
  if (policy.requireVerified) {
    const v = options.verified
    if (
      !v ||
      v.valid !== true ||
      v.record?.id !== assessment.id ||
      v.subject?.sha256 !== assessment.artifactSha256
    )
      missing(
        'not_verified',
        v && !v.valid
          ? `The assessment's signature did not verify (${v.reason}).`
          : 'No valid signature check for this assessment was supplied.',
      )
  }
  if (policy.requireCompleteCoverage && record.analysis.coverage?.complete !== true)
    missing('incomplete_coverage', 'The analysis did not cover the whole package.')
  if (policy.minEvidenceLevel !== undefined) {
    const best = Math.max(-1, ...(record.evidenceLevels ?? []).map((l) => LEVELS.indexOf(l)))
    if (best < LEVELS.indexOf(policy.minEvidenceLevel))
      missing('evidence_level', `The assessment's evidence does not reach ${policy.minEvidenceLevel}.`)
  }

  const states = new Map<string, ToolCapabilityState>()
  for (const c of record.analysis.capabilities)
    if (isObject(c) && isText(c.capability)) states.set(c.capability, c.state)
  const onUnknown = policy.onUnknown ?? 'approval'
  const seen = new Set<string>()
  for (const [list, outcome, code] of [
    ['deny', 'deny', 'denied_capability'],
    ['requireApproval', 'approval', 'approval_capability'],
  ] as const)
    for (const capability of policy[list] ?? []) {
      if (seen.has(capability)) continue // deny is read first, so it wins over requireApproval
      seen.add(capability)
      const state = states.get(capability) ?? 'not_assessed'
      const found = state === 'present' || state === 'conditional'
      if (found || (state !== 'absent_in_scope' && onUnknown === 'present'))
        reasons.push({
          code,
          outcome,
          capability,
          message: found
            ? `${capability} was found${state === 'conditional' ? ' (behind a condition in the code)' : ''}.`
            : `${capability} could not be ruled out (${state}), and the policy treats that as found.`,
        })
      else if (state !== 'absent_in_scope' && onUnknown === 'approval')
        reasons.push({
          code: 'unknown_capability',
          outcome: 'approval',
          capability,
          message: `${capability} could not be ruled out (${state}).`,
        })
    }
  return decide()
}

/**
 * The combinations that the capabilities found across a set of tools add up to: for example one tool that
 * reads untrusted content and another that reads credentials, given to the same agent. Informational.
 */
export function riskyToolCombinations(
  assessments: (ToolAssessment | null | undefined)[],
): { id: string; why: string; capabilities: ToolCapability[] }[] {
  const found = new Set<string>()
  for (const a of assessments)
    for (const c of a?.record?.analysis?.capabilities ?? [])
      if (isObject(c) && (c.state === 'present' || c.state === 'conditional')) found.add(String(c.capability))
  return TOOL_RISKY_COMBINATIONS.filter(
    (r) => r.all.every((c) => found.has(c)) && r.any.some((c) => found.has(c)),
  ).map((r) => ({ id: r.id, why: r.why, capabilities: [...r.all, ...r.any.filter((c) => found.has(c))] }))
}

// ---- Registry (public, read-only, no key) ---------------------------------------------------------------

export interface ToolRegistryOptions {
  /** Defaults to the AA_BASE_URL environment variable, then the hosted service. */
  baseUrl?: string
  /** A replacement for the global `fetch`, for tests or a runtime without one. */
  fetch?: (url: string, init: any) => Promise<any>
  /** Default 10 000. */
  timeoutMs?: number
}

const LOOPBACK = /^(localhost|.+\.localhost|127(\.\d{1,3}){3}|\[::1\])$/i

function apiBase(raw: unknown): string {
  const config = (message: string) => new ToolRegistryError(message, 'CONFIG')
  if (typeof raw !== 'string') throw config('baseUrl must be text.')
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw config('baseUrl must be an absolute URL such as https://registry.example.com.')
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.test(url.hostname)))
    throw config('baseUrl must start with https:// (or http:// for this machine).')
  if (url.username || url.password) throw config('baseUrl must not contain a user name or password.')
  if (url.search || url.hash || /[?#]/.test(raw))
    throw config('baseUrl must not contain a query or a fragment.')
  return `${raw
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api\/v1$/, '')}/api/v1`
}

async function get(path: string, options: ToolRegistryOptions): Promise<Record<string, unknown>> {
  const env = (globalThis as any).process?.env?.AA_BASE_URL as string | undefined
  const base = apiBase(options.baseUrl === undefined ? env || DEFAULT_BASE_URL : options.baseUrl)
  const doFetch = options.fetch ?? (globalThis as any).fetch
  if (typeof doFetch !== 'function')
    throw new ToolRegistryError('This runtime has no fetch. Pass one in options.', 'CONFIG')
  const timeoutMs = options.timeoutMs ?? 10_000
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new ToolRegistryError('timeoutMs must be positive.', 'CONFIG')
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new ToolRegistryError(`No answer within ${timeoutMs} ms.`, 'TIMEOUT'))
    }, timeoutMs)
  })
  expired.catch(() => undefined)
  try {
    const sent = (async () =>
      doFetch(`${base}${path}`, {
        method: 'GET',
        signal: controller.signal,
        // A redirect could lead to a server that is not the registry. Never follow one.
        redirect: 'manual',
        headers: { accept: 'application/json' },
      }))()
    sent.catch(() => undefined)
    const response = await Promise.race([sent, expired])
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400))
      throw new ToolRegistryError(
        'The server answered with a redirect, which is not followed. Check baseUrl.',
        'REDIRECT',
        response.status,
      )
    if (Number(response.headers?.get?.('content-length')) > MAX_BODY_BYTES)
      throw new ToolRegistryError(
        'The answer is larger than this SDK reads.',
        'INVALID_RESPONSE',
        response.status,
      )
    const parsed: unknown = await Promise.race([response.json().catch(() => undefined), expired])
    if (!response.ok) {
      const error = (isObject(parsed) && isObject(parsed.error) ? parsed.error : {}) as Record<
        string,
        unknown
      >
      throw new ToolRegistryError(
        isText(error.message) ? error.message.slice(0, 500) : `HTTP ${response.status}`,
        isText(error.code) ? error.code : 'HTTP_ERROR',
        response.status,
      )
    }
    if (!isObject(parsed))
      throw new ToolRegistryError(
        `The server answered ${response.status} without a readable JSON body.`,
        'INVALID_RESPONSE',
        response.status,
      )
    return parsed
  } catch (e) {
    if (e instanceof ToolRegistryError) throw e
    const failure = e as { name?: unknown; message?: unknown } | null
    if (controller.signal.aborted || failure?.name === 'AbortError')
      throw new ToolRegistryError(`No answer within ${timeoutMs} ms.`, 'TIMEOUT')
    throw new ToolRegistryError(String(failure?.message ?? e).slice(0, 500), 'NETWORK')
  } finally {
    clearTimeout(timer)
  }
}

const PACKAGE = /^(npm|pypi):[A-Za-z0-9@][A-Za-z0-9@._~/-]{0,213}$/

/**
 * The registry's assessments of a package (`npm:name` or `pypi:name`, optionally one version) or of a file
 * by its SHA-256, newest first. An empty list means none exists, which says nothing about the package.
 */
export async function lookupToolAssessments(
  query: { package: string; version?: string } | { sha256: string },
  options: ToolRegistryOptions = {},
): Promise<ToolAssessmentRef[]> {
  const params = new URLSearchParams()
  if ('sha256' in query) {
    if (!/^[0-9a-fA-F]{64}$/.test(String(query.sha256)))
      throw new ToolRegistryError('sha256 must be 64 hexadecimal characters.', 'INVALID_INPUT')
    params.set('sha256', query.sha256.toLowerCase())
  } else {
    if (!isText(query?.package) || !PACKAGE.test(query.package))
      throw new ToolRegistryError('package must look like npm:name or pypi:name.', 'INVALID_INPUT')
    params.set('package', query.package)
    if (query.version !== undefined) params.set('version', String(query.version))
  }
  const body = await get(`/tools/lookup?${params}`, options)
  if (!Array.isArray(body.assessments))
    throw new ToolRegistryError('The server’s answer is not a lookup result.', 'INVALID_RESPONSE', 200)
  return body.assessments as ToolAssessmentRef[]
}

/** One full assessment: the record, its signed envelope and the registry's current status for it. */
export async function fetchToolAssessment(
  id: string,
  options: ToolRegistryOptions = {},
): Promise<ToolAssessment> {
  if (typeof id !== 'string' || !/^ta_[0-9a-f]{24}$/.test(id))
    throw new ToolRegistryError('That is not a tool assessment id.', 'INVALID_INPUT')
  const body = await get(`/tools/assessments/${id}`, options)
  if (
    body.id !== id || // a different assessment than the one asked for is not an answer
    !isObject(body.record) ||
    !['current', 'superseded', 'revoked'].includes(body.status as string)
  )
    throw new ToolRegistryError('The server’s answer is not a tool assessment.', 'INVALID_RESPONSE', 200)
  return body as unknown as ToolAssessment
}

/**
 * The registry's public signing keys as key id → base64 key, the shape `verifyToolAssessment` takes. Store
 * them: keys you fetched earlier, or got through another channel, are what make a later check independent
 * of the server that hands out assessments. `development` is true when any key is a test key, whose
 * signatures prove nothing.
 */
export async function fetchToolRegistryKeys(
  options: ToolRegistryOptions = {},
): Promise<{ keys: Record<string, string>; development: boolean }> {
  const body = await get('/tools/keys', options)
  if (
    !Array.isArray(body.keys) ||
    !body.keys.every((k) => isObject(k) && isText(k.keyId) && isText(k.publicKey))
  )
    throw new ToolRegistryError('The server’s answer is not a key list.', 'INVALID_RESPONSE', 200)
  const keys: Record<string, string> = {}
  for (const k of body.keys as { keyId: string; publicKey: string }[]) keys[k.keyId] = k.publicKey
  return { keys, development: (body.keys as { development?: unknown }[]).some((k) => k.development === true) }
}
