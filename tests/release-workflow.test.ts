// .github/workflows/release.yml: the Version Packages pull request opens without the release
// environment; publishing to npm stays behind it, and the two never share a concurrency group.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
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
const changesets = (job: Job) => job.steps.find((step) => step.uses?.startsWith('changesets/action@'))!

describe('release workflow contract', () => {
  it('has unambiguous YAML, runs on main and grants nothing at workflow level', () => {
    expect(document.errors).toEqual([])
    expect(workflow.on).toEqual({ push: { branches: ['main'] } })
    expect(workflow.permissions).toEqual({})
    expect(workflow.env).toBeUndefined()
    expect(Object.keys(workflow.jobs)).toEqual(['check', 'version-pr', 'release'])
  })

  it('decides pending and unpublished separately, without credentials', () => {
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
    expect(gate.run).toContain('changeset-release/main')
    expect(gate.run).toContain('check_name=release-reason%20/%20Release%20reason&filter=all&per_page=100')
    expect(gate.run).toContain('max_by(.id)')
    expect(gate.run).toContain('milestone="v${version%%-*}"')
    expect(check.environment).toBeUndefined()
    expect(check.permissions).not.toHaveProperty('id-token')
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
