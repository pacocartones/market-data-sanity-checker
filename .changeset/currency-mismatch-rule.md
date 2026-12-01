---
"market-data-sanity-checker": minor
---

New compare rule `CURRENCY_MISMATCH`: `mdsc compare` now reads the currency labels of the two sources. Until now a USD series and a pence (GBX) series with the same numbers scored 100/100, and the labels were never looked at.

What you now see in `mdsc compare`, at most one finding per pair:

- **warning** when the two sources carry different currencies (for example USD and EUR), or a known sub-unit pair (GBX/GBP, ZAC/ZAR, ILA/ILS) whose closes are not scaled ×100 as the labels say, which usually means one label is wrong. It is also a warning when the pair cannot be checked because fewer than 5 shared dates have positive closes.
- **info** when one source has no currency (Alpha Vantage, for example), with the measured close ratio, or when a known sub-unit pair is scaled as the labels say within `scaleTolerance` (80× to 120× by default), with how to rescale. The closes of that pair are not compared further, so a difference left after rescaling, within that tolerance, is not reported.

The vendor spellings `GBp` and `ZAc` count as `GBX` and `ZAC` in this comparison; the dataset schema does not change. A non-empty label that the schema does not accept (for example `usd` or `USDX`) counts as no usable currency: it is shown as `invalid` and gives one info.

**Which findings it replaces.** When both sources carry a currency and the two differ, `CLOSE_DIVERGENCE`, `PRICE_DATE_MISMATCH` and the "different amount" case of `DIVIDEND_MISMATCH` no longer report on that pair: the gap is a unit difference, and `CURRENCY_MISMATCH` reports it once. A GBX/GBP pair that used to show one `CLOSE_DIVERGENCE` warning plus one `PRICE_DATE_MISMATCH` per date now shows one `CURRENCY_MISMATCH` info, so its `consistency_score` changes (80 → 95 in that example). Dividends missing from one side, `SPLIT_MISMATCH` and `VOLUME_DIVERGENCE` are reported as before. Pairs where both sources carry the same currency, or neither does, give exactly the same findings as before; pairs where only one source carries a currency gain one `CURRENCY_MISMATCH` info and keep every other finding.

**Gates.** `mdsc compare` can now fail on pairs that passed before: `--fail-on info` or `--min-score` when only one side has a currency (the score drops by 5), and `--fail-on warning` or `--min-score` when the two currencies differ. Label the other source, or turn the rule off with `{"compareRules": {"CURRENCY_MISMATCH": {"enabled": false}}}` after upgrading (1.9.0 rejects a rule id it does not know).

The catalog now has 39 rules (9 compare rules). Tune or disable the rule under `compareRules.CURRENCY_MISMATCH` (`scaleTolerance`, default 0.2; `minSharedDates`, default 5).
