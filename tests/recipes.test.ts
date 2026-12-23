import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { checkMarketData } from '../src/checker'
import { ingestFile } from '../src/ingest/index'
import { marketDataSetSchema } from '../src/schema/market-data'
// @ts-expect-error plain .mjs script without type declarations
import { yfinanceCsvToMdsc } from '../examples/recipes/yfinance-to-mdsc.mjs'

/**
 * Keeps docs/recipes.md honest: every sample in examples/recipes/ goes through the same
 * path as `mdsc check --file` (ingestFile → marketDataSetSchema → checkMarketData), and the
 * recipe transformations are re-run against their committed outputs.
 */

const RECIPES = fileURLToPath(new URL('../examples/recipes/', import.meta.url))
const recipe = (name: string) => join(RECIPES, name)
const samples = readdirSync(RECIPES).filter((name) => /\.(csv|json)$/.test(name)).sort()

describe('examples/recipes samples', () => {
  it('has the samples the recipes document', () => {
    expect(samples).toEqual([
      'alphavantage-daily-sorted.csv',
      'alphavantage-daily.csv',
      'bars-array.json',
      'pandas-alphavantage.csv',
      'yfinance-download.csv',
      'yfinance-history.csv',
      'yfinance-history.json',
    ])
  })

  it.each(samples)('%s ingests and validates as the CLI does', async (name) => {
    const raw = await ingestFile(recipe(name), { symbol: 'DEMO' })
    const parsed = marketDataSetSchema.safeParse(raw)
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues)).toBe(true)
    if (!parsed.success) return
    expect(parsed.data.bars).toHaveLength(10)
    const report = checkMarketData(parsed.data)
    expect(report.summary.critical).toBe(0)
  })

  it('the yfinance CSV keeps the timezone-aware Date column verbatim', async () => {
    const parsed = marketDataSetSchema.parse(await ingestFile(recipe('yfinance-history.csv')))
    expect(parsed.bars[0]).toMatchObject({ timestamp: '2025-03-03 00:00:00-05:00', close: 50.6 })
  })

  it('the yfinance CSV is read with its currency, dividends and splits, and only Adj Close is ignored', async () => {
    const ignored: string[][] = []
    const raw = await ingestFile(recipe('yfinance-history.csv'), {
      symbol: 'DEMO',
      currency: 'USD',
      onIgnoredColumns: (columns) => ignored.push(columns),
    })
    const parsed = marketDataSetSchema.parse(raw)
    expect(parsed.currency).toBe('USD')
    expect(parsed.dividends).toEqual([{ exDate: '2025-03-07 00:00:00-05:00', amount: 0.25, currency: 'USD' }])
    expect(parsed.splits).toEqual([])
    expect(ignored).toEqual([['Adj Close']])
    expect(checkMarketData(parsed).findings).toEqual([])
  })

  it('the yf.download() CSV names its own symbol and holds the same bars as the history() CSV', async () => {
    const download = marketDataSetSchema.parse(await ingestFile(recipe('yfinance-download.csv')))
    const history = marketDataSetSchema.parse(await ingestFile(recipe('yfinance-history.csv')))
    expect(download.symbol).toBe('DEMO')
    expect(download.bars).toEqual(history.bars.map((bar) => ({ ...bar, timestamp: bar.timestamp.slice(0, 10) })))
  })

  it('the pandas export of the Alpha Vantage JSON holds the same bars as its CSV', async () => {
    const pandas = marketDataSetSchema.parse(await ingestFile(recipe('pandas-alphavantage.csv')))
    const direct = marketDataSetSchema.parse(await ingestFile(recipe('alphavantage-daily.csv')))
    expect(pandas.bars).toEqual(direct.bars)
  })

  it('the bars array is read with --currency as recipe 3 shows, without wrapping it', async () => {
    const raw = await ingestFile(recipe('bars-array.json'), { symbol: 'DEMO', source: 'my-export', currency: 'USD' })
    expect(checkMarketData(marketDataSetSchema.parse(raw)).findings).toEqual([])
  })

  it('the Alpha Vantage CSV runs newest-first and the sorted copy does not', async () => {
    const ids = async (name: string) =>
      checkMarketData(marketDataSetSchema.parse(await ingestFile(recipe(name)))).findings.map((f) => f.rule)
    expect(await ids('alphavantage-daily.csv')).toContain('TS_UNORDERED')
    expect(await ids('alphavantage-daily-sorted.csv')).not.toContain('TS_UNORDERED')
  })

  it('the Alpha Vantage samples keep the CRLF line endings of the real download', () => {
    for (const name of ['alphavantage-daily.csv', 'alphavantage-daily-sorted.csv']) {
      expect(readFileSync(recipe(name), 'utf8')).toMatch(/^timestamp,open,high,low,close,volume\r\n/)
    }
  })

  it('the sorted Alpha Vantage CSV is what the documented sort one-liner produces', () => {
    const [header, ...rows] = readFileSync(recipe('alphavantage-daily.csv'), 'utf8').split('\n').filter(Boolean)
    const sorted = [header, ...rows.sort()].map((line) => `${line}\n`).join('')
    expect(readFileSync(recipe('alphavantage-daily-sorted.csv'), 'utf8')).toBe(sorted)
  })
})

describe('yfinance-to-mdsc.mjs', () => {
  const csv = readFileSync(recipe('yfinance-history.csv'), 'utf8')

  it('reproduces the committed yfinance-history.json', () => {
    const committed = JSON.parse(readFileSync(recipe('yfinance-history.json'), 'utf8'))
    expect(yfinanceCsvToMdsc(csv, 'DEMO', 'USD')).toEqual(committed)
  })

  it('turns the Dividends column into dividends and the run is clean', () => {
    const dataset = marketDataSetSchema.parse(yfinanceCsvToMdsc(csv, 'DEMO', 'USD'))
    expect(dataset.dividends).toEqual([{ exDate: '2025-03-07', amount: 0.25, currency: 'USD' }])
    expect(dataset.bars[0]!.adjustmentFactor).toBeCloseTo(50.35 / 50.6, 12)
    expect(checkMarketData(dataset).findings).toEqual([])
  })

  it('turns Stock Splits ratios into splits, forward and reverse', () => {
    const header = 'Date,Open,High,Low,Close,Volume,Dividends,Stock Splits'
    const text = [
      header,
      '2025-06-02 00:00:00-04:00,10,11,9,10,100,0.0,2.0',
      '2025-06-03 00:00:00-04:00,10,11,9,10,100,0.0,0.1',
      '2025-06-04 00:00:00-04:00,10,11,9,10,100,0.0,0.0',
    ].join('\n')
    const dataset = marketDataSetSchema.parse(yfinanceCsvToMdsc(text, 'DEMO'))
    expect(dataset.splits).toEqual([
      { exDate: '2025-06-02', numerator: 2, denominator: 1 },
      { exDate: '2025-06-03', numerator: 1, denominator: 10 },
    ])
    expect(dataset.currency).toBeUndefined()
    expect(dataset.bars[0]!.adjustmentFactor).toBeUndefined()
  })
})
