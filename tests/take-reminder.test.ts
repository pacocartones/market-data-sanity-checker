// scripts/lib/take-reminder.mjs: one reminder per assignment after 7 days, with every GitHub call simulated.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  MAX_COMMENTS, evaluate, marker, parseMaintainers, parseMode, reminderText, runReminder, summary,
  type ReminderGitHub, type ReminderIssue,
} from '../scripts/lib/take-reminder.mjs'

const NOW = Date.parse('2026-11-29T12:00:00Z')
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString()
const maintainers = parseMaintainers(readFileSync(new URL('../MAINTAINERS.md', import.meta.url), 'utf8'))

const assigned = (id: number, login: string, days: number) => ({ id, event: 'assigned', created_at: daysAgo(days), assignee: { login }, actor: { login: 'github-actions[bot]' } })
const commented = (login: string, days: number, body = 'working on it') => ({ id: 1, event: 'commented', created_at: daysAgo(days), user: { login }, actor: { login }, body })
const crossRef = (login: string, days: number, extra: Record<string, unknown> = {}) => ({
  event: 'cross-referenced', created_at: daysAgo(days),
  source: { type: 'issue', issue: { number: 900, user: { login }, state: 'open', created_at: daysAgo(days), pull_request: { merged_at: null }, ...extra } },
})
const issue = (number: number, login = 'alice', labels: string[] = []): ReminderIssue => ({ number, title: `Issue ${number}`, labels: labels.map((name) => ({ name })), assignees: [{ login }] })
const check = (timeline: unknown[], i: ReminderIssue = issue(1)) => evaluate({ issue: i, login: i.assignees![0]!.login, timeline, now: NOW, maintainers })

describe('the reminder text', () => {
  it('is exactly the approved paragraph, then the hidden marker on its own line', () => {
    expect(reminderText('alice', 42)).toBe(
      "@alice this issue has been assigned to you for a week and we don't see a pull request for it yet. If you're working on it, a draft pull request or a short comment here is enough. If you can't continue, comment `/release` and it's free for someone else. Thanks!\n<!-- take-reminder: assigned-event 42 -->",
    )
  })
})

describe('evaluate: each condition on its own', () => {
  it('reminds after 7 days with nothing from the assignee', () => {
    expect(check([assigned(42, 'alice', 7)])).toEqual({ remind: true, eventId: 42, assignedAt: daysAgo(7) })
  })
  it('not before 7 days', () => {
    expect(check([assigned(42, 'alice', 6.9)])).toMatchObject({ remind: false, reason: 'assigned less than 7 days ago' })
  })
  it('not with an open or merged pull request by the assignee opened after the assignment', () => {
    expect(check([assigned(42, 'alice', 9), crossRef('alice', 3)])).toMatchObject({ remind: false })
    expect(check([assigned(42, 'alice', 9), crossRef('alice', 3, { state: 'closed', pull_request: { merged_at: daysAgo(1) } })])).toMatchObject({ remind: false })
  })
  it('still reminds for a closed unmerged pull request or a plain issue reference', () => {
    expect(check([assigned(42, 'alice', 9), crossRef('alice', 3, { state: 'closed' })]).remind).toBe(true)
    expect(check([assigned(42, 'alice', 9), crossRef('alice', 3, { pull_request: undefined })]).remind).toBe(true)
  })
  it('an open pull request opened before the assignment counts', () => {
    expect(check([crossRef('alice', 12), assigned(42, 'alice', 9)])).toMatchObject({ remind: false, reason: 'pull request by the assignee' })
  })
  it('a pull request merged before the assignment does not count', () => {
    expect(check([crossRef('alice', 12, { state: 'closed', pull_request: { merged_at: daysAgo(10) } }), assigned(42, 'alice', 9)]).remind).toBe(true)
  })
  it('a pull request opened before the assignment and merged after it counts', () => {
    expect(check([crossRef('alice', 12, { state: 'closed', pull_request: { merged_at: daysAgo(3) } }), assigned(42, 'alice', 9)]))
      .toMatchObject({ remind: false, reason: 'pull request by the assignee' })
  })
  it('a pull request closed without merging never counts, whenever it was opened', () => {
    expect(check([crossRef('alice', 12, { state: 'closed' }), assigned(42, 'alice', 9)]).remind).toBe(true)
    expect(check([assigned(42, 'alice', 9), crossRef('alice', 3, { state: 'closed' })]).remind).toBe(true)
  })
  it('a pull request by somebody else does not count', () => {
    expect(check([assigned(42, 'alice', 9), crossRef('bob', 3)]).remind).toBe(true)
  })
  it('not when the assignee commented since the assignment; a comment before it does not count', () => {
    expect(check([assigned(42, 'alice', 9), commented('alice', 2)])).toMatchObject({ remind: false, reason: 'assignee commented since the assignment' })
    expect(check([commented('alice', 10), assigned(42, 'alice', 9), commented('bob', 2)]).remind).toBe(true)
  })
  it('not with the label blocked or tracker', () => {
    expect(check([assigned(42, 'alice', 9)], issue(1, 'alice', ['blocked']))).toMatchObject({ remind: false, reason: 'label blocked' })
    expect(check([assigned(42, 'alice', 9)], issue(1, 'alice', ['tracker']))).toMatchObject({ remind: false, reason: 'label tracker' })
  })
  it('not for a maintainer', () => {
    expect(maintainers.has('pacocartones')).toBe(true)
    expect(check([assigned(42, 'pacocartones', 30)], issue(1, 'pacocartones'))).toMatchObject({ remind: false, reason: 'maintainer' })
  })
  it('once per assignment: the marker of that assigned event stops a second reminder', () => {
    expect(check([assigned(42, 'alice', 20), commented('github-actions[bot]', 12, reminderText('alice', 42))]))
      .toMatchObject({ remind: false, reason: 'already reminded' })
  })
  it('a reassignment after a reminder starts a new week with a new marker', () => {
    const before = [assigned(42, 'alice', 20), commented('github-actions[bot]', 12, reminderText('alice', 42)), { event: 'unassigned', created_at: daysAgo(11), assignee: { login: 'alice' } }]
    expect(check([...before, assigned(77, 'alice', 3)])).toMatchObject({ remind: false, reason: 'assigned less than 7 days ago' })
    expect(check([...before, assigned(77, 'alice', 8)])).toEqual({ remind: true, eventId: 77, assignedAt: daysAgo(8) })
    expect(marker(77)).not.toBe(marker(42))
  })
})

function fakeGitHub(issues: ReminderIssue[], timelines: Record<number, unknown[]>) {
  const calls = { list: 0, timeline: [] as number[], comments: [] as Array<{ number: number; body: string }> }
  const gh: ReminderGitHub = {
    listAssignedOpenIssues: async () => { calls.list++; return issues },
    timeline: async (n) => { calls.timeline.push(n); return timelines[n] ?? [] },
    comment: async (number, body) => { calls.comments.push({ number, body }) },
  }
  return { gh, calls }
}

describe('runReminder', () => {
  const issues = [issue(1), issue(2, 'bob'), issue(3, 'pacocartones'), issue(4, 'carol', ['blocked']), { ...issue(5), pull_request: {} }]
  const timelines = { 1: [assigned(10, 'alice', 8)], 2: [assigned(20, 'bob', 9)], 3: [assigned(30, 'pacocartones', 30)], 4: [assigned(40, 'carol', 30)] }

  it('mode on: posts one comment per due issue, oldest first, with one list and one timeline per eligible issue', async () => {
    const { gh, calls } = fakeGitHub(issues, timelines)
    const result = await runReminder({ mode: 'on', now: NOW, maintainers }, gh)
    expect(calls.list).toBe(1)
    expect(calls.timeline).toEqual([1, 2])
    expect(calls.comments).toEqual([{ number: 2, body: reminderText('bob', 20) }, { number: 1, body: reminderText('alice', 10) }])
    expect(result.posted.map((d) => d.number)).toEqual([2, 1])
  })

  it('mode shadow: lists in the summary and posts nothing', async () => {
    const { gh, calls } = fakeGitHub(issues, timelines)
    const result = await runReminder({ mode: 'shadow', now: NOW, maintainers }, gh)
    expect(calls.comments).toEqual([])
    expect(result.due.map((d) => d.number)).toEqual([2, 1])
    expect(summary(result)).toBe(`## Take reminder (shadow)\n\n- #2 @bob, assigned ${daysAgo(9)}: would remind\n- #1 @alice, assigned ${daysAgo(8)}: would remind\n`)
  })

  it('any other mode does nothing, not even a read', async () => {
    for (const value of [undefined, '', 'off', 'ON', 'true']) {
      const { gh, calls } = fakeGitHub(issues, timelines)
      const result = await runReminder({ mode: parseMode(value), now: NOW, maintainers }, gh)
      expect(result).toEqual({ mode: 'off', due: [], posted: [] })
      expect(calls).toEqual({ list: 0, timeline: [], comments: [] })
      expect(summary(result)).toContain('nothing was checked')
    }
  })

  it('posts at most 10 comments per run, oldest assignments first', async () => {
    const many = Array.from({ length: 13 }, (_, i) => issue(100 + i, `user${i}`))
    const lines = Object.fromEntries(many.map((m, i) => [m.number, [assigned(500 + i, `user${i}`, 8 + i)]]))
    const { gh, calls } = fakeGitHub(many, lines)
    const result = await runReminder({ mode: 'on', now: NOW, maintainers }, gh)
    expect(MAX_COMMENTS).toBe(10)
    expect(calls.comments).toHaveLength(10)
    expect(calls.comments.map((c) => c.number)).toEqual([112, 111, 110, 109, 108, 107, 106, 105, 104, 103])
    expect(result.due).toHaveLength(13)
    expect(summary(result)).toContain('#100 @user0, assigned ' + daysAgo(8) + ': over the cap, next run')
  })

  it('never unassigns, closes or labels: the only write is a comment', async () => {
    const { gh } = fakeGitHub(issues, timelines)
    expect(Object.keys(gh).sort()).toEqual(['comment', 'listAssignedOpenIssues', 'timeline'])
  })
})
