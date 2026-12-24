---
"market-data-sanity-checker": patch
---

Fewer false findings on correct data; scores of the affected series go up.

- `SPLIT_NOT_ADJUSTED` (critical) no longer fires on a move of one price tick, such as 0.01 to 0.02, or on a drop that a dividend with its ex-date that day explains. An unregistered split on a dividend day is still `critical`, unless the registered amount alone explains the drop. The explanation cites volume as evidence only when it moved the other way.
- `RETURN_SPIKE` judges what is left of a move after the dividend of that day, instead of saying that no corporate action is registered.
- `STALE_PRICE` needs the same high, low and close, not only the same close, for 3 sessions. Trading halts no longer look frozen, and cheap stocks do so far less often. A feed that freezes only the close is no longer reported.
- `ZERO_VOLUME_MOVED` is silent when a series of 10 bars or more never has volume, as Yahoo gives currencies and indices. It is also silent if a provider loses the volume of a whole stock.
- `OHLC_INCONSISTENT` (critical) ignores differences below one part in 10⁹, which adjusting prices leaves behind.
