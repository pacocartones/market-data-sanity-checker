---
"market-data-sanity-checker": patch
---

`mdsc check --provider yahoo` now works on London and Johannesburg symbols. Yahoo labels them `GBp` (pence) and `ZAc` (cents), which the dataset schema rejects, so the check ended in one `SCHEMA_INVALID` critical (score 60, exit 1) and no rule ran, although the data itself was fine. The Yahoo connector now stores those two labels in the schema form, `GBX` and `ZAC`, and the rules run as on any other symbol. Only the label changes: prices and dividends are not rescaled. Any other label is kept as Yahoo sends it, so an unknown spelling still shows up as `SCHEMA_INVALID`, and `GBp` never becomes `GBP`. Files are not changed: a JSON file that carries `GBp` still fails validation, as before. In `mdsc compare --providers`, `CURRENCY_MISMATCH` evidence for a Yahoo London symbol now shows `GBX` instead of `GBp`; the comparison itself is the same.
