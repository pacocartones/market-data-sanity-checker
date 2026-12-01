---
"market-data-sanity-checker": patch
---

`CLOSE_DIVERGENCE` and `PRICE_DATE_MISMATCH` now skip a shared date when either close is not a finite positive number, as `CURRENCY_MISMATCH` already did. Until now they only checked that a close was above zero, so an infinite close got through: its divergence was not a number, `CLOSE_DIVERGENCE` could report a median of "NaN%" or nothing depending on where that date fell in the series, and `PRICE_DATE_MISMATCH` reported the date as "NaN%" apart. This is a fix for SDK callers who pass data that was not validated to `runCompareRules` or `compareDatasets`: `mdsc compare` never let such a close through, because the dataset schema rejects it in files and the Yahoo and Alpha Vantage connectors drop bars whose close is not finite.

When a known sub-unit pair (GBX/GBP, ZAC/ZAR, ILA/ILS) shares no date at all, the `CURRENCY_MISMATCH` explanation now says that the two series share no date, instead of "only 0 shared date(s) have positive closes on both sides". With one or more shared dates the text is unchanged, and the severity, reason and evidence do not change.
