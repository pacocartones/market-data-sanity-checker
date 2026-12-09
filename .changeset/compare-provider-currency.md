---
"market-data-sanity-checker": minor
---

`mdsc compare --providers` now takes `--currency`, as `--files` does: one code for both providers, or two separated by a comma in the order of `--providers`. It only fills a side whose provider sent no currency; a currency the provider sent wins on its side, and a note on stderr says so when it differs from the code you gave. `CURRENCY_MISMATCH` no longer reports a missing currency when the closes of the two sources already agree (a median gap within `residualTolerance`, 0.5%, over at least `minSharedDates` shared dates). For `--providers yahoo,alpha-vantage`, where Alpha Vantage sends no currency, that means no info finding on every run when the closes agree, so the consistency score that 1.10 lowered by 5 comes back; and `--currency` now fills the Alpha Vantage side. A missing currency with closes further apart, or too few shared dates, is reported as before.
