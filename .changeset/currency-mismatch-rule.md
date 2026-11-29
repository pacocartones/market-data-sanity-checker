---
"market-data-sanity-checker": minor
---

New compare rule `CURRENCY_MISMATCH`: `mdsc compare` now reads the currency labels of the two sources. Until now a USD series and a pence (GBX) series with the same numbers scored 100/100, and the labels were never looked at.

What you now see in `mdsc compare`, at most one finding per pair:

- **warning** when the two sources carry different currencies (for example USD and EUR), or a known sub-unit pair (GBX/GBP, ZAC/ZAR, ILA/ILS) whose closes are not scaled ×100 as the labels say, which usually means one label is wrong. It is also a warning when the pair cannot be checked because fewer than 5 shared dates have positive closes.
- **info** when one source has no currency (Alpha Vantage, for example), with the measured close ratio, or when a known sub-unit pair is scaled exactly as the labels say (80× to 120×), with how to rescale.

The vendor spellings `GBp` and `ZAc` count as `GBX` and `ZAC` in this comparison only; the dataset schema and the connectors do not change.

**Which findings it replaces.** When both sources carry a currency and the two differ, `CLOSE_DIVERGENCE`, `PRICE_DATE_MISMATCH` and the "different amount" case of `DIVIDEND_MISMATCH` no longer report on that pair: the gap is a unit difference, and `CURRENCY_MISMATCH` reports it once. A GBX/GBP pair that used to show one `CLOSE_DIVERGENCE` warning plus one `PRICE_DATE_MISMATCH` per date now shows one `CURRENCY_MISMATCH` info, so its `consistency_score` changes (80 → 95 in that example). Dividends missing from one side, `SPLIT_MISMATCH` and `VOLUME_DIVERGENCE` are reported as before. Pairs where both sources carry the same currency, or neither does, give exactly the same findings as before; pairs where only one source carries a currency gain one `CURRENCY_MISMATCH` info and keep every other finding.

The catalog now has 39 rules (9 compare rules). Tune or disable the rule under `compareRules.CURRENCY_MISMATCH` (`scaleTolerance`, default 0.2; `minSharedDates`, default 5).
