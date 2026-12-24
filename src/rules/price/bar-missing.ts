import { actionForSeverity, type Finding } from '../../report/types'
import { weekdaysBetween } from '../calendar'
import { downgradeSeverity } from '../helpers'
import type { Rule } from '../types'

/** Closures of the Shanghai and Shenzhen exchanges for a long holiday in recent years, in Mon–Fri days. */
const CHINA_HOLIDAY_WEEKDAYS = { min: 5, max: 6 }

/**
 * Whether a gap can be one of the two long holidays of the Shanghai (.SS) and
 * Shenzhen (.SZ) exchanges: National Day, always with 1 October in it, or the Lunar
 * New Year, whose first day falls between 21 January and 20 February.
 */
function mayBeChinaHoliday(symbol: string, from: number, to: number, weekdays: number): boolean {
  if (weekdays < CHINA_HOLIDAY_WEEKDAYS.min || weekdays > CHINA_HOLIDAY_WEEKDAYS.max) return false
  if (!/\.(SS|SZ)$/i.test(symbol)) return false
  const year = new Date(to).getUTCFullYear()
  const nationalDay = Date.UTC(year, 9, 1)
  return (from < nationalDay && nationalDay < to) || (from < Date.UTC(year, 1, 20) && Date.UTC(year, 0, 21) < to)
}

/**
 * BAR_MISSING — completeness check for absent trading days.
 *
 * A gap of a full trading week (5+ Mon–Fri days) between consecutive bars is
 * too long to be explained by weekends plus exchange holidays. Entire daily
 * rows silently absent from the feed is a documented vendor failure mode
 * (yfinance price-repair docs: 1COV.DE, 0316.HK); the alternative hypothesis
 * is a trading halt the vendor never recorded. Mainland China is the exception:
 * its exchanges do close that long twice a year, so a gap there at those dates is `info`.
 *
 * Only adjacent pairs with parseable, ordered timestamps are judged —
 * out-of-order bars are TS_UNORDERED's job, not ours.
 */
export const barMissing: Rule = {
  meta: {
    id: 'BAR_MISSING',
    block: 'price',
    severity: 'warning',
    dimension: 'completeness',
    description: 'Gap of a full trading week or more between consecutive bars',
    defaultParams: {
      /** Missing Mon–Fri days between two bars that flags the gap (a full trading week). */
      minMissingWeekdays: 5,
    },
    references: [
      'https://ranaroussi.github.io/yfinance/advanced/price_repair.html',
      'https://english.sse.com.cn/start/trading/schedule/',
      'https://www.szse.cn/English/services/trading/calendar/',
    ],
  },

  check(data, context) {
    const { minMissingWeekdays } = context.config.params as { minMissingWeekdays: number }
    const findings: Finding[] = []

    for (let index = 0; index < data.bars.length - 1; index += 1) {
      const previous = data.bars[index]!
      const current = data.bars[index + 1]!

      const from = Date.parse(previous.timestamp)
      const to = Date.parse(current.timestamp)
      if (Number.isNaN(from) || Number.isNaN(to) || to <= from) continue

      const gapWeekdays = weekdaysBetween(previous.timestamp, current.timestamp)
      if (gapWeekdays < minMissingWeekdays) continue

      const holiday = mayBeChinaHoliday(data.symbol, from, to, gapWeekdays)
      const severity = holiday ? downgradeSeverity(context.config.severity, 'info') : context.config.severity
      findings.push({
        rule: 'BAR_MISSING',
        severity,
        action: actionForSeverity(severity),
        dimension: 'completeness',
        where: { date: current.timestamp },
        explanation:
          `${gapWeekdays} weekdays elapsed between ${previous.timestamp} and ${current.timestamp} with no bar ` +
          `recorded` +
          (holiday
            ? `. The Shanghai and Shenzhen exchanges close this long for the Lunar New Year and National Day: ` +
              `check the exchange's calendar. If it was open, the hypothesis is `
            : ` — too long to be explained by weekends and exchange holidays. Hypothesis: `) +
          `a vendor data gap (entire daily rows silently absent is a documented feed failure) or an unrecorded ` +
          `trading halt. Reconstruct the gap from smaller intervals or cross-check a second source before consuming the series.`,
        evidence: {
          gap_weekdays: gapWeekdays,
          from: previous.timestamp,
          to: current.timestamp,
        },
      })
    }

    return findings
  },
}
