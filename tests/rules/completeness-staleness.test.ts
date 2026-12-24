import { describe, expect, it } from 'vitest'
import { runRules } from '../../src/rules/engine'
import { barMissing } from '../../src/rules/price/bar-missing'
import { insufficientData } from '../../src/rules/price/insufficient-data'
import { stalePrice } from '../../src/rules/price/stale-price'
import type { Rule, RuleContext } from '../../src/rules/types'
import type { MarketDataSet } from '../../src/schema/market-data'

interface BarInput {
  timestamp: string
  close: number
  volume?: number
}

/** Builds a dataset from { timestamp, close, volume? } triples; OHLC derived from the close. */
function makeDataSet(bars: BarInput[]): MarketDataSet {
  return {
    symbol: 'TEST',
    source: 'synthetic',
    bars: bars.map(({ timestamp, close, volume }) => ({
      timestamp,
      open: close,
      high: close * 1.01,
      low: close * 0.99,
      close,
      ...(volume !== undefined ? { volume } : {}),
    })),
  }
}

/** Manual context: rules under test import directly, never through the engine. */
function ctxFor(rule: Rule): RuleContext {
  return {
    config: { severity: rule.meta.severity, params: { ...rule.meta.defaultParams } },
    profile: { returns: [], medianReturn: 0, madReturn: 0 },
  }
}

describe('BAR_MISSING', () => {
  const ctx = ctxFor(barMissing)

  it('flags a gap of a full trading week (5+ missing weekdays)', () => {
    // 2024-01-05 (Fri) → 2024-01-15 (Mon): Jan 8–12 are 5 missing weekdays.
    const findings = barMissing.check(
      makeDataSet([
        { timestamp: '2024-01-05', close: 100 },
        { timestamp: '2024-01-15', close: 101 },
      ]),
      ctx,
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]!.rule).toBe('BAR_MISSING')
    expect(findings[0]!.severity).toBe('warning')
    expect(findings[0]!.action).toBe('flag')
    expect(findings[0]!.dimension).toBe('completeness')
    expect(findings[0]!.where).toEqual({ date: '2024-01-15' })
    expect(findings[0]!.evidence).toMatchObject({
      gap_weekdays: 5,
      from: '2024-01-05',
      to: '2024-01-15',
    })
  })

  it('does NOT fire on an ordinary weekend gap', () => {
    const findings = barMissing.check(
      makeDataSet([
        { timestamp: '2024-01-05', close: 100 }, // Friday
        { timestamp: '2024-01-08', close: 101 }, // Monday: 0 weekdays in between
      ]),
      ctx,
    )
    expect(findings).toEqual([])
  })

  it('does NOT fire below the threshold (a long-holiday stretch of 4 weekdays)', () => {
    const findings = barMissing.check(
      makeDataSet([
        { timestamp: '2024-01-05', close: 100 }, // Friday
        { timestamp: '2024-01-12', close: 101 }, // next Friday: 4 weekdays in between
      ]),
      ctx,
    )
    expect(findings).toEqual([])
  })

  it.each([
    ['600000.SS', '2025-09-30', '2025-10-09', 'info'], // National Day 2025: 1 to 8 October closed
    ['000001.SZ', '2026-02-13', '2026-02-24', 'info'], // Lunar New Year 2026: 16 to 23 February closed
    ['600000.SS', '2025-06-06', '2025-06-16', 'warning'], // no long holiday in June
    ['600000.SS', '2025-09-30', '2025-10-10', 'warning'], // one weekday longer than the longest closure
    ['600000.L', '2025-09-30', '2025-10-09', 'warning'], // another exchange
  ])('rates the gap of %s from %s to %s as %s', (symbol, from, to, severity) => {
    const data = { ...makeDataSet([{ timestamp: from, close: 100 }, { timestamp: to, close: 101 }]), symbol }
    const findings = barMissing.check(data, ctx)
    expect(findings.map((finding) => finding.severity)).toEqual([severity])
    expect(findings[0]!.explanation.includes('too long to be explained')).toBe(severity === 'warning')
  })

  it('does not take a gap shorter than a holiday closure for one when minMissingWeekdays is lower', () => {
    const custom = { ...ctx, config: { ...ctx.config, params: { minMissingWeekdays: 1 } } }
    const bars = [{ timestamp: '2025-02-11', close: 100 }, { timestamp: '2025-02-13', close: 101 }]
    const findings = barMissing.check({ ...makeDataSet(bars), symbol: '600000.SS' }, custom)
    expect(findings.map((finding) => finding.severity)).toEqual(['warning'])
  })

  it('ignores out-of-order pairs (that is TS_UNORDERED territory)', () => {
    const findings = barMissing.check(
      makeDataSet([
        { timestamp: '2024-01-15', close: 100 },
        { timestamp: '2024-01-05', close: 101 },
      ]),
      ctx,
    )
    expect(findings).toEqual([])
  })

  it('flags a 4-weekday gap when minMissingWeekdays is configured to 4', () => {
    const custom = {
      ...ctx,
      config: { ...ctx.config, params: { ...barMissing.meta.defaultParams, minMissingWeekdays: 4 } },
    }
    const findings = barMissing.check(
      makeDataSet([
        { timestamp: '2024-01-05', close: 100 },
        { timestamp: '2024-01-12', close: 101 },
      ]),
      custom,
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]!.rule).toBe('BAR_MISSING')
    expect(findings[0]!.evidence).toMatchObject({
      gap_weekdays: 4,
      from: '2024-01-05',
      to: '2024-01-12',
    })
  })

  it('excuses a 5-weekday gap when minMissingWeekdays is configured to 6', () => {
    const custom = {
      ...ctx,
      config: { ...ctx.config, params: { ...barMissing.meta.defaultParams, minMissingWeekdays: 6 } },
    }
    const findings = barMissing.check(
      makeDataSet([
        { timestamp: '2024-01-05', close: 100 },
        { timestamp: '2024-01-15', close: 101 },
      ]),
      custom,
    )
    expect(findings).toEqual([])
  })

  it('returns [] on degenerate datasets', () => {
    expect(barMissing.check(makeDataSet([]), ctx)).toEqual([])
    expect(barMissing.check(makeDataSet([{ timestamp: '2024-01-02', close: 100 }]), ctx)).toEqual([])
  })
})

describe('STALE_PRICE', () => {
  const ctx = ctxFor(stalePrice)

  it('flags an identical close for 3+ consecutive sessions with trading volume', () => {
    const findings = stalePrice.check(
      makeDataSet([
        { timestamp: '2024-01-02', close: 42, volume: 1000 },
        { timestamp: '2024-01-03', close: 42, volume: 2500 },
        { timestamp: '2024-01-04', close: 42, volume: 800 },
      ]),
      ctx,
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]!.rule).toBe('STALE_PRICE')
    expect(findings[0]!.severity).toBe('warning')
    expect(findings[0]!.action).toBe('flag')
    expect(findings[0]!.dimension).toBe('timeliness')
    expect(findings[0]!.where).toEqual({ date: '2024-01-04' })
    expect(findings[0]!.evidence).toMatchObject({
      sessions: 3,
      close: 42,
      from: '2024-01-02',
      to: '2024-01-04',
    })
  })

  it('does NOT fire when every bar of the run has volume 0 (legitimate halt)', () => {
    const findings = stalePrice.check(
      makeDataSet([
        { timestamp: '2024-01-02', close: 42, volume: 0 },
        { timestamp: '2024-01-03', close: 42, volume: 0 },
        { timestamp: '2024-01-04', close: 42, volume: 0 },
      ]),
      ctx,
    )
    expect(findings).toEqual([])
  })

  /** n consecutive weekday-ish dates from 2026-07-20; the rule does not read calendars. */
  const zeroVolumeRun = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      timestamp: new Date(Date.UTC(2026, 6, 20 + i)).toISOString().slice(0, 10),
      close: 1520.5,
      volume: 0,
    }))

  it('reports a zero-volume run longer than maxHaltSessions at info (yfinance #2966)', () => {
    const findings = stalePrice.check(makeDataSet(zeroVolumeRun(11)), ctx)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ rule: 'STALE_PRICE', severity: 'info', action: 'review' })
    expect(findings[0]!.evidence).toMatchObject({ sessions: 11, close: 1520.5, zero_volume: true })
  })

  it('still excuses a zero-volume run of exactly maxHaltSessions (a halt within the SEC 10-day limit)', () => {
    expect(stalePrice.check(makeDataSet(zeroVolumeRun(10)), ctx)).toEqual([])
  })

  it('honours a configured maxHaltSessions', () => {
    const custom = {
      ...ctx,
      config: { ...ctx.config, params: { ...ctx.config.params, maxHaltSessions: 4 } },
    }
    expect(stalePrice.check(makeDataSet(zeroVolumeRun(5)), custom)).toHaveLength(1)
    expect(stalePrice.check(makeDataSet(zeroVolumeRun(4)), custom)).toEqual([])
  })

  it('fires when the run has no volume data (absent volume cannot prove a halt)', () => {
    const findings = stalePrice.check(
      makeDataSet([
        { timestamp: '2024-01-02', close: 42 },
        { timestamp: '2024-01-03', close: 42 },
        { timestamp: '2024-01-04', close: 42 },
      ]),
      ctx,
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]!.evidence).toMatchObject({ sessions: 3, close: 42 })
  })

  it.each([
    ['volume on one bar', [undefined, 0, 500], /while trading volume was present/],
    ['no volume at all', [undefined, undefined, undefined], /no volume shows that it traded.*held fixed/],
    ['volume absent or 0', [undefined, 0, 0], /no volume shows that it traded.*held fixed/],
  ])('says that volume was present only when it was: %s', (_, volumes, expected) => {
    const bars = volumes.map((volume, index) => ({ timestamp: `2024-01-0${index + 2}`, close: 42, volume }))
    const findings = stalePrice.check(makeDataSet(bars), ctx)
    expect(findings).toHaveLength(1)
    expect(findings[0]!.explanation).toMatch(expected)
  })

  it.each([undefined, 0, 1000])('leaves a run of zero closes to PRICE_NONPOSITIVE, not the runs around it (volume %s)', (volume) => {
    const closes = [42, 42, 42, ...Array.from({ length: 12 }, () => 0), 43, 43, 43]
    const data = makeDataSet(
      closes.map((close, index) => ({ timestamp: `2024-01-${String(index + 1).padStart(2, '0')}`, close, volume: close ? 1000 : volume })),
    )
    expect(stalePrice.check(data, ctx).map((finding) => finding.evidence?.close)).toEqual([42, 43])
    expect(runRules(data).map((finding) => finding.rule)).toContain('PRICE_NONPOSITIVE')
  })

  it('still reports a frozen negative value, which a rate or a spread can have', () => {
    const bars = [2, 3, 4, 5, 8].map((day) => ({ timestamp: `2024-01-0${day}`, close: -0.5 }))
    const findings = runRules(makeDataSet(bars), { rules: { PRICE_NONPOSITIVE: { enabled: false } } })
    expect(findings.find((finding) => finding.rule === 'STALE_PRICE')).toMatchObject({ severity: 'warning', evidence: { sessions: 5, close: -0.5 } })
  })

  it('does NOT fire below the consecutiveSessions threshold', () => {
    const findings = stalePrice.check(
      makeDataSet([
        { timestamp: '2024-01-02', close: 42, volume: 1000 },
        { timestamp: '2024-01-03', close: 42, volume: 1000 },
      ]),
      ctx,
    )
    expect(findings).toEqual([])
  })
  it('honours a configured consecutiveSessions threshold of 4 or 5', () => {
    const data = makeDataSet([
      { timestamp: '2024-01-02', close: 42, volume: 1000 },
      { timestamp: '2024-01-03', close: 42, volume: 1000 },
      { timestamp: '2024-01-04', close: 42, volume: 1000 },
      { timestamp: '2024-01-05', close: 42, volume: 1000 },
    ])

    const customFive = {
      ...ctx,
      config: { ...ctx.config, params: { ...ctx.config.params, consecutiveSessions: 5 } },
    }

    const customFour = {
      ...ctx,
      config: { ...ctx.config, params: { ...ctx.config.params, consecutiveSessions: 4 } },
    }

    expect(stalePrice.check(data, customFive)).toEqual([])

    const findings = stalePrice.check(data, customFour)
    expect(findings).toHaveLength(1)
    expect(findings[0]!.evidence).toMatchObject({
      sessions: 4,
      from: '2024-01-02',
      to: '2024-01-05',
    })
  })

  it('honours a configured consecutiveSessions threshold of 2', () => {
    const data = makeDataSet([
      { timestamp: '2024-01-02', close: 42, volume: 1000 },
      { timestamp: '2024-01-03', close: 42, volume: 1000 },
    ])

    const customTwo = {
      ...ctx,
      config: { ...ctx.config, params: { ...ctx.config.params, consecutiveSessions: 2 } },
    }

    expect(stalePrice.check(data, ctx)).toEqual([])
    expect(stalePrice.check(data, customTwo)).toHaveLength(1)
  })

  it('reports one finding per run, not per bar', () => {
    const findings = stalePrice.check(
      makeDataSet([
        { timestamp: '2024-01-02', close: 42, volume: 100 },
        { timestamp: '2024-01-03', close: 42, volume: 100 },
        { timestamp: '2024-01-04', close: 42, volume: 100 },
        { timestamp: '2024-01-05', close: 42, volume: 100 },
        { timestamp: '2024-01-08', close: 43, volume: 100 },
        { timestamp: '2024-01-09', close: 44, volume: 100 },
        { timestamp: '2024-01-10', close: 44, volume: 100 },
        { timestamp: '2024-01-11', close: 44, volume: 100 },
      ]),
      ctx,
    )

    expect(findings).toHaveLength(2)
    expect(findings[0]!.where).toEqual({ date: '2024-01-05' })
    expect(findings[0]!.evidence).toMatchObject({ sessions: 4, close: 42 })
    expect(findings[1]!.where).toEqual({ date: '2024-01-11' })
    expect(findings[1]!.evidence).toMatchObject({ sessions: 3, close: 44 })
  })

  it('does NOT fire when the close repeats but the range moves (a cheap stock with a coarse tick)', () => {
    const data = makeDataSet(
      ['2024-01-02', '2024-01-03', '2024-01-04', '2024-01-05'].map((timestamp) => ({ timestamp, close: 2, volume: 1000 })),
    )
    data.bars.forEach((bar, index) => {
      bar.high = index % 2 === 0 ? 2.01 : 2.02
    })
    expect(stalePrice.check(data, ctx)).toEqual([])
  })

  it.each([
    [10, []],
    [11, ['warning']],
    [40, ['warning']],
  ])('COPEC.SN shape: a traded session, then its close flat with volume 0 for %d sessions', (sessions, severities) => {
    // incidents/santiago-daily-bars-frozen-at-pre-migration-close.md: 40 sessions after 2026-07-17.
    const data = makeDataSet([{ timestamp: '2026-07-17', close: 1520.5, volume: 1_212_695 }, ...zeroVolumeRun(sessions)])
    for (const bar of data.bars.slice(1)) bar.high = bar.low = bar.close
    expect(stalePrice.check(data, ctx).map((finding) => finding.severity)).toEqual(severities)
  })

  it('returns [] on degenerate datasets and never throws on NaN closes', () => {
    expect(stalePrice.check(makeDataSet([]), ctx)).toEqual([])
    expect(stalePrice.check(makeDataSet([{ timestamp: '2024-01-02', close: 42 }]), ctx)).toEqual([])
    expect(
      stalePrice.check(
        makeDataSet([
          { timestamp: '2024-01-02', close: Number.NaN, volume: 100 },
          { timestamp: '2024-01-03', close: Number.NaN, volume: 100 },
          { timestamp: '2024-01-04', close: Number.NaN, volume: 100 },
        ]),
        ctx,
      ),
    ).toEqual([])
  })
})

describe('INSUFFICIENT_DATA', () => {
  const ctx = ctxFor(insufficientData)
  const nBars = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      timestamp: new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10),
      close: 100 + i,
    }))

  it('flags 0 bars with critical severity and bars: 0 evidence', () => {
    const findings = insufficientData.check(makeDataSet([]), ctx)
    expect(findings).toHaveLength(1)
    expect(findings[0]!.rule).toBe('INSUFFICIENT_DATA')
    expect(findings[0]!.severity).toBe('critical')
    expect(findings[0]!.action).toBe('block')
    expect(findings[0]!.dimension).toBe('completeness')
    expect(findings[0]!.evidence).toEqual({ bars: 0, min_bars: 10 })
    expect(findings[0]!.explanation).toMatch(/no bars at all/)
  })

  it('flags 9 bars with warning severity and bars: 9 evidence', () => {
    const findings = insufficientData.check(makeDataSet(nBars(9)), ctx)
    expect(findings).toHaveLength(1)
    expect(findings[0]!.rule).toBe('INSUFFICIENT_DATA')
    expect(findings[0]!.severity).toBe('warning')
    expect(findings[0]!.action).toBe('flag')
    expect(findings[0]!.dimension).toBe('completeness')
    expect(findings[0]!.evidence).toEqual({ bars: 9, min_bars: 10 })
    expect(findings[0]!.explanation).toMatch(/Only 9 bar\(s\) provided/)
  })

  it('returns [] on exactly 10 bars (count >= minBars threshold edge)', () => {
    expect(insufficientData.check(makeDataSet(nBars(10)), ctx)).toEqual([])
  })

  it('returns [] on 3 bars when configured with minBars: 3', () => {
    const custom = {
      ...ctx,
      config: { ...ctx.config, params: { ...ctx.config.params, minBars: 3 } },
    }
    expect(insufficientData.check(makeDataSet(nBars(3)), custom)).toEqual([])
  })
})
