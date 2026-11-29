import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { splitRatioImprobable } from '../../src/rules/corporate/split-ratio-improbable'
import { downgradeSeverity } from '../../src/rules/helpers'
import { priceSpikeIntraday } from '../../src/rules/price/price-spike-intraday'
import { returnSpike } from '../../src/rules/price/return-spike'
import type { Rule, RuleContext } from '../../src/rules/types'
import { actionForSeverity, type Severity } from '../../src/report/types'
import { marketDataSetSchema, type MarketDataSet } from '../../src/schema/market-data'

/**
 * A deliberate per-occurrence downgrade must never raise the severity above
 * the configured one when a rule is called directly: with `severity: 'info'`
 * configured, a downgrade to 'warning' stays 'info'.
 */

const SEVERITIES: readonly Severity[] = ['critical', 'warning', 'info']

describe('downgradeSeverity', () => {
  it.each([
    ['critical', 'warning', 'warning'],
    ['critical', 'info', 'info'],
    ['warning', 'warning', 'warning'],
    ['warning', 'info', 'info'],
    ['info', 'warning', 'info'],
    ['info', 'info', 'info'],
    ['warning', 'critical', 'warning'],
  ] as const)('configured %s, target %s → %s', (configured, target, expected) => {
    expect(downgradeSeverity(configured, target)).toBe(expected)
  })
})

function contextFor(rule: Rule, severity: Severity, profile: RuleContext['profile']): RuleContext {
  return { config: { severity, params: { ...rule.meta.defaultParams } }, profile }
}

const EMPTY_PROFILE: RuleContext['profile'] = { returns: [], medianReturn: 0, madReturn: 0 }

function steadySeries(closes: number[]): MarketDataSet {
  const start = Date.UTC(2024, 0, 1)
  return {
    symbol: 'TEST',
    source: 'synthetic',
    bars: closes.map((close, index) => ({
      timestamp: new Date(start + index * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
      open: close * 0.999,
      high: close * 1.005,
      low: close * 0.995,
      close,
    })),
  }
}

async function loadFixture(name: string): Promise<MarketDataSet> {
  const raw = await readFile(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8')
  return marketDataSetSchema.parse(JSON.parse(raw))
}

/** Runs the rule on a case it downgrades, with each configured severity, and returns [severity, action]. */
function downgradedUnder(
  rule: Rule,
  data: MarketDataSet,
  profile: RuleContext['profile'],
): Array<[Severity, Severity, string]> {
  return SEVERITIES.map((configured) => {
    const findings = rule.check(data, contextFor(rule, configured, profile))
    expect(findings).toHaveLength(1)
    return [configured, findings[0]!.severity, findings[0]!.action]
  })
}

const expected = (target: Severity) =>
  SEVERITIES.map((configured) => {
    const severity = downgradeSeverity(configured, target)
    return [configured, severity, actionForSeverity(severity)]
  })

describe('downgrades in direct rule.check() calls', () => {
  it('PRICE_SPIKE_INTRADAY: a partial-reversal spike is warning, or lower when configured lower', () => {
    // 50% from the neighbourhood median (just below grossDeviationPct) → the 'warning' tier.
    const data = steadySeries([99, 101, 100, 99.5, 100.5, 50.01, 100, 100, 99, 101, 99.5])
    const result = downgradedUnder(priceSpikeIntraday, data, EMPTY_PROFILE)
    expect(result).toEqual(expected('warning'))
    expect(result).toEqual([
      ['critical', 'warning', 'flag'],
      ['warning', 'warning', 'flag'],
      ['info', 'info', 'review'],
    ])
  })

  it('RETURN_SPIKE: an earnings-scale outlier is info at every configured severity', () => {
    const closes = Array.from({ length: 16 }, (_, i) => 100 * (1 + 0.001 * Math.sin(i) + 0.0005 * i))
    closes[15] = closes[14]! * (1 - 0.057) // past the gates, below both full-severity caps
    const profile = { returns: Array.from({ length: 15 }, () => 0.001), medianReturn: 0, madReturn: 0.0085 }
    const result = downgradedUnder(returnSpike, steadySeries(closes), profile)
    expect(result).toEqual(expected('info'))
    expect(result.map(([, severity]) => severity)).toEqual(['info', 'info', 'info'])
  })

  it('SPLIT_RATIO_IMPROBABLE: a near-1:1 ratio is info at every configured severity', async () => {
    const data = await loadFixture('ge-reverse-split.json')
    const nearOne = { ...data, splits: [{ exDate: '2024-03-01', numerator: 21, denominator: 20 }] }
    const result = downgradedUnder(splitRatioImprobable, nearOne, EMPTY_PROFILE)
    expect(result).toEqual(expected('info'))
    expect(result.map(([, severity]) => severity)).toEqual(['info', 'info', 'info'])
  })
})
