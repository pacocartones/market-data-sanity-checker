import { actionForSeverity, type Finding, type Severity } from '../../report/types'
import type { MarketDataSet } from '../../schema/market-data'
import { median } from '../../rules/stats'
import type { CompareContext, CompareRule } from '../types'
import { normaliseCurrency, SUB_UNIT_PAIRS } from '../currency'

/**
 * CURRENCY_MISMATCH — the two sources label the series in different currencies,
 * or one of them carries no currency at all.
 *
 * No price rule reads the labels, so a USD series and a pence series with the
 * same numbers "agree", and a GBX/GBP pair that is the same prices in two units
 * reads as a 99% close divergence on every date. The documented case is NWG.L:
 * 480.5 from Alpha Vantage against 4.803 from Yahoo, the same price in pence and
 * in pounds, because Alpha Vantage returns no currency and its client assumed GBP
 * (GnuCash user list, March 2025, with the Finance::Quote maintainer's reply).
 *
 * One finding per pair, never per date: the defect belongs to the pair, so the
 * finding has no `where.date`. Labels are compared after normalising the vendor
 * spellings `GBp` and `ZAc` (see ../currency.ts). When both labels are present and
 * differ, CLOSE_DIVERGENCE, PRICE_DATE_MISMATCH and the amount branch of
 * DIVIDEND_MISMATCH (unless the two dividends have the same valid explicit
 * currency) stand down (`currenciesDiffer`), so this rule reports the series unit
 * difference once. A label that `currencySchema` does not accept after that mapping is validated
 * as invalid: it counts as no usable currency and gives one info finding with `invalid` in place
 * of the label, which never reaches the finding.
 *
 * When one side carries no currency and the closes already agree (median divergence within
 * residualTolerance over at least minSharedDates dates), nothing is reported: the numbers show one unit,
 * which is what the label would have told. That cannot tell apart two currencies close to parity, so such
 * a pair goes unreported here; the price rules keep running on it, as on every pair with a missing label.
 *
 * Severity is `warning`, not `critical`: a label can be wrong on otherwise correct
 * data, so the comparison is suspect, not proven meaningless.
 */
export const currencyMismatch: CompareRule = {
  meta: {
    id: 'CURRENCY_MISMATCH',
    severity: 'warning',
    dimension: 'consistency',
    description: 'The two sources carry different currencies, or one of them carries none (or none the schema accepts)',
    defaultParams: {
      /**
       * Tolerance around a sub-unit pair's factor: the close ratio, rescaled by the factor, must lie
       * within 1 ± scaleTolerance (0.2 ⇒ 80× to 120× for a ×100 pair), as in CURRENCY_SCALE_SUSPECT.
       */
      scaleTolerance: 0.2,
      /** Shared dates with finite positive closes on both sides needed to measure the close ratio (as INSUFFICIENT_OVERLAP). */
      minSharedDates: 5,
      /**
       * Median divergence (fraction) left after rescaling a sub-unit pair whose ratio is within scaleTolerance,
       * above which the pair is reported as sub_unit_residual: CLOSE_DIVERGENCE's medianTolerancePct (0.005)
       * and its formula, |a − b| / max(a, b), over the same shared dates as the ratio.
       * Also used, with a factor of 1, when one side carries no currency: at or below it the closes already show
       * one unit and nothing is reported. Equal closes cannot tell apart two currencies close to parity (for
       * example USD and a currency pegged near 1:1), so such a pair stays silent here; the price rules keep
       * running on it, as on every pair with a missing label.
       */
      residualTolerance: 0.005,
    },
    references: [
      'https://lists.gnucash.org/pipermail/gnucash-user/2025-March/115793.html',
      'https://lists.gnucash.org/pipermail/gnucash-user/2025-March/115797.html',
      'https://support.twelvedata.com/en/articles/12383853-why-are-some-securities-quoted-in-smaller-currency-units',
      // residualTolerance: the 0.5% median divergence of CLOSE_DIVERGENCE (Kibot's vendor comparison).
      'https://www.kibot.com/quality/data-comparison.html',
    ],
  },

  check(a, b, context) {
    const { scaleTolerance, minSharedDates } = context.config.params as {
      scaleTolerance: number
      minSharedDates: number
    }
    // Added in 1.11: direct callers may still pass a params object without it.
    const residualTolerance = context.config.params.residualTolerance ?? currencyMismatch.meta.defaultParams.residualTolerance!
    const currencyA = normaliseCurrency(a.currency)
    const currencyB = normaliseCurrency(b.currency)
    // A non-empty string that the schema does not accept is an invalid label, not a missing one.
    const invalidA = isPresent(a.currency) && currencyA === undefined
    const invalidB = isPresent(b.currency) && currencyB === undefined
    // Neither labelled: CURRENCY_SUSPECT reports the missing currency per dataset in `check`.
    if (currencyA === undefined && currencyB === undefined && !invalidA && !invalidB) return []
    if (currencyA === currencyB && !invalidA && !invalidB) return []

    // An invalid label is never copied into the finding: the evidence says `invalid` in its place.
    const labels = {
      currency_a: invalidA ? 'invalid' : typeof a.currency === 'string' ? a.currency : null,
      currency_b: invalidB ? 'invalid' : typeof b.currency === 'string' ? b.currency : null,
    }
    const ratio = closeRatio(context, minSharedDates)
    const ratioEvidence = ratio === undefined
      ? { observed_ratio: null }
      : { observed_ratio: roundedRatio(ratio.logMedian), shared_dates: ratio.sharedDates }

    if (invalidA || invalidB) {
      // Deliberate downgrade to info, as for a missing label: a label the schema does not accept gives no
      // usable currency, so nothing proves the units differ. The price rules keep running on this pair
      // (`currenciesDiffer` is false), so a real gap still surfaces as CLOSE_DIVERGENCE next to this note.
      const describeSide = (dataset: MarketDataSet, invalid: boolean, currency: string | undefined): string =>
        invalid
          ? `${dataset.source} carries an invalid currency label`
          : currency === undefined
            ? `${dataset.source} carries no currency`
            : `${dataset.source} labels ${a.symbol} in ${currency}`
      const sides = invalidA && invalidB
        ? `${a.source} and ${b.source} both carry an invalid currency label for ${a.symbol}`
        : invalidA
          ? `${describeSide(a, true, currencyA)} for ${a.symbol}, and ${describeSide(b, false, currencyB)}`
          : `${describeSide(a, false, currencyA)}, but ${describeSide(b, true, currencyB)}`
      const fix = invalidA && invalidB ? 'both labels' : `the label of ${invalidA ? a.source : b.source}`
      return [
        finding('info', {
          explanation:
            `${sides}${describeRatio(a, b, ratio, minSharedDates)}. A valid currency label is a three-letter ` +
            `uppercase code such as USD, EUR or GBX (pence); the vendor spellings GBp and ZAc are also read. ` +
            `Without a valid label on both sides nothing proves the two series are in the same unit. Fix ${fix} ` +
            `before comparing prices.`,
          evidence: {
            reason: invalidA && invalidB ? 'currency_invalid_both' : invalidA ? 'currency_invalid_a' : 'currency_invalid_b',
            ...labels,
            ...ratioEvidence,
          },
        }),
      ]
    }

    if (currencyA === undefined || currencyB === undefined) {
      // Closes that already agree show one unit: when the ratio was measured (at least minSharedDates usable
      // dates) and the median of |a − b| / max(a, b) over those dates is within residualTolerance, the missing
      // label changes nothing a comparison can see, so nothing is reported (the usual case for Yahoo against
      // Alpha Vantage, which sends no currency). Equal closes cannot rule out two currencies close to parity;
      // the price rules keep running on this pair (`currenciesDiffer` is false), so any gap between the closes
      // still surfaces as CLOSE_DIVERGENCE. With fewer dates, or closes further apart, the note below stands.
      if (ratio !== undefined && medianResidual(ratio.logs, false, 1) <= residualTolerance) return []
      // Deliberate downgrade to info: one side has no currency, a completeness gap (the same reasoning as
      // CURRENCY_SUSPECT's currency_missing case), not proof that the units differ. The price rules keep
      // running on this pair, so a 100× gap still surfaces as CLOSE_DIVERGENCE next to this note.
      const [labelled, unlabelled, currency] = currencyA === undefined ? [b, a, currencyB!] : [a, b, currencyA]
      return [
        finding('info', {
          explanation:
            `${labelled.source} labels ${a.symbol} in ${currency}, but ${unlabelled.source} carries no currency` +
            `${describeRatio(a, b, ratio, minSharedDates)}. Nothing proves the two series are in the same unit: ` +
            `Alpha Vantage, for example, returns no currency, and London symbols read through it have been assumed ` +
            `to be GBP while the prices were in pence. Label ${unlabelled.source} before comparing prices.`,
          evidence: { reason: currencyA === undefined ? 'currency_missing_a' : 'currency_missing_b', ...labels, ...ratioEvidence },
        }),
      ]
    }

    const pair = SUB_UNIT_PAIRS.find(
      ({ subUnit, major }) =>
        (currencyA === subUnit && currencyB === major) || (currencyA === major && currencyB === subUnit),
    )
    if (pair === undefined) {
      return [
        finding(context.config.severity, {
          explanation:
            `${a.source} labels ${a.symbol} in ${currencyA} and ${b.source} in ${currencyB}: the two series are in ` +
            `different currencies, so their prices cannot be compared as they are, and the close and dividend-amount ` +
            `comparisons are skipped for this pair. A label can also be wrong on otherwise correct data. Convert one ` +
            `series, or fix the wrong label, before mixing the feeds in one pipeline.`,
          evidence: { reason: 'different_currency', ...labels },
        }),
      ]
    }

    const subUnitSource = currencyA === pair.subUnit ? a : b
    const labelText =
      `${a.source} labels ${a.symbol} in ${currencyA} and ${b.source} in ${currencyB}, a known sub-unit pair ` +
      `(1 ${pair.major} = ${pair.factor} ${pair.subUnit})`
    const subUnitEvidence = { ...labels, expected_factor: pair.factor, ...ratioEvidence }

    if (ratio === undefined) {
      // Deliberate downgrade to info when the two series share no date at all: INSUFFICIENT_OVERLAP already
      // reports (as critical) that nothing was compared, and nothing here suggests a wrong label. With at least
      // one shared date but fewer than minSharedDates usable ones, the pair keeps the configured severity, as before.
      const noSharedDate = context.shared.length === 0
      const severity = noSharedDate ? 'info' : context.config.severity
      const overlapText = noSharedDate
        ? 'the two series share no date'
        : `only ${countPositive(context)} shared date(s) have positive closes on both sides (minimum ${minSharedDates})`
      return [
        finding(severity, {
          explanation:
            `${labelText}, but ${overlapText}, so whether the closes are scaled as the labels say cannot be checked. ` +
            `Divide ${subUnitSource.source} by ${pair.factor} and verify the overlap before comparing.`,
          evidence: { reason: 'sub_unit_pair', ...subUnitEvidence },
        }),
      ]
    }

    // Close ratio measured as sub-unit side ÷ (major-unit side × factor), so the verdict is the same
    // whichever side is a: the log median only changes sign when a and b are swapped. This orientation
    // makes scaleTolerance 0.2 mean 80× to 120×, exactly CURRENCY_SCALE_SUSPECT's reading of "about 100×"
    // (the inverse, major × factor ÷ sub, would accept 83× to 125×).
    const majorOverSubLog = currencyA === pair.major ? ratio.logMedian : -ratio.logMedian
    const rescaled = Math.exp(-majorOverSubLog) / pair.factor
    if (Math.abs(rescaled - 1) <= scaleTolerance) {
      // The labels and the numbers agree within scaleTolerance, but the price rules stand down on this pair,
      // so the gap left once the sub-unit closes are divided by the factor is measured here: the median of
      // CLOSE_DIVERGENCE's per-date divergence over the same shared dates as the ratio. Above
      // residualTolerance (0.5% by default, configurable) the pair keeps the configured severity. Closes
      // rounded to two decimals in the major unit can exceed 0.5% on their own below about 0.50 (a rounding
      // error of up to 0.005 is 1% of 0.50; its median is about half that), so a pair of very low-priced
      // closes may need a larger threshold.
      const residual = medianResidual(ratio.logs, currencyA === pair.major, pair.factor)
      const rescaledText =
        `${labelText}; the closes differ by ${magnitude(ratio.logMedian)}× (median over ${ratio.sharedDates} ` +
        `shared dates), consistent with the ${pair.subUnit}/${pair.major} factor within scaleTolerance ${scaleTolerance}`
      if (residual > residualTolerance) {
        const residualPct = (residual * 100).toFixed(2)
        return [
          finding(context.config.severity, {
            explanation:
              `${rescaledText}. The labels match the ×${pair.factor} factor, but after dividing ` +
              `${subUnitSource.source} by ${pair.factor} the closes still differ by a median of ${residualPct}% ` +
              `(residualTolerance ${(residualTolerance * 100).toFixed(2)}%), the gap CLOSE_DIVERGENCE would report on ` +
              `two feeds in the same unit. Reconcile the rescaled series before mixing the feeds in one pipeline.`,
            evidence: { reason: 'sub_unit_residual', ...subUnitEvidence, median_residual_pct: Number((residual * 100).toFixed(3)) },
          }),
        ]
      }
      // Deliberate downgrade to info: the closes agree with the factor, and after rescaling their median gap is
      // within residualTolerance. The finding says how to rescale; it does not compare single dates.
      return [
        finding('info', {
          explanation:
            `${rescaledText}. Divide ${subUnitSource.source} by ${pair.factor} before comparing: after rescaling, ` +
            `the median gap between the closes is within residualTolerance ${residualTolerance}; single dates are not compared.`,
          evidence: { reason: 'sub_unit_pair', ...subUnitEvidence },
        }),
      ]
    }

    return [
      finding(context.config.severity, {
        explanation:
          `${labelText}, so the ${pair.subUnit} closes should be about ${pair.factor}× the ${pair.major} closes, but ` +
          `their median ratio across ${ratio.sharedDates} shared dates is ${ratioText(majorOverSubLog, -1)}×. The labels ` +
          `do not match the numbers, so one label is likely wrong (Yahoo has been reported labelling a pence series ` +
          `GBP). Check which feed's label matches its prices before rescaling either one.`,
        evidence: { reason: 'sub_unit_label_conflict', ...subUnitEvidence },
      }),
    ]

    function finding(severity: Severity, body: Pick<Finding, 'explanation' | 'evidence'>): Finding {
      return {
        rule: 'CURRENCY_MISMATCH',
        severity,
        action: actionForSeverity(severity),
        dimension: 'consistency',
        ...body,
      }
    }
  },
}

interface CloseRatio {
  /** Median over the usable shared dates of ln(close_a) − ln(close_b). */
  logMedian: number
  /** ln(close_a) − ln(close_b) on each usable shared date. */
  logs: number[]
  sharedDates: number
}

/**
 * Median close ratio a/b over shared dates with finite positive closes on both sides, in log space:
 * swapping a and b negates every term exactly, so the median only changes sign.
 * Undefined below `minSharedDates` usable dates.
 */
function closeRatio(context: CompareContext, minSharedDates: number): CloseRatio | undefined {
  const logs: number[] = []
  for (const { a: barA, b: barB } of context.shared) {
    if (!isPositive(barA.close) || !isPositive(barB.close)) continue
    logs.push(Math.log(barA.close) - Math.log(barB.close))
  }
  if (logs.length === 0 || logs.length < minSharedDates) return undefined
  return { logMedian: median(logs), logs, sharedDates: logs.length }
}

/**
 * Median over the usable shared dates of |s − m| / max(s, m), with s the sub-unit close divided by the
 * factor and m the major-unit close (CLOSE_DIVERGENCE's formula). With a factor of 1 it is the plain median
 * divergence of the two sides' closes, whichever side is a. Computed in log space, as
 * 1 − exp(−|ln s − ln m|), so it stays finite and in [0, 1] for extreme closes. Swapping a and b negates
 * every log exactly, so the value is the same whichever side is a.
 */
function medianResidual(logs: number[], aIsMajor: boolean, factor: number): number {
  const logFactor = Math.log(factor)
  return median(logs.map((log) => -Math.expm1(-Math.abs((aIsMajor ? -log : log) - logFactor))))
}

/** True for a currency label that is present: a non-empty string (it may still be invalid). */
function isPresent(currency: unknown): currency is string {
  return typeof currency === 'string' && currency !== ''
}

function countPositive(context: CompareContext): number {
  return context.shared.filter(({ a: barA, b: barB }) => isPositive(barA.close) && isPositive(barB.close)).length
}

function isPositive(value: number): boolean {
  return Number.isFinite(value) && value > 0
}

/** close_a / close_b to 4 decimals; null when it does not fit in a finite number. */
function roundedRatio(logMedian: number): number | null {
  const value = Number(Math.exp(logMedian).toFixed(4))
  return Number.isFinite(value) ? value : null
}

/** How many times larger one side's closes are than the other's (≥ 1), to 2 decimals. */
function magnitude(logMedian: number): string {
  return Math.exp(Math.abs(logMedian)).toFixed(2)
}

/** exp(sign × log) to 4 significant digits, for explanations. */
function ratioText(log: number, sign: 1 | -1): string {
  return Number(Math.exp(sign * log).toPrecision(4)).toString()
}

function describeRatio(a: MarketDataSet, b: MarketDataSet, ratio: CloseRatio | undefined, minSharedDates: number): string {
  if (ratio === undefined) {
    return ` (fewer than ${minSharedDates} shared dates with positive closes on both sides, so the close ratio was not measured)`
  }
  return `; across ${ratio.sharedDates} shared dates the median close ratio ${a.source}/${b.source} is ${ratioText(ratio.logMedian, 1)}`
}
