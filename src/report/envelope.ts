/**
 * Symbol and source for a report whose input failed schema validation (SCHEMA_INVALID).
 *
 * The input is raw: a JSON file keeps its own values, so `symbol` may be a number or `source` an
 * object. The published report schemas require strings, and the outputs (Markdown, HTML, the
 * history file name) treat them as strings. A raw value is used only when it is a non-empty
 * string; anything else gets the placeholder used when the field is missing. Other types are not
 * stringified: `123` or `{}` is not a symbol the input gave.
 */
export const UNKNOWN_SYMBOL = 'UNKNOWN'
export const UNKNOWN_SOURCE = 'unknown'

export function invalidInputEnvelope(raw: unknown): { symbol: string; source: string } {
  const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  return {
    symbol: nonEmptyString(record.symbol) ?? UNKNOWN_SYMBOL,
    source: nonEmptyString(record.source) ?? UNKNOWN_SOURCE,
  }
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}
