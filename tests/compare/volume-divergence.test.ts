import { describe, expect, it } from 'vitest'
import type { Bar, MarketDataSet } from '../../src/schema/market-data'
import type { CompareContext } from '../../src/compare/types'
import { volumeDivergence } from '../../src/compare/rules/volume-divergence'
import { buildCompareContext } from '../../src/compare/engine'

function bars(volumes: Array<number | undefined>, start = '2024-01-01'): Bar[] {
  const result: Bar[] = []
  let cursor = Date.parse(start)
  for (const volume of volumes) {
    const date = new Date(cursor)
    cursor += 24 * 60 * 60 * 1000
    result.push({
      timestamp: date.toISOString().slice(0, 10)!,
      open: 100,
      high: 101,
      low: 99,
      close: 100,
      volume,
    })
  }
  return result
}

function dataset(source: string, volumes: Array<number | undefined>): MarketDataSet {
  return { symbol: 'TEST', source, bars: bars(volumes) }
}

function ctxFor(a: MarketDataSet, b: MarketDataSet): CompareContext {
  return {
    config: { severity: volumeDivergence.meta.severity, params: { ...volumeDivergence.meta.defaultParams } },
    ...buildCompareContext(a, b),
  }
}

const BASE = Array.from({ length: 20 }, () => 1_000_000)

describe('VOLUME_DIVERGENCE', () => {
  it('fires when the median volume ratio exceeds the threshold', () => {
    const quadrupled = BASE.map((volume) => volume * 4.5)
    const a = dataset('yahoo', BASE)
    const b = dataset('other', quadrupled)
    const findings = volumeDivergence.check(a, b, ctxFor(a, b))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ rule: 'VOLUME_DIVERGENCE', severity: 'info' })
    expect(findings[0]!.evidence).toMatchObject({
      median_volume_ratio: 4.5,
      shared_dates: 20,
      worst_date: '2024-01-01',
      worst_ratio: 4.5,
    })
  })

  it('stays silent when the median ratio is within the threshold', () => {
    const slightlyHigher = BASE.map((volume) => volume * 1.5)
    const a = dataset('yahoo', BASE)
    const b = dataset('other', slightlyHigher)
    expect(volumeDivergence.check(a, b, ctxFor(a, b))).toEqual([])
  })

  it('stays silent with too few shared dates with usable volumes', () => {
    const short = BASE.slice(0, 5)
    const decoupled = short.map((volume) => volume * 10)
    const a = dataset('yahoo', short)
    const b = dataset('other', decoupled)
    expect(volumeDivergence.check(a, b, ctxFor(a, b))).toEqual([])
  })

  it('stays silent when volumes are missing on either side', () => {
    const a = dataset('yahoo', Array.from({ length: 20 }, () => undefined))
    const b = dataset('other', BASE)
    expect(volumeDivergence.check(a, b, ctxFor(a, b))).toEqual([])
  })
})

describe('VOLUME_DIVERGENCE skips dates whose volumes are not finite and positive', () => {
  // SDK callers can pass datasets that never went through the schema; an infinite volume made the
  // per-date ratio Infinity (one side) or NaN (Infinity / Infinity on both), so the median, the
  // worst date and the explanation could be wrong.
  const check = (a: MarketDataSet, b: MarketDataSet) => volumeDivergence.check(a, b, ctxFor(a, b))
  const withVolume = (volumes: number[], index: number, value: number) =>
    volumes.map((volume, i) => (i === index ? value : volume))
  const SCALED = BASE.map((volume) => volume * 4.5) // 4.5x systematic gap on every date
  const BAD_VALUES = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN]

  /** Every number in the finding (evidence and explanation) is finite. */
  function expectOnlyFiniteNumbers(findings: ReturnType<typeof check>) {
    for (const finding of findings) {
      expect(finding.explanation).not.toMatch(/NaN|Infinity/)
      for (const value of Object.values(finding.evidence ?? {})) {
        if (typeof value === 'number') expect(Number.isFinite(value)).toBe(true)
      }
    }
  }

  /** The finding of a 4.5x gap over the 19 other dates, whichever date carries the bad volume. */
  function expectGapOver19(findings: ReturnType<typeof check>) {
    expect(findings).toHaveLength(1)
    expectOnlyFiniteNumbers(findings)
    expect(findings[0]!.evidence).toMatchObject({ median_volume_ratio: 4.5, shared_dates: 19, worst_ratio: 4.5 })
  }

  it.each(BAD_VALUES)('a volume of %s on one side: that date is skipped, in both argument orders', (bad) => {
    for (const index of [0, 7, 19]) {
      const a = dataset('yahoo', BASE)
      const b = dataset('other', withVolume(SCALED, index, bad))
      expectGapOver19(check(a, b))
      expectGapOver19(check(b, a))
    }
  })

  it('Infinity on both sides of one date: that date is skipped, in both argument orders', () => {
    for (const index of [0, 7, 19]) {
      const a = dataset('yahoo', withVolume(BASE, index, Number.POSITIVE_INFINITY))
      const b = dataset('other', withVolume(SCALED, index, Number.POSITIVE_INFINITY))
      expectGapOver19(check(a, b))
      expectGapOver19(check(b, a))
    }
  })

  it('identical volumes with one infinite volume: no finding, wherever the date is', () => {
    for (let index = 0; index < BASE.length; index++) {
      const a = dataset('yahoo', BASE)
      const b = dataset('other', withVolume(BASE, index, Number.POSITIVE_INFINITY))
      expect(check(a, b)).toEqual([])
      expect(check(b, a)).toEqual([])
    }
  })

  it.each(BAD_VALUES)('a volume of %s leaves 9 usable dates of 10: below minSharedDates, no finding', (bad) => {
    for (const index of [0, 4, 9]) {
      const a = dataset('yahoo', BASE.slice(0, 10))
      const b = dataset('other', withVolume(SCALED.slice(0, 10), index, bad))
      expect(check(a, b)).toEqual([])
      expect(check(b, a)).toEqual([])
    }
  })
})
