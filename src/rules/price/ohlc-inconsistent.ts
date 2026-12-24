import { actionForSeverity, type Finding } from '../../report/types'
import type { Rule } from '../types'

/** Relative to the high: far above binary rounding, far below any price tick. */
const ROUNDING_SLACK = 1e-9

/** Exchanges quote with four decimals at most; adjusted prices have more. */
const isQuoted = (price: number): boolean => Number(price.toFixed(4)) === price

/**
 * Whether one price is the other rounded to 32 bits, as when only the close of an adjusted bar
 * was. Two quoted prices never are: at 750,000 a 32-bit float cannot hold a cent, and a close
 * one cent below the low is a real error.
 */
const isSameIn32Bits = (a: number, b: number): boolean =>
  (Math.fround(a) === b || Math.fround(b) === a) && !(isQuoted(a) && isQuoted(b))

/**
 * OHLC_INCONSISTENT — the four prices of a bar must satisfy low ≤ open ≤ high
 * and low ≤ close ≤ high. Real feeds break this: Yahoo delivered 2020.OL bars
 * with Close < Low after a double price adjustment (documented in yfinance's
 * price-repair notes). Differences below ROUNDING_SLACK do not count: applying an
 * adjustment factor leaves some near 1e-16 (the AAPL case of yfinance #2857), and
 * real dirty data is gross. Nor do those of a price rounded to 32 bits
 * (isSameIn32Bits). Bars with any non-finite field are skipped: that is
 * PRICE_NONPOSITIVE's job.
 */
export const ohlcInconsistent: Rule = {
  meta: {
    id: 'OHLC_INCONSISTENT',
    block: 'price',
    severity: 'critical',
    dimension: 'validity',
    description: 'high < low, or open/close outside the [low, high] range',
    defaultParams: {},
    references: [
      'https://ranaroussi.github.io/yfinance/advanced/price_repair.html',
      'https://github.com/ranaroussi/yfinance/issues/2857',
    ],
  },

  check(data, context) {
    const findings: Finding[] = []

    for (const bar of data.bars) {
      const { open, high, low, close } = bar
      if (![open, high, low, close].every(Number.isFinite)) continue

      const base = {
        rule: 'OHLC_INCONSISTENT',
        severity: context.config.severity,
        action: actionForSeverity(context.config.severity),
        dimension: 'validity',
        where: { date: bar.timestamp },
        evidence: { open, high, low, close },
      } as const

      const slack = ROUNDING_SLACK * Math.abs(high)
      const isBelow = (a: number, b: number) => a < b - slack && !isSameIn32Bits(a, b)
      if (isBelow(high, low)) {
        findings.push({
          ...base,
          explanation:
            `High (${high}) is below low (${low}) on the same bar, which is structurally impossible: ` +
            `the session's highest trade cannot print below its lowest. ` +
            `Hypothesis: swapped or misaligned columns in the vendor feed. ` +
            `Block this bar and re-fetch it from the source.`,
        })
      }
      if (isBelow(open, low) || isBelow(high, open)) {
        findings.push({
          ...base,
          explanation:
            `Open (${open}) lies outside the session's [low, high] range ([${low}, ${high}]), ` +
            `which is impossible for a real opening trade. ` +
            `Hypothesis: a vendor adjustment bug — Yahoo's 2020.OL incident delivered prices outside ` +
            `their own range after a double adjustment. Block this bar and re-fetch it from the source.`,
        })
      }
      if (isBelow(close, low) || isBelow(high, close)) {
        findings.push({
          ...base,
          explanation:
            `Close (${close}) lies outside the session's [low, high] range ([${low}, ${high}]), ` +
            `which is impossible for a real closing trade. ` +
            `Hypothesis: a vendor adjustment bug — Yahoo's 2020.OL incident delivered Close < Low ` +
            `after a double adjustment. Block this bar and re-fetch it from the source.`,
        })
      }
    }

    return findings
  },
}
