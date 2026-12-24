import { describe, expect, it } from 'vitest'
import type { MarketDataSet } from '../../src/schema/market-data'
import { runRules } from '../../src/rules/engine'
import { returnSpike } from '../../src/rules/price/return-spike'
import type { RuleContext } from '../../src/rules/types'

/** Builds a steady series of N bars with small daily moves, then applies the given mutations. */
function steadySeries(closes: number[], volumes?: number[]): MarketDataSet {
  const start = Date.UTC(2024, 0, 1)
  return {
    symbol: 'TEST',
    source: 'synthetic',
    bars: closes.map((close, index) => {
      const date = new Date(start + index * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)!
      return {
        timestamp: date,
        open: close * 0.999,
        high: close * 1.005,
        low: close * 0.995,
        close,
        ...(volumes ? { volume: volumes[index] } : {}),
      }
    }),
  }
}

const STEADY_CLOSES = Array.from({ length: 30 }, (_, i) => 100 * (1 + 0.001 * Math.sin(i) + 0.0005 * i))

describe('RETURN_SPIKE', () => {
  it('reports the later warning rather than an earlier info outlier', () => {
    const returns = [
      -0.015, -0.012, -0.010, -0.009, -0.008, -0.007, -0.006, -0.005, -0.004, -0.002,
      0.05, 0.002, 0.004, 0.005, 0.006, 0.007, 0.008, 0.009, 0.010, 0.012, 0.015, 0.09,
    ]
    const closes = returns.reduce<number[]>((series, dailyReturn) => {
      series.push(series[series.length - 1]! * (1 + dailyReturn))
      return series
    }, [100])
    const data = steadySeries(closes)
    const finding = runRules(data).find((item) => item.rule === 'RETURN_SPIKE')

    expect(finding).toMatchObject({
      severity: 'warning',
      action: 'flag',
      occurrences: 2,
      where: { date: data.bars.at(-1)!.timestamp },
      evidence: { return: 0.09 },
    })
    expect(finding?.explanation).toContain('9.0%')
  })

  it('flags a violent non-split move in steady data', () => {
    const closes = [...STEADY_CLOSES]
    closes[15] = closes[14]! * 1.32 // +32% overnight: matches no split ratio
    const finding = runRules(steadySeries(closes)).find((f) => f.rule === 'RETURN_SPIKE')

    expect(finding).toBeDefined()
    expect(finding!.severity).toBe('warning')
    expect(finding!.action).toBe('flag')
    expect(finding!.explanation).toMatch(/modified z-score/)
  })

  it('does NOT fire on a split-like move (semantic dedup with SPLIT_NOT_ADJUSTED)', () => {
    const closes = [...STEADY_CLOSES]
    closes[15] = closes[14]! * 0.5 // −50%: split territory, not RETURN_SPIKE's job
    expect(runRules(steadySeries(closes)).find((f) => f.rule === 'RETURN_SPIKE')).toBeUndefined()
  })

  it('stays silent on steady data and on short series', () => {
    expect(runRules(steadySeries(STEADY_CLOSES)).find((f) => f.rule === 'RETURN_SPIKE')).toBeUndefined()
    expect(runRules(steadySeries(STEADY_CLOSES.slice(0, 5))).find((f) => f.rule === 'RETURN_SPIKE')).toBeUndefined()
  })
})


/**
 * Manual context with a controlled statistical profile, so the z-score of the
 * mutated move is exact: z = 0.6745·(return − medianReturn) / madReturn.
 */
function ctxWithProfile(medianReturn: number, madReturn: number): RuleContext {
  return {
    config: {
      severity: returnSpike.meta.severity,
      params: { ...returnSpike.meta.defaultParams },
    },
    profile: { returns: Array.from({ length: 15 }, () => 0.001), medianReturn, madReturn },
  }
}

describe('RETURN_SPIKE — severity tiering (anti-cry-wolf, 2026-07-31 audit)', () => {
  it('degrades an ordinary earnings-scale outlier (−5.7%, z ≈ −4.5) to info', () => {
    const closes = [...STEADY_CLOSES.slice(0, 16)]
    closes[15] = closes[14]! * (1 - 0.057) // past z > 3.5 and the 4% gate, below both caps
    const findings = returnSpike.check(steadySeries(closes), ctxWithProfile(0, 0.0085))

    expect(findings).toHaveLength(1)
    expect(findings[0]!.severity).toBe('info')
    expect(findings[0]!.action).toBe('review')
    expect(findings[0]!.evidence).toMatchObject({ modified_zscore: -4.52 })
    expect(findings[0]!.explanation).toContain(
      '(statistically anomalous but within ordinary earnings-move magnitude)',
    )
  })

  it('keeps full severity when |z| ≥ 5 even if the move is under 8%', () => {
    const closes = [...STEADY_CLOSES.slice(0, 16)]
    closes[15] = closes[14]! * 1.05 // +5%: under the return cap, but z = 0.6745·0.05/0.005 ≈ 6.7
    const findings = returnSpike.check(steadySeries(closes), ctxWithProfile(0, 0.005))

    expect(findings).toHaveLength(1)
    expect(findings[0]!.severity).toBe('warning')
    expect(findings[0]!.explanation).not.toContain('statistically anomalous but within ordinary')
  })
})

describe('RETURN_SPIKE — configurable full-severity caps', () => {
  it('keeps info by default but warns once fullSeverityReturnPct is lowered below the move', () => {
    const closes = [...STEADY_CLOSES.slice(0, 16)]
    closes[15] = closes[14]! * (1 - 0.057) // −5.7%, z ≈ −4.5: below both default caps (5, 8%)
    const data = steadySeries(closes)
    const byDefault = returnSpike.check(data, ctxWithProfile(0, 0.0085))
    expect(byDefault).toHaveLength(1)
    expect(byDefault[0]!.severity).toBe('info')

    const custom = ctxWithProfile(0, 0.0085)
    custom.config.params = { ...custom.config.params, fullSeverityReturnPct: 0.05 }
    const findings = returnSpike.check(data, custom)
    expect(findings).toHaveLength(1)
    expect(findings[0]!.severity).toBe('warning')
    expect(findings[0]!.explanation).not.toContain('statistically anomalous but within ordinary')
  })

  it('warns on the same move once fullSeverityZscore is lowered below its |z|', () => {
    const closes = [...STEADY_CLOSES.slice(0, 16)]
    closes[15] = closes[14]! * (1 - 0.057)
    const custom = ctxWithProfile(0, 0.0085)
    custom.config.params = { ...custom.config.params, fullSeverityZscore: 4 }
    const findings = returnSpike.check(steadySeries(closes), custom)
    expect(findings).toHaveLength(1)
    expect(findings[0]!.severity).toBe('warning')
  })
})

describe('RETURN_SPIKE — a dividend registered that day', () => {
  const spikes = (jump: number, amountPct: number, exBar = 15) => {
    const closes = STEADY_CLOSES.map((close, index) => (index >= 15 ? close * jump : close))
    const data = steadySeries(closes)
    const dividends = [{ exDate: data.bars[exBar]!.timestamp, amount: closes[14]! * amountPct }]
    return runRules({ ...data, dividends }).filter((finding) => finding.rule === 'RETURN_SPIKE')
  }

  it('is silent when the dividend explains the drop', () => {
    expect(spikes(0.88, 0.12)).toEqual([])
  })

  it('still fires on what the dividend leaves unexplained, and names the dividend', () => {
    const findings = spikes(0.75, 0.02)
    expect(findings.map((finding) => finding.severity)).toEqual(['warning'])
    expect(findings[0]!.explanation).toContain('that the dividend registered that day does not explain')
  })

  it('judges what the dividend leaves of a split-sized drop', () => {
    const findings = spikes(0.667, 0.29) // -33.3%, of which -6% is not the dividend
    expect(findings).toHaveLength(1)
    expect(findings[0]!.explanation).toContain('-33.3%, -6.0% after the dividend of that day,')
  })

  it('names a dividend that is above the price', () => {
    expect(spikes(0.88, 2)[0]!.explanation).toContain('that the dividend registered that day does not explain')
  })

  it('does not excuse a drop on another day', () => {
    expect(spikes(0.88, 0.12, 20)).toHaveLength(1)
  })
})

describe('RETURN_SPIKE — a move that stays is info', () => {
  /** Steady closes with the bars from 15 on multiplied by these factors; the last one goes on to the end. */
  const jumped = (...factors: number[]) =>
    steadySeries(STEADY_CLOSES.map((close, index) => close * (index < 15 ? 1 : factors[Math.min(index - 15, factors.length - 1)]!)))
  const severity = (data: MarketDataSet, config = {}) =>
    runRules(data, config).find((finding) => finding.rule === 'RETURN_SPIKE')?.severity

  it.each([
    ['a fall that stays', [0.88], 'info'],
    ['a rise that stays', [1.12], 'info'],
    ['one bad close', [1.12, 1], 'warning'],
    ['a rise that loses just over half', [1.12, 1.055], 'warning'],
    ['a rise that loses just under half', [1.12, 1.065], 'info'],
    ['a fall that recovers just over half', [0.88, 0.945], 'warning'],
    ['a fall that recovers just under half', [0.88, 0.935], 'info'],
    ['two bad closes in a row', [1.12, 1.12, 1], 'info'],
    ['two jumps in a row the same way', [1.12, 1.25], 'info'],
    ['a wrong level of 9%', [0.91], 'info'],
    ['a wrong level just under 20%', [0.81], 'info'],
    ['a wrong level over 20%', [0.79], 'warning'],
  ])('%s: %j is %s', (_, factors, expected) => {
    expect(severity(jumped(...factors))).toBe(expected)
  })

  it('takes 100 to 80 for a move of 20%, despite binary rounding', () => {
    const closes = STEADY_CLOSES.map((_, index) => (index % 2 ? 100 : 100.01) * (index < 15 ? 1 : 0.8))
    closes[14] = 100
    closes[15] = 80
    expect(severity(steadySeries(closes))).toBe('warning')
  })

  it('warns when only the way back passes the caps', () => {
    const closes = [...STEADY_CLOSES]
    closes[15] = closes[14]! * 0.925 // −7.5%, and +8.1% back
    const findings = returnSpike.check(steadySeries(closes), ctxWithProfile(0, 0.0125))
    expect(findings.map((finding) => finding.severity)).toEqual(['info', 'warning'])
  })

  it.each([['first', 0], ['last', 29]])('warns on a bad %s close, in either file order', (_, bad) => {
    const data = steadySeries(STEADY_CLOSES.map((close, index) => (index === bad ? close * 1.12 : close)))
    expect(severity(data)).toBe('warning')
    expect(severity({ ...data, bars: [...data.bars].reverse() })).toBe('warning')
  })

  it('warns on a bad last close when another bar has a wrong date in the future', () => {
    const data = steadySeries(STEADY_CLOSES.map((close, index) => (index === 29 ? close * 1.12 : close)))
    data.bars[10]!.timestamp = '2099-01-01'
    expect(severity(data)).toBe('warning')
  })

  it('tells a move that stays from one that is undone in a newest-first file too', () => {
    for (const [factors, expected] of [[[0.88], 'info'], [[1.12, 1], 'warning']] as const) {
      const data = jumped(...factors)
      expect(severity({ ...data, bars: [...data.bars].reverse() })).toBe(expected)
    }
  })

  it('compares with the next bar of the file, however many days later it is', () => {
    const withGap = (data: MarketDataSet) => ({ ...data, bars: data.bars.filter((_, index) => index < 16 || index > 20) })
    expect(severity(withGap(jumped(1.12, 1)))).toBe('warning')
    expect(severity(withGap(jumped(1.12)))).toBe('info')
  })

  it('measures the way back from the price less the dividend of that day', () => {
    // 100, a dividend of 10, a bad close at 80 and back to 90: undone, though 90 is not 100.
    const data = steadySeries(STEADY_CLOSES.map((close, index) => close * (index < 15 ? 1 : index === 15 ? 0.8 : 0.9)))
    const dividends = [{ exDate: data.bars[15]!.timestamp, amount: STEADY_CLOSES[14]! * 0.1 }]
    const [finding] = returnSpike.check({ ...data, dividends }, ctxWithProfile(0, 0.001))
    expect(finding).toMatchObject({ severity: 'warning', where: { date: data.bars[15]!.timestamp } })
  })

  it('takes the 20% from what the dividend leaves', () => {
    const data = jumped(0.79) // −21%, of which −12% is not the dividend
    expect(severity(data)).toBe('warning')
    const dividends = [{ exDate: data.bars[15]!.timestamp, amount: STEADY_CLOSES[14]! * 0.1 }]
    expect(severity({ ...data, dividends })).toBe('info')
  })

  it('lowers a move that stays on the day of a small registered split', () => {
    const data = jumped((20 / 21) * 0.91)
    expect(severity({ ...data, splits: [{ exDate: data.bars[15]!.timestamp, numerator: 21, denominator: 20 }] })).toBe('info')
  })

  it('says why in the explanation, and never goes above the configured severity', () => {
    const [stays] = runRules(jumped(0.88)).filter((finding) => finding.rule === 'RETURN_SPIKE')
    expect(stays).toMatchObject({ action: 'review' })
    expect(stays!.explanation).toContain('the next close did not undo most of it')
    for (const configured of ['critical', 'warning', 'info'] as const) {
      const direct = (data: MarketDataSet) => {
        const context = ctxWithProfile(0, 0.001)
        context.config.severity = configured
        return returnSpike.check(data, context)[0]!.severity
      }
      expect(direct(jumped(1.12, 1))).toBe(configured)
      expect(direct(jumped(0.88))).toBe('info')
      // A severity set in the config applies to every finding of the rule, as before.
      expect(severity(jumped(0.88), { rules: { RETURN_SPIKE: { severity: configured } } })).toBe(configured)
    }
  })
})
