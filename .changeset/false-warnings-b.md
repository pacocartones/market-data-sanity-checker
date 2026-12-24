---
"market-data-sanity-checker": patch
---

Fewer false findings on correct data; scores of the affected series go up.

- `EXDATE_MISPLACED` needs the later drop to stand out from the daily moves of the series: more than 2.5 robust standard deviations (`minDropSigmas`). Prices already adjusted for the dividend, or an ordinary fall, trigger it less often. A misplaced ex-date whose drop is not larger than that is no longer reported; set `minDropSigmas` to 0 for the previous behaviour.
- `SYMBOL_MAPPING_SUSPECT` is `info`, not `warning`, when the country of the ISIN is not the one of the exchange, because every foreign listing looks like that. `--fail-on warning` no longer stops on it. A wrong check digit is still a `warning`.
- `BAR_MISSING` is `info`, not `warning`, for a gap of 5 or 6 weekdays in Shanghai or Shenzhen (`.SS`, `.SZ`) around National Day or the Lunar New Year. Longer gaps, and gaps at other dates, are still a `warning`.
- `OHLC_INCONSISTENT` (critical) no longer fires when one price of a bar is another one rounded to 32 bits. A price one tick outside the range is still `critical`, except in some bars above about 100,000 that mix adjusted 64-bit and 32-bit prices, where a cent is smaller than that rounding.
