import type { CompareRule } from './types'
import { symbolMismatch } from './rules/symbol-mismatch'
import { insufficientOverlap } from './rules/insufficient-overlap'
import { currencyMismatch } from './rules/currency-mismatch'
import { seriesTailTruncated } from './rules/series-tail-truncated'
import { closeDivergence } from './rules/close-divergence'
import { priceDateMismatch } from './rules/price-date-mismatch'
import { dividendMismatch } from './rules/dividend-mismatch'
import { splitMismatch } from './rules/split-mismatch'
import { volumeDivergence } from './rules/volume-divergence'

/**
 * The compare corpus. Guards first: identity and evidence before interpretation.
 *
 * Changing in 2.0 (announced in 1.x, see docs/proposals/v2.0.md, Decisions): this array
 * becomes read-only, typed `readonly` and frozen, so code that mutates it (pushing, removing or
 * replacing entries, or assigning to it) stops working. Nothing changes in 1.x. Rule ids must also match the v1 report schema's rule-id pattern
 * (`RULE_ID_PATTERN` in src/report/schema.ts, SCREAMING_SNAKE_CASE) from 2.0.
 */
export const compareRegistry: CompareRule[] = [
  symbolMismatch,
  insufficientOverlap,
  currencyMismatch,
  seriesTailTruncated,
  closeDivergence,
  priceDateMismatch,
  dividendMismatch,
  splitMismatch,
  volumeDivergence,
]
