# market-data-sanity-checker

[![CI](https://github.com/pacocartones/market-data-sanity-checker/actions/workflows/ci.yml/badge.svg)](https://github.com/pacocartones/market-data-sanity-checker/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/pacocartones/market-data-sanity-checker/badge)](https://scorecard.dev/viewer/?uri=github.com/pacocartones/market-data-sanity-checker)
[![GitHub Marketplace](https://img.shields.io/badge/Marketplace-Market%20Data%20Sanity%20Checker-blue?logo=github)](https://github.com/marketplace/actions/market-data-sanity-checker)
[![npm version](https://img.shields.io/npm/v/market-data-sanity-checker)](https://www.npmjs.com/package/market-data-sanity-checker)
[![node version](https://img.shields.io/node/v/market-data-sanity-checker)](https://nodejs.org)
[![coverage (lines)](https://img.shields.io/endpoint?url=https%3A%2F%2Fpacocartones.github.io%2Fmarket-data-sanity-checker%2Fcoverage-badge.json)](https://github.com/pacocartones/market-data-sanity-checker/blob/main/RELEASING.md#coverage-badge)
[![API Docs](https://img.shields.io/badge/docs-API%20reference-success)](https://pacocartones.github.io/market-data-sanity-checker/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/pacocartones/market-data-sanity-checker/blob/main/LICENSE)

> **Find the bad prices in your daily stock data before your backtest does.** `mdsc` checks a CSV or
> JSON file for unadjusted splits, wrong dividends, bad ticks and pence/pounds mix-ups, and explains
> each finding with its evidence. It never changes your data.

[Use it from Python](#your-data-from-python) · [Install](#install) · [Usage](#usage) · [Score](#the-sanity-score) · [Rule catalog](#rule-catalog) · [When NOT to use it](#when-not-to-use-it) · [FAQ](#faq) · [Contribute](#development) ([good first issues](https://github.com/pacocartones/market-data-sanity-checker/issues?q=is%3Aissue+is%3Aopen+no%3Aassignee+label%3A%22good+first+issue%22))

## Quickstart (30 seconds)

You need Node.js 22.12 or newer, but no Node project, install or API key. Check a small file that
reproduces a real defect:

```bash
curl -O https://raw.githubusercontent.com/pacocartones/market-data-sanity-checker/v1.14.0/tests/fixtures/mob-st-unadjusted-split.json
npx market-data-sanity-checker check --file mob-st-unadjusted-split.json
```

```
MOB.ST (yahoo) — sanity_score: 60/100
findings: 1 critical · 0 warning · 0 info
  CRITICAL SPLIT_NOT_ADJUSTED [2023-04-14] → block
           Price moved -50.0% in one session, matching an unadjusted 2:1 split, but no split is
           registered near this date. Hypothesis: the vendor recorded the split without adjusting
           historical prices. Supporting evidence: volume moved 2.0× in the opposite direction, as
           unadjusted feeds typically do.
```

### Your data, from Python

```python
import yfinance as yf
yf.download("AAPL", period="1y", auto_adjust=False).to_csv("aapl.csv")
```

```bash
npx market-data-sanity-checker check --file aapl.csv --symbol AAPL --currency USD --html report.html
```

`report.html` is one file that works offline:

![MOB.ST sanity report: an unadjusted 2:1 split detected, scored 60/100 and explained with evidence](docs/assets/dashboard-mob-st.png)

[Recipes](docs/recipes.md) has other DataFrames, many tickers in a loop, Alpha Vantage and JSON;
[examples](docs/examples.md) has more real defects. If you only use Yahoo and want the data fixed rather
than checked, yfinance's own [`repair=True`](https://ranaroussi.github.io/yfinance/advanced/price_repair.html)
may be enough.

If a price from yfinance looks wrong, start here:
[a 50% drop that never happened](docs/problems/yfinance-50-percent-drop.md) ·
[the close does not match Yahoo](docs/problems/yfinance-close-does-not-match-yahoo.md) ·
[a trading day is missing](docs/problems/yfinance-missing-trading-day.md).

## Why this exists

Market data is wrong more often than you think:

- **June 3, 2024** — a technical issue with price bands published by the CTA SIP triggered trading
  halts, and Berkshire Hathaway (BRK.A) briefly showed a drop of about 99.9%
  ([The Stack](https://www.thestack.technology/nyse-glitch-cause/)).
- **July 3, 2017** — Nasdaq said third parties had improperly used test data; several large stocks,
  including Apple, Alphabet, Amazon, Microsoft and eBay, appeared at implausible prices on some
  financial news websites, Alphabet and eBay at **$123.47**, while actual prices were unaffected
  ([Fortune, 2017-07-04](https://fortune.com/2017/07/04/nasdaq-glitch-stocks-crash-tech-companies)).
- Real cases documented by the yfinance project include a split recorded without adjusting earlier
  prices (MOB.ST, 2023), London series switching between pounds and pence (AET.L) and a duplicated
  dividend (ALC.SW); every fixture lists its source in [docs/fixtures.md](docs/fixtures.md).
- Tickers get **reused** (`AB` has named at least 6 different companies,
  [Crucible Research](https://www.crucible-research.com/nasdaq-100-historical-constituents)),
  silently splicing two firms into one price series.

Generic data quality tools (Great Expectations, Soda, Pandera) check structure — nulls,
ranges, schemas. Data vendors (yfinance, ccxt) mainly fetch data. `mdsc` is built for the layer
in between: checks that know about splits, dividends, currencies and exchange calendars.

<img src="docs/assets/trust-layer-flow.svg" alt="Architecture: market data sources (Yahoo Finance, Alpha Vantage, your CSV/JSON) flow into mdsc — the trust layer that validates with 39 rules, scores 0-100, explains with evidence and recommends block/flag/review — and only then into your backtests, screeners, dashboards and ML pipelines, with CI gating via exit codes" width="860">

## Principles

1. **Causal explanation, not binary checks.** Every finding carries a hypothesis
   ("possible unadjusted 2:1 split"), the evidence behind it, and a recommended action.
2. **Flag, don't delete.** This tool never rewrites your data. It detects, explains and
   scores — the decision stays with you.
3. **Conservative thresholds.** Every rule cites academic literature or a documented
   real-world incident, and the thresholds it exposes as parameters are configurable. False negatives are acceptable;
   false positives destroy trust.
4. **Provider-agnostic.** The core works on CSV/JSON with a canonical internal schema.
   Provider connectors are plugins, never core.

## Install

```bash
npm install market-data-sanity-checker   # or: pnpm add market-data-sanity-checker
# run the CLI from that project with npx: npx mdsc check --file aapl.csv
```

Requires Node.js 22.12 or newer. Planned for 2.0 (around April 2027, when Node.js 22 leaves
support): the minimum moves to Node.js 24.11; every 1.x release keeps working on
Node.js 22.12 ([2.0 plan](docs/proposals/v2.0.md)).

## Usage

### CLI

```bash
# check a CSV of OHLCV bars (date,open,high,low,close,volume — headers are auto-mapped;
# yfinance-style Dividends and Stock Splits columns are read too)
mdsc check --file aapl.csv --symbol AAPL --source yahoo --currency USD
# --symbol, --source and --currency are fallbacks for files: a JSON dataset's own values win
# (when its own currency differs from --currency, a note on stderr says the file's was used);
# compare takes --currency with --providers too, and a currency the provider sent wins the same way

# fetch and check straight from a provider (no API key needed for Yahoo)
mdsc check --provider yahoo --symbol AAPL --range 1y

# compare two sources for the same symbol
mdsc compare --symbol AAPL --providers yahoo,alpha-vantage
mdsc compare --symbol AAPL --providers yahoo,alpha-vantage --currency USD   # fills the side with no currency (Alpha Vantage sends none)
mdsc compare --files yahoo-aapl.json,stooq-aapl.csv --currency USD
mdsc compare --files lse-pence.csv,lse-pounds.csv --currency GBX,GBP   # one currency per file, in --files order
# (PowerShell: quote values with commas — "yahoo,alpha-vantage" — or the shell swallows the comma)

# machine-readable report
mdsc check --file aapl.json --format json > report.json
mdsc check --file aapl.json --format markdown

# provider status and rule catalog
mdsc providers
mdsc providers --format json         # includes each provider's daily_request_limit (null = no cap)
mdsc rules
mdsc rules SERIES_TAIL_TRUNCATED     # one rule by id (case-insensitive)
mdsc rules --format json | jq '.single_source[].id'
# (outputs JSON with two top-level keys: "single_source" and "compare")

# JSON Schema of the --format json reports (see "JSON output and schemas")
mdsc schema check

# print installed version
mdsc --version
```

Input dates must be real `YYYY-MM-DD` calendar dates. Datetimes should carry an ISO timezone
(`Z`, `±HH:MM` or `±HHMM`); as in earlier 1.x releases, a datetime without one (`2024-01-02T14:30:00` or the
CSV-export form `2024-01-02 14:30:00`) is still accepted and read in the local time of the
process running `mdsc`, so set `TZ` or add the zone when it matters. Bar timestamps in compact `YYYYMMDD` or plausible epoch
seconds are normalized when CSV or JSON files are ingested. Invalid dates produce a
`SCHEMA_INVALID` finding and fail the data gate in `mdsc check`. In 1.x, `mdsc compare` reports
structurally invalid files (invalid dates included) as an operational error on stderr and exits
`2`, with nothing on stdout, and compares invalid provider data anyway, with a note on stderr; from
2.0 it reports `SCHEMA_INVALID` for both and exits `1`, like `check`. To see what is wrong with a
provider's data today, run `mdsc check --provider <name> --symbol <symbol>` with the same `--range`
as `compare`.

Exit codes: `0` gate passed · `1` gate failed (critical findings, or `--fail-on`/`--min-score`)
· `2` operational error (file unreadable, a bad value of a known flag, provider unavailable, invalid config).
One 1.x exception, kept for compatibility: `mdsc rules <unknown-id>` exits `1`, and so do
command-line usage errors the argument parser detects (unknown option or command, missing option
value or required option, extra arguments). 2.0 changes these to `2` and `compare` on invalid
input to `1` ([the 2.0 plan](docs/proposals/v2.0.md)); in 1.x each case prints one extra stderr
line starting `mdsc: note: from 2.0`, and exit codes, stdout and reports stay as they are. From 2.0
an unexpected error in the CLI also exits `2`, not `1`; 1.x prints no note for it.

`mdsc compare` aligns bars by UTC calendar day: if a source has several bars on one UTC day, only
the last one in input order is compared.

Providers are plugins: `yahoo` works keyless; `alpha-vantage` needs the
`ALPHA_VANTAGE_API_KEY` env var. A free key (alphavantage.co) returns the latest 100 daily
bars, unadjusted and without dividends or splits; Alpha Vantage serves the adjusted series
with corporate actions and full history only to premium keys, so with one set
`ALPHA_VANTAGE_PREMIUM=true` as well. Free keys default to a 25 requests/day cap; override it
with `ALPHA_VANTAGE_DAILY_LIMIT=<positive integer>` if your key allows more. New providers plug
in via the `Connector` contract (`src/connectors/types.ts`).

### Configuration (`mdsc.config.json`)

Every threshold is project-tunable without touching code — drop a `mdsc.config.json` in
your working directory (or pass `--config <path>`). Unknown rule ids are a hard error
with the valid catalog:

```json
{
  "rules": {
    "RETURN_SPIKE": { "params": { "zscoreThreshold": 5 } },
    "STALE_PRICE": { "enabled": false },
    "SPLIT_NOT_ADJUSTED": { "severity": "warning" }
  },
  "compareRules": {
    "VOLUME_DIVERGENCE": { "enabled": false }
  }
}
```

### CI gating, history and dashboards

```bash
# gate your pipeline: exit 1 on warnings too, or when the score drops
mdsc check --provider yahoo --symbol AAPL --fail-on warning --min-score 80
mdsc compare --files yahoo-aapl.json,stooq-aapl.csv --fail-on warning --min-score 80
# (on compare the score is the consistency score)

# keep an audit trail and see the trend
mdsc check --provider yahoo --symbol AAPL --save
mdsc history --symbol AAPL
mdsc history --symbol AAPL --limit 5   # limits max entries shown (default: 20)
# (an invalid --limit such as zero, negative, or non-digits exits with code 2)
mdsc history --symbol AAPL --format json   # { "symbol", "entries" } for scripts

# custom audit trail directory (the same --history-dir must be passed to both check and history)
mdsc check --provider yahoo --symbol AAPL --save --history-dir ./audit
mdsc history --symbol AAPL --history-dir ./audit

# self-contained HTML dashboard (offline, interactive — great CI artifact)
mdsc check --file aapl.csv --html report.html
mdsc compare --files yahoo-aapl.json,stooq-aapl.csv --html compare.html   # writes a self-contained comparison dashboard
```

HTML and audit-history writes reject pre-existing symbolic links and directory junctions
in the selected output path. Use regular output files under regular directories;
intentionally linked outputs are unsupported. This protects against links already present
in lower-trust checkout content, not concurrent mutation by another local process.

### GitHub Action

Fail a workflow when a data file is bad, with the score and finding counts in the job summary. It is listed on the [GitHub Marketplace](https://github.com/marketplace/actions/market-data-sanity-checker).

```yaml
- uses: pacocartones/market-data-sanity-checker@973b72c2dea2247e469e6b716790fc519aa17e8b # v1.16.0
  with:
    file: data/prices.csv
    fail-on: warning # critical (default) | warning | info
    min-score: "80" # optional
```

Pin the full commit SHA, as above, rather than the moving `v1` tag: a tag can be moved, a SHA
cannot. The `v1` tag follows the latest 1.x release of the action.

Inputs:

| Input | Default | What it does |
| --- | --- | --- |
| `file` | required | Path to the `.csv` or `.json` file to check. |
| `fail-on` | `critical` | Fail the step on findings at or above this severity: `critical`, `warning` or `info`. |
| `min-score` | empty | Fail the step when the `sanity_score` is below this value (0-100). |
| `symbol` | empty | Symbol for a file that has none, such as a CSV; a JSON dataset's own symbol wins. |
| `source` | empty | Data source name recorded as provenance; a JSON dataset's own source wins. |
| `currency` | empty | Trading currency (ISO 4217, e.g. `USD`, `GBX` for pence) for a file that has none, like `--currency`; a JSON dataset's own currency wins, and the step's log says so when they differ. |
| `html` | empty | Also write the self-contained HTML dashboard to this path. |
| `version` | empty | npm package version to run (major, major.minor or exact); empty runs the exact version released with the action ref you use, a major such as `1` follows updates. |
| `setup-node` | `true` | Install Node.js 22 with `actions/setup-node`; set `false` if the job already provides Node >= 22.12. |

Outputs: `score`, `critical`, `warning`, `info` and `report` (path of the
JSON report). Critical findings always fail the step; to report without failing the job, set
`continue-on-error: true` on it.

### SDK

```ts
import { ingestFile, marketDataSetSchema, checkMarketData } from 'market-data-sanity-checker'

const raw = await ingestFile('aapl.csv', { symbol: 'AAPL', source: 'yahoo', currency: 'USD' })
const dataset = marketDataSetSchema.parse(raw)
const report = checkMarketData(dataset)

console.log(report.sanity_score) // 0–100
for (const finding of report.findings) {
  console.log(finding.severity, finding.rule, finding.explanation)
}
```

Fetch and compare sources with the connector plugins:

```ts
import { yahoo, alphaVantage, compareDatasets } from 'market-data-sanity-checker'

const a = await yahoo.fetchDaily('AAPL', { range: '1y' })
const b = await alphaVantage.fetchDaily('AAPL') // needs ALPHA_VANTAGE_API_KEY
const comparison = compareDatasets(a, b)

console.log(comparison.consistency_score, comparison.compared_dates)
```

Report findings always carry `references` and `occurrences`: the rule engines set them on every
finding, and so does the `SCHEMA_INVALID` finding of `mdsc check`. The `ReportedFinding` type (a `Finding` with both fields required) is exported now so
code can adopt it early; in 2.0, `SanityReport.findings` and `ComparisonReport.findings` become
`ReportedFinding[]`, while `rule.check()` keeps returning `Finding`
([2.0 plan](docs/proposals/v2.0.md), C4).

```ts
import type { ReportedFinding } from 'market-data-sanity-checker'
```

Also from 2.0, the exported `registry`, `compareRegistry` and `SEVERITY_PENALTY` are read-only
(typed `readonly` and frozen), so code that mutates them stops working, and rule ids must match
the v1 report schema's rule-id pattern (SCREAMING_SNAKE_CASE, `^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$`).
To tune or disable rules, pass a config instead, as below.

Every parameter in a rule's `defaultParams` can be tuned, and rules can be re-severitized or disabled:

```ts
const report = checkMarketData(dataset, {
  rules: {
    RETURN_SPIKE: { params: { zscoreThreshold: 5 } },
    STALE_PRICE: { enabled: false },
    SPLIT_NOT_ADJUSTED: { severity: 'warning' },
  },
})
```

A param key the rule does not have is ignored and the default is used; the SDK emits a Node.js
warning with code `MDSC_UNKNOWN_PARAM`, once per rule and key. A config file rejects such a key,
and from 2.0 the SDK rejects it too ([2.0 plan](docs/proposals/v2.0.md)).

A rule id the function does not have is ignored too, with a `MDSC_UNKNOWN_RULE` warning, once per
function and id; from 2.0 it is rejected, as in a config file. `checkMarketData` and
`compareDatasets` have different rules, so give each its own object, like `rules` and `compareRules`
in the file.

### Report shape

```json
{
  "symbol": "MOB.ST",
  "source": "yahoo",
  "sanity_score": 60,
  "findings": [
    {
      "rule": "SPLIT_NOT_ADJUSTED",
      "severity": "critical",
      "action": "block",
      "dimension": "accuracy",
      "where": { "date": "2023-04-14" },
      "explanation": "Price moved -50.0% in one session, matching an unadjusted 2:1 split, but no split is registered near this date. Hypothesis: the vendor recorded the split without adjusting historical prices. Supporting evidence: volume moved 2.0× in the opposite direction, as unadjusted feeds typically do.",
      "evidence": { "return": -0.5, "hypothesized_ratio": "2:1", "previous_close": 99.4, "close": 49.7, "volume_ratio": 2 },
      "references": ["https://ranaroussi.github.io/yfinance/advanced/price_repair.html", "https://github.com/ranaroussi/yfinance/issues/2002"],
      "occurrences": 1
    }
  ],
  "summary": { "critical": 1, "warning": 0, "info": 0 },
  "generated_at": "2026-07-31T17:00:00.000Z"
}
```

### JSON output and schemas

The JSON output of `mdsc check --format json` and `mdsc compare --format json` is described by
two versioned [JSON Schemas](https://json-schema.org/) (draft 2020-12), shipped in the npm
package under `schemas/`:

| Output | File | `$id` |
|---|---|---|
| `mdsc check --format json` | `schemas/check-report.v1.json` | `https://pacocartones.github.io/market-data-sanity-checker/schemas/check-report.v1.json` |
| `mdsc compare --format json` | `schemas/compare-report.v1.json` | `https://pacocartones.github.io/market-data-sanity-checker/schemas/compare-report.v1.json` |

```bash
mdsc schema check     # print the check report schema
mdsc schema compare   # print the compare report schema
```

From code, import the files (`market-data-sanity-checker/schemas/check-report.v1.json`) or
validate with the zod schemas they are generated from:

```ts
import { checkReportSchema, compareReportSchema } from 'market-data-sanity-checker'

const report = checkReportSchema.parse(JSON.parse(stdout))
```

Any JSON Schema 2020-12 validator works too, for example in a CI step that checks a stored report
(here [`check-jsonschema`](https://github.com/python-jsonschema/check-jsonschema)):

```sh
mdsc schema check > check-report.schema.json
check-jsonschema --schemafile check-report.schema.json report.json
```

With [Ajv](https://ajv.js.org/) in strict mode, pass `allowUnionTypes: true` (and add
`ajv-formats` so `date-time` is checked): `where` values may be a string or a number, which the
schemas write as a type array, and strict Ajv refuses that without the option.

**Stability:** the v1 schemas describe the 1.x output. A 1.x minor release may add optional
fields (objects allow extra properties, so v1 still validates), but never removes, renames or
retypes one. A breaking change to the output comes with a v2 schema and a major version
([RELEASING.md](RELEASING.md), rule 11). From 2.0, `checkReportSchema`, `compareReportSchema` and
`mdsc schema` give the v2 schemas, where every finding must have `references` and `occurrences`.
The v1 files keep shipping, for reports stored by an older version.

### The sanity score

`sanity_score = max(0, 100 − Σ penalties)`. Each finding penalizes by severity:
critical **−40**, warning **−15**, info **−5**. A rule penalizes **once per dataset**,
at its highest severity — 847 bars with the same defect must not drive the score below
zero; the finding carries `occurrences` instead.

| Score | Band |
|---|---|
| 90–100 | reliable |
| 70–89 | usable with caution |
| 40–69 | suspicious |
| <40 | not fit for production |

## Rule catalog

The corpus ships **39 rules**: 30 single-source across four blocks, plus 9 multi-source
compare rules. Full details with defaults and references: `mdsc rules` (or
`--format json`). Real-case fixtures anchor the headline rules:
[`tests/fixtures/`](https://github.com/pacocartones/market-data-sanity-checker/tree/main/tests/fixtures), documented in [`docs/fixtures.md`](docs/fixtures.md).

Rule ids are stable: they are not renamed in 1.x or in 2.0, so configs and scripts that name a rule
keep working. Besides these rules, `mdsc check` reports `SCHEMA_INVALID` (critical) when the input
does not match the dataset schema; it penalizes the score once per dataset and lists every structural
issue with its path (see [The sanity score](#the-sanity-score)).

### Price / OHLCV (14)

| Rule | Severity | What it catches |
|---|---|---|
| `SPLIT_NOT_ADJUSTED` ⭐ | critical / warning | Price jump the size of a split (phantom −50% "crashes") with no split registered, or with the split registered but not applied. `warning` when the split is registered and the file has no `adjustmentFactor` (correct raw prices look the same), or when the jump is not the registered ratio, or when it is the size of a 3:2 that nobody registered (a real fall of a third looks the same). Silent on a move of one price tick and on a drop that a dividend registered that day explains to within 7.5% |
| `PRICE_SPIKE_INTRADAY` | critical / warning / info | Isolated bad ticks: far outside the neighbourhood AND reverted next session (Berkshire 2024). `critical` only for a gross tick (≥ 50% from the median) that fully reverts (next close within 3%); otherwise `warning`, since it may be a real move to check against a second source, or `info` when the close before or after it is also more than half that far. Also a `warning`: a high at least twice, or a low at most half, both its close and the previous one, unless it is one price step away. On the first bar, or after bars that did not move, only a high from 2.5 times is seen |
| `PRICE_NONPOSITIVE` | critical | Zero/negative/NaN prices |
| `OHLC_INCONSISTENT` | critical | `high < low`, open/close outside [low, high], beyond rounding noise |
| `VOLUME_NEGATIVE` | critical | Negative or non-finite volume |
| `TS_DUPLICATED` | critical | Two bars for the same timestamp |
| `RETURN_SPIKE` | warning / info | Robust statistical outlier returns (modified z-score), deduplicated against splits. `warning` only when the next close undoes more than half of the move, when it is 20% or more, or at the first or last bar; a smaller move that stays is `info`. With a dividend registered that day, it judges only the move left after it |
| `CURRENCY_SCALE_SUSPECT` | warning | Persistent ~100× level shifts — pence/pounds (GBX/GBP) block confusion |
| `STALE_PRICE` | warning / info | Identical high, low and close for 3+ sessions with volume, or with none recorded — frozen feed. A close of zero is left to `PRICE_NONPOSITIVE`. With volume 0 it may be a halt: silent up to 10 sessions; longer is a `warning` right after a traded session with the same close, `info` otherwise |
| `BAR_MISSING` | warning / info | Gaps of a full trading week or more. `info` for 5 or 6 weekdays around National Day or the Lunar New Year in Shanghai and Shenzhen (`.SS`, `.SZ`) |
| `BAR_ON_WEEKEND` | info | Daily bar dated on a non-trading weekday (usually a timezone shift). Bars with a time of day are skipped; the rule reads daily, date-only bars |
| `TS_UNORDERED` | warning | Bars out of chronological order |
| `ZERO_VOLUME_MOVED` | warning | Zero volume but price moved intraday. Silent when 10+ bars never have volume (currencies, indices) |
| `INSUFFICIENT_DATA` | warning / critical | Too few bars to evaluate plausibility — the score reflects absence of evidence (critical when there are no bars) |

### Corporate actions (9)

| Rule | Severity | What it catches |
|---|---|---|
| `EXDATE_AFTER_PAYDATE` | warning | Payment date preceding ex-date (field swap, unless a large special dividend mandates it) |
| `DIV_DUPLICATED` | warning | Same dividend recorded twice within days (ALC.SW 2023) |
| `EXDATE_MISPLACED` | warning | No price drop on the registered ex-date, matching drop days later (TETY.ST) that stands out from the series' daily moves |
| `DIV_NOT_ADJUSTED` | warning | Dividend registered but pre-ex-date prices unadjusted (8TRA.DE, 1398.HK) |
| `DIV_SCALE_100X` | warning / info | Single dividend implausibly large — ×100 pence/pounds error (HLCL.L, LTI.L); info when the dividend is tagged special |
| `DIV_YIELD_IMPOSSIBLE` | warning | TTM dividend yield above the 20% plausibility bound |
| `DIV_SPECIAL_MISCLASSIFIED` | info | "Regular" dividend that is an extreme outlier vs the issuer's own history |
| `SPLIT_RATIO_IMPROBABLE` | warning / info | Split ratio extreme or 1:1; near-1 ratios flagged as probable spin-offs (info) |
| `CORPORATE_ACTION_MISSING_FROM_FACTOR` | warning | Prices adjusted (factor < 1) with no dividend/split registered to explain it |

Rules that compare a dividend amount with prices read it in the unit of the price series; convert amounts given in another unit (pounds on a pence series, for example) before checking.

### Fundamentals (4)

| Rule | Severity | What it catches |
|---|---|---|
| `FUNDAMENTALS_SIGN_VALIDITY` | critical | marketCap or sharesOutstanding non-positive or non-finite |
| `MARKETCAP_MISMATCH` | warning | marketCap ≠ sharesOutstanding × price (Alphabet case) |
| `PE_EPS_INCOMPATIBLE` | warning | P/E incompatible with EPS and price |
| `PAYOUT_IMPOSSIBLE` | warning | Payout ratio negative or above 300% of EPS (REIT-aware) |

### Metadata (3)

| Rule | Severity | What it catches |
|---|---|---|
| `CURRENCY_SUSPECT` | warning / info | GBP label on pence-looking prices; currency absent (info) |
| `SYMBOL_MAPPING_SUSPECT` | warning / info | ISIN checksum invalid; ISIN country different from the exchange's (info: a foreign listing or a reused ticker). The ISIN check is case-insensitive. |
| `DIVIDEND_FX_MISMATCH` | warning | Dividend currency differs from the series currency (Shell pays USD, trades GBX); needs dividends with their own `currency`, which the Yahoo and Alpha Vantage connectors do not set and the CSV reader sets to the series currency |

### Compare (multi-source, 9)

| Rule | Severity | What it catches |
|---|---|---|
| `SYMBOL_MISMATCH` | critical | The two datasets are for different symbols — comparison is meaningless |
| `INSUFFICIENT_OVERLAP` | warning / critical | Too few shared dates between sources — agreement cannot be evaluated (critical when they share none) |
| `CURRENCY_MISMATCH` | warning / info | The two sources carry different currencies, or one has none; GBX/GBP, ZAC/ZAR and ILA/ILS recognised with their ×100 factor (info when the close ratio is within `scaleTolerance` of the factor and the median gap after rescaling within `residualTolerance`, 0.5%, or one side is unlabelled, or a sub-unit pair shares no date; warning `sub_unit_residual` above it; nothing when one side is unlabelled and the median close gap over at least `minSharedDates` dates is within `residualTolerance`; a label the schema rejects counts as none, shown as `invalid`) |
| `SERIES_TAIL_TRUNCATED` | warning | One source ends sessions before the other — its most recent bars are missing |
| `CLOSE_DIVERGENCE` | warning | Systematic close disagreement between two sources: a median above 0.5% over 10+ shared dates, or 5+ dates in a row more than 2% apart by a steady ratio that rounding does not explain |
| `DIVIDEND_MISMATCH` | warning / info | Dividend missing from the other source within the days both cover, or with a different amount (info for differing valid explicit dividend currencies when no series currency difference is known) |
| `SPLIT_MISMATCH` | warning | Split missing from the other source within the days both cover, or with a different ratio (phantom-crash factory) |
| `PRICE_DATE_MISMATCH` | info | Specific dates where the sources disagree beyond tolerance |
| `VOLUME_DIVERGENCE` | info | Systematic volume disagreement (volumes are not cross-comparable) |

When both sources carry valid currencies and the two differ after normalisation, `CLOSE_DIVERGENCE` and `PRICE_DATE_MISMATCH` stand down and `CURRENCY_MISMATCH` reports the series difference once. For matched dividends, equal valid explicit currencies take precedence over series labels and amounts are compared with the usual tolerance; differing valid explicit currencies are not compared, and yield an info finding only when no series currency difference is known. Missing or invalid dividend labels keep the series-level fallback; missing events are still reported. No amount is converted or rescaled.

A dividend or split that only one source has counts only within the days the bars of both cover: from the later first bar to the earlier last bar, both included. Outside them the other source may just be shorter, so nothing is reported. If a source has no bars, or the two ranges do not overlap, every missing event is reported.

#### Evidence keys of the compare findings

Each compare finding's `evidence` holds only the keys listed for its rule. Dates are `YYYY-MM-DD` unless marked as the dataset's own text; `_pct` values are percentages (1.5 means 1.5%) rounded to 3 decimals. The Reasons column names the `reason` values a key comes with ("every" for all of the rule's reasons, "—" for a rule with no `reason` key).

| Key | Rule | Holds | Reasons |
|---|---|---|---|
| `symbol_a`, `symbol_b` | SYMBOL_MISMATCH | string: each dataset's `symbol`, as given | — |
| `shared_dates` | INSUFFICIENT_OVERLAP | integer: dates present in both sources | — |
| `min_shared_dates` | INSUFFICIENT_OVERLAP | integer: the `minSharedDates` parameter | — |
| `only_in_a`, `only_in_b` | INSUFFICIENT_OVERLAP | integer: dates present only in source A / only in B | — |
| `reason` | CURRENCY_MISMATCH | string: `currency_invalid_a`, `currency_invalid_b`, `currency_invalid_both`, `currency_missing_a`, `currency_missing_b`, `different_currency`, `sub_unit_pair`, `sub_unit_residual` or `sub_unit_label_conflict` | every |
| `currency_a`, `currency_b` | CURRENCY_MISMATCH | string or null: each dataset's `currency` label as given (not normalised), `invalid` for a label the schema rejects, null when there is none | every |
| `observed_ratio` | CURRENCY_MISMATCH | number or null: median close ratio A/B over shared dates with positive closes on both sides, 4 decimals; null below `minSharedDates` such dates or when the ratio is not a finite number | every except `different_currency` |
| `shared_dates` | CURRENCY_MISMATCH | integer: shared dates with positive closes on both sides behind `observed_ratio`; absent when the ratio was not measured | every except `different_currency` |
| `expected_factor` | CURRENCY_MISMATCH | number: the sub-unit pair's factor (100) | `sub_unit_pair`, `sub_unit_residual`, `sub_unit_label_conflict` |
| `median_residual_pct` | CURRENCY_MISMATCH | percentage: median close divergence left after dividing the sub-unit side by the factor | `sub_unit_residual` |
| `truncated_source`, `other_source` | SERIES_TAIL_TRUNCATED | string: the `source` that ends first / the one that goes on | — |
| `last_date` | SERIES_TAIL_TRUNCATED | date: last date of the truncated source | — |
| `missing_sessions` | SERIES_TAIL_TRUNCATED | integer: dates the other source has after `last_date` (always complete) | — |
| `missing_dates` | SERIES_TAIL_TRUNCATED | array of dates: the first `maxListedDates` of those dates | — |
| `median_divergence_pct` | CLOSE_DIVERGENCE | percentage: median of abs(close A − close B) / max(close A, close B) over shared dates | — |
| `shared_dates` | CLOSE_DIVERGENCE | integer: shared dates with positive closes on both sides behind the median | — |
| `worst_date` | CLOSE_DIVERGENCE | date: the shared date with the largest divergence (also `where.date`) | — |
| `worst_divergence_pct` | CLOSE_DIVERGENCE | percentage: the divergence on `worst_date` | — |
| `run_dates`, `run_start`, `run_end` | CLOSE_DIVERGENCE | integer, date, date: the longest run of dates apart by a steady ratio; only when the median alone does not fire | — |
| `reason` | DIVIDEND_MISMATCH | string: `missing_in_a`, `missing_in_b`, `amount_differs` or `currency_differs` | every |
| `exDate` | DIVIDEND_MISMATCH | the dividend's `exDate`, the dataset's own text (B's for `missing_in_a`, A's otherwise) | every |
| `exDate_b` | DIVIDEND_MISMATCH | B's `exDate` text, only when it differs from A's | `amount_differs`, `currency_differs` |
| `amount_a` | DIVIDEND_MISMATCH | number: the dividend `amount` in A, as given | `missing_in_b`, `amount_differs`, `currency_differs` |
| `amount_b` | DIVIDEND_MISMATCH | number: the dividend `amount` in B, as given | `missing_in_a`, `amount_differs`, `currency_differs` |
| `currency_a`, `currency_b` | DIVIDEND_MISMATCH | string: explicit dividend currency labels in A / B, as given | `currency_differs` |
| `reason` | SPLIT_MISMATCH | string: `missing_in_a`, `missing_in_b` or `ratio_differs` | every |
| `exDate` | SPLIT_MISMATCH | the split's `exDate`, the dataset's own text (B's for `missing_in_a`, A's otherwise) | every |
| `exDate_b` | SPLIT_MISMATCH | B's `exDate` text, only when it differs from A's | `ratio_differs` |
| `ratio_a` | SPLIT_MISMATCH | number: numerator / denominator in A (2 for 2:1), 4 decimals | `missing_in_b`, `ratio_differs` |
| `ratio_b` | SPLIT_MISMATCH | number: numerator / denominator in B, 4 decimals | `missing_in_a`, `ratio_differs` |
| `close_a`, `close_b` | PRICE_DATE_MISMATCH | number: the close in A / in B on `where.date`, as given | — |
| `divergence_pct` | PRICE_DATE_MISMATCH | percentage: abs(close A − close B) / max(close A, close B) on that date | — |
| `median_volume_ratio` | VOLUME_DIVERGENCE | number: median of max(volume) / min(volume) over shared dates, 3 decimals | — |
| `shared_dates` | VOLUME_DIVERGENCE | integer: shared dates with positive volumes on both sides behind the median | — |
| `worst_date` | VOLUME_DIVERGENCE | date: the shared date with the largest ratio (also `where.date`) | — |
| `worst_ratio` | VOLUME_DIVERGENCE | number: the ratio on `worst_date`, 3 decimals | — |

Findings carry `rule`, `severity` (critical/warning/info), `action` (block/flag/review,
always the severity's consequence: critical → block, warning → flag, info → review),
`dimension` (DAMA data quality dimension), a human-readable `explanation`, `evidence`, and
`references` to the incident or literature justifying the rule.

Corporate action arrays have no fixed length limit. The check report counts all
`DIV_DUPLICATED` pairs but retains one representative finding; comparison matches
actions one-to-one (same date first, else nearest) in n log n time. Direct
`DIV_DUPLICATED.check` calls still return every matching pair, so their output
and memory grow with the number of pairs. Other direct rules can also depend
on the number of nearby bars or actions; large datasets need caller-side
resource planning.

## When NOT to use it

- **It does not repair data.** `mdsc` flags, never rewrites — *flag, don't delete*. If you
  need automatic price repair (yfinance-style), do it downstream, on your own call.
- **It is not for realtime or tick data.** The unit of analysis is the daily bar plus
  corporate actions; intraday streams and tick-level feeds are out of scope.
- **It does not cover options or futures corporate actions.** The semantics are modeled
  for equities/ETFs; derivative chains, rolls and expiries are not checked.
- **It is not a substitute for paid point-in-time data.** It catches vendor defects, but
  survivorship-bias-free, restatement-aware datasets remain a paid-vendor feature.

## FAQ

**Why does Yahoo Finance show −50% crashes that never happened — and does `mdsc` catch them?**
Those are unadjusted splits: the vendor records the split but doesn't adjust historical
prices, so a 2:1 split looks like a −50% crash. `SPLIT_NOT_ADJUSTED` (critical) matches the
jump against plausible split ratios and cites the volume when it moved the other way. A drop the
size of a 3:2 is only a warning, because a real fall of a third looks the same. If the split is
registered in your file and the price still jumps, it is a warning, because correct raw prices look
the same; it stays critical when `adjustmentFactor` ignores the split, and is silent when the
factor carries it. The compare rule `SPLIT_MISMATCH` catches sources that disagree on the split itself.

**What is the `sanity_score`?**
A 0–100 quality score per dataset; the formula and the bands are in
[The sanity score](#the-sanity-score).

**Does `mdsc` fix my data?**
No — *flag, don't delete*. It detects, explains and scores anomalies, and recommends an
action (`block`/`flag`/`review`); the decision and any repair stay with you.

**Which data sources are supported?**
Any CSV/JSON you can map to the canonical schema (`mdsc check --file`), Yahoo Finance
keyless (`--provider yahoo`), and Alpha Vantage (a free key gives recent daily bars; dividends,
splits and full history need a premium key). New providers plug in
via the `Connector` contract.

**Can I gate CI on data quality?**
Yes: `mdsc check --provider yahoo --symbol AAPL --fail-on warning --min-score 80` exits 1
when the gate fails (exit codes: [Usage](#usage)) — drop it into any pipeline.

**How is this different from Great Expectations or Pandera?**
Those are generic, structure-first validators (nulls, ranges, schemas) you configure
yourself. `mdsc` is domain-first: it ships rules that understand market-data semantics —
splits, dividends, pence/pounds, ticker reuse — each with a causal explanation, evidence,
a literature or incident reference, and a tunable severity, plus multi-source comparison.

**Why not just write a few pandas checks?**
You can, and for one dataset you already know well that may be enough. The hard part is
knowing *which* checks: a 2:1 split looks like a −50% return, a pence/pounds switch like a
×100 jump, a frozen feed like a calm market. Each rule encodes one of those
failures and cites literature or a documented incident for it, and `mdsc` runs them all on any
CSV/JSON with one command (or one call from TypeScript), with the same score in CI.

## Roadmap

- [x] **Phases 0–4** — schema and ingestion, the single-source and compare rules, connectors,
      scoreboard, calibration, custom rules, CI gating, history and dashboards → **v1.0.0**
      (the detail of each release is in [CHANGELOG.md](CHANGELOG.md))
- [ ] **Phase 5+** (if traction) — user rule plugins, hosted API, more connectors, web app

## Provider scoreboard

The project audits itself against reality, publicly: [`scoreboard/`](https://github.com/pacocartones/market-data-sanity-checker/tree/main/scoreboard) holds
the latest audit of ~30 liquid symbols per provider (mean sanity score, worst
symbols, findings), reproducible by anyone with `pnpm scoreboard`. The weekly Monday
run is parked: the workflow runs only manually until the activation prerequisites in
[`docs/automation-scoreboard.md`](docs/automation-scoreboard.md) are met.
[`calibration/`](https://github.com/pacocartones/market-data-sanity-checker/tree/main/calibration) holds the latest 50-symbol calibration run — the corpus's honesty loop against real Yahoo data.
A second mode, `pnpm calibrate --two-source`, checks 24 of those symbols against Alpha Vantage too; its
output is not committed. How to run it and read both files: [`calibration/README.md`](https://github.com/pacocartones/market-data-sanity-checker/blob/main/calibration/README.md).

## Development

Setup, checks and the scripts are in [CONTRIBUTING.md](CONTRIBUTING.md#setup).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The short version: every rule needs a stable ID, a
severity, a documented real-world case or literature reference, and a fixture.

New to the project? Start with [your first rule](docs/tutorial-first-rule.md).

Thanks to everyone who has improved it: see [CONTRIBUTORS.md](CONTRIBUTORS.md). Looking for a place to start? The
[good first issues](https://github.com/pacocartones/market-data-sanity-checker/issues?q=is%3Aissue+is%3Aopen+no%3Aassignee+label%3A%22good+first+issue%22)
come with the files to touch and the check to run.

AI-assisted contributions are welcome under [AI_POLICY.md](AI_POLICY.md).

## Support

Questions and bug reports: [open an issue](https://github.com/pacocartones/market-data-sanity-checker/issues) (for a question or a documentation problem, use the [documentation or question form](https://github.com/pacocartones/market-data-sanity-checker/issues/new?template=docs.yml)).
Anything that can't go in a public issue: **admin@tweakeo.com**. Security reports follow [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)

