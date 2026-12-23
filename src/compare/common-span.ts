import { DAY_MS } from '../rules/helpers'
import type { CompareContext } from './types'

type Alignment = Pick<CompareContext, 'shared' | 'onlyInA' | 'onlyInB'>

/**
 * Tells whether an ex-date falls outside the days the bars of BOTH sources
 * cover, for DIVIDEND_MISMATCH and SPLIT_MISMATCH: from the later of the two
 * first bars to the earlier of the two last bars, both days included.
 *
 * One source can be shorter only because less history was asked for, so an
 * event out there that it lacks is not a disagreement. Without such a stretch
 * (a source with no bars, or two that do not meet) nothing is outside, and
 * neither is an ex-date that does not parse: those events are still reported.
 * Days are UTC calendar days, as in the alignment (`dateKey` in ./engine.ts).
 */
export function outsideCommonSpan({ shared, onlyInA, onlyInB }: Alignment): (exDate: string) => boolean {
  const sharedDates = shared.map(({ date }) => date)
  const [firstA, lastA] = spanOf(sharedDates, onlyInA)
  const [firstB, lastB] = spanOf(sharedDates, onlyInB)
  const first = Math.max(firstA, firstB)
  const last = Math.min(lastA, lastB)
  if (first > last) return () => false
  return (exDate) => {
    const time = Date.parse(exDate)
    return time < first || time >= last + DAY_MS
  }
}

/** First and last day (UTC midnight, ms). Unparseable dates are skipped; with none left, [Infinity, -Infinity]. */
function spanOf(...lists: string[][]): [number, number] {
  let first = Infinity
  let last = -Infinity
  for (const dates of lists) {
    for (const date of dates) {
      const time = Date.parse(date)
      if (time < first) first = time
      if (time > last) last = time
    }
  }
  return [first, last]
}
