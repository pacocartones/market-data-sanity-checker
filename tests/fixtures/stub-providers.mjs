import { appendFileSync } from 'node:fs'
import process from 'node:process'
import { URL } from 'node:url'

/**
 * Preloaded with `node --import` by the `compare --providers` tests: replaces fetch so the Yahoo
 * and Alpha Vantage connectors read synthetic payloads and nothing reaches the network.
 *
 * - MDSC_TEST_YAHOO_CURRENCY: Yahoo's `meta.currency`; unset or empty sends none.
 * - MDSC_TEST_ALPHA_SCALE: factor applied to every Alpha Vantage price (default 1, the same closes).
 * - MDSC_TEST_ALPHA_MISSING_OPENS: how many of Alpha Vantage's first days lack an open (default 0). The
 *   connector reads a missing open as NaN, which the dataset schema rejects: one issue per day.
 * - MDSC_TEST_FETCH_LOG: when set, the host of every request is appended to this file.
 *
 * Both feeds carry the same 20 daily closes (100, 100.5, …), Alpha Vantage's times the scale.
 */

const DAYS = 20
const DAY_MS = 24 * 60 * 60 * 1000
const FIRST = Date.UTC(2026, 0, 5)
const closeOn = (index) => 100 + index * 0.5

function yahooPayload() {
  const currency = process.env.MDSC_TEST_YAHOO_CURRENCY
  const closes = Array.from({ length: DAYS }, (_, index) => closeOn(index))
  return {
    chart: {
      result: [{
        meta: { gmtoffset: 0, ...(currency ? { currency } : {}) },
        // 14:30 UTC on each day, so the market date is that day.
        timestamp: closes.map((_, index) => (FIRST + index * DAY_MS + 14.5 * 60 * 60 * 1000) / 1000),
        indicators: {
          quote: [{ open: closes, high: closes, low: closes, close: closes, volume: closes.map(() => 1_000_000) }],
        },
      }],
      error: null,
    },
  }
}

function alphaPayload() {
  const scale = Number(process.env.MDSC_TEST_ALPHA_SCALE ?? '1')
  const missingOpens = Number(process.env.MDSC_TEST_ALPHA_MISSING_OPENS ?? '0')
  const series = {}
  for (let index = 0; index < DAYS; index++) {
    const date = new Date(FIRST + index * DAY_MS).toISOString().slice(0, 10)
    const price = String(closeOn(index) * scale)
    const open = index < missingOpens ? {} : { '1. open': price }
    series[date] = { ...open, '2. high': price, '3. low': price, '4. close': price, '5. volume': '1000000' }
  }
  return { 'Meta Data': {}, 'Time Series (Daily)': series }
}

globalThis.fetch = async (input) => {
  const url = new URL(typeof input === 'string' ? input : input.url)
  if (process.env.MDSC_TEST_FETCH_LOG) appendFileSync(process.env.MDSC_TEST_FETCH_LOG, `${url.host}\n`)
  if (url.host === 'query1.finance.yahoo.com') return new globalThis.Response(JSON.stringify(yahooPayload()))
  if (url.host === 'www.alphavantage.co') return new globalThis.Response(JSON.stringify(alphaPayload()))
  return new globalThis.Response('not stubbed', { status: 404 })
}
