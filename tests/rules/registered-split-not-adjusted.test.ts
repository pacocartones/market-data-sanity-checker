import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { Finding } from '../../src/report/types'
import { runRules } from '../../src/rules/engine'
import { marketDataSetSchema, type MarketDataSet, type Split } from '../../src/schema/market-data'

/**
 * SPLIT_NOT_ADJUSTED when a split IS registered near the jump: a registration
 * is not an adjustment, so the jump is compared with that split's own ratio and
 * with the change in adjustmentFactor.
 */

const JUMP_DATE = '2024-01-17'

interface SeriesOptions {
  /** close after the jump / close before it */
  jump: number
  splits?: Split[]
  /** adjustmentFactor [before the jump, from the jump on] */
  factors?: [number, number]
  /** amount of a dividend with its ex-date on JUMP_DATE; the close before it is 100 */
  dividend?: number
}

/** Twenty daily bars with small distinct moves and one level change on JUMP_DATE. */
function series({ jump, splits, factors, dividend }: SeriesOptions): MarketDataSet {
  const start = Date.UTC(2024, 0, 1)
  return {
    symbol: 'TEST',
    source: 'synthetic',
    currency: 'USD',
    bars: Array.from({ length: 20 }, (_, index) => {
      const timestamp = new Date(start + index * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
      const after = timestamp >= JUMP_DATE
      // No noise on the two bars of the jump, so `jump` is exact.
      const noise = index === 15 || index === 16 ? 1 : 1 + 0.004 * Math.sin(index * 1.7)
      const close = 100 * noise * (after ? jump : 1)
      return {
        timestamp,
        open: close,
        high: close * 1.001,
        low: close * 0.999,
        close,
        ...(factors ? { adjustmentFactor: after ? factors[1] : factors[0] } : {}),
      }
    }),
    ...(splits ? { splits } : {}),
    ...(dividend ? { dividends: [{ exDate: JUMP_DATE, amount: dividend }] } : {}),
  }
}

const split = (numerator: number, denominator = 1, exDate = JUMP_DATE): Split => ({ exDate, numerator, denominator })

const priceFindings = (data: MarketDataSet): Finding[] =>
  runRules(data).filter((finding) => ['SPLIT_NOT_ADJUSTED', 'RETURN_SPIKE'].includes(finding.rule))

const verdicts = (data: MarketDataSet): string[] =>
  priceFindings(data).map((finding) => `${finding.severity} ${finding.rule}`)

const splitFinding = (data: MarketDataSet): Finding => {
  const finding = priceFindings(data).find((candidate) => candidate.rule === 'SPLIT_NOT_ADJUSTED')
  expect(finding).toBeDefined()
  return finding!
}

async function loadFixture(name: string): Promise<MarketDataSet> {
  const raw = await readFile(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8')
  return marketDataSetSchema.parse(JSON.parse(raw))
}

describe('SPLIT_NOT_ADJUSTED — registered split, no adjustment factor', () => {
  it('warns on MOB.ST with its split registered, and says it may be a raw series', async () => {
    const finding = splitFinding(await loadFixture('mob-st-registered-split-not-adjusted.json'))
    expect(finding.severity).toBe('warning')
    expect(finding.action).toBe('flag')
    expect(finding.where).toEqual({ date: '2023-04-14' })
    expect(finding.explanation).toMatch(/2:1 split registered/)
    expect(finding.explanation).toMatch(/raw prices/)
    expect(finding.explanation).not.toMatch(/no split is registered/)
    expect(finding.evidence).toMatchObject({ registered_ratio: '2:1' })
  })

  it.each([
    ['4:1', split(4), 1 / 4],
    ['1.5:1', split(3, 2), 2 / 3],
    ['15:1, not in the common-ratio table', split(15), 1 / 15],
    ['1:10 (reverse)', split(1, 10), 10],
    ['1:15 (reverse), not in the common-ratio table', split(1, 15), 15],
  ])('warns once, without RETURN_SPIKE: %s', (_label, registered, jump) => {
    expect(verdicts(series({ jump, splits: [registered] }))).toEqual(['warning SPLIT_NOT_ADJUSTED'])
  })

  it('reads a decimal ratio from a CSV as the reverse split it is', () => {
    const finding = splitFinding(series({ jump: 3, splits: [split(0.333333)] }))
    expect(finding.evidence).toMatchObject({ registered_ratio: '1:3 (reverse)' })
  })

  it('stays silent when the prices are adjusted', () => {
    expect(verdicts(series({ jump: 1, splits: [split(2)] }))).toEqual([])
    expect(verdicts(series({ jump: 1, splits: [split(1, 8)] }))).toEqual([])
  })
})

describe('SPLIT_NOT_ADJUSTED — registered split, with adjustment factor', () => {
  it('is critical when the factor does not change with the price', async () => {
    const finding = splitFinding(await loadFixture('registered-split-missing-from-factor.json'))
    expect(finding.severity).toBe('critical')
    expect(finding.explanation).toMatch(/adjustmentFactor/)
    expect(finding.evidence).toMatchObject({ registered_ratio: '2:1', factor_change: 1 })
  })

  it('is critical when the factor only carries a dividend', () => {
    expect(verdicts(series({ jump: 0.5, splits: [split(2)], factors: [0.985, 1] }))).toEqual([
      'critical SPLIT_NOT_ADJUSTED',
    ])
  })

  it.each([
    ['2:1', split(2), 0.5, [0.5, 1]],
    ['15:1', split(15), 1 / 15, [1 / 15, 1]],
    ['1:10 reverse', split(1, 10), 10, [10, 1]],
    ['2:1 plus a dividend on the same day', split(2), 0.49, [0.495, 1]],
    ['2:1 with a later 3:1 in both factors', split(2), 0.5, [1 / 6, 1 / 3]],
  ] as Array<[string, Split, number, [number, number]]>)(
    'stays silent on a raw series whose factor carries the split: %s',
    (_label, registered, jump, factors) => {
      expect(verdicts(series({ jump, splits: [registered], factors }))).toEqual([])
    },
  )
})

describe('SPLIT_NOT_ADJUSTED — factor that carries the split, and a large real move on the same day', () => {
  it.each<[string, Split[], number, number]>([
    ['1:10 and −20%, the size of a 1:8', [split(1, 10)], 8, 10],
    ['1:4 and +25%, the size of a 1:5', [split(1, 4)], 5, 4],
    ['2:1 and −33%, the size of a 3:1', [split(2)], 1 / 3, 1 / 2],
    ['3:1 and 2:1 on one day and −17%, the size of a 7:1', [split(3), split(2)], 1 / 7, 1 / 6],
  ])('%s: no split finding', (_, splits, jump, factor) => {
    expect(verdicts(series({ jump, splits, factors: [factor, 1] }))).not.toContain('warning SPLIT_NOT_ADJUSTED')
    expect(verdicts(series({ jump, splits }))).toEqual(['warning SPLIT_NOT_ADJUSTED'])
  })
})

describe('SPLIT_NOT_ADJUSTED — a dividend on the split day', () => {
  // Worked by hand: 100 before; an $8 dividend and a 4:1 split leave (100 − 8) / 4 = 23, factor 0.23.
  it.each<[string, SeriesOptions]>([
    ['4:1 and 8%', { jump: 0.23, splits: [split(4)], factors: [0.23, 1], dividend: 8 }],
    ['4:1 and 8%, amount per new share', { jump: 0.23, splits: [split(4)], factors: [0.23, 1], dividend: 2 }],
    ['10:1 and 6%', { jump: 0.094, splits: [split(10)], factors: [0.094, 1], dividend: 6 }],
    ['2:1 and 20%, −60% in all', { jump: 0.4, splits: [split(2)], factors: [0.4, 1], dividend: 20 }],
    ['2:1 and a third, the size of a 3:1', { jump: 1 / 3, splits: [split(2)], factors: [1 / 3, 1], dividend: 100 / 3 }],
    ['1:10 reverse and 8%', { jump: 9.2, splits: [split(1, 10)], factors: [9.2, 1], dividend: 8 }],
    ['4:1 already in the prices, and 8%', { jump: 0.92, splits: [split(4)], factors: [0.92, 1], dividend: 8 }],
    ['4:1 already in the prices, and a half, the size of a 2:1', { jump: 0.5, splits: [split(4)], factors: [0.5, 1], dividend: 50 }],
  ])('stays silent when the factor carries both: %s', (_label, options) => {
    expect(verdicts(series(options))).toEqual([])
  })

  it('stays silent on the split when a real −10% falls on that day too', () => {
    const data = series({ jump: 0.207, splits: [split(4)], factors: [0.23, 1], dividend: 8 })
    expect(verdicts(data)).not.toContain('warning SPLIT_NOT_ADJUSTED')
  })

  it('is still critical when the factor carries only the dividend, and still warns with no factor', () => {
    const options = { jump: 0.23, splits: [split(4)], dividend: 8 }
    expect(verdicts(series({ ...options, factors: [0.92, 1] }))).toEqual(['critical SPLIT_NOT_ADJUSTED'])
    expect(verdicts(series({ ...options, factors: [1, 1] }))).toEqual(['critical SPLIT_NOT_ADJUSTED'])
    expect(verdicts(series(options))).toEqual(['warning SPLIT_NOT_ADJUSTED'])
  })

  // A 4:5 raises the price ×1.25 and a 20% dividend lowers it ×0.8: together the factor does not change.
  it.each<[string, Split, number]>([
    ['4:5 and 15%', split(4, 5), 15],
    ['4:5 and 20%', split(4, 5), 20],
    ['2:3 and 33%', split(2, 3), 33],
    ['1:2 and 50%', split(1, 2), 50],
  ])('is still critical on an unadjusted reverse split with a dividend days away: %s', (_label, registered, amount) => {
    for (const exDate of ['2024-01-14', '2024-01-16', '2024-01-18', '2024-01-20']) {
      const data = series({ jump: registered.denominator / registered.numerator, splits: [registered], factors: [1, 1] })
      const bars = data.bars.map((bar) => {
        if (bar.timestamp < exDate) return bar
        const kept = 1 - amount / 100
        return { ...bar, open: bar.open * kept, high: bar.high * kept, low: bar.low * kept, close: bar.close * kept }
      })
      const dividends = [{ exDate, amount: bars.find((bar) => bar.timestamp === exDate)!.close / (1 - amount / 100) * (amount / 100) }]
      const adjusted = bars.map((bar) => (bar.timestamp < exDate ? { ...bar, adjustmentFactor: 1 - amount / 100 } : bar))
      for (const candidate of [bars, adjusted]) {
        expect(verdicts({ ...data, bars: candidate, dividends })).toContain('critical SPLIT_NOT_ADJUSTED')
      }
    }
  })

  it('DIV_NOT_ADJUSTED does not judge a dividend through the factor of a reverse split', () => {
    const rules = (factor: number) =>
      runRules(series({ jump: 9.2, splits: [split(1, 10)], factors: [factor, 1], dividend: 8 })).map(({ rule }) => rule)
    expect(rules(9.2)).not.toContain('DIV_NOT_ADJUSTED')
    expect(rules(1)).toContain('DIV_NOT_ADJUSTED')
  })

  it('DIV_NOT_ADJUSTED still fires on a factor well above 1 with no reverse split to explain it', () => {
    const findings = runRules(series({ jump: 0.98, factors: [10, 10], dividend: 2 }))
    expect(findings.map(({ rule }) => rule)).toContain('DIV_NOT_ADJUSTED')
  })

  it('accepts null splits and dividends from a direct call', () => {
    const data = { ...series({ jump: 1 }), splits: null, dividends: null } as unknown as MarketDataSet
    expect(verdicts(data)).toEqual([])
  })
})

describe('SPLIT_NOT_ADJUSTED — dates and several splits', () => {
  it('a newest-first series gives the ratio of the jump in date order, in one rule only', () => {
    for (const [jump, ratio] of [[0.5, '2:1'], [1 / 3, '3:1']] as const) {
      const data = series({ jump, splits: [split(4)] })
      const findings = priceFindings({ ...data, bars: [...data.bars].reverse() })
      expect(findings.map((finding) => finding.rule)).toEqual(['SPLIT_NOT_ADJUSTED'])
      expect(findings[0]!.evidence).toMatchObject({ hypothesized_ratio: ratio, registered_ratio: '4:1' })
    }
  })

  it('raw series with the split registered up to three days away: warning; farther: critical, as before', () => {
    for (const exDate of ['2024-01-14', '2024-01-18', '2024-01-20']) {
      expect(verdicts(series({ jump: 0.5, splits: [split(2, 1, exDate)] }))).toEqual(['warning SPLIT_NOT_ADJUSTED'])
    }
    const far = splitFinding(series({ jump: 0.5, splits: [split(2, 1, '2024-01-21')] }))
    expect(far.severity).toBe('critical')
    expect(far.explanation).toMatch(/no split is registered near this date/)
  })

  it('two splits in the window: the jump is matched with the one that explains it', () => {
    const splits = [split(3, 1, '2024-01-15'), split(2)]
    expect(verdicts(series({ jump: 0.5, splits, factors: [0.5, 1] }))).toEqual([])
    expect(splitFinding(series({ jump: 0.5, splits })).evidence).toMatchObject({ registered_ratio: '2:1' })
  })

  it('two splits on one day act together (a 1:100 reverse followed by a 100:1 moves nothing)', () => {
    const combined = [split(3), split(2)]
    expect(verdicts(series({ jump: 1 / 6, splits: combined, factors: [1 / 6, 1] }))).toEqual([])
    expect(splitFinding(series({ jump: 1 / 6, splits: combined })).evidence).toMatchObject({ registered_ratio: '6:1' })
    expect(verdicts(series({ jump: 1, splits: [split(1, 100), split(100)] }))).toEqual([])
  })

  it('a newest-first raw series is read in date order', () => {
    const raw = series({ jump: 0.5, splits: [split(2)], factors: [0.5, 1] })
    expect(verdicts({ ...raw, bars: [...raw.bars].reverse() })).toEqual([])
    const unknown = series({ jump: 0.5, splits: [split(2)] })
    const finding = splitFinding({ ...unknown, bars: [...unknown.bars].reverse() })
    expect(finding.severity).toBe('warning')
    expect(finding.where).toEqual({ date: JUMP_DATE })
    expect(finding.evidence).toMatchObject({ return: -0.5, registered_ratio: '2:1' })
  })
})

describe('SPLIT_NOT_ADJUSTED — the jump is not the registered ratio', () => {
  it('warns when the jump has the shape of another split', async () => {
    const finding = splitFinding(await loadFixture('registered-split-ratio-mismatch.json'))
    expect(finding.severity).toBe('warning')
    expect(finding.explanation).toMatch(/registered near this date is 4:1/)
    expect(finding.evidence).toMatchObject({ hypothesized_ratio: '2:1', registered_ratio: '4:1' })
  })

  it('a split and a real fall on one day stay a RETURN_SPIKE that names the split', () => {
    // 2:1 and −20% on the same session: −60%.
    const findings = priceFindings(series({ jump: 0.4, splits: [split(2)] }))
    expect(findings.map((finding) => finding.rule)).toEqual(['RETURN_SPIKE'])
    expect(findings[0]!.explanation).toMatch(/a 2:1 split is registered near this date/)
    expect(findings[0]!.explanation).not.toMatch(/no corporate action registered/)
  })

  it('a split below 5:4 never excuses or claims an ordinary move', () => {
    // 21:20 implies −4.8%, which is also an ordinary daily move in an adjusted series.
    expect(verdicts(series({ jump: 20 / 21, splits: [split(21, 20)] }))).not.toContain('warning SPLIT_NOT_ADJUSTED')
    expect(verdicts(series({ jump: 0.5, splits: [split(21, 20)] }))).toEqual(['warning SPLIT_NOT_ADJUSTED'])
  })
})
