---
"market-data-sanity-checker": patch
---

Fewer false findings on correct data; scores of the affected series go up.

- `SPLIT_NOT_ADJUSTED` (critical) no longer fires on a move of one price tick, such as 0.01 to 0.02, or on a drop that a dividend in the same currency with its ex-date that day explains to within 7.5%. Any other unregistered split on a dividend day is still `critical`. The explanation cites volume as evidence only when it moved the other way.
- `RETURN_SPIKE` judges what is left of a move after the dividend of that day, also when the whole drop has the size of a split, and no longer says that no corporate action is registered.
- `STALE_PRICE` needs the same high, low and close, not only the same close, for 3 sessions. Cheap stocks look frozen far less often. A price frozen with volume 0 right after a traded session is silent for up to 10 sessions (`maxHaltSessions`), because a trading halt looks the same, and still a `warning` when longer. A freeze that short, or one of only the close, is no longer reported.
- `ZERO_VOLUME_MOVED` is silent when a series of 10 bars or more never has volume, as Yahoo gives currencies and indices. It is also silent if a provider loses the volume of a whole stock.
- `OHLC_INCONSISTENT` (critical) ignores differences below one part in 10⁹, which adjusting prices leaves behind.
