import { describe, expect, it } from 'vitest'
import { runRules } from '../../src/rules/engine'
import type { Finding } from '../../src/report/types'
import type { MarketDataSet } from '../../src/schema/market-data'

/** Thirty daily bars with small moves; from bar 15 on, the price is multiplied by `factor`. */
function series(factor: number, skip = 0): MarketDataSet {
  const start = Date.UTC(2024, 0, 1)
  return {
    symbol: 'TEST',
    source: 'synthetic',
    currency: 'USD',
    bars: Array.from({ length: 30 }, (_, index) => {
      const noise = index === 14 || index === 15 ? 1 : 1 + 0.004 * Math.sin(index * 1.7)
      const close = 100 * noise * (index < 15 ? 1 : factor)
      return {
        timestamp: new Date(start + (index + (index < 15 ? 0 : skip)) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
        open: close,
        high: close * 1.001,
        low: close * 0.999,
        close,
      }
    }),
  }
}

type Bars = MarketDataSet['bars']
const ORDERS: Array<[string, (bars: Bars) => Bars]> = [
  ['newest first', (bars) => [...bars].reverse()],
  ['older half appended last', (bars) => [...bars.slice(12), ...bars.slice(0, 12)]],
  ['every other bar appended last', (bars) => [...bars.filter((_, i) => i % 2 === 0), ...bars.filter((_, i) => i % 2 === 1)]],
]

const withoutOrder = (findings: Finding[]) => findings.filter((finding) => finding.rule !== 'TS_UNORDERED')

describe.each(ORDERS)('a file with the %s', (_, reorder) => {
  it.each([
    ['a fall of 19%', series(0.81), 'RETURN_SPIKE', { return: -0.19 }],
    // Read backwards this is +108%, which is not the size of any split.
    ['an unadjusted 2:1 on a day that also fell', series(0.48), 'SPLIT_NOT_ADJUSTED', { hypothesized_ratio: '2:1' }],
    ['pence that become pounds', series(0.01), 'CURRENCY_SCALE_SUSPECT', { direction: 'down' }],
    ['a gap of two weeks', series(1, 14), 'BAR_MISSING', { from: '2024-01-15' }],
  ] as const)('gives the same findings as the file by date: %s', (__, data, rule, evidence) => {
    const byDate = runRules(data)
    expect(byDate.find((finding) => finding.rule === rule)?.evidence).toMatchObject(evidence)

    const bars = reorder(data.bars)
    const delivered = structuredClone(bars)
    const findings = runRules({ ...data, bars })
    expect(withoutOrder(findings)).toEqual(byDate)
    expect(findings.map((finding) => finding.rule)).toContain('TS_UNORDERED')
    expect(bars).toEqual(delivered)
  })
})
