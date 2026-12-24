import { actionForSeverity, type Finding } from '../../report/types'
import { decimalsOf } from '../../rules/helpers'
import { median } from '../../rules/stats'
import type { CompareRule } from '../types'
import { currenciesDiffer } from '../currency'

/**
 * CLOSE_DIVERGENCE — the two sources systematically disagree on the close.
 *
 * Small per-date differences are normal (venues, snapshots, adjustment
 * timing). What matters is a SYSTEMATIC gap: the median daily divergence
 * across all shared dates beyond 0.5% means the feeds are not telling the
 * same story — typically different adjustment policies, different venues, or
 * a currency/scale mismatch. Documented systematically by Kibot against
 * Yahoo/Bloomberg, and by definition differences like fully-diluted vs basic
 * shares (MSTR on Yahoo).
 *
 * The median is 0 while more than half of the dates agree, so a stretch at
 * double the price (a split that only one feed applied) needs its own test:
 * `minRunDates` dates in a row more than `dateTolerancePct` apart, by a ratio
 * that moves no more than that from one date to the next. Feeds that only
 * close at different times are apart by a different amount every day. A date
 * that rounding explains does not count: old closes of a few cents, 0.064 in
 * one feed and 0.06 in the other.
 */
export const closeDivergence: CompareRule = {
  meta: {
    id: 'CLOSE_DIVERGENCE',
    severity: 'warning',
    dimension: 'consistency',
    description: 'Systematic close divergence between two sources across shared dates',
    defaultParams: {
      /** Median daily divergence (fraction) above which the sources systematically disagree. */
      medianTolerancePct: 0.005,
      /** Minimum shared dates required for the median to be meaningful. */
      minSharedDates: 10,
      /** Per-date divergence (fraction) that counts for a run, as in PRICE_DATE_MISMATCH, and the most its ratio may move per date. */
      dateTolerancePct: 0.02,
      /** Consecutive shared dates apart by a steady ratio that are systematic whatever the median: a trading week. */
      minRunDates: 5,
    },
    references: ['https://www.kibot.com/quality/data-comparison.html'],
  },

  check(a, b, context) {
    const { medianTolerancePct, minSharedDates } = context.config.params as {
      medianTolerancePct: number
      minSharedDates: number
    }
    // Added in 1.16: direct callers may still pass a params object without them.
    const defaults = closeDivergence.meta.defaultParams
    const dateTolerancePct = context.config.params.dateTolerancePct ?? defaults.dateTolerancePct!
    const minRunDates = context.config.params.minRunDates ?? defaults.minRunDates!
    // Two different currency labels: CURRENCY_MISMATCH owns this pair, the gap is a unit difference.
    if (currenciesDiffer(a, b)) return []
    const divergences = context.shared
      .map(({ date, a: barA, b: barB }) => {
        // Finite and positive on both sides, as in CURRENCY_MISMATCH: an infinite close would make the divergence NaN.
        if (!(Number.isFinite(barA.close) && barA.close > 0) || !(Number.isFinite(barB.close) && barB.close > 0)) return undefined
        return {
          date,
          divergence: Math.abs(barA.close - barB.close) / Math.max(barA.close, barB.close),
          logRatio: Math.log(barA.close) - Math.log(barB.close),
          rounded: isRounding(barA.close, barB.close),
        }
      })
      .filter((entry): entry is Divergence => entry !== undefined)
    if (divergences.length === 0) return []

    const medianDivergence = median(divergences.map((entry) => entry.divergence))
    const byMedian = divergences.length >= minSharedDates && medianDivergence > medianTolerancePct
    const run = byMedian ? [] : longestSteadyRun(divergences, dateTolerancePct)
    if (!byMedian && (run.length === 0 || run.length < minRunDates)) return []

    const worst = divergences.reduce((max, entry) => (entry.divergence > max.divergence ? entry : max))

    const finding: Finding = {
      rule: 'CLOSE_DIVERGENCE',
      severity: context.config.severity,
      action: actionForSeverity(context.config.severity),
      dimension: 'consistency',
      where: { date: worst.date },
      explanation:
        `${a.source} and ${b.source} disagree on ${a.symbol} closes ` +
        (byMedian
          ? `by a median of ${(medianDivergence * 100).toFixed(2)}% across ${divergences.length} shared dates `
          : `by a steady ratio on ${run.length} dates in a row, from ${run[0]!.date} to ${run.at(-1)!.date}, ` +
            `out of ${divergences.length} shared dates `) +
        `(worst: ${(worst.divergence * 100).toFixed(2)}% on ${worst.date}). Systematic divergence usually means ` +
        `different adjustment policies, different venues, or a currency/scale mismatch — reconcile before ` +
        `mixing the feeds in one pipeline.`,
      evidence: {
        median_divergence_pct: Number((medianDivergence * 100).toFixed(3)),
        shared_dates: divergences.length,
        worst_date: worst.date,
        worst_divergence_pct: Number((worst.divergence * 100).toFixed(3)),
        ...(byMedian ? {} : { run_dates: run.length, run_start: run[0]!.date, run_end: run.at(-1)!.date }),
      },
    }
    return [finding]
  },
}

interface Divergence {
  date: string
  divergence: number
  /** ln(close_a) − ln(close_b): swapping a and b only changes its sign. */
  logRatio: number
  rounded: boolean
}

/** Whether two closes differ by at most half the last decimal of the one with fewer (0.501: binary noise). */
function isRounding(a: number, b: number): boolean {
  return Math.abs(a - b) <= 0.501 * 10 ** -Math.min(decimalsOf(a), decimalsOf(b))
}

/** The longest run of consecutive dates more than `tolerance` apart whose ratio moves at most that much per date. */
function longestSteadyRun(entries: readonly Divergence[], tolerance: number): Divergence[] {
  let longest: Divergence[] = []
  let start = 0
  entries.forEach((entry, index) => {
    const previous = entries[index - 1]
    if (previous && Math.abs(entry.logRatio - previous.logRatio) > tolerance) start = index
    if (entry.divergence <= tolerance || entry.rounded) start = index + 1
    if (index + 1 - start > longest.length) longest = entries.slice(start, index + 1)
  })
  return longest
}
