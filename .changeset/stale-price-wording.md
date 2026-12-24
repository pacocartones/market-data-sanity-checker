---
"market-data-sanity-checker": patch
---

`STALE_PRICE` says that trading volume was present only when a bar of the run has volume. Without any, it says so and names the other causes: a halt, or a price that is held fixed, such as a pegged currency. A run of closes at zero is no longer reported here as well, because `PRICE_NONPOSITIVE` (critical) already reports every bar of it: the score of a series with no other frozen run goes up by up to 15 points, such as from 40 to 55. If you turned `PRICE_NONPOSITIVE` off, a run of zeros is now silent.
