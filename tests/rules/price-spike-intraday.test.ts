import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { marketDataSetSchema, type Bar, type MarketDataSet } from '../../src/schema/market-data'
import { priceSpikeIntraday } from '../../src/rules/price/price-spike-intraday'
import type { RuleContext } from '../../src/rules/types'

const ctx: RuleContext = {
  config: {
    severity: priceSpikeIntraday.meta.severity,
    params: { ...priceSpikeIntraday.meta.defaultParams },
  },
  profile: { returns: [], medianReturn: 0, madReturn: 0 },
}

async function loadFixture(name: string): Promise<MarketDataSet> {
  const raw = await readFile(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8')
  return marketDataSetSchema.parse(JSON.parse(raw))
}

/** Builds a steady series of bars with small daily moves from the given closes. */
function steadySeries(closes: number[]): MarketDataSet {
  const start = Date.UTC(2024, 0, 1)
  return {
    symbol: 'TEST',
    source: 'synthetic',
    bars: closes.map((close, index) => {
      const date = new Date(start + index * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)!
      return {
        timestamp: date,
        open: close * 0.999,
        high: close * 1.005,
        low: close * 0.995,
        close,
      }
    }),
  }
}

/**
 * An 11-bar series whose candidate is the middle bar (index 5), so the default
 * window of 5 takes every other close as its neighbourhood. `after[0]` is the
 * next session.
 */
function aroundCandidate(before: number[], candidate: number, after: number[]): MarketDataSet {
  return steadySeries([...before, candidate, ...after])
}

const CANDIDATE_DATE = '2024-01-06'

const STEADY_CLOSES = Array.from({ length: 30 }, (_, i) => 100 * (1 + 0.001 * Math.sin(i) + 0.0005 * i))

describe('PRICE_SPIKE_INTRADAY', () => {
  it('flags the Berkshire bad tick exactly once, on 2024-06-03', async () => {
    const data = await loadFixture('berkshire-bad-tick.json')
    const findings = priceSpikeIntraday.check(data, ctx)

    expect(findings).toHaveLength(1)
    expect(findings[0]!.rule).toBe('PRICE_SPIKE_INTRADAY')
    expect(findings[0]!.severity).toBe('critical')
    expect(findings[0]!.action).toBe('block')
    expect(findings[0]!.where).toEqual({ date: '2024-06-03' })
    expect(findings[0]!.evidence).toMatchObject({ close: 185.15, reverted_to: 621000 })
    expect(findings[0]!.explanation).toMatch(/bad tick/)
  })

  it('stays silent on a steady series with no spikes', () => {
    expect(priceSpikeIntraday.check(steadySeries(STEADY_CLOSES), ctx)).toEqual([])
  })

  it('does NOT fire on a jump that never reverts (regime change, not a bad tick)', () => {
    const closes = [...STEADY_CLOSES]
    for (let index = 15; index < closes.length; index += 1) closes[index] = closes[index]! * 5
    expect(priceSpikeIntraday.check(steadySeries(closes), ctx)).toEqual([])
  })

  it('returns [] on degenerate datasets instead of throwing', () => {
    expect(priceSpikeIntraday.check(steadySeries([]), ctx)).toEqual([])
    expect(priceSpikeIntraday.check(steadySeries([100]), ctx)).toEqual([])
    expect(priceSpikeIntraday.check(steadySeries([100, Number.NaN, 101]), ctx)).toEqual([])
  })

  // Reductions of the two-source calibration cases (calibration/README.md, run of
  // 2026-11-29): both providers reported the same close and both fired this rule.
  // The numbers below are synthetic, hand-written to reproduce only the shape
  // (deviation from the neighbourhood median, share of the gap the next session
  // recovers); they are not market data. Each neighbourhood has median 100.
  describe('real large moves (synthetic reductions of the calibration cases)', () => {
    const cases = [
      {
        name: 'NVDA-like: 19.2% below the median, next session overshoots (~130% of the gap)',
        before: [97, 103, 98, 102, 100],
        candidate: 80.8,
        after: [105.76, 100, 99, 96, 104],
        deviation: 19.2,
        severity: 'warning',
        action: 'flag',
      },
      {
        name: 'CAT-like: 10.3% below the median, next session recovers ~30% of the gap',
        before: [98, 102, 97.5, 102.5, 100],
        candidate: 89.7,
        after: [92.79, 100, 98, 102, 101],
        deviation: 10.3,
        severity: 'info',
        action: 'review',
      },
      {
        name: 'TSLA-like: 12.8% below the median, next session recovers ~29% of the gap',
        before: [97.5, 102.5, 97, 103, 100],
        candidate: 87.2,
        after: [90.912, 100, 97.5, 102.5, 101],
        deviation: 12.8,
        severity: 'info',
        action: 'review',
      },
    ]

    it.each(cases)('$name: still detected, but $severity / $action', ({ before, candidate, after, deviation, severity, action }) => {
      const findings = priceSpikeIntraday.check(aroundCandidate(before, candidate, after), ctx)

      expect(findings).toHaveLength(1)
      expect(findings[0]!.where).toEqual({ date: CANDIDATE_DATE })
      expect(findings[0]!.severity).toBe(severity)
      expect(findings[0]!.action).toBe(action)
      expect(findings[0]!.evidence).toMatchObject({ neighborhood_median: 100, deviation_pct: deviation })
      expect(findings[0]!.explanation).toMatch(/real move/)
      expect(findings[0]!.explanation).toMatch(/second source/)
    })
  })

  // Neighbourhood median exactly 100 and robust sigma ~1.11 (MAD 0.75), so the
  // next close stays inside the Hampel band (3 sigma ~3.34) in every case and
  // only the new severity thresholds decide the tier.
  describe('severity thresholds', () => {
    const before = [99, 101, 100, 99.5, 100.5]
    // The closes after the next session, chosen so the median stays exactly 100
    // whether the next close sits below or above it.
    const restAfterLow = [100, 101, 99, 100.5]
    const restAfterHigh = [100, 99, 101, 99.5]
    const tier = (candidate: number, next: number) => {
      const rest = next < 100 ? restAfterLow : restAfterHigh
      const findings = priceSpikeIntraday.check(aroundCandidate(before, candidate, [next, ...rest]), ctx)
      expect(findings).toHaveLength(1)
      expect(findings[0]!.where).toEqual({ date: CANDIDATE_DATE })
      expect(findings[0]!.evidence).toMatchObject({ neighborhood_median: 100 })
      return [findings[0]!.severity, findings[0]!.action]
    }

    it('declares both thresholds in defaultParams', () => {
      expect(priceSpikeIntraday.meta.defaultParams).toMatchObject({ grossDeviationPct: 0.5, reversalTolerancePct: 0.03 })
    })

    it('is critical exactly at grossDeviationPct (50% from the median) with a full reversal', () => {
      expect(tier(50, 97)).toEqual(['critical', 'block'])
      expect(tier(150, 97)).toEqual(['critical', 'block'])
    })

    it('is a warning just below grossDeviationPct', () => {
      expect(tier(50.01, 100)).toEqual(['warning', 'flag'])
      expect(tier(149.99, 100)).toEqual(['warning', 'flag'])
    })

    it('is critical with the next close exactly at reversalTolerancePct (3% from the median)', () => {
      expect(tier(40, 97)).toEqual(['critical', 'block'])
      expect(tier(40, 103)).toEqual(['critical', 'block'])
    })

    it('is a warning with the next close just beyond reversalTolerancePct', () => {
      expect(tier(40, 96.99)).toEqual(['warning', 'flag'])
      expect(tier(40, 103.01)).toEqual(['warning', 'flag'])
    })

    it('keeps the detection floor: just below minDeviationPct (10%) nothing fires', () => {
      expect(priceSpikeIntraday.check(aroundCandidate(before, 90.01, [100, ...restAfterHigh]), ctx)).toEqual([])
      expect(tier(90, 100)).toEqual(['warning', 'flag'])
    })
  })
})

describe('PRICE_SPIKE_INTRADAY next to another close that is also far', () => {
  const at = (before: number[], candidate: number, after: number[]) =>
    priceSpikeIntraday.check(aroundCandidate(before, candidate, after), ctx)
  const before = [102, 104, 100, 97]
  const after = [100, 101, 103, 98]

  it.each([
    ['the last step of a slide', [...before, 93], 88, [95, ...after]],
    ['a turn that takes more than one day', [...before, 95], 88, [93, ...after]],
    ['the peak of a climb', [98, 96, 100, 103, 107], 112, [105, 100, 101, 97, 102]],
  ])('%s is info, and says why', (_, previous, candidate, next) => {
    const findings = at(previous, candidate, next)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ severity: 'info', action: 'review', where: { date: CANDIDATE_DATE } })
    expect(findings[0]!.explanation).toContain('so a real move is more likely')
  })

  it('stays a warning when both moves are at least half of the distance', () => {
    const [finding] = at([...before, 94], 88, [94, ...after])
    expect(finding).toMatchObject({ severity: 'warning', evidence: { neighborhood_median: 100 } })
    expect(finding!.explanation).not.toContain('more likely')
    expect(at([...before, 93.9], 88, [94, ...after])[0]!.severity).toBe('info')
    expect(at([...before, 94], 88, [93.9, ...after])[0]!.severity).toBe('info')
  })

  it('never lowers a critical', () => {
    // From 65 to 40 is under half of the 60% distance, but the tick is gross and fully undone.
    expect(at([90, 110, 100, 112, 65], 40, [100, 111, 88, 100, 109])[0]!.severity).toBe('critical')
  })
})

describe('PRICE_SPIKE_INTRADAY on a high or a low far from its close', () => {
  const at = 10
  const date = '2024-01-11'
  const edited = (patch: Partial<Bar>, closes = STEADY_CLOSES, index = at) => {
    const data = steadySeries(closes)
    Object.assign(data.bars[index]!, patch)
    return priceSpikeIntraday.check(data, ctx)
  }
  const close = STEADY_CLOSES[at]!

  it.each([
    ['a high 100 times the price', { high: close * 100 }, 'high'],
    ['a stub-quote low of a cent', { low: 0.01 }, 'low'],
    ['a stub-quote high of 100,000', { high: 100_000 }, 'high'],
    ['a bad open that drags the high with it', { open: close * 100, high: close * 100 }, 'high'],
  ] as Array<[string, Partial<Bar>, string]>)('%s is one warning on that bar', (_, patch, field) => {
    const findings = edited(patch)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ rule: 'PRICE_SPIKE_INTRADAY', severity: 'warning', action: 'flag', where: { date } })
    expect(findings[0]!.explanation).toContain(`The ${field} of `)
    expect(findings[0]!.evidence).toHaveProperty(field)
  })

  it('fires from twice the higher close, or half the lower one, also on the last bar', () => {
    const flat = Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? 100 : 101))
    expect(edited({ high: 202 }, flat)).toHaveLength(1)
    expect(edited({ high: 201.9 }, flat)).toEqual([])
    expect(edited({ low: 50 }, flat)).toHaveLength(1)
    expect(edited({ low: 50.1 }, flat)).toEqual([])
    expect(edited({ low: 1 }, flat, 29)).toHaveLength(1)
  })

  it.each([1, 0.9731, 100])('one tick on a stock worth a cent is silent, prices times %s; ten ticks are not', (factor) => {
    const penny = steadySeries(Array.from({ length: 30 }, (_, i) => (i % 3 === 0 ? 0.02 : 0.01) * factor))
    for (const bar of penny.bars) Object.assign(bar, { open: bar.close, low: 0.01 * factor, high: 0.02 * factor })
    expect(priceSpikeIntraday.check(penny, ctx)).toEqual([])
    penny.bars[at]!.high = 0.11 * factor
    expect(priceSpikeIntraday.check(penny, ctx)).toHaveLength(1)
  })

  it('leaves closes outside their bars to OHLC_INCONSISTENT and a zero low to PRICE_NONPOSITIVE', () => {
    const onlyCloseAdjusted = steadySeries(STEADY_CLOSES)
    for (const bar of onlyCloseAdjusted.bars) bar.close *= 0.4
    expect(priceSpikeIntraday.check(onlyCloseAdjusted, ctx)).toEqual([])
    expect(edited({ low: 0 })).toEqual([])
  })

  it('still judges a bar whose close is below its low by adjustment rounding only', () => {
    expect(edited({ low: close + 1e-14, high: close * 100 })).toHaveLength(1)
  })

  it('an unadjusted split moves the close too, so the range is not reported', () => {
    const split = STEADY_CLOSES.map((price, i) => (i < at ? price : price / 4))
    expect(priceSpikeIntraday.check(steadySeries(split), ctx)).toEqual([])
  })

  it('is shown before a milder close spike, and a params object from before 1.16 uses the default', () => {
    const data = steadySeries([97, 103, 98, 102, 100, 80.8, 105.76, 100, 99, 96, 104])
    data.bars[8]!.high = 9900
    const { rangeFactor: _, ...params } = priceSpikeIntraday.meta.defaultParams
    const findings = priceSpikeIntraday.check(data, { ...ctx, config: { severity: 'critical', params } })
    expect(findings.map((finding) => finding.where?.date)).toEqual(['2024-01-09', '2024-01-06'])
  })
})
