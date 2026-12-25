/**
 * Shared helpers for rules and the engines: the day length in milliseconds,
 * split-ratio matching (common and registered), severity downgrades and the unknown-param warning.
 */

import { SEVERITY_ORDER, type Severity } from '../report/types'
import type { Bar, MarketDataSet } from '../schema/market-data'

/** Milliseconds in one 24-hour day: the unit for day windows in rules and comparisons. */
export const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The less severe of a rule's configured severity and a deliberate downgrade
 * target. Rules that downgrade some occurrences use it so a downgrade never
 * raises the severity: with `severity: 'info'` configured, a `'warning'`
 * downgrade stays `'info'`. Through the engine a configured severity is forced
 * anyway; this keeps direct `rule.check()` calls consistent with it.
 */
export function downgradeSeverity(configured: Severity, target: Severity): Severity {
  return SEVERITY_ORDER[target] > SEVERITY_ORDER[configured] ? target : configured
}

/**
 * The decimals a price is written with. Seven significant digits, because
 * Yahoo's 32-bit prices print 0.02 as 0.019999999552965164.
 */
export function decimalsOf(price: number): number {
  const [mantissa = '', exponent = '0'] = String(Number(Number(price).toPrecision(7))).split('e')
  return (mantissa.split('.')[1] ?? '').length - Number(exponent)
}

/**
 * Common split ratios and the one-session price return they imply when the
 * series has NOT been adjusted (a 2:1 split shows as a −50% "crash").
 * Reverse splits included: a 1:5 reverse split shows as +400%.
 */
const SPLIT_RATIO_RETURNS: ReadonlyArray<{ ratio: string; impliedReturn: number }> = [
  { ratio: '2:1', impliedReturn: -0.5 },
  { ratio: '3:1', impliedReturn: -2 / 3 },
  { ratio: '3:2', impliedReturn: -1 / 3 },
  { ratio: '4:1', impliedReturn: -0.75 },
  { ratio: '5:1', impliedReturn: -0.8 },
  { ratio: '7:1', impliedReturn: -6 / 7 },
  { ratio: '10:1', impliedReturn: -0.9 },
  { ratio: '20:1', impliedReturn: -0.95 },
  { ratio: '1:2 (reverse)', impliedReturn: 1 },
  { ratio: '1:5 (reverse)', impliedReturn: 4 },
  { ratio: '1:8 (reverse)', impliedReturn: 7 },
  { ratio: '1:10 (reverse)', impliedReturn: 9 },
  { ratio: '1:20 (reverse)', impliedReturn: 19 },
]

/**
 * If `actualReturn` matches the return implied by a common split ratio,
 * returns that ratio label; otherwise undefined.
 *
 * Contract (changed 2026-07-31, audit wave 1): `tolerance` is RELATIVE to the
 * split-implied return — a match requires
 * `|actualReturn − impliedReturn| ≤ tolerance × |impliedReturn|`.
 * Split days carry elevated volatility, so the previous absolute band
 * silently disabled the match on real data: a 2:1 split landing on a −5% day
 * shows −52.5% (outside the old ±2pp), and a 1:10 reverse on a +2% day shows
 * +920% (outside any fixed band around +900%). A relative band scales with
 * the jump: 0.05 accepts −47.5%…−52.5% for a 2:1 and +855%…+945% for a 1:10.
 *
 * The `(1 + 1e-9)` slack absorbs binary floating-point error at the band edge
 * (47.5/100 − 1 evaluates 2e-17 outside the exact 2:1 band) without changing
 * the economics of the match.
 */
export function matchSplitRatio(actualReturn: number, tolerance: number): string | undefined {
  return SPLIT_RATIO_RETURNS.find(({ impliedReturn }) => isImpliedReturn(actualReturn, impliedReturn, tolerance))
    ?.ratio
}

/** The relative band described in matchSplitRatio, for one implied return. */
function isImpliedReturn(actualReturn: number, impliedReturn: number, tolerance: number): boolean {
  return Math.abs(actualReturn - impliedReturn) <= tolerance * Math.abs(impliedReturn) * (1 + 1e-9)
}

/** Default distance, in calendar days, between a jump and a registered split that may be behind it. */
export const REGISTERED_SPLIT_WINDOW_DAYS = 3

/**
 * Smallest registered split (5:4, or 4:5 in reverse) recognised by the size of
 * the jump. A smaller one moves the price less than 20%, which an ordinary
 * market move on an ADJUSTED series can imitate; vendors also record spin-offs
 * as splits near 1:1 (see SPLIT_RATIO_IMPROBABLE).
 */
export const MIN_RECOGNISABLE_RATIO = 1.25

/** Two consecutive bars in date order, read against the splits registered near them. */
export interface RegisteredSplitJump {
  before: Bar
  after: Bar
  /** Close-to-close return in date order. */
  jumpReturn: number
  /** Ratios (new shares per old share) registered near `after`; empty when there is none. */
  nearbyRatios: number[]
  /**
   * The ratios a jump or a factor can be recognised by: 5:4 or more, the splits of one day together,
   * and either with the dividend of those days when adjustmentFactor carries both.
   */
  recognisableRatios: number[]
  /** The recognisable ratio that the jump matches, if any. */
  matchedRatio?: number
  /** Whether a dividend has its ex-date on the day of `after`. */
  dividendThatDay: boolean
  /**
   * The return left once the price before is taken ex-dividend. Undefined without a dividend that day,
   * when its currency is not the series' one, or when its amount is not below that price.
   */
  exDividendReturn?: number
}

/**
 * Largest move left after the dividend of the day for the dividend to explain a split-sized drop. Real
 * special dividends of 30% to 50% stay below it at 1% to 5% daily volatility; a wider band only hides more splits.
 */
const MAX_UNEXPLAINED_RETURN = 0.075

/** Whether the dividend of the day accounts for a drop that has the size of a split. */
export function dividendExplainsJump({ exDividendReturn }: RegisteredSplitJump): boolean {
  return exDividendReturn !== undefined && Math.abs(exDividendReturn) < MAX_UNEXPLAINED_RETURN
}

/**
 * Compares the move between two consecutive bars with the splits registered
 * within `windowDays` of it. Splits with the same ex-date also count multiplied
 * together: they take effect in one session. The pair is read in date order, so
 * a newest-first series does not turn a 2:1 split into a 1:2 one.
 *
 * A dividend near the split moves the price and the factor too: with an 8% one,
 * a correct 4:1 carries 0.23, not 0.25. It counts only when the factor shows it.
 */
export function readRegisteredSplitJump(
  previous: Bar,
  current: Bar,
  data: Pick<MarketDataSet, 'splits' | 'dividends' | 'currency'>,
  tolerance: number,
  windowDays: number,
): RegisteredSplitJump {
  const reversed = Date.parse(current.timestamp) < Date.parse(previous.timestamp)
  const [before, after] = reversed ? [current, previous] : [previous, current]
  const jumpReturn = after.close / before.close - 1
  const jumpTime = Date.parse(after.timestamp)

  // Written so that a NaN date is never "near".
  const isNear = (exDate: string) => Math.abs(Date.parse(exDate) - jumpTime) <= windowDays * DAY_MS

  const nearbyRatios: number[] = []
  const ratioOfDay = new Map<string, number>()
  for (const { exDate, numerator, denominator } of data.splits ?? []) {
    const ratio = numerator / denominator
    if (!isNear(exDate)) continue
    if (!(ratio > 0 && Number.isFinite(ratio))) continue
    nearbyRatios.push(ratio)
    const day = exDate.slice(0, 10)
    ratioOfDay.set(day, (ratioOfDay.get(day) ?? 1) * ratio)
  }
  const recognisableRatios = [...nearbyRatios, ...ratioOfDay.values()].filter(
    (ratio) => ratio >= MIN_RECOGNISABLE_RATIO || ratio <= 1 / MIN_RECOGNISABLE_RATIO,
  )

  // Only near a split: parsing every dividend date for every pair of bars is slow on a long history.
  const dividend =
    nearbyRatios.length === 0
      ? 0
      : (data.dividends ?? []).reduce(
          (sum, { exDate, amount }) => (isNear(exDate) && amount > 0 ? sum + amount : sum),
          0,
        )
  if (dividend > 0 && before.adjustmentFactor && after.adjustmentFactor) {
    const factorChange = after.adjustmentFactor / before.adjustmentFactor
    // 1: the split is already in the prices, so the factor and the jump show only the dividend.
    for (const ratio of [...recognisableRatios, 1]) {
      // The amount may be per share before the split or after it.
      for (const amount of [dividend, dividend * ratio]) {
        const withDividend = ratio / (1 - amount / before.close)
        if (!(withDividend > 0 && Math.abs(factorChange / withDividend - 1) <= tolerance)) continue
        // A reverse split and a dividend can cancel out (4:5 and 20%): then an unchanged factor proves nothing.
        if (ratio !== 1 && Math.abs(1 / withDividend - 1) <= tolerance) continue
        if (ratio === 1 && !isImpliedReturn(jumpReturn, 1 / withDividend - 1, tolerance)) continue
        recognisableRatios.push(withDividend)
      }
    }
  }
  const jumpDay = after.timestamp.slice(0, 10)
  const paidThatDay = (data.dividends ?? []).filter(({ exDate, amount }) => exDate.slice(0, 10) === jumpDay && amount > 0)
  const comparable = paidThatDay.every(
    ({ currency }) => currency === undefined || data.currency === undefined || currency === data.currency,
  )
  const paid = comparable ? paidThatDay.reduce((sum, { amount }) => sum + amount, 0) : 0
  const matchedRatio = recognisableRatios.find((ratio) => isImpliedReturn(jumpReturn, 1 / ratio - 1, tolerance))
  return {
    before,
    after,
    jumpReturn,
    nearbyRatios,
    recognisableRatios,
    dividendThatDay: paidThatDay.length > 0,
    ...(matchedRatio === undefined ? {} : { matchedRatio }),
    ...(paid > 0 && paid < before.close ? { exDividendReturn: after.close / (before.close - paid) - 1 } : {}),
  }
}

/** `2:1`, `1.5:1` or `1:8 (reverse)`, for a ratio given as new shares per old share. */
export function splitRatioLabel(ratio: number): string {
  const round = (value: number) => Number(value.toFixed(4))
  return ratio >= 1 ? `${round(ratio)}:1` : `1:${round(1 / ratio)} (reverse)`
}

/** (rule id, key) pairs already warned about in this process, so a loop over many datasets warns once. */
const warnedUnknownParams = new Set<string>()

/**
 * Warns, through `process.emitWarning` (code `MDSC_UNKNOWN_PARAM`), about each
 * override param key the rule's `defaultParams` does not have, once per
 * (rule id, key) per process. A config file already rejects such keys
 * (`loadConfig`); a config passed to the SDK directly has ignored them silently
 * and still does, so a misspelled key keeps the default. From 2.0 it is rejected
 * like in the config file (docs/proposals/v2.0.md).
 */
export function warnUnknownParams(
  ruleId: string,
  params: Record<string, number> | undefined,
  defaults: Record<string, number>,
): void {
  if (!params) return
  const validKeys = Object.keys(defaults)
  for (const key of Object.keys(params)) {
    if (validKeys.includes(key)) continue
    const seen = JSON.stringify([ruleId, key])
    if (warnedUnknownParams.has(seen)) continue
    warnedUnknownParams.add(seen)
    const catalog =
      validKeys.length > 0
        ? `Valid params: ${validKeys.join(', ')}`
        : `Rule "${ruleId}" has no configurable params`
    process.emitWarning(
      `Unknown param "${key}" for rule "${ruleId}" in the config passed to the SDK. ${catalog}. ` +
        'It is ignored for now and the default is used; from 2.0 it is rejected, as in a config file.',
      { code: 'MDSC_UNKNOWN_PARAM' },
    )
  }
}

/** Rule ids already warned about in this process, per registry: each function has its own valid ids. */
const warnedUnknownRules = new WeakMap<object, Set<string>>()

/**
 * The same for override ids that are not in the engine's registry (code `MDSC_UNKNOWN_RULE`), once
 * per function and id, in one warning per call. An id of the other engine counts as unknown: it
 * does nothing here, and a config file rejects it too.
 */
export function warnUnknownRules(
  overrides: Record<string, unknown> | undefined,
  rules: readonly { meta: { id: string } }[],
): void {
  const warned = warnedUnknownRules.get(rules) ?? new Set<string>()
  warnedUnknownRules.set(rules, warned)
  const validIds = rules.map((rule) => rule.meta.id)
  const unknown = Object.keys(overrides ?? {}).filter((id) => !validIds.includes(id) && !warned.has(id))
  if (unknown.length === 0) return
  for (const id of unknown) warned.add(id)
  process.emitWarning(
    `Unknown rule id(s) in the config passed to the SDK: ${unknown.map((id) => JSON.stringify(id)).join(', ')}. Valid ids here: ${validIds.join(', ')}. ` +
      'checkMarketData takes only the ids of "rules" in a config file, and compareDatasets only those of "compareRules". ' +
      'Unknown ids are ignored for now; from 2.0 they are rejected, as in a config file.',
    { code: 'MDSC_UNKNOWN_RULE' },
  )
}
