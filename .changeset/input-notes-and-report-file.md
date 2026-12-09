---
"market-data-sanity-checker": patch
---

Shorter and clearer notes on stderr, and a simpler report file in the GitHub Action. The note about ignored CSV columns or JSON bar keys now names the first 10 and says how many more, and cuts a name longer than 80 characters with a visible mark; `onIgnoredColumns` still receives every name in full. When `check --currency` or `compare --files --currency` gives a code and a JSON file carries a different currency of its own, the file's currency is still the one used, and a note on stderr now says so for that file. `mdsc help <unknown>` now ends its help with the usage-error note about 2.0, like other usage errors; it still exits 1. The Action writes its report as `report.json` in a new private directory under the runner's temporary folder; the `report` output is still the absolute path of a JSON file, unique per run. Reports, scores and exit codes do not change.
