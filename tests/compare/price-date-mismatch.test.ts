import { describe, expect, it } from 'vitest'
import type { Bar, MarketDataSet } from '../../src/schema/market-data'
import type { CompareContext } from '../../src/compare/types'
import { priceDateMismatch } from '../../src/compare/rules/price-date-mismatch'
import { buildCompareContext } from '../../src/compare/engine'

function bars(closes: number[], start = '2024-01-01'): Bar[] {
  const result: Bar[] = []
  let cursor = Date.parse(start)
  for (const close of closes) {
    const date = new Date(cursor)
    cursor += 24 * 60 * 60 * 1000
    result.push({
      timestamp: date.toISOString().slice(0, 10)!,
      open: close,
      high: close * 1.01,
      low: close * 0.99,
      close,
      volume: 1_000_000,
    })
  }
  return result
}

function dataset(source: string, closes: number[]): MarketDataSet {
  return { symbol: 'TEST', source, bars: bars(closes) }
}

function ctxFor(a: MarketDataSet, b: MarketDataSet): CompareContext {
  return {
    config: { severity: priceDateMismatch.meta.severity, params: { ...priceDateMismatch.meta.defaultParams } },
    ...buildCompareContext(a, b),
  }
}

const BASE = Array.from({ length: 12 }, (_, i) => 100 + i * 0.1)

describe('PRICE_DATE_MISMATCH', () => {
  it('reports one occurrence per shared date where closes diverge beyond tolerance', () => {
    const broken = [...BASE]
    broken[3] = BASE[3]! * 1.05 // +5% bad print on 2024-01-04
    broken[8] = BASE[8]! * 0.93 // -7% bad print on 2024-01-09
    const a = dataset('yahoo', BASE)
    const b = dataset('other', broken)
    const findings = priceDateMismatch.check(a, b, ctxFor(a, b))
    expect(findings).toHaveLength(2)
    expect(findings.map((finding) => finding.where)).toEqual([{ date: '2024-01-04' }, { date: '2024-01-09' }])
    expect(findings[0]).toMatchObject({ rule: 'PRICE_DATE_MISMATCH', severity: 'info' })
    expect(findings[0]!.evidence).toMatchObject({ close_a: BASE[3]!, close_b: broken[3]! })
    expect(findings[0]!.evidence!.divergence_pct).toBeCloseTo(4.762, 3)
  })

  it('stays silent when every shared date is within tolerance', () => {
    const noisy = BASE.map((close, i) => close * (1 + 0.005 * (i % 2 === 0 ? 1 : -1)))
    const a = dataset('yahoo', BASE)
    const b = dataset('other', noisy)
    expect(priceDateMismatch.check(a, b, ctxFor(a, b))).toEqual([])
  })

  it('stays silent with too few shared dates', () => {
    const short = BASE.slice(0, 4)
    const shifted = short.map((close) => close * 1.1) // huge gaps, but only 4 shared dates
    const a = dataset('yahoo', short)
    const b = dataset('other', shifted)
    expect(priceDateMismatch.check(a, b, ctxFor(a, b))).toEqual([])
  })
})

describe('PRICE_DATE_MISMATCH skips dates whose closes are not finite and positive', () => {
  // SDK callers can pass datasets that never went through the schema; an infinite close made the
  // divergence NaN (Infinity / Infinity), and the date was reported as "NaN%" apart.
  const check = (a: MarketDataSet, b: MarketDataSet) => priceDateMismatch.check(a, b, ctxFor(a, b))
  const withClose = (closes: number[], index: number, value: number) => closes.map((close, i) => (i === index ? value : close))
  /** b with a real +5% bad print on 2024-01-09 (index 8). */
  const BROKEN = withClose(BASE, 8, BASE[8]! * 1.05)

  /** Only the real bad print is reported, with the sides of the given order. */
  function expectOnlyRealPrint(findings: ReturnType<typeof check>, aIsBase: boolean) {
    expect(findings).toHaveLength(1)
    expect(findings[0]!.where).toEqual({ date: '2024-01-09' })
    expect(findings[0]!.explanation).not.toContain('NaN')
    expect(findings[0]!.evidence).toMatchObject(
      aIsBase ? { close_a: BASE[8]!, close_b: BROKEN[8]! } : { close_a: BROKEN[8]!, close_b: BASE[8]! },
    )
  }

  it.each([Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN])(
    'a close of %s on one side: that date is skipped, in both argument orders',
    (bad) => {
      const a = dataset('yahoo', BASE)
      const b = dataset('other', withClose(BROKEN, 3, bad))
      expectOnlyRealPrint(check(a, b), true)
      expectOnlyRealPrint(check(b, a), false)
    },
  )

  it('Infinity on both sides of one date: that date is skipped, in both argument orders', () => {
    const a = dataset('yahoo', withClose(BASE, 3, Number.POSITIVE_INFINITY))
    const b = dataset('other', withClose(BROKEN, 3, Number.POSITIVE_INFINITY))
    expect(check(a, b).map((finding) => finding.where)).toEqual([{ date: '2024-01-09' }])
    expect(check(b, a).map((finding) => finding.where)).toEqual([{ date: '2024-01-09' }])
  })

  it('identical closes with infinite closes: no finding', () => {
    const a = dataset('yahoo', BASE)
    const b = dataset('other', withClose(withClose(BASE, 0, Number.POSITIVE_INFINITY), 11, Number.POSITIVE_INFINITY))
    expect(check(a, b)).toEqual([])
    expect(check(b, a)).toEqual([])
  })

  // minSharedDates counts shared dates, as for a close of zero: a skipped date still counts there.
  it.each([Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN])(
    'a close of %s among 5 shared dates: the other bad print is still reported, in both orders',
    (bad) => {
      const a = dataset('yahoo', BASE.slice(0, 5))
      const b = dataset('other', withClose(withClose(BASE.slice(0, 5), 3, BASE[3]! * 1.05), 1, bad))
      expect(check(a, b).map((finding) => finding.where)).toEqual([{ date: '2024-01-04' }])
      expect(check(b, a).map((finding) => finding.where)).toEqual([{ date: '2024-01-04' }])
    },
  )

  it.each([Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN])(
    'a close of %s among 4 shared dates: below minSharedDates, no finding',
    (bad) => {
      const a = dataset('yahoo', BASE.slice(0, 4))
      const b = dataset('other', withClose(BASE.slice(0, 4).map((close) => close * 1.1), 1, bad))
      expect(check(a, b)).toEqual([])
      expect(check(b, a)).toEqual([])
    },
  )
})
