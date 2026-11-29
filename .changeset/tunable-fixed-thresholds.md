---
'market-data-sanity-checker': minor
---

Make the last four fixed rule thresholds configurable in `mdsc.config.json`, so every threshold is now project-tunable as the README says. `RETURN_SPIKE` gets `fullSeverityZscore` (default 5) and `fullSeverityReturnPct` (default 0.08, that is 8%): a spike below both keeps being reported as info instead of a warning. `DIV_SPECIAL_MISCLASSIFIED` gets `peerWindowDays` (default 1095, that is 3 years): how far back the issuer's regular dividends are compared. `DIV_NOT_ADJUSTED` gets `maxFactorBars` (default 5): how many bars before the ex-date are sampled. The defaults are the values used so far, so reports do not change unless you set them; `mdsc rules` now lists them with the other defaults.
