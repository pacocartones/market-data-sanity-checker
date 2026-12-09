---
"market-data-sanity-checker": patch
---

The GitHub Action now reads any report text mdsc writes: a JSON dataset whose symbol or source held some unusual text could make the step stop with "mdsc produced no report" even though mdsc had written a valid report. Such a run now gets its score, counts and job summary like any other, and the report file is still exactly what mdsc wrote. The job summary is also cleaner: it leaves out the same terminal formatting the terminal output and the Markdown report already leave out. Outputs, ordinary text in the summary, and exit codes do not change.
