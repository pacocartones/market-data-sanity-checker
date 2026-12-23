/**
 * Release notes written into the version's CHANGELOG.md section, which scripts/release-tag.ts
 * then publishes word for word as the GitHub release body (RELEASING.md, "What a release looks like").
 *
 *   tsx scripts/release-notes.ts section [<version>] [--github-notes <file>] [--summary <file>]
 *     rewrites the section of <version> (default: package.json's) in place; run last by
 *     `pnpm version-packages`. Without --github-notes it asks GitHub's generate-notes API
 *     (GITHUB_TOKEN). --summary defaults to .github/release-summary.md, deleted once used.
 *   tsx scripts/release-notes.ts title <version>             → "vX.Y.Z — <summary>" on stdout
 *   tsx scripts/release-notes.ts check <version> <file>      → exit 1 and one line per problem
 *     (<file> is `gh release view --json name,body`)
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE = 'market-data-sanity-checker'
const TITLE_MAX = 90

/** The changesets heading of each bump, and the heading this script writes for it. */
const KINDS = [
  { kind: 'major', changesets: 'Major Changes', written: 'Changed' },
  { kind: 'minor', changesets: 'Minor Changes', written: 'Added' },
  { kind: 'patch', changesets: 'Patch Changes', written: 'Fixed' },
] as const

const BREAKING = '**BREAKING:** '
const RELEASED = /^Released (\d{4}-\d{2}-\d{2})\.$/
const NO_BREAKING = 'No breaking changes.'
const BOLD_LINES = /^\*\*(Also merged|Contributors|New Contributors|Verify)\*\*$/m

/** AI-attribution phrases that must never reach a release (title, body or changelog). */
const AI_ATTRIBUTION = /generated (with|by) (claude|chatgpt|copilot|an? ai)|co-authored-by:\s*(claude|gpt|copilot)|🤖/i

/** The `## <version>` section of a changesets CHANGELOG, without its heading. */
export function changelogSection(changelog: string, version: string): string {
  const lines = changelog.split('\n')
  const start = lines.findIndex((line) => line.trim() === `## ${version}`)
  if (start === -1) throw new Error(`CHANGELOG.md has no "## ${version}" section`)
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => line.startsWith('## '))
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim()
}

/** Maintainers are not thanked in the notes (the plugin thanks the author of every changeset PR). */
const MAINTAINERS = new Set(['pacocartones', 'leonmag'])

/**
 * Entries written by @changesets/changelog-github look like
 *   [#112](url) [`abc1234`](url) Thanks [@user](url)! - Summary.
 * Turn them into "Summary. ([#112](url)) Thanks @user." so the first sentence,
 * the title and the contributors list keep working. Entries in any other shape
 * pass through unchanged.
 */
export function normalizeEntry(entry: string): string {
  const m = /^((?:\[[^\]]+\]\([^)]*\) ?)*)(?:Thanks ((?:\[@[^\]]+\]\([^)]*\)(?:, )?)+)! )?- ([\s\S]*)$/.exec(entry)
  if (!m || (!m[1] && !m[2])) return entry
  const pr = /\[#\d+\]\([^)]*\)/.exec(m[1] ?? '')?.[0]
  const handles = [...(m[2] ?? '').matchAll(/\[@([A-Za-z0-9-]+)\]/g)]
    .map((h) => h[1]!)
    .filter((h) => !MAINTAINERS.has(h.toLowerCase()))
  let out = m[3]!.trimEnd()
  if (pr) out += ` (${pr})`
  if (handles.length > 0) out += ` Thanks ${handles.map((h) => `@${h}`).join(', ')}.`
  return out
}

/**
 * Entries grouped by their `### ...` heading. Entries as changesets writes them
 * (`normalize`) lose their commit prefix and get normalizeEntry; entries of a
 * section this script already wrote are kept as they are.
 */
function entriesByHeading(section: string, normalize: boolean): Map<string, string[]> {
  const groups = new Map<string, string[]>()
  let heading = ''
  for (const line of section.split('\n')) {
    const h = /^### (.+)$/.exec(line)
    if (h) {
      heading = h[1]!.trim()
      groups.set(heading, [])
      continue
    }
    if (!heading) continue
    const entries = groups.get(heading)!
    if (line.startsWith('- ')) entries.push(normalize ? line.slice(2).replace(/^[0-9a-f]{7,40}: /, '') : line.slice(2))
    else if (entries.length > 0) entries[entries.length - 1] += `\n${line}`
  }
  for (const [key, entries] of groups) {
    groups.set(key, entries.map((entry) => (normalize ? normalizeEntry(entry.trimEnd()) : entry.trimEnd())))
  }
  return groups
}

/** Abbreviations whose full stop does not end a sentence ("e.g. timezone shifts"). */
const ABBREVIATIONS = new Set(['e.g', 'eg', 'i.e', 'ie', 'etc', 'vs', 'approx', 'cf', 'incl', 'ca', 'resp', 'n.b'])

/**
 * First sentence of an entry, as plain text, for the title and the summary.
 * A ".", "!" or "?" followed by a space (or the end) ends it, except after a
 * common abbreviation, inside `inline code` or a [link](url), and inside
 * parentheses that close later: "(e.g. Saturday or Sunday)" stays whole. A "("
 * that never closes is ignored, so it cannot swallow the rest of the entry.
 */
export function firstSentence(entry: string): string {
  const flat = entry.split('\n')[0]!.replace(/\*\*/g, '').trim()
  return sentenceEnd(flat, true) ?? sentenceEnd(flat, false) ?? flat.replace(/[.!?]$/, '')
}

function sentenceEnd(flat: string, respectParens: boolean): string | undefined {
  let code = false
  let brackets = 0
  let parens = 0
  for (let i = 0; i < flat.length; i++) {
    const c = flat[i]!
    if (c === '`') code = !code
    if (code) continue
    if (c === '[') brackets++
    else if (c === ']' && brackets > 0) brackets--
    else if (c === '(') parens++
    else if (c === ')' && parens > 0) parens--
    else if ('.!?'.includes(c) && i > 0 && (i + 1 === flat.length || /\s/.test(flat[i + 1]!))) {
      if (brackets > 0 || (respectParens && parens > 0)) continue
      const word = /[A-Za-z.]*$/.exec(flat.slice(0, i))![0].toLowerCase()
      if (c === '.' && ABBREVIATIONS.has(word)) continue
      return flat.slice(0, i)
    }
  }
  // Every "(" closed: the parentheses did not hide a sentence end, so there is none.
  return respectParens && parens === 0 ? flat.replace(/[.!?]$/, '') : undefined
}

function shorten(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : cut.length)}…`
}

/** GitHub handles thanked or credited in the entries, in order of appearance. */
export function contributors(entries: string[]): string[] {
  const seen = new Set<string>()
  for (const entry of entries) {
    for (const m of entry.matchAll(/(?:thanks?|credit(?:s|ed)?(?: to)?)\s+((?:@[A-Za-z0-9-]+(?:,?\s*(?:and\s+)?)?)+)/gi)) {
      for (const handle of m[1]!.match(/@[A-Za-z0-9-]+/g) ?? []) seen.add(handle)
    }
  }
  return [...seen]
}

export interface GithubNotes {
  /** Merged pull requests by people (not bots, not maintainers), without "Version Packages". */
  merged: { title: string; author: string; number: number }[]
  /** People whose first contribution is in this release. */
  firstTimers: { author: string; number: number }[]
}

/**
 * Reads the body printed by GitHub's generate-notes API ("What's Changed" and
 * "New Contributors" lists) and keeps what is needed to credit everyone, also
 * the pull requests that have no changeset (docs, tests, fixtures).
 */
export function parseGithubNotes(body: string): GithubNotes {
  const merged: GithubNotes['merged'] = []
  const firstTimers: GithubNotes['firstTimers'] = []
  for (const line of body.split('\n')) {
    const pr = /^\* (.+) by @([A-Za-z0-9-]+(?:\[bot\])?) in \S+\/pull\/(\d+)\s*$/.exec(line)
    if (pr) {
      const [, title, author, number] = pr
      if (author!.endsWith('[bot]') || MAINTAINERS.has(author!.toLowerCase()) || /^Version Packages$/i.test(title!)) continue
      merged.push({ title: title!, author: author!, number: Number(number) })
      continue
    }
    const first = /^\* @([A-Za-z0-9-]+) made their first contribution in \S+\/pull\/(\d+)\s*$/.exec(line)
    if (first && !MAINTAINERS.has(first[1]!.toLowerCase())) firstTimers.push({ author: first[1]!, number: Number(first[2]) })
  }
  return { merged, firstTimers }
}

/** The entries of a section, by bump, and the summary of a section this script already wrote. */
function parseSection(section: string): { summary?: string; entries: Record<'major' | 'minor' | 'patch', string[]> } {
  const written = RELEASED.test(section.split('\n')[0]!)
  const bold = section.search(BOLD_LINES)
  const body = written && bold !== -1 ? section.slice(0, bold) : section
  const groups = entriesByHeading(body, !written)
  const entries = { major: [] as string[], minor: [] as string[], patch: [] as string[] }
  for (const k of KINDS) {
    const list = groups.get(written ? k.written : k.changesets) ?? []
    entries[k.kind] = k.kind === 'major' && written ? list.map((e) => (e.startsWith(BREAKING) ? e.slice(BREAKING.length) : e)) : list
  }
  if (!written) return { entries }
  const heading = body.search(/^### /m)
  const paragraphs = (heading === -1 ? body : body.slice(0, heading)).split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).slice(1)
  if (paragraphs[paragraphs.length - 1] === NO_BREAKING) paragraphs.pop()
  return { entries, summary: paragraphs.length > 0 ? paragraphs.join('\n\n') : undefined }
}

export interface SectionInput {
  /** `date-released` of CITATION.cff, YYYY-MM-DD. */
  date: string
  /** GitHub's generate-notes body, parsed: who else merged something and who is new. */
  github: GithubNotes
  /** Hand-written summary (.github/release-summary.md); empty or missing keeps the one already written, or builds one. */
  summary?: string
}

/**
 * The CHANGELOG.md text with the section of `version` rewritten in the release-notes format
 * and every other byte unchanged. Throws when the version has no section or no entry.
 * Running it again on its own output with the same input gives the same text.
 */
export function writeSection(changelog: string, version: string, input: SectionInput): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error(`the release date "${input.date}" is not YYYY-MM-DD`)
  const lines = changelog.split('\n')
  const start = lines.findIndex((line) => line.trim() === `## ${version}`)
  if (start === -1) throw new Error(`CHANGELOG.md has no "## ${version}" section`)
  const next = lines.findIndex((line, i) => i > start && line.startsWith('## '))
  const parsed = parseSection(changelogSection(changelog, version))
  const all = [...parsed.entries.major, ...parsed.entries.minor, ...parsed.entries.patch]
  if (all.length === 0) throw new Error(`the ${version} section has no changeset entries`)

  const more = all.length - 1
  const generated = `${firstSentence(all[0]!)}.${more > 0 ? ` Also ${more} more change${more === 1 ? '' : 's'}, listed below.` : ''}`
  const parts = [`Released ${input.date}.`, input.summary?.trim() || parsed.summary || generated]
  if (parsed.entries.major.length === 0) parts.push(NO_BREAKING)
  for (const k of KINDS) {
    const list = parsed.entries[k.kind]
    if (list.length === 0) continue
    parts.push(`### ${k.written}\n\n${list.map((e) => `- ${k.kind === 'major' ? BREAKING : ''}${e}`).join('\n')}`)
  }
  const { merged, firstTimers } = input.github
  if (merged.length > 0) parts.push(`**Also merged**\n\n${merged.map((p) => `- ${p.title} (#${p.number}) by @${p.author}`).join('\n')}`)
  const people = [...new Set([...contributors(all), ...merged.map((p) => `@${p.author}`)])]
  if (people.length > 0) parts.push(`**Contributors**\n\nThank you ${people.join(', ')}.`)
  if (firstTimers.length > 0) {
    parts.push(`**New Contributors**\n\n${firstTimers.map((p) => `- @${p.author} made their first contribution in #${p.number}`).join('\n')}`)
  }
  parts.push(
    [
      '**Verify**',
      '',
      'Releases published from CI carry npm provenance (trusted publishing). To check this one:',
      '',
      '```bash',
      `npm view ${PACKAGE}@${version} dist.attestations`,
      `npm install ${PACKAGE}@${version} && npm audit signatures`,
      '```',
    ].join('\n'),
  )
  const before = lines.slice(0, start + 1).join('\n')
  const after = next === -1 ? '' : `\n\n${lines.slice(next).join('\n')}`
  return `${before}\n\n${parts.join('\n\n')}${after === '' ? '\n' : after}`
}

/** "vX.Y.Z — " and the first sentence of the paragraph after the "Released" line, cut at 90 characters. */
export function releaseTitle(changelog: string, version: string): string {
  const paragraphs = changelogSection(changelog, version).split(/\n{2,}/)
  if (!RELEASED.test(paragraphs[0]!.trim()) || !paragraphs[1]) throw new Error(`the ${version} section has no "Released" line and summary`)
  return shorten(`v${version} — ${firstSentence(paragraphs[1].trim().replace(/\s*\n\s*/g, ' '))}`, TITLE_MAX)
}

/** Problems with a published release; empty when its body is the version's CHANGELOG.md section. */
export function checkRelease(release: { name: string; body: string }, changelog: string, version: string): string[] {
  const problems: string[] = []
  const lf = (text: string) => text.replace(/\r\n/g, '\n').trim()
  let section: string | undefined
  try {
    section = changelogSection(lf(changelog), version)
  } catch (error) {
    problems.push((error as Error).message)
  }
  if (section !== undefined && lf(release.body) !== section) problems.push(`the release body is not the ${version} section of CHANGELOG.md`)
  if (!/^v\d+\.\d+\.\d+(-[0-9A-Za-z.]+)? — \S/.test(release.name)) problems.push('title is not "vX.Y.Z — <summary>"')
  if (AI_ATTRIBUTION.test(release.body) || AI_ATTRIBUTION.test(release.name)) problems.push('AI attribution in the release')
  return problems
}

/** `version` and `date-released` of CITATION.cff. */
export function citationRelease(citation: string): { version?: string; date?: string } {
  const field = (name: string) => new RegExp(`^${name}: *['"]?([^'"\\s]+)['"]? *$`, 'm').exec(citation)?.[1]
  return { version: field('version'), date: field('date-released') }
}

async function generateNotes(version: string): Promise<string> {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN
  if (!token) throw new Error('GITHUB_TOKEN is not set: it is needed to read the merged pull requests (or pass --github-notes <file>)')
  const repository = process.env.GITHUB_REPOSITORY || `pacocartones/${PACKAGE}`
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const response = await fetch(`${process.env.GITHUB_API_URL || 'https://api.github.com'}/repos/${repository}/releases/generate-notes`, {
    method: 'POST',
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' },
    body: JSON.stringify({ tag_name: `v${version}`, target_commitish: commit }),
  }).catch((error: Error) => {
    throw new Error(`GitHub generate-notes failed: ${error.message}`)
  })
  if (!response.ok) throw new Error(`GitHub generate-notes failed: HTTP ${response.status}`)
  return ((await response.json()) as { body: string }).body
}

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name)
  if (i === -1) return undefined
  if (!args[i + 1]) throw new Error(`${name} needs a file`)
  return args[i + 1]
}

/** The `section` command, in `root`: reads CITATION.cff, CHANGELOG.md and the summary file, then writes. */
export async function sectionCommand(root: string, args: string[]): Promise<void> {
  const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1]!.startsWith('--')))
  const version = (positional[0] ?? (JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { version: string }).version).replace(/^v/, '')
  const citation = citationRelease(readFileSync(resolve(root, 'CITATION.cff'), 'utf8'))
  if (citation.version !== version || !citation.date) {
    throw new Error(`CITATION.cff names version ${citation.version ?? 'none'}, not ${version}: run scripts/sync-citation-version.mjs first`)
  }
  const changelogPath = resolve(root, 'CHANGELOG.md')
  const changelog = readFileSync(changelogPath, 'utf8')
  changelogSection(changelog, version) // fails before the network when there is no section
  const notesFile = option(args, '--github-notes')
  const summaryPath = resolve(root, option(args, '--summary') ?? '.github/release-summary.md')
  const summary = existsSync(summaryPath) ? readFileSync(summaryPath, 'utf8') : undefined
  const github = parseGithubNotes(notesFile ? readFileSync(resolve(root, notesFile), 'utf8') : await generateNotes(version))
  writeFileSync(changelogPath, writeSection(changelog, version, { date: citation.date, github, summary }))
  if (summary !== undefined) unlinkSync(summaryPath)
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv
  try {
    if (command === 'section') {
      await sectionCommand(process.cwd(), rest)
      return 0
    }
    if (command === 'title' && rest[0]) {
      process.stdout.write(`${releaseTitle(readFileSync('CHANGELOG.md', 'utf8'), rest[0].replace(/^v/, ''))}\n`)
      return 0
    }
    if (command === 'check' && rest[0] && rest[1]) {
      const release = JSON.parse(readFileSync(rest[1], 'utf8')) as { name: string; body: string }
      const problems = checkRelease(release, readFileSync('CHANGELOG.md', 'utf8'), rest[0].replace(/^v/, ''))
      for (const problem of problems) console.error(`release-notes: ${problem}`)
      return problems.length === 0 ? 0 : 1
    }
  } catch (error) {
    console.error(`release-notes: ${(error as Error).message}`)
    return 1
  }
  console.error('usage: release-notes.ts section [<version>] [--github-notes <file>] [--summary <file>] | title <version> | check <version> <release.json>')
  return 2
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}
