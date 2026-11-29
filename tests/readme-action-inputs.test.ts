import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseDocument } from 'yaml'
import { describe, expect, it } from 'vitest'

/**
 * Keeps the README's GitHub Action inputs table in sync with action.yml: the
 * same inputs, and the same default for each. The Default column reads
 * `required` for a required input with no default, `empty` for an empty-string
 * default, and the value in backticks otherwise. Failure messages name the input.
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

function actionDefaults(): Map<string, string> {
  const document = parseDocument(read('../action.yml'), { uniqueKeys: true })
  if (document.errors.length > 0) throw new Error(`action.yml: ${document.errors.join('; ')}`)
  const inputs = (document.toJS() as { inputs?: Record<string, ActionInput> }).inputs ?? {}
  return new Map(Object.entries(inputs).map(([name, input]) => [name, expectedDefault(name, input)]))
}

/** Rows of the `| Input | Default | What it does |` table in the README's "### GitHub Action" section. */
function readmeDefaults(): Map<string, string> {
  const lines = read('../README.md').split('\n')
  const start = lines.findIndex((line) => line.trim() === '### GitHub Action')
  if (start === -1) throw new Error('README.md has no "### GitHub Action" heading')
  let end = lines.findIndex((line, i) => i > start && /^#{1,3} /.test(line))
  if (end === -1) end = lines.length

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
