// .github/workflows/issue-assign.yml and take-reminder.yml: they run main's own scripts with minimal
// permissions and keep event data out of the shell; every issue is claimed the same way.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseDocument } from 'yaml'
import { describe, expect, it } from 'vitest'

interface Step { uses?: string; with?: Record<string, unknown>; run?: string; env?: Record<string, string> }
function load(name: string) {
  const path = fileURLToPath(new URL(`../.github/workflows/${name}`, import.meta.url))
  const document = parseDocument(readFileSync(path, 'utf8'), { uniqueKeys: true })
  return { document, workflow: document.toJS(), text: readFileSync(path, 'utf8') }
}
// Any full commit SHA, so a reviewed version bump needs no edit here; a tag or a branch still fails.
const CHECKOUT = /^actions\/checkout@[0-9a-f]{40}$/
const ALLOWED = /^actions\/(checkout|setup-node)@[0-9a-f]{40}$/

function runsOnlyMainsScripts(steps: Step[], script: string) {
  const checkouts = steps.filter((s) => s.uses?.startsWith('actions/checkout@'))
  expect(checkouts).toHaveLength(1)
  expect(checkouts[0]!.uses).toMatch(CHECKOUT)
  expect(checkouts[0]!.with).toEqual({ ref: 'main', 'persist-credentials': false })
  for (const s of steps) {
    if (s.uses) expect(s.uses).toMatch(ALLOWED)
    // No expression inside a run script, no pull request code and no dependency install.
    expect(s.run ?? '').not.toContain('${{')
    expect(s.run ?? '').not.toMatch(/\b(pnpm|npm|npx|yarn)\b/)
  }
  expect(steps.filter((s) => s.run).map((s) => s.run!.trim())).toEqual([`node ${script}`])
}

describe('issue-assign workflow contract', () => {
  const { document, workflow, text } = load('issue-assign.yml')
  const job = workflow.jobs.assign
  const steps = job.steps as Step[]
  const handler = steps.find((s) => s.run)!

  it('runs on new issue comments only, with no default permissions', () => {
    expect(document.errors).toEqual([])
    expect(workflow.on).toEqual({ issue_comment: { types: ['created'] } })
    expect(workflow.permissions).toEqual({})
    expect(job.permissions).toEqual({ contents: 'read', issues: 'write' })
    expect(job.if).toContain('!github.event.issue.pull_request')
    expect(job.if).toContain("github.event.issue.state == 'open'")
    expect(job.if).toContain("github.event.comment.user.type == 'User'")
  })

  it('checks out main only, without persisted credentials, and runs no pull request code', () => {
    expect(text).not.toMatch(/github\.event\.pull_request|head_ref|head\.sha|refs\/pull/)
    runsOnlyMainsScripts(steps, 'scripts/issue-assign.mjs')
  })

  it('passes event data only through env and leaves the comment text to the event file', () => {
    expect(handler.env).toEqual({
      GH_TOKEN: '${{ github.token }}',
      REPO: '${{ github.repository }}',
      ISSUE: '${{ github.event.issue.number }}',
      AUTHOR: '${{ github.event.comment.user.login }}',
    })
    expect(handler.env!.BODY).toBeUndefined()
    for (const value of Object.values(handler.env!)) expect(value).not.toContain('comment.body')
  })

  it('orders runs per issue at job level, so a skipped comment never replaces a waiting /take', () => {
    expect(workflow.concurrency).toBeUndefined()
    expect(job.concurrency).toEqual({ group: 'issue-assign-${{ github.event.issue.number }}', 'cancel-in-progress': false })
    expect(job.if).toContain("contains(github.event.comment.body, '/take')")
    expect(job.if).toContain("contains(github.event.comment.body, '/release')")
  })

  it('claims every issue the same way: no exception by type or label', () => {
    expect(handler.env!.ISSUE_TYPE).toBeUndefined()
    expect(handler.env!.LABELS).toBeUndefined()
    expect(job.if).not.toMatch(/label|type\.name|issue\.type/)
    const script = readFileSync(new URL('../scripts/lib/issue-assign.mjs', import.meta.url), 'utf8')
    expect(script).not.toContain('no need to claim')
    expect(script).not.toMatch(/labels|\.type\b/)
  })
})

describe('take-reminder workflow contract', () => {
  const { document, workflow } = load('take-reminder.yml')
  const job = workflow.jobs.remind
  const steps = job.steps as Step[]

  it('runs once a day off the hour, or by hand', () => {
    expect(document.errors).toEqual([])
    expect(Object.keys(workflow.on).sort()).toEqual(['schedule', 'workflow_dispatch'])
    expect(workflow.on.schedule).toHaveLength(1)
    const [minute, hour, ...rest] = (workflow.on.schedule[0].cron as string).split(' ')
    expect(Number(minute)).toBeGreaterThan(0)
    expect(Number.isInteger(Number(hour))).toBe(true)
    expect(rest).toEqual(['*', '*', '*'])
  })

  it('has minimal permissions and runs only main\'s script', () => {
    expect(workflow.permissions).toEqual({})
    expect(job.permissions).toEqual({ contents: 'read', issues: 'write' })
    runsOnlyMainsScripts(steps, 'scripts/take-reminder.mjs')
    expect(steps.find((s) => s.run)!.env).toEqual({
      GH_TOKEN: '${{ github.token }}',
      REPO: '${{ github.repository }}',
      TAKE_REMINDER_MODE: '${{ vars.TAKE_REMINDER_MODE }}',
    })
  })
})
