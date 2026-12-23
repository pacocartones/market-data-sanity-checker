import Papa from 'papaparse'
import { canonicalBarField, isNumberedBarField } from './columns'
import { normalizeTimestamp } from './timestamps'

export { normalizeTimestamp }

export class IngestError extends Error {
  override name = 'IngestError'
}

export interface IngestOptions {
  /**
   * Fallback symbol for input without one (a CSV, a JSON array of bars, a JSON dataset without
   * `symbol`). The ticker that a `yf.download()` CSV names in its header wins over it.
   */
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

/** Columns of a "long" export that say which symbol each row belongs to. */
const SYMBOL_COLUMNS = ['symbol', 'ticker']

/** An ISO date, alone or followed by a time. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?=$|[T ])/

interface TwoLevelHeader {
  /** One name per column: the index name ('' when it has none), then the price fields. */
  names: string[]
  /** Header rows after the first one, which papaparse returns as data. */
  extraRows: number
  symbol?: string
}

/**
 * The header of a `yf.download()` CSV, or undefined for any other file. Its columns have two
 * levels, named `Price` and `Ticker`, and pandas writes one row per level (`Ticker` first with
 * `group_by='ticker'`) and then a row with the index name only:
 *
 *   Price,Close,High,Low,Open,Volume
 *   Ticker,AAPL,AAPL,AAPL,AAPL,AAPL
 *   Date,,,,,
 *
 * pandas leaves that third row out, or blank, when the index has no name. A column added by the
 * user has no ticker. More than one ticker is an error: a dataset is one series.
 */
function readTwoLevelHeader(csvText: string): TwoLevelHeader | undefined {
  const [first = [], second = [], third = []] = Papa.parse<string[]>(csvText, { preview: 3, skipEmptyLines: true }).data
  const levels = `${first[0]?.trim()},${second[0]?.trim()}`
  if (levels !== 'Price,Ticker' && levels !== 'Ticker,Price') return undefined
  const [prices, tickerRow] = levels === 'Price,Ticker' ? [first, second] : [second, first]

  const tickers = [...new Set(tickerRow.slice(1).map((ticker) => ticker.trim()).filter(Boolean))]
  if (tickers.length > 1) {
    const named = tickers.slice(0, 5).join(', ') + (tickers.length > 5 ? ', ...' : '')
    throw new IngestError(
      `CSV has ${tickers.length} tickers (${named}) and mdsc checks one series per file. Write one CSV per ticker,` +
        ` for example in pandas: df.xs("${tickers[0]}", axis=1, level="Ticker").to_csv("${tickers[0]}.csv")`,
    )
  }

  const indexName = third[0]?.trim() ?? ''
  // A first bar with every price missing looks alike, but starts with its date.
  const hasIndexRow = third.slice(1).every((cell) => cell.trim() === '') && !ISO_DATE.test(indexName)
  return {
    names: [hasIndexRow ? indexName : '', ...prices.slice(1)],
    extraRows: hasIndexRow ? 2 : 1,
    ...(tickers[0] !== undefined ? { symbol: tickers[0] } : {}),
  }
}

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
 *
 * Layouts pandas writes are read when they leave no doubt, and are an error that says what to do
 * when they do: the header of `yf.download()` (see `readTwoLevelHeader`), a first column without
 * a name (the timestamp only if every value is an ISO date), and several symbols in one file.
 */
export function parseOhlcvCsv(csvText: string, options: IngestOptions = {}): unknown {
  const text = csvText.trim()
  const twoLevelHeader = readTwoLevelHeader(text)
  const extraRows = twoLevelHeader?.extraRows ?? 0
  const originalHeaders: string[] = []
  const result = Papa.parse<Record<string, unknown>>(text, {
    header: true,
    // Numbers are typed, timestamps are NOT: papaparse would turn an ISO datetime with a
    // zone ("2024-01-02T14:30:00.123Z") into a Date, which `normalizeTimestamp` then
    // stringified as a locale-dependent `Date#toString` (milliseconds lost, bars that
    // differ only by milliseconds becoming duplicates). Timestamps stay raw strings, and so do
    // a column without a name, which may hold them, and symbols such as 000020.
    dynamicTyping: (field) =>
      field !== '' && canonicalBarField(String(field)) !== 'timestamp' && !SYMBOL_COLUMNS.includes(String(field)),
    skipEmptyLines: true,
    transformHeader: (header, index) => {
      const name = (twoLevelHeader?.names[index] ?? header).trim()
      originalHeaders[index] = name
      return name.toLowerCase()
    },
  })
  const rows = result.data.slice(extraRows)

  const fields = result.meta.fields ?? []
  if (twoLevelHeader && rows.length === 0) {
    throw new IngestError('CSV has the header of yf.download() but no rows: the download returned no data')
  }
  if (fields.length === 0 || rows.length === 0) {
    throw new IngestError('CSV is empty or has no header row')
  }

  const fieldErrors = result.errors.filter((error) => error.type === 'FieldMismatch' && (error.row ?? 0) >= extraRows)
  if (fieldErrors.length > rows.length * MAX_FIELD_ERROR_RATIO) {
    const details = fieldErrors
      .slice(0, 3)
      .map((error) => `row ${error.row ?? '?'}: ${error.message}`)
      .join('; ')
    throw new IngestError(
      `CSV is structurally broken: ${fieldErrors.length} of ${rows.length} rows have a field-count mismatch` +
        ` (>${MAX_FIELD_ERROR_RATIO * 100}%). First errors — ${details}`,
    )
  }

  const plain = fields.map((field) => (isNumberedBarField(field) ? null : (canonicalBarField(field) ?? null)))
  // A numbered name ("4. close") is read only when no plain column holds the same field.
  const mapped = fields.map((field, index) => {
    const canonical = canonicalBarField(field) ?? null
    return plain[index] === null && plain.includes(canonical) ? null : canonical
  })
  const unnamedFirst = fields[0] === '' && !mapped.includes('timestamp')
  const undated = unnamedFirst ? rows.find((row) => !ISO_DATE.test(String(row[''] ?? ''))) : undefined
  if (unnamedFirst && undated === undefined) mapped[0] = 'timestamp'
  const missing = REQUIRED_FIELDS.filter((field) => !mapped.includes(field))
  if (undated !== undefined && missing.length === 1) {
    throw new IngestError(
      `CSV's first column has no name, and it is read as the date only when every value is an ISO date` +
        ` (YYYY-MM-DD). Found ${JSON.stringify(undated[''] ?? '')}. Name the column that holds the dates Date; if they are the` +
        ` index of a pandas DataFrame: df.to_csv("prices.csv", index_label="Date")`,
    )
  }
  if (missing.length > 0) {
    throw new IngestError(
      `CSV is missing required column(s): ${missing.join(', ')}. Found columns: ${fields.map((field) => field || '(unnamed)').join(', ')}`,
    )
  }

  const hasDividends = fields.includes(DIVIDENDS_COLUMN)
  const hasSplits = fields.includes(SPLITS_COLUMN)
  const dividends: Array<Record<string, unknown>> = []
  const splits: Array<Record<string, unknown>> = []

  const symbolColumn = fields.find((field) => SYMBOL_COLUMNS.includes(field))
  const symbolByDate = new Map<unknown, string>()
  let sharedDate: unknown

  const bars = rows.map((row) => {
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
    // Two symbols that share dates are two series. A symbol that changes from one date to the next is
    // not an error: it is how a renamed company looks. If both have a row for the day of the change,
    // that one date is left to TS_DUPLICATED.
    const symbol = symbolColumn === undefined ? '' : String(row[symbolColumn] ?? '').trim()
    if (symbolColumn !== undefined && symbol !== '' && bar.timestamp !== undefined) {
      const other = symbolByDate.get(bar.timestamp)
      if (other !== undefined && other !== symbol && (sharedDate ??= bar.timestamp) !== bar.timestamp) {
        const column = originalHeaders[fields.indexOf(symbolColumn)]
        throw new IngestError(
          `CSV has several symbols: ${other} and ${symbol} both have a row for ${String(sharedDate)} and ${String(bar.timestamp)}, and mdsc checks` +
            ` one series per file. Write one CSV per symbol, for example in pandas:` +
            ` for symbol, bars in df.groupby("${column}"): bars.to_csv(f"{symbol}.csv")`,
        )
      }
      symbolByDate.set(bar.timestamp, symbol)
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
    symbol: twoLevelHeader?.symbol ?? options.symbol ?? 'UNKNOWN',
    ...(options.currency !== undefined ? { currency: options.currency } : {}),
    source: options.source ?? 'csv',
    bars,
    ...(hasDividends ? { dividends } : {}),
    ...(hasSplits ? { splits } : {}),
  }
}
