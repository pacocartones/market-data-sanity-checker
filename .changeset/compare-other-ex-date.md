---
"market-data-sanity-checker": minor
---

`mdsc compare` now tells you both ex-dates of a dividend or split that the two sources report on different days. When `DIVIDEND_MISMATCH` reports `amount_differs`, or `SPLIT_MISMATCH` reports `ratio_differs`, for two events matched a few days apart, the evidence also has `exDate_b`, the ex-date in the second source, right after `exDate`. When both sources give the same ex-date, the evidence stays exactly as before. Nothing else changes: `exDate` and the finding's date are still the first source's, and the matching, texts and severities are the same.
