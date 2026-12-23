---
"market-data-sanity-checker": minor
---

Warn when a split is registered but the prices were never adjusted for it. Until now, a split registered within three days of the jump silenced `SPLIT_NOT_ADJUSTED`, so the exact error the rule is for scored 100/100. **After updating you may see new findings and lower scores on the same data**, and a run with `--fail-on` or `--min-score` may fail where it passed:

- The price jumps by the registered ratio and the file has no `adjustmentFactor` (always the case with a CSV file): `warning`. If you use raw prices on purpose, they may be correct: apply the split before computing returns, pass `adjustmentFactor` in the JSON input, or turn the rule off in your config.
- The price jumps and `adjustmentFactor` does not carry the split: `critical`.
- The price jumps by the size of a different split than the registered one: `warning`.

Adjusted prices, and raw prices whose `adjustmentFactor` carries the split, give no finding. This now includes ratios such as 1:15, which `RETURN_SPIKE` used to report with "no corporate action registered"; when a registered split is near a move of another size, that rule now names the split. The rule ids, the options and the JSON schemas do not change.
