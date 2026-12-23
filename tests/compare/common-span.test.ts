import { describe, expect, it } from 'vitest'
import type { Bar, MarketDataSet } from '../../src/schema/market-data'
import { buildCompareContext, runCompareRules } from '../../src/compare/engine'
import { dividendMismatch } from '../../src/compare/rules/dividend-mismatch'
import { splitMismatch } from '../../src/compare/rules/split-mismatch'

/**
 * DIVIDEND_MISMATCH and SPLIT_MISMATCH report an event only one source has
 * just within the days the bars of both cover (src/compare/common-span.ts).
 * Those days here are 2024-03-01 to 2024-03-31: LATE starts later and EARLY
 * ends earlier, so each side has days of its own.
 */

function daily(from: string, to: string): Bar[] {
  const bars: Bar[] = []
  for (let time = Date.parse(from); time <= Date.parse(to); time += 86_400_000) {
    bars.push({ timestamp: new Date(time).toISOString().slice(0, 10), open: 10, high: 11, low: 9, close: 10, volume: 100 })
  }
  return bars
}

const LATE = daily('2024-03-01', '2024-04-30')
const EARLY = daily('2024-01-01', '2024-03-31')

/** A dataset with one dividend and one split on each ex-date. */
const feed = (bars: Bar[], exDates: string[] = [], amount = 1): MarketDataSet => ({
  symbol: 'TEST',
  source: 'feed',
  bars,
  dividends: exDates.map((exDate) => ({ exDate, amount })),
  splits: exDates.map((exDate) => ({ exDate, numerator: 2 * amount, denominator: 1 })),
})

/** Every occurrence of the two rules, as "RULE reason date". */
function mismatches(a: MarketDataSet, b: MarketDataSet): string[] {
  return [dividendMismatch, splitMismatch].flatMap((rule) =>
    rule
      .check(a, b, {
        config: { severity: rule.meta.severity, params: { ...rule.meta.defaultParams } },
        ...buildCompareContext(a, b),
      })
      .map((finding) => `${finding.rule} ${String(finding.evidence?.reason)} ${finding.where?.date}`),
  )
}

const both = (reason: string, date: string): string[] => [
  `DIVIDEND_MISMATCH ${reason} ${date}`,
  `SPLIT_MISMATCH ${reason} ${date}`,
]

/** The event is only in `has`: checks both argument orders. */
function expectReported(has: MarketDataSet, lacks: MarketDataSet, date: string): void {
  expect(mismatches(has, lacks)).toEqual(both('missing_in_b', date))
  expect(mismatches(lacks, has)).toEqual(both('missing_in_a', date))
}
function expectSilent(has: MarketDataSet, lacks: MarketDataSet): void {
  expect(mismatches(has, lacks)).toEqual([])
  expect(mismatches(lacks, has)).toEqual([])
}

describe('corporate actions and the days both sources cover', () => {
  it('a short series against a longer one: older events of the longer one are not findings', () => {
    const short = feed(daily('2024-03-01', '2024-03-31'))
    const long = feed(daily('2023-01-01', '2024-03-31'), ['2023-02-10', '2023-08-10'])
    expect(runCompareRules(short, long)).toEqual([])
    expect(runCompareRules(long, short)).toEqual([])
  })

  it.each(['2024-01-15', '2024-02-29', '2024-04-01', '2024-04-15'])('stays silent on %s, outside, whichever source has it', (date) => {
    expectSilent(feed(LATE, [date]), feed(EARLY))
    expectSilent(feed(EARLY, [date]), feed(LATE))
  })

  it.each(['2024-03-01', '2024-03-15', '2024-03-31'])('still reports %s, inside or at an edge, whichever source has it', (date) => {
    expectReported(feed(LATE, [date]), feed(EARLY), date)
    expectReported(feed(EARLY, [date]), feed(LATE), date)
  })

  it('reports only the inside event when a source has events on both sides of the edge', () => {
    expectReported(feed(EARLY, ['2024-01-15', '2024-03-15']), feed(LATE), '2024-03-15')
  })

  it('still compares a matched pair with one or both ex-dates outside', () => {
    expect(mismatches(feed(LATE, ['2024-03-01']), feed(EARLY, ['2024-02-28']))).toEqual([])
    expect(mismatches(feed(LATE, ['2024-03-01']), feed(EARLY, ['2024-02-28'], 2))).toEqual([
      'DIVIDEND_MISMATCH amount_differs 2024-03-01',
      'SPLIT_MISMATCH ratio_differs 2024-03-01',
    ])
    expect(mismatches(feed(LATE, ['2024-02-15']), feed(EARLY, ['2024-02-15'], 2))).toEqual([
      'DIVIDEND_MISMATCH amount_differs 2024-02-15',
      'SPLIT_MISMATCH ratio_differs 2024-02-15',
    ])
  })

  it('reports every missing event when a source has no bars or the two do not meet', () => {
    const date = '2024-02-15'
    expectReported(feed([], [date]), feed(EARLY), date)
    expectReported(feed(EARLY, [date]), feed([]), date)
    expectReported(feed([], [date]), feed([]), date)
    expectReported(feed(EARLY, [date]), feed(daily('2024-04-01', '2024-04-30')), date)
  })

  it('uses the range of each source, not the shared dates', () => {
    const monthly = (day: string): Bar[] => daily('2024-01-01', '2024-06-30').filter((bar) => bar.timestamp.endsWith(day))
    const a = feed(monthly('-01'), ['2024-03-20', '2024-01-10'])
    const b = feed(monthly('-15'))
    expect(buildCompareContext(a, b).shared).toEqual([])
    expectReported(a, b, '2024-03-20')
  })

  it('works on UTC days: bars with a time, in any order, and ex-dates with a time', () => {
    const timed = LATE.map((bar) => ({ ...bar, timestamp: `${bar.timestamp}T15:30:00Z` })).reverse()
    expectReported(feed(EARLY, ['2024-03-01']), feed(timed), '2024-03-01')
    expectReported(feed(timed, ['2024-03-31T23:59:59Z']), feed(EARLY), '2024-03-31T23:59:59Z')
    expectSilent(feed(EARLY, ['2024-02-29T23:59:59Z']), feed(timed))
    expectSilent(feed(timed, ['2024-04-01T00:00:00Z']), feed(EARLY))
  })

  it('ignores a bar whose date does not parse, and still reports an ex-date that does not', () => {
    const broken = [{ ...LATE[0]!, timestamp: 'garbage' }, ...LATE]
    expectSilent(feed(EARLY, ['2024-02-15']), feed(broken))
    expectReported(feed(EARLY, ['soon']), feed(broken), 'soon')
  })
})
