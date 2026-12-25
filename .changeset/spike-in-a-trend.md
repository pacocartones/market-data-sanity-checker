---
"market-data-sanity-checker": patch
---

`PRICE_SPIKE_INTRADAY` gives `info`, not `warning`, for a close that is far from its neighbours when the close before it or the next one is also more than half that far, as at the peak of a climb of several days or in a fall that mostly stays. In 23 sessions of 1,082 Taiwanese shares, its warnings on moves that the exchange confirms go from 47 to 20. No finding disappears and no `critical` changes. When this was the only reason for the warning, the score goes up by 10 points, so `--fail-on warning` and `--min-score` can pass where they failed.

What you lose: a single wrong close is `info` too when a real move the day before or the day after covers more than half of its distance. With wrong closes of 11% to 25% planted in real and simulated prices, that was fewer than 2 in 100. To get the warnings back, set `severity: warning` for the rule; that also lowers its `critical` findings to `warning`.
