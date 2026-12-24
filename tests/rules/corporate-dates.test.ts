import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { marketDataSetSchema } from '../../src/schema/market-data'
import type { RuleContext } from '../../src/rules/types'
import { exdateAfterPaydate } from '../../src/rules/corporate/exdate-after-paydate'
import { exdateMisplaced } from '../../src/rules/corporate/exdate-misplaced'
import { divNotAdjusted } from '../../src/rules/corporate/div-not-adjusted'

const ctxAfterPaydate: RuleContext = {
  config: { severity: exdateAfterPaydate.meta.severity, params: { ...exdateAfterPaydate.meta.defaultParams } },
  profile: { returns: [], medianReturn: 0, madReturn: 0 },
}

const ctxMisplaced: RuleContext = {
  config: { severity: exdateMisplaced.meta.severity, params: { ...exdateMisplaced.meta.defaultParams } },
  profile: { returns: [], medianReturn: 0, madReturn: 0 },
}

const ctxNotAdjusted: RuleContext = {
  config: { severity: divNotAdjusted.meta.severity, params: { ...divNotAdjusted.meta.defaultParams } },
  profile: { returns: [], medianReturn: 0, madReturn: 0 },
}

async function loadFixture(name: string) {
  const raw = await readFile(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8')
  return marketDataSetSchema.parse(JSON.parse(raw))
}

describe('EXDATE_AFTER_PAYDATE', () => {
  const bars = [
    { timestamp: '2023-05-09', open: 10, high: 10, low: 10, close: 10 },
    { timestamp: '2023-05-10', open: 10, high: 10, low: 10, close: 10 },
  ]

  it('detects a small dividend with the pay date recorded before the ex-date', () => {
    const findings = exdateAfterPaydate.check(
      {
        symbol: 'X',
        source: 'test',
        bars,
        dividends: [{ exDate: '2023-05-10', payDate: '2023-05-05', amount: 0.21 }],
      },
      ctxAfterPaydate,
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      rule: 'EXDATE_AFTER_PAYDATE',
      severity: 'warning',
      action: 'flag',
      dimension: 'validity',
      where: { date: '2023-05-10' },
      evidence: { exDate: '2023-05-10', payDate: '2023-05-05' },
    })
    expect(findings[0]!.explanation).toContain('FINRA Rule 11140(b)(2)')
  })

  it('stays silent for a large special dividend (30% of price — FINRA due-bill regime)', () => {
    expect(
      exdateAfterPaydate.check(
        {
          symbol: 'X',
          source: 'test',
          bars,
          dividends: [{ exDate: '2023-05-10', payDate: '2023-05-05', amount: 3, type: 'special' }],
        },
        ctxAfterPaydate,
      ),
    ).toEqual([])
  })

  it('stays silent at the exact 20% exemption boundary (amount: 2, prevClose: 10)', () => {
    expect(
      exdateAfterPaydate.check(
        {
          symbol: 'X',
          source: 'test',
          bars,
          dividends: [{ exDate: '2023-05-10', payDate: '2023-05-05', amount: 2 }],
        },
        ctxAfterPaydate,
      ),
    ).toEqual([])
  })

  it('fires just below the 20% exemption boundary (amount: 1.99, prevClose: 10)', () => {
    const findings = exdateAfterPaydate.check(
      {
        symbol: 'X',
        source: 'test',
        bars,
        dividends: [{ exDate: '2023-05-10', payDate: '2023-05-05', amount: 1.99 }],
      },
      ctxAfterPaydate,
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      rule: 'EXDATE_AFTER_PAYDATE',
      severity: 'warning',
      action: 'flag',
      dimension: 'validity',
      where: { date: '2023-05-10' },
      evidence: { exDate: '2023-05-10', payDate: '2023-05-05' },
    })
  })

  it('flags a 30% dividend when custom largeDividendPct is set to 0.5', () => {
    const customCtx: RuleContext = {
      config: { severity: exdateAfterPaydate.meta.severity, params: { largeDividendPct: 0.5 } },
      profile: { returns: [], medianReturn: 0, madReturn: 0 },
    }
    const findings = exdateAfterPaydate.check(
      {
        symbol: 'X',
        source: 'test',
        bars,
        dividends: [{ exDate: '2023-05-10', payDate: '2023-05-05', amount: 3, type: 'special' }],
      },
      customCtx,
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      rule: 'EXDATE_AFTER_PAYDATE',
      severity: 'warning',
    })
  })

  it('still fires when the dividend size cannot be judged (no usable bars)', () => {
    const findings = exdateAfterPaydate.check(
      {
        symbol: 'X',
        source: 'test',
        bars: [],
        dividends: [{ exDate: '2023-05-10', payDate: '2023-05-05', amount: 0.21 }],
      },
      ctxAfterPaydate,
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ rule: 'EXDATE_AFTER_PAYDATE', severity: 'warning' })
  })

  it('accepts a pay date after the ex-date', () => {
    expect(
      exdateAfterPaydate.check(
        {
          symbol: 'X',
          source: 'test',
          bars: [],
          dividends: [{ exDate: '2023-05-10', payDate: '2023-05-26', amount: 0.21 }],
        },
        ctxAfterPaydate,
      ),
    ).toEqual([])
  })

  it('handles missing pay dates, unparseable dates and absent dividends', () => {
    expect(
      exdateAfterPaydate.check(
        { symbol: 'X', source: 'test', bars: [], dividends: [{ exDate: '2023-05-10', amount: 0.21 }] },
        ctxAfterPaydate,
      ),
    ).toEqual([])
    expect(
      exdateAfterPaydate.check(
        {
          symbol: 'X',
          source: 'test',
          bars: [],
          dividends: [{ exDate: '2023-05-10', payDate: 'not-a-date', amount: 0.21 }],
        },
        ctxAfterPaydate,
      ),
    ).toEqual([])
    expect(exdateAfterPaydate.check({ symbol: 'X', source: 'test', bars: [] }, ctxAfterPaydate)).toEqual([])
  })
})

describe('EXDATE_MISPLACED', () => {
  /** Ex-date bar 2024-01-03 (close 100, no drop) preceded by one 100 bar, then flat 100 bars with a drop to `dropClose` at `dropOffset` sessions after the ex-date. */
  function misplacedBars(dropOffset: number, dropClose: number, sessions = 40) {
    const bars = [
      { timestamp: '2024-01-02', open: 100, high: 100, low: 100, close: 100 },
      { timestamp: '2024-01-03', open: 100, high: 100, low: 100, close: 100 },
    ]
    for (let i = 1; i <= sessions; i += 1) {
      const date = new Date(Date.UTC(2024, 0, 3 + i))
      const close = i === dropOffset ? dropClose : 100
      bars.push({ timestamp: date.toISOString().slice(0, 10), open: close, high: close, low: close, close })
    }
    return bars
  }

  function misplacedDataset(dropOffset: number, dropClose: number, amount = 5) {
    return {
      symbol: 'X',
      source: 'test',
      bars: misplacedBars(dropOffset, dropClose),
      dividends: [{ exDate: '2024-01-03', amount }],
    }
  }

  it('detects the misplaced TETY.ST ex-date (April–May 2023)', async () => {
    const findings = exdateMisplaced.check(await loadFixture('tety-st-misplaced-exdate.json'), ctxMisplaced)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      rule: 'EXDATE_MISPLACED',
      severity: 'warning',
      where: { date: '2023-04-20' },
      evidence: { expected_drop_pct: 4.19, actual_drop_pct: 0.1, matched_date: '2023-05-04' },
    })
  })

  it('stays silent when the price drops on the registered ex-date', async () => {
    const data = await loadFixture('tety-st-misplaced-exdate.json')
    const droppedOnExdate = {
      ...data,
      bars: data.bars.map((bar) =>
        bar.timestamp === '2023-04-20' ? { ...bar, low: 95.7, close: 95.9 } : bar,
      ),
    }
    expect(exdateMisplaced.check(droppedOnExdate, ctxMisplaced)).toEqual([])
  })

  it('stays silent when no matching drop exists (missing data is not evidence)', async () => {
    const data = await loadFixture('tety-st-misplaced-exdate.json')
    const noDrop = {
      ...data,
      bars: data.bars.map((bar) => {
        if (bar.timestamp === '2023-05-04') return { ...bar, open: 100.2, high: 100.4, low: 99.8, close: 100.1 }
        if (bar.timestamp === '2023-05-05') return { ...bar, open: 100.1, high: 100.3, low: 99.7, close: 100.0 }
        return bar
      }),
    }
    expect(exdateMisplaced.check(noDrop, ctxMisplaced)).toEqual([])
  })

  it('handles datasets without bars, without dividends and with zero amounts', () => {
    expect(
      exdateMisplaced.check(
        { symbol: 'X', source: 'test', bars: [], dividends: [{ exDate: '2023-04-20', amount: 4.2 }] },
        ctxMisplaced,
      ),
    ).toEqual([])
    expect(exdateMisplaced.check({ symbol: 'X', source: 'test', bars: [] }, ctxMisplaced)).toEqual([])
    expect(
      exdateMisplaced.check(
        { symbol: 'X', source: 'test', bars: [], dividends: [{ exDate: '2023-04-20', amount: 0 }] },
        ctxMisplaced,
      ),
    ).toEqual([])
  })

  it('fires on a matching drop 30 sessions after the ex-date, but not 31', () => {
    // Amount 5 on a 100 close: expected 5% drop; the 100 -> 95 drop (~5.3%) sits inside the 0.5x–2x match band.
    const findings = exdateMisplaced.check(misplacedDataset(30, 95), ctxMisplaced)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      rule: 'EXDATE_MISPLACED',
      severity: 'warning',
      where: { date: '2024-01-03' },
      evidence: { expected_drop_pct: 5, actual_drop_pct: 0, matched_date: '2024-02-02' },
    })
    expect(exdateMisplaced.check(misplacedDataset(31, 95), ctxMisplaced)).toEqual([])
  })

  it('stays silent when the later drop is 2.5x the expected one (above maxMatchRatio)', () => {
    // 100 -> 88.89 is a ~12.5% drop, above the 2x cap on a 5% expected drop.
    expect(exdateMisplaced.check(misplacedDataset(5, 88.89), ctxMisplaced)).toEqual([])
  })

  it('needs a later drop that stands out from the daily moves of the series, in any bar order', () => {
    // Every third close is `swing` above 100; prices fall 5% five sessions after the ex-date.
    function moving(swing: number) {
      const data = misplacedDataset(41, 100)
      const bars = data.bars.map((bar, i) => ({ ...bar, close: (100 + (i % 3 === 1 ? swing : 0)) * (i >= 6 ? 0.95 : 1) }))
      return { ...data, bars }
    }
    const quiet = moving(1)
    const shuffled = { ...quiet, bars: [...quiet.bars].sort((a, b) => a.close - b.close) }
    expect(exdateMisplaced.check(quiet, ctxMisplaced)).toHaveLength(1)
    expect(exdateMisplaced.check(shuffled, ctxMisplaced)).toEqual(exdateMisplaced.check(quiet, ctxMisplaced))
    expect(exdateMisplaced.check(moving(4), ctxMisplaced)).toEqual([])
  })

  it('stays silent for a 1% dividend (below minExpectedDropPct) even with a matching drop later', () => {
    expect(exdateMisplaced.check(misplacedDataset(5, 95, 1), ctxMisplaced)).toEqual([])
  })

  it('stays silent when the match falls outside a custom 5-session window', () => {
    const customCtx: RuleContext = {
      config: {
        severity: exdateMisplaced.meta.severity,
        params: { ...exdateMisplaced.meta.defaultParams, searchWindowSessions: 5 },
      },
      profile: { returns: [], medianReturn: 0, madReturn: 0 },
    }
    expect(exdateMisplaced.check(misplacedDataset(6, 95), customCtx)).toEqual([])
    expect(exdateMisplaced.check(misplacedDataset(5, 95), customCtx)).toHaveLength(1)
  })
})

describe('DIV_NOT_ADJUSTED', () => {
  /** Five pre-ex-date bars (2024-01-02..06) with the given factors, plus the ex-date bar (2024-01-07, close 100). */
  function divBars(factors: number[]) {
    const bars: Array<{
      timestamp: string
      open: number
      high: number
      low: number
      close: number
      adjustmentFactor?: number
    }> = factors.map((adjustmentFactor, i) => ({
      timestamp: `2024-01-0${i + 2}`,
      open: 100,
      high: 100,
      low: 100,
      close: 100,
      adjustmentFactor,
    }))
    bars.push({ timestamp: '2024-01-07', open: 100, high: 100, low: 100, close: 100 })
    return bars
  }

  it('detects the unadjusted 8TRA.DE dividend (June 2023)', async () => {
    const findings = divNotAdjusted.check(await loadFixture('8tra-de-not-adjusted.json'), ctxNotAdjusted)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      rule: 'DIV_NOT_ADJUSTED',
      severity: 'warning',
      where: { date: '2023-06-08' },
      evidence: { median_factor_before: 1, dividend_amount: 1.5 },
    })
  })

  it('accepts properly adjusted pre-ex-date prices', async () => {
    const data = await loadFixture('8tra-de-not-adjusted.json')
    const adjusted = {
      ...data,
      bars: data.bars.map((bar) =>
        bar.timestamp < '2023-06-08' ? { ...bar, adjustmentFactor: 0.985 } : bar,
      ),
    }
    expect(divNotAdjusted.check(adjusted, ctxNotAdjusted)).toEqual([])
  })

  it('handles bars without adjustment factors and short pre-ex-date history', async () => {
    const data = await loadFixture('8tra-de-not-adjusted.json')
    const noFactors = { ...data, bars: data.bars.map(({ adjustmentFactor: _unused, ...bar }) => bar) }
    expect(divNotAdjusted.check(noFactors, ctxNotAdjusted)).toEqual([])

    const earlyExdate = { ...data, dividends: [{ exDate: '2023-06-02', amount: 1.5, type: 'regular' as const }] }
    expect(divNotAdjusted.check(earlyExdate, ctxNotAdjusted)).toEqual([])

    expect(divNotAdjusted.check({ symbol: 'X', source: 'test', bars: [] }, ctxNotAdjusted)).toEqual([])
  })

  it('stays silent when the expected adjustment is below minAdjustmentPct (0.1%)', () => {
    // Amount 0.05 on a 100 close: expected 0.05%, below the 0.1% floor — factor noise, not evidence.
    expect(
      divNotAdjusted.check(
        {
          symbol: 'X',
          source: 'test',
          bars: divBars([1, 1, 1, 1, 1]),
          dividends: [{ exDate: '2024-01-07', amount: 0.05 }],
        },
        ctxNotAdjusted,
      ),
    ).toEqual([])
  })

  it('stays silent when the observed adjustment is exactly 50% of the expected one', () => {
    // Amount 6.25 on a 100 close: expected 6.25%; factor 0.96875 observes exactly 3.125% (all values exact in binary).
    expect(
      divNotAdjusted.check(
        {
          symbol: 'X',
          source: 'test',
          bars: divBars([0.96875, 0.96875, 0.96875, 0.96875, 0.96875]),
          dividends: [{ exDate: '2024-01-07', amount: 6.25 }],
        },
        ctxNotAdjusted,
      ),
    ).toEqual([])
  })

  it('fires just below 50% of the expected adjustment', () => {
    // Same dividend, factor 0.97 observes 3% — just under half of the expected 6.25%.
    const findings = divNotAdjusted.check(
      {
        symbol: 'X',
        source: 'test',
        bars: divBars([0.97, 0.97, 0.97, 0.97, 0.97]),
        dividends: [{ exDate: '2024-01-07', amount: 6.25 }],
      },
      ctxNotAdjusted,
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      rule: 'DIV_NOT_ADJUSTED',
      severity: 'warning',
      where: { date: '2024-01-07' },
      evidence: {
        median_factor_before: 0.97,
        dividend_amount: 6.25,
        expected_adjustment_pct: 6.25,
        observed_adjustment_pct: 3,
      },
    })
  })

  it('stays silent with only 2 factored bars before the ex-date, but fires with minBarsBefore: 2', () => {
    const bars = divBars([1, 1])
    const dataset = {
      symbol: 'X',
      source: 'test',
      bars,
      dividends: [{ exDate: '2024-01-07', amount: 5 }],
    }
    expect(divNotAdjusted.check(dataset, ctxNotAdjusted)).toEqual([])
    const customCtx: RuleContext = {
      config: {
        severity: divNotAdjusted.meta.severity,
        params: { ...divNotAdjusted.meta.defaultParams, minBarsBefore: 2 },
      },
      profile: { returns: [], medianReturn: 0, madReturn: 0 },
    }
    const findings = divNotAdjusted.check(dataset, customCtx)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ rule: 'DIV_NOT_ADJUSTED', where: { date: '2024-01-07' } })
  })
})

describe('DIV_NOT_ADJUSTED — configurable sample size (maxFactorBars)', () => {
  // Oldest → newest: three bars adjusted by 6%, then two unadjusted bars right before the ex-date.
  const dataset = {
    symbol: 'X',
    source: 'test',
    bars: [
      ...[0.94, 0.94, 0.94, 1, 1].map((adjustmentFactor, i) => ({
        timestamp: `2024-01-0${i + 2}`,
        open: 100,
        high: 100,
        low: 100,
        close: 100,
        adjustmentFactor,
      })),
      { timestamp: '2024-01-07', open: 100, high: 100, low: 100, close: 100 },
    ],
    dividends: [{ exDate: '2024-01-07', amount: 5 }],
  }

  it('samples 5 bars by default (median 0.94, adjusted) but only the 3 newest with maxFactorBars: 3', () => {
    expect(divNotAdjusted.meta.defaultParams.maxFactorBars).toBe(5)
    expect(divNotAdjusted.check(dataset, ctxNotAdjusted)).toEqual([])
    const customCtx: RuleContext = {
      config: {
        severity: divNotAdjusted.meta.severity,
        params: { ...divNotAdjusted.meta.defaultParams, maxFactorBars: 3 },
      },
      profile: { returns: [], medianReturn: 0, madReturn: 0 },
    }
    const findings = divNotAdjusted.check(dataset, customCtx)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      rule: 'DIV_NOT_ADJUSTED',
      where: { date: '2024-01-07' },
      evidence: { median_factor_before: 1, observed_adjustment_pct: 0 },
    })
    expect(findings[0]!.explanation).toContain('of the 3 session(s) before it')
  })
})
