---
"market-data-sanity-checker": minor
---

Reading CSV and JSON exports from other tools needs fewer workarounds:

- **`--currency <code>`** on `mdsc check` and `mdsc compare --files` records the trading currency of a file, so a CSV no longer has to be converted to JSON to record it (and `CURRENCY_SUSPECT` stops reporting it as missing). The code is validated like a dataset's `currency` (three uppercase letters, for example `USD` or `GBX`); an invalid one exits with code 2 before anything is read. A currency already in a JSON file wins over the option. In the SDK it is `IngestOptions.currency`.
- **`Dividends` and `Stock Splits` CSV columns** (the yfinance `Ticker.history()` layout, matched case-insensitively) are now read: each non-zero value becomes a dividend or a split dated by its row. A split ratio r becomes r-for-1 when r ≥ 1 and 1-for-(1/r) when r < 1, so `2.0` is a 2-for-1 split and `0.5` a 1-for-2 reverse split.
- **Ignored CSV columns are reported** instead of being dropped silently: the CLI prints one line per file on stderr naming them, for example `mdsc: note — ignored CSV column(s) in history.csv: "Adj Close"`. stdout and the JSON and Markdown reports are unchanged. In the SDK, pass `IngestOptions.onIgnoredColumns` to receive the names.
- **JSON bars accept the CSV header aliases** (`date`, `o`, `h`, `l`, `c`, `v` and the rest), from the same alias map. When a bar has both a canonical key and an alias, the canonical key wins.
- **`--symbol` help text is corrected**: for files it is a fallback used only when the file has no symbol; a JSON dataset's own `symbol` wins, as it always has. The GitHub Action's `symbol` input description says the same.
