// scripts/lib/issue-assign.mjs: /take and /release decisions, with every GitHub call simulated.
import { describe, expect, it } from 'vitest'
import { EVENT_RETRIES, EVENT_RETRY_MS, handleComment, keptIssues, messages, parseCommand, type IssueAssignGitHub } from '../scripts/lib/issue-assign.mjs'

interface FakeIssue { number: number; state: string; pull_request?: unknown; type?: { name: string } | null; labels?: string[]; assignees: string[] }
interface FakeEvent { id: number; event: string; created_at: string; assignee: { login: string } }

/** An in-memory repository: issues, assigned events (one clock, increasing ids) and posted comments. */
class FakeGitHub {
  issues = new Map<number, FakeIssue>()
  events = new Map<number, FakeEvent[]>()
  comments: Array<{ issue: number; body: string }> = []
  removed: Array<{ issue: number; login: string }> = []
  nextId = 1000
  clock = Date.parse('2026-11-29T12:00:00Z')
  calls: string[] = []

  add(number: number, init: Partial<FakeIssue> = {}) {
    this.issues.set(number, { number, state: 'open', assignees: [], ...init })
    this.events.set(number, [])
    for (const login of init.assignees ?? []) this.recordAssigned(number, login)
    return this
  }
  recordAssigned(number: number, login: string) {
    this.events.get(number)!.push({ id: this.nextId++, event: 'assigned', created_at: new Date(this.clock).toISOString(), assignee: { login } })
  }
  /** A maintainer's assignment, outside any /take run. */
  assign(number: number, login: string) {
    this.issues.get(number)!.assignees.push(login)
    this.recordAssigned(number, login)
  }
  assignedTo(login: string) {
    return [...this.issues.values()].filter((i) => i.state === 'open' && i.assignees.includes(login)).map((i) => i.number).sort((a, b) => a - b)
  }
  api(): IssueAssignGitHub {
    return {
      getIssue: async (n) => {
        this.calls.push(`getIssue ${n}`)
        const i = this.issues.get(n)!
        return { ...i, assignees: i.assignees.map((login) => ({ login })) }
      },
      listOpenAssigned: async (login) => {
        this.calls.push(`list ${login}`)
        return [...this.issues.values()].filter((i) => i.state === 'open' && i.assignees.includes(login)).map((i) => ({ number: i.number, pull_request: i.pull_request }))
      },
      assignedEvent: async (n, login) => {
        this.calls.push(`events ${n}`)
        const list = this.events.get(n)!.filter((e) => e.assignee.login === login)
        return list[list.length - 1] ?? null
      },
      addAssignee: async (n, login) => {
        this.calls.push(`add ${n}`)
        this.assign(n, login)
      },
      removeAssignee: async (n, login) => {
        this.calls.push(`remove ${n}`)
        const i = this.issues.get(n)!
        i.assignees = i.assignees.filter((a) => a !== login)
        this.removed.push({ issue: n, login })
      },
      comment: async (n, body) => {
        this.calls.push(`comment ${n}`)
        this.comments.push({ issue: n, body })
      },
    }
  }
}

const take = (gh: FakeGitHub, issue: number, author: string, body = '/take') => handleComment({ issue, author, body }, gh.api())

describe('parseCommand', () => {
  it('takes the first word of the first line, in any case', () => {
    expect(parseCommand('/take')).toBe('/take')
    expect(parseCommand('  /TAKE please\nmore')).toBe('/take')
    expect(parseCommand('/release\r\n')).toBe('/release')
    expect(parseCommand('please /take')).toBeNull()
    expect(parseCommand('/taken')).toBeNull()
    expect(parseCommand('hello\n/take')).toBeNull()
    expect(parseCommand('')).toBeNull()
  })
})

describe('keptIssues', () => {
  it('keeps the first two by assignment time, then event id, then issue number', () => {
    expect(keptIssues([
      { number: 1, assignedAt: '2026-11-29T12:00:02Z', eventId: 5 },
      { number: 2, assignedAt: '2026-11-29T12:00:01Z', eventId: 9 },
      { number: 3, assignedAt: '2026-11-29T12:00:01Z', eventId: 8 },
    ])).toEqual([3, 2])
  })
})

describe('/take and /release', () => {
  it('assigns a free issue and replies with the exact words', async () => {
    const gh = new FakeGitHub().add(1)
    expect(await take(gh, 1, 'alice')).toBe('take: assigned')
    expect(gh.assignedTo('alice')).toEqual([1])
    expect(gh.comments).toEqual([{ issue: 1, body: "@alice assigned to you. If you can't continue, comment `/release`; an assigned issue with no activity for two weeks may be offered to someone else after a ping." }])
  })

  it('two people on one issue: the second is told who has it', async () => {
    const gh = new FakeGitHub().add(1, { labels: ['good first issue'] })
    await take(gh, 1, 'alice')
    await take(gh, 1, 'bob')
    expect(gh.issues.get(1)!.assignees).toEqual(['alice'])
    expect(gh.comments[1]).toEqual({ issue: 1, body: '@bob this issue is already assigned to @alice. Any other issue labelled `good first issue` without an assignee is free.' })
  })

  it.each([
    { kind: 'help wanted', labels: ['help wanted'], tail: 'Any other issue labelled `help wanted` without an assignee is free.' },
    { kind: 'both labels (good first issue wins)', labels: ['help wanted', 'good first issue'], tail: 'Any other issue labelled `good first issue` without an assignee is free.' },
    { kind: 'neither label', labels: ['bug'], tail: 'Any other open issue without an assignee is free.' },
  ])('an issue already taken, $kind: the reply points to free issues of the same kind', async ({ labels, tail }) => {
    const gh = new FakeGitHub().add(1, { labels, assignees: ['alice'] })
    expect(await take(gh, 1, 'bob')).toBe('take: assigned to someone else')
    expect(gh.issues.get(1)!.assignees).toEqual(['alice'])
    expect(gh.comments).toEqual([{ issue: 1, body: `@bob this issue is already assigned to @alice. ${tail}` }])
  })

  it('a repeated /take by the assignee gets one reply saying the issue is already theirs', async () => {
    const gh = new FakeGitHub().add(1, { assignees: ['alice'] })
    expect(await take(gh, 1, 'alice')).toBe('take: already assigned to the author')
    expect(gh.issues.get(1)!.assignees).toEqual(['alice'])
    expect(gh.comments).toEqual([{ issue: 1, body: "@alice this issue is already assigned to you. If you can't continue, comment `/release`." }])
    expect(gh.calls.filter((c) => c.startsWith('list '))).toEqual([])
  })

  it('a third /take is refused, and works after a /release', async () => {
    const gh = new FakeGitHub().add(1).add(2).add(3)
    await take(gh, 1, 'alice')
    await take(gh, 2, 'alice')
    expect(await take(gh, 3, 'alice')).toBe('take: over the limit')
    expect(gh.comments.at(-1)).toEqual({ issue: 3, body: '@alice you already have 2 open issues assigned. Finish or /release one of them first.' })
    expect(await take(gh, 1, 'alice', '/release')).toBe('released')
    expect(gh.comments.at(-1)).toEqual({ issue: 1, body: '@alice released, thanks for saying so. The issue is free again.' })
    expect(await take(gh, 3, 'alice')).toBe('take: assigned')
    expect(gh.assignedTo('alice')).toEqual([2, 3])
  })

  it('/release by someone who does not have the issue leaves the assignment and gets one reply saying so', async () => {
    const gh = new FakeGitHub().add(1, { assignees: ['alice'] })
    expect(await take(gh, 1, 'bob', '/release')).toBe('release: not assigned')
    expect(gh.issues.get(1)!.assignees).toEqual(['alice'])
    expect(gh.removed).toEqual([])
    expect(gh.comments).toEqual([{ issue: 1, body: "@bob this issue isn't assigned to you, so there was nothing to release." }])
    expect(gh.calls.filter((c) => c.startsWith('list '))).toEqual([])
  })

  it('a person over the limit by a maintainer keeps those issues', async () => {
    const gh = new FakeGitHub().add(1, { assignees: ['alice'] }).add(2, { assignees: ['alice'] }).add(3, { assignees: ['alice'] }).add(4)
    expect(await take(gh, 4, 'alice')).toBe('take: over the limit')
    expect(gh.assignedTo('alice')).toEqual([1, 2, 3])
    expect(gh.removed).toEqual([])
    expect(gh.comments).toEqual([{ issue: 4, body: '@alice you already have 3 open issues assigned. Finish or /release one of them first.' }])
  })

  it('a maintainer assignment during a /take run is never undone, only the issue of the /take', async () => {
    for (const before of [true, false]) {
      const gh = new FakeGitHub().add(1, { assignees: ['alice'] }).add(2).add(3).add(4)
      const api = gh.api()
      const add = api.addAssignee
      // The maintainer assigns #2 and #3 after the first count, before or after this run's own assignment.
      api.addAssignee = async (n, login) => {
        if (before) { gh.assign(2, 'alice'); gh.assign(3, 'alice') }
        await add(n, login)
        if (!before) { gh.assign(2, 'alice'); gh.assign(3, 'alice') }
      }
      const result = await handleComment({ issue: 4, author: 'alice', body: '/take' }, api)
      expect(gh.removed.every((r) => r.issue === 4)).toBe(true)
      if (before) {
        expect(result).toBe('take: undone, over the limit after the recount')
        expect(gh.assignedTo('alice')).toEqual([1, 2, 3])
        expect(gh.comments).toEqual([{ issue: 4, body: messages.limit('alice', 3) }])
      } else {
        expect(result).toBe('take: assigned')
        expect(gh.assignedTo('alice')).toEqual([1, 2, 3, 4])
      }
    }
  })

  it('claims every issue type and label the same way', async () => {
    for (const type of ['Task', 'Bug', 'Feature', 'Docs', 'Data', null]) {
      const gh = new FakeGitHub().add(7, { type: type ? { name: type } : null, labels: ['good first issue', 'data'] })
      expect(await take(gh, 7, 'alice')).toBe('take: assigned')
      expect(gh.assignedTo('alice')).toEqual([7])
      expect(gh.comments.map((c) => c.body)).toEqual([messages.assigned('alice')])
    }
  })

  it('ignores a command that is not the first word, without any API call', async () => {
    const gh = new FakeGitHub().add(1)
    expect(await take(gh, 1, 'alice', 'I would like to /take this')).toBe('not a command')
    expect(gh.calls).toEqual([])
  })

  it('does nothing on a closed issue or on a pull request', async () => {
    const gh = new FakeGitHub().add(1, { state: 'closed' }).add(2, { pull_request: { url: 'x' } })
    expect(await take(gh, 1, 'alice')).toBe('not an open issue')
    expect(await take(gh, 2, 'alice')).toBe('not an open issue')
    expect(await take(gh, 1, 'alice', '/release')).toBe('not an open issue')
    expect(gh.comments).toEqual([])
    expect(gh.calls.filter((c) => !c.startsWith('getIssue'))).toEqual([])
  })

  it('does not count pull requests assigned to the person', async () => {
    const gh = new FakeGitHub().add(1, { assignees: ['alice'] }).add(2, { assignees: ['alice'], pull_request: {} }).add(3)
    expect(await take(gh, 3, 'alice')).toBe('take: assigned')
  })

  it('an API error after assigning fails clearly and posts no comment', async () => {
    const gh = new FakeGitHub().add(1)
    const api = gh.api()
    let lists = 0
    const list = api.listOpenAssigned
    api.listOpenAssigned = async (login) => {
      if (++lists === 2) throw new Error('GitHub GET /repos/o/r/issues failed (502)')
      return list(login)
    }
    await expect(handleComment({ issue: 1, author: 'alice', body: '/take' }, api))
      .rejects.toThrow(/#1 was assigned to @alice but the check after assigning failed, so no reply was posted.*502/)
    expect(gh.comments).toEqual([])
  })
})

/**
 * Alice has #1; a maintainer assigns her #2 while her /take of #4 runs, so the recount finds three
 * and #4, the latest, is taken back. `missing` is how many reads of #4's event return nothing first.
 */
describe('the recount when an assigned event is not returned yet', () => {
  function setup(missing: number, failReply = false) {
    const gh = new FakeGitHub().add(1, { assignees: ['alice'] }).add(2).add(4)
    const api = gh.api()
    const add = api.addAssignee
    api.addAssignee = async (n, login) => { gh.assign(2, 'alice'); await add(n, login) }
    const read = api.assignedEvent
    let left = missing
    api.assignedEvent = async (n, login) => {
      const event = await read(n, login)
      if (n === 4 && left > 0) { left--; return null }
      return event
    }
    if (failReply) api.comment = async () => { throw new Error('GitHub POST /repos/o/r/issues/4/comments failed (502)') }
    const pauses: number[] = []
    const run = () => handleComment({ issue: 4, author: 'alice', body: '/take' }, api, { pause: async (ms) => { pauses.push(ms) } })
    const reads = (n: number) => gh.calls.filter((c) => c === `events ${n}`).length
    return { gh, run, pauses, reads }
  }

  it('no pause and one read per issue when every event is there', async () => {
    const { gh, run, pauses, reads } = setup(0)
    expect(await run()).toBe('take: undone, over the limit after the recount')
    expect(pauses).toEqual([])
    expect([reads(1), reads(2), reads(4)]).toEqual([1, 1, 1])
    expect(gh.assignedTo('alice')).toEqual([1, 2])
  })

  it('missing once, then present: reads it again after a pause and ends as if it had been there', async () => {
    const reference = setup(0)
    await reference.run()
    const { gh, run, pauses, reads } = setup(1)
    expect(await run()).toBe('take: undone, over the limit after the recount')
    expect(pauses).toEqual([EVENT_RETRY_MS])
    expect(reads(4)).toBe(2)
    expect(gh.assignedTo('alice')).toEqual(reference.gh.assignedTo('alice'))
    expect(gh.removed).toEqual(reference.gh.removed)
    expect(gh.comments).toEqual(reference.gh.comments)
    expect(gh.comments).toEqual([{ issue: 4, body: messages.limit('alice', 2) }])
  })

  it('missing in every read: fails clearly, posts nothing and undoes nothing', async () => {
    const { gh, run, pauses, reads } = setup(Infinity)
    await expect(run()).rejects.toThrow(/#4 was assigned to @alice but the check after assigning failed, so no reply was posted.*no assigned event of @alice on #4/)
    expect(pauses).toHaveLength(EVENT_RETRIES)
    expect(EVENT_RETRIES).toBe(3)
    expect(reads(4)).toBe(1 + EVENT_RETRIES)
    expect(gh.comments).toEqual([])
    expect(gh.removed).toEqual([])
    expect(gh.assignedTo('alice')).toEqual([1, 2, 4])
  })

  it('a failed limit reply after the undo says the issue was unassigned, not assigned', async () => {
    const { gh, run } = setup(0, true)
    const error = await run().then(() => null, (e: unknown) => e as Error)
    expect(error?.message).toMatch(/#4 was unassigned from @alice again .* but the limit reply could not be posted.*502/)
    expect(error?.message).not.toMatch(/was assigned to/)
    expect(gh.removed).toEqual([{ issue: 4, login: 'alice' }])
    expect(gh.assignedTo('alice')).toEqual([1, 2])
    expect(gh.calls.at(-1)).toBe('remove 4')
    expect(gh.comments).toEqual([])
  })
})

/**
 * Three /take by one person in the same second on three issues, each run in its own job. A run has
 * four steps that can interleave with the others: the first count, the assignment, the recount and
 * the reply (or undo). Every order of those steps is tried.
 */
describe('three /take in the same second, every interleaving', () => {
  type Step = 'count' | 'assign' | 'recount' | 'finish'
  const phaseOf = (call: string, seen: Set<Step>): Step | null => {
    if (call === 'getIssue') return 'count'
    if (call === 'addAssignee') return 'assign'
    if (call === 'listOpenAssigned' && seen.has('assign')) return 'recount'
    if ((call === 'removeAssignee' || call === 'comment') && !seen.has('finish')) return 'finish'
    return null
  }

  async function simulate(choose: (waiting: number[], step: number) => number) {
    const gh = new FakeGitHub().add(11).add(12).add(13)
    const runs = [11, 12, 13].map((issue) => {
      const state = { issue, waiting: null as null | (() => void), done: false, seen: new Set<Step>(), arrived: () => {} }
      const base = gh.api()
      const gate = (name: keyof IssueAssignGitHub) => async (...args: never[]) => {
        const step = phaseOf(name, state.seen)
        if (step) {
          state.seen.add(step)
          await new Promise<void>((resolve) => { state.waiting = resolve; state.arrived() })
        }
        return (base[name] as (...a: never[]) => Promise<unknown>)(...args)
      }
      const api = Object.fromEntries(Object.keys(base).map((k) => [k, gate(k as keyof IssueAssignGitHub)])) as unknown as IssueAssignGitHub
      return { state, api }
    })
    const arrivals = () => Promise.all(runs.map((r) => r.state.done || r.state.waiting ? null : new Promise<void>((res) => { r.state.arrived = res })))
    const promises = runs.map((r) => handleComment({ issue: r.state.issue, author: 'alice', body: '/take' }, r.api)
      .finally(() => { r.state.done = true; r.state.arrived() }))
    for (let step = 0; ; step++) {
      await arrivals()
      const waiting = runs.map((r, i) => (r.state.waiting ? i : -1)).filter((i) => i >= 0)
      if (waiting.length === 0) break
      const run = runs[waiting[choose(waiting, step)]!]!
      const go = run.state.waiting!
      run.state.waiting = null
      go()
    }
    await Promise.all(promises)
    return gh
  }

  it('ends with exactly two assigned and one limit reply', async () => {
    let choices: number[] = []
    let total = 0
    for (;;) {
      const branching: number[] = []
      const gh = await simulate((waiting, step) => {
        branching[step] = waiting.length
        return choices[step] ?? 0
      })
      total++
      const assigned = gh.assignedTo('alice')
      const replies = gh.comments.map((c) => c.body)
      const context = `order ${JSON.stringify(choices)}: assigned ${JSON.stringify(assigned)}`
      expect(assigned, context).toHaveLength(2)
      expect(replies.filter((b) => b === messages.assigned('alice')), context).toHaveLength(2)
      expect(replies.filter((b) => b === messages.limit('alice', 2)), context).toHaveLength(1)
      expect(new Set(gh.comments.map((c) => c.issue)).size, context).toBe(3)
      // Each run undoes only its own issue: the one without an assigned reply.
      for (const r of gh.removed) expect(gh.comments.find((c) => c.issue === r.issue)!.body).toBe(messages.limit('alice', 2))
      // Next order: odometer over the choices made at each step.
      const full = branching.map((_, i) => choices[i] ?? 0)
      let i = full.length - 1
      while (i >= 0 && full[i]! + 1 >= branching[i]!) i--
      if (i < 0) break
      choices = [...full.slice(0, i), full[i]! + 1]
    }
    expect(total).toBeGreaterThan(1000)
    // Thousands of orders: about 6 s on a Windows runner, over vitest's 5 s default.
  }, 60_000)
})
