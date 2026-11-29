# Recipes: checking data exported by other tools

Most people start with a CSV or JSON file written by another tool. This page shows, for a few
widely used export layouts, what `mdsc` reads as it is and the shortest change for what it does
not read. The column layouts come from the tool's official documentation or source code, linked
in each recipe.

The sample files in [`examples/recipes/`](../examples/recipes/) use the real layouts with
**synthetic numbers** (symbol `DEMO`). They are not vendor data. [`tests/recipes.test.ts`](../tests/recipes.test.ts)
reads every sample the way `mdsc check --file` does and re-runs the transformations, so a sample
that stops parsing fails CI. The commands below run from the repository root. Their output was
pasted from a terminal.

How `mdsc` reads a file, in short (the full contract is in [`src/ingest/csv.ts`](../src/ingest/csv.ts),
[`src/ingest/json.ts`](../src/ingest/json.ts) and [`src/schema/market-data.ts`](../src/schema/market-data.ts)):

- **CSV:** headers are trimmed and lowercased, then matched to `timestamp` (`date`, `timestamp`,
  `time`, `datetime`), `open` (`o`), `high` (`h`), `low` (`l`), `close` (`c`) and `volume` (`vol`, `v`).
  Other columns are ignored. A CSV holds bars only: it cannot carry a currency, dividends or splits.
- **JSON:** either a bare array of bars, or an object with `symbol`, `source`, `bars` and the optional
  `currency`, `dividends`, `splits`, `identifiers` and `fundamentals`.
- **Timestamps:** an ISO date or datetime (`2025-03-03`, `2025-03-03 00:00:00-05:00`). Compact
  `YYYYMMDD` dates and 10-digit epoch seconds are turned into ISO dates.

Because a CSV has no currency, every CSV check reports `CURRENCY_SUSPECT` (info). To record the
currency, use the JSON input (recipes 1 and 3 show how).

| Recipe | Read as it is | Change needed |
| --- | --- | --- |
| [1. yfinance `history().to_csv()`](#1-yfinance-tickerhistory-written-with-to_csv) | bars | a short script for dividends, splits and currency |
| [2. Alpha Vantage `TIME_SERIES_DAILY`, `datatype=csv`](#2-alpha-vantage-time_series_daily-with-datatypecsv) | bars | sort oldest-first |
| [3. A JSON array of bars](#3-a-json-array-of-bars) | everything | none (one `jq` line to add the currency) |

## 1. yfinance `Ticker.history()` written with `to_csv()`

**Source:** yfinance [`yfinance/scrapers/history.py`](https://github.com/ranaroussi/yfinance/blob/8bbe0698f6894af24caec2f06606b42bbb55b7c4/yfinance/scrapers/history.py)
and [`yfinance/const.py`](https://github.com/ranaroussi/yfinance/blob/8bbe0698f6894af24caec2f06606b42bbb55b7c4/yfinance/const.py)
(commit `8bbe069`, read 2026-11-29); pandas [`DataFrame.to_csv`](https://pandas.pydata.org/docs/reference/api/pandas.DataFrame.to_csv.html)
writes the index as the first column, under the index name.

```python
import yfinance as yf
yf.Ticker("MSFT").history(period="1y", auto_adjust=False, actions=True).to_csv("history.csv")
```

**Layout.** For daily data the index is named `Date` and holds midnight in the exchange's time
zone, so the offset changes with daylight saving time (`-05:00`, then `-04:00`). The price
columns are `Open, High, Low, Close, Adj Close` (`_PRICE_COLNAMES_`), then `Volume`, then
`Dividends` and `Stock Splits`, which are `0.0` on days without an event. `Stock Splits` is the
ratio (`2.0` for a 2-for-1). Mutual funds and ETFs also get a `Capital Gains` column, which the script below ignores. With the default
`auto_adjust=True`, `Adj Close` is dropped and Open/High/Low/Close are already adjusted; with
`actions=False` the event columns are dropped.

```text
Date,Open,High,Low,Close,Adj Close,Volume,Dividends,Stock Splits
2025-03-03 00:00:00-05:00,50.1,50.9,49.8,50.6,50.35,1204300,0.0,0.0
```

This recipe covers `Ticker.history()`. `yf.download()` builds its table differently and is not covered here.

**Read as it is:** the bars. `Date` is accepted with its offset and kept verbatim. `Adj Close`,
`Dividends` and `Stock Splits` are ignored, so the dividend and split rules see nothing.

```bash
mdsc check --file examples/recipes/yfinance-history.csv --symbol DEMO
```

```text
DEMO (csv) — sanity_score: 95/100
findings: 0 critical · 0 warning · 1 info
  INFO     CURRENCY_SUSPECT → review
           Dataset for DEMO has no currency. Without it, prices cannot be interpreted (the LSE quotes in pence (GBX), not pounds — a GBP/GBX mix-up is a silent ×100 error). Record the trading currency explicitly, and use GBX for pence-quoted series.
```

**To check dividends and splits too**, convert the CSV to the JSON input with
[`examples/recipes/yfinance-to-mdsc.mjs`](../examples/recipes/yfinance-to-mdsc.mjs) (Node, no
dependencies). It keeps the exchange-local date, turns non-zero `Dividends` into `dividends`,
non-zero `Stock Splits` into `splits`, `Adj Close / Close` into each bar's `adjustmentFactor`,
and records the currency you pass.

```bash
node examples/recipes/yfinance-to-mdsc.mjs examples/recipes/yfinance-history.csv DEMO USD > examples/recipes/yfinance-history.json
```

```bash
mdsc check --file examples/recipes/yfinance-history.json
```

```text
DEMO (yfinance) — sanity_score: 100/100
findings: 0 critical · 0 warning · 0 info
  No findings. 10 bars · 1 dividends · 0 splits checked.
```

Use `auto_adjust=False` when you export: with adjusted prices, a check for unadjusted splits and
dividends has nothing to find.

## 2. Alpha Vantage `TIME_SERIES_DAILY` with `datatype=csv`

**Source:** Alpha Vantage [API documentation, `TIME_SERIES_DAILY`](https://www.alphavantage.co/documentation/#daily)
and the "Downloadable CSV file" example it links
(`https://www.alphavantage.co/query?function=TIME_SERIES_DAILY&symbol=IBM&apikey=demo&datatype=csv`),
read 2026-11-29. Only the header, the line endings and the row order were taken from that file.

**Layout.** Raw (as-traded) prices, `\r\n` line endings, **newest row first**:

```text
timestamp,open,high,low,close,volume
2025-03-14,121.40,122.10,120.85,121.75,3412870
```

**Read as it is:** every column. The rows run newest-first, which `TS_UNORDERED` flags:

```bash
mdsc check --file examples/recipes/alphavantage-daily.csv --symbol DEMO
```

```text
DEMO (csv) — sanity_score: 80/100
findings: 0 critical · 1 warning · 1 info
  WARNING  TS_UNORDERED [2025-03-14] → flag
           The whole series runs newest-first: 10 bars from 2025-03-14 back to 2025-03-03. Any calculation that walks it in order (returns, gaps, positional slices) reads it backwards. Hypothesis: the vendor or the client library delivers descending order; sort ascending by timestamp before consuming.
  INFO     CURRENCY_SUSPECT → review
           Dataset for DEMO has no currency. Without it, prices cannot be interpreted (the LSE quotes in pence (GBX), not pounds — a GBP/GBX mix-up is a silent ×100 error). Record the trading currency explicitly, and use GBX for pence-quoted series.
```

**Change:** sort the rows oldest-first and keep the header. ISO dates sort correctly as text:

```bash
(head -n 1 examples/recipes/alphavantage-daily.csv; tail -n +2 examples/recipes/alphavantage-daily.csv | sort) > examples/recipes/alphavantage-daily-sorted.csv
```

```bash
mdsc check --file examples/recipes/alphavantage-daily-sorted.csv --symbol DEMO
```

```text
DEMO (csv) — sanity_score: 95/100
findings: 0 critical · 0 warning · 1 info
  INFO     CURRENCY_SUSPECT → review
           Dataset for DEMO has no currency. Without it, prices cannot be interpreted (the LSE quotes in pence (GBX), not pounds — a GBP/GBX mix-up is a silent ×100 error). Record the trading currency explicitly, and use GBX for pence-quoted series.
```

## 3. A JSON array of bars

**Source:** `mdsc`'s own input schema, [`src/schema/market-data.ts`](../src/schema/market-data.ts)
(`barSchema`, `marketDataSetSchema`) and [`src/ingest/json.ts`](../src/ingest/json.ts).

**Layout.** One object per bar, with the canonical field names. `volume` and `adjustmentFactor`
are optional. Unlike the CSV reader, the JSON reader does not accept aliases such as `date`, `o` or `c`.

```json
[
  { "timestamp": "2025-03-03", "open": 75.2, "high": 75.9, "low": 74.8, "close": 75.6, "volume": 820400 }
]
```

**Read as it is:** everything. `--symbol` and `--source` name the series:

```bash
mdsc check --file examples/recipes/bars-array.json --symbol DEMO --source my-export
```

```text
DEMO (my-export) — sanity_score: 95/100
findings: 0 critical · 0 warning · 1 info
  INFO     CURRENCY_SUSPECT → review
           Dataset for DEMO has no currency. Without it, prices cannot be interpreted (the LSE quotes in pence (GBX), not pounds — a GBP/GBX mix-up is a silent ×100 error). Record the trading currency explicitly, and use GBX for pence-quoted series.
```

**To record the currency**, wrap the array in a dataset object:

```bash
jq '{symbol: "DEMO", currency: "USD", source: "my-export", bars: .}' examples/recipes/bars-array.json > dataset.json
```

```bash
mdsc check --file dataset.json
```

```text
DEMO (my-export) — sanity_score: 100/100
findings: 0 critical · 0 warning · 0 info
  No findings. 10 bars · 0 dividends · 0 splits checked.
```

## Adding a recipe

A recipe needs an official source for its layout (documentation or source code, linked), a sample
in `examples/recipes/` with synthetic numbers, the command with its real output, and the sample
added to the list in `tests/recipes.test.ts`.
