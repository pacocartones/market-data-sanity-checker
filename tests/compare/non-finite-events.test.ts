import { describe, expect, it } from 'vitest'
import type { Dividend, MarketDataSet, Split } from '../../src/schema/market-data'
import type { CompareContext, CompareRule } from '../../src/compare/types'
import { buildCompareContext } from '../../src/compare/engine'
import { dividendMismatch } from '../../src/compare/rules/dividend-mismatch'
import { splitMismatch } from '../../src/compare/rules/split-mismatch'

/**
 * What DIVIDEND_MISMATCH and SPLIT_MISMATCH do today when an amount or a split
 * ratio is not finite (Infinity, -Infinity, NaN). The schema rejects these
 * values, so they only reach the rules in data that was not validated. These
 * tests pin the current behaviour; they do not claim it is the right one.
 */

function withDividends(source: string, dividends: Dividend[]): MarketDataSet {
  return { symbol: 'TEST', source, bars: [], dividends }
}
function withSplits(source: string, splits: Split[]): MarketDataSet {
  return { symbol: 'TEST', source, bars: [], splits }
}
function run(rule: CompareRule, a: MarketDataSet, b: MarketDataSet) {
  const context: CompareContext = {
    config: { severity: rule.meta.severity, params: { ...rule.meta.defaultParams } },
    ...buildCompareContext(a, b),
  }
  return rule.check(a, b, context).map((finding) => finding.evidence)
}
function dividends(a: Dividend[], b: Dividend[]) {
  return run(dividendMismatch, withDividends('first', a), withDividends('second', b))
}
function splits(a: Split[], b: Split[]) {
  return run(splitMismatch, withSplits('first', a), withSplits('second', b))
}
const dividend = (exDate: string, amount: number): Dividend => ({ exDate, amount })
const split = (exDate: string, numerator: number, denominator: number): Split => ({ exDate, numerator, denominator })

const NON_FINITE_AMOUNTS = [Infinity, -Infinity, NaN]
/** Split parts whose ratio is not finite. A numerator of 0 alone (0:1) is a finite ratio of 0, not this case. */
const NON_FINITE_SPLITS: Array<{ name: string; numerator: number; denominator: number; ratio: number }> = [
  { name: '1:0 (Infinity)', numerator: 1, denominator: 0, ratio: Infinity },
  { name: '-1:0 (-Infinity)', numerator: -1, denominator: 0, ratio: -Infinity },
  { name: '0:0 (NaN)', numerator: 0, denominator: 0, ratio: NaN },
  { name: 'NaN:1', numerator: NaN, denominator: 1, ratio: NaN },
  { name: '2:NaN', numerator: 2, denominator: NaN, ratio: NaN },
]

const DAY = '2024-03-04'
/** Three calendar days after DAY: inside the default 7-day window. */
const NEAR = '2024-03-07'

describe('compare with non-finite dividend amounts', () => {
  for (const [label, dateB] of [['on one date', DAY], ['a few days apart', NEAR]] as const) {
    it(`reports no amount_differs for a matched pair ${label} with one side non-finite, in both orders`, () => {
      for (const amount of NON_FINITE_AMOUNTS) {
        for (const finite of [0, 0.5, 1]) {
          expect(dividends([dividend(DAY, amount)], [dividend(dateB, finite)])).toEqual([])
          expect(dividends([dividend(dateB, finite)], [dividend(DAY, amount)])).toEqual([])
        }
      }
    })

    it(`reports no amount_differs for a matched pair ${label} with both sides non-finite, in both orders`, () => {
      for (const amountA of NON_FINITE_AMOUNTS) {
        for (const amountB of NON_FINITE_AMOUNTS) {
          expect(dividends([dividend(DAY, amountA)], [dividend(dateB, amountB)])).toEqual([])
          expect(dividends([dividend(dateB, amountB)], [dividend(DAY, amountA)])).toEqual([])
        }
      }
    })
  }

  it('matches two dividends of the same non-finite amount with each other first', () => {
    for (const amount of NON_FINITE_AMOUNTS) {
      // On one date the equal amounts pair first, so the finite dividend is the one left over.
      expect(dividends([dividend(DAY, amount)], [dividend(DAY, 0.5), dividend(DAY, amount)])).toEqual([
        { reason: 'missing_in_a', exDate: DAY, amount_b: 0.5 },
      ])
      expect(dividends([dividend(DAY, 0.5), dividend(DAY, amount)], [dividend(DAY, amount)])).toEqual([
        { reason: 'missing_in_b', exDate: DAY, amount_a: 0.5 },
      ])
      // A few days apart, two dividends of the same non-finite amount match and report nothing.
      expect(dividends([dividend(DAY, amount)], [dividend(NEAR, amount)])).toEqual([])
      expect(dividends([dividend(NEAR, amount)], [dividend(DAY, amount)])).toEqual([])
    }
  })

  it('still reports an unmatched non-finite dividend as missing on the other side', () => {
    for (const amount of NON_FINITE_AMOUNTS) {
      expect(dividends([dividend(DAY, amount)], [])).toEqual([{ reason: 'missing_in_b', exDate: DAY, amount_a: amount }])
      expect(dividends([], [dividend(DAY, amount)])).toEqual([{ reason: 'missing_in_a', exDate: DAY, amount_b: amount }])
      // Farther than the window from the other side's only dividend: both are missing.
      expect(dividends([dividend(DAY, amount)], [dividend('2024-03-20', 0.5)])).toEqual([
        { reason: 'missing_in_b', exDate: DAY, amount_a: amount },
        { reason: 'missing_in_a', exDate: '2024-03-20', amount_b: 0.5 },
      ])
    }
  })

  it('leaves the findings of finite dividends alone when every non-finite one is outside their window', () => {
    const finiteA = [dividend('2024-03-04', 0.5), dividend('2024-06-03', 0.5), dividend('2024-09-02', 0.5)]
    const finiteB = [dividend('2024-03-04', 0.5), dividend('2024-06-05', 0.6)]
    const baselineAB = dividends(finiteA, finiteB)
    const baselineBA = dividends(finiteB, finiteA)
    expect(baselineAB).toEqual([
      { reason: 'amount_differs', exDate: '2024-06-03', exDate_b: '2024-06-05', amount_a: 0.5, amount_b: 0.6 },
      { reason: 'missing_in_b', exDate: '2024-09-02', amount_a: 0.5 },
    ])
    expect(baselineBA).toEqual([
      { reason: 'amount_differs', exDate: '2024-06-05', exDate_b: '2024-06-03', amount_a: 0.6, amount_b: 0.5 },
      { reason: 'missing_in_a', exDate: '2024-09-02', amount_b: 0.5 },
    ])
    const isFinding = (date: string) => (evidence: Record<string, unknown> | undefined) => evidence?.exDate === date
    for (const amount of NON_FINITE_AMOUNTS) {
      // 2024-04-15 and 2024-12-02 are more than 7 days from every finite dividend on either side;
      // 2024-04-19 is 4 days from 2024-04-15, so the two non-finite dividends match each other.
      const extraA = [dividend('2024-04-15', amount), dividend('2024-12-02', amount)]
      const extraB = [dividend('2024-04-19', NaN)]
      const ab = dividends([...finiteA, ...extraA], [...finiteB, ...extraB])
      const ba = dividends([...finiteB, ...extraB], [...finiteA, ...extraA])
      expect(ab.filter((evidence) => !['2024-04-15', '2024-12-02'].includes(evidence?.exDate as string))).toEqual(baselineAB)
      expect(ba.filter((evidence) => !['2024-04-19', '2024-12-02'].includes(evidence?.exDate as string))).toEqual(baselineBA)
      expect(ab.filter(isFinding('2024-12-02'))).toEqual([{ reason: 'missing_in_b', exDate: '2024-12-02', amount_a: amount }])
      expect(ba.filter(isFinding('2024-12-02'))).toEqual([{ reason: 'missing_in_a', exDate: '2024-12-02', amount_b: amount }])
      expect(ab.filter(isFinding('2024-04-15'))).toEqual([])
      expect(ba.filter(isFinding('2024-04-19'))).toEqual([])
    }
  })

  describe('which partner each dividend gets today', () => {
    it('on one date: Infinity and NaN sort after every finite amount, -Infinity before', () => {
      // a: [1, X] on DAY, b: [1.5] on DAY. The amounts are sorted and paired in order; findings follow input order.
      for (const amount of [Infinity, NaN]) {
        expect(dividends([dividend(DAY, 1), dividend(DAY, amount)], [dividend(DAY, 1.5)])).toEqual([
          { reason: 'amount_differs', exDate: DAY, amount_a: 1, amount_b: 1.5 },
          { reason: 'missing_in_b', exDate: DAY, amount_a: amount },
        ])
        expect(dividends([dividend(DAY, 1.5)], [dividend(DAY, 1), dividend(DAY, amount)])).toEqual([
          { reason: 'amount_differs', exDate: DAY, amount_a: 1.5, amount_b: 1 },
          { reason: 'missing_in_a', exDate: DAY, amount_b: amount },
        ])
      }
      // -Infinity sorts first, so it takes the finite partner and the finite dividend is left missing.
      expect(dividends([dividend(DAY, 1), dividend(DAY, -Infinity)], [dividend(DAY, 1.5)])).toEqual([
        { reason: 'missing_in_b', exDate: DAY, amount_a: 1 },
      ])
      expect(dividends([dividend(DAY, 1.5)], [dividend(DAY, 1), dividend(DAY, -Infinity)])).toEqual([
        { reason: 'missing_in_a', exDate: DAY, amount_b: 1 },
      ])
    })

    it('inside the window: the nearest dividend, whatever its amount', () => {
      for (const amount of NON_FINITE_AMOUNTS) {
        // The finite b dividend is 2 days from the finite a one and 3 from the non-finite one.
        const a1 = [dividend('2024-03-01', amount), dividend('2024-03-06', 1)]
        const b1 = [dividend('2024-03-04', 1)]
        expect(dividends(a1, b1)).toEqual([{ reason: 'missing_in_b', exDate: '2024-03-01', amount_a: amount }])
        expect(dividends(b1, a1)).toEqual([{ reason: 'missing_in_a', exDate: '2024-03-01', amount_b: amount }])
        // Now it is 2 days from the non-finite one and 3 from the finite one: the non-finite one takes it.
        const a2 = [dividend('2024-03-01', amount), dividend('2024-03-06', 1)]
        const b2 = [dividend('2024-03-03', 1)]
        expect(dividends(a2, b2)).toEqual([{ reason: 'missing_in_b', exDate: '2024-03-06', amount_a: 1 }])
        expect(dividends(b2, a2)).toEqual([{ reason: 'missing_in_a', exDate: '2024-03-06', amount_b: 1 }])
      }
    })

    it('in a chain of dates: a non-finite dividend changes the partners of dividends beyond its window', () => {
      // a 2024-03-01, b 2024-03-05, a 2024-03-10, b 2024-03-16: gaps of 4, 5 and 6 days.
      const finiteOnlyA = [dividend('2024-03-10', 1)]
      const chainB = [dividend('2024-03-05', 1), dividend('2024-03-16', 1)]
      expect(dividends(finiteOnlyA, chainB)).toEqual([{ reason: 'missing_in_a', exDate: '2024-03-16', amount_b: 1 }])
      expect(dividends(chainB, finiteOnlyA)).toEqual([{ reason: 'missing_in_b', exDate: '2024-03-16', amount_a: 1 }])
      for (const amount of NON_FINITE_AMOUNTS) {
        // The non-finite dividend takes 2024-03-05 (4 days), so 2024-03-10 moves to 2024-03-16 (6 days),
        // 15 days from the non-finite one, and every dividend has a partner.
        const chainA = [dividend('2024-03-01', amount), dividend('2024-03-10', 1)]
        expect(dividends(chainA, chainB)).toEqual([])
        expect(dividends(chainB, chainA)).toEqual([])
      }
      for (const amount of NON_FINITE_AMOUNTS) {
        // A tie (5 and 5 days) goes to the pair with the earlier date, whichever has the non-finite amount.
        expect(dividends([dividend('2024-03-01', amount), dividend('2024-03-11', 1)], [dividend('2024-03-06', 1)])).toEqual([
          { reason: 'missing_in_b', exDate: '2024-03-11', amount_a: 1 },
        ])
        expect(dividends([dividend('2024-03-06', 1)], [dividend('2024-03-01', amount), dividend('2024-03-11', 1)])).toEqual([
          { reason: 'missing_in_a', exDate: '2024-03-11', amount_b: 1 },
        ])
        expect(dividends([dividend('2024-03-01', 1), dividend('2024-03-11', amount)], [dividend('2024-03-06', 1)])).toEqual([
          { reason: 'missing_in_b', exDate: '2024-03-11', amount_a: amount },
        ])
        expect(dividends([dividend('2024-03-06', 1)], [dividend('2024-03-01', 1), dividend('2024-03-11', amount)])).toEqual([
          { reason: 'missing_in_a', exDate: '2024-03-11', amount_b: amount },
        ])
      }
    })
  })
})

describe('compare with non-finite split ratios', () => {
  it('treats a 0:1 split as a finite ratio of 0, not as a non-finite one', () => {
    expect(splits([split(DAY, 0, 1)], [split(DAY, 2, 1)])).toEqual([
      { reason: 'ratio_differs', exDate: DAY, ratio_a: 0, ratio_b: 2 },
    ])
  })

  for (const [label, dateB] of [['on one date', DAY], ['a few days apart', NEAR]] as const) {
    it(`reports no ratio_differs for a matched pair ${label} with one side non-finite, in both orders`, () => {
      for (const { numerator, denominator } of NON_FINITE_SPLITS) {
        for (const [n, d] of [[2, 1], [1, 2], [0, 1]] as const) {
          expect(splits([split(DAY, numerator, denominator)], [split(dateB, n, d)])).toEqual([])
          expect(splits([split(dateB, n, d)], [split(DAY, numerator, denominator)])).toEqual([])
        }
      }
    })

    it(`reports no ratio_differs for a matched pair ${label} with both sides non-finite, in both orders`, () => {
      for (const x of NON_FINITE_SPLITS) {
        for (const y of NON_FINITE_SPLITS) {
          expect(splits([split(DAY, x.numerator, x.denominator)], [split(dateB, y.numerator, y.denominator)])).toEqual([])
          expect(splits([split(dateB, y.numerator, y.denominator)], [split(DAY, x.numerator, x.denominator)])).toEqual([])
        }
      }
    })
  }

  it('matches two splits of the same non-finite ratio with each other first, however it is written', () => {
    for (const x of NON_FINITE_SPLITS) {
      for (const y of NON_FINITE_SPLITS.filter((other) => Object.is(other.ratio, x.ratio))) {
        expect(splits([split(DAY, x.numerator, x.denominator)], [split(DAY, 2, 1), split(DAY, y.numerator, y.denominator)])).toEqual([
          { reason: 'missing_in_a', exDate: DAY, ratio_b: 2 },
        ])
        expect(splits([split(DAY, 2, 1), split(DAY, y.numerator, y.denominator)], [split(DAY, x.numerator, x.denominator)])).toEqual([
          { reason: 'missing_in_b', exDate: DAY, ratio_a: 2 },
        ])
        expect(splits([split(DAY, x.numerator, x.denominator)], [split(NEAR, y.numerator, y.denominator)])).toEqual([])
        expect(splits([split(NEAR, y.numerator, y.denominator)], [split(DAY, x.numerator, x.denominator)])).toEqual([])
      }
    }
  })

  it('still reports an unmatched non-finite split as missing on the other side', () => {
    for (const { numerator, denominator, ratio } of NON_FINITE_SPLITS) {
      expect(splits([split(DAY, numerator, denominator)], [])).toEqual([{ reason: 'missing_in_b', exDate: DAY, ratio_a: ratio }])
      expect(splits([], [split(DAY, numerator, denominator)])).toEqual([{ reason: 'missing_in_a', exDate: DAY, ratio_b: ratio }])
      expect(splits([split(DAY, numerator, denominator)], [split('2024-03-20', 2, 1)])).toEqual([
        { reason: 'missing_in_b', exDate: DAY, ratio_a: ratio },
        { reason: 'missing_in_a', exDate: '2024-03-20', ratio_b: 2 },
      ])
    }
  })

  it('leaves the findings of finite splits alone when every non-finite one is outside their window', () => {
    const finiteA = [split('2024-03-04', 2, 1), split('2024-06-03', 3, 1), split('2024-09-02', 1, 2)]
    const finiteB = [split('2024-03-04', 4, 2), split('2024-06-05', 2, 1)]
    const baselineAB = splits(finiteA, finiteB)
    const baselineBA = splits(finiteB, finiteA)
    expect(baselineAB).toEqual([
      { reason: 'ratio_differs', exDate: '2024-06-03', exDate_b: '2024-06-05', ratio_a: 3, ratio_b: 2 },
      { reason: 'missing_in_b', exDate: '2024-09-02', ratio_a: 0.5 },
    ])
    expect(baselineBA).toEqual([
      { reason: 'ratio_differs', exDate: '2024-06-05', exDate_b: '2024-06-03', ratio_a: 2, ratio_b: 3 },
      { reason: 'missing_in_a', exDate: '2024-09-02', ratio_b: 0.5 },
    ])
    const isFinding = (date: string) => (evidence: Record<string, unknown> | undefined) => evidence?.exDate === date
    for (const { numerator, denominator, ratio } of NON_FINITE_SPLITS) {
      const extraA = [split('2024-04-15', numerator, denominator), split('2024-12-02', numerator, denominator)]
      const extraB = [split('2024-04-19', 0, 0)]
      const ab = splits([...finiteA, ...extraA], [...finiteB, ...extraB])
      const ba = splits([...finiteB, ...extraB], [...finiteA, ...extraA])
      expect(ab.filter((evidence) => !['2024-04-15', '2024-12-02'].includes(evidence?.exDate as string))).toEqual(baselineAB)
      expect(ba.filter((evidence) => !['2024-04-19', '2024-12-02'].includes(evidence?.exDate as string))).toEqual(baselineBA)
      expect(ab.filter(isFinding('2024-12-02'))).toEqual([{ reason: 'missing_in_b', exDate: '2024-12-02', ratio_a: ratio }])
      expect(ba.filter(isFinding('2024-12-02'))).toEqual([{ reason: 'missing_in_a', exDate: '2024-12-02', ratio_b: ratio }])
      expect(ab.filter(isFinding('2024-04-15'))).toEqual([])
      expect(ba.filter(isFinding('2024-04-19'))).toEqual([])
    }
  })

  describe('which partner each split gets today', () => {
    it('on one date: Infinity and NaN ratios sort after every finite ratio, -Infinity before', () => {
      for (const x of NON_FINITE_SPLITS.filter(({ ratio }) => ratio !== -Infinity)) {
        expect(splits([split(DAY, 2, 1), split(DAY, x.numerator, x.denominator)], [split(DAY, 3, 1)])).toEqual([
          { reason: 'ratio_differs', exDate: DAY, ratio_a: 2, ratio_b: 3 },
          { reason: 'missing_in_b', exDate: DAY, ratio_a: x.ratio },
        ])
        expect(splits([split(DAY, 3, 1)], [split(DAY, 2, 1), split(DAY, x.numerator, x.denominator)])).toEqual([
          { reason: 'ratio_differs', exDate: DAY, ratio_a: 3, ratio_b: 2 },
          { reason: 'missing_in_a', exDate: DAY, ratio_b: x.ratio },
        ])
      }
      // -1:0 sorts first, so it takes the finite partner and the finite split is left missing.
      expect(splits([split(DAY, 2, 1), split(DAY, -1, 0)], [split(DAY, 3, 1)])).toEqual([
        { reason: 'missing_in_b', exDate: DAY, ratio_a: 2 },
      ])
      expect(splits([split(DAY, 3, 1)], [split(DAY, 2, 1), split(DAY, -1, 0)])).toEqual([
        { reason: 'missing_in_a', exDate: DAY, ratio_b: 2 },
      ])
    })

    it('inside the window: the nearest split, whatever its ratio', () => {
      for (const { numerator, denominator, ratio } of NON_FINITE_SPLITS) {
        const a1 = [split('2024-03-01', numerator, denominator), split('2024-03-06', 2, 1)]
        const b1 = [split('2024-03-04', 2, 1)]
        expect(splits(a1, b1)).toEqual([{ reason: 'missing_in_b', exDate: '2024-03-01', ratio_a: ratio }])
        expect(splits(b1, a1)).toEqual([{ reason: 'missing_in_a', exDate: '2024-03-01', ratio_b: ratio }])
        const a2 = [split('2024-03-01', numerator, denominator), split('2024-03-06', 2, 1)]
        const b2 = [split('2024-03-03', 2, 1)]
        expect(splits(a2, b2)).toEqual([{ reason: 'missing_in_b', exDate: '2024-03-06', ratio_a: 2 }])
        expect(splits(b2, a2)).toEqual([{ reason: 'missing_in_a', exDate: '2024-03-06', ratio_b: 2 }])
      }
    })

    it('in a chain of dates: a non-finite split changes the partners of splits beyond its window', () => {
      const finiteOnlyA = [split('2024-03-10', 2, 1)]
      const chainB = [split('2024-03-05', 2, 1), split('2024-03-16', 2, 1)]
      expect(splits(finiteOnlyA, chainB)).toEqual([{ reason: 'missing_in_a', exDate: '2024-03-16', ratio_b: 2 }])
      expect(splits(chainB, finiteOnlyA)).toEqual([{ reason: 'missing_in_b', exDate: '2024-03-16', ratio_a: 2 }])
      for (const { numerator, denominator, ratio } of NON_FINITE_SPLITS) {
        const chainA = [split('2024-03-01', numerator, denominator), split('2024-03-10', 2, 1)]
        expect(splits(chainA, chainB)).toEqual([])
        expect(splits(chainB, chainA)).toEqual([])

        expect(splits([split('2024-03-01', numerator, denominator), split('2024-03-11', 2, 1)], [split('2024-03-06', 2, 1)])).toEqual([
          { reason: 'missing_in_b', exDate: '2024-03-11', ratio_a: 2 },
        ])
        expect(splits([split('2024-03-06', 2, 1)], [split('2024-03-01', numerator, denominator), split('2024-03-11', 2, 1)])).toEqual([
          { reason: 'missing_in_a', exDate: '2024-03-11', ratio_b: 2 },
        ])
        expect(splits([split('2024-03-01', 2, 1), split('2024-03-11', numerator, denominator)], [split('2024-03-06', 2, 1)])).toEqual([
          { reason: 'missing_in_b', exDate: '2024-03-11', ratio_a: ratio },
        ])
        expect(splits([split('2024-03-06', 2, 1)], [split('2024-03-01', 2, 1), split('2024-03-11', numerator, denominator)])).toEqual([
          { reason: 'missing_in_a', exDate: '2024-03-11', ratio_b: ratio },
        ])
      }
    })
  })
})
