import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseDocument } from 'yaml'
import { describe, expect, it } from 'vitest'

/**
 * Keeps the README's GitHub Action inputs table in sync with action.yml: the
 * same inputs, and the same default for each. The Default column reads
 * `required` for a required input with no default, `empty` for an empty-string
 * default, and the value in backticks otherwise. Also keeps the README's
 * "Outputs:" sentence listing the names of action.yml `outputs`. Failure
 * messages name the input or output.
 */

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')

interface ActionInput {
  description?: unknown
  required?: unknown
  default?: unknown
}

/** Default column text that action.yml implies for one input. */
function expectedDefault(name: string, input: ActionInput): string {
  if (input.default === undefined) {
    if (input.required !== true) throw new Error(`action.yml: input '${name}' is optional but has no default`)
    return 'required'
  }
  if (typeof input.default !== 'string') throw new Error(`action.yml: input '${name}' has a non-string default`)
  return input.default === '' ? 'empty' : `\`${input.default}\``
}

function actionYml(): { inputs?: Record<string, ActionInput>; outputs?: Record<string, unknown> } {
  const document = parseDocument(read('../action.yml'), { uniqueKeys: true })
  if (document.errors.length > 0) throw new Error(`action.yml: ${document.errors.join('; ')}`)
  return document.toJS() as { inputs?: Record<string, ActionInput>; outputs?: Record<string, unknown> }
}

function actionDefaults(): Map<string, string> {
  const inputs = actionYml().inputs ?? {}
  return new Map(Object.entries(inputs).map(([name, input]) => [name, expectedDefault(name, input)]))
}

function actionOutputs(): string[] {
  return Object.keys(actionYml().outputs ?? {})
}

/** Lines of the README's "### GitHub Action" section: [start, end) line indexes. */
function readmeActionSection(): { lines: string[]; start: number; end: number } {
  const lines = read('../README.md').split('\n')
  const start = lines.findIndex((line) => line.trim() === '### GitHub Action')
  if (start === -1) throw new Error('README.md has no "### GitHub Action" heading')
  let end = lines.findIndex((line, i) => i > start && /^#{1,3} /.test(line))
  if (end === -1) end = lines.length
  return { lines, start, end }
}

/**
 * Output names in the README's "Outputs:" paragraph of the "### GitHub Action"
 * section: the backticked names in its first sentence, ignoring parenthesized
 * notes such as "(path of the JSON report)".
 */
function readmeOutputs(): string[] {
  const { lines, start, end } = readmeActionSection()
  const first = lines.findIndex((line, i) => i > start && i < end && line.startsWith('Outputs:'))
  if (first === -1) throw new Error('README.md "### GitHub Action" has no paragraph starting "Outputs:"')
  const paragraph: string[] = []
  for (let i = first; i < end && (lines[i] ?? '').trim() !== ''; i++) paragraph.push((lines[i] ?? '').trim())
  const sentence = paragraph
    .join(' ')
    .slice('Outputs:'.length)
    .replace(/\([^)]*\)/g, '')
    .split('.')[0] ?? ''
  const names = [...sentence.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '')
  const seen = new Set<string>()
  for (const name of names) {
    if (seen.has(name)) throw new Error(`README.md:${first + 1}: output '${name}' is listed twice`)
    seen.add(name)
  }
  return names
}

/** Rows of the `| Input | Default | What it does |` table in the README's "### GitHub Action" section. */
function readmeDefaults(): Map<string, string> {
  const { lines, start, end } = readmeActionSection()

  const header = lines.findIndex(
    (line, i) => i > start && i < end && /^\|\s*Input\s*\|\s*Default\s*\|\s*What it does\s*\|$/.test(line.trim()),
  )
  if (header === -1) throw new Error('README.md "### GitHub Action" has no "| Input | Default | What it does |" table')

  const rows = new Map<string, string>()
  for (let i = header + 2; i < end; i++) {
    const line = (lines[i] ?? '').trim()
    if (!line.startsWith('|')) break
    const cells = line.slice(1, -1).split('|').map((cell) => cell.trim())
    const name = /^`([^`]+)`$/.exec(cells[0] ?? '')?.[1]
    if (name === undefined) throw new Error(`README.md:${i + 1}: Input cell is not one \`name\`: ${cells[0]}`)
    if (rows.has(name)) throw new Error(`README.md:${i + 1}: input '${name}' is listed twice`)
    rows.set(name, cells[1] ?? '')
  }
  return rows
}

describe('README GitHub Action inputs table', () => {
  const action = actionDefaults()
  const readme = readmeDefaults()

  it('finds the inputs in action.yml and in the README', () => {
    expect(action.size).toBeGreaterThan(0)
    expect(readme.size).toBeGreaterThan(0)
  })

  it('lists exactly the inputs of action.yml', () => {
    const missing = [...action.keys()].filter((name) => !readme.has(name))
    const extra = [...readme.keys()].filter((name) => !action.has(name))
    expect(missing, `inputs in action.yml but not in the README table: ${missing.join(', ')}`).toEqual([])
    expect(extra, `inputs in the README table but not in action.yml: ${extra.join(', ')}`).toEqual([])
  })

  it('gives each input the default of action.yml', () => {
    for (const [name, expected] of action) {
      if (!readme.has(name)) continue // reported by the test above
      expect(readme.get(name), `README default for input '${name}'`).toBe(expected)
    }
  })
})

describe('README GitHub Action outputs', () => {
  const action = actionOutputs()
  const readme = readmeOutputs()

  it('finds the outputs in action.yml and in the README', () => {
    expect(action.length).toBeGreaterThan(0)
    expect(readme.length).toBeGreaterThan(0)
  })

  it('lists exactly the outputs of action.yml', () => {
    const missing = action.filter((name) => !readme.includes(name))
    const extra = readme.filter((name) => !action.includes(name))
    expect(missing, `outputs in action.yml but not in the README "Outputs:" list: ${missing.join(', ')}`).toEqual([])
    expect(extra, `outputs in the README "Outputs:" list but not in action.yml: ${extra.join(', ')}`).toEqual([])
  })
})
