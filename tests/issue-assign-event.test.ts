// scripts/lib/issue-assign.mjs commentBodyFromEvent and the failure path of scripts/issue-assign.mjs:
// the comment text comes from the event file, and no error quotes that file.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { commentBodyFromEvent } from '../scripts/lib/issue-assign.mjs'

const SECRET = 'do-not-print-3f9a'
const event = (comment: unknown) => JSON.stringify({ action: 'created', comment })

/** The error commentBodyFromEvent throws for `text`, checked not to quote the secret anywhere. */
function failure(text: string | undefined): Error {
  let error: unknown
  try {
    commentBodyFromEvent(text)
  } catch (e) {
    error = e
  }
  expect(error).toBeInstanceOf(Error)
  const e = error as Error
  expect(e.cause).toBeUndefined()
  for (const part of [e.message, e.stack ?? '', String(e.cause ?? '')]) expect(part).not.toContain(SECRET)
  return e
}

describe('commentBodyFromEvent', () => {
  it('returns the comment text of the event', () => {
    expect(commentBodyFromEvent(event({ body: '/take', user: { login: 'someone' } }))).toBe('/take')
  })

  it('returns a body of several lines with CR LF as it is, without trimming', () => {
    const body = '  /take  \r\nI would like to work on this.\r\n\r\nThanks!\r\n'
    expect(commentBodyFromEvent(event({ body }))).toBe(body)
  })

  it('returns an empty string as it is', () => {
    expect(commentBodyFromEvent(event({ body: '' }))).toBe('')
  })

  it('fails when the body is not a string, without quoting it', () => {
    for (const body of [42, null, { text: SECRET }, [SECRET], true]) {
      expect(failure(event({ body })).message).toBe('issue-assign: the event file has no string at .comment.body')
    }
  })

  it('fails when the event has no comment, without quoting it', () => {
    for (const text of [JSON.stringify({ issue: { title: SECRET } }), 'null', JSON.stringify(SECRET), event(SECRET)]) {
      expect(failure(text).message).toBe('issue-assign: the event file has no string at .comment.body')
    }
  })

  it('fails on invalid JSON with its own error: no parser message, no cause, nothing of the input', () => {
    for (const text of [`{"comment":{"body":"${SECRET}`, `${SECRET}`, `{"comment": ${SECRET}}`, '']) {
      expect(failure(text).message).toBe('issue-assign: the event file is not valid JSON')
    }
  })

  it('fails when the event file could not be read', () => {
    expect(failure(undefined).message).toBe('issue-assign: the event file is missing or unreadable')
  })
})

describe('scripts/issue-assign.mjs failure path', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const script = resolve(root, 'scripts/issue-assign.mjs')
  // Replaces fetch before the script loads: any GitHub call ends the run with status 99.
  const noNetwork = 'data:text/javascript,globalThis.fetch=()=>{process.stderr.write("fetch called");process.exit(99)}'
  const directories: string[] = []
  afterEach(() => {
    for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function run(eventText: string | null) {
    const dir = mkdtempSync(resolve(tmpdir(), 'mdsc-issue-assign-'))
    directories.push(dir)
    const path = resolve(dir, 'event.json')
    if (eventText !== null) writeFileSync(path, eventText)
    const result = spawnSync(process.execPath, ['--import', noNetwork, script], {
      encoding: 'utf8',
      cwd: root,
      env: { PATH: process.env.PATH, GH_TOKEN: 'dummy', REPO: 'owner/repo', ISSUE: '1', AUTHOR: 'someone', GITHUB_EVENT_PATH: path },
    })
    return { status: result.status, output: result.stdout + result.stderr }
  }

  it('fails before any GitHub call when the event file is not valid JSON, and prints none of it', () => {
    const { status, output } = run(`{"comment":{"body":"/take ${SECRET}`)
    expect(status).not.toBe(0)
    expect(status).not.toBe(99)
    expect(output).toContain('issue-assign: the event file is not valid JSON')
    expect(output).not.toContain('fetch called')
    expect(output).not.toContain(SECRET)
  })

  it('fails before any GitHub call when the event file is missing', () => {
    const { status, output } = run(null)
    expect(status).not.toBe(0)
    expect(status).not.toBe(99)
    expect(output).toContain('issue-assign: the event file is missing or unreadable')
    expect(output).not.toContain('fetch called')
  })

  it('reaches the GitHub call with a valid event, so the guard above sees a call when there is one', () => {
    const { status, output } = run(event({ body: `/take ${SECRET}` }))
    expect(status).toBe(99)
    expect(output).toContain('fetch called')
    expect(output).not.toContain(SECRET)
  })
})
