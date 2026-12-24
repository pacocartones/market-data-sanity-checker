import { actionForSeverity, type Finding } from '../../report/types'
import type { Bar } from '../../schema/market-data'
import type { Rule } from '../types'

const samePrices = (a: Bar, b: Bar): boolean => a.close === b.close && a.high === b.high && a.low === b.low

/**
 * STALE_PRICE — timeliness check for frozen feeds.
 *
 * The exact same high, low and close repeated for several consecutive sessions
 * while volume keeps printing is the signature of a stale or frozen feed, not a
 * flat market. The close alone is not enough: a cheap stock with a coarse tick
 * often closes at the same price while its range moves. A run where every bar has
 * volume 0 is excused — that pattern matches a legitimate trading halt, not a stuck
 * feed — while absent volume data cannot prove a halt, so it still counts as
 * suspicious, but the text does not claim that it traded. NaN prices never compare
 * equal, so they break runs instead of extending them. A close of zero is left to
 * PRICE_NONPOSITIVE, which reports every bar of the run; a negative one can be a real rate or spread.
 *
 * The halt excuse has a limit. A zero-volume run longer than maxHaltSessions is
 * reported, by default at `info` (review, don't block): a frozen feed can print volume 0 every
 * day, as in yfinance #2966, where Santiago stocks stayed at their 2026-07-17
 * close for weeks. The default of 10 sessions is the longest summary trading
 * suspension the SEC may order on its own (Exchange Act §12(k)(1)(A), "not
 * exceeding 10 business days"). Exchanges can suspend longer, which is why
 * this case is `info`, not a warning (issue #59). It keeps the configured severity
 * when the series shows the session before the run trading at that same close: that is
 * the shape of the Santiago freeze (incidents/santiago-daily-bars-frozen-at-pre-migration-close.md).
 * Up to maxHaltSessions, that freeze and a halt look the same, and neither is reported.
 */
export const stalePrice: Rule = {
  meta: {
    id: 'STALE_PRICE',
    block: 'price',
    severity: 'warning',
    dimension: 'timeliness',
    description: 'Identical high, low and close repeated for several sessions',
    defaultParams: {
      /** Consecutive identical bars (high, low and close) required to flag a run as stale. */
      consecutiveSessions: 3,
      /** A zero-volume run longer than this is no longer excused as a halt: `info`, or the rule's severity right after a traded session at that close. */
      maxHaltSessions: 10,
    },
    references: [
      'https://github.com/ranaroussi/yfinance/issues/2966',
      'https://www.law.cornell.edu/uscode/text/15/78l',
      'https://eodhd.com/financial-academy/fundamental-analysis-examples/real-time-market-data-reliability-stale-price-detection-rest-fallback-and-websocket-recovery',
    ],
  },

  check(data, context) {
    const { consecutiveSessions, maxHaltSessions } = context.config.params as {
      consecutiveSessions: number
      maxHaltSessions: number
    }
    const findings: Finding[] = []
    const bars = data.bars

    let runStart = 0
    for (let index = 1; index <= bars.length; index += 1) {
      if (index < bars.length && samePrices(bars[runStart]!, bars[index]!)) continue

      const sessions = index - runStart
      const run = bars.slice(runStart, index)
      const traded = run.some((bar) => bar.volume === undefined || bar.volume > 0)
      const hasVolume = run.some((bar) => bar.volume !== undefined && bar.volume > 0)
      const first = bars[runStart]!
      const last = bars[index - 1]!
      if (first.close === 0) {
        // PRICE_NONPOSITIVE's job: see above.
      } else if (sessions >= consecutiveSessions && traded) {
        findings.push({
          rule: 'STALE_PRICE',
          severity: context.config.severity,
          action: actionForSeverity(context.config.severity),
          dimension: 'timeliness',
          where: { date: last.timestamp },
          explanation:
            `The close was exactly ${last.close}, with the same high and low, for ${sessions} consecutive sessions ` +
            `(${first.timestamp} → ${last.timestamp})` +
            (hasVolume
              ? ` while trading volume was present. Hypothesis: a stale or frozen feed repeating the last known ` +
                `price, not a genuinely flat market — `
              : `, and no volume shows that it traded. It may be a stale or frozen feed repeating the last known ` +
                `price, a trading halt, or a price that is held fixed, such as a pegged currency — `) +
            `verify data freshness against the source before consuming these bars.`,
          evidence: {
            sessions,
            close: last.close,
            from: first.timestamp,
            to: last.timestamp,
          },
        })
      } else if (!traded && sessions > maxHaltSessions && sessions >= consecutiveSessions) {
        const lastTraded = bars[runStart - 1]
        const frozenAtLastTrade =
          lastTraded !== undefined &&
          lastTraded.close === first.close &&
          (lastTraded.volume === undefined || lastTraded.volume > 0)
        const severity = frozenAtLastTrade ? context.config.severity : 'info'
        findings.push({
          rule: 'STALE_PRICE',
          severity,
          action: actionForSeverity(severity),
          dimension: 'timeliness',
          where: { date: last.timestamp },
          explanation:
            `The close was exactly ${last.close} with volume 0 for ${sessions} consecutive sessions ` +
            `(${first.timestamp} → ${last.timestamp}), longer than the ${maxHaltSessions} sessions a trading halt ` +
            `is assumed to last. It may be a long suspension, or a frozen feed printing volume 0. Check the ` +
            `exchange's notices for a suspension before trusting these bars.`,
          evidence: {
            sessions,
            close: last.close,
            from: first.timestamp,
            to: last.timestamp,
            zero_volume: true,
          },
        })
      }

      runStart = index
    }

    return findings
  },
}
