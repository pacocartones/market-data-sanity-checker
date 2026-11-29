import Papa from 'papaparse'
import { canonicalBarField } from './columns'
import { normalizeTimestamp } from './timestamps'

export { normalizeTimestamp }

export class IngestError extends Error {
  override name = 'IngestError'
}

export interface IngestOptions {
  /** Fallback symbol for input without one (a CSV, a JSON array of bars, a JSON dataset without `symbol`). */
  symbol?: string
  /** Fallback source name, used the same way as `symbol`. */
  source?: string
  /**
   * Trading currency (ISO 4217, e.g. USD, GBX) for input without one. A CSV cannot carry a
   * currency, so this is the only way to record it; a JSON dataset's own `currency` wins.
   */
  currency?: string
  /**
   * Called once per file with the names (as written in the file) that the reader does not use:
   * CSV headers such as `Adj Close` or `Capital Gains`, or JSON bar keys that are neither bar
   * fields nor their aliases, such as `vwap`. Not called when every column or key is used.
   */
  onIgnoredColumns?: (columns: string[]) => void
}

/** Event columns (yfinance `history()` layout), matched case-insensitively like the bar aliases. */
const DIVIDENDS_COLUMN = 'dividends'
const SPLITS_COLUMN = 'stock splits'

/**
 * A yfinance `Stock Splits` value is the ratio new shares / old shares (2.0 for a 2-for-1,
 * 0.5 for a 1-for-2, 0.0 on days without a split). The schema's split is `numerator`-for-
 * `denominator` with the same direction (ratio = numerator / denominator), so a ratio r ≥ 1
 * becomes r-for-1 and r < 1 becomes 1-for-(1/r), rounded to a whole number when 1/r is one up
 * to floating-point noise (0.1 → 1-for-10, not 1-for-9.999999999999998).
 *
 * A negative or non-numeric value is passed on as the numerator (flag, don't delete): schema
 * validation then reports it instead of the split vanishing.
 */
function splitFromRatio(exDate: unknown, ratio: unknown): Record<string, unknown> {
  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) {
    return { exDate, numerator: ratio, denominator: 1 }
  }
  const inverse = 1 / ratio
  const rounded = Math.round(inverse)
  return { exDate, numerator: 1, denominator: Math.abs(inverse - rounded) < 1e-9 ? rounded : inverse }
}

/** True for an empty cell or a zero, which yfinance writes on days without an event. */
function isNoEvent(value: unknown): boolean {
  return value === null || value === undefined || value === '' || value === 0
}

const REQUIRED_FIELDS = ['timestamp', 'open', 'high', 'low', 'close'] as const

/**
 * Share of rows with a field-count mismatch (papaparse TooFewFields /
 * TooManyFields) above which the CSV is treated as structurally broken.
 */
const MAX_FIELD_ERROR_RATIO = 0.1

/**
 * Parses a CSV of OHLCV bars into the canonical dataset shape (unvalidated —
 * schema validation happens downstream, and plausibility is the rules
 * engine's job, not the parser's).
 *
 * Two deliberate decisions (2026-07-31 audit):
 * - Ragged rows: papaparse reports TooFewFields/TooManyFields in
 *   `result.errors`. A few ragged rows are tolerated — the affected fields
 *   simply land missing/undefined and schema validation flags those bars —
 *   but when MORE than 10% of rows have a field-count mismatch the file is
 *   structurally broken (wrong delimiter, shifted columns) and we throw an
 *   IngestError naming the first offending rows instead of ingesting garbage.
 * - Timestamps pass through `normalizeTimestamp`: compact YYYYMMDD dates and
 *   plausible epoch seconds become ISO calendar dates; anything else is kept
 *   raw. A missing timestamp stays ABSENT (never the literal string
 *   'undefined') so schema validation fails with a clear required-field
 *   message pointing at the real gap.
 */
export function parseOhlcvCsv(csvText: string, options: IngestOptions = {}): unknown {
  const originalHeaders: string[] = []
  const result = Papa.parse<Record<string, unknown>>(csvText.trim(), {
    header: true,
    // Numbers are typed, timestamps are NOT: papaparse would turn an ISO datetime with a
    // zone ("2024-01-02T14:30:00.123Z") into a Date, which `normalizeTimestamp` then
    // stringified as a locale-dependent `Date#toString` (milliseconds lost, bars that
    // differ only by milliseconds becoming duplicates). Timestamps stay raw strings.
    dynamicTyping: (field) => canonicalBarField(String(field)) !== 'timestamp',
    skipEmptyLines: true,
    transformHeader: (header, index) => {
      originalHeaders[index] = header.trim()
      return header.trim().toLowerCase()
    },
  })

  const fields = result.meta.fields ?? []
  if (fields.length === 0 || result.data.length === 0) {
    throw new IngestError('CSV is empty or has no header row')
  }

  const fieldErrors = result.errors.filter((error) => error.type === 'FieldMismatch')
  if (fieldErrors.length > result.data.length * MAX_FIELD_ERROR_RATIO) {
    const details = fieldErrors
      .slice(0, 3)
      .map((error) => `row ${error.row ?? '?'}: ${error.message}`)
      .join('; ')
    throw new IngestError(
      `CSV is structurally broken: ${fieldErrors.length} of ${result.data.length} rows have a field-count mismatch` +
        ` (>${MAX_FIELD_ERROR_RATIO * 100}%). First errors — ${details}`,
    )
  }

  const mapped = fields.map((field) => canonicalBarField(field) ?? null)
  const missing = REQUIRED_FIELDS.filter((field) => !mapped.includes(field))
  if (missing.length > 0) {
    throw new IngestError(
      `CSV is missing required column(s): ${missing.join(', ')}. Found columns: ${fields.join(', ')}`,
    )
  }

  const hasDividends = fields.includes(DIVIDENDS_COLUMN)
  const hasSplits = fields.includes(SPLITS_COLUMN)
  const dividends: Array<Record<string, unknown>> = []
  const splits: Array<Record<string, unknown>> = []

  const bars = result.data.map((row) => {
    const bar: Record<string, unknown> = {}
    fields.forEach((field, index) => {
      const canonical = mapped[index]
      const value = row[field]
      if (canonical && value !== null && value !== undefined && value !== '') {
        bar[canonical] = value
      }
    })
    // Missing timestamps stay absent; normalizeTimestamp never sees them.
    if (bar.timestamp !== undefined && bar.timestamp !== null) {
      bar.timestamp = normalizeTimestamp(bar.timestamp)
    }
    // One event per non-zero value. The ex-date is the row's timestamp as the bar keeps it, so the
    // rules place the event on that row's bar (a date-only ex-date would be read as UTC midnight,
    // which falls before an exchange-local midnight such as 00:00:00-05:00).
    const dividend = row[DIVIDENDS_COLUMN]
    if (hasDividends && !isNoEvent(dividend)) {
      dividends.push({
        exDate: bar.timestamp,
        amount: dividend,
        ...(options.currency !== undefined ? { currency: options.currency } : {}),
      })
    }
    const ratio = row[SPLITS_COLUMN]
    if (hasSplits && !isNoEvent(ratio)) splits.push(splitFromRatio(bar.timestamp, ratio))
    return bar
  })

  const ignored = fields
    .map((field, index) => ({ field, original: originalHeaders[index] ?? field }))
    .filter(({ field }, index) => mapped[index] === null && field !== DIVIDENDS_COLUMN && field !== SPLITS_COLUMN)
    .map(({ original }) => original || '(unnamed)')
  if (ignored.length > 0) options.onIgnoredColumns?.(ignored)

  return {
    symbol: options.symbol ?? 'UNKNOWN',
    ...(options.currency !== undefined ? { currency: options.currency } : {}),
    source: options.source ?? 'csv',
    bars,
    ...(hasDividends ? { dividends } : {}),
    ...(hasSplits ? { splits } : {}),
  }
}
