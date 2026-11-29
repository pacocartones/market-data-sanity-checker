import { describe, expect, it } from 'vitest'
import { checkMarketData } from '../src/checker'
import { compareDatasets } from '../src/compare/comparator'
import { parseYahooChart } from '../src/connectors/yahoo'
import { marketDataSetSchema, type MarketDataSet } from '../src/schema/market-data'

/**
 * Yahoo's sub-unit currency labels. Yahoo labels London symbols `GBp` (pence) and
 * Johannesburg symbols `ZAc` (cents); the dataset schema accepts only three uppercase
 * letters, so a verbatim copy made `mdsc check --provider yahoo` end in one
 * SCHEMA_INVALID with no rule run. Every payload here is SYNTHETIC, built in this
 * file; no provider is called.
 */

const DAY_SECONDS = 24 * 60 * 60
const START = Date.UTC(2026, 8, 1) / 1000

/** 30 sessions around a synthetic pence level (480.5 on the first session). */
const PENCE = Array.from({ length: 30 }, (_, i) => Number((480.5 + i * 0.7).toFixed(2)))

function londonPayload(currency: unknown, options: { dividendAmount?: number; symbol?: string } = {}): unknown {
  const timestamps = PENCE.map((_, i) => START + i * DAY_SECONDS)
  const dividendDate = timestamps[20]!
  return {
    chart: {
      result: [
        {
          meta: { currency, symbol: options.symbol ?? 'SYN.L', exchangeName: 'LSE', gmtoffset: 0 },
          timestamp: timestamps,
          indicators: {
            quote: [{ open: PENCE, high: PENCE, low: PENCE, close: PENCE, volume: PENCE.map(() => 1_000_000) }],
          },
          ...(options.dividendAmount === undefined
            ? {}
            : { events: { dividends: { [dividendDate]: { date: dividendDate, amount: options.dividendAmount } } } }),
        },
      ],
    },
  }
}

describe('parseYahooChart — sub-unit currency labels', () => {
  it('a GBp payload yields a dataset the schema accepts, labelled GBX', () => {
    const dataset = parseYahooChart(londonPayload('GBp'), 'SYN.L')
    expect(dataset.currency).toBe('GBX')
    const parsed = marketDataSetSchema.safeParse(dataset)
    expect(parsed.success).toBe(true)
  })

  it('never turns GBp into GBP (pence are not pounds)', () => {
    expect(parseYahooChart(londonPayload('GBp'), 'SYN.L').currency).not.toBe('GBP')
  })

  it('maps ZAc to ZAC', () => {
    const dataset = parseYahooChart(londonPayload('ZAc', { symbol: 'SYN.JO' }), 'SYN.JO')
    expect(dataset.currency).toBe('ZAC')
    expect(marketDataSetSchema.safeParse(dataset).success).toBe(true)
  })

  it('changes only the label: closes and dividend amounts are not rescaled', () => {
    const dataset = parseYahooChart(londonPayload('GBp', { dividendAmount: 0.12 }), 'SYN.L')
    expect(dataset.bars.map((bar) => bar.close)).toEqual(PENCE)
    expect(dataset.dividends).toEqual([{ exDate: '2026-09-21', amount: 0.12 }])
  })

  it.each(['GBX', 'ZAC', 'GBP', 'USD'])('keeps a label already in the schema form (%s)', (label) => {
    expect(parseYahooChart(londonPayload(label), 'SYN.L').currency).toBe(label)
  })

  it.each(['ILa', 'gbp', 'GBx', 'Pence'])('passes an unknown label through unchanged (%s), so the schema still rejects it', (label) => {
    const dataset = parseYahooChart(londonPayload(label), 'SYN.L')
    expect(dataset.currency).toBe(label)
    expect(marketDataSetSchema.safeParse(dataset).success).toBe(false)
  })

  it('leaves the currency out when the payload has none, and keeps a non-string out', () => {
    expect(parseYahooChart(londonPayload(undefined), 'SYN.L')).not.toHaveProperty('currency')
    expect(parseYahooChart(londonPayload(42), 'SYN.L')).not.toHaveProperty('currency')
  })
})

describe('user files are not normalised', () => {
  it('a dataset that carries GBp itself still fails validation', () => {
    const fromFile: MarketDataSet = { ...parseYahooChart(londonPayload('GBX'), 'SYN.L'), currency: 'GBp' }
    expect(marketDataSetSchema.safeParse(fromFile).success).toBe(false)
  })
})

describe('the single-source rules on a Yahoo pence series', () => {
  /** The five rules that read the currency label or the dividend scale. */
  const CURRENCY_RULES = [
    'CURRENCY_SUSPECT',
    'CURRENCY_SCALE_SUSPECT',
    'DIV_SCALE_100X',
    'DIVIDEND_FX_MISMATCH',
    'DIV_YIELD_IMPOSSIBLE',
  ]

  // 0.12 is a dividend in pounds on a pence series (a 0.025% "yield"); 12 is the same
  // dividend in pence (2.5%). Neither may raise any of the five rules.
  it.each([0.12, 12])('runs the rules and none of the five fires (dividend %s)', (amount) => {
    const dataset = marketDataSetSchema.parse(parseYahooChart(londonPayload('GBp', { dividendAmount: amount }), 'SYN.L'))
    const report = checkMarketData(dataset)
    const rules = report.findings.map((finding) => finding.rule)
    expect(rules).not.toContain('SCHEMA_INVALID')
    expect(rules.filter((rule) => CURRENCY_RULES.includes(rule))).toEqual([])
  })
})

describe('compare: CURRENCY_MISMATCH shows the stored label', () => {
  it('a Yahoo pence series against a GBP feed reports GBX, not GBp', () => {
    const yahooSet = parseYahooChart(londonPayload('GBp'), 'SYN.L')
    const pounds: MarketDataSet = {
      ...yahooSet,
      source: 'feed-b',
      currency: 'GBP',
      bars: yahooSet.bars.map((bar) => ({ ...bar, open: bar.open / 100, high: bar.high / 100, low: bar.low / 100, close: bar.close / 100 })),
    }
    const finding = compareDatasets(yahooSet, pounds).findings.find((item) => item.rule === 'CURRENCY_MISMATCH')
    expect(finding?.evidence).toMatchObject({ reason: 'sub_unit_pair', currency_a: 'GBX', currency_b: 'GBP' })
  })
})
