import { describe, expect, it } from 'vitest'
import type { Bar, Dividend, MarketDataSet } from '../../src/schema/market-data'
import type { CompareContext } from '../../src/compare/types'
import type { Finding } from '../../src/report/types'
import { currencyMismatch } from '../../src/compare/rules/currency-mismatch'
import { currenciesDiffer, normaliseCurrency } from '../../src/compare/currency'
import { buildCompareContext, runCompareRules } from '../../src/compare/engine'
import { compareDatasets } from '../../src/compare/comparator'
import { renderCompareMarkdown } from '../../src/report/markdown'
import { renderCompareHtml } from '../../src/report/html/compare'
import { parseYahooChart } from '../../src/connectors/yahoo'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

/**
 * CURRENCY_MISMATCH. Every dataset here is SYNTHETIC, built in this file. The GBX/GBP
 * closes reuse the two numbers of the NWG.L report (480.5 pence from one feed, 4.803 pounds
 * from the other, GnuCash user list, March 2025); no provider data is fetched or stored.
 * The real-case fixture of the rule contract is deferred by the maintainer (see the pull
 * request that added the rule).
 */

function bars(closes: number[], start = '2026-10-01'): Bar[] {
  let cursor = Date.parse(start)
  return closes.map((close) => {
    const timestamp = new Date(cursor).toISOString().slice(0, 10)
    cursor += 24 * 60 * 60 * 1000
    return { timestamp, open: close, high: close, low: close, close, volume: 1_000_000 }
  })
}

/** 15 closes around the synthetic NWG.L pence level (480.5 on the first date). */
const PENCE = Array.from({ length: 15 }, (_, i) => 480.5 + i * 0.7)
const scaled = (closes: number[], k: number) => closes.map((close) => close * k)

function dataset(source: string, closes: number[], currency?: string, extra: Partial<MarketDataSet> = {}): MarketDataSet {
  return { symbol: 'NWG.L', source, bars: bars(closes), ...(currency === undefined ? {} : { currency }), ...extra }
}

function ctxFor(a: MarketDataSet, b: MarketDataSet, params: Record<string, number> = {}): CompareContext {
  return {
    config: { severity: currencyMismatch.meta.severity, params: { ...currencyMismatch.meta.defaultParams, ...params } },
    ...buildCompareContext(a, b),
  }
}

function check(a: MarketDataSet, b: MarketDataSet, params: Record<string, number> = {}): Finding[] {
  return currencyMismatch.check(a, b, ctxFor(a, b, params))
}

function only(a: MarketDataSet, b: MarketDataSet, params: Record<string, number> = {}): Finding {
  const findings = check(a, b, params)
  expect(findings).toHaveLength(1)
  expect(findings[0]!.where).toBeUndefined()
  expect(findings[0]!.action).toBe(findings[0]!.severity === 'info' ? 'review' : 'flag')
  return findings[0]!
}

const rulesOf = (findings: Finding[]) => findings.map((finding) => finding.rule)

describe('CURRENCY_MISMATCH (synthetic data)', () => {
  describe('different currencies', () => {
    it('warns on USD vs EUR, with the labels as evidence and no ratio', () => {
      const finding = only(dataset('feed-a', PENCE, 'USD'), dataset('feed-b', PENCE, 'EUR'))
      expect(finding).toMatchObject({ rule: 'CURRENCY_MISMATCH', severity: 'warning', dimension: 'consistency' })
      expect(finding.evidence).toEqual({ reason: 'different_currency', currency_a: 'USD', currency_b: 'EUR' })
      expect(finding.explanation).toContain('feed-a labels NWG.L in USD and feed-b in EUR')
    })

    it('warns on USD vs GBX with identical numbers (100/100 before this rule)', () => {
      const finding = only(dataset('feed-a', PENCE, 'USD'), dataset('feed-b', PENCE, 'GBX'))
      expect(finding.severity).toBe('warning')
      expect(finding.evidence?.reason).toBe('different_currency')
    })

    it('a GBX/ZAR pair is not a known sub-unit pair: different_currency', () => {
      expect(only(dataset('feed-a', PENCE, 'GBX'), dataset('feed-b', scaled(PENCE, 0.01), 'ZAR')).evidence?.reason).toBe(
        'different_currency',
      )
    })
  })

  describe('one side has no currency (info)', () => {
    it('b unlabelled: currency_missing_b with the observed close ratio', () => {
      // Closes 100x apart: equal closes with one label missing report nothing (see the residualTolerance block).
      const finding = only(dataset('yahoo', PENCE, 'GBp'), dataset('alpha-vantage', scaled(PENCE, 0.01)))
      expect(finding.severity).toBe('info')
      expect(finding.evidence).toEqual({
        reason: 'currency_missing_b',
        currency_a: 'GBp',
        currency_b: null,
        observed_ratio: 100,
        shared_dates: 15,
      })
      expect(finding.explanation).toContain('alpha-vantage carries no currency')
    })

    it('a unlabelled: currency_missing_a, ratio close_a / close_b', () => {
      const finding = only(dataset('alpha-vantage', PENCE), dataset('yahoo', scaled(PENCE, 0.01), 'GBP'))
      expect(finding.severity).toBe('info')
      expect(finding.evidence).toMatchObject({ reason: 'currency_missing_a', currency_a: null, currency_b: 'GBP', observed_ratio: 100 })
    })

    it('an empty string counts as no currency', () => {
      expect(only(dataset('feed-a', PENCE, 'GBX'), dataset('feed-b', scaled(PENCE, 0.01), '')).evidence?.reason).toBe('currency_missing_b')
      expect(check(dataset('feed-a', PENCE, 'GBX'), dataset('feed-b', PENCE, ''))).toEqual([])
    })

    it('the price rules keep running: a 100× gap with one side unlabelled still gives CLOSE_DIVERGENCE', () => {
      const findings = runCompareRules(dataset('alpha-vantage', PENCE), dataset('yahoo', scaled(PENCE, 0.01), 'GBP'))
      expect(rulesOf(findings)).toEqual(expect.arrayContaining(['CLOSE_DIVERGENCE', 'PRICE_DATE_MISMATCH', 'CURRENCY_MISMATCH']))
      expect(findings.find((finding) => finding.rule === 'CURRENCY_MISMATCH')!.evidence?.observed_ratio).toBe(100)
    })
  })

  describe('one side has no currency, closes that already agree (residualTolerance, default 0.005)', () => {
    // b's closes are a's divided by (1 - gap), so |a - b| / max(a, b) is exactly `gap` on every date.
    const apart = (gap: number) => scaled(PENCE, 1 / (1 - gap))
    const labelled = (closes: number[]) => dataset('feed-a', closes, 'GBX')
    const unlabelled = (closes: number[]) => dataset('feed-b', closes)
    const bothOrders = (a: MarketDataSet, b: MarketDataSet) => [check(a, b), check(b, a)]

    it('equal closes: nothing, in both orders', () => {
      expect(bothOrders(labelled(PENCE), unlabelled(PENCE))).toEqual([[], []])
    })

    it('0.4% apart (within residualTolerance): nothing, in both orders', () => {
      expect(bothOrders(labelled(PENCE), unlabelled(apart(0.004)))).toEqual([[], []])
    })

    it('0.6% apart: the same info as before, byte for byte, in both orders', () => {
      const a = labelled(PENCE)
      const b = unlabelled(apart(0.006))
      const text = (labelledSource: string, unlabelledSource: string, ratioText: string) =>
        `${labelledSource} labels NWG.L in GBX, but ${unlabelledSource} carries no currency; across 15 shared dates ` +
        `the median close ratio ${ratioText}. Nothing proves the two series are in the same unit: Alpha Vantage, ` +
        `for example, returns no currency, and London symbols read through it have been assumed to be GBP while the ` +
        `prices were in pence. Label ${unlabelledSource} before comparing prices.`
      expect(check(a, b)).toEqual([{
        rule: 'CURRENCY_MISMATCH',
        severity: 'info',
        action: 'review',
        dimension: 'consistency',
        explanation: text('feed-a', 'feed-b', 'feed-a/feed-b is 0.994'),
        evidence: { reason: 'currency_missing_b', currency_a: 'GBX', currency_b: null, observed_ratio: 0.994, shared_dates: 15 },
      }])
      expect(check(b, a)).toEqual([{
        rule: 'CURRENCY_MISMATCH',
        severity: 'info',
        action: 'review',
        dimension: 'consistency',
        explanation: text('feed-a', 'feed-b', 'feed-b/feed-a is 1.006'),
        evidence: { reason: 'currency_missing_a', currency_a: null, currency_b: 'GBX', observed_ratio: 1.006, shared_dates: 15 },
      }])
    })

    it('a 100x gap: the info, with the ratio, in both orders', () => {
      const [forward, backward] = bothOrders(labelled(PENCE), unlabelled(scaled(PENCE, 0.01)))
      expect(forward).toHaveLength(1)
      expect(forward![0]).toMatchObject({ severity: 'info', evidence: { reason: 'currency_missing_b', observed_ratio: 100 } })
      expect(backward).toHaveLength(1)
      expect(backward![0]).toMatchObject({ severity: 'info', evidence: { reason: 'currency_missing_a', observed_ratio: 0.01 } })
    })

    it('too few dates (4 equal closes, minSharedDates 5): the info with no ratio, in both orders', () => {
      const four = PENCE.slice(0, 4)
      const [forward, backward] = bothOrders(labelled(four), unlabelled(four))
      expect(forward).toEqual([expect.objectContaining({
        severity: 'info',
        evidence: { reason: 'currency_missing_b', currency_a: 'GBX', currency_b: null, observed_ratio: null },
      })])
      expect(backward).toEqual([expect.objectContaining({
        severity: 'info',
        evidence: { reason: 'currency_missing_a', currency_a: null, currency_b: 'GBX', observed_ratio: null },
      })])
    })

    it('honours a configured residualTolerance', () => {
      expect(check(labelled(PENCE), unlabelled(apart(0.006)), { residualTolerance: 0.01 })).toEqual([])
      expect(check(labelled(PENCE), unlabelled(apart(0.004)), { residualTolerance: 0.001 })).toHaveLength(1)
    })

    it('the price rules keep running: 0.4% apart reports nothing here, 0.6% apart gives CLOSE_DIVERGENCE next to the info', () => {
      expect(runCompareRules(labelled(PENCE), unlabelled(PENCE))).toEqual([])
      const wider = runCompareRules(labelled(PENCE), unlabelled(apart(0.006)))
      expect(rulesOf(wider)).toEqual(expect.arrayContaining(['CLOSE_DIVERGENCE', 'CURRENCY_MISMATCH']))
    })

    it('an invalid label against equal closes is unchanged: still the currency_invalid info', () => {
      const finding = only(dataset('feed-a', PENCE, 'usd'), dataset('feed-b', PENCE))
      expect(finding.evidence).toMatchObject({ reason: 'currency_invalid_a', observed_ratio: 1 })
    })
  })

  describe('no finding', () => {
    it('neither side labelled', () => {
      expect(check(dataset('feed-a', PENCE), dataset('feed-b', scaled(PENCE, 0.01)))).toEqual([])
    })

    it('same currency', () => {
      expect(check(dataset('feed-a', PENCE, 'GBX'), dataset('feed-b', scaled(PENCE, 1.5), 'GBX'))).toEqual([])
    })

    it('a vendor spelling and its schema form are the same currency (GBp = GBX, ZAc = ZAC)', () => {
      expect(check(dataset('feed-a', PENCE, 'GBp'), dataset('feed-b', PENCE, 'GBX'))).toEqual([])
      expect(check(dataset('feed-a', PENCE, 'ZAC'), dataset('feed-b', PENCE, 'ZAc'))).toEqual([])
    })
  })

  describe('known sub-unit pairs, factor 100', () => {
    const PAIRS = [
      ['GBX', 'GBP'],
      ['GBp', 'GBP'],
      ['ZAC', 'ZAR'],
      ['ZAc', 'ZAR'],
      ['ILA', 'ILS'],
    ] as const

    it.each(PAIRS)('%s vs %s, closes scaled as the labels say: info sub_unit_pair', (subUnit, major) => {
      const finding = only(dataset('feed-b', PENCE, subUnit), dataset('feed-c', scaled(PENCE, 0.01), major))
      expect(finding.severity).toBe('info')
      expect(finding.evidence).toEqual({
        reason: 'sub_unit_pair',
        currency_a: subUnit,
        currency_b: major,
        expected_factor: 100,
        observed_ratio: 100,
        shared_dates: 15,
      })
      expect(finding.explanation).toContain('Divide feed-b by 100 before comparing')
      expect(finding.explanation).not.toContain('agree')
    })

    it.each(PAIRS)('%s vs %s, major side first: same verdict, ratio 0.01', (subUnit, major) => {
      const finding = only(dataset('feed-c', scaled(PENCE, 0.01), major), dataset('feed-b', PENCE, subUnit))
      expect(finding.severity).toBe('info')
      expect(finding.evidence).toMatchObject({ reason: 'sub_unit_pair', observed_ratio: 0.01 })
    })

    it.each(PAIRS)('%s vs %s, identical numbers (one label wrong): warning sub_unit_label_conflict', (subUnit, major) => {
      const finding = only(dataset('feed-b', PENCE, subUnit), dataset('feed-c', PENCE, major))
      expect(finding.severity).toBe('warning')
      expect(finding.evidence).toMatchObject({ reason: 'sub_unit_label_conflict', expected_factor: 100, observed_ratio: 1 })
    })

    it.each(PAIRS)('%s vs %s, scaled 100× the wrong way: warning sub_unit_label_conflict', (subUnit, major) => {
      const finding = only(dataset('feed-b', PENCE, subUnit), dataset('feed-c', scaled(PENCE, 100), major))
      expect(finding.severity).toBe('warning')
      expect(finding.evidence).toMatchObject({ reason: 'sub_unit_label_conflict', observed_ratio: 0.01 })
    })

    it('the NWG.L numbers (480.5 pence vs 4.803 pounds) are within the factor', () => {
      const finding = only(dataset('alpha-vantage', [480.5, 480.5, 480.5, 480.5, 480.5], 'GBX'), dataset('yahoo', [4.803, 4.803, 4.803, 4.803, 4.803], 'GBP'))
      expect(finding.severity).toBe('info')
      expect(finding.evidence).toMatchObject({ reason: 'sub_unit_pair', observed_ratio: 100.0416, shared_dates: 5 })
    })
  })

  describe('scaleTolerance boundary (default 0.2: 80× to 120×)', () => {
    // b in GBP; a in GBX with closes k × 100 × b, so the rescaled ratio GBX ÷ (GBP × 100) is k.
    const at = (k: number, params: Record<string, number> = {}) =>
      only(dataset('feed-a', scaled(PENCE, 100 * k), 'GBX'), dataset('feed-b', PENCE, 'GBP'), params)

    // Inside scaleTolerance, a rescaled ratio this far from 1 is a residual gap above residualTolerance.
    it.each([
      [1.19, 'sub_unit_residual'],
      [1.21, 'sub_unit_label_conflict'],
      [0.81, 'sub_unit_residual'],
      [0.79, 'sub_unit_label_conflict'],
    ])('rescaled ratio %f gives %s', (k, reason) => {
      expect(at(k).severity).toBe('warning')
      expect(at(k).evidence?.reason).toBe(reason)
    })

    it('80× and 120× are inside, 79× and 121× outside', () => {
      expect(at(0.8).evidence?.reason).toBe('sub_unit_residual')
      expect(at(1.2).evidence?.reason).toBe('sub_unit_residual')
      expect(at(0.79).evidence?.reason).toBe('sub_unit_label_conflict')
      expect(at(1.21).evidence?.reason).toBe('sub_unit_label_conflict')
    })

    it('honours a configured scaleTolerance', () => {
      expect(at(1.1).evidence?.reason).toBe('sub_unit_residual')
      expect(at(1.1, { scaleTolerance: 0.05 }).evidence?.reason).toBe('sub_unit_label_conflict')
    })
  })

  describe('gap left after rescaling a sub-unit pair (residualTolerance, default 0.005)', () => {
    const SUB_UNIT_PAIRS = [
      ['GBX', 'GBP'],
      ['ZAC', 'ZAR'],
      ['ILA', 'ILS'],
    ] as const
    /** Major-unit closes around 4.80, so two-decimal rounding stays well below 0.5%. */
    const MAJOR = scaled(PENCE, 0.01)
    /** Sub-unit closes: k(i) × 100 × the major close on date i. */
    const subUnitCloses = (k: (i: number) => number, major: number[] = MAJOR) => major.map((close, i) => close * 100 * k(i))
    const constant = (k: number) => () => k

    // Each case runs for the three pairs and both argument orders: sub-unit side first, then major side first.
    const cases = SUB_UNIT_PAIRS.flatMap(([subUnit, major]) => [
      { subUnit, major, subFirst: true },
      { subUnit, major, subFirst: false },
    ])
    const run = (
      { subUnit, major, subFirst }: (typeof cases)[number],
      subCloses: number[],
      majorCloses: number[] = MAJOR,
      params: Record<string, number> = {},
      severity?: 'critical' | 'warning' | 'info',
    ): Finding => {
      const sub = dataset('feed-sub', subCloses, subUnit)
      const maj = dataset('feed-major', majorCloses, major)
      const [a, b] = subFirst ? [sub, maj] : [maj, sub]
      const context = ctxFor(a, b, params)
      if (severity !== undefined) context.config.severity = severity
      const findings = currencyMismatch.check(a, b, context)
      expect(findings).toHaveLength(1)
      return findings[0]!
    }
    const label = (c: (typeof cases)[number]) => `${c.subUnit}/${c.major}, ${c.subFirst ? 'sub-unit' : 'major'} side first`

    describe.each(cases.map((c) => [label(c), c] as const))('%s', (_name, pair) => {
      it('residual 0: info sub_unit_pair, evidence as before, explanation says the gap is within residualTolerance', () => {
        const finding = run(pair, subUnitCloses(constant(1)))
        expect(finding.severity).toBe('info')
        expect(finding.action).toBe('review')
        expect(finding.evidence).toEqual({
          reason: 'sub_unit_pair',
          currency_a: pair.subFirst ? pair.subUnit : pair.major,
          currency_b: pair.subFirst ? pair.major : pair.subUnit,
          expected_factor: 100,
          observed_ratio: pair.subFirst ? 100 : 0.01,
          shared_dates: 15,
        })
        expect(finding.explanation).toContain('Divide feed-sub by 100 before comparing')
        expect(finding.explanation).toContain('the median gap between the closes is within residualTolerance 0.005')
        expect(finding.explanation).toContain('single dates are not compared')
      })

      it('just below 0.5% (0.49%): info sub_unit_pair', () => {
        const finding = run(pair, subUnitCloses(constant(1 / (1 - 0.0049))))
        expect(finding).toMatchObject({ severity: 'info', evidence: { reason: 'sub_unit_pair' } })
        expect(finding.evidence).not.toHaveProperty('median_residual_pct')
      })

      it('just above 0.5% (0.51%): warning sub_unit_residual with the median residual in percent', () => {
        const finding = run(pair, subUnitCloses(constant(1 / (1 - 0.0051))))
        expect(finding).toMatchObject({ severity: 'warning', action: 'flag' })
        expect(finding.evidence).toEqual({
          reason: 'sub_unit_residual',
          currency_a: pair.subFirst ? pair.subUnit : pair.major,
          currency_b: pair.subFirst ? pair.major : pair.subUnit,
          expected_factor: 100,
          observed_ratio: expect.any(Number),
          shared_dates: 15,
          median_residual_pct: 0.51,
        })
        expect(finding.explanation).toContain('The labels match the ×100 factor')
        expect(finding.explanation).toContain('after dividing feed-sub by 100 the closes still differ by a median of 0.51%')
      })

      it('median ratio exactly the factor, dates alternating 2% above and below it: reported', () => {
        // 14 dates, 7 at ×1.02 and 7 at ÷1.02: the median log ratio is the factor's, every date is ~2% off.
        const major = MAJOR.slice(0, 14)
        const finding = run(pair, subUnitCloses((i) => (i % 2 === 0 ? 1.02 : 1 / 1.02), major), major)
        expect(finding.evidence?.observed_ratio).toBe(pair.subFirst ? 100 : 0.01)
        expect(finding.evidence).toMatchObject({ reason: 'sub_unit_residual', shared_dates: 14 })
        expect(finding.evidence?.median_residual_pct).toBeCloseTo(1.961, 3)
      })

      it('about 17% (inside scaleTolerance): warning sub_unit_residual', () => {
        const finding = run(pair, subUnitCloses(constant(1.2)))
        expect(finding.severity).toBe('warning')
        expect(finding.evidence).toMatchObject({ reason: 'sub_unit_residual', median_residual_pct: 16.667 })
      })

      it('outside scaleTolerance: still sub_unit_label_conflict, with no residual', () => {
        const finding = run(pair, subUnitCloses(constant(1.3)))
        expect(finding.evidence?.reason).toBe('sub_unit_label_conflict')
        expect(finding.evidence).not.toHaveProperty('median_residual_pct')
      })

      it('honours a configured residualTolerance', () => {
        const closes = subUnitCloses(constant(1.02))
        expect(run(pair, closes).evidence?.reason).toBe('sub_unit_residual')
        expect(run(pair, closes, MAJOR, { residualTolerance: 0.03 })).toMatchObject({
          severity: 'info',
          evidence: { reason: 'sub_unit_pair' },
        })
        expect(run(pair, closes, MAJOR, { residualTolerance: 0.03 }).explanation).toContain('within residualTolerance 0.03')
      })

      it('a close of zero, or a missing one, is skipped on both the ratio and the residual', () => {
        // Dates 0-2: a zero, NaN and negative close on the sub-unit side, a 50% gap if they counted.
        const sub = subUnitCloses(constant(1)).map((close, i) => [0, Number.NaN, -1][i] ?? close)
        const finding = run(pair, sub)
        expect(finding).toMatchObject({ severity: 'info', evidence: { reason: 'sub_unit_pair', shared_dates: 12 } })
        // A date missing on one side is not shared at all.
        const shortMajor = MAJOR.slice(0, 10)
        expect(run(pair, subUnitCloses(constant(1)), shortMajor).evidence).toMatchObject({ reason: 'sub_unit_pair', shared_dates: 10 })
      })

      it('extreme closes: the residual stays finite', () => {
        for (const level of [1e-300, 1e300]) {
          const major = MAJOR.map((close) => close * level)
          const inTolerance = run(pair, subUnitCloses(constant(1), major), major)
          expect(inTolerance.evidence?.reason).toBe('sub_unit_pair')
          const off = run(pair, subUnitCloses(constant(1.1), major), major)
          expect(off.evidence?.reason).toBe('sub_unit_residual')
          expect(off.evidence?.median_residual_pct).toBeCloseTo(9.091, 3)
        }
        // Sub-unit closes near the largest double and the smallest subnormal.
        const huge = run(pair, MAJOR.map(() => Number.MAX_VALUE), MAJOR.map(() => Number.MAX_VALUE / 100 / 1.1))
        expect(huge.evidence?.median_residual_pct).toBeCloseTo(9.091, 3)
        const tiny = run(pair, MAJOR.map(() => Number.MIN_VALUE * 100), MAJOR.map(() => Number.MIN_VALUE))
        expect(Number.isFinite(tiny.evidence?.median_residual_pct ?? 0)).toBe(true)
      })

      it('a severity override applies to the residual finding, not to the info', () => {
        expect(run(pair, subUnitCloses(constant(1.02)), MAJOR, {}, 'critical')).toMatchObject({
          severity: 'critical',
          action: 'block',
          evidence: { reason: 'sub_unit_residual' },
        })
        expect(run(pair, subUnitCloses(constant(1)), MAJOR, {}, 'critical').severity).toBe('info')
      })
    })

    it('the same verdict and residual whichever side is a', () => {
      for (const k of [1, 1.004, 1.006, 1.2, 0.85]) {
        const sub = dataset('feed-sub', subUnitCloses(constant(k)), 'GBX')
        const maj = dataset('feed-major', MAJOR, 'GBP')
        const forward = only(sub, maj)
        const backward = only(maj, sub)
        expect(backward.severity).toBe(forward.severity)
        expect(backward.evidence?.reason).toBe(forward.evidence?.reason)
        expect(backward.evidence?.median_residual_pct).toBe(forward.evidence?.median_residual_pct)
      }
    })

    it('the price rules still stand down: one CURRENCY_MISMATCH warning, no CLOSE_DIVERGENCE', () => {
      const findings = runCompareRules(dataset('feed-sub', subUnitCloses(constant(1.05)), 'GBX'), dataset('feed-major', MAJOR, 'GBP'))
      expect(rulesOf(findings)).toEqual(['CURRENCY_MISMATCH'])
      expect(findings[0]).toMatchObject({ severity: 'warning', evidence: { reason: 'sub_unit_residual' } })
    })

    describe('a direct caller whose params predate residualTolerance (only scaleTolerance and minSharedDates)', () => {
      const legacyParams = { scaleTolerance: 0.2, minSharedDates: 5 }
      const runWith = (subCloses: number[], params: Record<string, number> | undefined): Finding[] => {
        const sub = dataset('feed-sub', subCloses, 'GBX')
        const maj = dataset('feed-major', MAJOR, 'GBP')
        const context = ctxFor(sub, maj)
        if (params !== undefined) context.config.params = params
        return currencyMismatch.check(sub, maj, context)
      }

      it('(a) a residual above 0.5%: the same sub_unit_residual finding as with the default params', () => {
        const closes = subUnitCloses(constant(1.02))
        const legacy = runWith(closes, legacyParams)
        expect(legacy).toEqual(runWith(closes, undefined))
        expect(legacy).toHaveLength(1)
        expect(legacy[0]!.evidence?.reason).toBe('sub_unit_residual')
        expect(legacy[0]!.explanation).not.toContain('undefined')
      })

      it('(b) a residual within 0.5%: the same finding as with the default params', () => {
        const closes = subUnitCloses(constant(1.002))
        const legacy = runWith(closes, legacyParams)
        expect(legacy).toEqual(runWith(closes, undefined))
        expect(legacy).toHaveLength(1)
        expect(legacy[0]!.evidence?.reason).toBe('sub_unit_pair')
        expect(legacy[0]!.explanation).not.toContain('undefined')
      })
    })
  })

  describe('too few shared dates (minSharedDates 5)', () => {
    const four = PENCE.slice(0, 4)

    it('a sub-unit pair with 4 shared dates: warning sub_unit_pair, ratio null', () => {
      const finding = only(dataset('feed-a', four, 'GBX'), dataset('feed-b', scaled(four, 0.01), 'GBP'))
      expect(finding.severity).toBe('warning')
      expect(finding.evidence).toEqual({
        reason: 'sub_unit_pair',
        currency_a: 'GBX',
        currency_b: 'GBP',
        expected_factor: 100,
        observed_ratio: null,
      })
      expect(finding.explanation).toContain('only 4 shared date(s)')
    })

    it('5 shared dates are enough to measure the ratio', () => {
      const five = PENCE.slice(0, 5)
      expect(only(dataset('feed-a', five, 'GBX'), dataset('feed-b', scaled(five, 0.01), 'GBP')).severity).toBe('info')
    })

    it.each([
      ['GBX', 'GBP'],
      ['ZAC', 'ZAR'],
      ['ILA', 'ILS'],
    ])('%s/%s with zero shared dates: info sub_unit_pair (both orders), next to the INSUFFICIENT_OVERLAP critical', (subUnit, major) => {
      const sub = dataset('feed-a', PENCE, subUnit)
      const maj: MarketDataSet = { ...dataset('feed-b', scaled(PENCE, 0.01), major), bars: bars(scaled(PENCE, 0.01), '2025-01-01') }
      for (const [a, b] of [[sub, maj], [maj, sub]] as const) {
        const finding = only(a, b)
        expect(finding.severity).toBe('info')
        expect(finding.evidence).toMatchObject({ reason: 'sub_unit_pair', observed_ratio: null })
        const findings = runCompareRules(a, b)
        expect(findings.map((f) => [f.rule, f.severity]).sort()).toEqual([
          ['CURRENCY_MISMATCH', 'info'],
          ['INSUFFICIENT_OVERLAP', 'critical'],
        ])
      }
    })

    it('a sub-unit pair with 4 shared dates keeps the warning in both orders', () => {
      for (const [subUnit, major] of [['GBX', 'GBP'], ['ZAC', 'ZAR'], ['ILA', 'ILS']]) {
        const sub = dataset('feed-a', four, subUnit)
        const maj = dataset('feed-b', scaled(four, 0.01), major)
        expect(only(sub, maj)).toMatchObject({ severity: 'warning', evidence: { reason: 'sub_unit_pair', observed_ratio: null } })
        expect(only(maj, sub)).toMatchObject({ severity: 'warning', evidence: { reason: 'sub_unit_pair', observed_ratio: null } })
      }
    })

    it('one usable shared date (the others have no positive close) keeps the warning', () => {
      const closes = [480.5, 0, 0, 0, 0, 0]
      const finding = only(dataset('feed-a', closes, 'GBX'), dataset('feed-b', scaled(closes, 0.01), 'GBP'))
      expect(finding).toMatchObject({ severity: 'warning', evidence: { reason: 'sub_unit_pair', observed_ratio: null } })
    })

    it('no shared date at all: the text says the two series share no date, severity and evidence unchanged', () => {
      const sub = dataset('feed-a', PENCE, 'GBX')
      const maj: MarketDataSet = { ...dataset('feed-b', scaled(PENCE, 0.01), 'GBP'), bars: bars(scaled(PENCE, 0.01), '2025-01-01') }
      for (const [a, b] of [[sub, maj], [maj, sub]] as const) {
        const finding = only(a, b)
        expect(finding.severity).toBe('info')
        expect(finding.evidence).toEqual({
          reason: 'sub_unit_pair',
          currency_a: a.currency,
          currency_b: b.currency,
          expected_factor: 100,
          observed_ratio: null,
        })
        expect(finding.explanation).toBe(
          `${a.source} labels NWG.L in ${a.currency} and ${b.source} in ${b.currency}, a known sub-unit pair ` +
            '(1 GBP = 100 GBX), but the two series share no date, so whether the closes are scaled as the labels ' +
            'say cannot be checked. Divide feed-a by 100 and verify the overlap before comparing.',
        )
        expect(finding.explanation).not.toContain('only 0 shared date(s)')
      }
    })

    it('shared dates, none with positive closes on both sides: the text is unchanged ("only 0 shared date(s)")', () => {
      const closes = [0, Number.NaN, -1, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]
      const finding = only(dataset('feed-a', closes, 'GBX'), dataset('feed-b', scaled(closes, 0.01), 'GBP'))
      expect(finding).toMatchObject({ severity: 'warning', evidence: { reason: 'sub_unit_pair', observed_ratio: null } })
      expect(finding.explanation).toBe(
        'feed-a labels NWG.L in GBX and feed-b in GBP, a known sub-unit pair (1 GBP = 100 GBX), but only 0 shared ' +
          'date(s) have positive closes on both sides (minimum 5), so whether the closes are scaled as the labels say ' +
          'cannot be checked. Divide feed-a by 100 and verify the overlap before comparing.',
      )
    })

    it('dates without a positive close on both sides do not count', () => {
      const closes = [...PENCE.slice(0, 4), 0, Number.NaN, -1]
      const finding = only(dataset('feed-a', closes, 'GBX'), dataset('feed-b', scaled(closes, 0.01), 'GBP'))
      expect(finding.evidence).toMatchObject({ reason: 'sub_unit_pair', observed_ratio: null })
    })

    it('one side unlabelled with 4 shared dates: info, ratio null', () => {
      const finding = only(dataset('feed-a', four, 'GBX'), dataset('feed-b', four))
      expect(finding.severity).toBe('info')
      expect(finding.evidence).toEqual({ reason: 'currency_missing_b', currency_a: 'GBX', currency_b: null, observed_ratio: null })
    })

    it('different currencies are reported whatever the overlap, even with none', () => {
      const finding = only(dataset('feed-a', [], 'USD'), dataset('feed-b', four, 'EUR'))
      expect(finding.evidence?.reason).toBe('different_currency')
    })

    it('honours a configured minSharedDates', () => {
      const five = PENCE.slice(0, 5)
      const finding = only(dataset('feed-a', five, 'GBX'), dataset('feed-b', scaled(five, 0.01), 'GBP'), { minSharedDates: 6 })
      expect(finding.evidence?.observed_ratio).toBeNull()
    })
  })

  describe('symmetry under swapping a and b', () => {
    const PAIRS: Array<[MarketDataSet, MarketDataSet]> = [
      [dataset('feed-a', PENCE, 'USD'), dataset('feed-b', PENCE, 'EUR')],
      [dataset('feed-a', PENCE, 'GBX'), dataset('feed-b', scaled(PENCE, 0.01))],
      [dataset('feed-a', PENCE, 'GBp'), dataset('feed-b', scaled(PENCE, 0.01), 'GBP')],
      [dataset('feed-a', PENCE, 'ILA'), dataset('feed-b', PENCE, 'ILS')],
    ]
    const swappedReason: Record<string, string> = { currency_missing_a: 'currency_missing_b', currency_missing_b: 'currency_missing_a' }

    it.each(PAIRS)('same severity and reason, labels swapped, ratio inverted (%#)', (a, b) => {
      const forward = only(a, b)
      const backward = only(b, a)
      expect(backward.severity).toBe(forward.severity)
      const reason = String(forward.evidence?.reason)
      expect(backward.evidence?.reason).toBe(swappedReason[reason] ?? reason)
      expect(backward.evidence?.currency_a).toBe(forward.evidence?.currency_b)
      const ratio = forward.evidence?.observed_ratio as number | undefined
      if (typeof ratio === 'number') expect(backward.evidence?.observed_ratio).toBeCloseTo(1 / ratio, 4)
    })
  })
})

describe('stand-down of the price rules when both labels are present and differ (synthetic data)', () => {
  const dividends = (amount: number, exDate = '2026-10-05'): Dividend[] => [{ exDate, amount }]

  it('GBX vs GBP, 100× apart: one CURRENCY_MISMATCH info, no CLOSE_DIVERGENCE or PRICE_DATE_MISMATCH', () => {
    const findings = runCompareRules(dataset('feed-b', PENCE, 'GBX'), dataset('feed-c', scaled(PENCE, 0.01), 'GBP'))
    expect(rulesOf(findings)).toEqual(['CURRENCY_MISMATCH'])
    expect(findings[0]).toMatchObject({ severity: 'info', occurrences: 1 })
  })

  it('USD vs EUR with diverging closes and dividend amounts: price and amount findings stand down', () => {
    const a = dataset('feed-a', PENCE, 'USD', { dividends: dividends(10) })
    const b = dataset('feed-b', scaled(PENCE, 0.9), 'EUR', { dividends: dividends(9) })
    expect(rulesOf(runCompareRules(a, b))).toEqual(['CURRENCY_MISMATCH'])
  })

  it('a dividend missing from one side is still reported (presence is unit-free)', () => {
    const a = dataset('feed-a', PENCE, 'USD', { dividends: dividends(10) })
    const b = dataset('feed-b', PENCE, 'EUR', { dividends: [] })
    const findings = runCompareRules(a, b)
    expect(rulesOf(findings).sort()).toEqual(['CURRENCY_MISMATCH', 'DIVIDEND_MISMATCH'])
    expect(findings.find((finding) => finding.rule === 'DIVIDEND_MISMATCH')!.evidence?.reason).toBe('missing_in_b')
  })

  it('SPLIT_MISMATCH and VOLUME_DIVERGENCE are unit-free and still run', () => {
    const a = dataset('feed-a', PENCE, 'USD', { splits: [{ exDate: '2026-10-05', numerator: 2, denominator: 1 }] })
    const b: MarketDataSet = { ...dataset('feed-b', PENCE, 'EUR'), bars: bars(PENCE).map((bar) => ({ ...bar, volume: 5_000_000 })) }
    expect(rulesOf(runCompareRules(a, b)).sort()).toEqual(['CURRENCY_MISMATCH', 'SPLIT_MISMATCH', 'VOLUME_DIVERGENCE'])
  })

  it('a sub-unit label conflict also stands the price rules down (both labels present and differ)', () => {
    const findings = runCompareRules(dataset('feed-b', PENCE, 'GBX'), dataset('feed-c', scaled(PENCE, 1.05), 'GBP'))
    expect(rulesOf(findings)).toEqual(['CURRENCY_MISMATCH'])
    expect(findings[0]!.evidence?.reason).toBe('sub_unit_label_conflict')
  })
})

describe('pairs without two differing labels behave as before (synthetic data)', () => {
  // A 5% close gap on every date and a 10% dividend amount gap: CLOSE_DIVERGENCE, PRICE_DATE_MISMATCH and
  // DIVIDEND_MISMATCH amount_differs all fire, exactly as without currency labels.
  const pair = (currencyA?: string, currencyB?: string): [MarketDataSet, MarketDataSet] => [
    dataset('feed-a', PENCE, currencyA, { dividends: [{ exDate: '2026-10-05', amount: 10 }] }),
    dataset('feed-b', scaled(PENCE, 1.05), currencyB, { dividends: [{ exDate: '2026-10-05', amount: 9 }] }),
  ]
  const unlabelled = runCompareRules(...pair())

  it('the unlabelled baseline has the price and amount findings', () => {
    expect(rulesOf(unlabelled).sort()).toEqual(['CLOSE_DIVERGENCE', 'DIVIDEND_MISMATCH', 'PRICE_DATE_MISMATCH'])
    expect(unlabelled.find((finding) => finding.rule === 'DIVIDEND_MISMATCH')!.evidence?.reason).toBe('amount_differs')
  })

  it.each([
    ['USD', 'USD'],
    ['GBX', 'GBp'],
    ['ZAC', 'ZAc'],
  ])('same currency (%s, %s): findings identical to the unlabelled pair', (currencyA, currencyB) => {
    expect(runCompareRules(...pair(currencyA, currencyB))).toEqual(unlabelled)
  })

  it.each([
    ['GBX', undefined],
    [undefined, 'GBP'],
  ])('one side labelled (%s, %s): the same findings plus one CURRENCY_MISMATCH info', (currencyA, currencyB) => {
    const findings = runCompareRules(...pair(currencyA, currencyB))
    expect(findings.filter((finding) => finding.rule !== 'CURRENCY_MISMATCH')).toEqual(unlabelled)
    expect(findings.find((finding) => finding.rule === 'CURRENCY_MISMATCH')!.severity).toBe('info')
  })
})

describe('currenciesDiffer / normaliseCurrency', () => {
  const labelled = (currency?: string): MarketDataSet => dataset('x', [], currency)

  it('is true only when both labels are present and differ after normalisation', () => {
    expect(currenciesDiffer(labelled('GBX'), labelled('GBP'))).toBe(true)
    expect(currenciesDiffer(labelled('GBp'), labelled('GBX'))).toBe(false)
    expect(currenciesDiffer(labelled('GBX'), labelled())).toBe(false)
    expect(currenciesDiffer(labelled(), labelled())).toBe(false)
    expect(currenciesDiffer(labelled(''), labelled('USD'))).toBe(false)
  })

  it('returns undefined for a label the schema does not accept, after mapping the vendor spellings', () => {
    for (const label of ['usd', 'USDX', 'US D', 'GBP\n', 'U$D', 'gbp', 'GBP.', 'X'.repeat(5000)]) {
      expect(normaliseCurrency(label)).toBeUndefined()
    }
    expect(currenciesDiffer(labelled('usd'), labelled('EUR'))).toBe(false)
    expect(currenciesDiffer(labelled('usd'), labelled('USDX'))).toBe(false)
  })

  it('maps only the vendor spellings GBp and ZAc', () => {
    expect(normaliseCurrency('GBp')).toBe('GBX')
    expect(normaliseCurrency('ZAc')).toBe('ZAC')
    expect(normaliseCurrency('USD')).toBe('USD')
    expect(normaliseCurrency('constructor')).toBeUndefined()
    expect(normaliseCurrency(undefined)).toBeUndefined()
    expect(normaliseCurrency(42)).toBeUndefined()
  })
})

describe('CURRENCY_MISMATCH validates the currency label (synthetic data)', () => {
  // Each label fails currencySchema and is distinctive enough that its absence from a rendered report is
  // meaningful: a lowercase code, four letters, a space, a line break, punctuation and a 5,000-character label.
  const INVALID: Array<[string, string]> = [
    ['lowercase code', 'usd'],
    ['four letters', 'USDX'],
    ['a space', 'US D'],
    ['a line break', 'QZXJ\nWVKP'],
    ['punctuation', 'Q.Z-X/J!K?'],
    ['5,000 characters', 'QZXJWVKP'.repeat(625)],
  ]

  /** The label, and the visible pieces of it that a renderer could print on their own. */
  const pieces = (label: string): string[] => [label, ...label.split(/\s+/).filter((piece) => piece.length >= 4), label.slice(0, 40)]

  function expectAbsent(label: string, finding: Finding, a: MarketDataSet, b: MarketDataSet): void {
    const report = compareDatasets(a, b)
    const outputs = [JSON.stringify(finding), JSON.stringify(report), renderCompareMarkdown(report), renderCompareHtml(report, { a, b })]
    for (const output of outputs) {
      for (const piece of new Set(pieces(label))) expect(output).not.toContain(piece)
    }
  }

  describe.each(INVALID)('label with %s', (_name, label) => {
    it('as side a: one info, currency_invalid_a, `invalid` in currency_a, label absent from the reports', () => {
      const a = dataset('feed-a', PENCE, label)
      const b = dataset('feed-b', PENCE, 'USD')
      const finding = only(a, b)
      expect(finding.severity).toBe('info')
      expect(finding.evidence).toEqual({
        reason: 'currency_invalid_a',
        currency_a: 'invalid',
        currency_b: 'USD',
        observed_ratio: 1,
        shared_dates: 15,
      })
      expect(finding.explanation).toContain('feed-a carries an invalid currency label')
      expect(finding.explanation).toContain('three-letter uppercase code')
      expectAbsent(label, finding, a, b)
    })

    it('as side b: one info, currency_invalid_b, `invalid` in currency_b, label absent from the reports', () => {
      const a = dataset('feed-a', PENCE, 'GBX')
      const b = dataset('feed-b', scaled(PENCE, 0.01), label)
      const finding = only(a, b)
      expect(finding.severity).toBe('info')
      expect(finding.evidence).toEqual({
        reason: 'currency_invalid_b',
        currency_a: 'GBX',
        currency_b: 'invalid',
        observed_ratio: 100,
        shared_dates: 15,
      })
      expect(finding.explanation).toContain('feed-b carries an invalid currency label')
      expectAbsent(label, finding, a, b)
    })

    it('on both sides: one info, currency_invalid_both, label absent from the reports', () => {
      const a = dataset('feed-a', PENCE, label)
      const b = dataset('feed-b', PENCE, label)
      const finding = only(a, b)
      expect(finding.severity).toBe('info')
      expect(finding.evidence).toMatchObject({ reason: 'currency_invalid_both', currency_a: 'invalid', currency_b: 'invalid' })
      expectAbsent(label, finding, a, b)
    })

    it('against a missing label: one info, currency_invalid_a, the other side null', () => {
      for (const missing of [undefined, '']) {
        const a = dataset('feed-a', PENCE, label)
        const b = dataset('feed-b', PENCE, missing)
        const finding = only(a, b)
        expect(finding.evidence).toMatchObject({ reason: 'currency_invalid_a', currency_a: 'invalid', currency_b: missing ?? null })
        expectAbsent(label, finding, a, b)
        expect(only(b, a).evidence).toMatchObject({ reason: 'currency_invalid_b', currency_a: missing ?? null, currency_b: 'invalid' })
      }
    })

    it('the price rules run on the pair as for an unlabelled side', () => {
      // A 5% close gap and a 10% dividend amount gap, as in the "behave as before" block above.
      const withDividend = (source: string, closes: number[], currency: string | undefined, amount: number) =>
        dataset(source, closes, currency, { dividends: [{ exDate: '2026-10-05', amount }] })
      const unlabelled = runCompareRules(withDividend('feed-a', PENCE, undefined, 10), withDividend('feed-b', scaled(PENCE, 1.05), undefined, 9))
      for (const [currencyA, currencyB] of [[label, 'EUR'], ['EUR', label], [label, label]] as const) {
        const findings = runCompareRules(
          withDividend('feed-a', PENCE, currencyA, 10),
          withDividend('feed-b', scaled(PENCE, 1.05), currencyB, 9),
        )
        expect(findings.filter((finding) => finding.rule !== 'CURRENCY_MISMATCH')).toEqual(unlabelled)
        expect(findings.filter((finding) => finding.rule === 'CURRENCY_MISMATCH')).toHaveLength(1)
      }
    })
  })

  it('an accepted vendor spelling against an invalid label keeps its label as given', () => {
    const finding = only(dataset('feed-a', PENCE, 'GBp'), dataset('feed-b', PENCE, 'usd'))
    expect(finding.evidence).toMatchObject({ reason: 'currency_invalid_b', currency_a: 'GBp', currency_b: 'invalid' })
    expect(finding.explanation).toContain('feed-a labels NWG.L in GBX')
  })

  it('a parseYahooChart dataset with an invalid meta.currency compared with another dataset', async () => {
    const raw = JSON.parse(
      await readFile(fileURLToPath(new URL('../fixtures/connectors/yahoo-chart-aapl.json', import.meta.url)), 'utf8'),
    ) as { chart: { result: Array<{ meta: Record<string, unknown> }> } }
    const label = 'QZ dollars'
    raw.chart.result[0]!.meta['currency'] = label
    const fromYahoo = parseYahooChart(raw, 'AAPL')
    const other: MarketDataSet = { ...fromYahoo, source: 'feed-b', currency: 'USD' }

    const report = compareDatasets(fromYahoo, other)
    expect(report.findings).toHaveLength(1)
    const finding = report.findings[0]!
    expect(finding).toMatchObject({ rule: 'CURRENCY_MISMATCH', severity: 'info' })
    expect(finding.evidence).toMatchObject({ reason: 'currency_invalid_a', currency_a: 'invalid', currency_b: 'USD', observed_ratio: 1 })
    expectAbsent(label, finding, fromYahoo, other)
  })
})
