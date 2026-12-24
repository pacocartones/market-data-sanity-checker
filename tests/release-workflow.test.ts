// .github/workflows/release.yml: the Version Packages pull request opens without the release
// environment; publishing to npm stays behind it, and the two never share a concurrency group.
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { parseDocument } from 'yaml'
import { describe, expect, it } from 'vitest'

interface Step { id?: string; name?: string; if?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, string>; run?: string }
interface Job {
  needs?: string | string[]
  if?: string
  environment?: string | { name: string }
  concurrency?: unknown
  permissions?: Record<string, string>
  outputs?: Record<string, string>
  env?: Record<string, string>
  steps: Step[]
}

const path = fileURLToPath(new URL('../.github/workflows/release.yml', import.meta.url))
const document = parseDocument(readFileSync(path, 'utf8'), { uniqueKeys: true })
const workflow = document.toJS() as { on: unknown; permissions: unknown; concurrency?: unknown; env?: Record<string, string>; jobs: Record<string, Job> }
const check = workflow.jobs.check!, versionPr = workflow.jobs['version-pr']!, release = workflow.jobs.release!
const decide = check.steps.find((step) => step.id === 'decide')!
const changesets = (job: Job) => job.steps.find((step) => step.uses?.startsWith('changesets/action@'))!

describe('release workflow contract', () => {
  it('has unambiguous YAML, runs on main and 1.x and grants nothing at workflow level', () => {
    expect(document.errors).toEqual([])
    expect(workflow.on).toEqual({ push: { branches: ['main', '1.x'] } })
    expect(workflow.permissions).toEqual({})
    expect(workflow.env).toBeUndefined()
    expect(Object.keys(workflow.jobs)).toEqual(['check', 'version-pr', 'release'])
  })

  it('decides pending, unpublished and unfinished separately, with read-only permissions', () => {
    expect(check.environment).toBeUndefined()
    expect(check.permissions).toEqual({ contents: 'read', 'pull-requests': 'read', checks: 'read' })
    expect(check.permissions).not.toHaveProperty('id-token')
    expect(Object.values(check.permissions!)).not.toContain('write')
    expect(check.if).toBe("${{ vars.NPM_PUBLISH_ENABLED == 'true' }}")
    expect(check.outputs).toEqual({
      pending: '${{ steps.decide.outputs.pending }}',
      unpublished: '${{ steps.decide.outputs.unpublished }}',
      unfinished: '${{ steps.decide.outputs.unfinished }}',
    })
    expect(decide.env).toEqual({ GH_TOKEN: '${{ github.token }}' })
    expect(decide.run).not.toContain('${{')
  })

  it('refuses, in the check job, to publish or finish without a milestone and a green Release reason', () => {
    const gate = check.steps.find((s) => s.name === 'Merged Version Packages pull request has a milestone and a green Release reason')!
    expect(gate).toBeDefined()
    expect(check.steps.indexOf(gate)).toBeGreaterThan(check.steps.findIndex((s) => s.id === 'decide'))
    expect(gate.if).toBe(
      "${{ steps.decide.outputs.pending == 'false' && (steps.decide.outputs.unpublished == 'true' || steps.decide.outputs.unfinished == 'true') }}",
    )
    expect(gate.env).toEqual({ GH_TOKEN: '${{ github.token }}', SHA: '${{ github.sha }}' })
    expect(JSON.stringify(check)).not.toContain('secrets.')
    expect(gate.run).not.toContain('${{')
    expect(gate.run).toContain('commits/$SHA/pulls')
    expect(gate.run).toContain('select(.merged_at != null and .base.ref == env.GITHUB_REF_NAME)')
    expect(gate.run).toContain('[ "$head_ref" != "changeset-release/$GITHUB_REF_NAME" ]')
    expect(gate.run).toContain('check_name=release-reason%20/%20Release%20reason&filter=all&per_page=100')
    expect(gate.run).toContain('max_by(.id)')
    expect(gate.run).toContain('milestone="v${version%%-*}"')
    expect(check.environment).toBeUndefined()
    expect(check.permissions).not.toHaveProperty('id-token')
  })

  it('counts only changesets that bump a package and fails when only empty ones block a publish', () => {
    const run = decide.run!
    expect(run).toContain("find \"${dirs[@]}\" -maxdepth 1 -name '*.md' ! -name 'README.md' -print0")
    expect(run).toContain('END { exit !(n == 2 && !entry) }')
    expect(run).toContain('pending changesets: $changesets ($empty ignored as empty)')
    expect(run).toContain('if [ "$pending" = false ] && [ "$unpublished" = true ] && [ "$empty" -gt 0 ]; then')
    expect(run).toContain('RELEASING.md, rule 4')
  })

  it('treats only an npm E404 as not published and fails on any other npm error', () => {
    const run = decide.run!
    expect(run).toContain('if npm_out=$(npm view "$name@$version" version 2>&1); then')
    expect(run).toContain("elif grep -q 'code E404' <<<\"$npm_out\"; then")
    expect(run).not.toContain('>/dev/null 2>&1')
    expect(run).toMatch(/::error::Could not read .* from the npm registry .*re-running this job is the fix"\n\s*exit 1/)
  })

  it('opens the Version Packages pull request with no environment and no id-token', () => {
    expect(versionPr.needs).toBe('check')
    expect(versionPr.environment).toBeUndefined()
    expect(versionPr.env).toBeUndefined()
    expect(JSON.stringify(versionPr)).not.toContain('secrets.')
    expect(versionPr.permissions).toEqual({ contents: 'write', 'pull-requests': 'write' })
    expect(versionPr.permissions).not.toHaveProperty('id-token')
    expect(versionPr.if).toBe("${{ vars.NPM_PUBLISH_ENABLED == 'true' && needs.check.outputs.pending == 'true' }}")
    const checkout = versionPr.steps.find((step) => step.uses?.startsWith('actions/checkout@'))!
    expect(checkout.with).toEqual({ 'persist-credentials': false, 'fetch-depth': 0 })
    const step = changesets(versionPr)
    expect(step.with).toEqual({ 'version-script': 'pnpm version-packages' })
    expect(step.env).toEqual({ GITHUB_TOKEN: '${{ github.token }}' })
  })

  it('publishes only in the release environment, once no changeset is pending', () => {
    expect(release.needs).toBe('check')
    expect(release.environment).toBe('release')
    expect(release.permissions).toEqual({ contents: 'write', 'id-token': 'write' })
    expect(release.if).toBe(
      "${{ vars.NPM_PUBLISH_ENABLED == 'true' && needs.check.outputs.pending == 'false' && (needs.check.outputs.unpublished == 'true' || needs.check.outputs.unfinished == 'true') }}",
    )
    const step = changesets(release)
    expect(step.with).toEqual({ 'publish-script': 'pnpm changeset publish ${{ steps.dist-tag.outputs.flag }}', 'push-git-tags': false, 'create-github-releases': false })
    expect(step.env).toEqual({ PNPM_CONFIG_PROVENANCE: 'true', GITHUB_TOKEN: '${{ github.token }}' })
    expect(release.steps.some((s) => s.run === 'pnpm build')).toBe(true)
    expect(release.steps.some((s) => s.name === 'Release notes in the house format')).toBe(false)
  })

  it('creates the tag and the release right after the publish step, also when this run published nothing', () => {
    const index = release.steps.findIndex((s) => s.id === 'tag')
    const step = release.steps[index]!
    expect(index).toBe(release.steps.indexOf(changesets(release)) + 1)
    expect(step.if).toBeUndefined()
    expect(step.env).toEqual({ GH_TOKEN: '${{ github.token }}', PUBLISHED: '${{ steps.changesets.outputs.published }}' })
    expect(step.run).toBe('pnpm exec tsx scripts/release-tag.ts')
  })

  it('checks the tag and the release after creating them, and changes nothing', () => {
    const index = release.steps.findIndex((s) => s.name === 'Tag and release notes are right')
    const step = release.steps[index]!
    expect(index).toBe(release.steps.findIndex((s) => s.id === 'tag') + 1)
    expect(step.if).toBe("steps.tag.outputs.released == 'true'")
    expect(step.env).toEqual({ GH_TOKEN: '${{ github.token }}' })
    expect(step.run).toContain('git ls-remote origin "refs/tags/v$version" "refs/tags/v$version^{}"')
    expect(step.run).toContain('[ "$tagged" != "$GITHUB_SHA" ]')
    expect(step.run).toContain('gh release view "v$version" --json name,body > release.json')
    expect(step.run).toContain('pnpm -s release-notes check "$version" release.json')
    expect(step.run).not.toMatch(/git (push|tag)|gh release (create|edit|delete)|--force/)
  })

  it('uses the same action pins in both jobs', () => {
    const pins = (job: Job) => job.steps.filter((s) => s.uses).map((s) => s.uses)
    expect(pins(versionPr)).toEqual(pins(release))
  })

  it('orders runs per job, so a release waiting for approval never holds back a Version Packages run', () => {
    expect(workflow.concurrency).toBeUndefined()
    expect(check.concurrency).toBeUndefined()
    expect(versionPr.concurrency).toEqual({ group: '${{ github.workflow }}-version-pr-${{ github.ref }}', 'cancel-in-progress': false })
    expect(release.concurrency).toEqual({ group: '${{ github.workflow }}-release-${{ github.ref }}', 'cancel-in-progress': false })
  })
})

// The decide step's shell, run as GitHub runs it (bash -e) on fixtures: a temporary directory
// with package.json and .changeset, and fake npm, git and gh first on PATH, so nothing goes to
// the network.
const execFileAsync = promisify(execFile)
const EMPTY = '---\n---\n\nDocs only.\n'
const REAL = "---\n'market-data-sanity-checker': patch\n---\n\nFix.\n"
const NPM: Record<string, string> = {
  success: 'echo 1.2.3',
  E404: 'echo "npm error code E404" >&2; echo "npm error 404 No match found for version 1.2.3" >&2; exit 1',
  network: 'echo "npm error code ECONNRESET" >&2; echo "npm error network aborted" >&2; exit 1',
}

const GIT = {
  tag: `echo "${'a'.repeat(40)} refs/tags/v1.2.3"`,
  missing: 'exit 0',
  failed: 'echo "fatal: unable to access" >&2; exit 128',
}
const GH = {
  release: 'exit 0',
  missing: 'echo "gh: Not Found (HTTP 404)" >&2; exit 1',
  failed: 'echo "gh: Server Error (HTTP 502)" >&2; exit 1',
}

async function runDecide(files: Record<string, string>, npm: keyof typeof NPM, git: keyof typeof GIT = 'tag', gh: keyof typeof GH = 'release') {
  const dir = await mkdtemp(join(tmpdir(), 'mdsc-release-'))
  try {
    await mkdir(join(dir, '.changeset', 'pre'), { recursive: true })
    await mkdir(join(dir, 'bin'))
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'market-data-sanity-checker', version: '1.2.3' }))
    await writeFile(join(dir, '.changeset', 'README.md'), '# Changesets\n')
    await writeFile(join(dir, '.changeset', 'config.json'), '{}\n')
    for (const [name, text] of Object.entries(files)) await writeFile(join(dir, '.changeset', name), text)
    for (const [name, body] of Object.entries({ npm: NPM[npm], git: GIT[git], gh: GH[gh] })) {
      await writeFile(join(dir, 'bin', name), `#!/bin/sh\necho "${name} $*" >> "${join(dir, 'calls.txt')}"\n${body}\n`)
      await chmod(join(dir, 'bin', name), 0o755)
    }
    const script = join(dir, 'decide.sh')
    await writeFile(script, decide.run!)
    const output = join(dir, 'output.txt')
    await writeFile(output, '')
    const env = {
      PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`,
      GITHUB_OUTPUT: output,
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_REPOSITORY: 'pacocartones/market-data-sanity-checker',
    }
    let code = 0
    let stdout = ''
    try {
      ;({ stdout } = await execFileAsync('bash', ['-e', script], { cwd: dir, env }))
    } catch (error) {
      const failed = error as { code?: unknown; stdout?: unknown }
      if (typeof failed.code !== 'number') throw error
      code = failed.code
      stdout = typeof failed.stdout === 'string' ? failed.stdout : ''
    }
    const outputs = Object.fromEntries(
      (await readFile(output, 'utf8')).split('\n').filter(Boolean).map((line) => line.split('=') as [string, string]),
    )
    return { code, stdout, outputs, calls: (await readFile(join(dir, 'calls.txt'), 'utf8')).trim().split('\n') }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe.skipIf(process.platform === 'win32')('release workflow decide step, on fixtures', () => {
  it('ignores an empty changeset alone when the version is on npm', async () => {
    const result = await runDecide({ 'empty.md': EMPTY }, 'success')
    expect(result.code).toBe(0)
    expect(result.outputs).toEqual({ pending: 'false', unpublished: 'false', unfinished: 'false' })
    expect(result.stdout).toContain('pending changesets: 0 (1 ignored as empty)')
  })

  it('treats blank lines inside the front matter as empty, as changesets does', async () => {
    const result = await runDecide({ 'blank.md': '---\n\n  \n---\n\nDocs only.\n' }, 'success')
    expect(result.code).toBe(0)
    expect(result.outputs).toEqual({ pending: 'false', unpublished: 'false', unfinished: 'false' })
    expect(result.stdout).toContain('pending changesets: 0 (1 ignored as empty)')
  })

  it('fails when an empty changeset alone would block publishing a version npm does not have', async () => {
    const result = await runDecide({ 'empty.md': EMPTY }, 'E404')
    expect(result.code).not.toBe(0)
    expect(result.outputs).toEqual({})
    expect(result.stdout).toMatch(/::error::.*1 empty changeset\(s\).*RELEASING\.md, rule 4/)
  })

  it('lets a real changeset decide when an empty one sits next to it', async () => {
    const result = await runDecide({ 'empty.md': EMPTY, 'real.md': REAL }, 'E404')
    expect(result.code).toBe(0)
    expect(result.outputs).toEqual({ pending: 'true', unpublished: 'true', unfinished: 'false' })
    expect(result.stdout).not.toContain('::error::')
    expect(result.stdout).toContain('pending changesets: 1 (1 ignored as empty)')
  })

  it('counts a real changeset as pending', async () => {
    const result = await runDecide({ 'real.md': REAL }, 'success')
    expect(result.code).toBe(0)
    expect(result.outputs).toEqual({ pending: 'true', unpublished: 'false', unfinished: 'false' })
  })

  it.each([
    ['pre', { pending: 'false', unpublished: 'true', unfinished: 'false' }],
    ['exit', { pending: 'true', unpublished: 'true', unfinished: 'false' }],
  ])('counts the changesets an rc shipped only after pre exit (mode %s)', async (mode, outputs) => {
    const files = { 'pre.json': JSON.stringify({ mode, tag: 'rc' }, null, 2), 'pre/real.md': REAL }
    const result = await runDecide(files, 'E404')
    expect(result.code).toBe(0)
    expect(result.outputs).toEqual(outputs)
  })

  it('fails on a registry or network error instead of treating it as not published', async () => {
    const result = await runDecide({ 'real.md': REAL }, 'network')
    expect(result.code).not.toBe(0)
    expect(result.outputs).toEqual({})
    expect(result.stdout).toContain('::error::Could not read market-data-sanity-checker@1.2.3 from the npm registry')
    expect(result.stdout).toContain('npm error code ECONNRESET')
  })

  it.each([
    ['the tag', 'missing', 'release', 'tag'],
    ['the release', 'tag', 'missing', 'release'],
    ['both', 'missing', 'missing', 'tag release'],
  ] as const)('reports a published version without %s as unfinished', async (_, git, gh, missing) => {
    const result = await runDecide({}, 'success', git, gh)
    expect(result.code).toBe(0)
    expect(result.outputs).toEqual({ pending: 'false', unpublished: 'false', unfinished: 'true' })
    expect(result.stdout).toContain(`left unfinished: true (missing: ${missing})`)
    expect(result.stdout).not.toContain('::warning::')
    expect(result.calls.slice(1)).toEqual([
      'git ls-remote https://github.com/pacocartones/market-data-sanity-checker.git refs/tags/v1.2.3',
      'gh api --silent repos/pacocartones/market-data-sanity-checker/releases/tags/v1.2.3',
    ])
  })

  it('does not look for the tag or the release of a version npm does not have', async () => {
    const result = await runDecide({}, 'E404', 'failed', 'failed')
    expect(result.code).toBe(0)
    expect(result.outputs).toEqual({ pending: 'false', unpublished: 'true', unfinished: 'false' })
    expect(result.calls).toEqual(['npm view market-data-sanity-checker@1.2.3 version'])
  })

  it('lets an empty changeset pass when the version is only unfinished', async () => {
    const result = await runDecide({ 'empty.md': EMPTY }, 'success', 'tag', 'missing')
    expect(result.code).toBe(0)
    expect(result.outputs).toEqual({ pending: 'false', unpublished: 'false', unfinished: 'true' })
  })

  it('warns, without failing, when a changeset is pending over an unfinished version', async () => {
    const result = await runDecide({ 'real.md': REAL }, 'success', 'tag', 'missing')
    expect(result.code).toBe(0)
    expect(result.outputs).toEqual({ pending: 'true', unpublished: 'false', unfinished: 'true' })
    expect(result.stdout.match(/::warning::/g)).toHaveLength(1)
    expect(result.stdout).toContain('::warning::market-data-sanity-checker@1.2.3 is on npm but unfinished (missing: release)')
  })

  it.each([
    ['git', 'failed', 'release', '::error::Could not read the tag v1.2.3'],
    ['GitHub', 'tag', 'failed', '::error::Could not read the release v1.2.3'],
  ] as const)('fails when %s cannot be read, instead of calling it missing', async (_, git, gh, message) => {
    const result = await runDecide({}, 'success', git, gh)
    expect(result.code).not.toBe(0)
    expect(result.outputs).toEqual({})
    expect(result.stdout).toContain(message)
  })
})

// The dist-tag step's shell, with a fake npm first on PATH that prints `latest`.
async function runDistTag(version: string, latest: string, code = 0) {
  const dir = await mkdtemp(join(tmpdir(), 'mdsc-dist-tag-'))
  try {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'market-data-sanity-checker', version }))
    await writeFile(join(dir, 'npm'), `#!/bin/sh\necho "${latest}"\nexit ${code}\n`)
    await chmod(join(dir, 'npm'), 0o755)
    await writeFile(join(dir, 'step.sh'), release.steps.find((s) => s.id === 'dist-tag')!.run!)
    const env = { PATH: `${dir}:${process.env.PATH ?? ''}`, GITHUB_OUTPUT: join(dir, 'output') }
    await writeFile(env.GITHUB_OUTPUT, '')
    const failed = await execFileAsync('bash', ['-e', join(dir, 'step.sh')], { cwd: dir, env }).then(() => false, () => true)
    return failed ? 'failed' : (await readFile(env.GITHUB_OUTPUT, 'utf8')).trim()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe.skipIf(process.platform === 'win32')('release workflow dist-tag step', () => {
  it.each([
    ['1.16.1', '1.16.0', ''],
    ['1.16.1', '2.0.0', '--tag latest-1'],
    ['1.16.1', '10.0.0', '--tag latest-1'],
    ['2.0.0-rc.0', '1.16.0', ''],
    ['2.0.0', '1.16.0', ''],
    ['2.0.1', '2.1.0', ''],
  ])('publishes %s with latest at %s with the flag "%s"', async (version, latest, flag) => {
    expect(await runDistTag(version, latest)).toBe(flag && `flag=${flag}`)
  })

  it('fails when latest cannot be read, instead of publishing as latest', async () => {
    expect(await runDistTag('1.16.1', '')).toBe('failed')
    expect(await runDistTag('1.16.1', '2.0.0', 1)).toBe('failed')
  })
})

// The tag step's shell, with a fake git (ls-remote output), gh and pnpm first on PATH. Without
// `lsRemote` it runs the real git, in `cwd`.
async function runTagCheck(lsRemote: string | undefined, sha: string, version = '1.2.3', cwd?: string) {
  const dir = await mkdtemp(join(tmpdir(), 'mdsc-tag-'))
  try {
    await mkdir(join(dir, 'bin'))
    await writeFile(join(dir, 'refs.txt'), lsRemote ?? '')
    await writeFile(join(cwd ?? dir, 'package.json'), JSON.stringify({ version }))
    const fakes = { ...(lsRemote === undefined ? {} : { git: `cat "${join(dir, 'refs.txt')}"` }), gh: 'echo \'{"name":"v1.2.3 — x","body":"x"}\'', pnpm: 'echo "pnpm $*"' }
    for (const [name, body] of Object.entries(fakes)) {
      await writeFile(join(dir, 'bin', name), `#!/bin/sh\n${body}\n`)
      await chmod(join(dir, 'bin', name), 0o755)
    }
    const step = release.steps.find((s) => s.name === 'Tag and release notes are right')!
    await writeFile(join(dir, 'step.sh'), step.run!)
    const env = { PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`, GITHUB_SHA: sha }
    try {
      const { stdout } = await execFileAsync('bash', ['-e', join(dir, 'step.sh')], { cwd: cwd ?? dir, env })
      return { code: 0, stdout }
    } catch (error) {
      const failed = error as { code?: unknown; stdout?: unknown }
      if (typeof failed.code !== 'number') throw error
      return { code: failed.code, stdout: String(failed.stdout ?? '') }
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe.skipIf(process.platform === 'win32')('release workflow tag step, on fixtures', () => {
  const COMMIT = 'a'.repeat(40), OTHER = 'b'.repeat(40), TAG_OBJECT = 'c'.repeat(40)
  it('accepts an annotated tag whose commit is the published one and runs the check', async () => {
    const result = await runTagCheck(`${TAG_OBJECT}\trefs/tags/v1.2.3\n${COMMIT}\trefs/tags/v1.2.3^{}\n`, COMMIT)
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('pnpm -s release-notes check 1.2.3 release.json')
  })
  it.each([
    ['a lightweight tag on the published commit', `${COMMIT}\trefs/tags/v1.2.3\n`, 'is not an annotated tag on origin'],
    ['an annotated tag on another commit', `${COMMIT}\trefs/tags/v1.2.3\n${OTHER}\trefs/tags/v1.2.3^{}\n`, 'points at'],
    ['no tag', '', 'is not an annotated tag on origin'],
  ])('fails on %s', async (_, refs, message) => {
    const result = await runTagCheck(refs, COMMIT)
    expect(result.code).not.toBe(0)
    expect(result.stdout).toContain(message)
    expect(result.stdout).not.toContain('release-notes check')
  })

  it('accepts only the annotated tag on the published commit, with the real git', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mdsc-tag-git-'))
    try {
      const work = join(root, 'work')
      const git = async (...args: string[]) => {
        const identity = ['user.name=Test', 'user.email=test@example.com', 'commit.gpgsign=false', 'tag.gpgsign=false']
        return (await execFileAsync('git', [...identity.flatMap((value) => ['-c', value]), ...args], { cwd: root })).stdout.trim()
      }
      await git('init', '--quiet', '--bare', 'remote.git')
      await git('init', '--quiet', 'work')
      await git('-C', work, 'commit', '--quiet', '--allow-empty', '-m', 'first')
      await git('-C', work, 'tag', '-a', 'v1.0.2', '-m', 'v1.0.2')
      await git('-C', work, 'commit', '--quiet', '--allow-empty', '-m', 'second')
      await git('-C', work, 'tag', '--no-sign', 'v1.0.0')
      await git('-C', work, 'tag', '-a', 'v1.0.1', '-m', 'v1.0.1')
      await git('-C', work, 'remote', 'add', 'origin', join(root, 'remote.git'))
      await git('-C', work, 'push', '--quiet', 'origin', 'v1.0.0', 'v1.0.1', 'v1.0.2')
      const sha = await git('-C', work, 'rev-parse', 'HEAD')
      const codes: Record<string, boolean> = {}
      for (const version of ['1.0.0', '1.0.1', '1.0.2', '1.0.3']) codes[version] = (await runTagCheck(undefined, sha, version, work)).code === 0
      expect(codes).toEqual({ '1.0.0': false, '1.0.1': true, '1.0.2': false, '1.0.3': false })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
