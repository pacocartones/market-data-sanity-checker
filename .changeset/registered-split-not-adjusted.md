---
"market-data-sanity-checker": minor
---

Warn when a split is registered but the prices were never adjusted for it. Until now, a split registered within three days of the jump silenced `SPLIT_NOT_ADJUSTED`, so the exact error the rule is for scored 100/100. **After updating you may see new findings and lower scores on the same data**, and a run with `--fail-on` or `--min-score` may fail where it passed:

- The price jumps by the registered ratio and the bars have no `adjustmentFactor` (always the case with a CSV file): `warning`. If you use raw prices on purpose, they may be correct: apply the split before computing returns, pass `adjustmentFactor` in the JSON input, or turn the rule off in your config.
- The price jumps by the registered ratio and `adjustmentFactor` does not carry the split: `critical`.
- The price jumps by the size of a different split than the registered one: `warning`.

Adjusted prices, and raw prices whose `adjustmentFactor` carries the split, give no `SPLIT_NOT_ADJUSTED` finding; a large real move on the split day can still be a `RETURN_SPIKE`. That rule now leaves every jump of the registered ratio to `SPLIT_NOT_ADJUSTED`, also ratios such as 1:15, and names the split when one is registered near a move of another size. If you set the severity of `SPLIT_NOT_ADJUSTED` to `critical` in your config, all these findings are `critical`. The rule ids, the options and the JSON schemas do not change.
