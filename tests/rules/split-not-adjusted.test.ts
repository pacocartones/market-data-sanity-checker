import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { marketDataSetSchema, type MarketDataSet } from '../../src/schema/market-data'
import { runRules } from '../../src/rules/engine'
import { splitNotAdjusted } from '../../src/rules/price/split-not-adjusted'
import type { RuleContext } from '../../src/rules/types'

export async function loadJsonFixture(name: string): Promise<MarketDataSet> {
  const raw = await readFile(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8')
  return marketDataSetSchema.parse(JSON.parse(raw))
}

describe('SPLIT_NOT_ADJUSTED', () => {
  it('detects an unadjusted 2:1 split (MOB.ST-style) with a causal hypothesis', async () => {
    const data = await loadJsonFixture('mob-st-unadjusted-split.json')
    const finding = runRules(data).find((f) => f.rule === 'SPLIT_NOT_ADJUSTED')

    expect(finding).toBeDefined()
    expect(finding!.severity).toBe('critical')
    expect(finding!.action).toBe('block')
    expect(finding!.where).toEqual({ date: '2023-04-14' })
    expect(finding!.explanation).toMatch(/2:1 split/)
    expect(finding!.evidence).toMatchObject({ hypothesized_ratio: '2:1' })
    expect(finding!.occurrences).toBe(1)
  })

  it('is a warning, not critical, when a matching split IS registered', async () => {
    const data = await loadJsonFixture('mob-st-unadjusted-split.json')
    const withSplit = { ...data, splits: [{ exDate: '2023-04-14', numerator: 2, denominator: 1 }] }
    expect(runRules(withSplit).find((f) => f.rule === 'SPLIT_NOT_ADJUSTED')?.severity).toBe('warning')
  })

  it('respects the enabled=false override', async () => {
    const data = await loadJsonFixture('mob-st-unadjusted-split.json')
    const findings = runRules(data, { rules: { SPLIT_NOT_ADJUSTED: { enabled: false } } })
    expect(findings.find((f) => f.rule === 'SPLIT_NOT_ADJUSTED')).toBeUndefined()
  })
})


/** Builds a minimal series from the given closes (2 synthetic days apart is fine: no splits registered). */
function seriesFromCloses(closes: number[]): MarketDataSet {
  const start = Date.UTC(2024, 0, 1)
  return {
    symbol: 'TEST',
    source: 'synthetic',
    bars: closes.map((close, index) => {
      const date = new Date(start + index * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)!
      return { timestamp: date, open: close, high: close, low: close, close }
    }),
  }
}

const directCtx: RuleContext = {
  config: {
    severity: splitNotAdjusted.meta.severity,
    params: { ...splitNotAdjusted.meta.defaultParams },
  },
  profile: { returns: [], medianReturn: 0, madReturn: 0 },
}

describe('SPLIT_NOT_ADJUSTED — relative tolerance (2026-07-31 audit fix)', () => {
  it('fires on a 2:1 split that landed on a −5% day (−52.5% observed)', () => {
    // The old absolute ±2pp band stopped at −52% and missed exactly this case.
    const findings = splitNotAdjusted.check(seriesFromCloses([100, 100, 47.5, 47.6]), directCtx)

    expect(findings).toHaveLength(1)
    expect(findings[0]!.severity).toBe('critical')
    expect(findings[0]!.explanation).toMatch(/2:1 split/)
    expect(findings[0]!.evidence).toMatchObject({ hypothesized_ratio: '2:1' })
  })

  it('fires on a 20:1 split (−95%) with the right hypothesized ratio', () => {
    const findings = splitNotAdjusted.check(seriesFromCloses([100, 100, 5, 5.01]), directCtx)

    expect(findings).toHaveLength(1)
    expect(findings[0]!.evidence).toMatchObject({ hypothesized_ratio: '20:1' })
  })

  it('still ignores ordinary moves just outside the band (−53%)', () => {
    expect(splitNotAdjusted.check(seriesFromCloses([100, 100, 47, 47.1]), directCtx)).toEqual([])
  })
})

describe('SPLIT_NOT_ADJUSTED — jumps with a simpler explanation', () => {
  const check = (closes: number[], dividend?: number) => {
    const data = seriesFromCloses(closes)
    // The jump is always from the second bar to the third.
    const dividends = dividend === undefined ? undefined : [{ exDate: data.bars[2]!.timestamp, amount: dividend }]
    return splitNotAdjusted.check({ ...data, ...(dividends ? { dividends } : {}) }, directCtx)
  }

  it.each([
    ['0.01 to 0.02', [0.01, 0.01, 0.02, 0.02]],
    ['0.02 to 0.01', [0.01, 0.02, 0.01, 0.01]],
    ['Yahoo 32-bit prices', [0.01, 0.01, 0.02, 0.02].map(Math.fround)],
    ['a tick below 1e-6, printed with an exponent', [1e-7, 1e-7, 2e-7, 2e-7]],
  ])('is silent on a move of one tick: %s', (_, closes) => {
    expect(check(closes)).toEqual([])
  })

  it.each([
    ['1:10 reverse at 0.01', [0.01, 0.01, 0.1, 0.1]],
    ['2:1 at 0.04', [0.04, 0.04, 0.02, 0.02]],
    ['2:1 below 1e-6', [4e-7, 4e-7, 2e-7, 2e-7]],
    ['3:1 from 3 to 1 in whole numbers', [3, 3, 1, 1]],
  ])('still fires on a split of a cheap stock: %s', (_, closes) => {
    expect(check(closes)).toHaveLength(1)
  })

  it('is silent when the dividend of that day explains the drop', () => {
    expect(check([100, 100, 67, 67.3], 33)).toEqual([])
  })

  it.each([
    ['4:1 with an 8% dividend', 23, 8, 'critical'],
    ['2:1 with a 1% dividend', 49.5, 1, 'critical'],
    ['2:1 with a dividend recorded above the price', 50, 200, 'critical'],
    ['3:2 with a 17% dividend already in the prices', 66.67, 17, 'warning'],
  ])('still fires on an unregistered split on a dividend day: %s', (_, close, dividend, severity) => {
    expect(check([100, 100, close, close], dividend).map((finding) => finding.severity)).toEqual([severity])
  })

  it('reports an unregistered 3:2 as a warning that names the real fall, also when volume rises', () => {
    const data = seriesFromCloses([100, 100, 66.7, 67])
    data.bars.forEach((bar, index) => (bar.volume = index < 2 ? 1000 : 3000))
    const [finding, ...others] = splitNotAdjusted.check(data, directCtx)
    expect(others).toEqual([])
    expect(finding).toMatchObject({ severity: 'warning', action: 'flag', evidence: { hypothesized_ratio: '3:2' } })
    expect(finding!.explanation).toMatch(/may also be a real fall/)
    expect(finding!.explanation).not.toMatch(/Supporting evidence/)
  })

  it('does not let a 3:2 lower another split of the series, and a configured severity wins', () => {
    const severityOf = (closes: number[], config = {}) =>
      runRules(seriesFromCloses(closes), config).find((finding) => finding.rule === 'SPLIT_NOT_ADJUSTED')?.severity
    expect(severityOf([100, 100, 66.7, 67, 33.5, 33.6])).toBe('critical')
    expect(severityOf([100, 100, 66.7, 67], { rules: { SPLIT_NOT_ADJUSTED: { severity: 'critical' } } })).toBe('critical')
  })

  it('never raises a configured info on a 3:2', () => {
    const info = { ...directCtx, config: { ...directCtx.config, severity: 'info' as const } }
    const [finding] = splitNotAdjusted.check(seriesFromCloses([100, 100, 66.7, 67]), info)
    expect(finding).toMatchObject({ severity: 'info', action: 'review' })
  })

  it('does not use a dividend declared in another currency', () => {
    const data = seriesFromCloses([100, 100, 50, 50])
    const verdict = (currency: string) =>
      splitNotAdjusted.check(
        { ...data, currency: 'USD', dividends: [{ exDate: data.bars[2]!.timestamp, amount: 49, currency }] },
        directCtx,
      )
    expect(verdict('JPY')).toHaveLength(1)
    expect(verdict('USD')).toEqual([])
  })

  it('leaves a missing close to PRICE_NONPOSITIVE instead of throwing', () => {
    const data = seriesFromCloses([100, 100, null as unknown as number, 100])
    expect(runRules(data).map((finding) => finding.rule)).toContain('PRICE_NONPOSITIVE')
  })

  it('cites the volume only when it moved the other way', () => {
    const explanation = (closes: number[], volumes: number[]) => {
      const data = seriesFromCloses(closes)
      const bars = data.bars.map((bar, index) => ({ ...bar, volume: volumes[index]! }))
      return splitNotAdjusted.check({ ...data, bars }, directCtx)[0]!.explanation
    }
    expect(explanation([100, 100, 50, 50], [10, 10, 20, 20])).toContain('volume moved 2.0×')
    expect(explanation([10, 10, 50, 50], [10, 10, 2, 2])).toContain('volume moved 0.2×')
    expect(explanation([100, 100, 50, 50], [10, 10, 2, 2])).not.toContain('Supporting evidence')
    expect(explanation([10, 10, 50, 50], [10, 10, 20, 20])).not.toContain('Supporting evidence')
  })
})

describe('SPLIT_NOT_ADJUSTED — long histories', () => {
  it.each([
    ['no split', []],
    ['one split', [{ exDate: '2024-01-03', numerator: 2, denominator: 1 }]],
  ])('does not parse every dividend date for every pair of bars: %s', (_, splits) => {
    const data = seriesFromCloses(Array.from({ length: 200 }, () => 100))
    const dividends = data.bars.slice(0, 100).map((bar) => ({ exDate: bar.timestamp, amount: 1 }))
    const parse = vi.spyOn(Date, 'parse')
    try {
      splitNotAdjusted.check({ ...data, splits, dividends }, directCtx)
      // 199 pairs × 100 dividends is 19,900; only the few pairs near the split may read them.
      expect(parse.mock.calls.length).toBeLessThan(2000)
    } finally {
      parse.mockRestore()
    }
  })
})
