---
"market-data-sanity-checker": minor
---

Announce three more changes of 2.0. Nothing changes in the reports or the exit codes of 1.x.

- `mdsc compare --providers` will check the data against the dataset schema first, as `--files` does: invalid data will be reported as `SCHEMA_INVALID` and exit 1. When either provider sends such data, stderr now shows `mdsc: note: from 2.0 invalid input to compare is reported as SCHEMA_INVALID and exits 1, like check.` A CI step that passes today with this note will fail on 2.0.
- `checkReportSchema`, `compareReportSchema` and `mdsc schema` will give the v2 schemas, where every finding must have `references` and `occurrences`. The v1 files keep shipping, for reports stored by an older version.
- An unexpected error in the CLI will exit 2, not 1.
