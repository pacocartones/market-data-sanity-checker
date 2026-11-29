---
"market-data-sanity-checker": minor
---

`mdsc compare --files a,b` now takes one currency per file: `--currency GBX,GBP` labels the first file in pence and the second in pounds, in the same order as `--files`. Until now one `--currency` labelled both files, so two CSV files in different units could not be labelled from the command line and `CURRENCY_MISMATCH` could not see them. A single code still labels both files, as before, and a currency already in a JSON file still wins, now on its own side only.

Each code is checked as before. An invalid code, or more than two, exits `2` before any file is read, and the message says which code is wrong, for example `mdsc: --currency "USD,eur": second code "eur": currency must be a 3-letter uppercase code (e.g. USD, EUR, GBX)`. With `--providers` the option is still ignored.
