---
"market-data-sanity-checker": patch
---

Stop reporting dividends and splits outside the days both sources cover. Comparing a short series with a longer one gave a false `DIVIDEND_MISMATCH` or `SPLIT_MISMATCH` for every event that only the longer one could have. Events within the common days, first and last included, are still reported, and so is every missing event when a source has no bars or the two ranges do not overlap.
