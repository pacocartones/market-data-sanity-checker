---
"market-data-sanity-checker": patch
---

`mdsc compare --files` now says clearly what is wrong when a file fails schema validation. Instead of the raw validation output squeezed onto one line, stderr names the file that failed (input `a` or `b`, with its path) and lists each problem on its own line as `"path": message`, up to 20, followed by `and N more` when there are more. It is the same wording `mdsc check` uses for `SCHEMA_INVALID`. The exit code stays `2` and nothing is printed on stdout, as before.
