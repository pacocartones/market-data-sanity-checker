---
"market-data-sanity-checker": patch
---

Stop false findings when a dividend falls on the day of a split and `adjustmentFactor` is right. An 8% dividend with a 4:1 split changes the factor by more than the split alone, so correct prices got a `critical` `SPLIT_NOT_ADJUSTED`; other sizes got a `SPLIT_NOT_ADJUSTED` warning or a `RETURN_SPIKE`. Both rules now take the dividend into account when the factor carries it. With a reverse split registered, `DIV_NOT_ADJUSTED` no longer judges a dividend when the factor before it is 1.25 or more: that factor comes from the split and hides the dividend, right or missing. Below 1.25 (a 4:5 split with a 5% dividend, or a 2:3 with 20%) it can still fire on correct prices.
