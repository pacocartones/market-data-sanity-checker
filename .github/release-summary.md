Reads newest-first files correctly; some price jumps now get lighter findings. **The same data can now give different findings and a different score, so a CI job can start to fail, or pass with some real errors that stopped it before.** For a file already in date order, findings only get lighter and the score stays the same or goes up. For a file in any other order, findings and score can go up or down. `mdsc compare` does not change.

**Files in newest-first or mixed order**

- `mdsc check` and `checkMarketData` now read the bars by date. Before, they read a newest-first file, such as Alpha Vantage's CSV, backwards: a fall of 19% came out as a rise of 23% on the wrong day, some unadjusted splits were missed and `BAR_MISSING` never fired.
- Errors that were hidden can now show up, so a job that passed before can now fail. `TS_UNORDERED` still reports the order of the file.

**Lighter findings**

- `SPLIT_NOT_ADJUSTED` is a `warning`, not `critical`, for a drop of about a third (the size of a 3:2 split) with no split registered near it, because a real fall can have the same size.
- `RETURN_SPIKE` is `info`, not `warning`, for a jump under 20% when the next close does not undo most of it, such as a fall after bad results. A jump at the first or last bar is still a `warning`.

**Real errors that may no longer fail your job**

- A 3:2 split that is not adjusted and has no split registered near it, or one wrong close about a third too low: now a `warning`, so `--fail-on critical` passes.
- Wrong prices that cause a jump under 20%: two or more wrong closes in a row, prices that move to a wrong level and stay there, and some single wrong closes in volatile data. They are now `info`, so `--fail-on warning` passes unless another rule reports them.

**What to do**

- If you use `--fail-on` or `--min-score`, try this version on your usual data before you update the job.
- To make these rules strict again, set `severity: critical` for `SPLIT_NOT_ADJUSTED`, `severity: warning` for `RETURN_SPIKE`, or both, in your config. This is not exactly the old behavior: it sets every finding of that rule to that level, including the ones that were lighter before.

The rule ids, the command-line options, the exit codes and the JSON schemas do not change.
