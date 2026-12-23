import { canonicalBarField, isKnownBarKey, isNumberedBarField } from './columns'
import { IngestError, type IngestOptions } from './csv'
import { normalizeTimestamp } from './timestamps'

/**
 * Renames alias keys (`date`, `o`, `Close`, ...; the map the CSV reader uses) to the canonical
 * bar fields. A canonical key already present wins over any alias for it, and the first alias in
 * key order wins over later ones, with the numbered names (`4. close`) last. Keys that are not aliases (`adjustmentFactor`, unknown keys)
 * pass through. A bar with only canonical keys is returned as it is.
 */
function canonicalizeBarKeys(record: Record<string, unknown>): Record<string, unknown> {
  const keys = Object.keys(record)
  const isAlias = (key: string) => {
    const canonical = canonicalBarField(key)
    return canonical !== undefined && canonical !== key
  }
  if (!keys.some(isAlias)) return record
  const result: Record<string, unknown> = {}
  // defineProperty, not assignment: a JSON key "__proto__" stays an ordinary key, as with a spread.
  const set = (key: string, value: unknown) =>
    Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true })
  for (const key of keys) {
    if (!isAlias(key)) set(key, record[key])
  }
  for (const key of [...keys.filter((key) => !isNumberedBarField(key)), ...keys.filter(isNumberedBarField)]) {
    if (!isAlias(key)) continue
    const canonical = canonicalBarField(key)!
    if (!Object.hasOwn(result, canonical)) set(canonical, record[key])
  }
  return result
}

/**
 * Maps alias keys to canonical bar fields, then normalizes the timestamp of every bar-shaped
 * entry (compact YYYYMMDD dates and plausible epoch seconds become ISO calendar dates — same contract as
 * the CSV ingester, shared via ./timestamps). Entries that are not objects
 * with a string/number timestamp pass through untouched: schema validation
 * downstream reports them with a clear message.
 */
function normalizeBarTimestamps(bars: unknown): unknown {
  if (!Array.isArray(bars)) return bars
  return bars.map((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return entry
    const record = canonicalizeBarKeys(entry as Record<string, unknown>)
    const timestamp = record.timestamp
    if (typeof timestamp !== 'string' && typeof timestamp !== 'number') return record
    return { ...record, timestamp: normalizeTimestamp(timestamp) }
  })
}

/**
 * Reports, once per file, the bar keys the reader does not use (neither a canonical bar field nor
 * an alias, e.g. `vwap` or `Adj Close`), as written and in first-seen order across all bars.
 * Mirrors the CSV reader's ignored-column report; nothing is reported when every key is read.
 */
function reportIgnoredBarKeys(bars: unknown, options: IngestOptions): void {
  if (options.onIgnoredColumns === undefined || !Array.isArray(bars)) return
  const ignored = new Set<string>()
  for (const entry of bars) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    for (const key of Object.keys(entry)) {
      if (!isKnownBarKey(key)) ignored.add(key)
    }
  }
  if (ignored.size > 0) options.onIgnoredColumns([...ignored])
}

/**
 * Parses JSON market data into the canonical dataset shape (unvalidated).
 * Accepts either a full dataset object with a `bars` field, or a bare array
 * of OHLCV bars (wrapped with symbol/source/currency from options). Bar keys may use the
 * same aliases as CSV headers (`date`, `o`, `c`, ...). Bar timestamps in
 * compact-date or epoch-seconds form are normalized to ISO calendar dates. Bar keys the reader
 * does not use are passed to `options.onIgnoredColumns` once per file.
 */
export function parseMarketDataJson(jsonText: string, options: IngestOptions = {}): unknown {
  let raw: unknown
  try {
    raw = JSON.parse(jsonText)
  } catch (error) {
    throw new IngestError(`Invalid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (Array.isArray(raw)) {
    reportIgnoredBarKeys(raw, options)
    return {
      symbol: options.symbol ?? 'UNKNOWN',
      ...(options.currency !== undefined ? { currency: options.currency } : {}),
      source: options.source ?? 'json',
      bars: normalizeBarTimestamps(raw),
    }
  }

  if (typeof raw === 'object' && raw !== null && 'bars' in raw) {
    const dataset = raw as Record<string, unknown>
    reportIgnoredBarKeys(dataset.bars, options)
    return {
      ...dataset,
      // The file's own symbol, source and currency win: the options are fallbacks.
      symbol: dataset.symbol ?? options.symbol ?? 'UNKNOWN',
      ...(dataset.currency === undefined && options.currency !== undefined ? { currency: options.currency } : {}),
      source: dataset.source ?? options.source ?? 'json',
      bars: normalizeBarTimestamps(dataset.bars),
    }
  }

  throw new IngestError(
    'JSON must be a market data object with a "bars" field or an array of OHLCV bars',
  )
}
