---
"market-data-sanity-checker": patch
---

`RETURN_SPIKE` gives a `warning` only when the move looks like an error or cannot be checked: the next close undoes more than half of it, it is 20% or more, or it is at the first or last bar. A smaller move that stays, such as a real fall after bad results, is now `info`. No finding disappears. When this was the only reason for the warning, the score goes up by 10 points, so `--fail-on warning` and `--min-score` can pass where they failed.

What you lose, when the jump is under 20%: two or more wrong closes in a row, a wrong level that stays, and a single wrong close when the price really moved the next day and hides the way back are now `info` too. To get the warnings back, set `severity: warning` for the rule; that also raises its milder outliers, which were already `info`.
