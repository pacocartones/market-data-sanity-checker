/**
 * Report model: the stable output contract of the tool (since v0.1).
 */

export type Severity = 'critical' | 'warning' | 'info'

/** What to do with the flagged datum: block it, flag it, or send it to manual review. */
export type RecommendedAction = 'block' | 'flag' | 'review'

/** DAMA-DMBOK data quality dimensions — the vocabulary data engineers already speak. */
export type QualityDimension =
  | 'completeness'
  | 'validity'
  | 'accuracy'
  | 'consistency'
  | 'timeliness'
  | 'uniqueness'

/**
 * Deterministic severity ranking (critical < warning < info), shared by the
 * rules engine, the compare engine and the CLI to sort findings and evaluate
 * gating thresholds.
 */
export const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, warning: 1, info: 2 }

/**
 * Severity → recommended action. Fixed mapping: the action is the severity's
 * consequence. Both engines set every reported finding's action from it, and
 * rules use {@link actionForSeverity} so a direct `rule.check()` call returns
 * the same pair the engine would report.
 */
export const ACTION_FOR_SEVERITY: Record<Severity, RecommendedAction> = {
  critical: 'block',
  warning: 'flag',
  info: 'review',
}

/** The recommended action for a severity (see {@link ACTION_FOR_SEVERITY}). */
export function actionForSeverity(severity: Severity): RecommendedAction {
  return ACTION_FOR_SEVERITY[severity]
}

export interface Finding {
  /** Stable rule identifier, e.g. SPLIT_NOT_ADJUSTED. */
  rule: string
  severity: Severity
  action: RecommendedAction
  dimension: QualityDimension
  /** Where in the dataset the problem lives (e.g. { date: '2024-06-03' }). */
  where?: Record<string, string | number>
  /** Human-readable explanation with the causal hypothesis and the evidence behind it. */
  explanation: string
  evidence?: Record<string, unknown>
  /** URLs to the real-world incident or literature justifying the rule's threshold. */
  references?: string[]
  /** How many times this rule fired; a rule reports once per dataset. */
  occurrences?: number
}

/**
 * A finding as the engines put it in a report: {@link Finding} with `references` and
 * `occurrences` always present. Both rule engines already set them on every finding; the CLI's
 * `SCHEMA_INVALID` finding does not yet (it has no `references`, and `occurrences` only when
 * there is more than one issue).
 *
 * Added in 1.x so code can adopt it early; nothing uses it yet. In 2.0, `SanityReport.findings`
 * and `ComparisonReport.findings` become `ReportedFinding[]` (code that builds reports by hand
 * then adds the two fields), while `rule.check()` keeps returning `Finding`, so custom rules
 * need no change (docs/proposals/v2.0.md, C4).
 */
export interface ReportedFinding extends Finding {
  references: string[]
  occurrences: number
}

export interface SanityReport {
  symbol: string
  source: string
  sanity_score: number
  findings: Finding[]
  /**
   * Per-severity count of DISTINCT rules that fired — not occurrences.
   * A rule that flags 847 bad bars appears once in `findings` and counts once
   * here; the 847 lives in that finding's `occurrences`.
   */
  summary: Record<Severity, number>
  generated_at: string
}
