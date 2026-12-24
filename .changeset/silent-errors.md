---
"market-data-sanity-checker": minor
---

Report two gross errors that used to pass without a warning. Data that has them now scores lower, and `--fail-on warning` stops on them.

- `PRICE_SPIKE_INTRADAY` gives a `warning` when a high is at least twice (`rangeFactor`), or a low at most half, both its close and the previous one: a high 100 times the price, or a low of 0.01 on a stock worth 100. A move of one price step is silent, so a stock worth a few cents is not flagged for it; one whose prices were adjusted for several dividends still can be. On the first bar, or after bars that did not move, only a high from 2.5 times is seen. Very volatile stocks can trigger it with real trades.
- `CLOSE_DIVERGENCE` in `mdsc compare` also gives its `warning` when at least 5 shared dates in a row (`minRunDates`) are more than 2% apart (`dateTolerancePct`) by a steady ratio, such as a stretch where only one source applied a split. Closes that differ only by rounding do not count. Until now it stayed silent while more than half of the dates agreed. A dividend of more than 2% adjusted in only one source can trigger it too. `PRICE_DATE_MISMATCH` no longer calls its dates isolated.
