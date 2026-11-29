---
"market-data-sanity-checker": patch
---

A structurally invalid input now costs the sanity score 40 points once, like every other rule, instead of 40 points for each structural problem. Before, a file with 3 bad timestamps got 3 `SCHEMA_INVALID` findings, counted as 3 critical findings, and scored 0; it now gets one `SCHEMA_INVALID` finding with `occurrences: 3`, counts as 1 critical finding and scores 60. The finding's explanation still names every problem with its path (up to 20, then how many more), and `evidence.issues` lists them as `{ path, message }`. The input still fails the gate with exit code 1.
