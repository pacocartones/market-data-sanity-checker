Catches registered splits that were never applied, and reads pandas CSV files. Most setups need no change, but **the same data can now give new findings and a lower score**, so a run with `--fail-on` or `--min-score` may fail where it passed, and a CSV that mixes symbols is now an error (exit code 2):

- A split that is registered in your data but not applied to its prices is no longer silent. Until now that file could score 100/100. It is a warning when the data has no `adjustmentFactor`, because raw prices look the same, and critical when the factor does not carry the split.
- If you check raw prices on purpose, that warning is expected: pass an `adjustmentFactor` that carries the split in JSON, or turn `SPLIT_NOT_ADJUSTED` off in your config.
- The default CSV of yfinance's `yf.download()` for one ticker, a pandas index without a name and Alpha Vantage's numbered columns are read as they are.
- A CSV with rows of two symbols on more than one shared date is now an error that says how to split it. Before, it was checked as one series.

The rule ids, the options, the meaning of the exit codes and the v1 JSON schemas do not change.
