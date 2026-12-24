---
"market-data-sanity-checker": patch
---

`mdsc check` now reads the bars by date, whatever the order of the file. `checkMarketData` does too. In a newest-first file, such as Alpha Vantage's CSV, a fall of 19% was reported as a rise of 23% on the day before, some unadjusted splits were missed and `BAR_MISSING` never fired. `TS_UNORDERED` still reports the order. Apart from it, a file with one bar per date now gives the same findings in any order. A file already in date order gives the same report as before. A custom rule added to `registry` gets the bars by date too.

What changes for a file out of order: findings can appear, disappear or change severity, date and numbers, so the score can go up or down and `--fail-on` can pass or fail where it did not. When a rule has several findings of the same severity, the one shown is picked in date order, not in file order. A bar with a wrong date is now compared with the bars around that date, so besides the date rules it can also set off `RETURN_SPIKE`, `PRICE_SPIKE_INTRADAY` or `SPLIT_NOT_ADJUSTED`. When a date is repeated in a file out of order, its bars are now next to each other: that can hide a jump from `RETURN_SPIKE` and `PRICE_SPIKE_INTRADAY`, or set off `STALE_PRICE` with three equal copies. `TS_DUPLICATED` still reports the repeated dates as `critical`.
