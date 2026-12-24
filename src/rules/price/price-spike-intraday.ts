import { actionForSeverity, type Finding } from '../../report/types'
import { downgradeSeverity } from '../helpers'
import { ROUNDING_SLACK } from './ohlc-inconsistent'
import { isHampelOutlier, mad, median } from '../stats'
import type { Bar } from '../../schema/market-data'
import type { Rule } from '../types'

/** A bad tick makes at least this share of its distance from the median in one session, and undoes it in the next. */
const OWN_MOVE_SHARE = 0.5

/**
 * PRICE_SPIKE_INTRADAY — the isolated bad tick.
 *
 * The signature of a corrupt tick is the inverted V: the close lands far
 * outside its neighbourhood and REVERTS the next session. Documented case:
 * Berkshire Hathaway BRK.A on 3-Jun-2024, when an NYSE/SIP glitch printed it
 * at $185.15 (~−99.97%) and the next session it was back at ~$621,000. A jump
 * that does NOT revert is a real regime change — that is RETURN_SPIKE /
 * SPLIT_NOT_ADJUSTED territory — not a corrupt tick.
 *
 * Detection: Hampel filter (median ± θ·1.4826·MAD) over the surrounding
 * closes, excluding the candidate itself, plus an explicit next-session
 * reversal check AND a minimum economic deviation: a bad tick is a gross
 * error, not a statistical wiggle. As an economic anchor, clearly-erroneous
 * rules bust single-stock trades 10% (price ≤ $25), 5% ($25–$50) or 3%
 * (> $50) away from the reference price (FINRA Rule 11892). Our default band
 * (10%) deliberately EXCEEDS even the loosest tier — and far exceeds the 3%
 * large-cap tier — because a false positive here blocks a real datum: better
 * to miss a borderline tick and leave it to RETURN_SPIKE (a warning at most) than to
 * cry wolf on a plausible move. The candidate must also be isolated: if the
 * previous bar is an outlier against the same neighbourhood, this is a
 * block-level shift (CURRENCY_SCALE_SUSPECT territory), not a tick. The first
 * and last bars are never candidates: an inverted V needs context on both
 * sides. Flat neighbourhoods (sigma = 0) are skipped: a perfectly flat series
 * is STALE_PRICE's problem, not ours.
 *
 * Severity is tiered per occurrence. Detection above only says "far outside
 * the neighbourhood, back inside the band the next session"; in a volatile
 * neighbourhood that band is wide, and real large moves pass it too. The
 * two-source calibration (calibration/README.md) found three such findings in
 * 24 large caps, each reported with the same close by both providers: closes
 * 10.3%, 12.8% and 19.2% below the neighbourhood median, followed by a partial
 * reversal (about 30% of the gap) or an overshoot (about 130%). Real moves, not
 * corrupt ticks. So the rule keeps its default severity (critical, block) only
 * for the gross, fully reverting tick, and degrades every other occurrence to
 * 'warning' (flag), on purpose:
 *   - gross: the close is at least `grossDeviationPct` (0.5) away from the
 *     median, a price halved or 1.5×. That is 2.6× the largest corroborated
 *     real move (19.2%) and 2.5× the 20% S&P 500 drop that halts all US
 *     trading for the day (Level 3 market-wide circuit breaker, Investor.gov);
 *     single stocks can move more, but a halving that undoes itself the next
 *     session is a print, not a market. The documented corrupt tick (BRK.A,
 *     99.97%) is twice the threshold.
 *   - fully reverted: the next close is within `reversalTolerancePct` (0.03)
 *     of the median, FINRA 11892's tightest clearly-erroneous tier (> $50): by
 *     the strictest standard the next session is back at the reference. The
 *     calibration cases left 7%–9% (partial reversal) or overshot by 6%.
 * A degraded finding still flags the datum; its explanation says it may be a
 * real move and should be checked against a second source.
 *
 * It goes down to 'info' when the close before or the next one is also more than
 * half that far (OWN_MOVE_SHARE): the peak of a climb of several days, or a fall that
 * mostly stays, like two of those three calibration cases. The cost: a bad close is only
 * 'info' too when a real move next to it made, or kept, most of the distance.
 *
 * A bad tick can also stay inside the bar: a high or a low that neither its
 * close nor the previous one comes near (the open is not asked, because a bad
 * open drags the high or the low with it). On 6-May-2010 orders ran into
 * stub quotes, such as a bid at a penny or an offer at $100,000, and trades more
 * than 60% away from the prices before the fall were broken afterwards (SEC
 * Release 34-63342). `rangeFactor` flags a high at least twice the higher of
 * the two closes, or a low at most half the lower: the halving that
 * `grossDeviationPct` already calls gross, and its mirror. Always a 'warning',
 * because thin stocks do trade that far and come back.
 */
export const priceSpikeIntraday: Rule = {
  meta: {
    id: 'PRICE_SPIKE_INTRADAY',
    block: 'price',
    severity: 'critical',
    dimension: 'accuracy',
    description: 'Isolated bad tick: close far outside its neighbourhood that reverts the next session, or high or low far from the rest of its bar',
    defaultParams: {
      /** Closes taken on each side of the candidate to build its neighbourhood. */
      window: 5,
      /** Hampel threshold: robust sigmas beyond which a close is an outlier. */
      theta: 3,
      /**
       * Minimum distance from the neighbourhood median, as a fraction of it.
       * Clearly-erroneous tiers for single-stock events are 10% (≤ $25),
       * 5% ($25–$50) and 3% (> $50) — FINRA Rule 11892. The 0.10 default
       * deliberately exceeds the large-cap tier: conservative by design
       * (better a missed borderline tick than a false positive that blocks a
       * real datum); below it a move is plausible noise left to RETURN_SPIKE.
       */
      minDeviationPct: 0.1,
      /**
       * Deviation from the neighbourhood median at or above which a reverting
       * tick stays critical (block); below it the finding is a warning (flag).
       * 0.5 (a price halved or 1.5×) is 2.6× the largest move both providers
       * reported in the two-source calibration (19.2%) and 2.5× the 20% S&P 500
       * drop that halts US trading for the day (Level 3 market-wide circuit
       * breaker, Investor.gov); the BRK.A bad tick (99.97%) is twice it.
       */
      grossDeviationPct: 0.5,
      /**
       * Largest distance of the next close from the neighbourhood median, as a
       * fraction of it, that counts as a full reversal (needed for critical).
       * 0.03 is FINRA Rule 11892's tightest clearly-erroneous tier (> $50): the
       * next session is back at the reference by the strictest standard. The
       * calibration's real moves left 7%–9% of the median, or overshot by 6%.
       */
      reversalTolerancePct: 0.03,
      /** A high this many times above, or a low this many times below, both its close and the previous one. */
      rangeFactor: 2,
    },
    references: [
      'https://www.thestack.technology/nyse-glitch-cause/',
      'https://real-statistics.com/time-series-analysis/stochastic-processes/hampel-filter-outliers/',
      'https://www.finra.org/rules-guidance/rulebooks/finra-rules/11892',
      'https://www.investor.gov/introduction-investing/investing-basics/glossary/stock-market-circuit-breakers',
      'https://www.govinfo.gov/content/pkg/FR-2010-11-24/pdf/2010-29614.pdf',
    ],
  },

  check(data, context) {
    const { window, theta, minDeviationPct, grossDeviationPct, reversalTolerancePct } = context.config
      .params as {
      window: number
      theta: number
      minDeviationPct: number
      grossDeviationPct: number
      reversalTolerancePct: number
    }
    // Added in 1.16: direct callers may still pass a params object without it.
    const rangeFactor = context.config.params.rangeFactor ?? priceSpikeIntraday.meta.defaultParams.rangeFactor!
    const findings: Finding[] = []
    const bars = data.bars

    // Before the closes: the report shows the first occurrence, and these are always gross.
    bars.forEach((bar, index) => {
      const near = [bar.close, bars[index - 1]?.close ?? bar.close].filter(isPrice)
      // A close outside [low, high] is OHLC_INCONSISTENT's: that bar is already blocked.
      const slack = ROUNDING_SLACK * Math.abs(bar.high)
      if (near.length === 0 || bar.close > bar.high + slack || bar.close < bar.low - slack) return
      const severity = downgradeSeverity(context.config.severity, 'warning')
      for (const field of ['high', 'low'] as const) {
        const value = bar[field]
        const reference = field === 'high' ? Math.max(...near) : Math.min(...near)
        if (!isPrice(value)) continue // PRICE_NONPOSITIVE's
        const times = field === 'high' ? value / reference : reference / value
        if (times < rangeFactor) continue
        // One price step can double a stock worth a cent, also after a reverse split rescaled it.
        if (Math.abs(value - reference) < 1.5 * priceStepBefore(bars, index, window, reference)) continue
        findings.push({
          rule: 'PRICE_SPIKE_INTRADAY',
          severity,
          action: actionForSeverity(severity),
          dimension: 'accuracy',
          where: { date: bar.timestamp },
          explanation:
            `The ${field} of ${value} is ${times.toFixed(1)} times ${field === 'high' ? 'above' : 'below'} ${reference}, the ` +
            `${field === 'high' ? 'higher' : 'lower'} of that session's close and the previous one. It may be a bad tick, ` +
            `like the stub-quote trades of 6-May-2010 that exchanges later broke, or a real trade in a thin market. ` +
            `Check this ${field} against a second source before using it.`,
          evidence: { [field]: value, reference_close: reference, times: Number(times.toFixed(2)) },
        })
      }
    })

    // First and last bars are never candidates: an inverted V needs context
    // on both sides, and the reversal check needs a next session anyway.
    for (let index = 1; index < bars.length - 1; index += 1) {
      const current = bars[index]!
      if (!Number.isFinite(current.close)) continue

      // Neighbourhood: up to `window` closes on each side, excluding the
      // candidate itself and any close that is non-positive or non-finite.
      const from = Math.max(0, index - window)
      const to = Math.min(bars.length - 1, index + window)
      const neighbourhood: number[] = []
      for (let offset = from; offset <= to; offset += 1) {
        if (offset === index) continue
        const close = bars[offset]!.close
        if (Number.isFinite(close) && close > 0) neighbourhood.push(close)
      }
      if (neighbourhood.length < 3) continue

      const center = median(neighbourhood)
      const sigma = 1.4826 * mad(neighbourhood, center)
      if (sigma === 0) continue // flat series: nothing is an outlier here
      if (!isHampelOutlier(neighbourhood, current.close, theta)) continue

      // Isolation: the previous bar must sit INSIDE the neighbourhood band.
      // If it is an outlier too, the candidate belongs to a block-level shift
      // (e.g. a pence/pounds scale change) — that is CURRENCY_SCALE_SUSPECT's
      // job, and it explains it better. A true bad tick is isolated.
      const previous = bars[index - 1]!
      if (Number.isFinite(previous.close) && isHampelOutlier(neighbourhood, previous.close, theta)) {
        continue
      }

      // A bad tick is a gross error, not a statistical wiggle: require a
      // minimum economic deviation (clearly-erroneous anchor, FINRA 11892 —
      // our 10% band deliberately exceeds the 3% large-cap tier).
      const deviationPct = Math.abs(current.close - center) / center
      if (deviationPct < minDeviationPct) continue

      // Reversal: the next session must be back inside the neighbourhood
      // range. A jump that holds is a regime change, not a bad tick.
      const next = bars[index + 1]
      if (!next || !Number.isFinite(next.close) || next.close <= 0) continue
      if (Math.abs(next.close - center) > theta * sigma) continue

      // Severity tier (see the rule JSDoc). Deliberate downgrade to 'warning':
      // only a gross deviation that fully reverts is the corrupt-tick
      // signature worth blocking; a 10%–30% move with a partial reversal is
      // what real large caps do, so it is flagged for a second-source check.
      const residualPct = Math.abs(next.close - center) / center
      const blockable = deviationPct >= grossDeviationPct && residualPct <= reversalTolerancePct
      const ownMove = Math.min(Math.abs(current.close - previous.close), Math.abs(current.close - next.close))
      const neighbourFar = !blockable && ownMove < OWN_MOVE_SHARE * Math.abs(current.close - center)
      const severity = blockable
        ? context.config.severity
        : downgradeSeverity(context.config.severity, neighbourFar ? 'info' : 'warning')

      findings.push({
        rule: 'PRICE_SPIKE_INTRADAY',
        severity,
        action: actionForSeverity(severity),
        dimension: 'accuracy',
        where: { date: current.timestamp },
        explanation: blockable
          ? `Close of ${current.close} sits far outside its neighbourhood (median ${center}) and reverted to ` +
            `${next.close} the next session — the classic signature of a bad tick / feed error (e.g. Berkshire ` +
            `BRK.A on 3-Jun-2024, printed at $185.15 by an NYSE glitch, back at ~$621,000 the next day). ` +
            `Block the datum and verify it against a second source before consuming it.`
          : `Close of ${current.close} sits ${(deviationPct * 100).toFixed(1)}% from its neighbourhood median ` +
            `(${center}) and the next session closed at ${next.close}, ${(residualPct * 100).toFixed(1)}% from ` +
            `the median. It may be a bad tick, but it may also be a real move: a corrupt tick is blocked only ` +
            `when it is at least ${grossDeviationPct * 100}% from the median and the next close is back within ` +
            `${reversalTolerancePct * 100}% of it. Check this close against a second source before using it.` +
            (neighbourFar
              ? ' (the close before or after it is also more than half that far, so a real move is more likely)'
              : ''),
        evidence: {
          close: current.close,
          neighborhood_median: center,
          deviation_pct: Number((deviationPct * 100).toFixed(2)),
          reverted_to: next.close,
          next_close_from_median_pct: Number((residualPct * 100).toFixed(2)),
        },
      })
    }

    return findings
  },
}

function isPrice(value: number): boolean {
  return Number.isFinite(value) && value > 0
}

/**
 * The smallest move up to bar `index`, in the range of the `window` bars before it or from one close to the
 * next: for a stock worth a few ticks, the tick. Not read from the whole series, nor from the bars after,
 * because an adjustment factor changes its size. Never more than `price`, which is at least one tick.
 */
function priceStepBefore(bars: readonly Bar[], index: number, window: number, price: number): number {
  let step = price
  for (let at = Math.max(0, index - window); at <= index; at += 1) {
    const { high, low, close } = bars[at]!
    const range = at === index ? 0 : high - low
    const change = Math.abs(close - (bars[at - 1]?.close ?? close))
    for (const move of [range, change]) if (move > 0 && move < step) step = move
  }
  return step
}
