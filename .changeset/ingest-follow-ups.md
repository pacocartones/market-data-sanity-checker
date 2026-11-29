---
'market-data-sanity-checker': minor
---

The GitHub Action has a new optional `currency` input. Set it (for example `currency: USD`, or `GBX` for prices in pence) when your file does not say which currency its prices are in, such as a CSV; the Action passes it to `mdsc check` as `--currency`. Leave it empty and nothing changes. If you also pin an older package with the `version` input, that version must have `--currency` (this release or later).

The JSON reader now tells you which bar keys it skips, as the CSV reader already does for columns. A key in a bar that is neither a bar field (`timestamp`, `open`, `high`, `low`, `close`, `volume`, `adjustmentFactor`) nor one of their accepted names (`date`, `o`, `Close`, ...) is named once per file on stderr, for example `mdsc: note — ignored JSON bar key(s) in prices.json: "vwap"`. Through the library, the same names reach the `onIgnoredColumns` option of `ingestFile` and `parseMarketDataJson`. The report on stdout is unchanged.
