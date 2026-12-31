// Verifying Accredited Agentic assessment reports.
//
// A report is a signed statement about one exact model revision: what was assessed, when, how, and what
// was found. `verifyAssessmentReport` checks the signature offline, with a public key you already hold.
// A valid signature shows who issued the report and that it has not been changed. It does not show that
// the model is safe.
//
// No dependencies. Uses WebCrypto Ed25519 where the runtime has it (Node 20+, current browsers) and falls
// back to Node's `crypto` module. If neither can verify Ed25519 the functions throw; they never guess.
// This module imports nothing from the rest of the SDK and needs no API key.

/** The hosted service. Used when neither `baseUrl` nor the AA_BASE_URL environment variable is set. */
const DEFAULT_BASE_URL = 'https://accreditedagentic.web.app'
const MAX_BODY_BYTES = 8 * 1024 * 1024

/** What a valid signature means. Returned with every verification so the result is not over-read. */
export const SIGNATURE_MEANING =
  'A valid signature shows that this report was issued by the holder of the named key and has not been changed since. It does not show that the model is safe.'

export interface AssessmentSignature {
  alg: 'Ed25519'
  keyId: string
  /** Base64 of the 64-byte signature over the UTF-8 bytes of the canonical JSON of `report`. */
  value: string
}

/** The signed body. Only the fields this SDK reads are named; the rest are covered by the signature too. */
export interface AssessmentReportBody {
  schema: string
  reportId: string
  keyId: string
  [field: string]: unknown
}

export interface AssessmentEnvelope {
  report: AssessmentReportBody
  signature: AssessmentSignature
}

/** Outside the signed body: it can change after the report was issued. */
export interface AssessmentReportStatus {
  state: 'current' | 'superseded' | 'revoked'
  supersededBy: string | null
  revokedAt: string | null
  revocationReason: string | null
  advisoryId: string | null
  checkedAt: string
}

export interface FetchedAssessmentReport extends AssessmentEnvelope {
  status: AssessmentReportStatus
}

export interface RegistryKey {
  keyId: string
  /** Base64 of the 32-byte raw Ed25519 public key. */
  publicKey: string
  algorithm?: string
  status?: 'active' | 'retired'
  firstSeenAt?: string | null
  retiredAt?: string | null
}

export interface RegistryKeys {
  algorithm: string
  keyId: string | null
  publicKey: string | null
  keys: RegistryKey[]
}

/** Key id to base64 public key, a list of keys, or the answer of `fetchRegistryKeys`. */
export type PublicKeys = Record<string, string> | RegistryKey[] | { keys: RegistryKey[] }

/**
 * Why a report did or did not verify.
 *
 * - `ok`                     the signature is valid for the report under the named key.
 * - `malformed`              the envelope, the signature or the key is not in the expected form.
 * - `unsupported_algorithm`  the signature is not Ed25519.
 * - `key_mismatch`           the key named beside the signature is not the one named inside the report.
 * - `unknown_key`            the key id is not among the keys you supplied.
 * - `bad_signature`          the signature does not match: the report was changed or another key signed it.
 */
export type ReportVerificationReason =
  'ok' | 'malformed' | 'unsupported_algorithm' | 'key_mismatch' | 'unknown_key' | 'bad_signature'

export interface ReportVerification {
  valid: boolean
  reason: ReportVerificationReason
  reportId: string | null
  keyId: string | null
  /** `retired` when the key list says so. A retired key still verifies what it signed. */
  keyStatus: 'active' | 'retired' | null
  meaning: string
}

/**
 * Thrown when a check could not be carried out at all. `code` is one of UNSUPPORTED (this runtime has no
 * Ed25519 or no SHA-256), CONFIG, INVALID_INPUT, NETWORK, TIMEOUT, INVALID_RESPONSE, REDIRECT, or the
 * server's own error code with its HTTP status.
 */
export class ReportError extends Error {
  constructor(
    message: string,
    readonly code: string,
    /** The HTTP status, or 0 when the error did not come from an HTTP answer. */
    readonly status = 0,
  ) {
    super(message)
    this.name = 'ReportError'
  }
}

// ---- Canonical JSON ------------------------------------------------------------------------------------

/**
 * The exact text a report signature covers: object keys sorted by UTF-16 code unit, no whitespace, strings
 * and numbers as `JSON.stringify` writes them. The same rule as the server; shared test vectors hold the
 * two, and the Python SDK, to identical bytes.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null'
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value)
    case 'boolean':
      return value ? 'true' : 'false'
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError('canonicalJson: non-finite number')
      return JSON.stringify(value)
    case 'object': {
      if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`
      const proto = Object.getPrototypeOf(value)
      if (proto !== Object.prototype && proto !== null)
        throw new TypeError('canonicalJson: only plain objects')
      const o = value as Record<string, unknown>
      const keys = Object.keys(o).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      return `{${keys
        .map((k) => {
          if (o[k] === undefined) throw new TypeError(`canonicalJson: undefined at "${k}"`)
          return `${JSON.stringify(k)}:${canonicalJson(o[k])}`
        })
        .join(',')}}`
    }
    default:
      throw new TypeError(`canonicalJson: unsupported ${typeof value}`)
  }
}

// ---- Bytes and crypto ----------------------------------------------------------------------------------

type Bytes = Uint8Array

function fromBase64(text: unknown, length: number): Bytes | null {
  if (typeof text !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) return null
  const binary = atob(text)
  if (binary.length !== length) return null
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) out[i] = binary.charCodeAt(i)
  return out
}

const toHex = (bytes: Bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

// `any`: neither the DOM library nor @types/node is assumed where these typings are compiled.
const subtle = (): any => (globalThis as any).crypto?.subtle
/** Node's own modules, loaded only when needed and only where they exist. Bundlers leave this alone. */
async function nodeModule(name: string): Promise<any> {
  if (!(globalThis as any).process?.versions?.node) return null
  try {
    const specifier = `node:${name}`
    return await import(/* @vite-ignore */ specifier)
  } catch {
    return null
  }
}

// DER prefix of an Ed25519 SubjectPublicKeyInfo; the 32 key bytes follow it.
const SPKI_PREFIX = [0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]

/**
 * Ed25519 verification with the platform's own implementation: a 32-byte raw public key, the message and
 * a 64-byte signature. Resolves true or false for a check that ran, and throws UNSUPPORTED when no
 * implementation is available, so "could not check" is never mistaken for "invalid".
 */
export async function verifyEd25519(publicKey: Bytes, message: Bytes, signature: Bytes): Promise<boolean> {
  if (publicKey.length !== 32 || signature.length !== 64) return false
  const web = subtle()
  if (web) {
    let key: unknown
    try {
      key = await web.importKey('raw', publicKey, { name: 'Ed25519' }, false, ['verify'])
    } catch {
      key = undefined // this WebCrypto has no Ed25519, or refuses the key; Node's module decides below
    }
    if (key) return (await web.verify({ name: 'Ed25519' }, key, signature, message)) === true
  }
  const node = await nodeModule('crypto')
  if (node?.createPublicKey && node.verify) {
    const der = new Uint8Array(SPKI_PREFIX.length + publicKey.length)
    der.set(SPKI_PREFIX)
    der.set(publicKey, SPKI_PREFIX.length)
    let key: unknown
    try {
      key = node.createPublicKey({ key: der, format: 'der', type: 'spki' })
    } catch {
      return false // not a usable Ed25519 public key
    }
    return node.verify(null, message, key, signature) === true
  }
  throw new ReportError(
    'This runtime cannot verify Ed25519 signatures (no WebCrypto Ed25519 and no Node crypto module).',
    'UNSUPPORTED',
  )
}

function findKey(
  keys: PublicKeys,
  keyId: string,
): { publicKey: unknown; status: 'active' | 'retired' | null } | null {
  const list = Array.isArray(keys)
    ? keys
    : Array.isArray((keys as { keys?: unknown }).keys)
      ? (keys as { keys: RegistryKey[] }).keys
      : null
  if (list) {
    const hit = list.find((k) => k && typeof k === 'object' && k.keyId === keyId)
    return hit ? { publicKey: hit.publicKey, status: hit.status === 'retired' ? 'retired' : 'active' } : null
  }
  if (keys && typeof keys === 'object' && Object.prototype.hasOwnProperty.call(keys, keyId))
    return { publicKey: (keys as Record<string, string>)[keyId], status: null }
  return null
}

/**
 * Verify a report envelope offline against public keys you supply.
 *
 * Pass keys you obtained and stored yourself (see `fetchRegistryKeys`). Verifying a report with keys
 * fetched in the same breath from the same server only shows that the server agrees with itself.
 *
 * Resolves with `valid: false` and a reason for a report that does not verify. Throws `ReportError`
 * (UNSUPPORTED) only when this runtime cannot check Ed25519 at all. This says nothing about whether the
 * report is still current: ask the registry for its status (`fetchAssessmentReport`).
 */
export async function verifyAssessmentReport(
  envelope: unknown,
  options: { publicKeys: PublicKeys },
): Promise<ReportVerification> {
  const e = envelope as Partial<AssessmentEnvelope> | null
  const report = e && typeof e === 'object' ? e.report : undefined
  const signature = e && typeof e === 'object' ? e.signature : undefined
  const reportId =
    report && typeof report === 'object' && typeof report.reportId === 'string' ? report.reportId : null
  const keyId =
    signature && typeof signature === 'object' && typeof signature.keyId === 'string' ? signature.keyId : null
  const result = (reason: ReportVerificationReason, keyStatus: ReportVerification['keyStatus'] = null) => ({
    valid: reason === 'ok',
    reason,
    reportId,
    keyId,
    keyStatus,
    meaning: SIGNATURE_MEANING,
  })
  if (
    !report ||
    typeof report !== 'object' ||
    Array.isArray(report) ||
    !signature ||
    typeof signature !== 'object'
  )
    return result('malformed')
  if (keyId === null || !reportId) return result('malformed')
  if (signature.alg !== 'Ed25519') return result('unsupported_algorithm')
  // The key named beside the signature must be the one the signed body names.
  if (report.keyId !== keyId) return result('key_mismatch')
  const key = findKey(options?.publicKeys, keyId)
  if (!key) return result('unknown_key')
  const publicKey = fromBase64(key.publicKey, 32)
  const sig = fromBase64(signature.value, 64)
  if (!publicKey || !sig) return result('malformed', key.status)
  let canonical: string
  try {
    canonical = canonicalJson(report)
  } catch {
    return result('malformed', key.status)
  }
  const ok = await verifyEd25519(publicKey, new TextEncoder().encode(canonical), sig)
  return result(ok ? 'ok' : 'bad_signature', key.status)
}

// ---- Artifact hashes -----------------------------------------------------------------------------------

/** SHA-256 of a file (by path, Node only, read as a stream) or of bytes, as lower-case hex. */
export async function sha256Hex(source: string | Uint8Array | ArrayBuffer): Promise<string> {
  if (typeof source === 'string') {
    const [fs, crypto] = await Promise.all([nodeModule('fs'), nodeModule('crypto')])
    if (!fs?.createReadStream || !crypto?.createHash)
      throw new ReportError('Hashing a file by path needs Node. Pass the bytes instead.', 'UNSUPPORTED')
    const hash = crypto.createHash('sha256')
    await new Promise<void>((resolve, reject) => {
      fs.createReadStream(source)
        .on('data', (chunk: Uint8Array) => hash.update(chunk))
        .on('error', (error: { code?: string }) =>
          reject(new ReportError(`The file could not be read (${error?.code ?? 'error'}).`, 'INVALID_INPUT')),
        )
        .on('end', () => resolve())
    })
    return hash.digest('hex')
  }
  if (!(source instanceof Uint8Array) && !(source instanceof ArrayBuffer))
    throw new ReportError('Pass a file path, a Uint8Array or an ArrayBuffer.', 'INVALID_INPUT')
  const web = subtle()
  if (web) return toHex(new Uint8Array(await web.digest('SHA-256', source)))
  const crypto = await nodeModule('crypto')
  if (crypto?.createHash)
    return crypto
      .createHash('sha256')
      .update(source instanceof Uint8Array ? source : new Uint8Array(source))
      .digest('hex')
  throw new ReportError('This runtime has no SHA-256 implementation.', 'UNSUPPORTED')
}

/**
 * Whether a file or bytes have the SHA-256 a report lists for them. The comparison is exact; `expectedSha256`
 * is 64 hexadecimal characters in either case. The file never leaves this machine.
 */
export async function verifyArtifactHash(
  source: string | Uint8Array | ArrayBuffer,
  expectedSha256: string,
): Promise<boolean> {
  if (typeof expectedSha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(expectedSha256))
    throw new ReportError('expectedSha256 must be 64 hexadecimal characters.', 'INVALID_INPUT')
  return (await sha256Hex(source)) === expectedSha256.toLowerCase()
}

// ---- Fetching ------------------------------------------------------------------------------------------

export interface ReportFetchOptions {
  /** Defaults to the AA_BASE_URL environment variable, then the hosted service. */
  baseUrl?: string
  /** A replacement for the global `fetch`, for tests or a runtime without one. */
  fetch?: (url: string, init: any) => Promise<any>
  /** Default 10 000. */
  timeoutMs?: number
}

const LOOPBACK = /^(localhost|.+\.localhost|127(\.\d{1,3}){3}|\[::1\])$/i

function apiBase(raw: unknown): string {
  const config = (message: string) => new ReportError(message, 'CONFIG')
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

async function get(path: string, options: ReportFetchOptions): Promise<Record<string, unknown>> {
  const env = (globalThis as any).process?.env?.AA_BASE_URL as string | undefined
  const base = apiBase(options.baseUrl === undefined ? env || DEFAULT_BASE_URL : options.baseUrl)
  const doFetch = options.fetch ?? (globalThis as any).fetch
  if (typeof doFetch !== 'function')
    throw new ReportError('This runtime has no fetch. Pass one in options.', 'CONFIG')
  const timeoutMs = options.timeoutMs ?? 10_000
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new ReportError('timeoutMs must be positive.', 'CONFIG')
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new ReportError(`No answer within ${timeoutMs} ms.`, 'TIMEOUT'))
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
      throw new ReportError(
        'The server answered with a redirect, which is not followed. Check baseUrl.',
        'REDIRECT',
        response.status,
      )
    if (Number(response.headers?.get?.('content-length')) > MAX_BODY_BYTES)
      throw new ReportError('The answer is larger than this SDK reads.', 'INVALID_RESPONSE', response.status)
    const parsed: unknown = await Promise.race([response.json().catch(() => undefined), expired])
    const object = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    if (!response.ok) {
      const error =
        (object ? (parsed as { error?: { code?: unknown; message?: unknown } }).error : undefined) ?? {}
      throw new ReportError(
        typeof error.message === 'string' && error.message
          ? error.message.slice(0, 500)
          : `HTTP ${response.status}`,
        typeof error.code === 'string' && error.code ? error.code : 'HTTP_ERROR',
        response.status,
      )
    }
    if (!object)
      throw new ReportError(
        `The server answered ${response.status} without a readable JSON body.`,
        'INVALID_RESPONSE',
        response.status,
      )
    return parsed as Record<string, unknown>
  } catch (e) {
    if (e instanceof ReportError) throw e
    const failure = e as { name?: unknown; message?: unknown } | null
    if (controller.signal.aborted || failure?.name === 'AbortError')
      throw new ReportError(`No answer within ${timeoutMs} ms.`, 'TIMEOUT')
    throw new ReportError(String(failure?.message ?? e).slice(0, 500), 'NETWORK')
  } finally {
    clearTimeout(timer)
  }
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0

/**
 * Fetch a report envelope and its current status from the registry. Fetching proves nothing by itself:
 * pass the result to `verifyAssessmentReport` with keys you already trust, and read `status.state`.
 */
export async function fetchAssessmentReport(
  id: string,
  options: ReportFetchOptions = {},
): Promise<FetchedAssessmentReport> {
  if (typeof id !== 'string' || !/^ar_[a-z0-9]{8,40}$/.test(id))
    throw new ReportError('That is not an assessment report id.', 'INVALID_INPUT')
  const body = (await get(`/registry/reports/${id}`, options)) as Partial<FetchedAssessmentReport>
  const { report, signature, status } = body
  if (
    !report ||
    typeof report !== 'object' ||
    !signature ||
    typeof signature !== 'object' ||
    !isText(signature.keyId) ||
    !isText(signature.value) ||
    !status ||
    typeof status !== 'object' ||
    !['current', 'superseded', 'revoked'].includes(status.state)
  )
    throw new ReportError('The server’s answer is not an assessment report.', 'INVALID_RESPONSE', 200)
  // A different report than the one asked for is not an answer to the question.
  if (report.reportId !== id)
    throw new ReportError('The server returned a different report.', 'INVALID_RESPONSE', 200)
  return { report, signature, status }
}

/**
 * Fetch the registry's published signing keys. Store them: a key you fetched earlier, or obtained through
 * another channel, is what makes later verification independent of the server that hands out reports.
 */
export async function fetchRegistryKeys(options: ReportFetchOptions = {}): Promise<RegistryKeys> {
  const body = (await get('/registry/keys', options)) as Partial<RegistryKeys>
  if (!Array.isArray(body.keys) || !body.keys.every((k) => k && isText(k.keyId) && isText(k.publicKey)))
    throw new ReportError('The server’s answer is not a key list.', 'INVALID_RESPONSE', 200)
  return {
    algorithm: typeof body.algorithm === 'string' ? body.algorithm : 'ed25519',
    keyId: isText(body.keyId) ? body.keyId : null,
    publicKey: isText(body.publicKey) ? body.publicKey : null,
    keys: body.keys,
  }
}
