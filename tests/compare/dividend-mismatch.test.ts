import { describe, expect, it, vi } from 'vitest'
import type { Dividend, MarketDataSet } from '../../src/schema/market-data'
import type { CompareContext } from '../../src/compare/types'
import { dividendMismatch } from '../../src/compare/rules/dividend-mismatch'
import { buildCompareContext, runCompareRules } from '../../src/compare/engine'

function dataset(source: string, dividends: Dividend[]): MarketDataSet {
  return { symbol: 'TEST', source, bars: [], dividends }
}

function ctxFor(
  a: MarketDataSet,
  b: MarketDataSet,
  params: { amountTolerancePct?: number; matchWindowDays?: number } = {},
): CompareContext {
  return {
    config: {
      severity: dividendMismatch.meta.severity,
      params: { ...dividendMismatch.meta.defaultParams, ...params },
    },
    ...buildCompareContext(a, b),
  }
}

describe('DIVIDEND_MISMATCH', () => {
  it('parses each ex-date a bounded number of times, not once per candidate pair', () => {
    const dates = (year: number) => Array.from({ length: 64 }, (_, index) =>
      new Date(Date.UTC(year, 0, index + 1)).toISOString().slice(0, 10)!)
    const a = dataset('a', dates(2024).map((exDate) => ({ exDate, amount: 0.25 })))
    const b = dataset('b', dates(2030).map((exDate) => ({ exDate, amount: 0.25 })))
    const parse = vi.spyOn(Date, 'parse')
    try {
      expect(dividendMismatch.check(a, b, ctxFor(a, b))).toHaveLength(128)
      expect(parse.mock.calls.length).toBeLessThan(512)
    } finally {
      parse.mockRestore()
    }
  })

  it('flags dividends missing on either side', () => {
    const a = dataset('yahoo', [{ exDate: '2024-03-15', amount: 0.25 }])
    const b = dataset('other', [{ exDate: '2024-06-10', amount: 0.5 }])
    const findings = dividendMismatch.check(a, b, ctxFor(a, b))
    expect(findings).toHaveLength(2)
    expect(findings[0]).toMatchObject({ rule: 'DIVIDEND_MISMATCH', severity: 'warning', where: { date: '2024-03-15' } })
    expect(findings[0]!.evidence).toMatchObject({ reason: 'missing_in_b', exDate: '2024-03-15', amount_a: 0.25 })
    expect(findings[1]!.evidence).toMatchObject({ reason: 'missing_in_a', exDate: '2024-06-10', amount_b: 0.5 })
  })

  it('flags matched dividends whose amounts differ beyond tolerance', () => {
    const a = dataset('yahoo', [{ exDate: '2024-03-15', amount: 0.25 }])
    const b = dataset('other', [{ exDate: '2024-03-17', amount: 0.3 }]) // same event, 2 days apart
    const findings = dividendMismatch.check(a, b, ctxFor(a, b))
    expect(findings).toHaveLength(1)
    expect(findings[0]!.evidence).toMatchObject({
      reason: 'amount_differs',
      exDate: '2024-03-15',
      amount_a: 0.25,
      amount_b: 0.3,
    })
  })

  it('treats dividends outside the match window as missing on both sides', () => {
    const a = dataset('yahoo', [{ exDate: '2024-03-01', amount: 0.25 }])
    const b = dataset('other', [{ exDate: '2024-04-20', amount: 0.25 }]) // 50 days away, beyond the 7-day window
    const findings = dividendMismatch.check(a, b, ctxFor(a, b))
    expect(findings).toHaveLength(2)
    expect(findings[0]!.evidence).toMatchObject({ reason: 'missing_in_b' })
    expect(findings[1]!.evidence).toMatchObject({ reason: 'missing_in_a' })
  })

  it('stays silent when matched dividends agree within tolerance', () => {
    const a = dataset('yahoo', [{ exDate: '2024-03-15', amount: 0.25 }])
    const b = dataset('other', [{ exDate: '2024-03-18', amount: 0.252 }]) // within window, ~0.8% off
    expect(dividendMismatch.check(a, b, ctxFor(a, b))).toEqual([])
  })

  it('stays silent when neither source reports dividends', () => {
    const a = dataset('yahoo', [])
    const b = dataset('other', [])
    expect(dividendMismatch.check(a, b, ctxFor(a, b))).toEqual([])
  })

  it('matches the same dividend 7 days apart and reports it missing 8 days apart', () => {
    const a = dataset('yahoo', [{ exDate: '2024-03-15', amount: 0.5 }])
    const withinWindow = dataset('other', [{ exDate: '2024-03-22', amount: 0.5 }])
    expect(dividendMismatch.check(a, withinWindow, ctxFor(a, withinWindow))).toEqual([])

    const outsideWindow = dataset('other', [{ exDate: '2024-03-23', amount: 0.5 }])
    const findings = dividendMismatch.check(a, outsideWindow, ctxFor(a, outsideWindow))
    expect(findings).toHaveLength(2)
    expect(findings[0]!.evidence).toMatchObject({ reason: 'missing_in_b', exDate: '2024-03-15', amount_a: 0.5 })
    expect(findings[1]!.evidence).toMatchObject({ reason: 'missing_in_a', exDate: '2024-03-23', amount_b: 0.5 })
  })

  it('pins the amount tolerance boundary at the default 1%', () => {
    const a = dataset('yahoo', [{ exDate: '2024-03-15', amount: 0.5 }])
    const withinTolerance = dataset('other', [{ exDate: '2024-03-15', amount: 0.505 }])
    expect(dividendMismatch.check(a, withinTolerance, ctxFor(a, withinTolerance))).toEqual([])

    const beyondTolerance = dataset('other', [{ exDate: '2024-03-15', amount: 0.506 }])
    const findings = dividendMismatch.check(a, beyondTolerance, ctxFor(a, beyondTolerance))
    expect(findings).toHaveLength(1)
    expect(findings[0]!.evidence).toMatchObject({
      reason: 'amount_differs',
      exDate: '2024-03-15',
      amount_a: 0.5,
      amount_b: 0.506,
    })
  })

  it('stays silent when a wider amount tolerance covers the difference', () => {
    const a = dataset('yahoo', [{ exDate: '2024-03-15', amount: 0.5 }])
    const b = dataset('other', [{ exDate: '2024-03-15', amount: 0.506 }])
    expect(dividendMismatch.check(a, b, ctxFor(a, b, { amountTolerancePct: 0.05 }))).toEqual([])
  })
})

describe('explicit dividend currencies (#432)', () => {
  const d = (exDate: string, amount: number, currency?: string): Dividend =>
    ({ exDate, amount, ...(currency === undefined ? {} : { currency }) })
  const aDate = '2024-03-15'
  const bDate = '2024-03-17'
  function feed(source: string, currency: string | undefined, dividends: Dividend[], close = 100): MarketDataSet {
    const bars = Array.from({ length: 15 }, (_, i) => ({
      timestamp: new Date(Date.UTC(2024, 2, i + 1)).toISOString().slice(0, 10),
      open: close, high: close, low: close, close, volume: 1000,
    }))
    return { symbol: 'TEST', source, bars, dividends, ...(currency === undefined ? {} : { currency }) }
  }
  const occurrences = (a: MarketDataSet, b: MarketDataSet) => dividendMismatch.check(a, b, ctxFor(a, b))
  const report = (a: MarketDataSet, b: MarketDataSet) => runCompareRules(a, b).find(f => f.rule === 'DIVIDEND_MISMATCH')
  const bothOrders = (a: MarketDataSet, b: MarketDataSet) => [[a, b], [b, a]] as const

  it.each([['GBP', 'GBP'], ['GBp', 'GBX'], ['ZAc', 'ZAC']])('compares equal normalised labels %s/%s even when series differ', (labelA, labelB) => {
    const a = feed('a', 'GBP', [d(aDate, 1, labelA)], 1)
    const b = feed('b', 'GBX', [d(bDate, 2, labelB)], 100)
    for (const [x, y] of bothOrders(a, b)) {
      expect(occurrences(x, y)).toMatchObject([{ severity: 'warning', action: 'flag', evidence: { reason: 'amount_differs' } }])
      expect(runCompareRules(x, y).map(f => f.rule).sort()).toEqual(['CURRENCY_MISMATCH', 'DIVIDEND_MISMATCH'])
    }
    const within = feed('b', 'GBX', [d(bDate, 1.01, labelB)], 100)
    for (const [x, y] of bothOrders(a, within)) expect(occurrences(x, y)).toEqual([])
  })

  it.each([[100, 'USD', 'USD'], [1, 'USD', 'USD'], [100, undefined, 'USD'], [100, undefined, undefined]])(
    'reports informative raw dividend currencies for amount %s, series %s/%s', (amount, seriesA, seriesB) => {
      const a = feed('a', seriesA, [d(aDate, 1, 'GBP')])
      const b = feed('b', seriesB, [d(bDate, amount, 'GBX')])
      for (const [x, y] of bothOrders(a, b)) {
        const first = x.dividends![0]!
        const second = y.dividends![0]!
        const findings = occurrences(x, y)
        expect(findings).toHaveLength(1)
        expect(findings[0]).toMatchObject({ severity: 'info', action: 'review', where: { date: first.exDate } })
        expect(findings[0]!.explanation).not.toContain('%')
        expect(findings[0]!.evidence).toEqual({ reason: 'currency_differs', exDate: first.exDate,
          exDate_b: second.exDate, amount_a: first.amount, amount_b: second.amount,
          currency_a: first.currency, currency_b: second.currency })
        expect(report(x, y)).toMatchObject({ severity: 'info', action: 'review', occurrences: 1 })
      }
    },
  )

  it('lets CURRENCY_MISMATCH own the known series unit difference', () => {
    const a = feed('a', 'GBP', [d(aDate, 1, 'GBP')], 1)
    const b = feed('b', 'GBX', [d(bDate, 100, 'GBX')], 100)
    for (const [x, y] of bothOrders(a, b)) {
      expect(occurrences(x, y)).toEqual([])
      expect(runCompareRules(x, y).map(f => f.rule)).toEqual(['CURRENCY_MISMATCH'])
    }
  })

  it.each([[undefined, 'USD'], ['usd', 'USD'], ['USD', undefined], ['USD', 'USDX'], [undefined, undefined], ['usd', 'eur']])(
    'retains the series fallback for dividend labels %s/%s', (labelA, labelB) => {
      const a = feed('a', 'GBP', [d(aDate, 1, labelA)], 1)
      const sameSeries = feed('b', 'GBP', [d(bDate, 2, labelB)], 1)
      const otherSeries = feed('b', 'GBX', [d(bDate, 2, labelB)], 100)
      for (const [x, y] of bothOrders(a, sameSeries)) {
        expect(occurrences(x, y)).toMatchObject([{ severity: 'warning', evidence: { reason: 'amount_differs' } }])
      }
      for (const [x, y] of bothOrders(a, otherSeries)) expect(occurrences(x, y)).toEqual([])
    },
  )

  it('does not let an earlier currency note hide a later real amount warning in the collapsed report', () => {
    const a = feed('a', 'USD', [d(aDate, 1, 'GBP'), d('2024-06-15', 1, 'USD')])
    const b = feed('b', 'USD', [d(bDate, 100, 'GBX'), d('2024-06-15', 2, 'USD')])
    for (const [x, y] of bothOrders(a, b)) {
      expect(occurrences(x, y).map(f => f.evidence?.reason)).toEqual(['amount_differs', 'currency_differs'])
      expect(report(x, y)).toMatchObject({ severity: 'warning', action: 'flag', occurrences: 2, evidence: { reason: 'amount_differs' } })
    }
  })

  it('keeps unmatched events before currency notes, including an absence on b’s side of the loop', () => {
    const a = feed('a', 'USD', [d(aDate, 1, 'GBP'), d('2024-06-15', 1, 'USD')])
    const b = feed('b', 'USD', [d(bDate, 100, 'GBX'), d('2024-08-15', 2, 'USD')])
    for (const [x, y] of bothOrders(a, b)) {
      expect(occurrences(x, y).map(f => f.evidence?.reason)).toEqual(['missing_in_b', 'missing_in_a', 'currency_differs'])
      expect(report(x, y)).toMatchObject({ severity: 'warning', action: 'flag', occurrences: 3, evidence: { reason: 'missing_in_b' } })
    }
    const onlyMatch = feed('a', 'USD', [d(aDate, 1, 'GBP')])
    expect(occurrences(onlyMatch, b).map(f => f.evidence?.reason)).toEqual(['missing_in_a', 'currency_differs'])
    expect(report(onlyMatch, b)).toMatchObject({ severity: 'warning', action: 'flag', occurrences: 2, evidence: { reason: 'missing_in_a' } })
  })

  it('preserves the engine severity override for a currency-only occurrence', () => {
    const a = feed('a', 'USD', [d(aDate, 1, 'GBP')])
    const b = feed('b', 'USD', [d(aDate, 1, 'GBX')])
    expect(runCompareRules(a, b, { rules: { DIVIDEND_MISMATCH: { severity: 'critical' } } }))
      .toMatchObject([{ rule: 'DIVIDEND_MISMATCH', severity: 'critical', action: 'block', evidence: { reason: 'currency_differs' } }])
  })
})
