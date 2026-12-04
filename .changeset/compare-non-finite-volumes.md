---
"market-data-sanity-checker": patch
---

`VOLUME_DIVERGENCE` now skips a shared date when either volume is not a finite positive number. Before, an infinite volume was kept, so the median ratio, the worst date and the explanation could show `Infinity` or `NaN`. This only affects datasets passed to the SDK without schema validation: files read by the CLI and data from the Yahoo and Alpha Vantage connectors never carry an infinite volume. Findings on valid data are unchanged.
