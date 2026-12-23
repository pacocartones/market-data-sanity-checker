---
"market-data-sanity-checker": minor
---

Compare matched dividends using their valid explicit currency labels before the series fallback. Report differing dividend currencies as informational when no series currency difference is known, without comparing or converting the raw amounts. Preserve amount and missing-event warnings as the representative finding when currency notes also occur.
