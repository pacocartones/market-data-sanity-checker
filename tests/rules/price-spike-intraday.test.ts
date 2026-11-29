import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { marketDataSetSchema, type MarketDataSet } from '../../src/schema/market-data'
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
      },
      {
        name: 'CAT-like: 10.3% below the median, next session recovers ~30% of the gap',
        before: [98, 102, 97.5, 102.5, 100],
        candidate: 89.7,
        after: [92.79, 100, 98, 102, 101],
        deviation: 10.3,
      },
      {
        name: 'TSLA-like: 12.8% below the median, next session recovers ~29% of the gap',
        before: [97.5, 102.5, 97, 103, 100],
        candidate: 87.2,
        after: [90.912, 100, 97.5, 102.5, 101],
        deviation: 12.8,
      },
    ]

    it.each(cases)('$name: still detected, but warning / flag', ({ before, candidate, after, deviation }) => {
      const findings = priceSpikeIntraday.check(aroundCandidate(before, candidate, after), ctx)

      expect(findings).toHaveLength(1)
      expect(findings[0]!.where).toEqual({ date: CANDIDATE_DATE })
      expect(findings[0]!.severity).toBe('warning')
      expect(findings[0]!.action).toBe('flag')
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
