---
"market-data-sanity-checker": patch
---

`STALE_PRICE` says that trading volume was present only when a bar of the run has volume. Without any, it says so and names the other causes: a halt, or a price that is held fixed, such as a pegged currency. A run of closes at zero or below is no longer reported here as well, because `PRICE_NONPOSITIVE` (critical) already reports every bar of it; if you turned that rule off, such a run is now silent.
