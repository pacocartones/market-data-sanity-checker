// scripts/release-tag.ts, run whole with fakes: no network, no git and nothing written. These
// tests are its only rehearsal before a real release.
import { describe, expect, it } from 'vitest'
import { decide, isSuperseded, parseTag, provenanceCommit, realIo, run, type Facts, type Io, type Release, type TagObject } from '../scripts/release-tag'

const REPOSITORY = 'pacocartones/market-data-sanity-checker'
const SHA = 'a'.repeat(40), OTHER = 'b'.repeat(40), TAG_OBJECT = 'c'.repeat(40)
const section = (what: string) => `Released 2026-12-23.\n\n${what} a thing. More text.\n\nNo breaking changes.\n\n### Fixed\n\n- ${what} a thing.`
const CHANGELOG = `# market-data-sanity-checker\n\n## 9.9.9\n\n${section('Fix')}\n\n## 9.9.0-rc.1\n\n${section('Try')}\n\n## 1.9.0\n\nOld notes.\n`
const RELEASE: Release = { name: 'v9.9.9 — Fix a thing', body: section('Fix') }
const annotated = (version = '9.9.9', commit = SHA) => `${TAG_OBJECT}\trefs/tags/v${version}\n${commit}\trefs/tags/v${version}^{}\n`
const lightweight = (version = '9.9.9', commit = SHA) => `${commit}\trefs/tags/v${version}\n`

/** An answer of npm's attestations endpoint, in its shape, naming these source commits. */
function attestations(...commits: string[]) {
  const envelope = (statement: unknown) => ({ dsseEnvelope: { payload: Buffer.from(JSON.stringify(statement)).toString('base64') } })
  return JSON.stringify({
    attestations: [
      { predicateType: 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1', bundle: envelope({ predicate: {} }) },
      {
        predicateType: 'https://slsa.dev/provenance/v1',
        bundle: envelope({
          predicate: {
            buildDefinition: {
              resolvedDependencies: [
                { uri: 'git+https://github.com/someone/else@refs/heads/main', digest: { gitCommit: 'd'.repeat(40) } },
                ...commits.map((gitCommit) => ({ uri: `git+https://github.com/${REPOSITORY}@refs/heads/main`, digest: { gitCommit } })),
              ],
            },
          },
        }),
      },
    ],
  })
}

describe('release-tag decision', () => {
  const facts = (over: Partial<Facts>): Facts => ({ version: '9.9.9', sha: SHA, published: true, ...over })
  const onSha = { object: TAG_OBJECT, commit: SHA }
  const other = { published: false, onNpm: true, npmCommit: SHA }

  it.each<[string, Partial<Facts>, unknown]>([
    ['a: not published, not on npm', { published: false, onNpm: false }, { do: 'nothing' }],
    ['b: complete, whatever its tag is', { published: false, onNpm: true, tag: { object: OTHER }, release: { name: 'x', body: 'x' } }, { do: 'nothing' }],
    ['c: neither tag nor release', other, { do: 'finish', createTag: true, createRelease: true }],
    ['c: tag without release', { ...other, tag: onSha }, { do: 'finish', createTag: false, createRelease: true }],
    ['c: npm published from another commit', { ...other, npmCommit: OTHER }, { do: 'stop', why: OTHER }],
    ['c: npm commit unknown', { ...other, npmCommit: undefined }, { do: 'stop', why: 'an unknown commit' }],
    ['c: release without tag', { ...other, release: RELEASE }, { do: 'stop', why: 'its tag does not' }],
    ['d: published now, nothing there', {}, { do: 'finish', createTag: true, createRelease: true }],
    ['e: lightweight tag', { tag: { object: SHA } }, { do: 'stop', why: 'not an annotated tag' }],
    ['e: annotated tag on another commit', { tag: { object: TAG_OBJECT, commit: OTHER } }, { do: 'stop', why: `points at ${OTHER}` }],
    ['f: tag and release right', { tag: onSha, release: RELEASE }, { do: 'finish', createTag: false, createRelease: false }],
    ['f: right, with CRLF in the body', { tag: onSha, release: { ...RELEASE, body: RELEASE.body.replace(/\n/g, '\r\n') } }, { do: 'finish', createTag: false, createRelease: false }],
    ['f: another body', { tag: onSha, release: { ...RELEASE, body: 'x' } }, { do: 'stop', why: 'the release body is not' }],
    ['f: another title', { tag: onSha, release: { ...RELEASE, name: 'v9.9.9 — Other' } }, { do: 'stop', why: 'the release title is not' }],
    ['f: release without tag', { release: RELEASE }, { do: 'stop', why: 'its tag does not' }],
    ['a pre-release', { version: '9.9.0-rc.1' }, { do: 'finish', createTag: true, createRelease: true }],
  ])('%s', (_, over, expected) => {
    const { why, ...rest } = expected as { why?: string }
    const decision = decide(facts(over), () => CHANGELOG)
    expect(decision).toMatchObject(rest)
    if (why) expect((decision as { why: string }).why).toContain(why)
  })
})

describe('release-tag readers', () => {
  it('tells a missing, a lightweight and an annotated tag apart', () => {
    expect(parseTag('', '9.9.9')).toBeUndefined()
    expect(parseTag(lightweight(), '9.9.9')).toEqual({ object: SHA, commit: undefined })
    expect(parseTag(annotated(), '9.9.9')).toEqual({ object: TAG_OBJECT, commit: SHA })
  })

  it('compares versions by number, not by text', () => {
    expect(isSuperseded('v1.9.0', 'v1.10.0')).toBe(true)
    expect(isSuperseded('v1.17.1', 'v2.0.0')).toBe(true)
    expect(isSuperseded('v1.10.0', 'v1.9.0')).toBe(false)
    expect(isSuperseded('v1.2.10', 'v1.2.9')).toBe(false)
    expect(isSuperseded('v1.2.9', 'v1.2.9')).toBe(false)
    expect(isSuperseded('v1.2.9', undefined)).toBe(false)
  })

  it('reads the one commit of this repository in the provenance', () => {
    expect(provenanceCommit(attestations(SHA), REPOSITORY)).toBe(SHA)
    expect(provenanceCommit(attestations(SHA, SHA), REPOSITORY)).toBe(SHA)
  })

  it.each([
    ['empty', '', 'cannot be read'],
    ['not JSON', '<html>', 'cannot be read'],
    ['without attestations', '{}', 'cannot be read'],
    ['without a provenance', '{"attestations":[]}', 'exactly one commit'],
    ['with no commit of this repository', attestations(), 'exactly one commit'],
    ['with two commits', attestations(SHA, OTHER), 'exactly one commit'],
    ['with a short commit', attestations('abc1234'), 'exactly one commit'],
  ])('refuses an npm answer %s', (_, answer, message) => {
    expect(() => provenanceCommit(answer, REPOSITORY)).toThrow(message)
  })
})

interface World {
  version?: string
  published?: string
  sha?: string
  /** Successive answers of ls-remote; the last one repeats. */
  refs?: string[]
  release?: Release
  /** The tag of the release marked Latest. */
  latest?: string
  onNpm?: boolean
  provenance?: string
  ref?: 'created' | 'exists'
  fail?: keyof Io
}

const WRITES = ['postTagObject', 'postRef', 'createRelease', 'output']

/** Runs the script on a fake world; `calls` are the reads and writes, in order. */
async function rehearse(world: World) {
  const calls: [string, ...unknown[]][] = []
  const logs: string[] = []
  const refs = [...(world.refs ?? [''])]
  const call = (name: keyof Io, ...args: unknown[]) => {
    calls.push([name, ...args])
    if (world.fail === name) throw new Error(`${name} failed\nwith a second line`)
  }
  const io: Io = {
    env: { GITHUB_SHA: world.sha ?? SHA, GITHUB_REPOSITORY: REPOSITORY, PUBLISHED: world.published ?? 'true' },
    readFile: (path) => (path === 'package.json' ? JSON.stringify({ name: 'market-data-sanity-checker', version: world.version ?? '9.9.9' }) : CHANGELOG),
    lsRemote: (args) => (call('lsRemote', args), refs.length > 1 ? refs.shift()! : refs[0]!),
    npmHasVersion: async (...args) => (call('npmHasVersion', ...args), world.onNpm ?? true),
    npmAttestations: async (...args) => (call('npmAttestations', ...args), world.provenance ?? attestations(SHA)),
    getRelease: async (tag) => (call('getRelease', tag), world.release),
    getLatestTag: async () => (call('getLatestTag'), world.latest),
    postTagObject: async (body: TagObject) => (call('postTagObject', body), TAG_OBJECT),
    postRef: async (body) => (call('postRef', body), world.ref ?? 'created'),
    createRelease: (args, notes) => call('createRelease', args, notes),
    wait: async (ms) => call('wait', ms),
    output: (line) => call('output', line),
    log: (line) => void logs.push(line),
  }
  const code = await run(io)
  return { code, calls, logs, names: calls.map(([name]) => name), writes: calls.filter(([name]) => WRITES.includes(name)) }
}

describe('release-tag real requests, with fake answers', () => {
  const NAME = 'market-data-sanity-checker'
  const TAG: TagObject = { tag: 'v9.9.9', message: 'v9.9.9', object: SHA, type: 'commit', tagger: { name: 'n', email: 'e' } }
  const REF = { ref: 'refs/tags/v9.9.9', sha: TAG_OBJECT }
  const github = (path: string) => `https://api.github.com/repos/${REPOSITORY}/${path}`

  /** Calls one real function against one answer: what it sent, and what it returned or threw. */
  async function ask(use: (io: Io) => Promise<unknown>, status: number, body = '') {
    const sent: { url: string; init: RequestInit }[] = []
    const io = realIo({ GITHUB_REPOSITORY: REPOSITORY, GH_TOKEN: 'fake' }, async (url, init) => {
      sent.push({ url: String(url), init: init ?? {} })
      return new Response(body, { status })
    })
    const result = await use(io).then((value) => ({ value }), (error: Error) => ({ error: error.message }))
    expect(sent).toHaveLength(1)
    return { ...sent[0]!, result }
  }

  const reads: Record<string, [use: (io: Io) => Promise<unknown>, url: string]> = {
    npmHasVersion: [(io) => io.npmHasVersion(NAME, '9.9.9'), `https://registry.npmjs.org/${NAME}/9.9.9`],
    npmAttestations: [(io) => io.npmAttestations(NAME, '9.9.9'), `https://registry.npmjs.org/-/npm/v1/attestations/${NAME}@9.9.9`],
    getRelease: [(io) => io.getRelease('v9.9.9'), github('releases/tags/v9.9.9')],
    getLatestTag: [(io) => io.getLatestTag(), github('releases/latest')],
  }

  it.each<[string, number, string, unknown]>([
    ['npmHasVersion', 200, '{}', { value: true }],
    ['npmHasVersion', 404, '', { value: false }],
    ['npmHasVersion', 500, 'down', { error: `could not read ${NAME}@9.9.9 from npm: HTTP 500 down` }],
    ['npmAttestations', 200, '{"attestations":[]}', { value: '{"attestations":[]}' }],
    ['npmAttestations', 404, 'none', { error: `could not read the npm provenance of ${NAME}@9.9.9: HTTP 404 none` }],
    ['npmAttestations', 500, 'down', { error: `could not read the npm provenance of ${NAME}@9.9.9: HTTP 500 down` }],
    ['getRelease', 200, '{"name":"a","body":"b"}', { value: { name: 'a', body: 'b' } }],
    ['getRelease', 200, '{"name":null,"body":null}', { value: { name: '', body: '' } }],
    ['getRelease', 404, '', { value: undefined }],
    ['getRelease', 500, 'down', { error: 'could not read the release v9.9.9: HTTP 500 down' }],
    ['getLatestTag', 200, '{"tag_name":"v9.9.9"}', { value: 'v9.9.9' }],
    ['getLatestTag', 404, '', { value: undefined }],
    ['getLatestTag', 500, 'down', { error: 'could not read the latest release: HTTP 500 down' }],
  ])('%s on a %i', async (name, status, body, expected) => {
    const [use, url] = reads[name]!
    const asked = await ask(use, status, body)
    expect(asked.result).toEqual(expected)
    expect(asked.url).toBe(url)
    expect(asked.init.method ?? 'GET').toBe('GET')
    // The GitHub token never goes to npm.
    expect(new Headers(asked.init.headers).get('authorization')).toBe(url.startsWith('https://api.github.com/') ? 'Bearer fake' : null)
  })

  it.each<[string, (io: Io) => Promise<unknown>, string, unknown, number, string, unknown]>([
    ['postTagObject', (io) => io.postTagObject(TAG), 'git/tags', TAG, 201, `{"sha":"${TAG_OBJECT}"}`, { value: TAG_OBJECT }],
    ['postTagObject', (io) => io.postTagObject(TAG), 'git/tags', TAG, 422, 'bad', { error: 'could not create the tag object v9.9.9: HTTP 422 bad' }],
    ['postRef', (io) => io.postRef(REF), 'git/refs', REF, 201, '{}', { value: 'created' }],
    ['postRef', (io) => io.postRef(REF), 'git/refs', REF, 422, '{"message":"Reference already exists"}', { value: 'exists' }],
    ['postRef', (io) => io.postRef(REF), 'git/refs', REF, 422, 'Object does not exist', { error: 'could not create refs/tags/v9.9.9: HTTP 422 Object does not exist' }],
    ['postRef', (io) => io.postRef(REF), 'git/refs', REF, 500, 'Reference already exists', { error: 'could not create refs/tags/v9.9.9: HTTP 500 Reference already exists' }],
  ])('%s posts to GitHub (case %#)', async (_, use, path, sent, status, body, expected) => {
    const asked = await ask(use, status, body)
    expect(asked.result).toEqual(expected)
    expect(asked.url).toBe(github(path))
    expect(asked.init.method).toBe('POST')
    expect(JSON.parse(String(asked.init.body))).toEqual(sent)
  })
})

describe('release-tag run', () => {
  it.each([
    ['9.9.9', 'v9.9.9 — Fix a thing', section('Fix'), [], [['getLatestTag']]],
    ['9.9.0-rc.1', 'v9.9.0-rc.1 — Try a thing', section('Try'), ['--prerelease', '--latest=false'], []],
  ])('creates the tag and then the release of %s, published in this run', async (version, title, notes, flags, latest) => {
    const { code, calls } = await rehearse({ version, refs: ['', annotated(version)] })
    const read = ['lsRemote', [`refs/tags/v${version}`, `refs/tags/v${version}^{}`]]
    expect(code).toBe(0)
    expect(calls).toEqual([
      read,
      ['getRelease', `v${version}`],
      ...latest,
      ['postTagObject', {
        tag: `v${version}`,
        message: `v${version}`,
        object: SHA,
        type: 'commit',
        tagger: { name: 'github-actions[bot]', email: '41898282+github-actions[bot]@users.noreply.github.com' },
      }],
      ['postRef', { ref: `refs/tags/v${version}`, sha: TAG_OBJECT }],
      read,
      ['createRelease', ['release', 'create', `v${version}`, '--verify-tag', '--title', title, '--notes-file', '-', ...flags], notes],
      ['output', 'released=true'],
    ])
  })

  it('creates only the release when a previous run left the tag', async () => {
    const { code, names, writes } = await rehearse({ published: 'false', refs: [annotated()] })
    expect(code).toBe(0)
    expect(names).toEqual(['npmHasVersion', 'lsRemote', 'getRelease', 'npmAttestations', 'getLatestTag', 'createRelease', 'output'])
    expect(writes.at(-1)).toEqual(['output', 'released=true'])
  })

  it('finishes a run that stopped right after npm', async () => {
    const { code, names } = await rehearse({ published: 'false', refs: ['', annotated()] })
    expect(code).toBe(0)
    expect(names).toEqual(['npmHasVersion', 'lsRemote', 'getRelease', 'npmAttestations', 'getLatestTag', 'postTagObject', 'postRef', 'lsRemote', 'createRelease', 'output'])
  })

  it.each<[string, string | undefined, boolean]>([
    ['a newer version is Latest', 'v9.10.0', true],
    ['an older version is Latest', 'v9.9.8', false],
    ['there is no release yet', undefined, false],
  ])('keeps the Latest mark where it belongs when %s', async (_, latest, flagged) => {
    for (const published of ['true', 'false']) {
      const { code, writes } = await rehearse({ published, latest, refs: [annotated()] })
      expect(code).toBe(0)
      expect((writes[0]![1] as string[]).includes('--latest=false')).toBe(flagged)
    }
  })

  it('waits for a tag that GitHub does not list yet, but not for a wrong one', async () => {
    const late = await rehearse({ refs: ['', '', '', annotated()] })
    expect(late.code).toBe(0)
    expect(late.names.slice(-7)).toEqual(['lsRemote', 'wait', 'lsRemote', 'wait', 'lsRemote', 'createRelease', 'output'])
    const never = await rehearse({ refs: [''] })
    expect(never.code).toBe(1)
    expect(never.names.filter((name) => name === 'wait')).toHaveLength(2)
    expect(never.names).not.toContain('createRelease')
    expect(never.logs.at(-1)).toContain('is not on origin')
    const wrong = await rehearse({ refs: ['', lightweight()] })
    expect(wrong.code).toBe(1)
    expect(wrong.names).not.toContain('wait')
  })

  it('writes nothing but released=true when both are there and right', async () => {
    const { code, writes } = await rehearse({ refs: [annotated()], release: RELEASE })
    expect(code).toBe(0)
    expect(writes).toEqual([['output', 'released=true']])
  })

  it('reads the tag again when the ref already exists, and goes on only if it is right', async () => {
    const right = await rehearse({ ref: 'exists', refs: ['', annotated()] })
    expect(right.code).toBe(0)
    expect(right.names.slice(-3)).toEqual(['lsRemote', 'createRelease', 'output'])
    for (const refs of [lightweight(), annotated('9.9.9', OTHER), '']) {
      const wrong = await rehearse({ ref: 'exists', refs: ['', refs] })
      expect(wrong.code).toBe(1)
      expect(wrong.names).not.toContain('createRelease')
      expect(wrong.names).not.toContain('output')
    }
  })

  it.each<[string, World, number, string]>([
    ['a: npm does not have it', { published: 'false', onNpm: false }, 0, '::warning::'],
    ['a: no published output counts as not published', { published: '', onNpm: false }, 0, '::warning::'],
    ['b: complete', { published: 'false', refs: [lightweight()], release: { name: 'x', body: 'x' } }, 0, 'nothing to do'],
    ['c: npm has it from another commit', { published: 'false', provenance: attestations(OTHER) }, 1, OTHER],
    ['c: provenance that is not JSON', { published: 'false', provenance: 'no' }, 1, 'cannot be read'],
    ['e: lightweight tag', { refs: [lightweight()] }, 1, 'not an annotated tag'],
    ['e: tag on another commit', { refs: [annotated('9.9.9', OTHER)] }, 1, 'points at'],
    ['f: release without tag', { release: RELEASE }, 1, 'its tag does not'],
    ['f: release that is not the section', { refs: [annotated()], release: { ...RELEASE, body: 'x' } }, 1, 'is not right'],
    ['a version without its section', { version: '9.9.8' }, 1, 'no "## 9.9.8" section'],
    ['a bad GITHUB_SHA', { sha: 'main' }, 1, 'GITHUB_SHA'],
    ['git cannot be read', { fail: 'lsRemote' }, 1, 'lsRemote failed with a second line'],
    ['npm cannot be read', { published: 'false', fail: 'npmHasVersion' }, 1, 'npmHasVersion failed'],
    ['the provenance cannot be read', { published: 'false', fail: 'npmAttestations' }, 1, 'npmAttestations failed'],
    ['GitHub cannot be read', { fail: 'getRelease' }, 1, 'getRelease failed'],
    ['the latest release cannot be read', { fail: 'getLatestTag' }, 1, 'getLatestTag failed'],
  ])('writes nothing: %s', async (_, world, code, message) => {
    const result = await rehearse(world)
    expect(result.code).toBe(code)
    expect(result.writes).toEqual([])
    expect(result.logs).toHaveLength(1)
    expect(result.logs[0]).toContain(message)
    expect(result.logs[0]).not.toContain('\n')
    expect(result.logs[0]!.startsWith('::error::')).toBe(code === 1)
  })

  it.each<[keyof Io, string[]]>([
    ['postTagObject', ['postTagObject']],
    ['postRef', ['postTagObject', 'postRef']],
    ['createRelease', ['postTagObject', 'postRef', 'createRelease']],
  ])('stops at a failed %s, without released=true', async (fail, writes) => {
    const result = await rehearse({ fail, refs: ['', annotated()] })
    expect(result.code).toBe(1)
    expect(result.writes.map(([name]) => name)).toEqual(writes)
  })
})

describe('release-tag on the real 1.9.0', () => {
  const COMMIT = '4900453704d12566fdc7e8f529d7b94ef7292cdc'
  const world: World = { version: '1.9.0', published: 'false', provenance: attestations(COMMIT), refs: [lightweight('1.9.0', COMMIT)] }

  it('leaves it alone: it is complete, with a lightweight tag', async () => {
    const { code, writes } = await rehearse({ ...world, release: { name: 'v1.9.0', body: 'Old notes.' } })
    expect(code).toBe(0)
    expect(writes).toEqual([])
  })

  it('reads its commit in the provenance, and accepts only that one', () => {
    expect(provenanceCommit(attestations(COMMIT), REPOSITORY)).toBe(COMMIT)
    const facts: Facts = { version: '9.9.9', sha: COMMIT, published: false, onNpm: true, npmCommit: COMMIT, tag: { object: TAG_OBJECT, commit: COMMIT } }
    expect(decide(facts, () => CHANGELOG)).toEqual({ do: 'finish', createTag: false, createRelease: true })
    expect(decide({ ...facts, sha: SHA }, () => CHANGELOG).do).toBe('stop')
  })

  it('would stop at its lightweight tag if its release were missing', async () => {
    const { code, writes, logs } = await rehearse({ ...world, sha: COMMIT })
    expect(code).toBe(1)
    expect(writes).toEqual([])
    expect(logs[0]).toContain('not an annotated tag')
  })
})
