/**
 * Creates the annotated tag and the GitHub release of the package.json version, once npm has it.
 * The release workflow runs it after changesets/action, which only publishes to npm. It also
 * finishes a release that a previous run left without its tag or its release.
 *
 *   tsx scripts/release-tag.ts     (CI only: it reads PUBLISHED, GH_TOKEN and the GITHUB_* variables)
 *
 * It never moves, replaces or deletes a tag, and never edits a release: anything already there
 * that is not what this version needs stops it with exit 1.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { changelogSection, checkRelease, releaseTitle } from './release-notes'

const SHA = /^[0-9a-f]{40}$/
const TIMEOUT_MS = 30_000

/** A tag on origin: `commit` is the `^{}` line of ls-remote, which only an annotated tag has. */
export interface Tag { object: string; commit?: string }
export interface Release { name: string; body: string }

export interface Facts {
  version: string
  /** GITHUB_SHA: the commit this run was started for. */
  sha: string
  /** The changesets step published the version in this run. */
  published: boolean
  /** npm has the version. Not read when this run published it: the registry can lag. */
  onNpm?: boolean
  /** The commit npm says it was published from. Read only to finish the release of another run. */
  npmCommit?: string
  tag?: Tag
  release?: Release
}

export type Decision =
  | { do: 'nothing'; why: string }
  | { do: 'stop'; why: string }
  | { do: 'finish'; createTag: boolean; createRelease: boolean }

const stop = (why: string): Decision => ({ do: 'stop', why })

/** Why an existing tag is not the annotated tag of `sha`; undefined when it is. */
function tagProblem(tag: Tag, version: string, sha: string): string | undefined {
  if (!tag.commit) return `v${version} exists but is not an annotated tag`
  if (tag.commit !== sha) return `v${version} points at ${tag.commit}, not at the published commit ${sha}`
  return undefined
}

/** What to do, from what was read. `changelog` is read only when a release has to be compared. */
export function decide(facts: Facts, changelog: () => string): Decision {
  const { version, sha, published, onNpm, npmCommit, tag, release } = facts
  if (!published) {
    if (!onNpm) return { do: 'nothing', why: `npm does not have ${version} and this run did not publish it` }
    if (tag && release) return { do: 'nothing', why: `v${version} already has its tag and its release` }
    if (npmCommit !== sha) {
      return stop(
        `v${version} lacks its ${tag ? 'release' : 'tag'}, but npm has it published from ${npmCommit ?? 'an unknown commit'}, not from ${sha}: ` +
          're-run the release workflow run of that commit; if it cannot be re-run, a person must finish the release',
      )
    }
  }
  if (release && !tag) return stop(`the release v${version} exists but its tag does not: a person must look at it`)
  const problem = tag && tagProblem(tag, version, sha)
  if (problem) return stop(problem)
  if (release) {
    const text = changelog()
    const problems = checkRelease(release, text, version)
    const title = releaseTitle(text, version)
    if (release.name !== title) problems.push(`the release title is not "${title}"`)
    if (problems.length > 0) return stop(`the release v${version} exists and is not right: ${problems.join('; ')}`)
  }
  return { do: 'finish', createTag: !tag, createRelease: !release }
}

/** The tag in the output of `git ls-remote origin refs/tags/v<version> refs/tags/v<version>^{}`. */
export function parseTag(lsRemote: string, version: string): Tag | undefined {
  const refs = new Map(lsRemote.split('\n').filter(Boolean).map((line) => {
    const [sha, ref] = line.trim().split('\t')
    return [ref, sha] as const
  }))
  const object = refs.get(`refs/tags/v${version}`)
  return object ? { object, commit: refs.get(`refs/tags/v${version}^{}`) } : undefined
}

/**
 * The commit a version was published from, in the answer of npm's attestations endpoint: the
 * SLSA provenance names it as the dependency whose uri is this repository. Throws unless the
 * answer gives exactly one commit. (The `gitHead` field is empty for this package.)
 */
export function provenanceCommit(answer: string, repository: string): string {
  let commits: unknown[]
  try {
    const { attestations } = JSON.parse(answer) as {
      attestations: { predicateType: string; bundle: { dsseEnvelope: { payload: string } } }[]
    }
    const source = `git+https://github.com/${repository}`.toLowerCase()
    commits = attestations
      .filter((a) => a.predicateType.startsWith('https://slsa.dev/provenance/'))
      .flatMap((a) => {
        const statement = JSON.parse(Buffer.from(a.bundle.dsseEnvelope.payload, 'base64').toString('utf8')) as {
          predicate: { buildDefinition: { resolvedDependencies: { uri: string; digest: { gitCommit?: string } }[] } }
        }
        return statement.predicate.buildDefinition.resolvedDependencies
      })
      .filter((d) => d.uri.toLowerCase().split('@')[0]!.replace(/\.git$/, '') === source)
      .map((d) => d.digest.gitCommit)
  } catch (error) {
    throw new Error(`the npm provenance cannot be read: ${(error as Error).message}`, { cause: error })
  }
  const [commit, ...others] = new Set(commits)
  if (typeof commit !== 'string' || !SHA.test(commit) || others.length > 0) {
    throw new Error(`the npm provenance does not name exactly one commit of ${repository}`)
  }
  return commit
}

export interface TagObject {
  tag: string
  message: string
  object: string
  type: 'commit'
  tagger: { name: string; email: string }
}

/** One function per read or write outside this process, so the tests run everything else. */
export interface Io {
  env: Record<string, string | undefined>
  readFile(path: string): string
  /** Throws when git fails: only an empty answer means that the tag is missing. */
  lsRemote(refs: string[]): string
  npmHasVersion(name: string, version: string): Promise<boolean>
  npmAttestations(name: string, version: string): Promise<string>
  /** undefined on a 404; throws on any other error. */
  getRelease(tag: string): Promise<Release | undefined>
  /** The sha of the new tag object. */
  postTagObject(body: TagObject): Promise<string>
  postRef(body: { ref: string; sha: string }): Promise<'created' | 'exists'>
  /** `gh` with these arguments and the notes on its standard input. */
  createRelease(args: string[], notes: string): void
  /** Appends a line to GITHUB_OUTPUT. */
  output(line: string): void
  log(line: string): void
}

/** Reads, decides and acts. Returns the exit code; every failure is one ::error:: line. */
export async function run(io: Io): Promise<number> {
  try {
    const { sha, repository } = { sha: io.env.GITHUB_SHA ?? '', repository: io.env.GITHUB_REPOSITORY ?? '' }
    if (!SHA.test(sha) || !repository) throw new Error('GITHUB_SHA and GITHUB_REPOSITORY must be set')
    const { name, version } = JSON.parse(io.readFile('package.json')) as { name: string; version: string }
    const tagName = `v${version}`
    const changelog = () => io.readFile('CHANGELOG.md').replace(/\r\n/g, '\n')
    const readTag = () => parseTag(io.lsRemote([`refs/tags/${tagName}`, `refs/tags/${tagName}^{}`]), version)

    const facts: Facts = { version, sha, published: io.env.PUBLISHED === 'true' }
    if (!facts.published) facts.onNpm = await io.npmHasVersion(name, version)
    if (facts.published || facts.onNpm) {
      facts.tag = readTag()
      facts.release = await io.getRelease(tagName)
      if (!facts.published && !(facts.tag && facts.release)) {
        facts.npmCommit = provenanceCommit(await io.npmAttestations(name, version), repository)
      }
    }
    const decision = decide(facts, changelog)
    if (decision.do === 'stop') throw new Error(decision.why)
    if (decision.do === 'nothing') {
      // This step runs only after a publish was needed or left unfinished, so npm not having the
      // version is worth a look, although there is nothing to tag.
      io.log(`${facts.onNpm ? '' : '::warning::'}release-tag: nothing to do: ${decision.why}`)
      return 0
    }

    // Both texts before the first write, so a bad section leaves nothing half-made.
    const title = releaseTitle(changelog(), version)
    const notes = changelogSection(changelog(), version)
    if (decision.createTag) {
      const object = await io.postTagObject({
        tag: tagName,
        message: tagName,
        object: sha,
        type: 'commit',
        tagger: { name: 'github-actions[bot]', email: '41898282+github-actions[bot]@users.noreply.github.com' },
      })
      const ref = await io.postRef({ ref: `refs/tags/${tagName}`, sha: object })
      // Whoever created it, the release is made only on a tag that is right on origin.
      const tag = readTag()
      const problem = tag ? tagProblem(tag, version, sha) : `${tagName} was ${ref === 'created' ? 'created' : 'reported as existing'} but is not on origin`
      if (problem) throw new Error(problem)
      io.log(`release-tag: ${tagName} is an annotated tag on ${sha}`)
    }
    if (decision.createRelease) {
      const prerelease = version.includes('-') ? ['--prerelease', '--latest=false'] : []
      io.createRelease(['release', 'create', tagName, '--verify-tag', '--title', title, '--notes-file', '-', ...prerelease], notes)
      io.log(`release-tag: created the release ${tagName}`)
    }
    io.output('released=true')
    return 0
  } catch (error) {
    io.log(`::error::release-tag: ${(error as Error).message.trim().replace(/\s*\n\s*/g, ' ')}`)
    return 1
  }
}

function realIo(): Io {
  const { GITHUB_API_URL, GITHUB_OUTPUT, GITHUB_REPOSITORY, GH_TOKEN } = process.env
  const github = (path: string, body?: unknown) =>
    fetch(`${GITHUB_API_URL || 'https://api.github.com'}/repos/${GITHUB_REPOSITORY}/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${GH_TOKEN}`, 'X-GitHub-Api-Version': '2022-11-28' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  const npm = (path: string) => fetch(`https://registry.npmjs.org/${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  const failed = async (what: string, response: Response) =>
    new Error(`${what}: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`)
  return {
    env: process.env,
    readFile: (path) => readFileSync(path, 'utf8'),
    lsRemote: (refs) => execFileSync('git', ['ls-remote', 'origin', ...refs], { encoding: 'utf8', timeout: TIMEOUT_MS }),
    async npmHasVersion(name, version) {
      const response = await npm(`${name}/${version}`)
      if (response.status === 404) return false
      if (!response.ok) throw await failed(`could not read ${name}@${version} from npm`, response)
      return true
    },
    async npmAttestations(name, version) {
      const response = await npm(`-/npm/v1/attestations/${name}@${version}`)
      if (!response.ok) throw await failed(`could not read the npm provenance of ${name}@${version}`, response)
      return response.text()
    },
    async getRelease(tag) {
      const response = await github(`releases/tags/${tag}`)
      if (response.status === 404) return undefined
      if (!response.ok) throw await failed(`could not read the release ${tag}`, response)
      const { name, body } = (await response.json()) as { name: string | null; body: string | null }
      return { name: name ?? '', body: body ?? '' }
    },
    async postTagObject(body) {
      const response = await github('git/tags', body)
      if (!response.ok) throw await failed(`could not create the tag object ${body.tag}`, response)
      return ((await response.json()) as { sha: string }).sha
    },
    async postRef(body) {
      const response = await github('git/refs', body)
      if (response.ok) return 'created'
      const error = await failed(`could not create ${body.ref}`, response)
      if (response.status === 422 && error.message.includes('Reference already exists')) return 'exists'
      throw error
    },
    createRelease: (args, notes) => void execFileSync('gh', args, { input: notes, stdio: ['pipe', 'inherit', 'inherit'] }),
    output(line) {
      if (!GITHUB_OUTPUT) throw new Error('GITHUB_OUTPUT is not set')
      appendFileSync(GITHUB_OUTPUT, `${line}\n`)
    },
    log: (line) => console.log(line),
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void run(realIo()).then((code) => {
    process.exitCode = code
  })
}
