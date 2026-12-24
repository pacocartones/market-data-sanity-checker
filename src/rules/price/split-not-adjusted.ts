import { actionForSeverity, type Finding, type Severity } from '../../report/types'
import type { Bar } from '../../schema/market-data'
import {
  decimalsOf,
  dividendExplainsJump,
  downgradeSeverity,
  matchSplitRatio,
  readRegisteredSplitJump,
  type RegisteredSplitJump,
  REGISTERED_SPLIT_WINDOW_DAYS,
  splitRatioLabel,
} from '../helpers'
import type { Rule } from '../types'

/** 3:2, the smallest common split, changes the volume of an unadjusted series by this much. */
const SUPPORTING_VOLUME_RATIO = 1.5

/** A fall of a third also happens for real, so on its own it does not prove a split: see the rule's JSDoc. */
const AMBIGUOUS_RATIO = '3:2'

/** The price step of a series, from the most decimals in its closes. */
function priceTick(bars: readonly Bar[]): number {
  return 10 ** -bars.reduce((most, { close }) => Math.max(most, decimalsOf(close)), 0)
}

/**
 * SPLIT_NOT_ADJUSTED — the flagship check.
 *
 * A one-session move matching a common split ratio (−50%, −66.7%, −75%… or
 * +100%, +400% for reverse splits) with NO split registered in the data is
 * almost always a vendor that logged the split but never adjusted historical
 * prices — the single most common source of phantom "crashes" in free market
 * data (documented cases: MOB.ST on Yahoo, BCAN in yfinance issue #2002).
 *
 * Supporting evidence: unadjusted feeds usually leave volume unadjusted too,
 * so volume often jumps by the same factor the price fell. It is cited only
 * when volume did move the other way, by SUPPORTING_VOLUME_RATIO or more.
 *
 * Two jumps have a simpler explanation than a split nobody registered:
 *   - a move of one price tick (0.01 to 0.02 is +100%), the smallest a price can make;
 *   - a dividend with its ex-date that day that leaves less than 7.5% unexplained
 *     (dividendExplainsJump). RETURN_SPIKE then judges what is left.
 *
 * A 3:2 nobody registered is a 'warning', not critical: a real fall of a third has the
 * same size, and a rise in volume alone does not tell them apart: it rises in a crash too.
 *
 * A registered split does not excuse the jump by itself: recording the split
 * and leaving the prices as they were is exactly what MOB.ST looked like. With
 * a split registered near the jump, the verdict depends on what the data says:
 *   - `adjustmentFactor` changes by the ratio of that split, alone or with a
 *     dividend of the same day: a correct raw series (Alpha Vantage's adjusted
 *     endpoint has this shape), so silence, whatever else moved the price that day;
 *   - the jump matches the split, and the factor is there but does not carry it: neither
 *     the price nor the factor is adjusted, so the configured severity;
 *   - it matches, and there is no factor: a raw series and an unadjusted one
 *     look the same. 'warning' on purpose, because raw prices with their split
 *     recorded are legitimate and must not be blocked;
 *   - it has the shape of another common split: the registered ratio is wrong,
 *     or a real move fell on the split day. One source cannot tell, so 'warning'.
 * An adjusted series has no jump, unless a real move of that size falls within
 * the window; the explanation cannot rule that out.
 */
export const splitNotAdjusted: Rule = {
  meta: {
    id: 'SPLIT_NOT_ADJUSTED',
    block: 'price',
    severity: 'critical',
    dimension: 'accuracy',
    description: 'Price jump matching a split ratio that the series does not account for (split not registered, or registered but not applied)',
    defaultParams: {
      /**
       * Max distance between the observed return and the split-implied
       * return, RELATIVE to the implied return (see matchSplitRatio): 0.05
       * accepts −47.5%…−52.5% for a 2:1. Split days carry elevated
       * volatility, so the band must scale with the jump — the old absolute
       * ±2pp missed real unadjusted splits that landed on noisy days.
       */
      tolerance: 0.05,
      /** A split registered within ±N days of the jump is compared with it. */
      splitWindowDays: REGISTERED_SPLIT_WINDOW_DAYS,
    },
    references: [
      'https://ranaroussi.github.io/yfinance/advanced/price_repair.html',
      'https://github.com/ranaroussi/yfinance/issues/2002',
    ],
  },

  check(data, context) {
    const { tolerance, splitWindowDays } = context.config.params as {
      tolerance: number
      splitWindowDays: number
    }
    const findings: Finding[] = []
    const tick = priceTick(data.bars)

    for (let index = 0; index < data.bars.length - 1; index += 1) {
      const previous = data.bars[index]!
      const current = data.bars[index + 1]!
      if (previous.close <= 0 || current.close <= 0) continue

      const observedReturn = current.close / previous.close - 1
      const ratio = matchSplitRatio(observedReturn, tolerance)
      const jump = readRegisteredSplitJump(previous, current, data, tolerance, splitWindowDays)
      if (jump.nearbyRatios.length > 0) {
        // In date order, like the rest of the jump: a newest-first file would turn a 2:1 into a 1:2.
        const commonRatio = matchSplitRatio(jump.jumpReturn, tolerance)
        const finding = judgeRegisteredSplit(jump, commonRatio, tolerance, context.config.severity)
        if (finding) findings.push(finding)
        continue
      }
      if (!ratio) continue
      // Half a tick of slack for binary rounding.
      if (Math.abs(current.close - previous.close) < 1.5 * tick) continue
      if (dividendExplainsJump(jump)) continue

      const volumeRatio =
        previous.volume && current.volume && previous.volume > 0
          ? current.volume / previous.volume
          : undefined
      const volumeAgrees =
        volumeRatio !== undefined &&
        (observedReturn < 0 ? volumeRatio >= SUPPORTING_VOLUME_RATIO : volumeRatio <= 1 / SUPPORTING_VOLUME_RATIO)
      const ambiguous = ratio === AMBIGUOUS_RATIO
      const severity = ambiguous ? downgradeSeverity(context.config.severity, 'warning') : context.config.severity

      findings.push({
        rule: 'SPLIT_NOT_ADJUSTED',
        severity,
        action: actionForSeverity(severity),
        dimension: 'accuracy',
        where: { date: current.timestamp },
        explanation:
          `Price moved ${(observedReturn * 100).toFixed(1)}% in one session, matching an unadjusted ${ratio} split, ` +
          `but no split is registered near this date. ` +
          (ambiguous
            ? `It may also be a real fall of about a third: look for a split in the issuer's announcements, or check ` +
              `the close in a second source.`
            : `Hypothesis: the vendor recorded the split without adjusting historical prices.`) +
          (volumeAgrees && !ambiguous
            ? ` Supporting evidence: volume moved ${volumeRatio.toFixed(1)}× in the opposite direction, as unadjusted feeds typically do.`
            : ''),
        evidence: {
          return: Number(observedReturn.toFixed(4)),
          hypothesized_ratio: ratio,
          previous_close: previous.close,
          close: current.close,
          ...(volumeRatio !== undefined ? { volume_ratio: Number(volumeRatio.toFixed(2)) } : {}),
        },
      })
    }

    return findings
  },
}

/** The verdict on a jump near a registered split; undefined when the data accounts for it. */
function judgeRegisteredSplit(
  jump: RegisteredSplitJump,
  commonRatio: string | undefined,
  tolerance: number,
  configured: Severity,
): Finding | undefined {
  const { before, after, jumpReturn, nearbyRatios, recognisableRatios, matchedRatio } = jump
  const factorChange =
    before.adjustmentFactor === undefined || after.adjustmentFactor === undefined
      ? undefined
      : after.adjustmentFactor / before.adjustmentFactor
  if (factorChange !== undefined && recognisableRatios.some((ratio) => Math.abs(factorChange / ratio - 1) <= tolerance)) {
    return undefined
  }

  const moved = `Price moved ${(jumpReturn * 100).toFixed(1)}% in one session`
  const prices = {
    return: Number(jumpReturn.toFixed(4)),
    previous_close: before.close,
    close: after.close,
  }
  const finding = (severity: Severity, explanation: string, evidence: Finding['evidence']): Finding => ({
    rule: 'SPLIT_NOT_ADJUSTED',
    severity,
    action: actionForSeverity(severity),
    dimension: 'accuracy',
    where: { date: after.timestamp },
    explanation,
    evidence: { ...prices, ...evidence },
  })

  if (matchedRatio === undefined) {
    if (!commonRatio) return undefined
    const registered = nearbyRatios.map(splitRatioLabel).join(', ')
    return finding(
      downgradeSeverity(configured, 'warning'),
      `${moved}, the size of a ${commonRatio} split, but the split registered near this date is ${registered}. ` +
        `Either the registered ratio is wrong, or a real move fell on the same day. Check the ratio in the ` +
        `issuer's announcement and the close in a second source.`,
      { hypothesized_ratio: commonRatio, registered_ratio: registered },
    )
  }

  const label = splitRatioLabel(matchedRatio)
  if (factorChange === undefined) {
    return finding(
      downgradeSeverity(configured, 'warning'),
      `${moved}, which is the ${label} split registered near this date: the prices before it are not adjusted. ` +
        `If you asked for raw prices this is expected, but apply the split before computing returns. If you asked ` +
        `for adjusted prices, the vendor recorded the split without applying it.`,
      { registered_ratio: label },
    )
  }

  return finding(
    configured,
    `${moved}, which is the ${label} split registered near this date, but adjustmentFactor changes by ` +
      `×${Number(factorChange.toFixed(4))} instead of ×${Number(matchedRatio.toFixed(4))}: neither the price nor ` +
      `the factor applies the split, so adjusted returns show a move that did not happen. Hypothesis: the vendor ` +
      `recorded the split without adjusting historical prices.`,
    { registered_ratio: label, factor_change: Number(factorChange.toFixed(4)) },
  )
}
