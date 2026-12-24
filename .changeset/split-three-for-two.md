---
"market-data-sanity-checker": patch
---

`SPLIT_NOT_ADJUSTED` is a `warning`, not `critical`, for a drop the size of a 3:2 split (about 32% to 35%) with no split registered near it, and it says that the fall may be real. A real 3:2 split left unadjusted is still reported, but it no longer blocks by default, and `--fail-on critical` no longer stops on it. Every other ratio is unchanged. Set `severity: critical` for the rule to block on it again; that also makes its other warnings critical.
