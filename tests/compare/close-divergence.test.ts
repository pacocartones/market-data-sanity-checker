import { describe, expect, it } from 'vitest'
import type { Bar, MarketDataSet } from '../../src/schema/market-data'
import type { CompareContext } from '../../src/compare/types'
import { closeDivergence } from '../../src/compare/rules/close-divergence'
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
    config: { severity: closeDivergence.meta.severity, params: { ...closeDivergence.meta.defaultParams } },
    ...buildCompareContext(a, b),
  }
}

const BASE = Array.from({ length: 20 }, (_, i) => 100 + i * 0.1)

describe('CLOSE_DIVERGENCE', () => {
  it('fires when sources systematically diverge beyond the median tolerance', () => {
    const shifted = BASE.map((close) => close * 1.02) // 2% systematic gap
    const findings = closeDivergence.check(dataset('yahoo', BASE), dataset('other', shifted), ctxFor(dataset('yahoo', BASE), dataset('other', shifted)))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ rule: 'CLOSE_DIVERGENCE', severity: 'warning' })
    expect(findings[0]!.evidence).toMatchObject({ shared_dates: 20 })
  })

  it('stays silent on tiny per-date noise', () => {
    const noisy = BASE.map((close, i) => close * (1 + 0.001 * (i % 2 === 0 ? 1 : -1)))
    expect(closeDivergence.check(dataset('yahoo', BASE), dataset('other', noisy), ctxFor(dataset('yahoo', BASE), dataset('other', noisy)))).toEqual([])
  })

  it('stays silent with too few shared dates', () => {
    const short = BASE.slice(0, 5)
    expect(
      closeDivergence.check(dataset('yahoo', short), dataset('other', short), ctxFor(dataset('yahoo', short), dataset('other', short))),
    ).toEqual([])
  })
})

describe('CLOSE_DIVERGENCE on a stretch of dates that the median does not see', () => {
  const LONG = Array.from({ length: 100 }, (_, i) => 100 + i * 0.1)
  const check = (from: number[], to: number[]) => {
    const [a, b] = [dataset('yahoo', from), dataset('other', to)]
    return [closeDivergence.check(a, b, ctxFor(a, b)), closeDivergence.check(b, a, ctxFor(b, a))]
  }
  const stretch = (dates: number, factor: (i: number) => number) => LONG.map((close, i) => (i >= 30 && i < 30 + dates ? close * factor(i) : close))

  it('45 of 100 dates at double the price: one warning that names the stretch, in both orders', () => {
    for (const findings of check(LONG, stretch(45, () => 2))) {
      expect(findings).toHaveLength(1)
      expect(findings[0]).toMatchObject({ rule: 'CLOSE_DIVERGENCE', severity: 'warning' })
      expect(findings[0]!.explanation).toContain('on 45 dates in a row, from 2024-01-31 to 2024-03-15, out of 100 shared dates')
      expect(findings[0]!.explanation).not.toContain('median')
      expect(findings[0]!.evidence).toMatchObject({ median_divergence_pct: 0, run_dates: 45, run_start: '2024-01-31', run_end: '2024-03-15' })
    }
  })

  it('needs 5 dates in a row', () => {
    for (const findings of check(LONG, stretch(5, () => 2))) expect(findings).toHaveLength(1)
    for (const findings of check(LONG, stretch(4, () => 2))) expect(findings).toEqual([])
  })

  it('stays silent on loose bad dates, however many in a row are apart by a different ratio', () => {
    const loose = LONG.map((close, i) => (i % 5 === 0 ? close * 2 : close))
    for (const findings of check(LONG, loose)) expect(findings).toEqual([])
    for (const findings of check(LONG, stretch(20, (i) => (i % 2 === 0 ? 1.06 : 1.03)))) expect(findings).toEqual([])
  })

  it('stays silent on a stretch 1.9% apart, and fires on 6 shared dates all at double the price', () => {
    for (const findings of check(LONG, stretch(45, () => 1.019))) expect(findings).toEqual([])
    const six = LONG.slice(0, 6)
    for (const findings of check(six, six.map((close) => close * 2))) expect(findings).toHaveLength(1)
  })

  it('old closes of a few cents, rounded in one feed: silent when rounding explains the gap, not when it is wider', () => {
    // The first 30 dates grow from 0.0632 to 0.0647, a steady 5% to 7% above 0.06.
    const exact = LONG.map((close, i) => (i < 30 ? Number((0.0632 + i * 0.00005).toFixed(5)) : close))
    const cents = exact.map((close) => Number(close.toFixed(2)))
    for (const findings of check(exact, cents)) expect(findings).toEqual([])
    for (const findings of check(exact, cents.map(Math.fround))) expect(findings).toEqual([])
    const wrong = exact.map((close, i) => (i < 30 ? 0.05 : close))
    for (const findings of check(exact, wrong)) expect(findings).toHaveLength(1)
    const tiny = LONG.map((close, i) => (i < 30 ? 6e-7 : close)) // printed with an exponent, not without decimals
    for (const findings of check(tiny, tiny.map((close, i) => (i < 30 ? close * 2 : close)))) expect(findings).toHaveLength(1)
  })

  it('a params object from before 1.16 uses the default stretch', () => {
    const [a, b] = [dataset('yahoo', LONG), dataset('other', stretch(45, () => 2))]
    const params = { medianTolerancePct: 0.005, minSharedDates: 10 }
    expect(closeDivergence.check(a, b, { ...ctxFor(a, b), config: { severity: 'warning', params } })).toHaveLength(1)
  })
})

describe('CLOSE_DIVERGENCE skips dates whose closes are not finite and positive', () => {
  // SDK callers can pass datasets that never went through the schema; an infinite close made the
  // per-date divergence NaN (Infinity / Infinity), so the median depended on where the NaN landed.
  const check = (a: MarketDataSet, b: MarketDataSet) => closeDivergence.check(a, b, ctxFor(a, b))
  const withClose = (closes: number[], index: number, value: number) => closes.map((close, i) => (i === index ? value : close))
  const SHIFTED = BASE.map((close) => close * 1.02) // 2% systematic gap on every date
  const GAP_PCT = Number(((0.02 / 1.02) * 100).toFixed(3))

  /** The finding of a 2% gap over the 19 other dates, whichever date carries the bad close. */
  function expectGapOver19(findings: ReturnType<typeof check>) {
    expect(findings).toHaveLength(1)
    expect(findings[0]!.explanation).not.toContain('NaN')
    expect(findings[0]!.evidence).toMatchObject({ shared_dates: 19, median_divergence_pct: GAP_PCT })
    expect(Number.isFinite(findings[0]!.evidence!.worst_divergence_pct)).toBe(true)
  }

  it.each([Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN])(
    'a close of %s on one side: that date is skipped, in both argument orders',
    (bad) => {
      for (const index of [0, 7, 19]) {
        const a = dataset('yahoo', BASE)
        const b = dataset('other', withClose(SHIFTED, index, bad))
        expectGapOver19(check(a, b))
        expectGapOver19(check(b, a))
      }
    },
  )

  it('Infinity on both sides of one date: that date is skipped, in both argument orders', () => {
    for (const index of [0, 7, 19]) {
      const a = dataset('yahoo', withClose(BASE, index, Number.POSITIVE_INFINITY))
      const b = dataset('other', withClose(SHIFTED, index, Number.POSITIVE_INFINITY))
      expectGapOver19(check(a, b))
      expectGapOver19(check(b, a))
    }
  })

  it('identical closes with one infinite close: no finding, wherever the date is', () => {
    for (let index = 0; index < BASE.length; index++) {
      const a = dataset('yahoo', BASE)
      const b = dataset('other', withClose(BASE, index, Number.POSITIVE_INFINITY))
      expect(check(a, b)).toEqual([])
      expect(check(b, a)).toEqual([])
    }
  })

  it.each([Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN])(
    'a close of %s leaves 9 usable dates of 10: below minSharedDates, no finding',
    (bad) => {
      for (const index of [0, 4, 9]) {
        const a = dataset('yahoo', BASE.slice(0, 10))
        const b = dataset('other', withClose(SHIFTED.slice(0, 10), index, bad))
        expect(check(a, b)).toEqual([])
        expect(check(b, a)).toEqual([])
      }
    },
  )
})

describe('buildCompareContext', () => {
  it('aligns bars by date and reports exclusive dates', () => {
    const a = dataset('yahoo', BASE)
    const b: MarketDataSet = { symbol: 'TEST', source: 'other', bars: bars(BASE.slice(2), '2024-01-03') }
    const alignment = buildCompareContext(a, b)
    expect(alignment.shared).toHaveLength(18)
    expect(alignment.onlyInA).toEqual(['2024-01-01', '2024-01-02'])
    expect(alignment.onlyInB).toEqual([])
  })
})
