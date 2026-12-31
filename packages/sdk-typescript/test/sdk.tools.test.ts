// Tool Registry helpers: offline verification of a signed tool assessment against the shared vector
// (tests/tools/vectors, also checked by the Python SDK), the capability policy, combinations, and the
// registry calls against a fake fetch. No server and no emulator. That the SDK's copies of the taxonomy
// match the scanner is checked in packages/toolscan/test/sdk-sync.test.ts.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TOOL_CAPABILITIES,
  ToolRegistryError,
  evaluateToolPolicy,
  fetchToolAssessment,
  fetchToolRegistryKeys,
  lookupToolAssessments,
  riskyToolCombinations,
  verifyToolAssessment,
  type ToolAssessment,
  type ToolCapabilityState,
} from '../src/tools'

const here = dirname(fileURLToPath(import.meta.url))
const vectors = JSON.parse(
  readFileSync(join(here, '../../../tests/tools/vectors/tool-assessment-vectors.json'), 'utf8'),
) as {
  keyId: string
  publicKeys: Record<string, string>
  sha256: string
  assessment: ToolAssessment
}
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))
const { publicKeys, keyId, sha256 } = vectors
const envelope = vectors.assessment.envelope!
const OTHER_KEY = Buffer.alloc(32, 7).toString('base64')
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64')

/** The vector assessment with chosen capability states; everything not named is `absent_in_scope`. */
function assessmentWith(states: Record<string, ToolCapabilityState>, patch: Partial<ToolAssessment> = {}) {
  const a = clone(vectors.assessment)
  a.record.analysis.capabilities = TOOL_CAPABILITIES.map((capability) => ({
    capability,
    state: states[capability] ?? 'absent_in_scope',
  }))
  return { ...a, ...patch }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('verifyToolAssessment', () => {
  it('accepts the shared vector', async () => {
    const result = await verifyToolAssessment(envelope, publicKeys, { expectSha256: sha256.toUpperCase() })
    expect(result).toMatchObject({ valid: true, reason: 'ok', keyId, subject: { sha256 } })
    expect(result.record?.id).toBe(vectors.assessment.id)
  })

  it('rejects a changed payload, a changed signature and a signature by another key', async () => {
    const statement = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8'))
    statement.predicate.analysis.capabilities[0].state = 'absent_in_scope'
    const edited = { ...envelope, payload: b64(statement) }
    expect(await verifyToolAssessment(edited, publicKeys)).toMatchObject({
      valid: false,
      reason: 'bad_signature',
      record: null,
    })

    const sig = Buffer.from(envelope.signatures[0]!.sig, 'base64')
    sig[0] = sig[0]! ^ 1
    const resigned = { ...envelope, signatures: [{ keyid: keyId, sig: sig.toString('base64') }] }
    expect((await verifyToolAssessment(resigned, publicKeys)).reason).toBe('bad_signature')

    expect((await verifyToolAssessment(envelope, { [keyId]: OTHER_KEY })).reason).toBe('bad_signature')
  })

  it('says unknown_key when no signature names a key you hold, and never trusts a key in the envelope', async () => {
    expect((await verifyToolAssessment(envelope, {})).reason).toBe('unknown_key')
    expect((await verifyToolAssessment(envelope, { 'another-key': publicKeys[keyId]! })).reason).toBe(
      'unknown_key',
    )
    const smuggled = { ...envelope, publicKeys, keys: publicKeys }
    expect((await verifyToolAssessment(smuggled, {})).reason).toBe('unknown_key')
    // Names inherited from Object.prototype are not keys.
    const proto = { ...envelope, signatures: [{ keyid: 'constructor', sig: envelope.signatures[0]!.sig }] }
    expect((await verifyToolAssessment(proto, {})).reason).toBe('unknown_key')
  })

  it('requires the file hash you expect', async () => {
    expect((await verifyToolAssessment(envelope, publicKeys, { expectSha256: 'c'.repeat(64) })).reason).toBe(
      'digest_mismatch',
    )
  })

  it('reports the shape problems it can tell apart', async () => {
    for (const bad of [null, 'text', [], {}, { ...envelope, payload: '' }, { ...envelope, signatures: 'x' }])
      expect((await verifyToolAssessment(bad, publicKeys)).reason).toBe('malformed')
    expect((await verifyToolAssessment({ ...envelope, payload: '!!!!' }, publicKeys)).reason).toBe(
      'malformed',
    )
    expect((await verifyToolAssessment({ ...envelope, payloadType: 'text/plain' }, publicKeys)).reason).toBe(
      'wrong_payload_type',
    )
    const junk = { ...envelope, signatures: [null, { keyid: 1 }, { keyid: keyId, sig: '***' }] }
    expect((await verifyToolAssessment(junk, publicKeys)).reason).toBe('bad_signature')
    expect((await verifyToolAssessment(envelope, { [keyId]: 'not base64!' })).reason).toBe('bad_signature')
  })

  it('refuses a correctly signed statement that is not a tool assessment', async () => {
    const { createPrivateKey, createPublicKey, sign } = await import('node:crypto')
    const privateKey = createPrivateKey({
      key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 3)]),
      format: 'der',
      type: 'pkcs8',
    })
    const key = createPublicKey(privateKey)
      .export({ format: 'der', type: 'spki' })
      .subarray(12)
      .toString('base64')
    const signed = (payloadBytes: Buffer) => {
      const type = 'application/vnd.in-toto+json'
      const pae = Buffer.concat([
        Buffer.from(`DSSEv1 ${type.length} ${type} ${payloadBytes.length} `),
        payloadBytes,
      ])
      return {
        payloadType: type,
        payload: payloadBytes.toString('base64'),
        signatures: [{ keyid: 'k', sig: sign(null, pae, privateKey).toString('base64') }],
      }
    }
    const good = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8'))
    const check = async (statement: unknown) =>
      (await verifyToolAssessment(signed(Buffer.from(JSON.stringify(statement))), { k: key })).reason
    expect(await check(good)).toBe('ok')
    expect(await check({ ...good, predicateType: 'https://slsa.dev/provenance/v1' })).toBe(
      'wrong_statement_type',
    )
    expect(await check({ ...good, _type: 'something else' })).toBe('wrong_statement_type')
    expect(await check({ ...good, predicate: null })).toBe('wrong_statement_type')
    expect(await check({ ...good, subject: [] })).toBe('malformed')
    expect(await check({ ...good, subject: [{ name: 'x', digest: { sha256: 'short' } }] })).toBe('malformed')
    expect((await verifyToolAssessment(signed(Buffer.from('not json')), { k: key })).reason).toBe('malformed')
    expect((await verifyToolAssessment(signed(Buffer.from([0xff, 0xfe])), { k: key })).reason).toBe(
      'malformed',
    )
  })

  it('throws UNSUPPORTED, not "invalid", when the runtime has no Ed25519', async () => {
    vi.stubGlobal('crypto', undefined)
    vi.stubGlobal('process', { versions: {}, env: {} })
    await expect(verifyToolAssessment(envelope, publicKeys)).rejects.toMatchObject({
      name: 'ToolRegistryError',
      code: 'UNSUPPORTED',
    })
  })
})

describe('evaluateToolPolicy', () => {
  const now = new Date('2026-12-10T00:00:00.000Z')

  it('allows when nothing listed was found, and says what allow does not mean', () => {
    const d = evaluateToolPolicy(assessmentWith({ ACCESS_NETWORK: 'present' }), {
      deny: ['EXECUTE_COMMANDS'],
    })
    expect(d.outcome).toBe('allow')
    expect(d.reasons).toEqual([])
    expect(d.note).toMatch(/does not mean the tool is safe/)
  })

  it('denies a found capability, asks for approval for another, and deny wins', () => {
    const a = assessmentWith({ EXECUTE_COMMANDS: 'present', DELETE_DATA: 'conditional' })
    expect(evaluateToolPolicy(a, { requireApproval: ['DELETE_DATA'] })).toMatchObject({
      outcome: 'approval',
      reasons: [{ code: 'approval_capability', capability: 'DELETE_DATA', outcome: 'approval' }],
    })
    const both = evaluateToolPolicy(a, {
      deny: ['EXECUTE_COMMANDS'],
      requireApproval: ['DELETE_DATA', 'EXECUTE_COMMANDS'],
    })
    expect(both.outcome).toBe('deny')
    expect(both.reasons.map((r) => r.code)).toEqual(['denied_capability', 'approval_capability'])
    expect(both.reasons[1]!.message).toMatch(/behind a condition/)
  })

  it('never reads unknown or not assessed as "no"', () => {
    const a = assessmentWith({ SPEND_MONEY: 'unknown', READ_PRIVATE_DATA: 'not_assessed' })
    const policy = { deny: ['SPEND_MONEY', 'READ_PRIVATE_DATA'] }
    expect(evaluateToolPolicy(a, policy)).toMatchObject({
      outcome: 'approval',
      reasons: [{ code: 'unknown_capability' }, { code: 'unknown_capability' }],
    })
    expect(evaluateToolPolicy(a, { ...policy, onUnknown: 'present' }).outcome).toBe('deny')
    expect(evaluateToolPolicy(a, { ...policy, onUnknown: 'ignore' }).outcome).toBe('allow')
    // A capability missing from the record altogether is not assessed, not absent.
    a.record.analysis.capabilities = []
    expect(evaluateToolPolicy(a, { requireApproval: ['SPEND_MONEY'], onUnknown: 'present' })).toMatchObject({
      outcome: 'approval',
      reasons: [{ code: 'approval_capability' }],
    })
  })

  it('treats no assessment as a reason to refuse unless you say otherwise', () => {
    for (const none of [null, undefined, {} as ToolAssessment, { record: {} } as ToolAssessment])
      expect(evaluateToolPolicy(none, {})).toMatchObject({
        outcome: 'deny',
        reasons: [{ code: 'no_assessment' }],
      })
    expect(evaluateToolPolicy(null, { onMissing: 'approval' }).outcome).toBe('approval')
    expect(evaluateToolPolicy(null, { onMissing: 'allow' }).outcome).toBe('allow')
  })

  it('treats a withdrawn, stale or mismatched assessment as missing', () => {
    const clean = assessmentWith({})
    const codes = (d: { reasons: { code: string }[] }) => d.reasons.map((r) => r.code)
    const revoked = assessmentWith({}, { status: 'revoked', revocation: { reason: 'wrong finding' } })
    const d = evaluateToolPolicy(revoked, {})
    expect(d.outcome).toBe('deny')
    expect(d.reasons[0]!.message).toMatch(/wrong finding/)
    expect(codes(evaluateToolPolicy(assessmentWith({}, { status: 'revoked' }), {}))).toEqual(['revoked'])

    expect(evaluateToolPolicy(clean, { maxAgeDays: 30 }, { now }).outcome).toBe('allow')
    expect(codes(evaluateToolPolicy(clean, { maxAgeDays: 5 }, { now }))).toEqual(['stale'])
    expect(codes(evaluateToolPolicy({ ...clean, createdAt: 'when?' }, { maxAgeDays: 5 }, { now }))).toEqual([
      'stale',
    ])
    expect(evaluateToolPolicy(clean, { maxAgeDays: 100_000 }).outcome).toBe('allow')

    expect(codes(evaluateToolPolicy(clean, {}, { expectVersion: '2.0.0' }))).toEqual(['version_mismatch'])
    expect(
      evaluateToolPolicy(clean, {}, { expectVersion: '1.2.3', expectSha256: sha256.toUpperCase() }).outcome,
    ).toBe('allow')
    expect(codes(evaluateToolPolicy(clean, {}, { expectSha256: 'd'.repeat(64) }))).toEqual([
      'artifact_mismatch',
    ])
  })

  it('applies the evidence requirements', async () => {
    const a = clone(vectors.assessment)
    const verified = await verifyToolAssessment(a.envelope, publicKeys)
    const codes = (d: { reasons: { code: string }[] }) => d.reasons.map((r) => r.code)
    expect(evaluateToolPolicy(a, { requireVerified: true }, { verified }).outcome).toBe('allow')
    expect(codes(evaluateToolPolicy(a, { requireVerified: true }))).toEqual(['not_verified'])
    const failed = await verifyToolAssessment(a.envelope, {})
    const d = evaluateToolPolicy(a, { requireVerified: true }, { verified: failed })
    expect(d.reasons[0]!.message).toMatch(/unknown_key/)
    // A good check of a different assessment does not count.
    const other = { ...a, id: 'ta_ffffffffffffffffffffffff' }
    expect(codes(evaluateToolPolicy(other, { requireVerified: true }, { verified }))).toEqual([
      'not_verified',
    ])
    expect(
      codes(
        evaluateToolPolicy({ ...a, artifactSha256: 'e'.repeat(64) }, { requireVerified: true }, { verified }),
      ),
    ).toEqual(['not_verified'])

    expect(evaluateToolPolicy(a, { requireCompleteCoverage: true, minEvidenceLevel: 'L1' }).outcome).toBe(
      'allow',
    )
    a.record.analysis.coverage.complete = false
    expect(codes(evaluateToolPolicy(a, { requireCompleteCoverage: true, minEvidenceLevel: 'L2' }))).toEqual([
      'incomplete_coverage',
      'evidence_level',
    ])
    a.record.evidenceLevels = undefined as unknown as string[]
    expect(codes(evaluateToolPolicy(a, { minEvidenceLevel: 'L0' }))).toEqual(['evidence_level'])
  })

  it('has no rule that loosens: every extra rule keeps or raises the outcome', () => {
    const rank = { allow: 0, approval: 1, deny: 2 }
    const a = assessmentWith({ EXECUTE_COMMANDS: 'present', DELETE_DATA: 'unknown' }, { status: 'revoked' })
    const base = evaluateToolPolicy(a, { deny: ['EXECUTE_COMMANDS'], onMissing: 'approval' })
    for (const extra of [
      { requireApproval: ['DELETE_DATA'] },
      { requireCompleteCoverage: true },
      { minEvidenceLevel: 'L3' as const },
      { maxAgeDays: 1 },
      { requireVerified: true },
    ])
      expect(
        rank[evaluateToolPolicy(a, { deny: ['EXECUTE_COMMANDS'], onMissing: 'approval', ...extra }).outcome],
      ).toBeGreaterThanOrEqual(rank[base.outcome])
  })

  it('refuses a policy with a mistake in it instead of ignoring the mistake', () => {
    const a = assessmentWith({})
    const bad = (policy: unknown) => {
      try {
        evaluateToolPolicy(a, policy as never)
      } catch (e) {
        return (e as ToolRegistryError).code
      }
      return 'accepted'
    }
    expect(bad({ deny: ['EXECUTE_COMMAND'] })).toBe('INVALID_POLICY')
    expect(bad({ deny: 'EXECUTE_COMMANDS' })).toBe('INVALID_POLICY')
    expect(bad({ requireApproval: [42] })).toBe('INVALID_POLICY')
    expect(bad({ onUnknown: 'allow' })).toBe('INVALID_POLICY')
    expect(bad({ onMissing: 'ignore' })).toBe('INVALID_POLICY')
    expect(bad({ minEvidenceLevel: 'L9' })).toBe('INVALID_POLICY')
    expect(bad({ maxAgeDays: 0 })).toBe('INVALID_POLICY')
    expect(bad(null)).toBe('INVALID_POLICY')
    expect(bad({})).toBe('accepted')
  })
})

describe('riskyToolCombinations', () => {
  it('adds up capabilities across tools', () => {
    const reader = assessmentWith({ READ_UNTRUSTED_CONTENT: 'present' })
    const shell = assessmentWith({ EXECUTE_COMMANDS: 'conditional', DELETE_DATA: 'unknown' })
    expect(riskyToolCombinations([reader])).toEqual([])
    expect(riskyToolCombinations([shell, null, undefined])).toEqual([])
    expect(riskyToolCombinations([reader, shell])).toEqual([
      {
        id: 'untrusted-content-with-execution',
        why: expect.stringContaining('run commands'),
        capabilities: ['READ_UNTRUSTED_CONTENT', 'EXECUTE_COMMANDS'],
      },
    ])
    expect(riskyToolCombinations([vectors.assessment]).map((r) => r.id)).toEqual([
      'untrusted-content-with-exfiltration-path',
    ])
  })
})

describe('registry calls', () => {
  const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    type: 'basic',
    headers: { get: (name: string) => headers[name] ?? null },
    json: async () => body,
  })
  const fake = (status: number, body: unknown, headers?: Record<string, string>) => {
    const calls: { url: string; init: any }[] = []
    const fetch = async (url: string, init: any) => {
      calls.push({ url, init })
      return answer(status, body, headers)
    }
    return { fetch, calls }
  }
  const baseUrl = 'https://registry.example'

  it('looks up by package and by file hash, without a key and without following redirects', async () => {
    const ref = { id: vectors.assessment.id, version: '1.2.3', status: 'current' }
    const { fetch, calls } = fake(200, { found: true, assessments: [ref] })
    expect(
      await lookupToolAssessments({ package: 'npm:@scope/name', version: '1.2.3' }, { fetch, baseUrl }),
    ).toEqual([ref])
    expect(calls[0]!.url).toBe(`${baseUrl}/api/v1/tools/lookup?package=npm%3A%40scope%2Fname&version=1.2.3`)
    expect(calls[0]!.init).toMatchObject({
      method: 'GET',
      redirect: 'manual',
      headers: { accept: 'application/json' },
    })
    expect(JSON.stringify(calls[0]!.init.headers)).not.toMatch(/authorization|x-api-key/i)
    await lookupToolAssessments({ sha256: 'A'.repeat(64) }, { fetch, baseUrl: `${baseUrl}/api/v1/` })
    expect(calls[1]!.url).toBe(`${baseUrl}/api/v1/tools/lookup?sha256=${'a'.repeat(64)}`)

    const none = fake(200, { found: false, assessments: [] })
    expect(await lookupToolAssessments({ package: 'pypi:nothing' }, { fetch: none.fetch, baseUrl })).toEqual(
      [],
    )
  })

  it('checks what it is asked before sending anything', async () => {
    const { fetch, calls } = fake(200, {})
    const o = { fetch, baseUrl }
    await expect(lookupToolAssessments({ package: 'name-only' }, o)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(lookupToolAssessments({ package: 'npm:../x?y' }, o)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(lookupToolAssessments({ sha256: 'abc' }, o)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(fetchToolAssessment('ta_../../keys', o)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(fetchToolAssessment(7 as never, o)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(calls).toEqual([])
  })

  it('fetches one assessment and refuses an answer about another', async () => {
    const { fetch, calls } = fake(200, vectors.assessment)
    const got = await fetchToolAssessment(vectors.assessment.id, { fetch, baseUrl })
    expect(calls[0]!.url).toBe(`${baseUrl}/api/v1/tools/assessments/${vectors.assessment.id}`)
    expect((await verifyToolAssessment(got.envelope, publicKeys)).valid).toBe(true)
    for (const body of [
      { ...vectors.assessment, id: 'ta_ffffffffffffffffffffffff' },
      { ...vectors.assessment, record: null },
      { ...vectors.assessment, status: 'fine' },
    ])
      await expect(
        fetchToolAssessment(vectors.assessment.id, { fetch: fake(200, body).fetch, baseUrl }),
      ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    await expect(
      lookupToolAssessments({ package: 'npm:x' }, { fetch: fake(200, { assessments: 'no' }).fetch, baseUrl }),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('returns keys in the shape verification takes, and flags a test key', async () => {
    const live = fake(200, { keys: [{ keyId, algorithm: 'ed25519', publicKey: publicKeys[keyId] }] })
    const got = await fetchToolRegistryKeys({ fetch: live.fetch, baseUrl })
    expect(got).toEqual({ keys: publicKeys, development: false })
    expect((await verifyToolAssessment(envelope, got.keys)).valid).toBe(true)
    const dev = fake(200, { keys: [{ keyId: 'local-development', publicKey: OTHER_KEY, development: true }] })
    expect((await fetchToolRegistryKeys({ fetch: dev.fetch, baseUrl })).development).toBe(true)
    expect(await fetchToolRegistryKeys({ fetch: fake(200, { keys: [] }).fetch, baseUrl })).toEqual({
      keys: {},
      development: false,
    })
    for (const body of [{}, { keys: [{ keyId: 'k' }] }, { keys: [null] }])
      await expect(fetchToolRegistryKeys({ fetch: fake(200, body).fetch, baseUrl })).rejects.toMatchObject({
        code: 'INVALID_RESPONSE',
      })
  })

  it('reports server errors, redirects, unreadable and oversized answers', async () => {
    const call = (f: { fetch: any }) => fetchToolRegistryKeys({ fetch: f.fetch, baseUrl })
    await expect(
      call(
        fake(503, { error: { code: 'NOT_CONFIGURED', message: 'The Tool Registry is not switched on.' } }),
      ),
    ).rejects.toMatchObject({
      code: 'NOT_CONFIGURED',
      status: 503,
      message: 'The Tool Registry is not switched on.',
    })
    await expect(call(fake(500, 'oops'))).rejects.toMatchObject({ code: 'HTTP_ERROR', message: 'HTTP 500' })
    await expect(call(fake(302, {}))).rejects.toMatchObject({ code: 'REDIRECT' })
    await expect(
      call({ fetch: async () => ({ ...answer(200, {}), type: 'opaqueredirect' }) }),
    ).rejects.toMatchObject({
      code: 'REDIRECT',
    })
    await expect(call(fake(200, [1, 2]))).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    await expect(
      call({ fetch: async () => ({ ...answer(200, {}), json: async () => Promise.reject(new Error('x')) }) }),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    await expect(call(fake(200, {}, { 'content-length': String(9 * 1024 * 1024) }))).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    })
    await expect(
      call({ fetch: async () => Promise.reject(new Error('socket hang up')) }),
    ).rejects.toMatchObject({
      code: 'NETWORK',
      message: 'socket hang up',
    })
    await expect(
      call({
        fetch: async () => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
      }),
    ).rejects.toMatchObject({ code: 'TIMEOUT' })
  })

  it('times out', async () => {
    const never = (_url: string, init: any) =>
      new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('gone'))))
    await expect(fetchToolRegistryKeys({ fetch: never, baseUrl, timeoutMs: 20 })).rejects.toMatchObject({
      code: 'TIMEOUT',
    })
  })

  it('checks the address and the options', async () => {
    const { fetch, calls } = fake(200, { keys: [] })
    for (const bad of [
      'http://registry.example',
      'ftp://x',
      'not a url',
      'https://u:p@x.example',
      'https://x.example/?a=1',
      7,
    ])
      await expect(fetchToolRegistryKeys({ fetch, baseUrl: bad as string })).rejects.toMatchObject({
        code: 'CONFIG',
      })
    await expect(fetchToolRegistryKeys({ fetch, baseUrl, timeoutMs: 0 })).rejects.toMatchObject({
      code: 'CONFIG',
    })
    expect(calls).toEqual([])
    await fetchToolRegistryKeys({ fetch, baseUrl: 'http://127.0.0.1:8791' })
    expect(calls[0]!.url).toBe('http://127.0.0.1:8791/api/v1/tools/keys')
  })

  it('uses AA_BASE_URL, then the hosted service, and the global fetch', async () => {
    const { fetch, calls } = fake(200, { keys: [] })
    vi.stubGlobal('fetch', fetch)
    vi.stubEnv('AA_BASE_URL', 'https://env.example')
    await fetchToolRegistryKeys()
    vi.stubEnv('AA_BASE_URL', '')
    await fetchToolRegistryKeys()
    expect(calls.map((c) => c.url)).toEqual([
      'https://env.example/api/v1/tools/keys',
      'https://accreditedagentic.com/api/v1/tools/keys',
    ])
    vi.stubGlobal('fetch', undefined)
    await expect(fetchToolRegistryKeys()).rejects.toMatchObject({ code: 'CONFIG' })
  })
})
