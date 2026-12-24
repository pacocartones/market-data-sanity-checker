import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { compareRegistry } from '../src/compare/registry'
import type { Severity } from '../src/report/types'
import { registry } from '../src/rules/registry'
import type { RuleBlock } from '../src/rules/types'

/**
 * Keeps the README "Rule catalog" in sync with the rule registries: which rules
 * exist, which table each one sits in, the counts in the headings and the intro
 * sentence, and the Severity column. Also checks the rule counts repeated in the
 * README architecture image's alt text, llms.txt and docs/assets/trust-layer-flow.svg.
 * Failure messages name the exact id, block or count to fix, and the file.
 */

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const README = read('../README.md')

/** Catalog table heading (without the count) for each block. */
const TABLE_FOR_BLOCK: Record<RuleBlock | 'compare', string> = {
  price: 'Price / OHLCV',
  corporate: 'Corporate actions',
  fundamentals: 'Fundamentals',
  metadata: 'Metadata',
  compare: 'Compare',
}

/**
 * Severities a rule emits besides its default (meta.severity), read from the
 * code. The README lists them after " / " in the Severity column. When a rule
 * gains or loses a per-occurrence severity, update this map and the README row.
 */
const EXTRA_SEVERITIES: Record<string, Severity[]> = {
  // src/rules/price/return-spike.ts:94: `fullSeverity ? context.config.severity : 'info'`
  RETURN_SPIKE: ['info'],
  // src/rules/price/price-spike-intraday.ts: 'warning' when not blockable (and a high or low far from its close), 'info' next to another far close
  PRICE_SPIKE_INTRADAY: ['warning', 'info'],
  // src/rules/price/split-not-adjusted.ts: `downgradeSeverity(configured, 'warning')` (split registered nearby)
  SPLIT_NOT_ADJUSTED: ['warning'],
  // src/rules/price/insufficient-data.ts:36: `count === 0 ? 'critical' : context.config.severity`
  INSUFFICIENT_DATA: ['critical'],
  // src/rules/price/stale-price.ts:83: `severity: 'info'` (frozen with volume 0 past maxHaltSessions)
  STALE_PRICE: ['info'],
  // src/rules/price/bar-missing.ts: `downgradeSeverity(..., 'info')` (long holiday in mainland China)
  BAR_MISSING: ['info'],
  // src/rules/corporate/div-scale-100x.ts:55: `severity: 'info'` (dividend tagged special)
  DIV_SCALE_100X: ['info'],
  // src/rules/corporate/split-ratio-improbable.ts:93: `reason === 'near_one' ? 'info' : context.config.severity`
  SPLIT_RATIO_IMPROBABLE: ['info'],
  // src/rules/metadata/currency-suspect.ts:44: `severity: 'info'` (currency absent)
  CURRENCY_SUSPECT: ['info'],
  // src/rules/metadata/symbol-mapping-suspect.ts: `downgradeSeverity(..., 'info')` (ISIN of another country)
  SYMBOL_MAPPING_SUSPECT: ['info'],
  // src/compare/rules/insufficient-overlap.ts:34: `shared === 0 ? 'critical' : context.config.severity`
  INSUFFICIENT_OVERLAP: ['critical'],
  // src/compare/rules/currency-mismatch.ts: `finding('info', ...)` (one side unlabelled; sub-unit pair scaled as labelled)
  CURRENCY_MISMATCH: ['info'],
  // src/compare/rules/dividend-mismatch.ts: differing valid explicit currencies
  DIVIDEND_MISMATCH: ['info'],
}

interface CatalogRow {
  id: string
  severities: string[]
  line: number
}

interface CatalogTable {
  title: string
  count: number | undefined
  rows: CatalogRow[]
}

interface Catalog {
  intro: string
  tables: CatalogTable[]
}

function parseCatalog(markdown: string): Catalog {
  const lines = markdown.split('\n')
  const start = lines.findIndex((l) => l.trim() === '## Rule catalog')
  if (start === -1) throw new Error('README.md has no "## Rule catalog" heading')
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## '))
  if (end === -1) end = lines.length

  const tables: CatalogTable[] = []
  const intro: string[] = []
  let current: CatalogTable | undefined
  for (let i = start + 1; i < end; i++) {
    const line = lines[i] ?? ''
    const heading = /^###\s+(.+?)\s*$/.exec(line)
    if (heading) {
      const text = heading[1] ?? ''
      // "Price / OHLCV (14)" or "Compare (multi-source, 8)"
      const m = /^(.*?)\s*\((?:[^)]*?,\s*)?(\d+)\)$/.exec(text)
      current = { title: m ? (m[1] ?? '').trim() : text.trim(), count: m ? Number(m[2]) : undefined, rows: [] }
      tables.push(current)
      continue
    }
    if (!current) {
      intro.push(line)
      continue
    }
    if (!line.startsWith('|')) continue
    const cells = line.split('|').slice(1, -1).map((c) => c.trim())
    const id = /`([A-Z0-9_]+)`/.exec(cells[0] ?? '')?.[1]
    if (!id) continue // header and separator rows
    current.rows.push({
      id,
      severities: (cells[1] ?? '').split('/').map((s) => s.trim()),
      line: i + 1,
    })
  }
  return { intro: intro.join(' ').replace(/\s+/g, ' '), tables }
}

const catalog = parseCatalog(README)

const expectedTable = new Map<string, string>()
const defaultSeverity = new Map<string, Severity>()
for (const rule of registry) {
  expectedTable.set(rule.meta.id, TABLE_FOR_BLOCK[rule.meta.block])
  defaultSeverity.set(rule.meta.id, rule.meta.severity)
}
for (const rule of compareRegistry) {
  expectedTable.set(rule.meta.id, TABLE_FOR_BLOCK.compare)
  defaultSeverity.set(rule.meta.id, rule.meta.severity)
}

const rows = catalog.tables.flatMap((t) => t.rows.map((r) => ({ ...r, table: t.title })))

describe('README rule catalog', () => {
  it('has one table per block, in registry order', () => {
    expect(catalog.tables.map((t) => t.title), 'README "### " headings in the Rule catalog').toEqual(
      Object.values(TABLE_FOR_BLOCK),
    )
  })

  it('lists every registered rule once, and no other id', () => {
    const problems: string[] = []
    const seen = new Map<string, number>()
    for (const row of rows) {
      const prev = seen.get(row.id)
      if (prev !== undefined) problems.push(`${row.id} is listed twice (README.md lines ${prev} and ${row.line})`)
      else seen.set(row.id, row.line)
      if (!expectedTable.has(row.id)) {
        problems.push(`${row.id} (README.md line ${row.line}) is not in src/rules/registry.ts or src/compare/registry.ts`)
      }
    }
    for (const [id, table] of expectedTable) {
      if (!seen.has(id)) problems.push(`${id} is registered but missing from the README; add it to the "${table}" table`)
    }
    expect(problems).toEqual([])
  })

  it('puts each rule in the table of its block', () => {
    const problems = rows
      .filter((r) => expectedTable.has(r.id) && expectedTable.get(r.id) !== r.table)
      .map((r) => `${r.id} (README.md line ${r.line}) is in "${r.table}" but belongs in "${expectedTable.get(r.id)}"`)
    expect(problems).toEqual([])
  })

  it('heading counts equal the registry counts', () => {
    const problems: string[] = []
    for (const [block, title] of Object.entries(TABLE_FOR_BLOCK)) {
      const expected =
        block === 'compare' ? compareRegistry.length : registry.filter((r) => r.meta.block === block).length
      const table = catalog.tables.find((t) => t.title === title)
      if (!table) continue // reported by the heading test
      if (table.count !== expected) {
        problems.push(`heading "${title}" says (${table.count ?? 'no count'}), the registry has ${expected}`)
      }
      if (table.rows.length !== expected) {
        problems.push(`table "${title}" has ${table.rows.length} rows, the registry has ${expected}`)
      }
    }
    expect(problems).toEqual([])
  })

  it('intro sentence totals equal the registry counts', () => {
    const single = registry.length
    const multi = compareRegistry.length
    const problems: string[] = []
    const total = /\*\*(\d+) rules\*\*/.exec(catalog.intro)?.[1]
    const singleSource = /(\d+) single-source/.exec(catalog.intro)?.[1]
    const multiSource = /(\d+) multi-source/.exec(catalog.intro)?.[1]
    if (Number(total) !== single + multi) {
      problems.push(`intro says "**${total ?? '?'} rules**", the registries have ${single + multi}`)
    }
    if (Number(singleSource) !== single) {
      problems.push(`intro says "${singleSource ?? '?'} single-source", src/rules/registry.ts has ${single}`)
    }
    if (Number(multiSource) !== multi) {
      problems.push(`intro says "${multiSource ?? '?'} multi-source", src/compare/registry.ts has ${multi}`)
    }
    expect(problems).toEqual([])
  })

  // The counts repeated outside the catalog. Each pattern must still match: a place that drops
  // its count fails here, so a removed number is a decision made in this test, not by accident.
  it.each([
    { file: 'README.md', label: 'architecture image alt text', text: README, pattern: /alt="[^"]*?with (\d+) rules/ },
    { file: 'llms.txt', label: 'total', text: read('../llms.txt'), pattern: /Rule corpus: (\d+) rules/ },
    { file: 'llms.txt', label: 'single-source', text: read('../llms.txt'), pattern: /Rule corpus: \d+ rules — (\d+) single-source/ },
    { file: 'llms.txt', label: 'compare', text: read('../llms.txt'), pattern: /plus (\d+) multi-source compare rules/ },
    { file: 'docs/assets/trust-layer-flow.svg', label: 'aria-label', text: read('../docs/assets/trust-layer-flow.svg'), pattern: /aria-label="[^"]*?with (\d+) rules/ },
    { file: 'docs/assets/trust-layer-flow.svg', label: 'visible text', text: read('../docs/assets/trust-layer-flow.svg'), pattern: />1 · validate — (\d+) rules</ },
  ])('$file ($label) states the registry count', ({ file, label, text, pattern }) => {
    const expected =
      label === 'single-source'
        ? registry.length
        : label === 'compare'
          ? compareRegistry.length
          : registry.length + compareRegistry.length
    const found = pattern.exec(text)?.[1]
    expect(found, `${file} (${label}) no longer contains a rule count matching ${String(pattern)}`).toBeDefined()
    expect(Number(found), `${file} (${label}) says ${found} rules, the registries have ${expected}`).toBe(expected)
  })

  it('first severity is meta.severity; extra severities are the ones the rule emits', () => {
    const problems: string[] = []
    for (const row of rows) {
      const meta = defaultSeverity.get(row.id)
      if (meta === undefined) continue // reported by the id test
      const [first, ...extra] = row.severities
      if (first !== meta) {
        problems.push(`${row.id} (README.md line ${row.line}): first severity is "${first}", meta.severity is "${meta}"`)
      }
      const allowed = EXTRA_SEVERITIES[row.id] ?? []
      const expected = [meta, ...allowed].join(' / ')
      for (const s of extra) {
        if (!allowed.includes(s as Severity)) {
          problems.push(`${row.id} (README.md line ${row.line}): extra severity "${s}" is not one the rule emits; write "${expected}"`)
        }
      }
      for (const s of allowed) {
        if (!extra.includes(s)) {
          problems.push(`${row.id} (README.md line ${row.line}): the rule can also emit "${s}"; write "${expected}"`)
        }
      }
    }
    expect(problems).toEqual([])
  })

  it('pins extra severities only for registered rules, never their default', () => {
    for (const [id, extras] of Object.entries(EXTRA_SEVERITIES)) {
      expect(defaultSeverity.has(id), `EXTRA_SEVERITIES has ${id}, which is not registered`).toBe(true)
      expect(extras, `EXTRA_SEVERITIES[${id}] repeats meta.severity`).not.toContain(defaultSeverity.get(id))
    }
  })
})
