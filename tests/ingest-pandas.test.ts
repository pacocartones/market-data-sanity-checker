import { describe, expect, it } from 'vitest'
import { IngestError, parseMarketDataJson, parseOhlcvCsv, type IngestOptions } from '../src/ingest/index'
import { marketDataSetSchema } from '../src/schema/market-data'

/**
 * CSV layouts that pandas writes for the two most used Python clients (docs/recipes.md links the
 * sources): the two-level columns of `yf.download()`, an index without a name, and the numbered
 * column names of Alpha Vantage's JSON. What cannot be read for sure is an error that says what to do.
 */

const csv = (...lines: string[]) => lines.join('\n')
const read = (text: string, options: IngestOptions = {}) => marketDataSetSchema.parse(parseOhlcvCsv(text, options))
const FIRST_BAR = { timestamp: '2025-03-03', open: 50.1, high: 50.9, low: 49.8, close: 50.6, volume: 1204300 }

describe('yf.download() CSV (two-level columns)', () => {
  const DOWNLOAD = csv(
    'Price,Adj Close,Close,High,Low,Open,Volume',
    'Ticker,DEMO,DEMO,DEMO,DEMO,DEMO,DEMO',
    'Date,,,,,,',
    '2025-03-03,50.35,50.6,50.9,49.8,50.1,1204300',
    '2025-03-04,50.65,50.9,51.2,50.2,50.6,1187650',
  )

  it('reads the bars and takes the symbol from the Ticker row, not from the fallback', () => {
    const ignored: string[][] = []
    const parsed = read(DOWNLOAD, { symbol: 'OPTION', onIgnoredColumns: (columns) => ignored.push(columns) })
    expect(parsed.symbol).toBe('DEMO')
    expect(parsed.bars).toHaveLength(2)
    expect(parsed.bars[0]).toEqual(FIRST_BAR)
    expect(ignored).toEqual([['Adj Close']])
  })

  it('reads CRLF line endings, a byte order mark and quoted cells', () => {
    const quoted = DOWNLOAD.split('\n').map((line) => line.split(',').map((cell) => `"${cell}"`).join(',')).join('\r\n')
    expect(read(`\uFEFF${quoted}\r\n`).bars[0]).toEqual(FIRST_BAR)
  })

  it("reads group_by='ticker', where the Ticker row comes first", () => {
    const parsed = read(
      csv('Ticker,DEMO,DEMO,DEMO,DEMO,DEMO', 'Price,Open,High,Low,Close,Volume', 'Date,,,,,', '2025-03-03,50.1,50.9,49.8,50.6,1204300'),
    )
    expect(parsed.symbol).toBe('DEMO')
    expect(parsed.bars).toEqual([FIRST_BAR])
  })

  it('reads the Dividends and Stock Splits columns of actions=True', () => {
    const parsed = read(
      csv(
        'Price,Close,Dividends,High,Low,Open,Stock Splits,Volume',
        'Ticker,DEMO,DEMO,DEMO,DEMO,DEMO,DEMO,DEMO',
        'Date,,,,,,,',
        '2025-03-03,50.6,0.25,50.9,49.8,50.1,2.0,1204300',
      ),
    )
    expect(parsed.dividends).toEqual([{ exDate: '2025-03-03', amount: 0.25 }])
    expect(parsed.splits).toEqual([{ exDate: '2025-03-03', numerator: 2, denominator: 1 }])
  })

  it('ignores a column the user added, which has no ticker', () => {
    const ignored: string[][] = []
    const parsed = read(
      csv('Price,Close,High,Low,Open,Volume,MA20', 'Ticker,DEMO,DEMO,DEMO,DEMO,DEMO,', 'Date,,,,,,', '2025-03-03,50.6,50.9,49.8,50.1,1204300,'),
      { onIgnoredColumns: (columns) => ignored.push(columns) },
    )
    expect(parsed.symbol).toBe('DEMO')
    expect(parsed.bars).toEqual([FIRST_BAR])
    expect(ignored).toEqual([['MA20']])
  })

  it('reads intraday data, whose index is named Datetime', () => {
    const parsed = read(
      csv('Price,Close,High,Low,Open,Volume', 'Ticker,DEMO,DEMO,DEMO,DEMO,DEMO', 'Datetime,,,,,', '2025-03-03 14:30:00+00:00,50.6,50.9,49.8,50.1,1204300'),
    )
    expect(parsed.bars[0]!.timestamp).toBe('2025-03-03 14:30:00+00:00')
  })

  it('reads an index without a name: pandas leaves the third header row out, or blank', () => {
    const header = ['Price,Close,High,Low,Open,Volume', 'Ticker,DEMO,DEMO,DEMO,DEMO,DEMO']
    const bar = '2025-03-03,50.6,50.9,49.8,50.1,1204300'
    expect(read(csv(...header, bar)).bars).toEqual([FIRST_BAR])
    expect(read(csv(...header, ',,,,,', bar)).bars).toEqual([FIRST_BAR])
  })

  it('keeps an empty first bar: it is data, not the index row', () => {
    const raw = parseOhlcvCsv(
      csv('Price,Close,High,Low,Open,Volume', 'Ticker,DEMO,DEMO,DEMO,DEMO,DEMO', '2025-03-03,,,,,', '2025-03-04,50.6,50.9,49.8,50.1,1204300'),
    ) as { bars: unknown[] }
    expect(raw.bars).toHaveLength(2)
    expect(raw.bars[0]).toEqual({ timestamp: '2025-03-03' })
  })

  it.each([
    ['column', 'Price,Close,Close,High,High,Low,Low,Open,Open', 'Ticker,AAA,BBB,AAA,BBB,AAA,BBB,AAA,BBB'],
    ['ticker', 'Ticker,AAA,AAA,AAA,AAA,BBB,BBB,BBB,BBB', 'Price,Open,High,Low,Close,Open,High,Low,Close'],
  ])("rejects several tickers (group_by='%s') and says how to split them", (_groupBy, first, second) => {
    const text = csv(first, second, 'Date,,,,,,,,', '2025-03-03,1,2,1,2,1,2,1,2')
    expect(() => parseOhlcvCsv(text)).toThrow(IngestError)
    expect(() => parseOhlcvCsv(text)).toThrow(/2 tickers \(AAA, BBB\).*one CSV per ticker.*df\.xs\("AAA", axis=1, level="Ticker"\)/)
  })

  it('names the first tickers of a long list only', () => {
    const tickers = Array.from({ length: 30 }, (_, index) => `T${index + 1}`)
    const text = csv(`Price,${tickers.map(() => 'Close').join(',')}`, `Ticker,${tickers.join(',')}`, `Date${','.repeat(30)}`)
    expect(() => parseOhlcvCsv(text)).toThrow(/30 tickers \(T1, T2, T3, T4, T5, \.\.\.\)/)
  })

  it('says that a file with the header rows only is a download without data', () => {
    expect(() => parseOhlcvCsv(DOWNLOAD.split('\n').slice(0, 3).join('\n'))).toThrow(/no rows: the download returned no data/)
  })
})

describe('CSV whose first column has no name (a pandas index without a name)', () => {
  const HEADER = ',Open,High,Low,Close,Volume'

  it('reads it as the timestamp when every value is an ISO date or datetime', () => {
    expect(read(csv(HEADER, '2025-03-03,50.1,50.9,49.8,50.6,1204300')).bars).toEqual([FIRST_BAR])
    const stamp = '2025-03-03T00:00:00.000Z'
    expect(read(csv(HEADER, `${stamp},50.1,50.9,49.8,50.6,1204300`)).bars[0]!.timestamp).toBe(stamp)
  })

  it.each([
    ['row numbers', '0'],
    ['a compact date, which could be any number', '20250303'],
    ['a day-first date', '03/03/2025'],
    ['an empty cell', ''],
  ])('rejects %s and says how to name the column', (_what, value) => {
    const text = csv(HEADER, '2025-02-28,50.1,50.9,49.8,50.6,1204300', `${value},50.1,50.9,49.8,50.6,1204300`)
    expect(() => parseOhlcvCsv(text)).toThrow(IngestError)
    expect(() => parseOhlcvCsv(text)).toThrow(/first column has no name.*index_label="Date"/)
  })

  it('still ignores it when another column has the dates', () => {
    const ignored: string[][] = []
    const parsed = read(csv(',Date,Open,High,Low,Close,Volume', '0,2025-03-03,50.1,50.9,49.8,50.6,1204300'), {
      onIgnoredColumns: (columns) => ignored.push(columns),
    })
    expect(parsed.bars).toEqual([FIRST_BAR])
    expect(ignored).toEqual([['(unnamed)']])
  })
})

describe('numbered Alpha Vantage column names', () => {
  it('reads "1. open" to "5. volume"', () => {
    expect(read(csv('date,1. open,2. high,3. low,4. close,5. volume', '2025-03-03,50.1,50.9,49.8,50.6,1204300.0')).bars).toEqual([FIRST_BAR])
  })

  it('reads "6. volume", its number in the adjusted series', () => {
    const header = 'date,1. open,2. high,3. low,4. close,5. adjusted close,6. volume,7. dividend amount,8. split coefficient'
    expect(read(csv(header, '2025-03-03,50.1,50.9,49.8,50.6,50.35,1204300.0,0.0,1.0')).bars).toEqual([FIRST_BAR])
  })

  it('does not let them replace a plain column of the same file', () => {
    expect(read(csv('date,open,high,low,close,volume,4. close', '2025-03-03,50.1,50.9,49.8,50.6,1204300,1')).bars).toEqual([FIRST_BAR])
  })

  it('reads them in JSON bars too, because both readers share the names', () => {
    const bar = { date: '2025-03-03', '1. open': 50.1, '2. high': 50.9, '3. low': 49.8, '4. close': 50.6, '5. volume': 1204300 }
    expect(marketDataSetSchema.parse(parseMarketDataJson(JSON.stringify([bar]))).bars).toEqual([FIRST_BAR])
  })

  it('a plain or short name in a JSON bar wins over a numbered one, whatever the order', () => {
    const bar = { date: '2025-03-03', '4. close': 9, o: 50.1, h: 50.9, l: 49.8, c: 50.6, volume: 1204300 }
    expect(marketDataSetSchema.parse(parseMarketDataJson(JSON.stringify([bar]))).bars).toEqual([FIRST_BAR])
  })
})

describe('CSV with a Symbol or Ticker column', () => {
  it.each(['Symbol', 'ticker'])('rejects two symbols that share dates (%s) and says how to split them', (column) => {
    const text = csv(`Date,${column},Open,High,Low,Close`, '2025-03-03,AAA,1,2,1,2', '2025-03-04,AAA,1,2,1,2', '2025-03-03,BBB,5,6,5,6', '2025-03-04,BBB,5,6,5,6')
    expect(() => parseOhlcvCsv(text)).toThrow(IngestError)
    expect(() => parseOhlcvCsv(text)).toThrow(new RegExp(`several symbols.*AAA and BBB.*2025-03-03 and 2025-03-04.*groupby\\("${column}"\\)`))
  })

  it('reads one symbol as before', () => {
    const parsed = read(csv('Date,Symbol,Open,High,Low,Close,Volume', '2025-03-03,DEMO,50.1,50.9,49.8,50.6,1204300'), { symbol: 'OPTION' })
    expect(parsed.symbol).toBe('OPTION')
    expect(parsed.bars).toEqual([FIRST_BAR])
  })

  it('reads a series whose symbol changed on a date (a renamed company) as before', () => {
    const parsed = read(csv('Date,Symbol,Open,High,Low,Close', '2022-06-08,FB,1,2,1,2', '2022-06-09,META,1,2,1,2'))
    expect(parsed.bars).toHaveLength(2)
  })

  it('reads it also when both names have a row for the day of the change', () => {
    const parsed = read(csv('Date,Symbol,Open,High,Low,Close', '2022-06-08,FB,1,2,1,2', '2022-06-09,FB,1,2,1,2', '2022-06-09,META,1,2,1,2', '2022-06-10,META,1,2,1,2'))
    expect(parsed.bars).toHaveLength(4)
  })

  it('leaves a date repeated within one symbol to TS_DUPLICATED', () => {
    const parsed = read(csv('Date,Symbol,Open,High,Low,Close', '2025-03-03,AAA,1,2,1,2', '2025-03-03,AAA,1,2,1,2'))
    expect(parsed.bars).toHaveLength(2)
  })
})
