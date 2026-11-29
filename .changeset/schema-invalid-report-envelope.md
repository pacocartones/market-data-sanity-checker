---
"market-data-sanity-checker": patch
---

`mdsc check` keeps `symbol` and `source` strings in a `SCHEMA_INVALID` report, as the published `check-report.v1.json` schema requires. A JSON file whose `symbol` or `source` is not a non-empty string (for example `"symbol": 123` or `"source": {}`) is now reported as `UNKNOWN` / `unknown`, the values already used when the field is missing; other types are not turned into text. Before, the JSON report carried the raw value, `--format markdown` failed with exit code 2, and `--save` failed with exit code 2 for a non-string symbol or saved the raw source in the history. The finding, the score, the summary, the exit code and every output for a valid symbol and source are unchanged.
