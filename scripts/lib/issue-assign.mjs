// Decisions for "/take" and "/release" in issue comments (.github/workflows/issue-assign.yml).
// No I/O of its own: every GitHub call is passed in as `gh`, so tests drive it without network.
import { setTimeout as sleep } from 'node:timers/promises'

export const MAX_OPEN = 2
/** Extra reads of an `assigned` event the API does not return yet, and the pause before each. */
export const EVENT_RETRIES = 3
export const EVENT_RETRY_MS = 2000

export const messages = {
  alreadyAssigned: (author, assignee) =>
    `@${author} this issue is already assigned to @${assignee}. Any other open issue without an assignee is free.`,
  limit: (author, open) =>
    `@${author} you already have ${open} open issues assigned. Finish or /release one of them first.`,
  assigned: (author) =>
    `@${author} assigned to you. If you can't continue, comment \`/release\`; an assigned issue with no activity for two weeks may be offered to someone else after a ping.`,
  released: (author) => `@${author} released, thanks for saying so. The issue is free again.`,
  notYours: (author) => `@${author} this issue isn't assigned to you, so there was nothing to release.`,
  alreadyYours: (author) => `@${author} this issue is already assigned to you. If you can't continue, comment \`/release\`.`,
}

/** The command is the first word of the first line, in any case; anything else is not a command. */
export function parseCommand(body) {
  const firstLine = String(body ?? '').split('\n')[0].replace(/\r/g, '')
  const word = (firstLine.trim().split(/\s+/)[0] ?? '').toLowerCase()
  return word === '/take' || word === '/release' ? word : null
}

/**
 * The comment text of an issue_comment event, from the text of the event file (undefined when it
 * could not be read). The errors never quote the file: the job fails and nothing is assigned.
 */
export function commentBodyFromEvent(eventText) {
  if (typeof eventText !== 'string') throw new Error('issue-assign: the event file is missing or unreadable')
  let event
  let parsed = false
  try {
    event = JSON.parse(eventText)
    parsed = true
  } catch {
    // The parser's message quotes part of the input, so it is neither kept nor passed as cause.
  }
  if (!parsed) throw new Error('issue-assign: the event file is not valid JSON')
  const body = event?.comment?.body
  if (typeof body !== 'string') throw new Error('issue-assign: the event file has no string at .comment.body')
  return body
}

/**
 * The issues a person keeps when they hold more than MAX_OPEN: the first MAX_OPEN by the time of
 * their latest `assigned` event. Ties in the same second go by the event id (GitHub numbers events in
 * the order it creates them), then by issue number. Every issue must have its event: handleComment
 * fails rather than guess the order of an issue it cannot date.
 * @param {Array<{ number: number, assignedAt: string, eventId: number }>} issues
 */
export function keptIssues(issues, max = MAX_OPEN) {
  return [...issues]
    .sort((a, b) => Date.parse(a.assignedAt) - Date.parse(b.assignedAt) || a.eventId - b.eventId || a.number - b.number)
    .slice(0, max)
    .map((i) => i.number)
}

/** The latest `assigned` event of `login` in a list of issue events or timeline items. */
export function latestAssignedEvent(events, login) {
  let latest = null
  for (const e of events ?? []) {
    if (e?.event !== 'assigned' || !sameLogin(e.assignee?.login, login)) continue
    if (!latest || Date.parse(e.created_at) > Date.parse(latest.created_at) ||
        (Date.parse(e.created_at) === Date.parse(latest.created_at) && e.id > latest.id)) latest = e
  }
  return latest
}

export function sameLogin(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase()
}

/**
 * Handle one comment. `gh` provides:
 *   getIssue(number) -> { number, state, pull_request?, assignees: [{ login }] }
 *   listOpenAssigned(login) -> [{ number, pull_request? }]   (open issues assigned to login)
 *   assignedEvent(number, login) -> { id, created_at } | null  (latest `assigned` event of login)
 *   addAssignee(number, login), removeAssignee(number, login), comment(number, body)
 * `pause(ms)` waits before reading a missing `assigned` event again; tests pass one that does not wait.
 * Returns a short description of what happened, for the job log.
 */
export async function handleComment({ issue, author, body }, gh, { pause = sleep } = {}) {
  const command = parseCommand(body)
  if (!command) return 'not a command'
  const current = await gh.getIssue(issue)
  if (current.state !== 'open' || current.pull_request) return 'not an open issue'
  const assignees = (current.assignees ?? []).map((a) => a.login)
  const mine = assignees.some((a) => sameLogin(a, author))

  if (command === '/release') {
    if (!mine) {
      await gh.comment(issue, messages.notYours(author))
      return 'release: not assigned'
    }
    await gh.removeAssignee(issue, author)
    await gh.comment(issue, messages.released(author))
    return 'released'
  }

  if (mine) {
    await gh.comment(issue, messages.alreadyYours(author))
    return 'take: already assigned to the author'
  }
  if (assignees.length > 0) {
    await gh.comment(issue, messages.alreadyAssigned(author, assignees[0]))
    return 'take: assigned to someone else'
  }
  const before = await openIssues(gh, author)
  if (before.length >= MAX_OPEN) {
    await gh.comment(issue, messages.limit(author, before.length))
    return 'take: over the limit'
  }

  await gh.addAssignee(issue, author)
  // Runs for different issues are parallel, so count again now that this one is assigned.
  let after
  let undone = false
  try {
    after = await openIssues(gh, author)
    if (!after.includes(issue)) after.push(issue)
    if (after.length > MAX_OPEN) {
      const dated = []
      for (const number of after) {
        const event = await datedEvent(gh, number, author, pause)
        dated.push({ number, assignedAt: event.created_at, eventId: event.id })
      }
      if (!keptIssues(dated).includes(issue)) {
        await gh.removeAssignee(issue, author)
        undone = true
      }
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`issue-assign: #${issue} was assigned to @${author} but the check after assigning failed, so no reply was posted; check the assignment and the limit by hand (${reason})`, { cause: error })
  }
  if (undone) {
    try {
      await gh.comment(issue, messages.limit(author, after.length - 1))
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`issue-assign: #${issue} was unassigned from @${author} again because the recount found them over the limit, but the limit reply could not be posted; tell them by hand (${reason})`, { cause: error })
    }
    return 'take: undone, over the limit after the recount'
  }
  await gh.comment(issue, messages.assigned(author))
  return 'take: assigned'
}

async function openIssues(gh, login) {
  return (await gh.listOpenAssigned(login)).filter((i) => !i.pull_request).map((i) => i.number)
}

/** The `assigned` event of `login` on an issue, read again up to EVENT_RETRIES times while missing. */
async function datedEvent(gh, number, login, pause) {
  let event = await gh.assignedEvent(number, login)
  for (let retry = 0; !event && retry < EVENT_RETRIES; retry++) {
    await pause(EVENT_RETRY_MS)
    event = await gh.assignedEvent(number, login)
  }
  if (!event) throw new Error(`no assigned event of @${login} on #${number} after ${EVENT_RETRIES + 1} reads, so the order of the assignments is unknown`)
  return event
}
