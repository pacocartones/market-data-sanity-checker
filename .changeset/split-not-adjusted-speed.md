---
"market-data-sanity-checker": patch
---

`SPLIT_NOT_ADJUSTED` is faster on long histories with many dividends. It parsed every dividend date again for every bar; now it parses them only near a registered split. The findings do not change.
