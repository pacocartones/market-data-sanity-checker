Reports two price errors it used to miss, and gives fewer false findings. **The same data can now give other findings and another score.** A run with `--fail-on warning`, `--fail-on info` or `--min-score` may fail where it passed, and some runs that failed on correct data will pass. The new findings are warnings: without those options they fail nothing, unless your config sets these rules to `critical`.

**New warnings** (scores can go down)

- `PRICE_SPIKE_INTRADAY` in `mdsc check`: a high at least twice, or a low at most half, both the close of that day and the one before. Very volatile stocks can trigger it with real trades.
- `CLOSE_DIVERGENCE` in `mdsc compare`: 5 or more shared dates in a row that are over 2% apart by a steady ratio, such as a split that only one source applied. A dividend of more than 2% adjusted in only one source can trigger it too.

**Findings that go away or get lighter** (scores go up)

- No longer `critical`, but silent: `SPLIT_NOT_ADJUSTED` on a move of one price step or when a dividend of that day explains it, `OHLC_INCONSISTENT` on rounding noise, and `SYMBOL_MISMATCH` when only one of the two files names its symbol.
- Now `info`, not `warning`: `SYMBOL_MAPPING_SUSPECT` when the country of the ISIN is not the one of the exchange, and `BAR_MISSING` for gaps of 5 or 6 weekdays around the two long holidays in Shanghai and Shenzhen.
- `STALE_PRICE`, `ZERO_VOLUME_MOVED`, `EXDATE_MISPLACED`, `DIV_NOT_ADJUSTED` and `RETURN_SPIKE` fire less often on correct data.
- A run of zero prices gets only `PRICE_NONPOSITIVE` (critical), no longer a second finding from `STALE_PRICE`, and that rule no longer speaks of trading volume when the data has none.
- Some real errors are now silent too, among them a price frozen with volume 0 for up to 10 sessions, a freeze of only the close, a stock whose volume is always 0, a misplaced ex-date whose drop does not stand out from the usual daily moves, and a wrong file that names no symbol.

**What to do**

- If you use `--fail-on` or `--min-score`, try this version on your usual data before you update the job.
- To get the two `info` cases back as warnings, set `severity: warning` for those rules in your config. To make the new checks less strict, raise `rangeFactor` (`PRICE_SPIKE_INTRADAY`) or `minRunDates` (`CLOSE_DIVERGENCE`, under `compareRules`).

**Announced for 2.0** (for now only the two new messages below; reports and exit codes stay the same)

- `mdsc compare --providers` will report invalid provider data as `SCHEMA_INVALID` and exit 1. It still compares that data, and now prints a note on stderr.
- `checkMarketData` and `compareDatasets` will reject a rule id they do not have. They still ignore it, and now warn with the code `MDSC_UNKNOWN_RULE`.
- `mdsc schema` and the exported report schemas will be v2, and an unexpected error in the CLI will exit 2, not 1.
- The last 1.x minor will get security fixes for 6 months after 2.0.0.

The rule ids, the command-line options, the meaning of the exit codes and the v1 JSON schemas do not change.
