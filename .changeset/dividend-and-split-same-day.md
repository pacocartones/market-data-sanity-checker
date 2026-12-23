---
"market-data-sanity-checker": patch
---

Stop false findings when a dividend falls on the day of a split and `adjustmentFactor` is right. An 8% dividend with a 4:1 split changes the factor by more than the split alone, so correct prices got a `critical` `SPLIT_NOT_ADJUSTED`; other sizes got a `SPLIT_NOT_ADJUSTED` warning or a `RETURN_SPIKE`. Both rules now take the dividend into account when the factor carries it. `DIV_NOT_ADJUSTED` no longer fires on raw prices before a reverse split, whose factor is far above 1 and says nothing about the dividend.
