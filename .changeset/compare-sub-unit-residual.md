---
"market-data-sanity-checker": minor
---

`CURRENCY_MISMATCH` now reports the gap left after rescaling a sub-unit pair (GBX/GBP, ZAC/ZAR, ILA/ILS). Until now, closes scaled within `scaleTolerance` (80× to 120×) gave one info, and a real gap of up to 20% after dividing by 100 was reported nowhere.

- **warning `sub_unit_residual`** when the median gap after rescaling is above `residualTolerance` (new parameter, default 0.005, the 0.5% of `CLOSE_DIVERGENCE`). The evidence adds `median_residual_pct`.
- **info `sub_unit_pair`**, as before, at or below it.
- A sub-unit pair with no shared dates is now an info (`INSUFFICIENT_OVERLAP` already reports it as critical).

**Gates.** `--fail-on warning` and `--min-score` can now fail on sub-unit pairs that gave only an info. Closes rounded to two decimals in the major unit can exceed 0.5% on their own below about 0.50; raise the threshold with `{"compareRules": {"CURRENCY_MISMATCH": {"params": {"residualTolerance": 0.01}}}}`.
