---
"market-data-sanity-checker": patch
---

`mdsc compare` no longer reports a `critical` `SYMBOL_MISMATCH` when only one of the two files names its symbol. The file without one takes the other's, so the report and its findings show that symbol instead of `UNKNOWN`. Two different symbols are still `critical`.
