import { describe, expect, it } from 'vitest'
import type { Dividend, MarketDataSet, Split } from '../../src/schema/market-data'
import type { CompareContext, CompareRule } from '../../src/compare/types'
import { buildCompareContext } from '../../src/compare/engine'
import { dividendMismatch } from '../../src/compare/rules/dividend-mismatch'
import { splitMismatch } from '../../src/compare/rules/split-mismatch'
import { compareNumbers, compareText, matchCorporateActions } from '../../src/compare/match-corporate-actions'

const MS_PER_DAY = 24 * 60 * 60 * 1000

function withDividends(source: string, dividends: Dividend[]): MarketDataSet {
  return { symbol: 'TEST', source, bars: [], dividends }
}
function withSplits(source: string, splits: Split[]): MarketDataSet {
  return { symbol: 'TEST', source, bars: [], splits }
}
function run(rule: CompareRule, a: MarketDataSet, b: MarketDataSet, params: Record<string, number> = {}) {
  const context: CompareContext = {
    config: { severity: rule.meta.severity, params: { ...rule.meta.defaultParams, ...params } },
    ...buildCompareContext(a, b),
  }
  return rule.check(a, b, context).map((finding) => finding.evidence)
}

interface Event {
  exDate: string
  value: number
  /** A secondary field, like a dividend's `type`: it orders events of one value but never blocks a value match. */
  tag?: string
}
const byValue = (x: Event, y: Event) => compareNumbers(x.value, y.value)
const byEvent = (x: Event, y: Event) => byValue(x, y) || compareText(x.tag, y.tag)

/** Pairs as [a index, b index], sorted. */
function pairsOf(a: readonly Event[], b: readonly Event[], windowDays: number): Array<[number, number]> {
  const { matchOfA, matchOfB } = matchCorporateActions(a, b, windowDays, byEvent, byValue)
  matchOfA.forEach((j, i) => { if (j >= 0) expect(matchOfB[j]).toBe(i) })
  matchOfB.forEach((i, j) => { if (i >= 0) expect(matchOfA[i]).toBe(j) })
  return matchOfA.flatMap((j, i): Array<[number, number]> => (j >= 0 ? [[i, j]] : []))
}

/** Pairs as their event values, order-free, so permuted or swapped inputs can be compared. */
function valuePairs(a: readonly Event[], b: readonly Event[], windowDays: number): string[] {
  return pairsOf(a, b, windowDays).map(([i, j]) => JSON.stringify([a[i], b[j]])).sort()
}

function lexicographicallyBefore(x: readonly number[], y: readonly number[]): boolean {
  const k = x.findIndex((value, index) => value !== y[index])
  return k >= 0 && x[k]! < y[k]!
}

/**
 * Quadratic reference for the rule stated in src/compare/match-corporate-actions.ts:
 * same date first (events equal in every field, then events of an equal value,
 * then the rest, each in (value, tag) order), then repeatedly the unmatched a/b
 * pair at the smallest distance within the window, ties by the pair's earlier
 * date, then the last event of that date and the first event of the later date
 * in (date, value, tag) order.
 */
function referencePairs(a: readonly Event[], b: readonly Event[], windowDays: number): string[] {
  if (!(windowDays >= 0)) return []
  type Node = { side: number; index: number; time: number; event: Event; matched: boolean }
  const nodes: Node[] = [
    ...a.map((event, index) => ({ side: 0, index, time: Date.parse(event.exDate), event, matched: false })),
    ...b.map((event, index) => ({ side: 1, index, time: Date.parse(event.exDate), event, matched: false })),
  ].filter((node) => !Number.isNaN(node.time))
  nodes.sort((x, y) => x.time - y.time || byEvent(x.event, y.event) || x.side - y.side || x.index - y.index)
  const pairs: string[] = []
  const pair = (x: Node, y: Node) => {
    x.matched = true
    y.matched = true
    const [nodeA, nodeB] = x.side === 0 ? [x, y] : [y, x]
    pairs.push(JSON.stringify([nodeA.event, nodeB.event]))
  }
  for (const time of new Set(nodes.map((node) => node.time))) {
    const sideA = nodes.filter((node) => node.time === time && node.side === 0)
    const sideB = nodes.filter((node) => node.time === time && node.side === 1)
    for (const same of [byEvent, byValue]) {
      for (const x of sideA.filter((node) => !node.matched)) {
        const y = sideB.find((node) => !node.matched && same(x.event, node.event) === 0)
        if (y) pair(x, y)
      }
    }
    const restA = sideA.filter((node) => !node.matched)
    const restB = sideB.filter((node) => !node.matched)
    for (let k = 0; k < Math.min(restA.length, restB.length); k += 1) pair(restA[k]!, restB[k]!)
  }
  for (;;) {
    let best: { x: Node; y: Node; rank: number[] } | undefined
    nodes.forEach((x, p) => {
      nodes.forEach((y, q) => {
        if (q <= p || x.matched || y.matched || x.side === y.side) return
        if ((y.time - x.time) / MS_PER_DAY > windowDays) return
        const rank = [y.time - x.time, x.time, -p, q]
        if (!best || lexicographicallyBefore(rank, best.rank)) best = { x, y, rank }
      })
    })
    if (!best) return pairs.sort()
    pair(best.x, best.y)
  }
}

describe('corporate action matching', () => {
  it('keeps an exact fractional-day boundary despite multiplication rounding', () => {
    const a = [{ exDate: '1970-01-01T00:00:00.000Z', value: 1 }]
    const b = [{ exDate: '1970-01-01T00:00:00.031Z', value: 1 }]
    expect(pairsOf(a, b, 31 / MS_PER_DAY)).toEqual([[0, 0]])
    expect(pairsOf(a, b, 30 / MS_PER_DAY)).toEqual([])
  })

  it('matches the same-date event first, even when another candidate comes first in the input', () => {
    const a = withDividends('a', [{ exDate: '2024-06-07', amount: 1 }])
    const b = withDividends('b', [{ exDate: '2024-06-05', amount: 2 }, { exDate: '2024-06-07', amount: 1 }])
    expect(run(dividendMismatch, a, b)).toEqual([{ reason: 'missing_in_a', exDate: '2024-06-05', amount_b: 2 }])
  })

  it('otherwise matches the nearest event in the window', () => {
    const a = withSplits('a', [{ exDate: '2024-06-10', numerator: 2, denominator: 1 }])
    const b = withSplits('b', [
      { exDate: '2024-06-04', numerator: 2, denominator: 1 },
      { exDate: '2024-06-08', numerator: 3, denominator: 1 },
    ])
    expect(run(splitMismatch, a, b)).toEqual([
      { reason: 'ratio_differs', exDate: '2024-06-10', exDate_b: '2024-06-08', ratio_a: 2, ratio_b: 3 },
      { reason: 'missing_in_a', exDate: '2024-06-04', ratio_b: 2 },
    ])
  })

  it('matches one-to-one: two events that used to share one match leave one missing', () => {
    const a = withDividends('a', [{ exDate: '2024-06-03', amount: 1 }, { exDate: '2024-06-05', amount: 1 }])
    const b = withDividends('b', [{ exDate: '2024-06-04', amount: 1 }])
    expect(run(dividendMismatch, a, b)).toEqual([{ reason: 'missing_in_b', exDate: '2024-06-05', amount_a: 1 }])
    expect(run(dividendMismatch, b, a)).toEqual([{ reason: 'missing_in_a', exDate: '2024-06-05', amount_b: 1 }])
  })

  it('breaks a distance tie by the earlier date, whatever the input order or the side', () => {
    const a = [{ exDate: '2024-06-10', value: 1 }]
    const b = [{ exDate: '2024-06-12', value: 1 }, { exDate: '2024-06-08', value: 1 }]
    const expected = [JSON.stringify([a[0], b[1]])]
    expect(valuePairs(a, b, 7)).toEqual(expected)
    expect(valuePairs(a, [...b].reverse(), 7)).toEqual(expected)
    expect(valuePairs(b, a, 7).map((pair) => JSON.stringify(JSON.parse(pair).reverse()))).toEqual(expected)
  })

  it('breaks a tie between events on one date by their value, not by input order', () => {
    const a = [{ exDate: '2024-06-10', value: 1 }]
    const b = [{ exDate: '2024-06-12', value: 3 }, { exDate: '2024-06-12', value: 2 }]
    const expected = [JSON.stringify([a[0], { exDate: '2024-06-12', value: 2 }])]
    expect(valuePairs(a, b, 7)).toEqual(expected)
    expect(valuePairs(a, [...b].reverse(), 7)).toEqual(expected)
  })

  it('matches several dividends on one date with their own copies', () => {
    const dividends: Dividend[] = [
      { exDate: '2024-06-07', amount: 0.25, type: 'regular' },
      { exDate: '2024-06-07', amount: 1.5, type: 'special' },
      { exDate: '2024-06-10', amount: 0.5 },
    ]
    const a = withDividends('a', dividends)
    expect(run(dividendMismatch, a, withDividends('b', structuredClone(dividends)))).toEqual([])
    expect(run(dividendMismatch, a, withDividends('b', structuredClone(dividends).reverse()))).toEqual([])
  })

  it('matches several splits on one date with their own copies', () => {
    const splits: Split[] = [
      { exDate: '2024-06-07', numerator: 3, denominator: 1 },
      { exDate: '2024-06-07', numerator: 2, denominator: 1 },
    ]
    expect(run(splitMismatch, withSplits('a', splits), withSplits('b', [...splits].reverse()))).toEqual([])
  })

  it('pairs dividends of the same amount on one date first, whatever their type', () => {
    const regular: Dividend = { exDate: '2024-06-07', amount: 0.25, type: 'regular' }
    const special: Dividend = { exDate: '2024-06-07', amount: 1.5, type: 'special' }
    const untyped: Dividend = { exDate: '2024-06-07', amount: 1.5 }
    const missing = { reason: 'missing_in_b', exDate: '2024-06-07', amount_a: 0.25 }
    const missingSwapped = { reason: 'missing_in_a', exDate: '2024-06-07', amount_b: 0.25 }
    for (const dividendsA of [[regular, special], [special, regular]]) {
      const a = withDividends('a', dividendsA)
      const b = withDividends('b', [untyped])
      expect(run(dividendMismatch, a, b)).toEqual([missing])
      expect(run(dividendMismatch, b, a)).toEqual([missingSwapped])
    }
  })

  it('pairs splits of the same ratio on one date first, however the ratio is written', () => {
    const oneAndAHalf = { exDate: '2024-06-07', numerator: 3, denominator: 2 }
    const doubled = { exDate: '2024-06-07', numerator: 4, denominator: 2 }
    const twoForOne = { exDate: '2024-06-07', numerator: 2, denominator: 1 }
    for (const splitsA of [[oneAndAHalf, doubled], [doubled, oneAndAHalf]]) {
      const a = withSplits('a', splitsA)
      const b = withSplits('b', [twoForOne])
      expect(run(splitMismatch, a, b)).toEqual([{ reason: 'missing_in_b', exDate: '2024-06-07', ratio_a: 1.5 }])
      expect(run(splitMismatch, b, a)).toEqual([{ reason: 'missing_in_a', exDate: '2024-06-07', ratio_b: 1.5 }])
    }
  })

  it('pairs two dividends of one amount with different types on both sides by that amount', () => {
    const dividendsA: Dividend[] = [
      { exDate: '2024-06-07', amount: 1, type: 'regular' },
      { exDate: '2024-06-07', amount: 1, type: 'special' },
    ]
    const dividendsB: Dividend[] = [
      { exDate: '2024-06-07', amount: 0.5, type: 'special' },
      { exDate: '2024-06-07', amount: 1, type: 'regular' },
      { exDate: '2024-06-07', amount: 1 },
    ]
    for (const b of [dividendsB, [...dividendsB].reverse()]) {
      for (const a of [dividendsA, [...dividendsA].reverse()]) {
        expect(run(dividendMismatch, withDividends('a', a), withDividends('b', b)))
          .toEqual([{ reason: 'missing_in_a', exDate: '2024-06-07', amount_b: 0.5 }])
        expect(run(dividendMismatch, withDividends('b', b), withDividends('a', a)))
          .toEqual([{ reason: 'missing_in_b', exDate: '2024-06-07', amount_a: 0.5 }])
      }
    }
    // Among events of one value, the other fields order the choice: the k-th with the k-th.
    const a = [{ exDate: '2024-06-07', value: 1, tag: 'regular' }, { exDate: '2024-06-07', value: 1, tag: 'special' }]
    const b = [{ exDate: '2024-06-07', value: 1, tag: 'cash' }, { exDate: '2024-06-07', value: 1 }]
    const expected = [JSON.stringify([a[0], b[1]]), JSON.stringify([a[1], b[0]])].sort()
    expect(valuePairs(a, b, 7)).toEqual(expected)
    expect(valuePairs([...a].reverse(), [...b].reverse(), 7)).toEqual(expected)
  })

  it('reports an amount or ratio difference once per pair, whichever source is a', () => {
    const a = withDividends('a', [{ exDate: '2024-06-07', amount: 1 }, { exDate: '2024-06-09', amount: 2 }])
    const b = withDividends('b', [{ exDate: '2024-06-08', amount: 1.5 }])
    // Nearest-first ties at one day: the pair with the earlier date (06-07 / 06-08) wins.
    expect(run(dividendMismatch, a, b)).toEqual([
      { reason: 'amount_differs', exDate: '2024-06-07', exDate_b: '2024-06-08', amount_a: 1, amount_b: 1.5 },
      { reason: 'missing_in_b', exDate: '2024-06-09', amount_a: 2 },
    ])
    expect(run(dividendMismatch, b, a)).toEqual([
      { reason: 'amount_differs', exDate: '2024-06-08', exDate_b: '2024-06-07', amount_a: 1.5, amount_b: 1 },
      { reason: 'missing_in_a', exDate: '2024-06-09', amount_b: 2 },
    ])
  })

  it('gives the b side\'s ex-date as exDate_b only when the matched ex-dates differ', () => {
    const near = { exDate: '2024-06-07', amount: 1 }
    const far = { exDate: '2024-06-10', amount: 2 }
    const same = { exDate: '2024-06-07', amount: 2 }
    const a = withDividends('a', [near])
    // The key order is checked too: exDate_b comes right after exDate.
    const keys = (evidence: Record<string, unknown> | undefined) => Object.keys(evidence ?? {})
    const forward = run(dividendMismatch, a, withDividends('b', [far]))
    expect(forward).toEqual([{ reason: 'amount_differs', exDate: '2024-06-07', exDate_b: '2024-06-10', amount_a: 1, amount_b: 2 }])
    expect(keys(forward[0])).toEqual(['reason', 'exDate', 'exDate_b', 'amount_a', 'amount_b'])
    expect(run(dividendMismatch, withDividends('b', [far]), a))
      .toEqual([{ reason: 'amount_differs', exDate: '2024-06-10', exDate_b: '2024-06-07', amount_a: 2, amount_b: 1 }])
    const equal = run(dividendMismatch, a, withDividends('b', [same]))
    expect(equal).toEqual([{ reason: 'amount_differs', exDate: '2024-06-07', amount_a: 1, amount_b: 2 }])
    expect(keys(equal[0])).toEqual(['reason', 'exDate', 'amount_a', 'amount_b'])
    expect(run(dividendMismatch, withDividends('b', [same]), a))
      .toEqual([{ reason: 'amount_differs', exDate: '2024-06-07', amount_a: 2, amount_b: 1 }])

    const twoForOne = withSplits('a', [{ exDate: '2024-06-07', numerator: 2, denominator: 1 }])
    const threeLater = withSplits('b', [{ exDate: '2024-06-12', numerator: 3, denominator: 1 }])
    const threeSame = withSplits('b', [{ exDate: '2024-06-07', numerator: 3, denominator: 1 }])
    const splitForward = run(splitMismatch, twoForOne, threeLater)
    expect(splitForward).toEqual([{ reason: 'ratio_differs', exDate: '2024-06-07', exDate_b: '2024-06-12', ratio_a: 2, ratio_b: 3 }])
    expect(keys(splitForward[0])).toEqual(['reason', 'exDate', 'exDate_b', 'ratio_a', 'ratio_b'])
    expect(run(splitMismatch, threeLater, twoForOne))
      .toEqual([{ reason: 'ratio_differs', exDate: '2024-06-12', exDate_b: '2024-06-07', ratio_a: 3, ratio_b: 2 }])
    const splitEqual = run(splitMismatch, twoForOne, threeSame)
    expect(splitEqual).toEqual([{ reason: 'ratio_differs', exDate: '2024-06-07', ratio_a: 2, ratio_b: 3 }])
    expect(keys(splitEqual[0])).toEqual(['reason', 'exDate', 'ratio_a', 'ratio_b'])
    expect(run(splitMismatch, threeSame, twoForOne))
      .toEqual([{ reason: 'ratio_differs', exDate: '2024-06-07', ratio_a: 3, ratio_b: 2 }])
  })

  it('keeps the amount stand-down when the currencies differ', () => {
    const a = { ...withDividends('a', [{ exDate: '2024-06-07', amount: 1 }]), currency: 'GBP' }
    const b = { ...withDividends('b', [{ exDate: '2024-06-07', amount: 100 }]), currency: 'GBX' }
    expect(run(dividendMismatch, a, b)).toEqual([])
    expect(run(dividendMismatch, b, a)).toEqual([])
  })

  it('never matches an unparseable date, and matches nothing with a negative or NaN window', () => {
    const a = [{ exDate: 'not a date', value: 1 }, { exDate: '2024-06-07', value: 1 }]
    const b = [{ exDate: 'not a date', value: 1 }, { exDate: '2024-06-07', value: 1 }]
    expect(pairsOf(a, b, 7)).toEqual([[1, 1]])
    expect(pairsOf(a, b, -1)).toEqual([])
    expect(pairsOf(a, b, Number.NaN)).toEqual([])
  })

  it('agrees with a quadratic reference and ignores input order and sides on random inputs', () => {
    let seed = 0x6e351
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 0x100000000
    }
    const dates = ['2024-01-01', '2024-01-02', '2024-01-02T12:00:00Z', '2024-01-04',
      '2024-01-05', '2024-01-08', '2024-01-12', 'invalid']
    const windows = [-1, 0, 0.5, 1, 3, 7, Number.NaN, Number.POSITIVE_INFINITY]
    const tags = [undefined, 'regular', 'special']
    // Few values and a tag that is often absent on one side only: many events share
    // a date and a value but differ in the tag, the case the value step is for.
    const events = () => Array.from({ length: Math.floor(random() * 10) }, (): Event => {
      const event: Event = { exDate: dates[Math.floor(random() * dates.length)]!, value: Math.floor(random() * 3) }
      const tag = tags[Math.floor(random() * tags.length)]
      return tag === undefined ? event : { ...event, tag }
    })
    const shuffle = <T,>(values: T[]): T[] => values
      .map((value) => ({ value, key: random() })).sort((x, y) => x.key - y.key).map(({ value }) => value)
    for (let sample = 0; sample < 300; sample += 1) {
      const a = events()
      const b = events()
      for (const windowDays of windows) {
        const label = `sample ${sample}, window ${windowDays}`
        const expected = referencePairs(a, b, windowDays)
        expect(valuePairs(a, b, windowDays), label).toEqual(expected)
        expect(valuePairs(shuffle(a), shuffle(b), windowDays), label).toEqual(expected)
        const swapped = valuePairs(b, a, windowDays)
          .map((pair) => JSON.stringify(JSON.parse(pair).reverse())).sort()
        expect(swapped, label).toEqual(expected)
      }
    }
  })

  it('stays fast on large inputs with every event in the window', () => {
    const day = (index: number) => new Date(Date.UTC(2000, 0, 1) + index * MS_PER_DAY).toISOString().slice(0, 10)
    const a = Array.from({ length: 20_000 }, (_, index) => ({ exDate: day(2 * index), value: 1 }))
    const b = Array.from({ length: 20_000 }, (_, index) => ({ exDate: day(2 * index + 1), value: 1 }))
    const started = performance.now()
    const { matchOfA } = matchCorporateActions(a, b, Number.POSITIVE_INFINITY, byEvent, byValue)
    expect(matchOfA.every((j, i) => j === i)).toBe(true)
    // A quadratic scan would visit 4e8 pairs here.
    expect(performance.now() - started).toBeLessThan(5_000)
  })
})
