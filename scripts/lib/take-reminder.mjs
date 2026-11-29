// Decisions for the reminder on claimed issues (.github/workflows/take-reminder.yml).
// No I/O of its own: every GitHub call is passed in as `gh`, so tests drive it without network.
import { latestAssignedEvent, sameLogin } from './issue-assign.mjs'

export const REMINDER_DAYS = 7
export const MAX_COMMENTS = 10
export const SKIP_LABELS = ['blocked', 'tracker']
const DAY = 24 * 60 * 60 * 1000

export const marker = (eventId) => `<!-- take-reminder: assigned-event ${eventId} -->`

export function reminderText(login, eventId) {
  return `@${login} this issue has been assigned to you for a week and we don't see a pull request for it yet. If you're working on it, a draft pull request or a short comment here is enough. If you can't continue, comment \`/release\` and it's free for someone else. Thanks!\n${marker(eventId)}`
}

/** GitHub IDs (`@login`) in the tables of MAINTAINERS.md. */
export function parseMaintainers(markdown) {
  const logins = new Set()
  for (const line of String(markdown).split('\n')) {
    if (!line.trimStart().startsWith('|')) continue
    for (const m of line.matchAll(/@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))/g)) logins.add(m[1].toLowerCase())
  }
  return logins
}

/** `on` posts, `shadow` only lists, anything else (including unset) does nothing. */
export function parseMode(value) {
  return value === 'on' || value === 'shadow' ? value : 'off'
}

/**
 * Whether `login` should be reminded on this issue, given its timeline.
 * Returns { remind: true, eventId, assignedAt } or { remind: false, reason }.
 */
export function evaluate({ issue, login, timeline, now, maintainers }) {
  if (maintainers.has(String(login).toLowerCase())) return { remind: false, reason: 'maintainer' }
  const labels = (issue.labels ?? []).map((l) => String(typeof l === 'string' ? l : l.name).toLowerCase())
  const skip = SKIP_LABELS.find((l) => labels.includes(l))
  if (skip) return { remind: false, reason: `label ${skip}` }
  const assigned = latestAssignedEvent(timeline, login)
  if (!assigned) return { remind: false, reason: 'no assigned event' }
  const eventId = assigned.id
  const since = Date.parse(assigned.created_at)
  const comments = timeline.filter((e) => e?.event === 'commented')
  if (comments.some((c) => String(c.body ?? '').includes(marker(eventId)))) return { remind: false, reason: 'already reminded' }
  if (now - since < REMINDER_DAYS * DAY) return { remind: false, reason: 'assigned less than 7 days ago' }
  const pullRequest = timeline.some((e) => {
    const pr = e?.event === 'cross-referenced' ? e.source?.issue : null
    if (!pr?.pull_request || !sameLogin(pr.user?.login, login)) return false
    // Open: counts whenever it was opened. Merged: only at or after the assignment. Closed: never.
    if (pr.state === 'open') return true
    const mergedAt = pr.pull_request.merged_at
    return Boolean(mergedAt) && Date.parse(mergedAt) >= since
  })
  if (pullRequest) return { remind: false, reason: 'pull request by the assignee' }
  const spoke = comments.some((c) => sameLogin(c.user?.login ?? c.actor?.login, login) && Date.parse(c.created_at) >= since)
  if (spoke) return { remind: false, reason: 'assignee commented since the assignment' }
  return { remind: true, eventId, assignedAt: assigned.created_at }
}

/**
 * One run. `gh` provides:
 *   listAssignedOpenIssues() -> [{ number, title, labels, assignees: [{ login }], pull_request? }]
 *   timeline(number) -> timeline items of the issue
 *   comment(number, body)
 * Returns { mode, due: [...], posted: [...] } where due is every issue that needs a reminder,
 * oldest assignment first, and posted the ones commented on in this run (at most MAX_COMMENTS).
 */
export async function runReminder({ mode, now, maintainers }, gh) {
  if (mode !== 'on' && mode !== 'shadow') return { mode: 'off', due: [], posted: [] }
  const due = []
  for (const issue of await gh.listAssignedOpenIssues()) {
    if (issue.pull_request) continue
    const logins = (issue.assignees ?? []).map((a) => a.login)
      .filter((l) => !maintainers.has(String(l).toLowerCase()))
    const labels = (issue.labels ?? []).map((l) => String(typeof l === 'string' ? l : l.name).toLowerCase())
    if (logins.length === 0 || SKIP_LABELS.some((l) => labels.includes(l))) continue
    const timeline = await gh.timeline(issue.number)
    for (const login of logins) {
      const result = evaluate({ issue, login, timeline, now, maintainers })
      if (result.remind) due.push({ number: issue.number, title: issue.title, login, eventId: result.eventId, assignedAt: result.assignedAt })
    }
  }
  due.sort((a, b) => Date.parse(a.assignedAt) - Date.parse(b.assignedAt) || a.number - b.number)
  const batch = due.slice(0, MAX_COMMENTS)
  const posted = []
  if (mode === 'on') {
    for (const item of batch) {
      await gh.comment(item.number, reminderText(item.login, item.eventId))
      posted.push(item)
    }
  }
  return { mode, due, posted }
}

/** Markdown for the job summary. */
export function summary({ mode, due, posted }) {
  if (mode === 'off') return 'Take reminder: TAKE_REMINDER_MODE is not `on` or `shadow`, so nothing was checked.\n'
  const lines = [`## Take reminder (${mode})`, '']
  if (due.length === 0) lines.push('No assigned issue needs a reminder.')
  for (const [i, d] of due.entries()) {
    const state = mode === 'on' ? (i < posted.length ? 'reminded' : 'over the cap, next run') : (i < MAX_COMMENTS ? 'would remind' : 'over the cap')
    lines.push(`- #${d.number} @${d.login}, assigned ${d.assignedAt}: ${state}`)
  }
  return lines.join('\n') + '\n'
}
