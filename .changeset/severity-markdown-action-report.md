---
'market-data-sanity-checker': patch
---

Three small fixes:

- **Severity downgrades never raise the severity.** `PRICE_SPIKE_INTRADAY`, `RETURN_SPIKE` and `SPLIT_RATIO_IMPROBABLE` deliberately lower some findings (to `warning` or `info`). When you call `rule.check()` directly with a lower configured severity, a lowered finding now keeps the lower of the two: with `severity: 'info'`, a partial-reversal `PRICE_SPIKE_INTRADAY` finding is `info` (action `review`), no longer `warning`. Severities in reports from `mdsc check` and `checkMarketData()` do not change.
- **The Markdown report shows how many times a rule fired.** As in the terminal output, the rule cell reads `BAR_MISSING ×3` when the rule fired 3 times (nothing is added for a single occurrence), in both `check` and `compare` Markdown reports.
- **The GitHub Action keeps each run's report.** Each run now writes its JSON report to its own file, `$RUNNER_TEMP/mdsc-report-XXXXXXXX.json` (8 random characters), instead of the fixed `$RUNNER_TEMP/mdsc-report.json`. When a job runs the Action twice, the first step's `report` output and its "Full report" summary line keep pointing at its own results. Read the path from the `report` output rather than assuming a file name. A run that produces no report leaves no report file behind.
