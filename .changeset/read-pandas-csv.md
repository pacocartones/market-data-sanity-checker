---
"market-data-sanity-checker": minor
---

Read the CSV files that pandas users export, without changes. `mdsc check --file` and `mdsc compare --files` now read the CSV of yfinance's `yf.download()`, with its three header rows, and take the symbol from it; a first column without a name, when every value in it is an ISO date; and Alpha Vantage's numbered columns (`1. open` to `5. volume`, and `6. volume`), in JSON bars too. These files were an error before, except one with plain prices and a numbered volume, whose volume was ignored. A `yf.download()` file with several tickers is still an error, and now says how to write one file per ticker. A CSV whose `Symbol` or `Ticker` column has two symbols that share more than one date is now an error too (exit code 2): it was checked as one series, with a false duplicate for every shared date.
