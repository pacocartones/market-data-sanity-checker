---
"market-data-sanity-checker": patch
---

The `SCHEMA_INVALID` finding of `mdsc check` now always has `occurrences` and `references`, like every other finding in a report. `occurrences` is the number of structural problems found, so it is now `1` for a single problem (before, the field was left out). `references` links to the README section that describes valid input and to the dataset schema in the repository. The score, summary, exit codes, explanation and evidence are unchanged, and the terminal, Markdown and HTML outputs still show no count for a single problem; the HTML report now also shows the two reference links.
