import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  changelogSection,
  checkRelease,
  citationRelease,
  contributors,
  firstSentence,
  normalizeEntry,
  parseGithubNotes,
  releaseTitle,
  sectionCommand,
  writeSection,
} from '../scripts/release-notes'

const GENERATED = `## What's Changed
* docs(readme): pin the Action example to the v1.6.0 commit by @pacocartones in https://github.com/o/r/pull/121
* docs(readme): document gating and HTML flags on mdsc compare (#128) by @Enard52 in https://github.com/o/r/pull/134
* feat(cli): rules <ID> prints a single rule by @eddyflores100-lang in https://github.com/o/r/pull/112
* chore(deps): bump x from 1 to 2 by @dependabot[bot] in https://github.com/o/r/pull/117
* Version Packages by @github-actions[bot] in https://github.com/o/r/pull/147

## New Contributors
* @eddyflores100-lang made their first contribution in https://github.com/o/r/pull/112

**Full Changelog**: https://github.com/o/r/compare/v1.6.0...v1.7.0
`

const DATE = '2026-01-15'
const NONE = parseGithubNotes('')
const write = (changelog: string, version: string, summary?: string) => writeSection(changelog, version, { date: DATE, github: NONE, summary })
/** The release as changesets/action would publish it from a written section, with the title the workflow sets. */
const release = (changelog: string, version: string) => ({ name: releaseTitle(changelog, version), body: changelogSection(changelog, version) })

const CHANGELOG = `# market-data-sanity-checker

## 2.0.0

### Major Changes

- abc1234: The \`check\` command now exits 3 on a structural error. Scripts that matched exit 2 must update.

### Minor Changes

- def5678: New rule \`FOO\` reports bars that foo. Thanks @alice and @bob-2.

### Patch Changes

- 0a1b2c3: Fix the bar. Credit to @carol.
  A second line of the same entry.

## 1.9.0

### Patch Changes

- 1111111: Older entry.
`

describe('release notes', () => {
  it('extracts one version section and fails on a missing one', () => {
    expect(changelogSection(CHANGELOG, '1.9.0')).toBe('### Patch Changes\n\n- 1111111: Older entry.')
    expect(() => changelogSection(CHANGELOG, '3.0.0')).toThrow('no "## 3.0.0" section')
  })

  it('takes the first sentence without markdown emphasis', () => {
    expect(firstSentence('**New:** rule `FOO` is here. More text.')).toBe('New: rule `FOO` is here')
    expect(firstSentence('No full stop')).toBe('No full stop')
  })

  it('collects thanked and credited handles once, in order', () => {
    expect(contributors(['Thanks @alice and @bob-2.', 'Credit to @carol. thanks @alice'])).toEqual(['@alice', '@bob-2', '@carol'])
  })

  it('writes a major version: Changed with BREAKING first, then Added and Fixed, no commit hashes', () => {
    const out = write(CHANGELOG, '2.0.0')
    const section = changelogSection(out, '2.0.0')
    expect(section.split('\n\n').slice(0, 2)).toEqual([
      `Released ${DATE}.`,
      'The `check` command now exits 3 on a structural error. Also 2 more changes, listed below.',
    ])
    expect(section).not.toContain('No breaking changes.')
    expect(section).toContain('### Changed\n\n- **BREAKING:** The `check` command now exits 3')
    expect(section.indexOf('### Changed')).toBeLessThan(section.indexOf('### Added'))
    expect(section.indexOf('### Added')).toBeLessThan(section.indexOf('### Fixed'))
    expect(section).toContain('- Fix the bar. Credit to @carol.\n  A second line of the same entry.')
    expect(section).not.toMatch(/abc1234|def5678|^### (Major|Minor|Patch) Changes/m)
    expect(section).toContain('**Contributors**\n\nThank you @alice, @bob-2, @carol.')
    expect(section).toContain('**Verify**\n\nReleases published from CI')
    expect(section).toContain('npm view market-data-sanity-checker@2.0.0 dist.attestations')
    expect(section).not.toMatch(/^### (Contributors|Verify|Also merged)/m)
    expect(releaseTitle(out, '2.0.0')).toBe('v2.0.0 — The `check` command now exits 3 on a structural error')
    expect(checkRelease(release(out, '2.0.0'), out, '2.0.0')).toEqual([])
  })

  it('leaves the heading and every other section byte for byte', () => {
    const out = write(CHANGELOG, '2.0.0')
    expect(out.startsWith('# market-data-sanity-checker\n\n## 2.0.0\n\nReleased')).toBe(true)
    expect(out.slice(out.indexOf('## 1.9.0'))).toBe(CHANGELOG.slice(CHANGELOG.indexOf('## 1.9.0')))
    const last = write(CHANGELOG, '1.9.0')
    expect(last.slice(0, last.indexOf('## 1.9.0'))).toBe(CHANGELOG.slice(0, CHANGELOG.indexOf('## 1.9.0')))
    expect(last.endsWith('```\n')).toBe(true)
  })

  it('says there are no breaking changes when there is no major entry', () => {
    const out = write(CHANGELOG, '1.9.0')
    expect(changelogSection(out, '1.9.0')).toContain(`Released ${DATE}.\n\nOlder entry.\n\nNo breaking changes.\n\n### Fixed\n\n- Older entry.`)
    expect(out).not.toContain('**Contributors**')
    expect(releaseTitle(out, '1.9.0')).toBe('v1.9.0 — Older entry')
  })

  it('uses a hand-written summary, ignores an empty one and keeps a written one on the next run', () => {
    const summary = 'Exit codes follow the README.\nScripts that read exit 2 must change.\n'
    const once = write(CHANGELOG, '2.0.0', summary)
    expect(changelogSection(once, '2.0.0')).toContain(`Released ${DATE}.\n\nExit codes follow the README.\nScripts that read exit 2 must change.\n\n### Changed`)
    expect(releaseTitle(once, '2.0.0')).toBe('v2.0.0 — Exit codes follow the README')
    expect(write(once, '2.0.0')).toBe(once)
    expect(write(once, '2.0.0', ' \n')).toBe(once)
    expect(write(CHANGELOG, '2.0.0', '\n')).toBe(write(CHANGELOG, '2.0.0'))
  })

  it('gives the same file on a second run', () => {
    const github = parseGithubNotes(GENERATED)
    const once = writeSection(CHANGELOG, '2.0.0', { date: DATE, github })
    expect(writeSection(once, '2.0.0', { date: DATE, github })).toBe(once)
    const minor = write(CHANGELOG, '1.9.0')
    expect(write(minor, '1.9.0')).toBe(minor)
  })

  it('fails on a missing section, a section without entries and a bad date', () => {
    expect(() => write(CHANGELOG, '3.0.0')).toThrow('no "## 3.0.0" section')
    expect(() => write('# x\n\n## 1.0.0\n\n## 0.9.0\n', '1.0.0')).toThrow('no changeset entries')
    expect(() => writeSection(CHANGELOG, '2.0.0', { date: '15/01/2026', github: NONE })).toThrow('not YYYY-MM-DD')
  })

  it('shortens a long title at a word boundary', () => {
    const long = `## 1.0.0\n\n### Patch Changes\n\n- 1234567: ${'word '.repeat(40)}end.\n`
    const title = releaseTitle(write(long, '1.0.0'), '1.0.0')
    expect(title.length).toBeLessThanOrEqual(90)
    expect(title.endsWith('…')).toBe(true)
  })

  it('has no title before the section is written', () => {
    expect(() => releaseTitle(CHANGELOG, '2.0.0')).toThrow('no "Released" line')
  })

  it('checks that the release body is the section, after trimming and with CRLF as LF', () => {
    const out = write(CHANGELOG, '2.0.0')
    const ok = release(out, '2.0.0')
    expect(checkRelease({ ...ok, body: `\n${ok.body.replace(/\n/g, '\r\n')}\r\n` }, out, '2.0.0')).toEqual([])
    expect(checkRelease({ ...ok, body: `${ok.body}\n\nOne more line.` }, out, '2.0.0')).toEqual(['the release body is not the 2.0.0 section of CHANGELOG.md'])
    expect(checkRelease(ok, out, '2.1.0')).toEqual(['CHANGELOG.md has no "## 2.1.0" section'])
  })

  it.each([
    ['v1.5.1', 'title is not "vX.Y.Z — <summary>"'],
    ['v2.0.0 — Summary 🤖', 'AI attribution in the release'],
  ])('flags the title %j', (name, problem) => {
    const out = write(CHANGELOG, '2.0.0')
    expect(checkRelease({ ...release(out, '2.0.0'), name }, out, '2.0.0')).toEqual([problem])
  })

  it('flags AI attribution in the body and accepts a pre-release title', () => {
    const changelog = `${CHANGELOG}`.replace('Older entry.', 'Older entry. Generated with Claude Code')
    const out = write(changelog, '1.9.0')
    expect(checkRelease(release(out, '1.9.0'), out, '1.9.0')).toEqual(['AI attribution in the release'])
    const ok = write(CHANGELOG, '1.9.0')
    expect(checkRelease({ ...release(ok, '1.9.0'), name: 'v1.9.0-rc.1 — Release candidate' }, ok, '1.9.0')).toEqual([])
  })
})

describe('entries written by @changesets/changelog-github', () => {
  const GH = `# market-data-sanity-checker

## 3.0.0

### Minor Changes

- [#112](https://github.com/o/r/pull/112) [\`abc1234\`](https://github.com/o/r/commit/abc1234) Thanks [@alice](https://github.com/alice)! - New rule \`FOO\` reports bars that foo.

### Patch Changes

- [\`def5678\`](https://github.com/o/r/commit/def5678) Thanks [@pacocartones](https://github.com/pacocartones)! - Fix the bar.
`

  it('moves the links to the end and keeps a plain "Thanks @user."', () => {
    const entry = '[#112](https://github.com/o/r/pull/112) [`abc1234`](https://github.com/o/r/commit/abc1234) Thanks [@alice](https://github.com/alice)! - New rule `FOO` reports bars that foo.'
    expect(normalizeEntry(entry)).toBe('New rule `FOO` reports bars that foo. ([#112](https://github.com/o/r/pull/112)) Thanks @alice.')
  })

  it('leaves other entries untouched', () => {
    expect(normalizeEntry('Plain entry. Thanks @bob.')).toBe('Plain entry. Thanks @bob.')
    expect(normalizeEntry('- starts with a dash? no, it is the body')).toBe('- starts with a dash? no, it is the body')
  })

  it('writes the right lead and contributors, keeps the pull request link and does not thank maintainers', () => {
    const out = write(GH, '3.0.0')
    expect(releaseTitle(out, '3.0.0')).toBe('v3.0.0 — New rule `FOO` reports bars that foo')
    const section = changelogSection(out, '3.0.0')
    expect(section).toContain('### Added\n\n- New rule `FOO` reports bars that foo. ([#112](https://github.com/o/r/pull/112)) Thanks @alice.')
    expect(section).toContain('**Contributors**\n\nThank you @alice.')
    expect(section).not.toMatch(/@pacocartones|abc1234|def5678/)
    expect(write(out, '3.0.0')).toBe(out)
    expect(checkRelease(release(out, '3.0.0'), out, '3.0.0')).toEqual([])
  })
})

describe('GitHub generate-notes sections', () => {

  it('keeps the pull requests of people, not bots, maintainers or the version PR', () => {
    const g = parseGithubNotes(GENERATED)
    expect(g.merged.map((p) => p.number)).toEqual([134, 112])
    expect(g.firstTimers).toEqual([{ author: 'eddyflores100-lang', number: 112 }])
  })

  it('credits PRs without a changeset and names first-time contributors, in bold lines', () => {
    const out = writeSection(CHANGELOG, '2.0.0', { date: DATE, github: parseGithubNotes(GENERATED) })
    const section = changelogSection(out, '2.0.0')
    expect(section).toContain('**Also merged**\n\n- docs(readme): document gating and HTML flags on mdsc compare (#128) (#134) by @Enard52')
    expect(section).toMatch(/\*\*Contributors\*\*\n\nThank you [^\n]*@Enard52[^\n]*@eddyflores100-lang/)
    expect(section).toContain('**New Contributors**\n\n- @eddyflores100-lang made their first contribution in #112')
    expect(section.indexOf('**Also merged**')).toBeLessThan(section.indexOf('**Contributors**'))
    expect(section.indexOf('**New Contributors**')).toBeLessThan(section.indexOf('**Verify**'))
    expect(checkRelease(release(out, '2.0.0'), out, '2.0.0')).toEqual([])
  })

  it('adds no Also merged line when GitHub lists nothing', () => {
    expect(write(CHANGELOG, '2.0.0')).not.toContain('Also merged')
  })
})

describe('first sentence around abbreviations, code, links and parentheses', () => {
  const WEEKEND = 'Add rule `BAR_ON_WEEKEND` (severity `info`) to flag daily bars dated on non-trading weekdays (e.g. timezone shifts into Saturday or Sunday).'
  const RULES = "`mdsc rules <ID>` prints a single rule (case-insensitive id); with `--format json` it prints just that rule's `meta`. An unknown id exits 1 with up to three \"did you mean\" suggestions."

  it('keeps the real 1.8.0 first entry whole', () => {
    expect(firstSentence(WEEKEND)).toBe(WEEKEND.slice(0, -1))
  })
  it('stops the real 1.7.0 first entry at its first full stop', () => {
    expect(firstSentence(RULES)).toBe("`mdsc rules <ID>` prints a single rule (case-insensitive id); with `--format json` it prints just that rule's `meta`")
  })
  it.each(['e.g.', 'i.e.', 'etc.', 'vs.', 'approx.', 'E.g.', 'cf.'])('does not end a sentence at %s', (abbr) => {
    expect(firstSentence(`Compare A ${abbr} B with C. Second sentence.`)).toBe(`Compare A ${abbr} B with C`)
  })
  it('does not end a sentence inside inline code or a link', () => {
    expect(firstSentence('Run `mdsc check. --file x` now. Then more.')).toBe('Run `mdsc check. --file x` now')
    expect(firstSentence('See [the docs. Section 2](https://example.com/a. b) for it. Then more.'))
      .toBe('See [the docs. Section 2](https://example.com/a. b) for it')
  })
  it('does not end a sentence before an unbalanced closing parenthesis', () => {
    expect(firstSentence('Bars are flagged (one per day. Weekends too) when late. Then more.'))
      .toBe('Bars are flagged (one per day. Weekends too) when late')
  })
  it('ignores a parenthesis that never closes', () => {
    expect(firstSentence('Bars are flagged (see below. Then more.')).toBe('Bars are flagged (see below')
  })
  it('still ends at "!" and "?"', () => {
    expect(firstSentence('It works! Really.')).toBe('It works')
    expect(firstSentence('Why? Because.')).toBe('Why')
  })

  const changelog = readFileSync(resolve(import.meta.dirname, '../CHANGELOG.md'), 'utf8')
  it('writes the real 1.8.0 section with the title and summary of today', () => {
    const out = write(changelog, '1.8.0')
    expect(releaseTitle(out, '1.8.0')).toBe('v1.8.0 — Add rule `BAR_ON_WEEKEND` (severity `info`) to flag daily bars dated on…')
    expect(changelogSection(out, '1.8.0').split('\n')[2]).toBe(`${WEEKEND} Also 19 more changes, listed below.`)
    expect(changelogSection(out, '1.8.0')).toContain('**Contributors**\n\nThank you @Enard52')
    expect(checkRelease(release(out, '1.8.0'), out, '1.8.0')).toEqual([])
    expect(write(out, '1.8.0')).toBe(out)
  })
  it('writes the real 1.9.0 section and keeps every entry and every other section', () => {
    const out = write(changelog, '1.9.0')
    const section = changelogSection(out, '1.9.0')
    expect(section).toMatch(/^Released 2026-01-15\.\n\nThe GitHub Action has a new optional `currency` input\. Also 8 more changes, listed below\.\n\nNo breaking changes\.\n\n### Added\n\n- The GitHub Action/)
    expect(section.match(/^- /gm)).toHaveLength(9)
    expect(section).toContain('### Fixed\n\n- `SYMBOL_MAPPING_SUSPECT` no longer reports')
    expect(section).toContain('Lower-case ISINs are now upper-cased before the checksum and country checks; findings still show the ISIN as given. ([#307](https://github.com/pacocartones/market-data-sanity-checker/pull/307))')
    expect(section).not.toContain('@pacocartones')
    const start = changelog.indexOf('## 1.9.0'), end = changelog.indexOf('## 1.8.0')
    expect(out.slice(0, start)).toBe(changelog.slice(0, start))
    expect(out.slice(out.indexOf('## 1.8.0'))).toBe(changelog.slice(end))
    expect(write(out, '1.9.0')).toBe(out)
  })
})

describe('the section command, in a temporary repository', () => {
  const CITATION = (version: string) => `cff-version: 1.2.0\ntitle: x\nversion: ${version}\ndate-released: '2026-02-03'\n`
  function repo(version = '2.0.0', citation = version) {
    const dir = mkdtempSync(join(tmpdir(), 'mdsc-notes-'))
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'market-data-sanity-checker', version }))
    writeFileSync(join(dir, 'CITATION.cff'), CITATION(citation))
    writeFileSync(join(dir, 'CHANGELOG.md'), CHANGELOG)
    writeFileSync(join(dir, 'github.md'), GENERATED)
    return dir
  }

  it('reads the date of CITATION.cff and the version of package.json', async () => {
    expect(citationRelease(CITATION('2.0.0'))).toEqual({ version: '2.0.0', date: '2026-02-03' })
    const dir = repo()
    try {
      await sectionCommand(dir, ['--github-notes', 'github.md'])
      const out = readFileSync(join(dir, 'CHANGELOG.md'), 'utf8')
      expect(changelogSection(out, '2.0.0').startsWith('Released 2026-02-03.\n\nThe `check` command')).toBe(true)
      expect(out).toContain('**New Contributors**')
      await sectionCommand(dir, ['2.0.0', '--github-notes', 'github.md'])
      expect(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8')).toBe(out)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('uses the summary file and deletes it, also when it is empty', async () => {
    const dir = repo()
    try {
      writeFileSync(join(dir, 'summary.md'), 'Hand-written summary.\n')
      await sectionCommand(dir, ['--github-notes', 'github.md', '--summary', 'summary.md'])
      expect(existsSync(join(dir, 'summary.md'))).toBe(false)
      const out = readFileSync(join(dir, 'CHANGELOG.md'), 'utf8')
      expect(changelogSection(out, '2.0.0')).toContain('Released 2026-02-03.\n\nHand-written summary.\n\n### Changed')
      await sectionCommand(dir, ['--github-notes', 'github.md', '--summary', 'summary.md'])
      expect(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8')).toBe(out)
      writeFileSync(join(dir, '.github-summary-empty.md'), '')
      await sectionCommand(dir, ['--github-notes', 'github.md', '--summary', '.github-summary-empty.md'])
      expect(existsSync(join(dir, '.github-summary-empty.md'))).toBe(false)
      expect(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8')).toBe(out)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([
    ['an unknown version', '3.0.0', '3.0.0', 'no "## 3.0.0" section'],
    ['a CITATION.cff of another version', '2.0.0', '1.9.0', 'CITATION.cff names version 1.9.0, not 2.0.0'],
  ])('changes nothing for %s', async (_, version, citation, message) => {
    const dir = repo(version, citation)
    try {
      writeFileSync(join(dir, 'summary.md'), 'Kept.\n')
      await expect(sectionCommand(dir, ['--github-notes', 'github.md', '--summary', 'summary.md'])).rejects.toThrow(message)
      expect(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8')).toBe(CHANGELOG)
      expect(existsSync(join(dir, 'summary.md'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stops without a token when no GitHub notes are given, and changes nothing', async () => {
    const dir = repo()
    const saved = { GITHUB_TOKEN: process.env.GITHUB_TOKEN, GH_TOKEN: process.env.GH_TOKEN }
    delete process.env.GITHUB_TOKEN
    delete process.env.GH_TOKEN
    try {
      await expect(sectionCommand(dir, [])).rejects.toThrow('GITHUB_TOKEN is not set')
      expect(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8')).toBe(CHANGELOG)
    } finally {
      for (const [key, value] of Object.entries(saved)) if (value !== undefined) process.env[key] = value
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
