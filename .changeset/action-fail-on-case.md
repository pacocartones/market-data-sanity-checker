---
"market-data-sanity-checker": patch
---

The GitHub Action takes the `fail-on` input in any case, as the CLI does: `fail-on: Warning` now gates on warnings instead of stopping the step with "'fail-on' must be critical, warning or info".
