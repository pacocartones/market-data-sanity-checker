// The callers of the shared reusable workflows in pacocartones/.github: each one pins the full
// commit SHA of a release tag, with the tag as a comment, and all of them use the same tag, so
// Dependabot moves them together in one grouped pull request (.github/dependabot.yml).
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const FIX = 'pin every caller to the same release tag of pacocartones/.github; Dependabot proposes newer ones'
const dir = fileURLToPath(new URL('../.github/workflows/', import.meta.url))
const USES = /^\s*-?\s*uses:\s*pacocartones\/\.github\/\.github\/workflows\//
const PINNED = /@([0-9a-f]{40}) # (v[0-9]+\.[0-9]+\.[0-9]+)$/

const callers = readdirSync(dir)
  .filter((name) => /\.ya?ml$/.test(name))
  .sort()
  .flatMap((name) =>
    readFileSync(`${dir}${name}`, 'utf8')
      .split(/\r?\n/)
      .map((line, index) => ({ where: `${name}:${index + 1}`, line }))
      .filter(({ line }) => USES.test(line)),
  )

describe('shared workflow pins', () => {
  it('finds the eight callers of pacocartones/.github', () => {
    expect(callers.map(({ where }) => where.split(':')[0]), `eight callers expected; ${FIX}`).toEqual([
      'ai-footer.yml',
      'ai-trailer-alert.yml',
      'codeql.yml',
      'commit-policy.yml',
      'not-blocked.yml',
      'pr-description.yml',
      'release-reason.yml',
      'scorecard.yml',
    ])
  })

  it('pins each caller to the full SHA of a release tag, with the tag as a comment', () => {
    for (const { where, line } of callers) {
      expect(line, `${where} must end in @<40 hex> # vX.Y.Z; ${FIX}`).toMatch(PINNED)
    }
  })

  it('uses one SHA and one tag for all callers', () => {
    const pins = new Set(callers.map(({ line }) => PINNED.exec(line)?.slice(1, 3).join(' ')))
    expect([...pins], `the callers name different pins; ${FIX}`).toHaveLength(1)
  })
})
