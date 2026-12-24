import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkMarketData } from '../src/checker'
import { compareDatasets } from '../src/compare/comparator'
import { compareRegistry } from '../src/compare/registry'
import { registry } from '../src/rules/registry'
import type { MarketDataSet } from '../src/schema/market-data'

/**
 * A config passed to the SDK names a rule id the engine does not have: the report stays the same
 * and process.emitWarning gets one MDSC_UNKNOWN_RULE per function, id and process. The memory is per
 * process, so each test uses ids of its own.
 */

const dataset: MarketDataSet = {
  symbol: 'TEST',
  source: 'a',
  bars: [
    { timestamp: '2024-01-02', open: 100, high: 101, low: 99, close: 100 },
    { timestamp: '2024-01-03', open: 100, high: 101, low: 99, close: 300 },
  ],
}
const other: MarketDataSet = {
  ...dataset,
  source: 'b',
  bars: dataset.bars.map((bar) => ({ ...bar, close: bar.close * 2 })),
}

type Overrides = Record<string, { enabled?: boolean; severity?: 'critical' }>

const check = (rules?: Overrides) => checkMarketData(dataset, { rules })
const compare = (rules?: Overrides) => compareDatasets(dataset, other, { rules })

function spyWarnings() {
  return vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined)
}

function unknownRuleWarnings(spy: ReturnType<typeof spyWarnings>): string[] {
  return (spy.mock.calls as unknown[][])
    .filter(([, options]) => (options as { code?: string } | undefined)?.code === 'MDSC_UNKNOWN_RULE')
    .map(([message]) => String(message))
}

const allEnabled = (rules: readonly { meta: { id: string } }[]): Overrides =>
  Object.fromEntries(rules.map((rule) => [rule.meta.id, { enabled: true }]))

afterEach(() => {
  vi.restoreAllMocks()
})

describe('unknown rule ids passed to the SDK', () => {
  for (const { name, run, typo, second, validIds } of [
    { name: 'checkMarketData', run: check, typo: 'RETURN_SPIKES', second: 'STALE_PRICES', validIds: registry.map((rule) => rule.meta.id) },
    { name: 'compareDatasets', run: compare, typo: 'CLOSE_DIVERGENCES', second: 'SPLIT_MISMATCHES', validIds: compareRegistry.map((rule) => rule.meta.id) },
  ]) {
    it(`${name} warns once per id and gives the same report`, () => {
      const baseline = run()
      expect(baseline.findings.length).toBeGreaterThan(0)
      const spy = spyWarnings()

      const report = run({ [typo]: { severity: 'critical' } })
      expect({ ...report, generated_at: '' }).toEqual({ ...baseline, generated_at: '' })
      run({ [typo]: { severity: 'critical' } })
      expect(unknownRuleWarnings(spy)).toHaveLength(1)
      expect(unknownRuleWarnings(spy)[0]).toContain(`passed to the SDK: "${typo}". Valid ids here: ${validIds.join(', ')}.`)
      expect(unknownRuleWarnings(spy)[0]).toContain('from 2.0 they are rejected')

      // A new id still warns, and names only itself. Disabling a rule by a wrong id counts too.
      run({ [typo]: { severity: 'critical' }, [second]: { enabled: false } })
      expect(unknownRuleWarnings(spy)).toHaveLength(2)
      expect(unknownRuleWarnings(spy)[1]).toContain(`passed to the SDK: "${second}". Valid`)
    })
  }

  it('the same misspelled id warns in each function, with the ids valid there', () => {
    const spy = spyWarnings()
    check({ CURRENCY_MISMATCHES: {} })
    compare({ CURRENCY_MISMATCHES: {} })
    const warnings = unknownRuleWarnings(spy)
    expect(warnings).toHaveLength(2)
    expect(warnings[0]).toContain('Valid ids here: SPLIT_NOT_ADJUSTED,')
    expect(warnings[1]).toContain('Valid ids here: SYMBOL_MISMATCH,')
  })

  it('quotes and escapes the ids, so an empty one is visible and control characters stay out of stderr', () => {
    const spy = spyWarnings()
    check({ '': {}, 'A\nB\u001b[31m': {} })
    expect(unknownRuleWarnings(spy)).toHaveLength(1)
    expect(unknownRuleWarnings(spy)[0]).toContain('passed to the SDK: "", "A\\nB\\u001b[31m". Valid')
  })

  it('gives no warning for any valid id, or without overrides', () => {
    const spy = spyWarnings()
    check(allEnabled(registry))
    compare(allEnabled(compareRegistry))
    check()
    compare()
    expect(unknownRuleWarnings(spy)).toEqual([])
  })

  it('one object shared by both functions warns once in each and says how to split it', () => {
    const spy = spyWarnings()
    const shared: Overrides = {
      STALE_PRICE: { enabled: false },
      SYMBOL_MISMATCH: { enabled: false },
      VOLUME_DIVERGENCE: { enabled: false },
    }
    for (let i = 0; i < 2; i++) {
      check(shared)
      compare(shared)
    }
    const warnings = unknownRuleWarnings(spy)
    expect(warnings).toHaveLength(2)
    expect(warnings[0]).toContain('passed to the SDK: "SYMBOL_MISMATCH", "VOLUME_DIVERGENCE". Valid')
    expect(warnings[1]).toContain('passed to the SDK: "STALE_PRICE". Valid')
    for (const warning of warnings) {
      expect(warning).toContain('checkMarketData takes only the ids of "rules" in a config file, and compareDatasets only those of "compareRules"')
    }
  })
})
