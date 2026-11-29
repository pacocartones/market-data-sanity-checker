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
 * DIVIDEND_MISMATCH stand down (`currenciesDiffer`), so this rule reports the unit
 * difference once. A label that `currencySchema` does not accept after that mapping is validated
 * as invalid: it counts as no usable currency and gives one info finding with `invalid` in place
 * of the label, which never reaches the finding.
 *
 * Severity is `warning`, not `critical`: a label can be wrong on otherwise correct
 * data, so the comparison is suspect, not proven meaningless.
 */
export const currencyMismatch: CompareRule = {
  meta: {
    id: 'CURRENCY_MISMATCH',
    severity: 'warning',
    dimension: 'consistency',
    description: 'The two sources carry different currencies, or one of them carries none',
    defaultParams: {
      /**
       * Tolerance around a sub-unit pair's factor: the close ratio, rescaled by the factor, must lie
       * within 1 ± scaleTolerance (0.2 ⇒ 80× to 120× for a ×100 pair), as in CURRENCY_SCALE_SUSPECT.
       */
      scaleTolerance: 0.2,
      /** Shared dates with positive closes on both sides needed to measure the close ratio (as INSUFFICIENT_OVERLAP). */
      minSharedDates: 5,
    },
    references: [
      'https://lists.gnucash.org/pipermail/gnucash-user/2025-March/115793.html',
      'https://lists.gnucash.org/pipermail/gnucash-user/2025-March/115797.html',
      'https://support.twelvedata.com/en/articles/12383853-why-are-some-securities-quoted-in-smaller-currency-units',
    ],
  },

  check(a, b, context) {
    const { scaleTolerance, minSharedDates } = context.config.params as {
      scaleTolerance: number
      minSharedDates: number
    }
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
      return [
        finding(context.config.severity, {
          explanation:
            `${labelText}, but only ${countPositive(context)} shared date(s) have positive closes on both sides ` +
            `(minimum ${minSharedDates}), so whether the closes are scaled as the labels say cannot be checked. ` +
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
      // Deliberate downgrade to info: the labels and the numbers agree within scaleTolerance. The finding
      // says how to rescale, not that the prices match: a gap inside the tolerance is not measured here.
      return [
        finding('info', {
          explanation:
            `${labelText}; the closes differ by ${magnitude(ratio.logMedian)}× (median over ${ratio.sharedDates} ` +
            `shared dates), consistent with the ${pair.subUnit}/${pair.major} factor within scaleTolerance ${scaleTolerance}. Divide ` +
            `${subUnitSource.source} by ${pair.factor} before comparing: this pair's closes are not compared further.`,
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
  return { logMedian: median(logs), sharedDates: logs.length }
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
