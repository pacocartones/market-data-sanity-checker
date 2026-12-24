import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildCompareContext } from '../src/compare/engine'
import { compareRegistry } from '../src/compare/registry'
import type { Bar, Dividend, MarketDataSet, Split } from '../src/schema/market-data'

/**
 * Keeps the README table "Evidence keys of the compare findings" in sync with the
 * compare rules: every `evidence` key a rule puts in a finding is listed for that
 * rule, no listed key is one the rule never emits, and the Reasons column names the
 * `reason` values each key really comes with. The emitted keys are read from real
 * findings: every registered compare rule runs, with its default parameters, on the
 * small synthetic pairs below, which reach every `reason` of every rule. Failure
 * messages name the rule, the key and the README line to fix.
 */

const README = readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8')
const HEADING = '#### Evidence keys of the compare findings'
/** Written in the Reasons column of a rule with no `reason` key. */
const NO_REASON = '—'

const DAY = 24 * 60 * 60 * 1000

function bars(closes: number[], start = '2026-01-05', volume = (_: number) => 1_000_000): Bar[] {
  const first = Date.parse(start)
  return closes.map((close, i) => ({
    timestamp: new Date(first + i * DAY).toISOString().slice(0, 10),
    open: close,
    high: close,
    low: close,
    close,
    volume: volume(i),
  }))
}

const closes = (n: number, from = 100) => Array.from({ length: n }, (_, i) => from + i * 0.5)
const PENCE = closes(15, 480.5)

function dataset(source: string, overrides: Partial<MarketDataSet> = {}): MarketDataSet {
  return { symbol: 'TEST', source, bars: bars(closes(15)), ...overrides }
}

const dividend = (exDate: string, amount: number): Dividend => ({ exDate, amount })
const split = (exDate: string, numerator: number, denominator: number): Split => ({ exDate, numerator, denominator })

/** Pairs of datasets that together reach every finding shape of every compare rule. */
const PAIRS: Array<{ name: string; a: MarketDataSet; b: MarketDataSet }> = [
  { name: 'different symbols', a: dataset('x'), b: dataset('y', { symbol: 'OTHER' }) },
  { name: 'three shared dates', a: dataset('x', { bars: bars(closes(3)) }), b: dataset('y', { bars: bars(closes(3)) }) },
  { name: 'invalid label on a', a: dataset('x', { currency: 'usd' }), b: dataset('y', { currency: 'USD' }) },
  { name: 'invalid label on b', a: dataset('x', { currency: 'USD' }), b: dataset('y', { currency: 'usd' }) },
  { name: 'invalid labels on both', a: dataset('x', { currency: 'usd' }), b: dataset('y', { currency: 'eur' }) },
  // Closes 100x apart: with closes that agree, a missing label on one side reports nothing.
  { name: 'no label on a', a: dataset('x'), b: dataset('y', { currency: 'USD', bars: bars(closes(15).map((c) => c * 100)) }) },
  { name: 'no label on b', a: dataset('x', { currency: 'USD' }), b: dataset('y', { bars: bars(closes(15).map((c) => c * 100)) }) },
  { name: 'different currencies', a: dataset('x', { currency: 'USD' }), b: dataset('y', { currency: 'EUR' }) },
  {
    name: 'sub-unit pair with no shared date',
    a: dataset('x', { currency: 'GBX', bars: bars(PENCE) }),
    b: dataset('y', { currency: 'GBP', bars: bars(PENCE.map((c) => c / 100), '2026-06-01') }),
  },
  {
    name: 'sub-unit pair scaled as labelled',
    a: dataset('x', { currency: 'GBX', bars: bars(PENCE) }),
    b: dataset('y', { currency: 'GBP', bars: bars(PENCE.map((c) => c / 100)) }),
  },
  {
    name: 'sub-unit pair with a residual gap',
    a: dataset('x', { currency: 'GBX', bars: bars(PENCE) }),
    b: dataset('y', { currency: 'GBP', bars: bars(PENCE.map((c) => (c / 100) * 1.05)) }),
  },
  {
    name: 'sub-unit pair whose labels contradict the closes',
    a: dataset('x', { currency: 'GBX', bars: bars(PENCE) }),
    b: dataset('y', { currency: 'GBP', bars: bars(PENCE) }),
  },
  { name: 'b ends three sessions later', a: dataset('x', { bars: bars(closes(12)) }), b: dataset('y') },
  { name: 'systematic close gap', a: dataset('x'), b: dataset('y', { bars: bars(closes(15).map((c) => c * 1.02)) }) },
  {
    name: 'a stretch of closes at double the price',
    a: dataset('x'),
    b: dataset('y', { bars: bars(closes(15).map((c, i) => (i < 6 ? c * 2 : c))) }),
  },
  {
    name: 'one bad close',
    a: dataset('x'),
    b: dataset('y', { bars: bars(closes(15).map((c, i) => (i === 7 ? c * 1.1 : c))) }),
  },
  {
    name: 'systematic volume gap',
    a: dataset('x'),
    b: dataset('y', { bars: bars(closes(15), undefined, () => 3_000_000) }),
  },
  {
    name: 'dividends missing on each side and one amount apart, ex-dates two days apart',
    a: dataset('x', { dividends: [dividend('2026-01-06', 0.5), dividend('2026-01-08', 0.2)] }),
    b: dataset('y', { dividends: [dividend('2026-01-10', 0.6), dividend('2026-01-19', 0.3)] }),
  },
  {
    name: 'dividends one amount apart on the same ex-date',
    a: dataset('x', { dividends: [dividend('2026-01-06', 0.5)] }),
    b: dataset('y', { dividends: [dividend('2026-01-06', 0.6)] }),
  },
  {
    name: 'matched dividends with differing explicit currencies and ex-dates',
    a: dataset('x', { currency: 'USD', dividends: [{ ...dividend('2026-01-06', 1), currency: 'GBP' }] }),
    b: dataset('y', { currency: 'USD', dividends: [{ ...dividend('2026-01-08', 100), currency: 'GBX' }] }),
  },
  {
    name: 'splits missing on each side and one ratio apart, ex-dates two days apart',
    a: dataset('x', { splits: [split('2026-01-06', 2, 1), split('2026-01-08', 3, 1)] }),
    b: dataset('y', { splits: [split('2026-01-10', 4, 1), split('2026-01-19', 1, 2)] }),
  },
  {
    name: 'splits one ratio apart on the same ex-date',
    a: dataset('x', { splits: [split('2026-01-06', 2, 1)] }),
    b: dataset('y', { splits: [split('2026-01-06', 3, 1)] }),
  },
]

/** rule id → evidence key → the `reason` values it came with (NO_REASON when the finding has none). */
const emitted = new Map<string, Map<string, Set<string>>>()
for (const rule of compareRegistry) emitted.set(rule.meta.id, new Map())
for (const { name, a, b } of PAIRS) {
  const alignment = buildCompareContext(a, b)
  for (const rule of compareRegistry) {
    const context = { config: { severity: rule.meta.severity, params: { ...rule.meta.defaultParams } }, ...alignment }
    for (const finding of rule.check(a, b, context)) {
      const evidence = finding.evidence ?? {}
      const reason = typeof evidence.reason === 'string' ? evidence.reason : NO_REASON
      const keys = emitted.get(rule.meta.id)!
      for (const key of Object.keys(evidence)) {
        if (!keys.has(key)) keys.set(key, new Set())
        keys.get(key)!.add(reason)
      }
      if (Object.keys(evidence).length === 0) throw new Error(`${rule.meta.id} gave a finding with no evidence on "${name}"`)
    }
  }
}

/** Every `reason` value a rule emitted (empty for rules with no `reason` key). */
function reasonsOf(rule: string): Set<string> {
  return new Set([...(emitted.get(rule)?.get('reason') ?? [])])
}

interface DocumentedRow {
  keys: string[]
  rule: string
  holds: string
  reasons: string
  line: number
}

function parseEvidenceTable(markdown: string): DocumentedRow[] {
  const lines = markdown.split('\n')
  const start = lines.findIndex((l) => l.trim() === HEADING)
  if (start === -1) throw new Error(`README.md has no "${HEADING}" heading`)
  const rows: DocumentedRow[] = []
  let inTable = false
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (!line.startsWith('|')) {
      if (inTable) break
      continue
    }
    inTable = true
    const cells = line.split('|').slice(1, -1).map((c) => c.trim())
    const keys = [...(cells[0] ?? '').matchAll(/`([^`]+)`/g)].map((m) => m[1]!)
    if (keys.length === 0) continue // header and separator rows
    rows.push({ keys, rule: cells[1] ?? '', holds: cells[2] ?? '', reasons: cells[3] ?? '', line: i + 1 })
  }
  return rows
}

/** The Reasons cell as a set: "—", "every", "every except `x`, `y`" or "`x`, `y`". */
function documentedReasons(row: DocumentedRow): Set<string> {
  const listed = [...row.reasons.matchAll(/`([^`]+)`/g)].map((m) => m[1]!)
  if (row.reasons === NO_REASON) return new Set([NO_REASON])
  if (row.reasons === 'every') return reasonsOf(row.rule)
  if (row.reasons.startsWith('every except ')) return new Set([...reasonsOf(row.rule)].filter((r) => !listed.includes(r)))
  return new Set(listed)
}

const sorted = (set: Set<string>) => [...set].sort().join(', ')
const rows = parseEvidenceTable(README)

describe('README evidence keys of the compare findings', () => {
  it('runs every compare rule to at least one finding', () => {
    const silent = [...emitted].filter(([, keys]) => keys.size === 0).map(([rule]) => rule)
    expect(silent, 'compare rules no dataset in this test reaches').toEqual([])
  })

  it('names a registered compare rule, without backticks, in the Rule column', () => {
    const ids = new Set(compareRegistry.map((rule) => rule.meta.id))
    const problems = rows
      .filter((row) => !ids.has(row.rule))
      .map((row) => `README.md line ${row.line}: "${row.rule}" is not a compare rule id written without backticks`)
    expect(problems).toEqual([])
  })

  it('lists every key each rule emits, and no other', () => {
    const problems: string[] = []
    const documented = new Map<string, number>()
    for (const row of rows) {
      for (const key of row.keys) {
        const id = `${row.rule} ${key}`
        const previous = documented.get(id)
        if (previous !== undefined) problems.push(`${row.rule} \`${key}\` is listed twice (README.md lines ${previous} and ${row.line})`)
        documented.set(id, row.line)
        if (emitted.has(row.rule) && !emitted.get(row.rule)!.has(key)) {
          problems.push(`${row.rule} \`${key}\` (README.md line ${row.line}) is not a key the rule emits`)
        }
      }
    }
    for (const [rule, keys] of emitted) {
      for (const key of keys.keys()) {
        if (!documented.has(`${rule} ${key}`)) problems.push(`${rule} emits \`${key}\`, which the README table does not list`)
      }
    }
    expect(problems).toEqual([])
  })

  it('names the reasons each key comes with', () => {
    const problems: string[] = []
    for (const row of rows) {
      for (const key of row.keys) {
        const actual = emitted.get(row.rule)?.get(key)
        if (actual === undefined) continue // reported by the key test
        const expected = documentedReasons(row)
        if (sorted(expected) !== sorted(actual)) {
          problems.push(
            `${row.rule} \`${key}\` (README.md line ${row.line}): the README gives reasons "${sorted(expected)}", ` +
              `the rule emits it with "${sorted(actual)}"`,
          )
        }
      }
    }
    expect(problems).toEqual([])
  })

  it('lists, in the `reason` row, every reason value the rule emits', () => {
    const problems: string[] = []
    for (const row of rows.filter((r) => r.keys.includes('reason'))) {
      const listed = new Set([...row.holds.matchAll(/`([^`]+)`/g)].map((m) => m[1]!))
      if (sorted(listed) !== sorted(reasonsOf(row.rule))) {
        problems.push(
          `${row.rule} \`reason\` (README.md line ${row.line}) lists "${sorted(listed)}", the rule emits "${sorted(reasonsOf(row.rule))}"`,
        )
      }
    }
    expect(problems).toEqual([])
  })
})
