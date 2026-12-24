---
"market-data-sanity-checker": patch
---

`SPLIT_NOT_ADJUSTED` is a `warning`, not `critical`, for a drop the size of a 3:2 split (about 32% to 35%) with no split registered near it, and it says that the fall may be real. A real 3:2 split left unadjusted, or a single bad close of that size, is still reported, but it no longer blocks by default, and `--fail-on critical` no longer stops on it. The score goes up by 25 points when this was the rule's only critical case (from 60 to 85 with no other finding), so `--min-score` may pass where it failed. Every other ratio is unchanged. Set `severity: critical` for the rule to block on it again; that also makes its other warnings critical.
