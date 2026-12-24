---
"market-data-sanity-checker": patch
---

`mdsc compare` no longer reports a `critical` `SYMBOL_MISMATCH` when only one of the two files names its symbol. The file without one takes the other's, so the report and its findings show that symbol instead of `UNKNOWN`. Two different symbols are still `critical`. A wrong file that names no symbol is no longer blocked for that alone; only its prices, dates or other data can give it away.
