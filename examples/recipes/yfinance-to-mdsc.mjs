#!/usr/bin/env node
// Turns a yfinance `Ticker.history(auto_adjust=False, actions=True).to_csv()` export into
// the mdsc JSON input, so the Dividends and Stock Splits columns (which the CSV ingester
// ignores) reach the dividend and split rules, and the currency is recorded.
//
// Usage: node yfinance-to-mdsc.mjs <history.csv> <SYMBOL> [CURRENCY] > dataset.json
//
// No dependencies: a yfinance CSV has no quoted fields, so splitting on commas is enough.
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

/** "2025-03-07 00:00:00-05:00" (exchange-local midnight) → "2025-03-07". */
const day = (value) => value.trim().slice(0, 10)

export function yfinanceCsvToMdsc(csvText, symbol, currency) {
  const [header, ...rows] = csvText.trim().split(/\r?\n/)
  const columns = header.split(',').map((name) => name.trim())
  const at = (name) => columns.indexOf(name)
  const bars = []
  const dividends = []
  const splits = []
  for (const row of rows) {
    const cells = row.split(',')
    const num = (name) => (at(name) === -1 ? undefined : Number(cells[at(name)]))
    const timestamp = day(cells[at('Date')])
    const bar = {
      timestamp,
      open: num('Open'),
      high: num('High'),
      low: num('Low'),
      close: num('Close'),
      volume: num('Volume'),
    }
    // mdsc's adjustmentFactor is adjusted_price / raw_price.
    const adjClose = num('Adj Close')
    if (adjClose !== undefined && bar.close) bar.adjustmentFactor = adjClose / bar.close
    bars.push(bar)
    const dividend = num('Dividends')
    if (dividend) dividends.push({ exDate: timestamp, amount: dividend, ...(currency ? { currency } : {}) })
    // yfinance writes the split ratio new/old (2.0 for a 2-for-1, 0.1 for a 1-for-10) and 0 otherwise.
    const ratio = num('Stock Splits')
    if (ratio) splits.push(ratio >= 1 ? { exDate: timestamp, numerator: ratio, denominator: 1 } : { exDate: timestamp, numerator: 1, denominator: 1 / ratio })
  }
  return { symbol, ...(currency ? { currency } : {}), source: 'yfinance', bars, dividends, splits }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [path, symbol, currency] = process.argv.slice(2)
  if (!path || !symbol) {
    process.stderr.write('usage: node yfinance-to-mdsc.mjs <history.csv> <SYMBOL> [CURRENCY]\n')
    process.exit(2)
  }
  const dataset = yfinanceCsvToMdsc(readFileSync(path, 'utf8'), symbol, currency)
  process.stdout.write(`${JSON.stringify(dataset, null, 2)}\n`)
}
