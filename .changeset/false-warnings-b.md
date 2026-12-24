---
"market-data-sanity-checker": patch
---

Fewer false findings on correct data; scores of the affected series go up.

- `EXDATE_MISPLACED` needs the later drop to stand out from the daily moves of the series: more than 2.5 robust standard deviations (`minDropSigmas`). Prices already adjusted for the dividend, or an ordinary fall, trigger it less often. A misplaced ex-date whose drop is not larger than that is no longer reported, most often when the volatility of the series changes a lot; set `minDropSigmas` to 0 for the previous behaviour.
- `SYMBOL_MAPPING_SUSPECT` is `info`, not `warning`, when the country of the ISIN is not the one of the exchange, because every foreign listing looks like that. `--fail-on warning` no longer stops on it. A wrong check digit is still a `warning`.
- `BAR_MISSING` is `info`, not `warning`, for a gap of 5 or 6 weekdays in Shanghai or Shenzhen (`.SS`, `.SZ`) around National Day or the Lunar New Year. Longer gaps, and gaps at other dates, are still a `warning`.

To get the `info` findings back as warnings, set `severity: warning` for `SYMBOL_MAPPING_SUSPECT` or `BAR_MISSING` in the configuration.
