---
"market-data-sanity-checker": patch
---

The `DIVIDEND_FX_MISMATCH` explanation no longer says that applying the dividend in the price currency overstates yield and total return. When the dividend is in another currency than the price series, the error can go either way, so the text now says that yield and total return come out wrong. It also says that a sub-unit counts as another currency: 1 GBP is 100 GBX.
