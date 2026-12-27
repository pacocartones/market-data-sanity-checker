---
title: A trading day is missing from yfinance
---

# A trading day is missing from yfinance

**Symptom.** Your daily data jumps from one day to another and skips one that you expected.

**Cause.** One of these:

- **It is the last day you asked for.** `end` is
  [exclusive](https://github.com/ranaroussi/yfinance/blob/76a51077463d0d493fd11c6dfb5790d26c01f5c3/yfinance/multi.py#L95-L98):
  `end="2026-03-06"` stops at 5 March. Ask for one day more.
- **The market was closed.** Check the exchange's holiday calendar, not your own country's.
- **Yahoo's data did not have it.** For example, Friday 28 August 2026 was
  [missing for some US indices, ETFs and stocks](https://github.com/ranaroussi/yfinance/issues/2964).
  Download it again later, or take that day from another source.

## See it in pandas

```python
import pandas as pd
import yfinance as yf
df = yf.Ticker("AAPL").history(period="1y", auto_adjust=False)

weekdays = pd.bdate_range(df.index.min(), df.index.max())
print(weekdays.difference(df.index))
```

This lists every weekday without a row between your first and last day, so holidays appear
too. It cannot show a missing last day: check `end` for that.

## See it with mdsc

[`mdsc`](https://github.com/pacocartones/market-data-sanity-checker) is a free command-line tool that checks
price files. You need a [supported version of Node.js](https://github.com/pacocartones/market-data-sanity-checker#install); `npx`, which comes with it, downloads and runs `mdsc`.
**On one file, `mdsc check` does not report a single missing day:** it has no holiday calendar, so it only
reports a gap (`BAR_MISSING`) when five weekdays or more are missing in a row.

If you have the same ticker from a second source, `mdsc compare` counts the days that only one file has. Each
file is a CSV with date, open, high, low and close columns
([how to export one from Python](https://github.com/pacocartones/market-data-sanity-checker/blob/main/docs/recipes.md#coming-from-python)):

```bash
npx market-data-sanity-checker compare --files yahoo.csv,other.csv --currency USD
```

```text
mdsc: note — ignored CSV column(s) in yahoo.csv: "Adj Close"
mdsc: note — ignored CSV column(s) in other.csv: "Adj Close"

DEMO — yahoo.csv vs other.csv — consistency_score: 100/100
compared dates: 9 · only in yahoo.csv: 0 · only in other.csv: 1
findings: 0 critical · 0 warning · 0 info
  No findings. Both sources agree within tolerance across 9 shared dates.
```

Read the line `compared dates`: `only in other.csv: 1` is the missing day. It is a count, not a finding: the
score stays at 100 and `mdsc` does not say which day it is. To find it, use the pandas lines
above on your own yfinance data.

The numbers are synthetic, for an invented ticker `DEMO` that the files name themselves: `other.csv` is
[this sample](https://github.com/pacocartones/market-data-sanity-checker/blob/main/examples/recipes/yfinance-download.csv) and
`yahoo.csv` is a copy without the row of 2025-03-06.

## When you don't need mdsc

To find one missing day, pandas is enough. `mdsc` adds something when you also want to know whether the
prices of two sources agree, or whether one file has
[a 50% drop that never happened](yfinance-50-percent-drop.md).

See also: [yfinance close price does not match Yahoo](yfinance-close-does-not-match-yahoo.md)
