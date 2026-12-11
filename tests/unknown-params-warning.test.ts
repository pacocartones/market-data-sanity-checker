import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCompareRules } from '../src/compare/engine'
import { runRules } from '../src/rules/engine'
import type { MarketDataSet } from '../src/schema/market-data'

/**
 * A config passed to the SDK directly names a param key the rule does not have: the engines keep
 * running as before (the default is used) and warn once per (rule id, key) through
 * process.emitWarning. From 2.0 the key is rejected, as a config file already does.
 */

const dataset: MarketDataSet = {
  symbol: 'TEST',
  source: 'a',
  bars: [
    { timestamp: '2024-01-02', open: 100, high: 101, low: 99, close: 100 },
    { timestamp: '2024-01-03', open: 100, high: 101, low: 99, close: 100 },
  ],
}

function spyWarnings() {
  return vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined)
}

function unknownParamWarnings(spy: ReturnType<typeof spyWarnings>): string[] {
  return (spy.mock.calls as unknown[][])
    .filter(([, options]) => (options as { code?: string } | undefined)?.code === 'MDSC_UNKNOWN_PARAM')
    .map(([message]) => String(message))
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('unknown rule params passed to the SDK', () => {
  it('runRules warns once per (rule id, key) and still returns the same findings', () => {
    const baseline = runRules(dataset)
    const spy = spyWarnings()
    const config = { rules: { RETURN_SPIKE: { params: { zscoreTreshold: 2 } } } }

    expect(runRules(dataset, config)).toEqual(baseline)
    runRules(dataset, config)

    const warnings = unknownParamWarnings(spy)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('Unknown param "zscoreTreshold" for rule "RETURN_SPIKE"')
    expect(warnings[0]).toContain('Valid params: zscoreThreshold')
    expect(warnings[0]).toContain('from 2.0 it is rejected')
  })

  it('runCompareRules warns once per (rule id, key) and still returns the same findings', () => {
    const other = { ...dataset, source: 'b' }
    const baseline = runCompareRules(dataset, other)
    const spy = spyWarnings()
    const config = { rules: { CLOSE_DIVERGENCE: { params: { medianTolerance: 0.1 } } } }

    expect(runCompareRules(dataset, other, config)).toEqual(baseline)
    runCompareRules(dataset, other, config)

    const warnings = unknownParamWarnings(spy)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('Unknown param "medianTolerance" for rule "CLOSE_DIVERGENCE"')
    expect(warnings[0]).toContain('Valid params: medianTolerancePct, minSharedDates')
  })

  it('a known key gives no warning in either engine', () => {
    const spy = spyWarnings()
    runRules(dataset, { rules: { RETURN_SPIKE: { params: { zscoreThreshold: 4 } } } })
    runCompareRules(
      dataset,
      { ...dataset, source: 'b' },
      { rules: { CLOSE_DIVERGENCE: { params: { minSharedDates: 5 } } } },
    )

    expect(unknownParamWarnings(spy)).toEqual([])
  })
})
