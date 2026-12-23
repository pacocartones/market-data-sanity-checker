import { describe, expect, it } from 'vitest'
import { checkMarketData } from '../src/checker'
import { BAR_FIELD_ALIASES, CANONICAL_BAR_FIELDS } from '../src/ingest/columns'
import { parseMarketDataJson, parseOhlcvCsv } from '../src/ingest/index'
import { barSchema, marketDataSetSchema } from '../src/schema/market-data'

/**
 * The four ingest gaps docs/recipes.md documented: a currency for CSV input, the yfinance
 * Dividends / Stock Splits columns, the CSV header aliases in JSON bars, and --symbol as a
 * fallback (not an override) for a JSON dataset with its own symbol.
 */

const YF_HEADER = 'Date,Open,High,Low,Close,Adj Close,Volume,Dividends,Stock Splits'

function yfinanceCsv(rows: string[], header = YF_HEADER): string {
  return [header, ...rows].join('\n')
}

describe('CSV currency (IngestOptions.currency)', () => {
  it('records the currency passed in the options', () => {
    const parsed = marketDataSetSchema.parse(
      parseOhlcvCsv('date,open,high,low,close\n2024-01-02,1,2,0.5,1.5', { currency: 'GBX' }),
    )
    expect(parsed.currency).toBe('GBX')
  })

  it('adds no currency key when none is passed, so CURRENCY_SUSPECT still reports it as absent', () => {
    const raw = parseOhlcvCsv('date,open,high,low,close\n2024-01-02,1,2,0.5,1.5') as Record<string, unknown>
    expect('currency' in raw).toBe(false)
  })

  it('passes an invalid currency on unchanged, so schema validation rejects it', () => {
    const raw = parseOhlcvCsv('date,open,high,low,close\n2024-01-02,1,2,0.5,1.5', { currency: 'usd' })
    expect(marketDataSetSchema.safeParse(raw).success).toBe(false)
  })
})

describe('JSON currency fallback', () => {
  const bars = [{ timestamp: '2024-01-02', open: 1, high: 2, low: 0.5, close: 1.5 }]

  it('applies the option to a bare array of bars', () => {
    const parsed = marketDataSetSchema.parse(parseMarketDataJson(JSON.stringify(bars), { currency: 'EUR' }))
    expect(parsed.currency).toBe('EUR')
  })

  it('applies the option to a dataset object without a currency', () => {
    const text = JSON.stringify({ symbol: 'X', source: 's', bars })
    expect(marketDataSetSchema.parse(parseMarketDataJson(text, { currency: 'EUR' })).currency).toBe('EUR')
  })

  it("keeps the file's own currency over the option", () => {
    const text = JSON.stringify({ symbol: 'X', source: 's', currency: 'GBX', bars })
    expect(marketDataSetSchema.parse(parseMarketDataJson(text, { currency: 'GBP' })).currency).toBe('GBX')
  })
})

describe('CSV Dividends and Stock Splits columns', () => {
  it('turns each non-zero Dividends value into a dividend dated by its row', () => {
    const text = yfinanceCsv([
      '2025-03-06 00:00:00-05:00,50.4,50.7,49.9,50.2,49.95,1150870,0.0,0.0',
      '2025-03-07 00:00:00-05:00,49.8,50.3,49.5,50.0,50.0,1321900,0.25,0.0',
    ])
    const parsed = marketDataSetSchema.parse(parseOhlcvCsv(text, { currency: 'USD' }))
    expect(parsed.dividends).toEqual([{ exDate: '2025-03-07 00:00:00-05:00', amount: 0.25, currency: 'USD' }])
    expect(parsed.splits).toEqual([])
  })

  it('leaves the dividend currency out when no currency is given', () => {
    const text = yfinanceCsv(['2025-03-07,49.8,50.3,49.5,50.0,50.0,1321900,0.25,0.0'])
    expect(marketDataSetSchema.parse(parseOhlcvCsv(text)).dividends).toEqual([{ exDate: '2025-03-07', amount: 0.25 }])
  })

  it('pins the split convention: ratio r = numerator / denominator (2.0 → 2-for-1, 0.5 → 1-for-2)', () => {
    const text = yfinanceCsv([
      '2025-06-02,10,11,9,10,10,100,0.0,2.0',
      '2025-06-03,10,11,9,10,10,100,0.0,0.5',
      '2025-06-04,10,11,9,10,10,100,0.0,0.1',
      '2025-06-05,10,11,9,10,10,100,0.0,1.5',
      '2025-06-06,10,11,9,10,10,100,0.0,0.0',
    ])
    expect(marketDataSetSchema.parse(parseOhlcvCsv(text)).splits).toEqual([
      { exDate: '2025-06-02', numerator: 2, denominator: 1 },
      { exDate: '2025-06-03', numerator: 1, denominator: 2 },
      { exDate: '2025-06-04', numerator: 1, denominator: 10 },
      { exDate: '2025-06-05', numerator: 1.5, denominator: 1 },
    ])
  })

  it('a −50% close is critical without its split and a warning with the 2-for-1 split registered', () => {
    const rows = (ratioOnSplitDay: string) =>
      yfinanceCsv(
        [
          '2025-06-02,100,101,99,100,100,1000,0.0,0.0',
          '2025-06-03,100,101,99,100,100,1000,0.0,0.0',
          `2025-06-04,50,51,49,50,50,2000,0.0,${ratioOnSplitDay}`,
          '2025-06-05,50,51,49,50,50,2000,0.0,0.0',
        ],
      )
    const splitSeverity = (text: string) =>
      checkMarketData(marketDataSetSchema.parse(parseOhlcvCsv(text, { currency: 'USD' }))).findings.find(
        (f) => f.rule === 'SPLIT_NOT_ADJUSTED',
      )?.severity
    expect(splitSeverity(rows('0.0'))).toBe('critical')
    expect(splitSeverity(rows('2.0'))).toBe('warning')
  })

  it('matches the event columns case-insensitively', () => {
    const text = 'DATE,OPEN,HIGH,LOW,CLOSE,dividends,STOCK SPLITS\n2025-06-02,10,11,9,10,0.3,3.0'
    const parsed = marketDataSetSchema.parse(parseOhlcvCsv(text))
    expect(parsed.dividends).toEqual([{ exDate: '2025-06-02', amount: 0.3 }])
    expect(parsed.splits).toEqual([{ exDate: '2025-06-02', numerator: 3, denominator: 1 }])
  })

  it('passes a negative ratio on, so schema validation reports it instead of dropping it', () => {
    const text = yfinanceCsv(['2025-06-02,10,11,9,10,10,100,0.0,-2.0'])
    expect(marketDataSetSchema.safeParse(parseOhlcvCsv(text)).success).toBe(false)
  })

  it('adds no dividends or splits key to a CSV without those columns', () => {
    const raw = parseOhlcvCsv('date,open,high,low,close\n2024-01-02,1,2,0.5,1.5') as Record<string, unknown>
    expect('dividends' in raw).toBe(false)
    expect('splits' in raw).toBe(false)
  })
})

describe('CSV columns that are still ignored', () => {
  it('are reported once, with their names as written in the file', () => {
    const calls: string[][] = []
    const text = yfinanceCsv(
      ['2025-03-07,49.8,50.3,49.5,50.0,50.0,1321900,0.25,0.0,0.0', '2025-03-10,50,50.6,49.7,50.3,50.3,1088140,0.0,0.0,0.0'],
      `${YF_HEADER},Capital Gains`,
    )
    parseOhlcvCsv(text, { onIgnoredColumns: (columns) => calls.push(columns) })
    expect(calls).toEqual([['Adj Close', 'Capital Gains']])
  })

  it('are not reported when every column is read', () => {
    const calls: string[][] = []
    parseOhlcvCsv('date,open,high,low,close,volume\n2024-01-02,1,2,0.5,1.5,10', {
      onIgnoredColumns: (columns) => calls.push(columns),
    })
    expect(calls).toEqual([])
  })
})

describe('JSON bar keys that are ignored', () => {
  const collect = (text: string) => {
    const calls: string[][] = []
    parseMarketDataJson(text, { onIgnoredColumns: (keys) => calls.push(keys) })
    return calls
  }

  it('are reported once for a bare array, as written and in first-seen order across bars', () => {
    const text = JSON.stringify([
      { date: '2024-01-02', o: 1, h: 2, l: 0.5, c: 1.5, v: 10, vwap: 1.2, 'Adj Close': 1.4 },
      { date: '2024-01-03', o: 1, h: 2, l: 0.5, c: 1.5, v: 10, vwap: 1.3, trades: 7 },
    ])
    expect(collect(text)).toEqual([['vwap', 'Adj Close', 'trades']])
  })

  it('are reported once for a dataset object; dataset-level keys are not bar keys', () => {
    const text = JSON.stringify({
      symbol: 'X',
      source: 's',
      currency: 'USD',
      bars: [
        { timestamp: '2024-01-02', open: 1, high: 2, low: 0.5, close: 1.5, adjustmentFactor: 1, vwap: 1.2 },
        { timestamp: '2024-01-03', open: 1, high: 2, low: 0.5, close: 1.5, vwap: 1.3 },
      ],
    })
    expect(collect(text)).toEqual([['vwap']])
  })

  it('are not reported when every key is a canonical field or an alias, in any case', () => {
    const aliases = Object.fromEntries(Object.keys(BAR_FIELD_ALIASES).map((alias, index) => [alias.toUpperCase(), index]))
    const canonical = Object.fromEntries(CANONICAL_BAR_FIELDS.map((field, index) => [field, index]))
    expect(collect(JSON.stringify([canonical, aliases]))).toEqual([])
    expect(collect(JSON.stringify({ symbol: 'X', bars: [canonical, aliases] }))).toEqual([])
  })

  it('are all passed to the callback, whole, however many and however long', () => {
    const names = [...Array.from({ length: 11 }, (_, index) => `extra${index + 1}`), 'x'.repeat(200)]
    const bar = { date: '2024-01-02', o: 1, h: 2, l: 0.5, c: 1.5, ...Object.fromEntries(names.map((name) => [name, 1])) }
    expect(collect(JSON.stringify([bar]))).toEqual([names])

    const calls: string[][] = []
    parseOhlcvCsv(`date,open,high,low,close,${names.join(',')}\n2024-01-02,1,2,0.5,1.5,${names.map(() => 1).join(',')}`, {
      onIgnoredColumns: (columns) => calls.push(columns),
    })
    expect(calls).toEqual([names])
  })

  it('leave the parsed dataset unchanged', () => {
    const text = JSON.stringify([{ timestamp: '2024-01-02', open: 1, high: 2, low: 0.5, close: 1.5, vwap: 1.2 }])
    expect(parseMarketDataJson(text, { onIgnoredColumns: () => {} })).toEqual(parseMarketDataJson(text))
  })

  it('use the same canonical field list as the bar schema', () => {
    expect([...CANONICAL_BAR_FIELDS].sort()).toEqual(Object.keys(barSchema.shape).sort())
  })
})

describe('JSON bars accept the CSV header aliases', () => {
  it('maps date/o/h/l/c/v to the canonical fields', () => {
    const text = JSON.stringify([{ date: '20240102', o: 1, h: 2, l: 0.5, c: 1.5, v: 100 }])
    expect(marketDataSetSchema.parse(parseMarketDataJson(text)).bars).toEqual([
      { timestamp: '2024-01-02', open: 1, high: 2, low: 0.5, close: 1.5, volume: 100 },
    ])
  })

  it('accepts every alias of the shared map, case-insensitively, in a dataset object too', () => {
    for (const [alias, canonical] of Object.entries(BAR_FIELD_ALIASES)) {
      const bar: Record<string, unknown> = { timestamp: '2024-01-02', open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }
      const value = bar[canonical]
      delete bar[canonical]
      bar[alias.toUpperCase()] = value
      const parsed = marketDataSetSchema.parse(parseMarketDataJson(JSON.stringify({ symbol: 'X', source: 's', bars: [bar] })))
      expect(parsed.bars[0], alias).toMatchObject({ [canonical]: value })
    }
  })

  it('keeps the canonical key when both it and an alias are present', () => {
    const text = JSON.stringify([{ timestamp: '2024-01-02', date: '2023-12-29', open: 1, o: 9, high: 2, low: 0.5, close: 1.5 }])
    expect(marketDataSetSchema.parse(parseMarketDataJson(text)).bars[0]).toEqual({
      timestamp: '2024-01-02',
      open: 1,
      high: 2,
      low: 0.5,
      close: 1.5,
    })
  })

  it('returns a bar with only canonical keys unchanged, adjustmentFactor included', () => {
    const bar = { timestamp: '2024-01-02', open: 1, high: 2, low: 0.5, close: 1.5, adjustmentFactor: 0.5 }
    const raw = parseMarketDataJson(JSON.stringify([bar])) as { bars: unknown[] }
    expect(JSON.stringify(raw.bars[0])).toBe(JSON.stringify(bar))
  })

  it('keeps a "__proto__" key an ordinary key while renaming aliases', () => {
    const raw = parseMarketDataJson('[{"date":"2024-01-02","open":1,"high":2,"low":0.5,"close":1.5,"__proto__":{"x":1}}]') as {
      bars: Array<Record<string, unknown>>
    }
    expect(Object.getPrototypeOf(raw.bars[0])).toBe(Object.prototype)
    expect(Object.hasOwn(raw.bars[0]!, '__proto__')).toBe(true)
  })
})

describe('--symbol is a fallback for files', () => {
  const bars = [{ timestamp: '2024-01-02', open: 1, high: 2, low: 0.5, close: 1.5 }]

  it("a JSON dataset's own symbol wins over the option", () => {
    const text = JSON.stringify({ symbol: 'FILE', source: 's', bars })
    expect(marketDataSetSchema.parse(parseMarketDataJson(text, { symbol: 'OPTION' })).symbol).toBe('FILE')
  })

  it('the option names a JSON dataset without a symbol, a bare array and a CSV', () => {
    expect(marketDataSetSchema.parse(parseMarketDataJson(JSON.stringify({ source: 's', bars }), { symbol: 'OPT' })).symbol).toBe('OPT')
    expect(marketDataSetSchema.parse(parseMarketDataJson(JSON.stringify(bars), { symbol: 'OPT' })).symbol).toBe('OPT')
    expect(
      marketDataSetSchema.parse(parseOhlcvCsv('date,open,high,low,close\n2024-01-02,1,2,0.5,1.5', { symbol: 'OPT' })).symbol,
    ).toBe('OPT')
  })
})
