// Every issue form sets a native issue type (standards v2), every label it still sets exists in
// .github/labels.tsv, none sets good first issue or help wanted (only a maintainer adds those), and
// its name and description are 3 to 200 characters long (GitHub rejects the form otherwise).
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseDocument } from 'yaml'
import { describe, expect, it } from 'vitest'

const dir = fileURLToPath(new URL('../.github/ISSUE_TEMPLATE/', import.meta.url))
const labelsFile = fileURLToPath(new URL('../.github/labels.tsv', import.meta.url))
const TYPES = ['Task', 'Bug', 'Feature', 'Docs', 'Data']
const MAINTAINER_ONLY = ['good first issue', 'help wanted']
const LENGTH = { min: 3, max: 200 } // GitHub's limits for an issue form's name and description

const labels = new Set(
  readFileSync(labelsFile, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('#'))
    .map((line) => line.split('\t')[0]),
)
const forms = readdirSync(dir).filter((file) => /\.ya?ml$/.test(file) && file !== 'config.yml')

describe('issue forms', () => {
  it('finds the forms and the labels', () => {
    expect(forms.length).toBeGreaterThanOrEqual(5)
    expect(labels.has('good first issue')).toBe(true)
  })

  it('has no Markdown issue template, which the checks below would not read', () => {
    const markdown = readdirSync(dir).filter((file) => /\.md$/i.test(file))
    expect(
      markdown,
      `.github/ISSUE_TEMPLATE/ has Markdown template(s) ${markdown.join(', ')}: write an issue form (.yml) instead, ` +
        'so its type and labels are checked here (a Markdown template could set good first issue unchecked)',
    ).toEqual([])
  })

  for (const file of forms) {
    it(`${file} sets a valid type, only known labels, no maintainer-only label and valid lengths`, () => {
      const document = parseDocument(readFileSync(`${dir}${file}`, 'utf8'), { uniqueKeys: true })
      expect(document.errors).toEqual([])
      const form = document.toJS() as { name?: unknown; description?: unknown; type?: unknown; labels?: unknown }
      for (const text of [form.name, form.description]) {
        expect(typeof text).toBe('string')
        expect((text as string).length).toBeGreaterThanOrEqual(LENGTH.min)
        expect((text as string).length).toBeLessThanOrEqual(LENGTH.max)
      }
      expect(TYPES).toContain(form.type)
      const set = form.labels === undefined ? [] : form.labels
      expect(Array.isArray(set)).toBe(true)
      for (const label of set as unknown[]) expect(labels).toContain(label)
      for (const label of MAINTAINER_ONLY) expect(set).not.toContain(label)
    })
  }
})
