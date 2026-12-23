import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { buildCompareContext, runCompareRules } from '../../src/compare/engine'
import { compareRegistry } from '../../src/compare/registry'
import type { CompareConfig, CompareRule } from '../../src/compare/types'
import { ACTION_FOR_SEVERITY, type Finding, type Severity } from '../../src/report/types'
import type { Bar, Dividend, MarketDataSet, Split } from '../../src/schema/market-data'
import { cleanDataset, DAY_MS, draws, pickInt, validDataset, wildDataset, type Draw } from './support/arbitraries'
import { check } from './support/config'

/**
 * Properties of compare mode (src/compare/): `runCompareRules(a, b)` over the
 * compare corpus in src/compare/registry.ts.
 *
 * (a) identity, (b) robustness, (c) symmetry under swapping a and b,
 * (d) defect injection per compare rule, and (e) the residual of a known
 * sub-unit pair after rescaling. See docs/property-tests.md.
 */

const COMPARE_RULE_IDS = new Set(compareRegistry.map((rule) => rule.meta.id))
const SEVERITIES: readonly Severity[] = ['critical', 'warning', 'info']
const ruleById = (id: string): CompareRule => compareRegistry.find((rule) => rule.meta.id === id)!

/** Both DIVIDEND_MISMATCH and SPLIT_MISMATCH match events within this many calendar days (defaultParams). */
const MATCH_WINDOW_DAYS = 7

/** Shared dates as the engine sees them (bars keyed by UTC day). */
const sharedDates = (a: MarketDataSet, b: MarketDataSet): number => buildCompareContext(a, b).shared.length

/** One rule's raw occurrences, with its default config (what the engine collapses). */
function occurrencesOf(rule: CompareRule, a: MarketDataSet, b: MarketDataSet): Finding[] {
  return rule.check(a, b, {
    config: { severity: rule.meta.severity, params: { ...rule.meta.defaultParams } },
    ...buildCompareContext(a, b),
  })
}

// ---------------------------------------------------------------------------
// Pair generators
// ---------------------------------------------------------------------------

const barEdit = fc.record({
  keep: fc.oneof({ weight: 5, arbitrary: fc.constant(true) }, { weight: 1, arbitrary: fc.constant(false) }),
  price: fc.constantFrom(1, 1, 1, 1.001, 0.97, 1.03, 0.5, 2),
  volume: fc.constantFrom(1, 1, 3, 0.1),
})
const actionEdit = fc.record({
  keep: fc.oneof({ weight: 3, arbitrary: fc.constant(true) }, { weight: 1, arbitrary: fc.constant(false) }),
  scale: fc.constantFrom(1, 1, 1.5, 0.5),
  shiftDays: fc.constantFrom(0, 0, 3, -3, 10),
})

const shiftDay = (exDate: string, days: number): string =>
  days === 0 ? exDate : new Date(Date.parse(exDate) + days * DAY_MS).toISOString().slice(0, 10)

/**
 * A pair telling *nearly* the same story, so the compare rules actually fire:
 * b is a with bars dropped (also at the end), closes and volumes rescaled (per bar or all
 * by one factor), corporate actions
 * dropped, rescaled or moved, and sometimes another symbol.
 */
const perturbedPair: fc.Arbitrary<[MarketDataSet, MarketDataSet]> = fc
  .record({
    // cleanDataset: long daily series with volumes (the median rules need >= 10 shared dates).
    a: fc.oneof(validDataset({ minBars: 12 }), cleanDataset({ minBars: 12, maxBars: 40 })),
    bars: fc.array(barEdit, { minLength: 40, maxLength: 40 }),
    tail: fc.integer({ min: 0, max: 4 }),
    actions: fc.array(actionEdit, { minLength: 6, maxLength: 6 }),
    otherSymbol: fc.oneof({ weight: 5, arbitrary: fc.constant(false) }, { weight: 1, arbitrary: fc.constant(true) }),
    sameRatioEverywhere: fc.boolean(),
  })
  .map(({ a, bars, actions, tail, otherSymbol, sameRatioEverywhere }): [MarketDataSet, MarketDataSet] => {
    const edit = (i: number) => bars[i % bars.length]!
    const action = (i: number) => actions[i % actions.length]!
    const b: MarketDataSet = {
      ...a,
      source: `${a.source}-b`,
      symbol: otherSymbol ? `${a.symbol}X` : a.symbol,
      bars: a.bars.slice(0, a.bars.length - tail).flatMap((bar, i): Bar[] => {
        const { keep, price, volume } = sameRatioEverywhere ? edit(0) : edit(i)
        if (!keep && !sameRatioEverywhere) return []
        const next: Bar = { ...bar, open: bar.open * price, high: bar.high * price, low: bar.low * price, close: bar.close * price }
        if (bar.volume !== undefined) next.volume = bar.volume * volume
        return [next]
      }),
    }
    if (a.dividends !== undefined) {
      b.dividends = a.dividends.flatMap((dividend, i): Dividend[] => {
        const { keep, scale, shiftDays } = action(i)
        return keep ? [{ ...dividend, amount: dividend.amount * scale, exDate: shiftDay(dividend.exDate, shiftDays) }] : []
      })
    }
    if (a.splits !== undefined) {
      b.splits = a.splits.flatMap((split, i): Split[] => {
        const { keep, scale, shiftDays } = action(i + 3)
        return keep ? [{ ...split, numerator: split.numerator * scale, exDate: shiftDay(split.exDate, shiftDays) }] : []
      })
    }
    return [a, b]
  })

/** Every kind of pair: independent wild or valid datasets, a perturbed copy, and self-comparison. */
const anyPair: fc.Arbitrary<[MarketDataSet, MarketDataSet]> = fc.oneof(
  fc.tuple(wildDataset, wildDataset),
  wildDataset.map((data): [MarketDataSet, MarketDataSet] => [data, structuredClone(data)]),
  fc.tuple(validDataset(), validDataset()),
  fc.tuple(validDataset(), wildDataset),
  perturbedPair,
)

// ---------------------------------------------------------------------------
// (a) Identity
// ---------------------------------------------------------------------------

describe('(a) comparing a valid dataset with an identical copy finds no disagreement', () => {
  // WHY: two copies of the same data cannot disagree. Every price/volume rule
  // measures |a - b| (0 here), the tail rule needs dates only one side has
  // (none here), and the symbols are equal.
  //
  // Excluded by design: INSUFFICIENT_OVERLAP. It judges the AMOUNT of evidence,
  // not agreement, so it fires (warning, or critical at zero) whenever the
  // dataset has fewer than minSharedDates = 5 distinct UTC days, even against
  // itself (insufficient-overlap.ts). The property requires it to stay silent
  // from 5 shared days on.
  it('no warning or critical finding (INSUFFICIENT_OVERLAP excluded below 5 shared days)', () => {
    check(
      fc.property(validDataset(), (a) => {
        const findings = runCompareRules(a, structuredClone(a))
        const tooShort = sharedDates(a, a) < 5
        const blocking = findings.filter(
          (finding) => finding.severity !== 'info' && !(tooShort && finding.rule === 'INSUFFICIENT_OVERLAP'),
        )
        expect(blocking).toEqual([])
        // Stronger than asked, and true: not even an info finding.
        expect(findings.filter((finding) => finding.rule !== 'INSUFFICIENT_OVERLAP')).toEqual([])
      }),
    )
  })

  // Regression cases found by this property: two events of the same kind less
  // than matchWindowDays apart, with different amounts or ratios, each match
  // their own copy (one-to-one matching, same date first). On 5 shared
  // sessions, so INSUFFICIENT_OVERLAP stays out; only the rule at fault is asserted.
  const bars: Bar[] = ['2024-01-01', '2024-01-02', '2024-01-03', '2024-01-04', '2024-01-05'].map((timestamp) => ({
    timestamp,
    open: 1,
    high: 1,
    low: 1,
    close: 1,
  }))
  it('dividends 2024-01-02 (1) and 2024-01-04 (2) against a copy give no DIVIDEND_MISMATCH', () => {
    const a: MarketDataSet = {
      symbol: 'X',
      source: 'test',
      bars,
      dividends: [{ exDate: '2024-01-02', amount: 1 }, { exDate: '2024-01-04', amount: 2 }],
    }
    expect(runCompareRules(a, structuredClone(a)).map((finding) => finding.rule)).not.toContain('DIVIDEND_MISMATCH')
  })
  it('splits 2024-01-02 (2:1) and 2024-01-03 (3:1) against a copy give no SPLIT_MISMATCH', () => {
    const a: MarketDataSet = {
      symbol: 'X',
      source: 'test',
      bars,
      splits: [{ exDate: '2024-01-02', numerator: 2, denominator: 1 }, { exDate: '2024-01-03', numerator: 3, denominator: 1 }],
    }
    expect(runCompareRules(a, structuredClone(a)).map((finding) => finding.rule)).not.toContain('SPLIT_MISMATCH')
  })
})

// ---------------------------------------------------------------------------
// (b) Robustness
// ---------------------------------------------------------------------------

const configArb: fc.Arbitrary<CompareConfig | undefined> = fc.option(
  fc
    .array(
      fc.record({
        id: fc.constantFrom(...COMPARE_RULE_IDS),
        enabled: fc.option(fc.boolean(), { nil: undefined }),
        severity: fc.option(fc.constantFrom(...SEVERITIES), { nil: undefined }),
      }),
      { maxLength: 4 },
    )
    .map((overrides): CompareConfig => ({
      rules: Object.fromEntries(
        overrides.map(({ id, enabled, severity }) => [
          id,
          { ...(enabled === undefined ? {} : { enabled }), ...(severity === undefined ? {} : { severity }) },
        ]),
      ),
    })),
  { nil: undefined },
)

describe('(b) runCompareRules is total and its findings are well formed', () => {
  // WHY: the compare contract says rules are total functions (the engine
  // rethrows a rule's exception as an Error), and every reported finding must
  // name a registered compare rule, carry a known severity, and the action
  // that severity implies (ACTION_FOR_SEVERITY), also with severity overrides.
  it('never throws, on wild and valid pairs and with random per-rule overrides', () => {
    check(
      fc.property(anyPair, configArb, ([a, b], config) => {
        const findings = runCompareRules(a, b, config)
        for (const finding of findings) {
          expect(COMPARE_RULE_IDS.has(finding.rule), finding.rule).toBe(true)
          expect(SEVERITIES).toContain(finding.severity)
          expect(finding.action).toBe(ACTION_FOR_SEVERITY[finding.severity])
          expect(finding.occurrences ?? 1).toBeGreaterThanOrEqual(1)
          const override = config?.rules?.[finding.rule]
          expect(override?.enabled).not.toBe(false)
          if (override?.severity !== undefined) expect(finding.severity).toBe(override.severity)
        }
        expect(new Set(findings.map((finding) => finding.rule)).size).toBe(findings.length)
      }),
    )
  })
})

// ---------------------------------------------------------------------------
// (c) Symmetry
// ---------------------------------------------------------------------------

type Evidence = Record<string, unknown>
const swapKeys = (evidence: Evidence, x: string, y: string): Evidence => {
  const { [x]: valueX, [y]: valueY, ...rest } = evidence
  return { ...rest, ...(valueY === undefined ? {} : { [x]: valueY }), ...(valueX === undefined ? {} : { [y]: valueX }) }
}

/**
 * How each SYMMETRIC rule's occurrence of compare(b, a) maps onto one of
 * compare(a, b). Checked against each rule's code:
 *
 * - SYMBOL_MISMATCH: fires iff the trimmed upper-case symbols differ; evidence symbol_a <-> symbol_b.
 * - INSUFFICIENT_OVERLAP: depends on the shared count only; evidence only_in_a <-> only_in_b.
 * - SERIES_TAIL_TRUNCATED: checks both directions (a short of b, b short of a); each occurrence
 *   names its truncated source, so the two runs give the same occurrences.
 * - CLOSE_DIVERGENCE: |a - b| / max(a, b) is symmetric, so are the median and the first worst date.
 * - PRICE_DATE_MISMATCH: same per-date measure; evidence close_a <-> close_b.
 * - VOLUME_DIVERGENCE: max / min is symmetric; same median and worst date.
 * - DIVIDEND_MISMATCH, SPLIT_MISMATCH: reason missing_in_a <-> missing_in_b with amount_a <-> amount_b
 *   (ratio_a <-> ratio_b). See ONE_SIDED_REASONS below for their amount/ratio sub-case.
 * - CURRENCY_MISMATCH: compares the two labels and, for a sub-unit pair, the major/sub-unit ratio and the
 *   median gap after rescaling (both orientation-free), so severity and reason are symmetric; reason
 *   currency_missing_a <-> currency_missing_b and currency_invalid_a <-> currency_invalid_b (the other
 *   reasons, sub_unit_residual included, name no side), evidence currency_a <-> currency_b. Its
 *   observed_ratio is close_a / close_b, so swapping inverts it: see INVERTED_RATIO below.
 */
const SWAP: Record<string, (evidence: Evidence) => Evidence> = {
  SYMBOL_MISMATCH: (e) => swapKeys(e, 'symbol_a', 'symbol_b'),
  INSUFFICIENT_OVERLAP: (e) => swapKeys(e, 'only_in_a', 'only_in_b'),
  SERIES_TAIL_TRUNCATED: (e) => e,
  CLOSE_DIVERGENCE: (e) => e,
  PRICE_DATE_MISMATCH: (e) => swapKeys(e, 'close_a', 'close_b'),
  VOLUME_DIVERGENCE: (e) => e,
  DIVIDEND_MISMATCH: (e) => swapKeys(swapReason(e), 'amount_a', 'amount_b'),
  SPLIT_MISMATCH: (e) => swapKeys(swapReason(e), 'ratio_a', 'ratio_b'),
  CURRENCY_MISMATCH: (e) => swapKeys(swapReason(e), 'currency_a', 'currency_b'),
}
function swapReason(evidence: Evidence): Evidence {
  const reason = {
    missing_in_a: 'missing_in_b',
    missing_in_b: 'missing_in_a',
    currency_missing_a: 'currency_missing_b',
    currency_missing_b: 'currency_missing_a',
    currency_invalid_a: 'currency_invalid_b',
    currency_invalid_b: 'currency_invalid_a',
  }[String(evidence.reason)]
  return reason === undefined ? evidence : { ...evidence, reason }
}

/**
 * Evidence fields that are a ratio a / b, per rule. Swapping a and b inverts them, and the value is
 * rounded to 4 decimals, so the inverse cannot be recovered exactly from the evidence: the canonical
 * key keeps only whether the field is a number or null, and `assertInvertedRatios` checks that the two
 * runs' values are inverses within the rounding error.
 */
const INVERTED_RATIO: Record<string, string> = { CURRENCY_MISMATCH: 'observed_ratio' }
const withoutRatio = (id: string, evidence: Evidence): Evidence => {
  const field = INVERTED_RATIO[id]
  if (field === undefined || !(field in evidence)) return evidence
  return { ...evidence, [field]: typeof evidence[field] === 'number' ? 'number' : evidence[field] }
}
function assertInvertedRatios(id: string, forward: Finding[], backward: Finding[]): void {
  const field = INVERTED_RATIO[id]
  if (field === undefined) return
  // These rules report at most one occurrence per pair (checked by the key comparison).
  const x = forward[0]?.evidence?.[field]
  const y = backward[0]?.evidence?.[field]
  if (typeof x !== 'number' || typeof y !== 'number' || x <= 0 || y <= 0) return
  // Each value carries up to 5e-5 of absolute rounding error.
  expect(Math.abs(Math.log(x) + Math.log(y)), `${id} ${field}: ${x} vs ${y}`).toBeLessThanOrEqual(5e-5 / x + 5e-5 / y + 1e-9)
}

/**
 * The `amount_differs` / `currency_differs` / `ratio_differs` occurrences of DIVIDEND_MISMATCH and
 * SPLIT_MISMATCH are found once per matched pair, and `exDate` and `where.date`
 * are the a-side event's (the b side's is in `exDate_b` when it differs), so
 * swapping a and b can move `where.date`. The matching is one-to-one and does
 * not depend on the argument order (src/compare/match-corporate-actions.ts), so
 * they are compared as unordered pairs of (value, ex-date) sides, with the raw
 * currency labels also included for `currency_differs`.
 */
const ONE_SIDED_REASONS = new Set(['amount_differs', 'ratio_differs', 'currency_differs'])

/** An occurrence as a canonical string: severity, date, evidence (sorted keys). */
function key(finding: Finding, evidence: Evidence = finding.evidence ?? {}): string {
  const sorted = Object.fromEntries(Object.entries(evidence).sort(([x], [y]) => x.localeCompare(y)))
  return JSON.stringify([finding.severity, finding.where?.date ?? null, sorted])
}
/**
 * Matched-event findings as unordered (value, ex-date[, currency]) sides: swapping a and b
 * swaps the two sides. The a side's date is `exDate`; the b side's is `exDate_b` or, if absent, `exDate`.
 */
function unorderedKey(finding: Finding): string {
  const e = finding.evidence ?? {}
  if (e.reason === 'currency_differs') {
    // Each raw amount, date and currency must stay together when the sides swap.
    const sides = [
      JSON.stringify([e.amount_a, e.exDate, e.currency_a]),
      JSON.stringify([e.amount_b, e.exDate_b ?? e.exDate, e.currency_b]),
    ].sort()
    return JSON.stringify([e.reason, finding.severity, sides])
  }
  const values = e.reason === 'amount_differs' ? [e.amount_a, e.amount_b] : [e.ratio_a, e.ratio_b]
  const sides = [[values[0], e.exDate], [values[1], e.exDate_b ?? e.exDate]] as Array<[number, string]>
  sides.sort(([x, dateX], [y, dateY]) => x - y || String(dateX).localeCompare(String(dateY)))
  return JSON.stringify([e.reason, sides])
}

function assertSymmetric(a: MarketDataSet, b: MarketDataSet): void {
  for (const rule of compareRegistry) {
    const id = rule.meta.id
    const forward = occurrencesOf(rule, a, b)
    const backward = occurrencesOf(rule, b, a)
    const twoSided = (finding: Finding) => !ONE_SIDED_REASONS.has(String(finding.evidence?.reason))
    expect(
      backward.filter(twoSided).map((finding) => key(finding, withoutRatio(id, SWAP[id]!(finding.evidence ?? {})))).sort(),
      id,
    ).toEqual(forward.filter(twoSided).map((finding) => key(finding, withoutRatio(id, finding.evidence ?? {}))).sort())
    assertInvertedRatios(id, forward, backward)
    const oneSided = (finding: Finding) => !twoSided(finding)
    expect(backward.filter(oneSided).map(unorderedKey).sort(), id).toEqual(forward.filter(oneSided).map(unorderedKey).sort())
  }
}

describe('(c) symmetry: compare(b, a) is compare(a, b) with the sides swapped', () => {
  // WHY: "do these feeds agree?" has no preferred side. A rule whose verdict
  // depends on the argument order would make the report depend on how the
  // caller happened to list the sources.
  it('every rule gives the mapped occurrences, amount and ratio mismatches included, on any pair', () => {
    check(fc.property(anyPair, ([a, b]) => assertSymmetric(a, b)))
  })

  it('the amount and ratio mismatches are symmetric on perturbed pairs, with close events left in', () => {
    check(fc.property(perturbedPair, ([a, b]) => assertSymmetric(a, b)))
  })

  // The generators never produce a label the schema rejects, so without this nothing exercises the
  // currency_invalid_a <-> currency_invalid_b mapping.
  it('pairs where only a, only b or both carry a label the schema rejects', () => {
    const invalid = fc.constantFrom('usd', 'USDX', 'US D', 'GBp.', 'Q.Z-X')
    const valid = fc.option(fc.constantFrom('USD', 'GBP', 'GBX', 'GBp'), { nil: undefined })
    const labels = fc.oneof(
      fc.tuple(invalid, valid),
      fc.tuple(valid, invalid),
      fc.tuple(invalid, invalid),
    )
    check(
      fc.property(anyPair, labels, ([a, b], [currencyA, currencyB]) => {
        const withLabel = (data: MarketDataSet, currency: string | undefined): MarketDataSet => {
          const { currency: _dropped, ...rest } = data
          return currency === undefined ? rest : { ...rest, currency }
        }
        assertSymmetric(withLabel(a, currencyA), withLabel(b, currencyB))
      }),
    )
  })

  it('every compare rule is covered by the symmetry map', () => {
    expect(Object.keys(SWAP).sort()).toEqual([...COMPARE_RULE_IDS].sort())
  })
})

// ---------------------------------------------------------------------------
// (d) Defect injection
// ---------------------------------------------------------------------------

interface CompareInjection {
  a: MarketDataSet
  b: MarketDataSet
  /** Expected `where.date` of the (representative) finding, when the rule reports one site. */
  date?: string
  /** Expected `evidence.reason`, for rules with several causes. */
  reason?: string
  /** Expected severity, when it is not the rule default. */
  severity?: Severity
}

interface CompareDefect {
  rule: string
  label: string
  /** `a` is clean, `b` an identical copy under another source name. */
  inject(a: MarketDataSet, b: MarketDataSet, draw: Draw): CompareInjection
}

const lerp = (u: number, lo: number, hi: number): number => lo + u * (hi - lo)
const scaleBar = (bar: Bar, k: number): Bar => ({ ...bar, open: bar.open * k, high: bar.high * k, low: bar.low * k, close: bar.close * k })
const day = (data: MarketDataSet, index: number): string => data.bars[index]!.timestamp

const COMPARE_DEFECTS: CompareDefect[] = [
  {
    // SYMBOL_MISMATCH: fires when a.symbol.trim().toUpperCase() !== b.symbol.trim().toUpperCase().
    rule: 'SYMBOL_MISMATCH',
    label: 'b describes another symbol',
    inject: (a, b) => ({ a, b: { ...b, symbol: `${b.symbol}2` } }),
  },
  {
    // INSUFFICIENT_OVERLAP: fires when shared < minSharedDates (5); critical when shared === 0.
    // b keeps only n in [1, 4] of a's bars.
    rule: 'INSUFFICIENT_OVERLAP',
    label: 'b keeps fewer than 5 of a\'s sessions',
    inject: (a, b, { a: u }) => ({ a, b: { ...b, bars: b.bars.slice(0, pickInt(u, 1, 4)) }, severity: 'warning' }),
  },
  {
    // INSUFFICIENT_OVERLAP, escalated: b's sessions all lie 10 000 days later, so shared === 0.
    rule: 'INSUFFICIENT_OVERLAP',
    label: 'no shared date at all is critical',
    inject: (a, b) => ({
      a,
      b: { ...b, bars: b.bars.map((bar) => ({ ...bar, timestamp: new Date(Date.parse(bar.timestamp) + 10_000 * DAY_MS).toISOString().slice(0, 10) })) },
      severity: 'critical',
    }),
  },
  {
    // SERIES_TAIL_TRUNCATED: fires when the other source has >= minMissingSessions (2) dates after
    // this source's last date. Dropping b's last k >= 2 sessions leaves them in onlyInA, all after
    // b's last date; the finding points at the first missing one.
    rule: 'SERIES_TAIL_TRUNCATED',
    label: 'b lost its last sessions',
    inject: (a, b, { a: u }) => {
      const k = pickInt(u, 2, 10)
      return { a, b: { ...b, bars: b.bars.slice(0, -k) }, date: day(a, a.bars.length - k) }
    },
  },
  {
    // SERIES_TAIL_TRUNCATED, other direction: a lost its last sessions.
    rule: 'SERIES_TAIL_TRUNCATED',
    label: 'a lost its last sessions',
    inject: (a, b, { a: u }) => {
      const k = pickInt(u, 2, 10)
      return { a: { ...a, bars: a.bars.slice(0, -k) }, b, date: day(b, b.bars.length - k) }
    },
  },
  {
    // CLOSE_DIVERGENCE: fires when the median of |ca - cb| / max(ca, cb) over >= 10 shared dates
    // exceeds 0.005. Scaling every b price by 1 + d gives d / (1 + d) on every date: > 0.0099 for d >= 0.01.
    rule: 'CLOSE_DIVERGENCE',
    label: 'b\'s closes shifted by 1 % to 50 %',
    inject: (a, b, { a: u, b: up }) => {
      const d = lerp(u, 0.01, 0.5)
      const k = up < 0.5 ? 1 + d : 1 / (1 + d)
      return { a, b: { ...b, bars: b.bars.map((bar) => scaleBar(bar, k)) } }
    },
  },
  {
    // PRICE_DATE_MISMATCH: fires per shared date where |ca - cb| / max(ca, cb) > 0.02 (with >= 5
    // shared dates). One b bar scaled by 1 + d, d in [0.03, 1], diverges by d / (1 + d) >= 0.029.
    rule: 'PRICE_DATE_MISMATCH',
    label: 'one bad close in b',
    inject: (a, b, { a: u, b: magnitude }) => {
      const i = pickInt(u, 0, b.bars.length - 1)
      const k = 1 + lerp(magnitude, 0.03, 1)
      return { a, b: { ...b, bars: b.bars.map((bar, j) => (j === i ? scaleBar(bar, k) : bar)) }, date: day(a, i) }
    },
  },
  {
    // VOLUME_DIVERGENCE: fires when the median of max(va, vb) / min(va, vb) over >= 10 shared dates
    // with positive volumes exceeds 2. Clean volumes are positive; multiplying them all by k >= 2.5
    // makes every ratio k.
    rule: 'VOLUME_DIVERGENCE',
    label: 'b\'s volumes are k times a\'s',
    inject: (a, b, { a: u }) => {
      const k = lerp(u, 2.5, 100)
      return { a, b: { ...b, bars: b.bars.map((bar) => ({ ...bar, volume: bar.volume! * k })) } }
    },
  },
  {
    // DIVIDEND_MISMATCH, missing_in_b: an a dividend with no b dividend within matchWindowDays (7).
    rule: 'DIVIDEND_MISMATCH',
    label: 'dividend only in a',
    inject: (a, b, { a: u, b: amount }) => {
      const exDate = day(a, pickInt(u, 0, a.bars.length - 1))
      return { a: { ...a, dividends: [{ exDate, amount: lerp(amount, 0.01, 5) }] }, b: { ...b, dividends: [] }, date: exDate, reason: 'missing_in_b' }
    },
  },
  {
    // DIVIDEND_MISMATCH, missing_in_a: the loop over b's dividends finds no a dividend within 7 days.
    rule: 'DIVIDEND_MISMATCH',
    label: 'dividend only in b',
    inject: (a, b, { a: u, b: amount }) => {
      const exDate = day(a, pickInt(u, 0, a.bars.length - 1))
      return { a, b: { ...b, dividends: [{ exDate, amount: lerp(amount, 0.01, 5) }] }, date: exDate, reason: 'missing_in_a' }
    },
  },
  {
    // DIVIDEND_MISMATCH, amount_differs: matched dividends whose |x - y| / max(|x|, |y|) > 0.01.
    // b's amount x * (1 + d), d in [0.02, 1], diverges by d / (1 + d) >= 0.0196. The ex-date moves
    // by up to 7 days, still inside the match window.
    rule: 'DIVIDEND_MISMATCH',
    label: 'same dividend, different amount',
    inject: (a, b, { a: u, b: amount, c: shift }) => {
      const exDate = day(a, pickInt(u, 0, a.bars.length - 1))
      const x = lerp(amount, 0.01, 5)
      const bDate = new Date(Date.parse(exDate) + pickInt(shift, 0, MATCH_WINDOW_DAYS) * DAY_MS).toISOString().slice(0, 10)
      return {
        a: { ...a, dividends: [{ exDate, amount: x }] },
        b: { ...b, dividends: [{ exDate: bDate, amount: x * (1 + lerp(shift, 0.02, 1)) }] },
        date: exDate,
        reason: 'amount_differs',
      }
    },
  },
  {
    // SPLIT_MISMATCH, missing_in_b: a split in a that b does not have (removed from b).
    rule: 'SPLIT_MISMATCH',
    label: 'split removed from b',
    inject: (a, b, { a: u, b: ratio }) => {
      const split = { exDate: day(a, pickInt(u, 0, a.bars.length - 1)), numerator: pickInt(ratio, 2, 10), denominator: 1 }
      return { a: { ...a, splits: [split] }, b: { ...b, splits: [] }, date: split.exDate, reason: 'missing_in_b' }
    },
  },
  {
    // SPLIT_MISMATCH, ratio_differs: matched splits whose ratio divergence > 0.01. n:1 against
    // (n + 1):1 diverges by 1 / (n + 1) >= 0.09.
    rule: 'SPLIT_MISMATCH',
    label: 'same split, different ratio',
    inject: (a, b, { a: u, b: ratio }) => {
      const exDate = day(a, pickInt(u, 0, a.bars.length - 1))
      const n = pickInt(ratio, 2, 10)
      return {
        a: { ...a, splits: [{ exDate, numerator: n, denominator: 1 }] },
        b: { ...b, splits: [{ exDate, numerator: n + 1, denominator: 1 }] },
        date: exDate,
        reason: 'ratio_differs',
      }
    },
  },
  {
    // CURRENCY_MISMATCH, different_currency: both labels present, not equal and not a known sub-unit
    // pair. The clean pair carries currency 'USD' on both sides; b is relabelled. The price rules stand
    // down on such a pair, so this is the only finding.
    rule: 'CURRENCY_MISMATCH',
    label: 'b relabelled in another currency',
    inject: (a, b, { a: u }) => {
      const others = ['EUR', 'JPY', 'CHF', 'GBX', 'ZAR']
      return { a, b: { ...b, currency: others[pickInt(u, 0, others.length - 1)]! }, reason: 'different_currency' }
    },
  },
  {
    // CURRENCY_MISMATCH, currency_missing_b (info): a labelled, b without a currency and every price x 100
    // (scaleBar, as the pence entry below). Since closes that already agree (median gap within
    // residualTolerance) report nothing when one label is missing, b's bars are scaled so the finding still fires.
    rule: 'CURRENCY_MISMATCH',
    label: 'b carries no currency',
    inject: (a, b) => {
      const { currency: _dropped, ...unlabelled } = b
      return { a, b: { ...unlabelled, bars: unlabelled.bars.map((bar) => scaleBar(bar, 100)) }, reason: 'currency_missing_b', severity: 'info' }
    },
  },
  {
    // CURRENCY_MISMATCH, sub_unit_pair (info): a in GBP, b in GBX with every price x 100 (the clean
    // series has >= 5 shared dates with positive closes), so the rescaled ratio is 1 (+/- float error).
    rule: 'CURRENCY_MISMATCH',
    label: 'b is the same series in pence',
    inject: (a, b) => ({
      a: { ...a, currency: 'GBP' },
      b: { ...b, currency: 'GBX', bars: b.bars.map((bar) => scaleBar(bar, 100)) },
      reason: 'sub_unit_pair',
      severity: 'info',
    }),
  },
  {
    // CURRENCY_MISMATCH, sub_unit_label_conflict: labels GBX vs GBP on identical numbers (ratio 1, far
    // outside 100 x (1 +/- 0.2)): one label is wrong.
    rule: 'CURRENCY_MISMATCH',
    label: 'GBX and GBP labels on the same numbers',
    inject: (a, b) => ({ a: { ...a, currency: 'GBX' }, b: { ...b, currency: 'GBP' }, reason: 'sub_unit_label_conflict' }),
  },
]

const cleanPair = fc.record({ clean: cleanDataset(), draw: draws })

describe('(d) injecting one defect into a clean pair makes the matching compare rule fire', () => {
  it.each(COMPARE_DEFECTS)('$rule: $label', (defect) => {
    check(
      fc.property(cleanPair, ({ clean, draw }) => {
        const copy: MarketDataSet = { ...structuredClone(clean), source: 'other' }
        // Precondition: the clean pair triggers no compare rule, so the defect is the cause.
        expect(runCompareRules(clean, copy)).toEqual([])

        const injection = defect.inject(clean, copy, draw)
        const finding = runCompareRules(injection.a, injection.b).find((candidate) => candidate.rule === defect.rule)
        expect(finding, `${defect.rule} did not fire`).toBeDefined()
        expect(finding!.severity).toBe(injection.severity ?? ruleById(defect.rule).meta.severity)
        if (injection.date !== undefined) expect(finding!.where?.date).toBe(injection.date)
        if (injection.reason !== undefined) expect(finding!.evidence?.reason).toBe(injection.reason)
      }),
    )
  })

  it('covers every compare rule', () => {
    expect(new Set(COMPARE_DEFECTS.map((defect) => defect.rule))).toEqual(COMPARE_RULE_IDS)
  })
})

// ---------------------------------------------------------------------------
// (e) Known sub-unit pairs: the gap left after rescaling
// ---------------------------------------------------------------------------

describe('(e) CURRENCY_MISMATCH on a known sub-unit pair measures the gap left after rescaling', () => {
  // WHY: the sub-unit side is the major-unit series x factor (100) x (1 + e), one e for the whole series,
  // so every shared date has the same gap after dividing by 100: |e| / (1 + e) for e > 0, |e| for e < 0
  // (CLOSE_DIVERGENCE's formula, which the rule uses). The ratio is 100 x (1 + e), within scaleTolerance
  // (0.2) for |e| <= 0.15, so the verdict depends only on that gap against residualTolerance (0.005):
  // |e| <= 0.004 gives at most 0.4 %, e in [0.006, 0.15] at least 0.596 %. e stays at least 0.001 away
  // from the threshold, far above the floating-point error of the logs of cleanDataset's closes (positive,
  // finite, starting between 20 and 1 000), so the generated closes need no range restriction here.
  const currencyMismatch = ruleById('CURRENCY_MISMATCH')
  const PAIRS = [
    ['GBX', 'GBP'],
    ['ZAC', 'ZAR'],
    ['ILA', 'ILS'],
  ] as const
  const pair = fc.constantFrom(...PAIRS)
  // cleanDataset: consecutive weekdays, so at least 5 distinct UTC days (minSharedDates).
  const series = cleanDataset({ minBars: 5, maxBars: 40 })

  /** [major, sub-unit] datasets: the sub-unit side is every price x 100 x (1 + e); high and low stay consistent. */
  function subUnitPair(clean: MarketDataSet, [subUnit, major]: readonly [string, string], e: number): [MarketDataSet, MarketDataSet] {
    const k = 100 * (1 + e)
    return [
      { ...clean, source: 'major-feed', currency: major },
      { ...clean, source: 'sub-unit-feed', currency: subUnit, bars: clean.bars.map((bar) => scaleBar(bar, k)) },
    ]
  }

  /** The rule's own finding in both argument orders (other compare rules may also report). */
  function bothOrders(major: MarketDataSet, subUnit: MarketDataSet): [Finding, Finding] {
    const forward = occurrencesOf(currencyMismatch, major, subUnit)
    const backward = occurrencesOf(currencyMismatch, subUnit, major)
    expect(forward).toHaveLength(1)
    expect(backward).toHaveLength(1)
    return [forward[0]!, backward[0]!]
  }

  it('|e| up to 0.004: one info sub_unit_pair, in both argument orders', () => {
    check(
      fc.property(series, pair, fc.double({ min: -0.004, max: 0.004, noNaN: true }), (clean, labels, e) => {
        for (const finding of bothOrders(...subUnitPair(clean, labels, e))) {
          expect(finding.severity).toBe('info')
          expect(finding.evidence?.reason).toBe('sub_unit_pair')
        }
      }),
    )
  })

  it('|e| from 0.006 to 0.15, either sign: one sub_unit_residual with the configured severity and the same residual in both orders', () => {
    const e = fc.tuple(fc.constantFrom(-1, 1), fc.double({ min: 0.006, max: 0.15, noNaN: true })).map(([sign, size]) => sign * size)
    check(
      fc.property(series, pair, e, (clean, labels, residual) => {
        const [forward, backward] = bothOrders(...subUnitPair(clean, labels, residual))
        for (const finding of [forward, backward]) {
          expect(finding.severity).toBe(currencyMismatch.meta.severity)
          expect(finding.evidence?.reason).toBe('sub_unit_residual')
        }
        expect(forward.evidence?.median_residual_pct).toBe(backward.evidence?.median_residual_pct)
      }),
    )
  })
})
