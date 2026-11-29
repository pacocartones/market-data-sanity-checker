---
'market-data-sanity-checker': patch
---

`PRICE_SPIKE_INTRADAY` now reports far fewer `critical` findings on large real moves. It still finds the same closes, but it only reports `critical` (block) when the close is at least 50% away from its neighbourhood median and the next session closes within 3% of that median: a gross tick that fully reverts, like the BRK.A bad print of 3-Jun-2024, which stays `critical`. Every other occurrence, such as a large-cap stock closing 10–20% below its neighbourhood and recovering only part of the gap the next day, is now a `warning` (flag), with an explanation that it may be a real move to check against a second source. The two thresholds are new parameters, `grossDeviationPct` (0.5) and `reversalTolerancePct` (0.03), and the finding's evidence gains `next_close_from_median_pct`.
