---
"market-data-sanity-checker": patch
---

`mdsc compare` (and `runCompareRules`) no longer reports `DIVIDEND_MISMATCH` or `SPLIT_MISMATCH` when it compares data with an identical copy of itself. Until now, when one source had two dividends or two splits less than 7 days apart (`matchWindowDays`), each event was paired with the first event in the other source's list within that window, not with the closest one, so a copy of the same data could be reported as an amount or ratio mismatch.

Dividends and splits are now paired one-to-one: an event on the same date first (several events on one date, such as a regular and a special dividend, each pair with their own copy, and events of the same amount or ratio on one date pair first even when their other fields differ), otherwise the nearest unpaired event within the window. The result no longer depends on which file is `a` and which is `b`, or on the order of the events in the input. Because an event can no longer be shared, two events that used to be paired with the same event on the other side are now one pair and one event reported as missing (`missing_in_a` or `missing_in_b`). The evidence keys, messages and default parameters are unchanged.
