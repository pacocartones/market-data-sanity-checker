import type { Finding, Severity } from '../report/types'

/**
 * sanity_score = max(0, 100 - Σ penalties).
 *
 * Bands: 90-100 reliable · 70-89 usable with caution · 40-69 suspicious ·
 * below 40 not fit for production.
 *
 * Penalty per rule fires ONCE per dataset at its highest severity — 847 bars
 * with the same defect must not drive the score below zero; the finding
 * carries `occurrences` instead.
 *
 * Changing in 2.0 (announced in 1.x, see docs/proposals/v2.0.md, Decisions): this table
 * becomes read-only, typed `readonly` and frozen, so code that mutates it (pushing, removing or
 * replacing entries, or assigning to it) stops working. Nothing changes in 1.x.
 */
export const SEVERITY_PENALTY: Record<Severity, number> = {
  critical: 40,
  warning: 15,
  info: 5,
}

/**
 * 100 minus the findings' penalties, floored at 0; it expects one finding per rule (a rule
 * that fired many times carries `occurrences`), so a rule listed twice would be penalized twice.
 */
export function computeSanityScore(findings: readonly Finding[]): number {
  const penalty = findings.reduce((sum, finding) => sum + SEVERITY_PENALTY[finding.severity], 0)
  return Math.max(0, 100 - penalty)
}

/**
 * Per-severity count of findings; it expects one finding per rule, so each count is a
 * number of distinct rules, not of occurrences.
 */
export function summarize(findings: readonly Finding[]): Record<Severity, number> {
  const summary: Record<Severity, number> = { critical: 0, warning: 0, info: 0 }
  for (const finding of findings) summary[finding.severity] = (summary[finding.severity] ?? 0) + 1
  return summary
}
