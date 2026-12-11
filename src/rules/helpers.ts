/**
 * Shared helpers for rules and the engines: the day length in milliseconds,
 * split-ratio matching, severity downgrades and the unknown-param warning.
 */

import { SEVERITY_ORDER, type Severity } from '../report/types'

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
  return SPLIT_RATIO_RETURNS.find(
    ({ impliedReturn }) =>
      Math.abs(actualReturn - impliedReturn) <= tolerance * Math.abs(impliedReturn) * (1 + 1e-9),
  )?.ratio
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
