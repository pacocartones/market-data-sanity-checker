More accurate dividend and split findings when comparing two sources. There is nothing to change in your setup, but the score and the findings of `mdsc compare` can change, so a run with `--fail-on` or `--min-score` may now pass where it failed, or fail where it passed:

- A dividend or split that only one source has is no longer reported when it falls outside the days both sources cover.
- Two matched dividends that carry the same currency are now compared by amount even when the currencies of the two price series differ, so a real difference that was silent before is now a warning.
- Two matched dividends that carry different currencies, when no difference between the series currencies is known, now give one `DIVIDEND_MISMATCH` finding with `reason: "currency_differs"` and both labels. It is informational unless your config sets a severity for that rule; before, their amounts were compared as if they were in the same unit.

`mdsc check`, the options, the meaning of the exit codes and the v1 JSON schemas do not change.
