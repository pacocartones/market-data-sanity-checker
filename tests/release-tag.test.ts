// scripts/release-tag.ts, run whole with fakes: no network, no git and nothing written. These
// tests are its only rehearsal before a real release.
import { describe, expect, it } from 'vitest'
import { decide, parseTag, provenanceCommit, run, type Facts, type Io, type Release, type TagObject } from '../scripts/release-tag'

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
    postTagObject: async (body: TagObject) => (call('postTagObject', body), TAG_OBJECT),
    postRef: async (body) => (call('postRef', body), world.ref ?? 'created'),
    createRelease: (args, notes) => call('createRelease', args, notes),
    output: (line) => call('output', line),
    log: (line) => void logs.push(line),
  }
  const code = await run(io)
  return { code, calls, logs, names: calls.map(([name]) => name), writes: calls.filter(([name]) => WRITES.includes(name)) }
}

describe('release-tag run', () => {
  it.each([
    ['9.9.9', 'v9.9.9 — Fix a thing', section('Fix'), []],
    ['9.9.0-rc.1', 'v9.9.0-rc.1 — Try a thing', section('Try'), ['--prerelease', '--latest=false']],
  ])('creates the tag and then the release of %s, published in this run', async (version, title, notes, flags) => {
    const { code, calls } = await rehearse({ version, refs: ['', annotated(version)] })
    const read = ['lsRemote', [`refs/tags/v${version}`, `refs/tags/v${version}^{}`]]
    expect(code).toBe(0)
    expect(calls).toEqual([
      read,
      ['getRelease', `v${version}`],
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
    expect(names).toEqual(['npmHasVersion', 'lsRemote', 'getRelease', 'npmAttestations', 'createRelease', 'output'])
    expect(writes.at(-1)).toEqual(['output', 'released=true'])
  })

  it('finishes a run that stopped right after npm', async () => {
    const { code, names } = await rehearse({ published: 'false', refs: ['', annotated()] })
    expect(code).toBe(0)
    expect(names).toEqual(['npmHasVersion', 'lsRemote', 'getRelease', 'npmAttestations', 'postTagObject', 'postRef', 'lsRemote', 'createRelease', 'output'])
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
