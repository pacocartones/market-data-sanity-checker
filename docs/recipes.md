# Recipes: checking data exported by other tools

Most people start with a CSV or JSON file written by another tool. This page shows, for a few
widely used export layouts, what `mdsc` reads as it is and the shortest change for what it does
not read. The column layouts come from the tool's official documentation or source code, linked
in each recipe.

## Coming from Python

You need Node.js 22.12 or newer, but not a Node project: `npx` downloads `mdsc` and runs it.

**One ticker** (yfinance 0.2.47 or newer, for `multi_level_index`):

```python
import yfinance as yf
yf.download("AAPL", period="1y", auto_adjust=False, multi_level_index=False).to_csv("aapl.csv")
```

```bash
npx market-data-sanity-checker check --file aapl.csv --symbol AAPL --currency USD
```

**Many tickers.** One file and one check per ticker, with the JSON report back in Python:

```python
import json
import shutil
import subprocess
import yfinance as yf

npx = shutil.which("npx")  # finds npx.cmd on Windows
for ticker in ["AAPL", "MSFT"]:
    path = f"{ticker}.csv"
    yf.download(ticker, period="1y", auto_adjust=False, multi_level_index=False).to_csv(path)
    run = subprocess.run(
        [npx, "--yes", "market-data-sanity-checker", "check", "--file", path,
         "--symbol", ticker, "--currency", "USD", "--format", "json"],
        capture_output=True, encoding="utf-8",
    )
    if not run.stdout:  # no report: the file could not be read, or npx failed
        raise RuntimeError(run.stderr)
    report = json.loads(run.stdout)
    print(ticker, report["sanity_score"], [finding["rule"] for finding in report["findings"]])
```

Exit code `1` is not a crash: it means the report has a critical finding.

**Any other DataFrame** with daily `Open`, `High`, `Low` and `Close` columns, and `Volume` if you have it:

```python
df.dropna(how="all").to_csv("prices.csv", index_label="Date")
```

`index_label` names the dates, which `mdsc` needs. A row without prices is reported as `SCHEMA_INVALID`,
and then no other rule runs; `dropna` removes the rows that are empty.

**Why `auto_adjust=False`?** `yf.download()` and `Ticker.history()` [adjust prices by default](https://github.com/ranaroussi/yfinance/blob/76a51077463d0d493fd11c6dfb5790d26c01f5c3/yfinance/multi.py#L73-L77):
`Close` is then not the price that was traded but one lowered by later dividends, and `Adj Close` is gone.
That is not a defect, and `mdsc` does not report it. Export unadjusted prices when you want to check them,
or when you compare them with another source.

## How the samples work

The sample files in [`examples/recipes/`](../examples/recipes/) use the real layouts with
**synthetic numbers** (symbol `DEMO`). They are not vendor data. [`tests/recipes.test.ts`](../tests/recipes.test.ts)
reads every sample the way `mdsc check --file` does and re-runs the transformations, so a sample
that stops parsing fails CI. The commands below run from the repository root
(in a clone, after `pnpm install`, write `pnpm dev` for `mdsc`). Their output was pasted from a terminal.

How `mdsc` reads a file, in short (the full contract is in [`src/ingest/csv.ts`](../src/ingest/csv.ts),
[`src/ingest/json.ts`](../src/ingest/json.ts) and [`src/schema/market-data.ts`](../src/schema/market-data.ts)):

- **CSV:** headers are trimmed and lowercased, then matched to `timestamp` (`date`, `timestamp`,
  `time`, `datetime`), `open` (`o`), `high` (`h`), `low` (`l`), `close` (`c`) and `volume` (`vol`, `v`)
  (the alias map in [`src/ingest/columns.ts`](../src/ingest/columns.ts), which also has Alpha Vantage's
  numbered names, `1. open` to `5. volume`). A first column without a name is the timestamp when every
  value in it is an ISO date. A `Dividends` column becomes
  the dataset's `dividends` and a `Stock Splits` column its `splits` (one event per non-zero value, see
  recipe 1). Any other column is ignored and named once on stderr (`mdsc: note — ignored CSV column(s)
  in <file>: ...`; the first 10, then how many more, and a name over 80 characters is cut); stdout and the JSON report are unchanged. A CSV has no currency column:
  pass `--currency <code>`.
- **One series per file:** a CSV with several tickers in its header (recipe 4), or with two values of a
  `Symbol` or `Ticker` column that share more than one date, is an error that says how to split it.
- **JSON:** either a bare array of bars, or an object with `symbol`, `source`, `bars` and the optional
  `exchange`, `currency`, `dividends`, `splits`, `identifiers` and `fundamentals`. Bars accept the same aliases as
  CSV headers (`date`, `o`, `c`, ...); a canonical key wins when both are present. Any other bar key
  (such as `vwap`) is ignored and named once on stderr (`mdsc: note — ignored JSON bar key(s) in
  <file>: ...`, shortened the same way); stdout and the JSON report are unchanged.
- **`--symbol`, `--source` and `--currency`** are fallbacks for files: they fill in what the file does
  not say. A JSON dataset object with its own `symbol`, `source` or `currency` keeps it; when its currency
  differs from `--currency`, a note on stderr says the file's currency was used.
  `mdsc compare --files a,b` takes one `--currency` for both files, or two separated by a comma,
  one per file in the same order as `--files` (`--currency GBX,GBP` labels `a` in pence and `b` in
  pounds), so a pair in different units can be compared as such. A JSON file's own `currency`
  still wins on its side only. `mdsc compare --providers a,b` takes `--currency` the same way, in
  the order of `--providers`: it fills a side whose provider sent no currency (Alpha Vantage sends
  none), and a currency the provider sent wins on its side, with the same kind of note on stderr.
- **Timestamps:** an ISO date or datetime (`2025-03-03`, `2025-03-03 00:00:00-05:00`). Compact
  `YYYYMMDD` dates and 10-digit epoch seconds are turned into ISO dates.

Without a currency, a check reports `CURRENCY_SUSPECT` (info). Pass `--currency` (ISO 4217,
three uppercase letters; `GBX` for pence-quoted series) to record it, as the commands below do.

| Recipe | Read as it is | Change needed |
| --- | --- | --- |
| [1. yfinance `history().to_csv()`](#1-yfinance-tickerhistory-written-with-to_csv) | bars, dividends, splits | none (a short script only to keep `Adj Close`) |
| [2. Alpha Vantage `TIME_SERIES_DAILY`, `datatype=csv`](#2-alpha-vantage-time_series_daily-with-datatypecsv) | bars | sort oldest-first |
| [3. A JSON array of bars](#3-a-json-array-of-bars) | everything | none |
| [4. yfinance `yf.download().to_csv()`](#4-yfinance-yfdownload-written-with-to_csv) | bars, dividends, splits, symbol | none for one ticker; one file per ticker for several |
| [5. Alpha Vantage data in a pandas DataFrame](#5-alpha-vantage-data-in-a-pandas-dataframe) | bars | sort oldest-first |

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
ratio (`2.0` for a 2-for-1). Mutual funds and ETFs also get a `Capital Gains` column. With the default
`auto_adjust=True`, `Adj Close` is dropped and Open/High/Low/Close are already adjusted; with
`actions=False` the event columns are dropped.

```text
Date,Open,High,Low,Close,Adj Close,Volume,Dividends,Stock Splits
2025-03-03 00:00:00-05:00,50.1,50.9,49.8,50.6,50.35,1204300,0.0,0.0
```

This recipe covers `Ticker.history()`. `yf.download()` builds its table differently: see [recipe 4](#4-yfinance-yfdownload-written-with-to_csv).

**Read as it is:** the bars, the dividends and the splits. `Date` is accepted with its offset and
kept verbatim. Each non-zero `Dividends` value becomes a dividend whose ex-date is that row's `Date`,
with the `--currency` you pass. Each non-zero `Stock Splits` ratio r becomes a split in the schema's
`numerator`-for-`denominator` form, ratio = numerator / denominator: `2.0` is 2-for-1 and `0.5` is
1-for-2 (pinned in [`tests/ingest-gaps.test.ts`](../tests/ingest-gaps.test.ts)). `Adj Close` and
`Capital Gains` are ignored and named on stderr.

```bash
mdsc check --file examples/recipes/yfinance-history.csv --symbol DEMO --currency USD
```

```text
mdsc: note — ignored CSV column(s) in examples/recipes/yfinance-history.csv: "Adj Close"

DEMO (csv) — sanity_score: 100/100
findings: 0 critical · 0 warning · 0 info
  No findings. 10 bars · 1 dividends · 0 splits checked.
```

**To keep `Adj Close` too**, convert the CSV to the JSON input with
[`examples/recipes/yfinance-to-mdsc.mjs`](../examples/recipes/yfinance-to-mdsc.mjs) (Node, no
dependencies). What it adds over reading the CSV directly: `Adj Close / Close` becomes each bar's
`adjustmentFactor`, which the CSV reader does not read, so the rules that audit the vendor's
adjustment (`CORPORATE_ACTION_MISSING_FROM_FACTOR`, `DIV_NOT_ADJUSTED`) have something to check, and
`SPLIT_NOT_ADJUSTED` can tell raw prices with a correct factor from a split that was never applied. It also writes
exchange-local dates (`2025-03-07`) instead of the full `Date` value, and the dividends, splits and
currency as the CSV reader does.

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
mdsc check --file examples/recipes/alphavantage-daily.csv --symbol DEMO --currency USD
```

```text
DEMO (csv) — sanity_score: 85/100
findings: 0 critical · 1 warning · 0 info
  WARNING  TS_UNORDERED [2025-03-14] → flag
           The whole series runs newest-first: 10 bars from 2025-03-14 back to 2025-03-03. Any calculation that walks it in order (returns, gaps, positional slices) reads it backwards. Hypothesis: the vendor or the client library delivers descending order; sort ascending by timestamp before consuming.
```

**Change:** sort the rows oldest-first and keep the header. ISO dates sort correctly as text:

```bash
(head -n 1 examples/recipes/alphavantage-daily.csv; tail -n +2 examples/recipes/alphavantage-daily.csv | sort) > examples/recipes/alphavantage-daily-sorted.csv
```

```bash
mdsc check --file examples/recipes/alphavantage-daily-sorted.csv --symbol DEMO --currency USD
```

```text
DEMO (csv) — sanity_score: 100/100
findings: 0 critical · 0 warning · 0 info
  No findings. 10 bars · 0 dividends · 0 splits checked.
```

## 3. A JSON array of bars

**Source:** `mdsc`'s own input schema, [`src/schema/market-data.ts`](../src/schema/market-data.ts)
(`barSchema`, `marketDataSetSchema`) and [`src/ingest/json.ts`](../src/ingest/json.ts).

**Layout.** One object per bar. `volume` and `adjustmentFactor` are optional. The keys may be the
canonical field names or the same aliases the CSV reader accepts (`date`, `o`, `h`, `l`, `c`, `v`, ...,
matched case-insensitively); when a bar has both a canonical key and an alias for it, the canonical
key wins.

```json
[
  { "timestamp": "2025-03-03", "open": 75.2, "high": 75.9, "low": 74.8, "close": 75.6, "volume": 820400 }
]
```

**Read as it is:** everything. `--symbol`, `--source` and `--currency` name the series, because a
bare array carries none of them:

```bash
mdsc check --file examples/recipes/bars-array.json --symbol DEMO --source my-export --currency USD
```

```text
DEMO (my-export) — sanity_score: 100/100
findings: 0 critical · 0 warning · 0 info
  No findings. 10 bars · 0 dividends · 0 splits checked.
```

## 4. yfinance `yf.download()` written with `to_csv()`

**Source:** yfinance [`yfinance/multi.py`](https://github.com/ranaroussi/yfinance/blob/76a51077463d0d493fd11c6dfb5790d26c01f5c3/yfinance/multi.py)
(commit `76a5107`) names the two column levels `Ticker` and `Price`; pandas
[`pandas/io/formats/csvs.py`](https://github.com/pandas-dev/pandas/blob/08e83311ecba725f0b3d8a00c90f160c0e7abb51/pandas/io/formats/csvs.py)
(commit `08e8331`, `_generate_multiindex_header_rows`) writes one row per level and then the index name.
Both read 2026-12-23.

```python
import yfinance as yf
yf.download("MSFT", period="1y", auto_adjust=False).to_csv("download.csv")
```

**Layout.** Three header rows. With `group_by="ticker"` the first two swap places. `actions=True` adds
`Dividends` and `Stock Splits`, and intraday data has `Datetime` in the third row.

```text
Price,Adj Close,Close,High,Low,Open,Volume
Ticker,DEMO,DEMO,DEMO,DEMO,DEMO,DEMO
Date,,,,,,
2025-03-03,50.35,50.6,50.9,49.8,50.1,1204300
```

**Read as it is:** the bars, the dividends and splits when the file has them (as in recipe 1), and the
symbol, which wins over `--symbol`. A column you added yourself, such as a moving average, is ignored and
named on stderr like `Adj Close`.

```bash
mdsc check --file examples/recipes/yfinance-download.csv --currency USD
```

```text
mdsc: note — ignored CSV column(s) in examples/recipes/yfinance-download.csv: "Adj Close"

DEMO (csv) — sanity_score: 100/100
findings: 0 critical · 0 warning · 0 info
  No findings. 10 bars · 0 dividends · 0 splits checked.
```

**Several tickers** in one download are an error, because each one is a series of its own. Write one file
per ticker. `dropna` removes the days on which only the other tickers traded:

```python
tickers = ["AAPL", "MSFT"]
data = yf.download(tickers, period="1y", auto_adjust=False)
for ticker in tickers:
    data.xs(ticker, axis=1, level="Ticker").dropna(how="all").to_csv(f"{ticker}.csv")
```

**To compare it** with a CSV that names no symbol, export with `multi_level_index=False` instead: `mdsc compare`
takes a named symbol and a missing one for two different instruments (`SYMBOL_MISMATCH`).

## 5. Alpha Vantage data in a pandas DataFrame

**Source:** the [`alpha_vantage`](https://github.com/RomelTorres/alpha_vantage/blob/abbbe09583abbe64e204052b225b59ece82c7113/alpha_vantage/alphavantage.py)
Python client (commit `abbbe09`, read 2026-12-23) builds the DataFrame from Alpha Vantage's JSON and keeps
its keys as column names. It names the index `date`; a DataFrame built by hand from the same JSON has no
index name, and pandas then writes an empty first header cell, as in this sample.

**Layout.** Numbered columns, newest row first. The adjusted series has its volume in `6. volume`.

```text
,1. open,2. high,3. low,4. close,5. volume
2025-03-14,121.4,122.1,120.85,121.75,3412870.0
```

**Read as it is:** the bars. The other columns of the adjusted series (`5. adjusted close`,
`7. dividend amount`, `8. split coefficient`) are ignored and named on stderr. The rows run newest-first,
as in recipe 2:

```bash
mdsc check --file examples/recipes/pandas-alphavantage.csv --symbol DEMO --currency USD
```

```text
DEMO (csv) — sanity_score: 85/100
findings: 0 critical · 1 warning · 0 info
  WARNING  TS_UNORDERED [2025-03-14] → flag
           The whole series runs newest-first: 10 bars from 2025-03-14 back to 2025-03-03. Any calculation that walks it in order (returns, gaps, positional slices) reads it backwards. Hypothesis: the vendor or the client library delivers descending order; sort ascending by timestamp before consuming.
```

**Change:** sort before you export: `df.sort_index().to_csv("prices.csv")`.

A first column without a name that holds anything but ISO dates is an error, not a guess: name it with
`df.to_csv("prices.csv", index_label="Date")`.

## Adding a recipe

A recipe needs an official source for its layout (documentation or source code, linked), a sample
in `examples/recipes/` with synthetic numbers, the command with its real output, and the sample
added to the list in `tests/recipes.test.ts`.
