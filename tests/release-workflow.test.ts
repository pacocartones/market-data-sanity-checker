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
  it('has unambiguous YAML, runs on main and grants nothing at workflow level', () => {
    expect(document.errors).toEqual([])
    expect(workflow.on).toEqual({ push: { branches: ['main'] } })
    expect(workflow.permissions).toEqual({})
    expect(workflow.env).toBeUndefined()
    expect(Object.keys(workflow.jobs)).toEqual(['check', 'version-pr', 'release'])
  })

  it('decides pending and unpublished separately, with read-only permissions', () => {
    expect(check.environment).toBeUndefined()
    expect(check.permissions).toEqual({ contents: 'read', 'pull-requests': 'read', checks: 'read' })
    expect(check.permissions).not.toHaveProperty('id-token')
    expect(Object.values(check.permissions!)).not.toContain('write')
    expect(check.if).toBe("${{ vars.NPM_PUBLISH_ENABLED == 'true' }}")
    expect(check.outputs).toEqual({
      pending: '${{ steps.decide.outputs.pending }}',
      unpublished: '${{ steps.decide.outputs.unpublished }}',
    })
  })

  it('refuses, in the check job, to publish without a milestone and a green Release reason', () => {
    const gate = check.steps.find((s) => s.name === 'Merged Version Packages pull request has a milestone and a green Release reason')!
    expect(gate).toBeDefined()
    expect(check.steps.indexOf(gate)).toBeGreaterThan(check.steps.findIndex((s) => s.id === 'decide'))
    expect(gate.if).toBe("${{ steps.decide.outputs.unpublished == 'true' && steps.decide.outputs.pending == 'false' }}")
    expect(gate.env).toEqual({ GH_TOKEN: '${{ github.token }}', SHA: '${{ github.sha }}' })
    expect(JSON.stringify(check)).not.toContain('secrets.')
    expect(gate.run).not.toContain('${{')
    expect(gate.run).toContain('commits/$SHA/pulls')
    expect(gate.run).toContain('select(.merged_at != null and .base.ref == "main")')
    expect(gate.run).toContain('changeset-release/main')
    expect(gate.run).toContain('check_name=release-reason%20/%20Release%20reason&filter=all&per_page=100')
    expect(gate.run).toContain('max_by(.id)')
    expect(gate.run).toContain('milestone="v${version%%-*}"')
    expect(check.environment).toBeUndefined()
    expect(check.permissions).not.toHaveProperty('id-token')
  })

  it('counts only changesets that bump a package and fails when only empty ones block a publish', () => {
    const run = decide.run!
    expect(run).toContain("find .changeset -maxdepth 1 -name '*.md' ! -name 'README.md' -print0")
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
      "${{ vars.NPM_PUBLISH_ENABLED == 'true' && needs.check.outputs.unpublished == 'true' && needs.check.outputs.pending == 'false' }}",
    )
    const step = changesets(release)
    expect(step.with).toEqual({ 'publish-script': 'pnpm changeset publish' })
    expect(step.env).toEqual({ PNPM_CONFIG_PROVENANCE: 'true', GITHUB_TOKEN: '${{ github.token }}' })
    expect(release.steps.some((s) => s.run === 'pnpm build')).toBe(true)
    expect(release.steps.some((s) => s.name === 'Release notes in the house format')).toBe(true)
  })

  it('only sets the title of the release, whose body is the CHANGELOG.md section', () => {
    const title = release.steps.find((s) => s.name === 'Release notes in the house format')!
    expect(title.if).toBe("steps.changesets.outputs.published == 'true'")
    expect(title.run).toContain('title=$(pnpm -s release-notes title "$version")')
    expect(title.run).toContain('gh release edit "v$version" --title "$title"')
    expect(title.run).not.toMatch(/--notes|generate-notes/)
  })

  it('checks the tag and the release after the title, and changes nothing', () => {
    const index = release.steps.findIndex((s) => s.name === 'Tag and release notes are right')
    const step = release.steps[index]!
    expect(index).toBe(release.steps.findIndex((s) => s.name === 'Release notes in the house format') + 1)
    expect(step.if).toBe("steps.changesets.outputs.published == 'true'")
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
// with package.json and .changeset, and a fake npm first on PATH, so nothing goes to the network.
const execFileAsync = promisify(execFile)
const EMPTY = '---\n---\n\nDocs only.\n'
const REAL = "---\n'market-data-sanity-checker': patch\n---\n\nFix.\n"
const NPM: Record<string, string> = {
  success: 'echo 1.2.3',
  E404: 'echo "npm error code E404" >&2; echo "npm error 404 No match found for version 1.2.3" >&2; exit 1',
  network: 'echo "npm error code ECONNRESET" >&2; echo "npm error network aborted" >&2; exit 1',
}

async function runDecide(files: Record<string, string>, npm: keyof typeof NPM) {
  const dir = await mkdtemp(join(tmpdir(), 'mdsc-release-'))
  try {
    await mkdir(join(dir, '.changeset'))
    await mkdir(join(dir, 'bin'))
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'market-data-sanity-checker', version: '1.2.3' }))
    await writeFile(join(dir, '.changeset', 'README.md'), '# Changesets\n')
    await writeFile(join(dir, '.changeset', 'config.json'), '{}\n')
    for (const [name, text] of Object.entries(files)) await writeFile(join(dir, '.changeset', name), text)
    await writeFile(join(dir, 'bin', 'npm'), `#!/bin/sh\n${NPM[npm]}\n`)
    await chmod(join(dir, 'bin', 'npm'), 0o755)
    const script = join(dir, 'decide.sh')
    await writeFile(script, decide.run!)
    const output = join(dir, 'output.txt')
    await writeFile(output, '')
    const env = { PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`, GITHUB_OUTPUT: output }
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
    return { code, stdout, outputs }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe.skipIf(process.platform === 'win32')('release workflow decide step, on fixtures', () => {
  it('ignores an empty changeset alone when the version is on npm', async () => {
    const result = await runDecide({ 'empty.md': EMPTY }, 'success')
    expect(result.code).toBe(0)
    expect(result.outputs).toEqual({ pending: 'false', unpublished: 'false' })
    expect(result.stdout).toContain('pending changesets: 0 (1 ignored as empty)')
  })

  it('treats blank lines inside the front matter as empty, as changesets does', async () => {
    const result = await runDecide({ 'blank.md': '---\n\n  \n---\n\nDocs only.\n' }, 'success')
    expect(result.code).toBe(0)
    expect(result.outputs).toEqual({ pending: 'false', unpublished: 'false' })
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
    expect(result.outputs).toEqual({ pending: 'true', unpublished: 'true' })
    expect(result.stdout).not.toContain('::error::')
    expect(result.stdout).toContain('pending changesets: 1 (1 ignored as empty)')
  })

  it('counts a real changeset as pending', async () => {
    const result = await runDecide({ 'real.md': REAL }, 'success')
    expect(result.code).toBe(0)
    expect(result.outputs).toEqual({ pending: 'true', unpublished: 'false' })
  })

  it('fails on a registry or network error instead of treating it as not published', async () => {
    const result = await runDecide({ 'real.md': REAL }, 'network')
    expect(result.code).not.toBe(0)
    expect(result.outputs).toEqual({})
    expect(result.stdout).toContain('::error::Could not read market-data-sanity-checker@1.2.3 from the npm registry')
    expect(result.stdout).toContain('npm error code ECONNRESET')
  })
})

// The tag step's shell, with a fake git (ls-remote output), gh and pnpm first on PATH.
async function runTagCheck(lsRemote: string, sha: string) {
  const dir = await mkdtemp(join(tmpdir(), 'mdsc-tag-'))
  try {
    await mkdir(join(dir, 'bin'))
    await writeFile(join(dir, 'refs.txt'), lsRemote)
    const fakes = { git: `cat "${join(dir, 'refs.txt')}"`, gh: 'echo \'{"name":"v1.2.3 — x","body":"x"}\'', pnpm: 'echo "pnpm $*"' }
    for (const [name, body] of Object.entries(fakes)) {
      await writeFile(join(dir, 'bin', name), `#!/bin/sh\n${body}\n`)
      await chmod(join(dir, 'bin', name), 0o755)
    }
    const step = release.steps.find((s) => s.name === 'Tag and release notes are right')!
    await writeFile(join(dir, 'step.sh'), step.run!)
    const env = { PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`, GITHUB_SHA: sha, PUBLISHED: '[{"name":"market-data-sanity-checker","version":"1.2.3"}]' }
    try {
      const { stdout } = await execFileAsync('bash', ['-e', join(dir, 'step.sh')], { cwd: dir, env })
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
  it('accepts a lightweight tag on the published commit and runs the check', async () => {
    const result = await runTagCheck(`${COMMIT}\trefs/tags/v1.2.3\n`, COMMIT)
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('pnpm -s release-notes check 1.2.3 release.json')
  })
  it('accepts an annotated tag whose commit is the published one', async () => {
    expect((await runTagCheck(`${TAG_OBJECT}\trefs/tags/v1.2.3\n${COMMIT}\trefs/tags/v1.2.3^{}\n`, COMMIT)).code).toBe(0)
  })
  it.each([
    ['a lightweight tag on another commit', `${OTHER}\trefs/tags/v1.2.3\n`, 'points at'],
    ['an annotated tag on another commit', `${COMMIT}\trefs/tags/v1.2.3\n${OTHER}\trefs/tags/v1.2.3^{}\n`, 'points at'],
    ['no tag', '', 'is not a tag on origin'],
  ])('fails on %s', async (_, refs, message) => {
    const result = await runTagCheck(refs, COMMIT)
    expect(result.code).not.toBe(0)
    expect(result.stdout).toContain(message)
    expect(result.stdout).not.toContain('release-notes check')
  })
})
