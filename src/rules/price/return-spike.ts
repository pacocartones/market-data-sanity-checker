import { actionForSeverity, type Finding } from '../../report/types'
import {
  dividendExplainsJump,
  downgradeSeverity,
  matchSplitRatio,
  readRegisteredSplitJump,
  REGISTERED_SPLIT_WINDOW_DAYS,
  splitRatioLabel,
} from '../helpers'
import { modifiedZScore } from '../stats'
import type { Rule } from '../types'

/**
 * A move this large stays at full severity even when it is not undone. It is the drop of an
 * unadjusted 5:4 split (MIN_RECOGNISABLE_RATIO), which SPLIT_NOT_ADJUSTED does not look for.
 */
const LARGE_MOVE_PCT = 0.2

/** A move is undone when the close after it keeps less than this share of it. */
const UNDONE_SHARE = 0.25

const isUndone = (start: number, moved: number, end: number): boolean =>
  Math.abs(end / start - 1) < UNDONE_SHARE * Math.abs(moved / start - 1)

/**
 * RETURN_SPIKE — statistical outlier detection on daily returns.
 *
 * Modified z-score (Iglewicz & Hoaglin): |M| > 3.5 flags returns no robust
 * model of the series can explain. Deliberately a WARNING, not a critical:
 * real crashes exist, and this tool flags for review — it never judges a move
 * to be impossible.
 *
 * Semantic dedup: returns matching a common split ratio, or the ratio of a
 * split registered near them, are skipped — that is SPLIT_NOT_ADJUSTED's job,
 * and it explains them better. With a dividend whose ex-date is that day, only the
 * move it leaves unexplained is judged, also when the whole drop has the size of a
 * split and SPLIT_NOT_ADJUSTED leaves it to the dividend.
 *
 * Dual gate: a spike must be BOTH statistically anomalous AND economically
 * large (|return| ≥ minReturnPct). Without the economic gate, every real
 * market panic (a −2.7% day in SPY) gets flagged, and a trust tool that
 * cries wolf on ordinary volatility loses credibility — the same philosophy
 * as PRICE_SPIKE_INTRADAY's clearly-erroneous band. Calibration on 50 real
 * Yahoo symbols (2026-07) confirmed the gate is needed.
 *
 * Severity tiering (2026-07-31 audit: 33 of the 50 clean symbols in our own
 * scoreboard were still penalized by ordinary earnings moves — the dual gate
 * alone was not enough): a spike with |z| ≥ fullSeverityZscore (5) OR
 * |return| ≥ fullSeverityReturnPct (8%) keeps the configured severity; a milder outlier (past the z > 3.5 and ≥ 4% gates but
 * below both caps) is deliberately degraded to 'info' — statistically
 * anomalous, but within ordinary earnings-move magnitude and not worth a
 * warning. The engine preserves this deliberate severity unless the user
 * overrides the rule's severity.
 *
 * Past the caps, a move that stays is far more often real than wrong, so it is
 * also 'info' unless one of these holds:
 *   - the next bar undoes it: its close is back within a quarter of the move
 *     (UNDONE_SHARE) of the price before it, less that day's dividend. The way
 *     back counts too, since at times only that leg passes the caps;
 *   - it is 20% or more (LARGE_MOVE_PCT);
 *   - it touches the latest bar, which has no next close to compare with.
 * The cost: two wrong closes in a row, and a wrong level of under 20% that stays,
 * are only 'info'.
 */

export const returnSpike: Rule = {
  meta: {
    id: 'RETURN_SPIKE',
    block: 'price',
    severity: 'warning',
    dimension: 'accuracy',
    description: 'Daily return is a robust statistical outlier (modified z-score) with no corporate action',
    defaultParams: {
      /** |modified z-score| above which a return is an outlier (Iglewicz & Hoaglin). */
      zscoreThreshold: 3.5,
      /** Minimum returns required before the statistics are meaningful. */
      minReturns: 10,
      /**
       * Split-ratio tolerance for the semantic dedup against SPLIT_NOT_ADJUSTED
       * (relative to the implied return — same contract as matchSplitRatio).
       */
      splitTolerance: 0.05,
      /**
       * Economic gate: minimum |return| to evaluate. Real market panics (−2.7%
       * days in index ETFs) are statistically anomalous but economically
       * ordinary — below ~4% a daily move needs no explanation.
       */
      minReturnPct: 0.04,
      /** |modified z-score| at or above which a spike keeps the rule's full severity. */
      fullSeverityZscore: 5,
      /** |return| at or above which a spike keeps the rule's full severity. */
      fullSeverityReturnPct: 0.08,
    },
    references: ['https://statsolvepro.com/outlier-detection-methods/'],
  },

  check(data, context) {
    const { zscoreThreshold, minReturns, splitTolerance, minReturnPct } = context.config.params as {
      zscoreThreshold: number
      minReturns: number
      splitTolerance: number
      minReturnPct: number
    }
    // Added in 1.9: direct callers may still pass a params object without them.
    const defaults = returnSpike.meta.defaultParams
    const fullSeverityZscore = context.config.params.fullSeverityZscore ?? defaults.fullSeverityZscore!
    const fullSeverityReturnPct = context.config.params.fullSeverityReturnPct ?? defaults.fullSeverityReturnPct!
    const { medianReturn, madReturn, returns } = context.profile
    if (returns.length < minReturns) return []

    const findings: Finding[] = []
    const latestTime = data.bars.reduce((latest, { timestamp }) => {
      const time = Date.parse(timestamp)
      return time > latest ? time : latest
    }, -Infinity)

    for (let index = 0; index < data.bars.length - 1; index += 1) {
      const previous = data.bars[index]!
      const current = data.bars[index + 1]!
      if (previous.close <= 0 || current.close <= 0) continue

      const observedReturn = current.close / previous.close - 1
      if (Math.abs(observedReturn) < minReturnPct) continue
      if (Math.abs(modifiedZScore(observedReturn, medianReturn, madReturn)) <= zscoreThreshold) continue
      const jump = readRegisteredSplitJump(
        previous,
        current,
        data,
        splitTolerance,
        REGISTERED_SPLIT_WINDOW_DAYS,
      )
      const { matchedRatio, nearbyRatios, jumpReturn, exDividendReturn, dividendThatDay } = jump
      // Near a registered split the ratio is read in date order, as SPLIT_NOT_ADJUSTED does.
      const splitSized = matchSplitRatio(nearbyRatios.length > 0 ? jumpReturn : observedReturn, splitTolerance)
      if (splitSized && !(nearbyRatios.length === 0 && dividendExplainsJump(jump))) continue
      if (matchedRatio !== undefined) continue
      // The smaller of the two: on adjusted prices the dividend is not in the move, and must not add to it.
      const judgedReturn =
        exDividendReturn !== undefined && Math.abs(exDividendReturn) < Math.abs(observedReturn)
          ? exDividendReturn
          : observedReturn
      const zScore = modifiedZScore(judgedReturn, medianReturn, madReturn)
      if (Math.abs(judgedReturn) < minReturnPct || Math.abs(zScore) <= zscoreThreshold) continue

      // Anti-cry-wolf tiering: past the gates but below BOTH full-severity
      // caps, the move is an ordinary earnings-scale outlier — degrade it to
      // 'info' so a warning keeps meaning "stop and look" (see rule JSDoc).
      const fullSeverity =
        Math.abs(zScore) >= fullSeverityZscore || Math.abs(judgedReturn) >= fullSeverityReturnPct
      const earlier = data.bars[index - 1]
      const next = data.bars[index + 2]
      const expectedClose = current.close / (1 + judgedReturn)
      const undone =
        (next !== undefined && isUndone(expectedClose, current.close, next.close)) ||
        (earlier !== undefined && isUndone(earlier.close, previous.close, current.close))
      // Either bar: in a newest-first file the latest one comes first. The slack is for 100 to 80, which is -0.19999….
      const touchesLatest = [previous, current].some(({ timestamp }) => Date.parse(timestamp) === latestTime)
      const suspicious = undone || touchesLatest || Math.abs(judgedReturn) >= LARGE_MOVE_PCT - 1e-9
      const severity = fullSeverity && suspicious ? context.config.severity : downgradeSeverity(context.config.severity, 'info')
      findings.push({
        rule: 'RETURN_SPIKE',
        severity,
        action: actionForSeverity(severity),
        dimension: 'accuracy',
        where: { date: current.timestamp },
        explanation:
          `Daily return of ${(observedReturn * 100).toFixed(1)}%` +
          (judgedReturn === observedReturn
            ? ''
            : `, ${(judgedReturn * 100).toFixed(1)}% after the dividend of that day,`) +
          ` is a statistical outlier (modified z-score ` +
          `${zScore.toFixed(1)}, threshold ${zscoreThreshold}) ` +
          (nearbyRatios.length > 0
            ? `and a ${nearbyRatios.map(splitRatioLabel).join(', ')} split is registered near this date. Part of it ` +
              `may be that split; the rest may be a real `
            : dividendThatDay
              ? `that the dividend registered that day does not explain. It may be a real `
              : `with no corporate action registered. It may be a real `) +
          `market move or a bad tick — verify against a second source before consuming it.` +
          (!fullSeverity
            ? ' (statistically anomalous but within ordinary earnings-move magnitude)'
            : suspicious
              ? ''
              : ' (the next close did not undo it, so a real move is more likely)'),
        evidence: {
          return: Number(observedReturn.toFixed(4)),
          modified_zscore: Number(zScore.toFixed(2)),
        },
      })
    }

    return findings
  },
}
