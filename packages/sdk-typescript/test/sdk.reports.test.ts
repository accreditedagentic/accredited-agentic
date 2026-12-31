// Assessment report verification: canonical bytes, Ed25519 verdicts and tamper detection against the
// shared vectors the server code generates (tests/assessment/vectors), artifact hashes, and fetching
// against a fake fetch. No server and no emulator.
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ReportError,
  SIGNATURE_MEANING,
  canonicalJson,
  fetchAssessmentReport,
  fetchRegistryKeys,
  sha256Hex,
  verifyArtifactHash,
  verifyAssessmentReport,
  verifyEd25519,
  type AssessmentEnvelope,
} from '../src/reports'

const here = dirname(fileURLToPath(import.meta.url))
const vectors = JSON.parse(
  readFileSync(join(here, '../../../tests/assessment/vectors/assessment-vectors.json'), 'utf8'),
) as {
  canonical: { name: string; json: string; canonical: string; sha256: string }[]
  numbers: { json: string; canonical: string }[]
  ed25519: { name: string; publicKey: string; message: string; signature: string; valid: boolean }[]
  reports: {
    keyId: string
    publicKeys: Record<string, string>
    signed: { name: string; envelope: AssessmentEnvelope; canonical: string; canonicalSha256: string }[]
  }
}
const bytes = (b64: string) => Uint8Array.from(Buffer.from(b64, 'base64'))
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))
const { publicKeys, keyId } = vectors.reports
const [first, second] = vectors.reports.signed
const OTHER_KEY = Buffer.alloc(32, 7).toString('base64')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('canonical JSON', () => {
  it('produces the server’s bytes for every shared vector', () => {
    expect(vectors.canonical.length).toBeGreaterThan(10)
    for (const c of vectors.canonical) {
      const out = canonicalJson(JSON.parse(c.json))
      expect(out, c.name).toBe(c.canonical)
      expect(createHash('sha256').update(out).digest('hex'), c.name).toBe(c.sha256)
    }
  })

  it('writes every shared number as the server does', () => {
    expect(vectors.numbers.length).toBeGreaterThanOrEqual(400)
    for (const n of vectors.numbers) expect(canonicalJson(JSON.parse(n.json))).toBe(n.canonical)
  })

  it('reproduces the canonical text of the signed reports', () => {
    for (const s of vectors.reports.signed) expect(canonicalJson(s.envelope.report)).toBe(s.canonical)
  })

  it('does not depend on key order and refuses what cannot be written one way', () => {
    expect(canonicalJson({ b: 1, a: [true, null, 'x'] })).toBe('{"a":[true,null,"x"],"b":1}')
    expect(canonicalJson(Object.assign(Object.create(null), { z: 1, y: 2 }))).toBe('{"y":2,"z":1}')
    for (const bad of [
      NaN,
      Infinity,
      undefined,
      () => 1,
      10n,
      new Date(0),
      new Map(),
      { a: undefined },
      [Symbol('x')],
    ])
      expect(() => canonicalJson(bad)).toThrow(TypeError)
  })
})

describe('Ed25519 verification', () => {
  it('agrees with every shared signature vector, RFC 8032 included', async () => {
    expect(vectors.ed25519.filter((v) => v.name.startsWith('RFC 8032'))).toHaveLength(3)
    for (const v of vectors.ed25519)
      expect(await verifyEd25519(bytes(v.publicKey), bytes(v.message), bytes(v.signature)), v.name).toBe(
        v.valid,
      )
  })

  it('gives the same verdicts through Node’s crypto when WebCrypto has no Ed25519', async () => {
    vi.stubGlobal('crypto', {
      subtle: {
        importKey: async () => {
          throw new Error('NotSupportedError')
        },
      },
    })
    for (const v of vectors.ed25519)
      expect(await verifyEd25519(bytes(v.publicKey), bytes(v.message), bytes(v.signature)), v.name).toBe(
        v.valid,
      )
    vi.stubGlobal('crypto', undefined)
    const ok = vectors.ed25519[0]!
    expect(await verifyEd25519(bytes(ok.publicKey), bytes(ok.message), bytes(ok.signature))).toBe(true)
  })

  it('refuses a key or a signature of the wrong length', async () => {
    const ok = vectors.ed25519[0]!
    expect(await verifyEd25519(bytes(ok.publicKey).subarray(1), bytes(ok.message), bytes(ok.signature))).toBe(
      false,
    )
    expect(await verifyEd25519(bytes(ok.publicKey), bytes(ok.message), new Uint8Array(65))).toBe(false)
  })
})

/** Every leaf of the report, as a path and a function that changes it. */
function leaves(value: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (Array.isArray(value)) return value.flatMap((v, i) => leaves(v, [...path, i]))
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([k, v]) => leaves(v, [...path, k]))
  return [path]
}
function tamper(report: any, path: (string | number)[]) {
  let at = report
  for (const key of path.slice(0, -1)) at = at[key]
  const last = path[path.length - 1]!
  const v = at[last]
  at[last] =
    typeof v === 'string' ? `${v}x` : typeof v === 'number' ? v + 1 : typeof v === 'boolean' ? !v : 'not null'
}

describe('verifyAssessmentReport', () => {
  it('accepts the signed reports with the published key, in every form keys can be given', async () => {
    for (const s of vectors.reports.signed) {
      const result = await verifyAssessmentReport(s.envelope, { publicKeys })
      expect(result, s.name).toEqual({
        valid: true,
        reason: 'ok',
        reportId: s.envelope.report.reportId,
        keyId,
        keyStatus: null,
        meaning: SIGNATURE_MEANING,
      })
    }
    const key = { keyId, publicKey: publicKeys[keyId]! }
    expect((await verifyAssessmentReport(first!.envelope, { publicKeys: [key] })).keyStatus).toBe('active')
    const retired = { keys: [{ ...key, status: 'retired' as const }] }
    expect(await verifyAssessmentReport(first!.envelope, { publicKeys: retired })).toMatchObject({
      valid: true,
      keyStatus: 'retired',
    })
  })

  it('says what a valid signature does not mean', () => {
    expect(SIGNATURE_MEANING).toContain('does not show that the model is safe')
  })

  it('detects a change to any field of the report', async () => {
    for (const s of vectors.reports.signed) {
      const paths = leaves(s.envelope.report)
      expect(paths.length).toBeGreaterThan(60)
      for (const path of paths) {
        const changed = clone(s.envelope)
        tamper(changed.report, path)
        const result = await verifyAssessmentReport(changed, { publicKeys })
        expect(result.valid, path.join('.')).toBe(false)
        // Changing the key id inside the body is caught before the signature is even looked at.
        expect(result.reason, path.join('.')).toBe(
          path.join('.') === 'keyId' ? 'key_mismatch' : 'bad_signature',
        )
      }
    }
  })

  it('detects added, removed and reordered content', async () => {
    const added = clone(first!.envelope)
    added.report.note = 'guaranteed safe'
    expect((await verifyAssessmentReport(added, { publicKeys })).reason).toBe('bad_signature')
    const removed = clone(first!.envelope)
    delete removed.report.limitations
    expect((await verifyAssessmentReport(removed, { publicKeys })).reason).toBe('bad_signature')
    const emptied = clone(first!.envelope)
    emptied.report.limitations = []
    expect((await verifyAssessmentReport(emptied, { publicKeys })).reason).toBe('bad_signature')
    const reordered = clone(first!.envelope)
    ;(reordered.report.limitations as string[]).reverse()
    expect((await verifyAssessmentReport(reordered, { publicKeys })).reason).toBe('bad_signature')
    // Key order in the object is not content: the canonical form is the same.
    const shuffled = clone(first!.envelope)
    shuffled.report = Object.fromEntries(Object.entries(shuffled.report).reverse()) as typeof shuffled.report
    expect((await verifyAssessmentReport(shuffled, { publicKeys })).valid).toBe(true)
  })

  it('refuses a signature from one report on another, and a changed signature', async () => {
    const swapped = { report: first!.envelope.report, signature: second!.envelope.signature }
    expect((await verifyAssessmentReport(swapped, { publicKeys })).reason).toBe('bad_signature')
    const flipped = clone(first!.envelope)
    const raw = Buffer.from(flipped.signature.value, 'base64')
    raw[10]! ^= 1
    flipped.signature.value = raw.toString('base64')
    expect((await verifyAssessmentReport(flipped, { publicKeys })).reason).toBe('bad_signature')
  })

  it('refuses the wrong key, an unknown key and a key the report does not name', async () => {
    expect(
      (await verifyAssessmentReport(first!.envelope, { publicKeys: { [keyId]: OTHER_KEY } })).reason,
    ).toBe('bad_signature')
    expect((await verifyAssessmentReport(first!.envelope, { publicKeys: {} })).reason).toBe('unknown_key')
    expect((await verifyAssessmentReport(first!.envelope, { publicKeys: [] })).reason).toBe('unknown_key')
    expect(
      (await verifyAssessmentReport(first!.envelope, { publicKeys: { other: publicKeys[keyId]! } })).reason,
    ).toBe('unknown_key')
    // An attacker's own key, named only beside the signature, is not the key the signed body names.
    const renamed = clone(first!.envelope)
    renamed.signature.keyId = 'attacker'
    expect(
      await verifyAssessmentReport(renamed, { publicKeys: { ...publicKeys, attacker: OTHER_KEY } }),
    ).toMatchObject({ valid: false, reason: 'key_mismatch' })
    // "__proto__" and friends are not keys anyone supplied.
    const proto = clone(first!.envelope)
    proto.signature.keyId = 'constructor'
    proto.report.keyId = 'constructor'
    expect((await verifyAssessmentReport(proto, { publicKeys })).reason).toBe('unknown_key')
  })

  it('reports a malformed envelope as malformed, never as valid', async () => {
    const e = first!.envelope
    const cases: [unknown, string][] = [
      [null, 'malformed'],
      ['text', 'malformed'],
      [{}, 'malformed'],
      [{ report: e.report }, 'malformed'],
      [{ report: [e.report], signature: e.signature }, 'malformed'],
      [{ report: { ...e.report, reportId: undefined }, signature: e.signature }, 'malformed'],
      [{ report: e.report, signature: { ...e.signature, keyId: 7 } }, 'malformed'],
      [{ report: e.report, signature: { ...e.signature, alg: 'RS256' } }, 'unsupported_algorithm'],
      [{ report: e.report, signature: { ...e.signature, alg: 'none' } }, 'unsupported_algorithm'],
      [{ report: e.report, signature: { ...e.signature, value: 'AAAA' } }, 'malformed'],
      [{ report: e.report, signature: { ...e.signature, value: '!!!!' } }, 'malformed'],
      [{ report: e.report, signature: { ...e.signature, value: 12 } }, 'malformed'],
      [{ report: { ...e.report, extra: NaN }, signature: e.signature }, 'malformed'],
    ]
    for (const [envelope, reason] of cases) {
      const result = await verifyAssessmentReport(envelope, { publicKeys })
      expect(result.valid).toBe(false)
      expect(result.reason).toBe(reason)
    }
    expect((await verifyAssessmentReport(e, { publicKeys: { [keyId]: 'short' } })).reason).toBe('malformed')
    expect((await verifyAssessmentReport(e, { publicKeys: { [keyId]: 'AAAA' } })).reason).toBe('malformed')
  })

  it('throws, and does not answer, when the runtime cannot check Ed25519 at all', async () => {
    const ok = vectors.ed25519[0]!
    vi.stubGlobal('crypto', undefined)
    vi.stubGlobal('process', { versions: {}, env: {} })
    let caught: unknown
    try {
      await verifyEd25519(bytes(ok.publicKey), bytes(ok.message), bytes(ok.signature))
    } catch (e) {
      caught = e
    } finally {
      vi.unstubAllGlobals()
    }
    expect(caught).toBeInstanceOf(ReportError)
    expect((caught as ReportError).code).toBe('UNSUPPORTED')
  })
})

describe('artifact hashes', () => {
  const abc = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  const data = new TextEncoder().encode('abc')

  it('checks bytes and files against the expected SHA-256', async () => {
    expect(await sha256Hex(data)).toBe(abc)
    expect(await verifyArtifactHash(data, abc)).toBe(true)
    expect(await verifyArtifactHash(data.buffer.slice(0), abc.toUpperCase())).toBe(true)
    expect(await verifyArtifactHash(new TextEncoder().encode('abd'), abc)).toBe(false)
    const dir = mkdtempSync(join(tmpdir(), 'aa-sdk-hash-'))
    try {
      const file = join(dir, 'model.gguf')
      const big = Buffer.alloc(3 * 1024 * 1024 + 17, 0x5a)
      writeFileSync(file, big)
      const expected = createHash('sha256').update(big).digest('hex')
      expect(await verifyArtifactHash(file, expected)).toBe(true)
      expect(await verifyArtifactHash(file, abc)).toBe(false)
      await expect(verifyArtifactHash(join(dir, 'missing.gguf'), abc)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('hashes bytes without WebCrypto, and matches the digests listed in a signed report', async () => {
    vi.stubGlobal('crypto', undefined)
    expect(await sha256Hex(data)).toBe(abc)
    expect(await sha256Hex(data.buffer.slice(0))).toBe(abc)
    vi.unstubAllGlobals()
    const listed = (first!.envelope.report.artifacts as { files: { sha256: string }[] }).files[0]!
    expect(await verifyArtifactHash(Buffer.alloc(120), listed.sha256)).toBe(false)
  })

  it('refuses an expected value that is not a SHA-256, and input that is not bytes', async () => {
    for (const bad of ['', 'abc', abc.slice(1), `${abc}0`, `sha256:${abc}`, 'z'.repeat(64), 5 as never])
      await expect(verifyArtifactHash(data, bad)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(sha256Hex(12 as never)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('says so where a file cannot be read by path or nothing can hash', async () => {
    vi.stubGlobal('process', { versions: {}, env: {} })
    let byPath: unknown
    try {
      await sha256Hex('/some/file')
    } catch (e) {
      byPath = e
    }
    vi.stubGlobal('crypto', undefined)
    let noHash: unknown
    try {
      await sha256Hex(data)
    } catch (e) {
      noHash = e
    } finally {
      vi.unstubAllGlobals()
    }
    expect((byPath as ReportError).code).toBe('UNSUPPORTED')
    expect((noHash as ReportError).code).toBe('UNSUPPORTED')
  })
})

type Answer = { status: number; body?: unknown; raw?: string; headers?: Record<string, string> } | Error
function server(answer: Answer | ((url: string) => Answer)) {
  const calls: { url: string; init: any }[] = []
  const fetch = async (url: string, init: any) => {
    calls.push({ url, init })
    const a = typeof answer === 'function' ? answer(url) : answer
    if (a instanceof Error) throw a
    return new Response(a.raw ?? JSON.stringify(a.body ?? {}), { status: a.status, headers: a.headers })
  }
  return { calls, fetch }
}
const status = {
  state: 'current',
  supersededBy: null,
  revokedAt: null,
  revocationReason: null,
  advisoryId: null,
  checkedAt: '2026-12-21T00:00:00.000Z',
}
const BASE = 'https://registry.example.test'

describe('fetching', () => {
  it('fetches a report with its status, sending no credentials and following no redirects', async () => {
    const id = first!.envelope.report.reportId
    const s = server({ status: 200, body: { ...first!.envelope, status } })
    const got = await fetchAssessmentReport(id, { baseUrl: BASE, fetch: s.fetch })
    expect(s.calls[0]!.url).toBe(`${BASE}/api/v1/registry/reports/${id}`)
    expect(s.calls[0]!.init).toMatchObject({ method: 'GET', redirect: 'manual' })
    expect(Object.keys(s.calls[0]!.init.headers).map((h) => h.toLowerCase())).toEqual(['accept'])
    expect(got.status.state).toBe('current')
    // Fetched is not verified: that is a separate step with keys held independently.
    expect((await verifyAssessmentReport(got, { publicKeys })).valid).toBe(true)
  })

  it('shows a revoked or superseded status beside a signature that still verifies', async () => {
    const id = first!.envelope.report.reportId
    const revoked = {
      ...status,
      state: 'revoked',
      revokedAt: '2026-12-22T00:00:00.000Z',
      revocationReason: 'Recalled.',
    }
    const got = await fetchAssessmentReport(id, {
      baseUrl: `${BASE}/api/v1/`,
      fetch: server({ status: 200, body: { ...first!.envelope, status: revoked } }).fetch,
    })
    expect(got.status).toMatchObject({ state: 'revoked', revocationReason: 'Recalled.' })
    expect((await verifyAssessmentReport(got, { publicKeys })).valid).toBe(true)
  })

  it('refuses an answer that is not the report asked for', async () => {
    const id = first!.envelope.report.reportId
    const bodies: unknown[] = [
      { ...second!.envelope, status },
      { report: first!.envelope.report, status },
      { ...first!.envelope },
      { ...first!.envelope, status: { ...status, state: 'fine' } },
      { report: 'x', signature: first!.envelope.signature, status },
      { report: first!.envelope.report, signature: { keyId: '', value: '' }, status },
    ]
    for (const body of bodies)
      await expect(
        fetchAssessmentReport(id, { baseUrl: BASE, fetch: server({ status: 200, body }).fetch }),
      ).rejects.toMatchObject({ name: 'ReportError', code: 'INVALID_RESPONSE' })
    for (const raw of ['[1]', 'null', '<html>'])
      await expect(
        fetchAssessmentReport(id, { baseUrl: BASE, fetch: server({ status: 200, raw }).fetch }),
      ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('refuses an id that is not a report id before sending anything', async () => {
    const s = server({ status: 200, body: {} })
    for (const bad of ['', 'ar_', '../keys', 'ar_ABC12345', 'ar_12345678/../../x', 42 as never])
      await expect(fetchAssessmentReport(bad, { baseUrl: BASE, fetch: s.fetch })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    expect(s.calls).toHaveLength(0)
  })

  it('turns server errors, redirects, failures and timeouts into ReportError', async () => {
    const id = first!.envelope.report.reportId
    const ask = (answer: Answer, extra = {}) =>
      fetchAssessmentReport(id, { baseUrl: BASE, fetch: server(answer).fetch, ...extra })
    await expect(
      ask({ status: 404, body: { error: { code: 'NOT_FOUND', message: 'No such assessment report.' } } }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404, message: 'No such assessment report.' })
    await expect(ask({ status: 503, raw: 'down' })).rejects.toMatchObject({ code: 'HTTP_ERROR', status: 503 })
    await expect(
      ask({ status: 302, headers: { location: 'https://elsewhere.example.test' } }),
    ).rejects.toMatchObject({
      code: 'REDIRECT',
    })
    await expect(ask(new Error('socket hang up'))).rejects.toMatchObject({ code: 'NETWORK' })
    await expect(
      ask({ status: 200, body: {}, headers: { 'content-length': '99999999' } }),
    ).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    })
    const never = () => new Promise<never>(() => undefined)
    await expect(
      fetchAssessmentReport(id, { baseUrl: BASE, fetch: never, timeoutMs: 20 }),
    ).rejects.toMatchObject({
      code: 'TIMEOUT',
    })
    const aborted = async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    }
    await expect(fetchAssessmentReport(id, { baseUrl: BASE, fetch: aborted })).rejects.toMatchObject({
      code: 'TIMEOUT',
    })
  })

  it('checks the address and the options', async () => {
    const id = first!.envelope.report.reportId
    const s = server({ status: 200, body: { ...first!.envelope, status } })
    for (const baseUrl of [
      'http://registry.example.test',
      'ftp://registry.example.test',
      'not a url',
      'https://user:pw@registry.example.test',
      'https://registry.example.test/?x=1',
      'https://registry.example.test/#x',
      7 as never,
    ])
      await expect(fetchAssessmentReport(id, { baseUrl, fetch: s.fetch })).rejects.toMatchObject({
        code: 'CONFIG',
      })
    await expect(
      fetchAssessmentReport(id, { baseUrl: BASE, fetch: s.fetch, timeoutMs: 0 }),
    ).rejects.toMatchObject({
      code: 'CONFIG',
    })
    expect(s.calls).toHaveLength(0)
    await fetchAssessmentReport(id, { baseUrl: 'http://127.0.0.1:5001', fetch: s.fetch })
    expect(s.calls[0]!.url).toBe(`http://127.0.0.1:5001/api/v1/registry/reports/${id}`)
  })

  it('uses AA_BASE_URL, then the hosted service, and the global fetch', async () => {
    const id = first!.envelope.report.reportId
    const s = server({ status: 200, body: { ...first!.envelope, status } })
    vi.stubGlobal('fetch', s.fetch)
    vi.stubEnv('AA_BASE_URL', 'https://env.example.test')
    await fetchAssessmentReport(id)
    vi.stubEnv('AA_BASE_URL', '')
    await fetchAssessmentReport(id)
    expect(s.calls.map((c) => new URL(c.url).origin)).toEqual([
      'https://env.example.test',
      'https://accreditedagentic.web.app',
    ])
    vi.stubGlobal('fetch', undefined)
    await expect(fetchAssessmentReport(id)).rejects.toMatchObject({ code: 'CONFIG' })
  })

  it('fetches the key list and refuses anything that is not one', async () => {
    const keys = [{ keyId, publicKey: publicKeys[keyId]!, algorithm: 'Ed25519', status: 'active' }]
    const s = server({
      status: 200,
      body: { algorithm: 'ed25519', keyId, publicKey: publicKeys[keyId], keys },
    })
    const got = await fetchRegistryKeys({ baseUrl: BASE, fetch: s.fetch })
    expect(s.calls[0]!.url).toBe(`${BASE}/api/v1/registry/keys`)
    expect(got).toEqual({ algorithm: 'ed25519', keyId, publicKey: publicKeys[keyId], keys })
    expect((await verifyAssessmentReport(first!.envelope, { publicKeys: got })).valid).toBe(true)
    const bare = await fetchRegistryKeys({
      baseUrl: BASE,
      fetch: server({ status: 200, body: { keys } }).fetch,
    })
    expect(bare).toMatchObject({ algorithm: 'ed25519', keyId: null, publicKey: null })
    for (const body of [
      {},
      { keys: 'x' },
      { keys: [{ keyId }] },
      { keys: [null] },
      { keys: [{ keyId: '', publicKey: 'x' }] },
    ])
      await expect(
        fetchRegistryKeys({ baseUrl: BASE, fetch: server({ status: 200, body }).fetch }),
      ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    await expect(
      fetchRegistryKeys({
        baseUrl: BASE,
        fetch: server({
          status: 503,
          body: { error: { code: 'NOT_CONFIGURED', message: 'Not configured.' } },
        }).fetch,
      }),
    ).rejects.toMatchObject({ code: 'NOT_CONFIGURED', status: 503 })
  })
})
