# market-data-sanity-checker

## 1.16.2

Released 2026-12-27.

`mdsc history` now shows the error and exits 2 when the history file exists but cannot be read, for example without permission. Also 1 more change, listed below.

No breaking changes.

### Fixed

- `mdsc history` now shows the error and exits 2 when the history file exists but cannot be read, for example without permission. It said "No audit history" and exited 0. A missing file or directory still exits 0. In the SDK, `readHistory` rejects with that error instead of returning an empty list. Code that calls it should handle the rejection. ([#485](https://github.com/pacocartones/market-data-sanity-checker/pull/485))
- `SPLIT_NOT_ADJUSTED` is faster on long histories with many dividends. It parsed every dividend date again for every bar; now it parses them only near a registered split. The findings do not change. ([#486](https://github.com/pacocartones/market-data-sanity-checker/pull/486))

**Verify**

Releases published from CI carry npm provenance (trusted publishing). To check this one:

```bash
npm view market-data-sanity-checker@1.16.2 dist.attestations
npm install market-data-sanity-checker@1.16.2 && npm audit signatures
```

## 1.16.1

Released 2026-12-27.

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

No breaking changes.

### Fixed

- `mdsc check` now reads the bars by date, whatever the order of the file. `checkMarketData` does too. In a newest-first file, such as Alpha Vantage's CSV, a fall of 19% was reported as a rise of 23% on the day before, some unadjusted splits were missed and `BAR_MISSING` never fired. `TS_UNORDERED` still reports the order. Apart from it, a file with one bar per date now gives the same findings in any order. A file already in date order gives the same report as before. A custom rule added to `registry` gets the bars by date too.
  
  What changes for a file out of order: findings can appear, disappear or change severity, date and numbers, so the score can go up or down and `--fail-on` can pass or fail where it did not. When a rule has several findings of the same severity, the one shown is picked in date order, not in file order. A bar with a wrong date is now compared with the bars around that date, so besides the date rules it can also set off `RETURN_SPIKE`, `PRICE_SPIKE_INTRADAY` or `SPLIT_NOT_ADJUSTED`. When a date is repeated in a file out of order, its bars are now next to each other: that can hide a jump from `RETURN_SPIKE` and `PRICE_SPIKE_INTRADAY`, or set off `STALE_PRICE` with three equal copies. `TS_DUPLICATED` still reports the repeated dates as `critical`. ([#478](https://github.com/pacocartones/market-data-sanity-checker/pull/478))
- `RETURN_SPIKE` gives a `warning` only when the move looks like an error or cannot be checked: the next close undoes more than half of it, it is 20% or more, or it is at the first or last bar. A smaller move that stays, such as a real fall after bad results, is now `info`. No finding disappears. When this was the only reason for the warning, the score goes up by 10 points, so `--fail-on warning` and `--min-score` can pass where they failed.
  
  What you lose, when the jump is under 20%: two or more wrong closes in a row, a wrong level that stays, and a single wrong close when the price really moved the next day and hides the way back are now `info` too. To get the warnings back, set `severity: warning` for the rule; that also raises its milder outliers, which were already `info`. ([#476](https://github.com/pacocartones/market-data-sanity-checker/pull/476))
- `SPLIT_NOT_ADJUSTED` is a `warning`, not `critical`, for a drop the size of a 3:2 split (about 32% to 35%) with no split registered near it, and it says that the fall may be real. A real 3:2 split left unadjusted, or a single bad close of that size, is still reported, but it no longer blocks by default, and `--fail-on critical` no longer stops on it. The score goes up by 25 points when this was the rule's only critical case (from 60 to 85 with no other finding), so `--min-score` may pass where it failed. Every other ratio is unchanged. Set `severity: critical` for the rule to block on it again; that also makes its other warnings critical. ([#471](https://github.com/pacocartones/market-data-sanity-checker/pull/471))

**Verify**

Releases published from CI carry npm provenance (trusted publishing). To check this one:

```bash
npm view market-data-sanity-checker@1.16.1 dist.attestations
npm install market-data-sanity-checker@1.16.1 && npm audit signatures
```

## 1.16.0

Released 2026-12-24.

Reports two price errors it used to miss, and gives fewer false findings. **The same data can now give other findings and another score.** A run with `--fail-on warning`, `--fail-on info` or `--min-score` may fail where it passed, and some runs that failed on correct data will pass. The new findings are warnings: without those options they fail nothing, unless your config sets these rules to `critical`.

**New warnings** (scores can go down)

- `PRICE_SPIKE_INTRADAY` in `mdsc check`: a high at least twice, or a low at most half, both the close of that day and the one before. Very volatile stocks can trigger it with real trades.
- `CLOSE_DIVERGENCE` in `mdsc compare`: 5 or more shared dates in a row that are over 2% apart by a steady ratio, such as a split that only one source applied. A dividend of more than 2% adjusted in only one source can trigger it too.

**Findings that go away or get lighter** (scores go up)

- No longer `critical`, but silent: `SPLIT_NOT_ADJUSTED` on a move of one price step or when a dividend of that day explains it, `OHLC_INCONSISTENT` on rounding noise, and `SYMBOL_MISMATCH` when only one of the two files names its symbol.
- Now `info`, not `warning`: `SYMBOL_MAPPING_SUSPECT` when the country of the ISIN is not the one of the exchange, and `BAR_MISSING` for gaps of 5 or 6 weekdays around the two long holidays in Shanghai and Shenzhen.
- `STALE_PRICE`, `ZERO_VOLUME_MOVED`, `EXDATE_MISPLACED`, `DIV_NOT_ADJUSTED` and `RETURN_SPIKE` fire less often on correct data.
- A run of zero prices gets only `PRICE_NONPOSITIVE` (critical), no longer a second finding from `STALE_PRICE`, and that rule no longer speaks of trading volume when the data has none.
- Some real errors are now silent too, among them a price frozen with volume 0 for up to 10 sessions, a freeze of only the close, a stock whose volume is always 0, a misplaced ex-date whose drop does not stand out from the usual daily moves, and a wrong file that names no symbol.

**What to do**

- If you use `--fail-on` or `--min-score`, try this version on your usual data before you update the job.
- To get the two `info` cases back as warnings, set `severity: warning` for those rules in your config. To make the new checks less strict, raise `rangeFactor` (`PRICE_SPIKE_INTRADAY`) or `minRunDates` (`CLOSE_DIVERGENCE`, under `compareRules`).

**Announced for 2.0** (for now only the two new messages below; reports and exit codes stay the same)

- `mdsc compare --providers` will report invalid provider data as `SCHEMA_INVALID` and exit 1. It still compares that data, and now prints a note on stderr.
- `checkMarketData` and `compareDatasets` will reject a rule id they do not have. They still ignore it, and now warn with the code `MDSC_UNKNOWN_RULE`.
- `mdsc schema` and the exported report schemas will be v2, and an unexpected error in the CLI will exit 2, not 1.
- The last 1.x minor will get security fixes for 6 months after 2.0.0.

The rule ids, the command-line options, the meaning of the exit codes and the v1 JSON schemas do not change.

No breaking changes.

### Added

- Report two gross errors that used to pass without a warning. Data that has them now scores lower, and `--fail-on warning` stops on them.
  
  - `PRICE_SPIKE_INTRADAY` gives a `warning` when a high is at least twice (`rangeFactor`), or a low at most half, both its close and the previous one: a high 100 times the price, or a low of 0.01 on a stock worth 100. A move of one price step is silent, so a stock worth a few cents is not flagged for it; one whose prices were adjusted for several dividends still can be. On the first bar, or after bars that did not move, only a high from 2.5 times is seen. Very volatile stocks can trigger it with real trades.
  - `CLOSE_DIVERGENCE` in `mdsc compare` also gives its `warning` when at least 5 shared dates in a row (`minRunDates`) are more than 2% apart (`dateTolerancePct`) by a steady ratio, such as a stretch where only one source applied a split. Closes that differ only by rounding do not count. Until now it stayed silent while more than half of the dates agreed. A dividend of more than 2% adjusted in only one source can trigger it too. `PRICE_DATE_MISMATCH` no longer calls its dates isolated. ([#468](https://github.com/pacocartones/market-data-sanity-checker/pull/468))
- `checkMarketData` and `compareDatasets` now warn about a rule id they do not have, such as a misspelled one, with a Node.js warning (code `MDSC_UNKNOWN_RULE`), once per function and id. Until now the override was ignored and nothing said so. It is still ignored and the report does not change; 2.0 will reject it, as a config file already does. If you pass the same `rules` object to both functions, split it: each function has its own rules, like `rules` and `compareRules` in a config file. ([#465](https://github.com/pacocartones/market-data-sanity-checker/pull/465))
- Announce three more changes of 2.0. Nothing changes in the reports or the exit codes of 1.x.
  
  - `mdsc compare --providers` will check the data against the dataset schema first, as `--files` does: invalid data will be reported as `SCHEMA_INVALID` and exit 1. When either provider sends such data, stderr now shows `mdsc: note: from 2.0 invalid input to compare is reported as SCHEMA_INVALID and exits 1, like check.` A CI step that passes today with this note will fail on 2.0.
  - `checkReportSchema`, `compareReportSchema` and `mdsc schema` will give the v2 schemas, where every finding must have `references` and `occurrences`. The v1 files keep shipping, for reports stored by an older version.
  - An unexpected error in the CLI will exit 2, not 1. ([#463](https://github.com/pacocartones/market-data-sanity-checker/pull/463))

### Fixed

- `mdsc compare` no longer reports a `critical` `SYMBOL_MISMATCH` when only one of the two files names its symbol. The file without one takes the other's, so the report and its findings show that symbol instead of `UNKNOWN`. Two different symbols are still `critical`. A wrong file that names no symbol is no longer blocked for that alone; only its prices, dates or other data can give it away. ([#460](https://github.com/pacocartones/market-data-sanity-checker/pull/460))
- Stop false findings when a dividend falls on the day of a split and `adjustmentFactor` is right. An 8% dividend with a 4:1 split changes the factor by more than the split alone, so correct prices got a `critical` `SPLIT_NOT_ADJUSTED`; other sizes got a `SPLIT_NOT_ADJUSTED` warning or a `RETURN_SPIKE`. Both rules now take the dividend into account when the factor carries it. With a reverse split registered, `DIV_NOT_ADJUSTED` no longer judges a dividend when the factor before it is 1.25 or more: that factor comes from the split and hides the dividend, right or missing. Below 1.25 (a 4:5 split with a 5% dividend, or a 2:3 with 20%) it can still fire on correct prices. ([#459](https://github.com/pacocartones/market-data-sanity-checker/pull/459))
- Fewer false findings on correct data; scores of the affected series go up.
  
  - `EXDATE_MISPLACED` needs the later drop to stand out from the daily moves of the series: more than 2.5 robust standard deviations (`minDropSigmas`). Prices already adjusted for the dividend, or an ordinary fall, trigger it less often. A misplaced ex-date whose drop is not larger than that is no longer reported, most often when the volatility of the series changes a lot; set `minDropSigmas` to 0 for the previous behaviour.
  - `SYMBOL_MAPPING_SUSPECT` is `info`, not `warning`, when the country of the ISIN is not the one of the exchange, because every foreign listing looks like that. `--fail-on warning` no longer stops on it. A wrong check digit is still a `warning`.
  - `BAR_MISSING` is `info`, not `warning`, for a gap of 5 or 6 weekdays in Shanghai or Shenzhen (`.SS`, `.SZ`) around National Day or the Lunar New Year. Longer gaps, and gaps at other dates, are still a `warning`.
  
  To get the `info` findings back as warnings, set `severity: warning` for `SYMBOL_MAPPING_SUSPECT` or `BAR_MISSING` in the configuration. ([#467](https://github.com/pacocartones/market-data-sanity-checker/pull/467))
- Fewer false findings on correct data; scores of the affected series go up.
  
  - `SPLIT_NOT_ADJUSTED` (critical) no longer fires on a move of one price tick, such as 0.01 to 0.02, or on a drop that a dividend in the same currency with its ex-date that day explains to within 7.5%. Any other unregistered split on a dividend day is still `critical`. The explanation cites volume as evidence only when it moved the other way.
  - `RETURN_SPIKE` judges what is left of a move after the dividend of that day, also when the whole drop has the size of a split, and no longer says that no corporate action is registered.
  - `STALE_PRICE` needs the same high, low and close, not only the same close, for 3 sessions. Cheap stocks look frozen far less often. A price frozen with volume 0 right after a traded session is silent for up to 10 sessions (`maxHaltSessions`), because a trading halt looks the same, and still a `warning` when longer. A freeze that short, or one of only the close, is no longer reported.
  - `ZERO_VOLUME_MOVED` is silent when a series of 10 bars or more never has volume, as Yahoo gives currencies and indices. It is also silent if a provider loses the volume of a whole stock.
  - `OHLC_INCONSISTENT` (critical) ignores differences below one part in 10⁹, which adjusting prices leaves behind. ([#464](https://github.com/pacocartones/market-data-sanity-checker/pull/464))
- `STALE_PRICE` says that trading volume was present only when a bar of the run has volume. Without any, it says so and names the other causes: a halt, or a price that is held fixed, such as a pegged currency. A run of closes at zero is no longer reported here as well, because `PRICE_NONPOSITIVE` (critical) already reports every bar of it: the score of a series with no other frozen run goes up by up to 15 points, such as from 40 to 55. If you turned `PRICE_NONPOSITIVE` off, a run of zeros is now silent. ([#472](https://github.com/pacocartones/market-data-sanity-checker/pull/472))

**Verify**

Releases published from CI carry npm provenance (trusted publishing). To check this one:

```bash
npm view market-data-sanity-checker@1.16.0 dist.attestations
npm install market-data-sanity-checker@1.16.0 && npm audit signatures
```

## 1.15.0

Released 2026-12-24.

Catches registered splits that were never applied, and reads pandas CSV files. Most setups need no change, but **the same data can now give new findings and a lower score**, so a run with `--fail-on` or `--min-score` may fail where it passed, and a CSV that mixes symbols is now an error (exit code 2):

- A split that is registered in your data but not applied to its prices is no longer silent. Until now that file could score 100/100. It is a warning when the data has no `adjustmentFactor`, because raw prices look the same, and critical when the factor does not carry the split.
- If you check raw prices on purpose, that warning is expected: pass an `adjustmentFactor` that carries the split in JSON, or turn `SPLIT_NOT_ADJUSTED` off in your config.
- The default CSV of yfinance's `yf.download()` for one ticker, a pandas index without a name and Alpha Vantage's numbered columns are read as they are.
- A CSV with rows of two symbols on more than one shared date is now an error that says how to split it. Before, it was checked as one series.

The rule ids, the options, the meaning of the exit codes and the v1 JSON schemas do not change.

No breaking changes.

### Added

- Read the CSV files that pandas users export, without changes. `mdsc check --file` and `mdsc compare --files` now read the CSV of yfinance's `yf.download()`, with its three header rows, and take the symbol from it; a first column without a name, when every value in it is an ISO date; and Alpha Vantage's numbered columns (`1. open` to `5. volume`, and `6. volume`), in JSON bars too. These files were an error before, except one with plain prices and a numbered volume, whose volume was ignored. A `yf.download()` file with several tickers is still an error, and now says how to write one file per ticker. A CSV whose `Symbol` or `Ticker` column has two symbols that share more than one date is now an error too (exit code 2): it was checked as one series, with a false duplicate for every shared date. ([#455](https://github.com/pacocartones/market-data-sanity-checker/pull/455))
- Warn when a split is registered but the prices were never adjusted for it. Until now, a split registered within three days of the jump silenced `SPLIT_NOT_ADJUSTED`, so the exact error the rule is for scored 100/100. **After updating you may see new findings and lower scores on the same data**, and a run with `--fail-on` or `--min-score` may fail where it passed:
  
  - The price jumps by the registered ratio and the bars have no `adjustmentFactor` (always the case with a CSV file): `warning`. If you use raw prices on purpose, they may be correct: apply the split before computing returns, pass `adjustmentFactor` in the JSON input, or turn the rule off in your config.
  - The price jumps by the registered ratio and `adjustmentFactor` does not carry the split: `critical`.
  - The price jumps by the size of a different split than the registered one: `warning`.
  
  Adjusted prices, and raw prices whose `adjustmentFactor` carries the split, give no `SPLIT_NOT_ADJUSTED` finding; a large real move on the split day can still be a `RETURN_SPIKE`. That rule now leaves every jump of the registered ratio to `SPLIT_NOT_ADJUSTED`, also ratios such as 1:15, and names the split when one is registered near a move of another size. If you set the severity of `SPLIT_NOT_ADJUSTED` to `critical` in your config, all these findings are `critical`. The rule ids, the options and the JSON schemas do not change. ([#454](https://github.com/pacocartones/market-data-sanity-checker/pull/454))

**Verify**

Releases published from CI carry npm provenance (trusted publishing). To check this one:

```bash
npm view market-data-sanity-checker@1.15.0 dist.attestations
npm install market-data-sanity-checker@1.15.0 && npm audit signatures
```

## 1.14.0

Released 2026-12-23.

More accurate dividend and split findings when comparing two sources. There is nothing to change in your setup, but the score and the findings of `mdsc compare` can change, so a run with `--fail-on` or `--min-score` may now pass where it failed, or fail where it passed:

- A dividend or split that only one source has is no longer reported when it falls outside the days both sources cover.
- Two matched dividends that carry the same currency are now compared by amount even when the currencies of the two price series differ, so a real difference that was silent before is now a warning.
- Two matched dividends that carry different currencies, when no difference between the series currencies is known, now give one `DIVIDEND_MISMATCH` finding with `reason: "currency_differs"` and both labels. It is informational unless your config sets a severity for that rule; before, their amounts were compared as if they were in the same unit.

`mdsc check`, the options, the meaning of the exit codes and the v1 JSON schemas do not change.

No breaking changes.

### Added

- Compare matched dividends using their valid explicit currency labels before the series fallback. Report differing dividend currencies as informational when no series currency difference is known, without comparing or converting the raw amounts. Preserve amount and missing-event warnings as the representative finding when currency notes also occur. ([#447](https://github.com/pacocartones/market-data-sanity-checker/pull/447)) Thanks @JoanAbad82.

### Fixed

- Stop reporting dividends and splits outside the days both sources cover. Comparing a short series with a longer one gave a false `DIVIDEND_MISMATCH` or `SPLIT_MISMATCH` for every event that only the longer one could have. Events within the common days, first and last included, are still reported, and so is every missing event when a source has no bars or the two ranges do not overlap. ([#449](https://github.com/pacocartones/market-data-sanity-checker/pull/449))

**Also merged**

- Wrapping test tempdir calls with realpath (#445) by @david-oofolous
- Add mdsc provider example (#435) by @david-oofolous
- fix: compare dividend amounts using explicit currencies (#447) by @JoanAbad82

**Contributors**

Thank you @JoanAbad82, @david-oofolous.

**New Contributors**

- @JoanAbad82 made their first contribution in #447

**Verify**

Releases published from CI carry npm provenance (trusted publishing). To check this one:

```bash
npm view market-data-sanity-checker@1.14.0 dist.attestations
npm install market-data-sanity-checker@1.14.0 && npm audit signatures
```

## 1.13.0

Released 2026-12-11.

A rule override passed to the SDK (`CheckerConfig` or `CompareConfig`) that names a param the rule does not have now emits a Node.js warning (code `MDSC_UNKNOWN_PARAM`), once per rule and param, instead of being ignored silently.

No breaking changes.

### Added

- A rule override passed to the SDK (`CheckerConfig` or `CompareConfig`) that names a param the rule does not have now emits a Node.js warning (code `MDSC_UNKNOWN_PARAM`), once per rule and param, instead of being ignored silently. Nothing else changes: the key is still ignored and the default used. From 2.0 such a key is rejected, as a config file already does. ([#424](https://github.com/pacocartones/market-data-sanity-checker/pull/424))

**Also merged**

- Add Markdown Examples to docs/examples.md (#420) by @david-oofolous

**Contributors**

Thank you @david-oofolous.

**New Contributors**

- @david-oofolous made their first contribution in #420

**Verify**

Releases published from CI carry npm provenance (trusted publishing). To check this one:

```bash
npm view market-data-sanity-checker@1.13.0 dist.attestations
npm install market-data-sanity-checker@1.13.0 && npm audit signatures
```

## 1.12.1

Released 2026-12-09.

The GitHub Action takes the `fail-on` input in any case, as the CLI does: `fail-on: Warning` now gates on warnings instead of stopping the step with "'fail-on' must be critical, warning or info".

No breaking changes.

### Fixed

- The GitHub Action takes the `fail-on` input in any case, as the CLI does: `fail-on: Warning` now gates on warnings instead of stopping the step with "'fail-on' must be critical, warning or info". ([#418](https://github.com/pacocartones/market-data-sanity-checker/pull/418))

**Verify**

Releases published from CI carry npm provenance (trusted publishing). To check this one:

```bash
npm view market-data-sanity-checker@1.12.1 dist.attestations
npm install market-data-sanity-checker@1.12.1 && npm audit signatures
```

## 1.12.0

Released 2026-12-09.

`mdsc compare --providers` now takes `--currency`, as `--files` does: one code for both providers, or two separated by a comma in the order of `--providers`. Also 2 more changes, listed below.

No breaking changes.

### Added

- `mdsc compare --providers` now takes `--currency`, as `--files` does: one code for both providers, or two separated by a comma in the order of `--providers`. It only fills a side whose provider sent no currency; a currency the provider sent wins on its side, and a note on stderr says so when it differs from the code you gave. `CURRENCY_MISMATCH` no longer reports a missing currency when the closes of the two sources already agree (a median gap within `residualTolerance`, 0.5%, over at least `minSharedDates` shared dates). For `--providers yahoo,alpha-vantage`, where Alpha Vantage sends no currency, that means no info finding on every run when the closes agree, so the consistency score that 1.10 lowered by 5 comes back; and `--currency` now fills the Alpha Vantage side. A missing currency with closes further apart, or too few shared dates, is reported as before. ([#415](https://github.com/pacocartones/market-data-sanity-checker/pull/415))

### Fixed

- The GitHub Action now reads any report text mdsc writes: a JSON dataset whose symbol or source held some unusual text could make the step stop with "mdsc produced no report" even though mdsc had written a valid report. Such a run now gets its score, counts and job summary like any other, and the report file is still exactly what mdsc wrote. The job summary is also cleaner: it leaves out the same terminal formatting the terminal output and the Markdown report already leave out. Outputs, ordinary text in the summary, and exit codes do not change. ([#414](https://github.com/pacocartones/market-data-sanity-checker/pull/414))
- Shorter and clearer notes on stderr, and a simpler report file in the GitHub Action. The note about ignored CSV columns or JSON bar keys now names the first 10 and says how many more, and cuts a name longer than 80 characters with a visible mark; `onIgnoredColumns` still receives every name in full. When `check --currency` or `compare --files --currency` gives a code and a JSON file carries a different currency of its own, the file's currency is still the one used, and a note on stderr now says so for that file. `mdsc help <unknown>` now ends its help with the usage-error note about 2.0, like other usage errors; it still exits 1. The Action writes its report as `report.json` in a new private directory under the runner's temporary folder; the `report` output is still the absolute path of a JSON file, unique per run. Reports, scores and exit codes do not change. ([#412](https://github.com/pacocartones/market-data-sanity-checker/pull/412))

**Verify**

Releases published from CI carry npm provenance (trusted publishing). To check this one:

```bash
npm view market-data-sanity-checker@1.12.0 dist.attestations
npm install market-data-sanity-checker@1.12.0 && npm audit signatures
```

## 1.11.1

### Patch Changes

- [#406](https://github.com/pacocartones/market-data-sanity-checker/pull/406) [`76b51a1`](https://github.com/pacocartones/market-data-sanity-checker/commit/76b51a1b5a724f46d512dcf53ba3a2b8e4275243) Thanks [@pacocartones](https://github.com/pacocartones)! - `--fail-on` now accepts any case, like `--format`: `mdsc check --fail-on Warning` gates as `--fail-on warning` instead of exiting 2.

## 1.11.0

### Minor Changes

- [#363](https://github.com/pacocartones/market-data-sanity-checker/pull/363) [`bd7a3c5`](https://github.com/pacocartones/market-data-sanity-checker/commit/bd7a3c560c141ac8a6720d471bca250a5a247c47) Thanks [@pacocartones](https://github.com/pacocartones)! - `mdsc compare` now tells you both ex-dates of a dividend or split that the two sources report on different days. When `DIVIDEND_MISMATCH` reports `amount_differs`, or `SPLIT_MISMATCH` reports `ratio_differs`, for two events matched a few days apart, the evidence also has `exDate_b`, the ex-date in the second source, right after `exDate`. When both sources give the same ex-date, the evidence stays exactly as before. Nothing else changes: `exDate` and the finding's date are still the first source's, and the matching, texts and severities are the same.

- [#362](https://github.com/pacocartones/market-data-sanity-checker/pull/362) [`00bfedf`](https://github.com/pacocartones/market-data-sanity-checker/commit/00bfedfd8498cc15744644f922d45319d56670cf) Thanks [@pacocartones](https://github.com/pacocartones)! - `CURRENCY_MISMATCH` now reports the gap left after rescaling a sub-unit pair (GBX/GBP, ZAC/ZAR, ILA/ILS). Until now, closes scaled within `scaleTolerance` (80× to 120×) gave one info, and a real gap of up to 20% after dividing by 100 was reported nowhere.
  
  - **warning `sub_unit_residual`** when the median gap after rescaling is above `residualTolerance` (new parameter, default 0.005, the 0.5% of `CLOSE_DIVERGENCE`). The evidence adds `median_residual_pct`.
  - **info `sub_unit_pair`**, as before, at or below it.
  - A sub-unit pair with no shared dates is now an info (`INSUFFICIENT_OVERLAP` already reports it as critical).
  
  **Gates.** `--fail-on warning` and `--min-score` can now fail on sub-unit pairs that gave only an info. Closes rounded to two decimals in the major unit can exceed 0.5% on their own below about 0.50; raise the threshold with `{"compareRules": {"CURRENCY_MISMATCH": {"params": {"residualTolerance": 0.01}}}}`.

### Patch Changes

- [#365](https://github.com/pacocartones/market-data-sanity-checker/pull/365) [`73866f9`](https://github.com/pacocartones/market-data-sanity-checker/commit/73866f905c1ea3f46bace3b32849b769bd6ba176) Thanks [@pacocartones](https://github.com/pacocartones)! - `CLOSE_DIVERGENCE` and `PRICE_DATE_MISMATCH` now skip a shared date when either close is not a finite positive number, as `CURRENCY_MISMATCH` already did. Until now they only checked that a close was above zero, so an infinite close got through: its divergence was not a number, `CLOSE_DIVERGENCE` could report a median of "NaN%" or nothing depending on where that date fell in the series, and `PRICE_DATE_MISMATCH` reported the date as "NaN%" apart. This is a fix for SDK callers who pass data that was not validated to `runCompareRules` or `compareDatasets`: `mdsc compare` never let such a close through, because the dataset schema rejects it in files and the Yahoo and Alpha Vantage connectors drop bars whose close is not finite.
  
  When a known sub-unit pair (GBX/GBP, ZAC/ZAR, ILA/ILS) shares no date at all, the `CURRENCY_MISMATCH` explanation now says that the two series share no date, instead of "only 0 shared date(s) have positive closes on both sides". With one or more shared dates the text is unchanged, and the severity, reason and evidence do not change.

- [#366](https://github.com/pacocartones/market-data-sanity-checker/pull/366) [`d214b55`](https://github.com/pacocartones/market-data-sanity-checker/commit/d214b557ba6d344adb89a5a3705ddf09bed36f53) Thanks [@pacocartones](https://github.com/pacocartones)! - `VOLUME_DIVERGENCE` now skips a shared date when either volume is not a finite positive number. Before, an infinite volume was kept, so the median ratio, the worst date and the explanation could show `Infinity` or `NaN`. This only affects datasets passed to the SDK without schema validation: files read by the CLI and data from the Yahoo and Alpha Vantage connectors never carry an infinite volume. Findings on valid data are unchanged.

- [#390](https://github.com/pacocartones/market-data-sanity-checker/pull/390) [`88b40a1`](https://github.com/pacocartones/market-data-sanity-checker/commit/88b40a1d01a5c23db7a3f7ea93c47fc6de8b427f) Thanks [@pacocartones](https://github.com/pacocartones)! - The `DIVIDEND_FX_MISMATCH` explanation no longer says that applying the dividend in the price currency overstates yield and total return. When the dividend is in another currency than the price series, the error can go either way, so the text now says that yield and total return come out wrong. It also says that a sub-unit counts as another currency: 1 GBP is 100 GBX.

## 1.10.0

### Minor Changes

- [#324](https://github.com/pacocartones/market-data-sanity-checker/pull/324) [`3636ffb`](https://github.com/pacocartones/market-data-sanity-checker/commit/3636ffb2d49b26b06393796286f3664b145c86f4) Thanks [@pacocartones](https://github.com/pacocartones)! - Announces the changes planned for 2.0 (around April 2027), so you can prepare before they happen. The notices change nothing else: for the cases below, exit codes, stdout and the JSON, Markdown and HTML reports stay exactly as they were. The full plan is in [docs/proposals/v2.0.md](https://github.com/pacocartones/market-data-sanity-checker/blob/main/docs/proposals/v2.0.md).
  
  - **`mdsc rules <unknown-id>` will exit `2`, not `1`.** It now also prints `mdsc: note: from 2.0 an unknown rule id exits 2 (usage error), not 1.` on stderr.
  - **Command-line usage errors will exit `2`, not `1`:** an unknown option or command, a missing option value, a missing required option (`mdsc history` without `--symbol`) or extra arguments. After the parser's own message, stderr now also shows `mdsc: note: from 2.0 usage errors exit 2, not 1.` `--help` and `--version` are unchanged.
  - **`mdsc compare` on structurally invalid input will report `SCHEMA_INVALID` and exit `1`, like `mdsc check`.** Today it is an operational error (exit `2`, nothing on stdout); after the list of problems, stderr now also shows `mdsc: note: from 2.0 invalid input to compare is reported as SCHEMA_INVALID and exits 1, like check.`
  - **New `ReportedFinding` type export:** a `Finding` with `references` and `occurrences` required. In 2.0 the `findings` of `SanityReport` and `ComparisonReport` become `ReportedFinding[]`, so TypeScript code that builds reports by hand will need both fields; `rule.check()` keeps returning `Finding`. `Finding` and the report shapes do not change now.
  - **`registry`, `compareRegistry` and `SEVERITY_PENALTY` will be read-only** (typed `readonly` and frozen) in 2.0, so code that mutates them will stop working, and rule ids will have to match the report schema's rule-id pattern (SCREAMING_SNAKE_CASE). Tune or disable rules through the config instead. Nothing is frozen or retyped in 1.x.
  - **The Node.js minimum will move to a newer Node.js LTS line** in 2.0, when Node.js 22 leaves support. Every 1.x release keeps working on Node.js 22.12 or newer.
  
  The README's exit-code paragraph and SDK section now describe these changes and link the plan.

- [#332](https://github.com/pacocartones/market-data-sanity-checker/pull/332) [`b6b0882`](https://github.com/pacocartones/market-data-sanity-checker/commit/b6b0882c0f04d83c6f461c9d0124bcee2445e3b3) Thanks [@pacocartones](https://github.com/pacocartones)! - `mdsc compare --files a,b` now takes one currency per file: `--currency GBX,GBP` labels the first file in pence and the second in pounds, in the same order as `--files`. Until now one `--currency` labelled both files, so two CSV files in different units could not be labelled from the command line and `CURRENCY_MISMATCH` could not see them. A single code still labels both files, as before, and a currency already in a JSON file still wins, now on its own side only.
  
  Each code is checked as before. An invalid code, or more than two, exits `2` before any file is read, and the message says which code is wrong, for example `mdsc: --currency "USD,eur": second code "eur": currency must be a 3-letter uppercase code (e.g. USD, EUR, GBX)`. With `--providers` the option is still ignored.

- [#329](https://github.com/pacocartones/market-data-sanity-checker/pull/329) [`41ac7d8`](https://github.com/pacocartones/market-data-sanity-checker/commit/41ac7d8881a36394bb9275c3ec74b1202cd18ecc) Thanks [@pacocartones](https://github.com/pacocartones)! - New compare rule `CURRENCY_MISMATCH`: `mdsc compare` now reads the currency labels of the two sources. Until now a USD series and a pence (GBX) series with the same numbers scored 100/100, and the labels were never looked at.
  
  What you now see in `mdsc compare`, at most one finding per pair:
  
  - **warning** when the two sources carry different currencies (for example USD and EUR), or a known sub-unit pair (GBX/GBP, ZAC/ZAR, ILA/ILS) whose closes are not scaled ×100 as the labels say, which usually means one label is wrong. It is also a warning when the pair cannot be checked because fewer than 5 shared dates have positive closes.
  - **info** when one source has no currency (Alpha Vantage, for example), with the measured close ratio, or when a known sub-unit pair is scaled as the labels say within `scaleTolerance` (80× to 120× by default), with how to rescale. The closes of that pair are not compared further, so a difference left after rescaling, within that tolerance, is not reported.
  
  The vendor spellings `GBp` and `ZAc` count as `GBX` and `ZAC` in this comparison; the dataset schema does not change. A non-empty label that the schema does not accept (for example `usd` or `USDX`) counts as no usable currency: it is shown as `invalid` and gives one info.
  
  **Which findings it replaces.** When both sources carry a currency and the two differ, `CLOSE_DIVERGENCE`, `PRICE_DATE_MISMATCH` and the "different amount" case of `DIVIDEND_MISMATCH` no longer report on that pair: the gap is a unit difference, and `CURRENCY_MISMATCH` reports it once. A GBX/GBP pair that used to show one `CLOSE_DIVERGENCE` warning plus one `PRICE_DATE_MISMATCH` per date now shows one `CURRENCY_MISMATCH` info, so its `consistency_score` changes (80 → 95 in that example). Dividends missing from one side, `SPLIT_MISMATCH` and `VOLUME_DIVERGENCE` are reported as before. Pairs where both sources carry the same currency, or neither does, give exactly the same findings as before; pairs where only one source carries a currency gain one `CURRENCY_MISMATCH` info and keep every other finding.
  
  **Gates.** `mdsc compare` can now fail on pairs that passed before: `--fail-on info` or `--min-score` when only one side has a currency (the score drops by 5), and `--fail-on warning` or `--min-score` when the two currencies differ. Label the other source, or turn the rule off with `{"compareRules": {"CURRENCY_MISMATCH": {"enabled": false}}}` after upgrading (1.9.0 rejects a rule id it does not know).
  
  The catalog now has 39 rules (9 compare rules). Tune or disable the rule under `compareRules.CURRENCY_MISMATCH` (`scaleTolerance`, default 0.2; `minSharedDates`, default 5).

### Patch Changes

- [#341](https://github.com/pacocartones/market-data-sanity-checker/pull/341) [`4fae493`](https://github.com/pacocartones/market-data-sanity-checker/commit/4fae493c5893bb50890a851b8532600fd277862c) Thanks [@pacocartones](https://github.com/pacocartones)! - `mdsc check --currency GBX,GBP` still exits `2` before reading the file, and its message now also says that check reads one file and takes one code, and that one code per file is for `mdsc compare --files`. Any value with a comma gets that hint; any other invalid code gives the same message as before.

- [#353](https://github.com/pacocartones/market-data-sanity-checker/pull/353) [`5b2f157`](https://github.com/pacocartones/market-data-sanity-checker/commit/5b2f157839ad5813d80b496004c699e0e56e0bf5) Thanks [@pacocartones](https://github.com/pacocartones)! - `mdsc compare` (and `runCompareRules`) no longer reports `DIVIDEND_MISMATCH` or `SPLIT_MISMATCH` when it compares data with an identical copy of itself. Until now, when one source had two dividends or two splits less than 7 days apart (`matchWindowDays`), each event was paired with the first event in the other source's list within that window, not with the closest one, so a copy of the same data could be reported as an amount or ratio mismatch.
  
  Dividends and splits are now paired one-to-one: an event on the same date first (several events on one date, such as a regular and a special dividend, each pair with their own copy, and events of the same amount or ratio on one date pair first even when their other fields differ), otherwise the nearest unpaired event within the window. The result no longer depends on which file is `a` and which is `b`, or on the order of the events in the input. Because an event can no longer be shared, two events that used to be paired with the same event on the other side are now one pair and one event reported as missing (`missing_in_a` or `missing_in_b`). The evidence keys, messages and default parameters are unchanged.

- [#348](https://github.com/pacocartones/market-data-sanity-checker/pull/348) [`73b6baa`](https://github.com/pacocartones/market-data-sanity-checker/commit/73b6baa873e8270e65493bd4dea6c199c2034169) Thanks [@pacocartones](https://github.com/pacocartones)! - The Markdown report now shows control characters, line separators and direction overrides as text (for example `\x07`) and removes terminal escape sequences, as the terminal output already does; the Action's job summary leaves those characters out. Output for any other text does not change.

- [#340](https://github.com/pacocartones/market-data-sanity-checker/pull/340) [`e37f20d`](https://github.com/pacocartones/market-data-sanity-checker/commit/e37f20da51f216812784776dcaad982fb359e898) Thanks [@pacocartones](https://github.com/pacocartones)! - `mdsc check` keeps `symbol` and `source` strings in a `SCHEMA_INVALID` report, as the published `check-report.v1.json` schema requires. A JSON file whose `symbol` or `source` is not a non-empty string (for example `"symbol": 123` or `"source": {}`) is now reported as `UNKNOWN` (symbol) or `unknown` (source); other types are not turned into text. Before, the JSON report carried the raw value, `--format markdown` failed with exit code 2, and `--save` failed with exit code 2 for a non-string symbol or saved the raw source in the history. The finding, the score, the summary, the exit code and every output for a valid symbol and source are unchanged.

- [#330](https://github.com/pacocartones/market-data-sanity-checker/pull/330) [`ed4a9eb`](https://github.com/pacocartones/market-data-sanity-checker/commit/ed4a9ebd3a4dc159bc1c32e76c13a547430c9f7c) Thanks [@pacocartones](https://github.com/pacocartones)! - The `SCHEMA_INVALID` finding of `mdsc check` now always has `occurrences` and `references`, like every other finding in a report. `occurrences` is the number of structural problems found, so it is now `1` for a single problem (before, the field was left out). `references` links to the README section that describes valid input and to the dataset schema in the repository. The score, summary, exit codes, explanation and evidence are unchanged, and the terminal, Markdown and HTML outputs still show no count for a single problem; the HTML report now also shows the two reference links.

- [#336](https://github.com/pacocartones/market-data-sanity-checker/pull/336) [`9928c63`](https://github.com/pacocartones/market-data-sanity-checker/commit/9928c63d67c787b63822d86f4a161955cf4b3399) Thanks [@pacocartones](https://github.com/pacocartones)! - Three small fixes:
  
  - **Severity downgrades never raise the severity.** `PRICE_SPIKE_INTRADAY`, `RETURN_SPIKE` and `SPLIT_RATIO_IMPROBABLE` deliberately lower some findings (to `warning` or `info`). When you call `rule.check()` directly with a lower configured severity, a lowered finding now keeps the lower of the two: with `severity: 'info'`, a partial-reversal `PRICE_SPIKE_INTRADAY` finding is `info` (action `review`), no longer `warning`. Severities in reports from `mdsc check` and `checkMarketData()` do not change.
  - **The Markdown report shows how many times a rule fired.** As in the terminal output, the rule cell reads `BAR_MISSING ×3` when the rule fired 3 times (nothing is added for a single occurrence), in both `check` and `compare` Markdown reports.
  - **The GitHub Action keeps each run's report.** Each run now writes its JSON report to its own file, `$RUNNER_TEMP/mdsc-report-XXXXXXXX.json` (8 random characters), instead of the fixed `$RUNNER_TEMP/mdsc-report.json`. When a job runs the Action twice, the first step's `report` output and its "Full report" summary line keep pointing at its own results. Read the path from the `report` output rather than assuming a file name. A run that produces no report leaves no report file behind.

- [#339](https://github.com/pacocartones/market-data-sanity-checker/pull/339) [`6685e0a`](https://github.com/pacocartones/market-data-sanity-checker/commit/6685e0a1ec9583c34ca26edb3e633e18b102d905) Thanks [@pacocartones](https://github.com/pacocartones)! - `mdsc check --provider yahoo` now works on London and Johannesburg symbols. Yahoo labels them `GBp` (pence) and `ZAc` (cents), which the dataset schema rejects, so the check ended in one `SCHEMA_INVALID` critical (score 60, exit 1) and no rule ran, although the data itself was fine. The Yahoo connector now stores those two labels in the schema form, `GBX` and `ZAC`, and the rules run as on any other symbol. Only the label changes: prices and dividends are not rescaled. Any other label is kept as Yahoo sends it, so an unknown spelling still shows up as `SCHEMA_INVALID`, and `GBp` never becomes `GBP`. Files are not changed: a JSON file that carries `GBp` still fails validation, as before. In `mdsc compare --providers`, `CURRENCY_MISMATCH` evidence for a Yahoo London symbol now shows `GBX` instead of `GBp`; the comparison itself is the same.

## 1.9.0

### Minor Changes

- [#320](https://github.com/pacocartones/market-data-sanity-checker/pull/320) [`9fa35d0`](https://github.com/pacocartones/market-data-sanity-checker/commit/9fa35d01fb2b8ed1af19869e8be4095e8457962b) Thanks [@pacocartones](https://github.com/pacocartones)! - The GitHub Action has a new optional `currency` input. Set it (for example `currency: USD`, or `GBX` for prices in pence) when your file does not say which currency its prices are in, such as a CSV; the Action passes it to `mdsc check` as `--currency`. Leave it empty and nothing changes. If you also pin an older package with the `version` input, that version must have `--currency` (this release or later).
  
  The JSON reader now tells you which bar keys it skips, as the CSV reader already does for columns. A key in a bar that is neither a bar field (`timestamp`, `open`, `high`, `low`, `close`, `volume`, `adjustmentFactor`) nor one of their accepted names (`date`, `o`, `Close`, ...) is named once per file on stderr, for example `mdsc: note — ignored JSON bar key(s) in prices.json: "vwap"`. Through the library, the same names reach the `onIgnoredColumns` option of `ingestFile` and `parseMarketDataJson`. The report on stdout is unchanged.

- [#316](https://github.com/pacocartones/market-data-sanity-checker/pull/316) [`6ef4e6e`](https://github.com/pacocartones/market-data-sanity-checker/commit/6ef4e6eb6b3314ae9ce93b462ce46b09562e4ecd) Thanks [@pacocartones](https://github.com/pacocartones)! - Reading CSV and JSON exports from other tools needs fewer workarounds:
  
  - **`--currency <code>`** on `mdsc check` and `mdsc compare --files` records the trading currency of a file, so a CSV no longer has to be converted to JSON to record it (and `CURRENCY_SUSPECT` stops reporting it as missing). The code is validated like a dataset's `currency` (three uppercase letters, for example `USD` or `GBX`); an invalid one exits with code 2 before anything is read. A currency already in a JSON file wins over the option. In the SDK it is `IngestOptions.currency`.
  - **`Dividends` and `Stock Splits` CSV columns** (the yfinance `Ticker.history()` layout, matched case-insensitively) are now read: each non-zero value becomes a dividend or a split dated by its row. A split ratio r becomes r-for-1 when r ≥ 1 and 1-for-(1/r) when r < 1, so `2.0` is a 2-for-1 split and `0.5` a 1-for-2 reverse split.
  - **Ignored CSV columns are reported** instead of being dropped silently: the CLI prints one line per file on stderr naming them, for example `mdsc: note — ignored CSV column(s) in history.csv: "Adj Close"`. stdout and the JSON and Markdown reports are unchanged. In the SDK, pass `IngestOptions.onIgnoredColumns` to receive the names.
  - **JSON bars accept the CSV header aliases** (`date`, `o`, `h`, `l`, `c`, `v` and the rest), from the same alias map. When a bar has both a canonical key and an alias, the canonical key wins.
  - **`--symbol` help text is corrected**: for files it is a fallback used only when the file has no symbol; a JSON dataset's own `symbol` wins, as it always has. The GitHub Action's `symbol` input description says the same.

- [#269](https://github.com/pacocartones/market-data-sanity-checker/pull/269) [`48a184d`](https://github.com/pacocartones/market-data-sanity-checker/commit/48a184d51b21c021f03b9adcc55ca4e99cfc3eac) Thanks [@pacocartones](https://github.com/pacocartones)! - Publish versioned JSON Schemas (draft 2020-12) for the JSON output of `mdsc check --format json` and `mdsc compare --format json`. They ship in the package as `schemas/check-report.v1.json` and `schemas/compare-report.v1.json`, with `$id`s under `https://pacocartones.github.io/market-data-sanity-checker/schemas/`. `mdsc schema check` and `mdsc schema compare` print them, and the zod schemas they are generated from are exported as `checkReportSchema` and `compareReportSchema`. The JSON output itself does not change: the v1 schemas describe the 1.x output, and a breaking change to it would come with a v2 schema and a major version.

- [#305](https://github.com/pacocartones/market-data-sanity-checker/pull/305) [`ec4ef30`](https://github.com/pacocartones/market-data-sanity-checker/commit/ec4ef30719ec6f452bc3c3d946b1c10a42369f2a) Thanks [@pacocartones](https://github.com/pacocartones)! - Make the last four fixed rule thresholds configurable in `mdsc.config.json`, so every threshold is now project-tunable as the README says. `RETURN_SPIKE` gets `fullSeverityZscore` (default 5) and `fullSeverityReturnPct` (default 0.08, that is 8%): a spike below both keeps being reported as info instead of a warning. `DIV_SPECIAL_MISCLASSIFIED` gets `peerWindowDays` (default 1095, that is 3 years): how far back the issuer's regular dividends are compared. `DIV_NOT_ADJUSTED` gets `maxFactorBars` (default 5): how many bars before the ex-date are sampled. The defaults are the values used so far, so reports do not change unless you set them; `mdsc rules` now lists them with the other defaults.

### Patch Changes

- [#307](https://github.com/pacocartones/market-data-sanity-checker/pull/307) [`9d96193`](https://github.com/pacocartones/market-data-sanity-checker/commit/9d96193730000ba32c568676a7b833dd7f3ef1f8) Thanks [@pacocartones](https://github.com/pacocartones)! - `SYMBOL_MAPPING_SUSPECT` no longer reports a valid lower-case ISIN (for example `us0378331005`) as an invalid checksum and a country mismatch. Lower-case ISINs are now upper-cased before the checksum and country checks; findings still show the ISIN as given.

- [#322](https://github.com/pacocartones/market-data-sanity-checker/pull/322) [`b1a9108`](https://github.com/pacocartones/market-data-sanity-checker/commit/b1a91089e44bd757156641420655dbe226064dc4) Thanks [@pacocartones](https://github.com/pacocartones)! - `PRICE_SPIKE_INTRADAY` now reports far fewer `critical` findings on large real moves. It still finds the same closes, but it only reports `critical` (block) when the close is at least 50% away from its neighbourhood median and the next session closes within 3% of that median: a gross tick that fully reverts, like the BRK.A bad print of 3-Jun-2024, which stays `critical`. Every other occurrence, such as a large-cap stock closing 10–20% below its neighbourhood and recovering only part of the gap the next day, is now a `warning` (flag), with an explanation that it may be a real move to check against a second source. The two thresholds are new parameters, `grossDeviationPct` (0.5) and `reversalTolerancePct` (0.03), and the finding's evidence gains `next_close_from_median_pct`.

- [#319](https://github.com/pacocartones/market-data-sanity-checker/pull/319) [`3be316c`](https://github.com/pacocartones/market-data-sanity-checker/commit/3be316c2dfc6887a666895d5b407f5f816dd18da) Thanks [@pacocartones](https://github.com/pacocartones)! - `mdsc compare --files` now says clearly what is wrong when a file fails schema validation. Instead of the raw validation output squeezed onto one line, stderr names the file that failed (input `a` or `b`, with its path) and lists each problem on its own line as `"path": message`, up to 20, followed by `and N more` when there are more. It is the same wording `mdsc check` uses for `SCHEMA_INVALID`. The exit code stays `2` and nothing is printed on stdout, as before.

- [#291](https://github.com/pacocartones/market-data-sanity-checker/pull/291) [`c893f85`](https://github.com/pacocartones/market-data-sanity-checker/commit/c893f853f79fc0219d4286e17d068bfb0e5672d4) Thanks [@pacocartones](https://github.com/pacocartones)! - Fix two rule details found in an audit. `mdsc rules` now describes `PAYOUT_IMPOSSIBLE` as "Payout ratio negative or above 300% of earnings", matching its default threshold; it used to say "far above 100%". Calling a rule's `check()` directly now returns the same recommended action that reports show for that severity (critical → block, warning → flag, info → review); some rules used to return a different one, for example `review` on a warning or `flag` on a critical. Reports from `mdsc check` and `mdsc compare` are unchanged.

- [#311](https://github.com/pacocartones/market-data-sanity-checker/pull/311) [`65e9a72`](https://github.com/pacocartones/market-data-sanity-checker/commit/65e9a7241880a009a904cd3b55d07330546d5497) Thanks [@pacocartones](https://github.com/pacocartones)! - A structurally invalid input now costs the sanity score 40 points once, like every other rule, instead of 40 points for each structural problem. Before, a file with 3 bad timestamps got 3 `SCHEMA_INVALID` findings, counted as 3 critical findings, and scored 0; it now gets one `SCHEMA_INVALID` finding with `occurrences: 3`, counts as 1 critical finding and scores 60. The finding's explanation still names every problem with its path (up to 20, then how many more), and `evidence.issues` lists them as `{ path, message }`. The input still fails the gate with exit code 1.

## 1.8.0

### Minor Changes

- [#202](https://github.com/pacocartones/market-data-sanity-checker/pull/202) [`cb991ee`](https://github.com/pacocartones/market-data-sanity-checker/commit/cb991ee0268ead22f318994a3ddffcc0b2d5bdc3) Thanks [@Enard52](https://github.com/Enard52)! - Add rule `BAR_ON_WEEKEND` (severity `info`) to flag daily bars dated on non-trading weekdays (e.g. timezone shifts into Saturday or Sunday).

- [#200](https://github.com/pacocartones/market-data-sanity-checker/pull/200) [`5a453b9`](https://github.com/pacocartones/market-data-sanity-checker/commit/5a453b9c6de42c01436ea88aa96fe1a6a1ba1064) Thanks [@Enard52](https://github.com/Enard52)! - Add `--format markdown` to `mdsc check` and `mdsc compare`, rendering findings as a Markdown table suitable for pull-request comments or `$GITHUB_STEP_SUMMARY`.

- [#198](https://github.com/pacocartones/market-data-sanity-checker/pull/198) [`95a961c`](https://github.com/pacocartones/market-data-sanity-checker/commit/95a961c9344e283a4bbc5fe78660e8dc1e80d888) Thanks [@nova-loop](https://github.com/nova-loop)! - Add `--format table|json` to `mdsc providers`. The JSON output is an array of `{ name, available, requires, daily_request_limit }`, where `daily_request_limit` is the provider's daily request cap with the current credentials (25 for an Alpha Vantage free key) or `null` when it has none. The table now shows the cap after `ready`, e.g. `alpha-vantage    ready · 25 requests/day`. `connectorStatus()` also returns `dailyRequestLimit`.

### Patch Changes

- [#238](https://github.com/pacocartones/market-data-sanity-checker/pull/238) [`c264b8b`](https://github.com/pacocartones/market-data-sanity-checker/commit/c264b8b20ee7216dc9e881de82be0a029f4f1255) Thanks [@pacocartones](https://github.com/pacocartones)! - Keep untrusted GitHub Action diagnostics as inert log data for both modern and legacy runner command syntax.

- [#197](https://github.com/pacocartones/market-data-sanity-checker/pull/197) [`6544860`](https://github.com/pacocartones/market-data-sanity-checker/commit/65448601dcaef52b1d6e37e8d3d959fc694e4909) Thanks [@Enard52](https://github.com/Enard52)! - Allow `ALPHA_VANTAGE_DAILY_LIMIT` environment variable to override the default free-key daily request limit of 25 with a positive integer.

- [#228](https://github.com/pacocartones/market-data-sanity-checker/pull/228) [`d7f7642`](https://github.com/pacocartones/market-data-sanity-checker/commit/d7f76427846a91fb244154310cab11b3b18e2cb2) Thanks [@pacocartones](https://github.com/pacocartones)! - Bound Alpha Vantage and Yahoo responses to 8 MiB and provider collections to 25,000 items before JSON parsing or traversal, rejecting oversized remote payloads instead of allowing them to exhaust the process.

- [#236](https://github.com/pacocartones/market-data-sanity-checker/pull/236) [`97cfcdb`](https://github.com/pacocartones/market-data-sanity-checker/commit/97cfcdb8f8fc3939221843851bb64a0419c3fcbe) Thanks [@pacocartones](https://github.com/pacocartones)! - Count weekdays across extreme date gaps without iterating over each day, so checks remain responsive for otherwise valid timestamps.

- [#240](https://github.com/pacocartones/market-data-sanity-checker/pull/240) [`6d7fa57`](https://github.com/pacocartones/market-data-sanity-checker/commit/6d7fa5783ead6f3bb941009636e6295382a736d8) Thanks [@pacocartones](https://github.com/pacocartones)! - `mdsc compare` now rejects more than two `--files` or `--providers` entries and rejects using both modes together. Invalid input exits 2 before reading files, loading config or fetching providers, instead of silently ignoring extra values.

- Keep 1.x corporate action inputs unrestricted while indexing date comparisons and summarizing duplicate pairs exactly in check reports. Direct rule calls retain their existing output.

- [#186](https://github.com/pacocartones/market-data-sanity-checker/pull/186) [`e20f36a`](https://github.com/pacocartones/market-data-sanity-checker/commit/e20f36a60a85c9b6927ffdc46699695dbe840045) Thanks [@pacocartones](https://github.com/pacocartones)! - Fix the CSV ingester rewriting ISO datetimes that carry a zone (e.g. `2024-01-02T14:30:00.123Z`): papaparse turned them into a `Date` and they came out as a locale-dependent `Date#toString` with the milliseconds lost, so bars that differed only by milliseconds became duplicates. Timestamps now stay verbatim.

- [#230](https://github.com/pacocartones/market-data-sanity-checker/pull/230) [`d1dd59e`](https://github.com/pacocartones/market-data-sanity-checker/commit/d1dd59ee9b032ad1e842e7d8b2d1dbfadbbf39da) Thanks [@pacocartones](https://github.com/pacocartones)! - Keep crafted file and symbol values inert inside the GitHub Action job-summary table.

- [#203](https://github.com/pacocartones/market-data-sanity-checker/pull/203) [`cff167c`](https://github.com/pacocartones/market-data-sanity-checker/commit/cff167c85cb1454b6e6643df359dc9ff6879179b) Thanks [@pacocartones](https://github.com/pacocartones)! - `--fail-on` rejects names that are not a severity. `--fail-on constructor` (also `toString` and `__proto__`) used to pass validation, count no findings and exit 0 on data with critical findings; it now exits 2 like any other unknown value. The GitHub Action already validated the input and was not affected.

- [#239](https://github.com/pacocartones/market-data-sanity-checker/pull/239) [`86bf95e`](https://github.com/pacocartones/market-data-sanity-checker/commit/86bf95eebff028cd43df0d92ca0dea418dbe8f7d) Thanks [@pacocartones](https://github.com/pacocartones)! - Keep untrusted report values inert in Markdown and GitHub job summaries while preserving ordinary raw report output.

- [#232](https://github.com/pacocartones/market-data-sanity-checker/pull/232) [`1628bea`](https://github.com/pacocartones/market-data-sanity-checker/commit/1628beab2f31050e508fced5f79b3b06607d868b) Thanks [@pacocartones](https://github.com/pacocartones)! - Report the most severe occurrence when a rule produces mixed-severity findings. This keeps the finding, score, and CLI gates aligned with the highest-risk case in the dataset.

- [#237](https://github.com/pacocartones/market-data-sanity-checker/pull/237) [`0c8dfc9`](https://github.com/pacocartones/market-data-sanity-checker/commit/0c8dfc9e3cf168c43c24130321b851b549cebedb) Thanks [@pacocartones](https://github.com/pacocartones)! - Redact Alpha Vantage provider-response, network and JSON parsing details before they reach CLI or scoreboard logs, returning bounded static diagnostics while preserving timeout and premium-endpoint guidance.

- [#256](https://github.com/pacocartones/market-data-sanity-checker/pull/256) [`ae873b9`](https://github.com/pacocartones/market-data-sanity-checker/commit/ae873b91f95bf9d88420968485bcae275cdbf042) Thanks [@pacocartones](https://github.com/pacocartones)! - Keep accepting the timezone-less datetimes that 1.x accepted, such as `2024-01-02T14:30:00` and the CSV export form `2024-01-02 14:30:00`, in bar timestamps and corporate-action dates. They are read as before, in the local time of the process. Impossible calendar dates such as `2024-02-30 09:30:00` are still rejected.

- [#201](https://github.com/pacocartones/market-data-sanity-checker/pull/201) [`d0c78f5`](https://github.com/pacocartones/market-data-sanity-checker/commit/d0c78f560a5d35277f2818826029460a72077f7e) Thanks [@Enard52](https://github.com/Enard52)! - Render the scoreboard's cross-provider consistency section as a Markdown table instead of a raw JSON dump, and type the comparisons input model.

- [#235](https://github.com/pacocartones/market-data-sanity-checker/pull/235) [`a65d3a5`](https://github.com/pacocartones/market-data-sanity-checker/commit/a65d3a534c0b9f0171bb520fc3b3c7e07083a72a) Thanks [@pacocartones](https://github.com/pacocartones)! - Reject pre-existing symbolic links and directory junctions when writing HTML dashboards or audit history, while preserving regular file creation and append behavior.

- [#233](https://github.com/pacocartones/market-data-sanity-checker/pull/233) [`799cc61`](https://github.com/pacocartones/market-data-sanity-checker/commit/799cc6144265639801adbe9664b7759fdbeb5cfd) Thanks [@pacocartones](https://github.com/pacocartones)! - Reject impossible calendar dates and ambiguous date strings at the shared schema boundary. Valid ISO calendar dates and datetimes continue to work.

- [#227](https://github.com/pacocartones/market-data-sanity-checker/pull/227) [`45ee7ae`](https://github.com/pacocartones/market-data-sanity-checker/commit/45ee7aee227dcba746249f8acbe1724049159df6) Thanks [@pacocartones](https://github.com/pacocartones)! - Neutralize terminal controls in human CLI tables and diagnostics, including operational errors derived from CSV input.

## 1.7.0

### Minor Changes

- 9511433: `mdsc rules <ID>` prints a single rule (case-insensitive id); with `--format json` it prints just that rule's `meta`. An unknown id exits 1 with up to three "did you mean" suggestions. `mdsc rules --format` is now case-insensitive (`--format JSON` works) and rejects unknown formats with exit code 2, like `check` and `compare`. Thanks @eddyflores100-lang.

## 1.6.0

### Minor Changes

- 7840e65: `mdsc history` accepts `--format table|json` (default `table`), like `check`, `compare` and `rules`. With `--format json` it prints `{ "symbol": "...", "entries": [...] }`, where `entries` are the saved audit entries in the same order as the table (most recent first), and `{ "symbol": "...", "entries": [] }` (exit 0) when there is no history yet. An unknown format is rejected with exit code 2 before the history directory is read. Thanks @nova-loop.

## 1.5.4

### Patch Changes

- dad0627: GitHub Action: a clearer name and description for the GitHub Marketplace listing ("Market Data Sanity Checker"), and an `activity` icon. Inputs, outputs and behaviour are unchanged.

## 1.5.3

### Patch Changes

- 1a8912e: GitHub Action: by default a ref of the action now runs the exact npm version released with it, instead of the newest `1.x`. Set `version: 1` to keep following updates.

## 1.5.2

### Patch Changes

- 57f4bbb: `SERIES_TAIL_TRUNCATED` also cites the wrong-window regression shared in #35 (nobulex-registry `examples/wrong_window.py`), now pinned as three test cases: a matching window, a subject two sessions short, and a window with no shared session, which is `INSUFFICIENT_OVERLAP`, never a truncation. Thanks @arian-gogani.

## 1.5.1

### Patch Changes

- 2ea64d5: `mdsc history --limit` now rejects anything other than a whole number of at least 1 (for example `abc`, `0`, `-3` or `2.5`) with a clear message and exit code 2, instead of silently asking for `NaN` or a negative number of entries.

## 1.5.0

### Minor Changes

- 3da5a3b: `TS_UNORDERED` reports a series delivered entirely newest-first as one finding (its order, first and last date, bar count) instead of one per adjacent pair, so a reversed 250-bar series no longer produces 249 findings. It now cites a documented case: FX daily data that reached alpha_vantage users newest-first from 2020-02-03 (RomelTorres/alpha_vantage#186). Closes #58.

## 1.4.0

### Minor Changes

- ff88160: New compare rule `SERIES_TAIL_TRUNCATED` (warning): when one source ends two or more sessions before the other, `mdsc compare` now reports it and names the missing dates. A long enough overlap used to hide this case: `INSUFFICIENT_OVERLAP` stayed silent and `BAR_MISSING` only sees gaps between bars, so a series cut short at its end still read as agreement. A different start date is not reported, and neither is a single missing latest session. Reported in #35. The catalog is now 37 rules.
- cba43d5: `STALE_PRICE` no longer excuses every zero-volume run as a trading halt: a price frozen with volume 0 for more than `maxHaltSessions` (default 10, the longest summary suspension the SEC may order) is reported at `info`. Closes #59.

### Patch Changes

- 944a937: Connectors can now declare a daily request cap (`dailyRequestLimit`), and Alpha Vantage declares 25 for a free key (none with `ALPHA_VANTAGE_PREMIUM=true`). The weekly scoreboard stays under it: symbols over the cap are reported as skipped, not as failed, and the 20% quorum is judged on the symbols actually requested. Before this, the free key's 26th request onward was refused every week and 5 of 30 symbols counted as failures, one short of excluding the provider. The Alpha Vantage connector also stops telling you that a daily rate-limit Note "needs a premium key": only a premium-endpoint refusal gets that hint now.
- 3855fff: Rule references: `TS_DUPLICATED` now cites the incident it guards against (yfinance #765, duplicated 2021-07-09 rows for DRREDDY.NS and HINDPETRO.NS). Before, it and `TS_UNORDERED` cited yfinance #902, which is about a missing hourly bar. `TS_UNORDERED` now cites yfinance's own defensive re-sort, until a documented vendor incident is found. Package metadata: the author is now `pacocartones`. Contributor docs: a first-rule tutorial, an AI policy, and a private contact for conduct and security reports.
- b6a74f4: `mdsc rules` now prints the references of the compare rules too (they were in the catalog but not shown), and every one of the 36 rules cites at least one source: INSUFFICIENT_DATA, FUNDAMENTALS_SIGN_VALIDITY, SYMBOL_MISMATCH and INSUFFICIENT_OVERLAP gain references to the documented failures they guard against.
- 53d542d: The weekly provider scoreboard now lists the symbols skipped because a provider's daily request cap was reached.

## 1.3.0

### Minor Changes

- 1a2045a: Alpha Vantage works with a free key, and the supported Node.js range now matches the dependencies.
  
  - **Alpha Vantage connector:** uses the free `TIME_SERIES_DAILY` endpoint (latest 100 daily bars, unadjusted, no dividends or splits) by default. The adjusted endpoint with full history and corporate actions is premium-only on Alpha Vantage; set `ALPHA_VANTAGE_PREMIUM=true` with a premium key to use it. Previously every request with a free key failed with Alpha Vantage's "premium endpoint" message. A premium-only error now explains how to fix it.
  - **Node.js >= 22.12.** `commander` 15, a runtime dependency, requires it; `engines` said `>=20`, which Node 20 users could not rely on. CI tests Node 22 and 24.
  - **zod 4.** The exported schemas (`marketDataSetSchema`, `barSchema`, …) are zod 4 schemas. If you compose them with your own zod schemas, use zod 4.
  - **Errors keep their cause.** Errors rethrown by the rule engine, the compare engine and the CLI file loader now carry the original error as `cause`.
  - **Scoreboard:** a provider over the failure quorum is excluded and named instead of aborting the whole run.

## 1.2.0

### Minor Changes

- Dashboard v2 and user onboarding. The `--html` dashboard is now interactive while staying a single self-contained offline file: price chart with real axes, hover tooltips (date/OHLC/volume) and anomaly markers that scroll to their finding; severity filters; penalty breakdown explaining the score rule by rule; DAMA dimension chips; dataset-context header (date range, coverage, currency); compare overlay with axes and gap tooltips. Security posture kept: no external assets of any kind, all user data HTML-escaped, JSON payload serialized `<`-safe, static no-JS fallback remains fully readable. Docs: 30-second quickstart at the top of the README, new `docs/examples.md` with reproducible real-world cases (MOB.ST unadjusted split, Berkshire bad tick, GBX/GBP ×100, compare guards).

## 1.1.0

### Minor Changes

- v1.1.0 — the audit remediation. A 7-agent full-stack audit (code, security, tests/CI, SEO, AEO, UI/UX, financial-domain correctness) drove ~40 fixes and improvements:

  **Truth fixes (the trust layer never lies):** new guards `INSUFFICIENT_DATA` (empty/tiny datasets no longer score "reliable"), `SYMBOL_MISMATCH` and `INSUFFICIENT_OVERLAP` (comparisons over zero evidence no longer report "sources agree, 100/100"); `EXDATE_AFTER_PAYDATE` now honors FINRA 11140(b)(2) (large specials are ex-after-pay by mandate) downgraded to warning; `SPLIT_RATIO_IMPROBABLE` treats near-1 ratios as probable spin-offs (info) and cites real 20:1 splits; `SPLIT_NOT_ADJUSTED` uses relative tolerance (fires on noisy split days) with 20:1, 7:1 and reverse ratios added; `PRICE_SPIKE_INTRADAY` cites the real clearly-erroneous tiers (FINRA 11892); `RETURN_SPIKE` tiers severity by magnitude; `DIV_SCALE_100X` exempts specials to info; `PAYOUT_IMPOSSIBLE` raised to 300% (REIT-aware); `DIV_YIELD_IMPOSSIBLE` loses its absolute claim.

  **New rules (3):** `CORPORATE_ACTION_MISSING_FROM_FACTOR`, `FUNDAMENTALS_SIGN_VALIDITY`, `DIVIDEND_FX_MISMATCH`.

  **Platform hardening:** fetch timeouts (15s default, configurable); strict config (param keys validated, finite values, strict top-level); `--format` validated; flags validated before side effects; friendly file errors; coverage message ("N bars · M dividends · K splits checked"); `compare --files` basename sources; `only_in` dedup for same-named sources; `dateKey` normalization; transitive `sortedBars`; timestamp normalization (YYYYMMDD, epoch); papaparse error reporting; scoreboard quorum (refuses degraded runs); `prepack` build; engines >=20; dead code removed; CI matrix (ubuntu+windows × node 20/22).

  **Governance:** all actions SHA-pinned, least-privilege permissions, Dependabot, CodeQL, zizmor, SECURITY.md, release workflow with npm provenance, CSP meta in dashboards.

  **AEO/UX:** `llms.txt`, FAQ, "When NOT to use it", score formula documented, badges, TOC, compare HTML price overlay with divergence markers, corrected exit-code docs, SDK exports fixed (yahoo/alphaVantage now exported), maintainer docs moved to docs/maintainer/.

## 1.0.0

### Major Changes

- v1.0.0 — the complete trust layer. Phase 4: custom rules via `mdsc.config.json` (zod-validated, unknown rule ids fail loudly with the valid catalog), CI gating/alerts (`--fail-on <severity>` and `--min-score <n>` with informative exit codes), audit history (append-only JSONL per symbol, `mdsc history` with trend), self-contained HTML dashboards (`--html` — no server, no JS required, fully escaped, inline SVG gauge and price sparkline), and the provider scoreboard now emitting OKF/Frictionless data (`latest.csv` + `datapackage.json`). Ships 30 rules (25 single-source + 5 compare), 223 tests, calibration against 50 real Yahoo symbols with zero critical false positives, golden report-contract tests, and a weekly automated provider scoreboard.

## 0.3.0

### Minor Changes

- Phase 3: multi-source. Provider connectors as isolated plugins (Yahoo keyless; Alpha Vantage via ALPHA_VANTAGE_API_KEY), with pure, testable parsers (recorded real payloads). Comparison engine with 5 compare rules and consistency_score: CLOSE_DIVERGENCE, PRICE_DATE_MISMATCH, DIVIDEND_MISMATCH, SPLIT_MISMATCH, VOLUME_DIVERGENCE. CLI: `mdsc check --provider yahoo --symbol AAPL`, `mdsc compare --symbol X --providers a,b` (or --files), `mdsc providers`. Public provider scoreboard (weekly GitHub Action, reproducible with `pnpm scoreboard`) and calibration runner (`pnpm calibrate`). Calibration-driven refinements from auditing 50 real Yahoo symbols: RETURN_SPIKE gained an economic gate (|return| ≥ 4% besides the modified z-score), DIV_NOT_ADJUSTED now compares the factor deviation against the expected dividend adjustment, EXDATE_MISPLACED minimum expected drop raised to 2% — eliminating all false positives found on real data while keeping every true positive.

## 0.2.0

### Minor Changes

- Phase 2: corporate actions, fundamentals and metadata — 13 new rules (25 total). DIV_DUPLICATED (ALC.SW), EXDATE_MISPLACED (TETY.ST), DIV_NOT_ADJUSTED (8TRA.DE/1398.HK), DIV_SCALE_100X (HLCL.L/LTI.L pence-pounds), DIV_YIELD_IMPOSSIBLE, DIV_SPECIAL_MISCLASSIFIED, SPLIT_RATIO_IMPROBABLE, EXDATE_AFTER_PAYDATE, MARKETCAP_MISMATCH (Alphabet), PE_EPS_INCOMPATIBLE, PAYOUT_IMPOSSIBLE, CURRENCY_SUSPECT (GBX/GBP), SYMBOL_MAPPING_SUSPECT (ISIN checksum + country/exchange mismatch, ticker reuse). New optional `identifiers` schema field (ISIN/CUSIP/FIGI), time-series helpers with defensive chronology, golden report-contract tests over real-case fixtures, extended calibration guardian (zero findings on fully plausible data), and per-finding severity preservation in the engine (rules may deliberately degrade lighter sub-cases).

## 0.1.0

### Minor Changes

- Phase 1: rules engine with 12 OHLCV rules. Highlights: SPLIT_NOT_ADJUSTED (phantom −50% crashes from unadjusted splits, with causal hypothesis and volume evidence), PRICE_SPIKE_INTRADAY (isolated bad ticks, Berkshire-2024 style, with Hampel filter + reversal + clearly-erroneous deviation band), RETURN_SPIKE (modified z-score with semantic dedup against splits), currency scale suspects (GBX/GBP), staleness, gaps and structural checks. Shared statistical profile per dataset, per-rule config overrides (enable/disable, severity, params), `mdsc rules` catalog command, calibration guardian (zero critical false positives on plausible data) and universal robustness tests.
