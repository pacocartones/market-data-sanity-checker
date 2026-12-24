---
"market-data-sanity-checker": patch
---

`RETURN_SPIKE` gives a `warning` only when the move looks like an error or cannot be checked yet: the next close undoes it, it is 20% or more, or it is on the latest bar. A smaller move that stays, such as a real fall after bad results, is now `info`. No finding disappears, but scores can go up, and `--fail-on warning` stops less often.

What you lose: two or more wrong closes in a row, or a wrong level that stays, are now `info` too when the jump is under 20%, so `--fail-on warning` no longer stops on them. To get the warnings back, set `severity: warning` for the rule; that also raises its milder outliers, which were already `info`.
