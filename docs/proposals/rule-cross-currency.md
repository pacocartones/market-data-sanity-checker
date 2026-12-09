# Proposal: a compare rule for currency and sub-unit disagreements

Status: **accepted and implemented** (maintainer decision of 2026-11-29; the rule shipped in
pacocartones/market-data-sanity-checker#329). The decisions on the open questions at the end:
`different_currency` is a `warning`, not `critical`; the vendor spellings `GBp` and `ZAc` are
normalised only inside the rule, with no schema or connector change; and the tests are synthetic,
with no pair-golden harness. The real-case fixture that [the rule contract](../../CONTRIBUTING.md#the-rule-contract)
asks for is deferred until the Alpha Vantage terms are checked. The rest of this file is kept as
the written justification.

Later change to Q2: the Yahoo connector now stores the schema form (`GBp` → GBX, `ZAc` → ZAC)
when it builds the dataset, so `mdsc check --provider yahoo` no longer ends in `SCHEMA_INVALID` on
those symbols. The table of spellings is in [`src/schema/vendor-currency.ts`](../../src/schema/vendor-currency.ts),
the compare rules still normalise a hand-built `GBp`, and the schema and user files are unchanged.
The line citations below are to the base commit and describe the code before that change.

Later change to the one-absent case: when one side has no currency and the median close gap over at least `minSharedDates` shared dates is within `residualTolerance`, the rule now reports nothing, so the "One present, one absent" row of *What fires it* and the proposed golden whose `observed_ratio` is about 1.0 (*Proposed real-case fixture*) are out of date; both are kept as written.

Base: `origin/main` at `f3836c8` (2026-11-29). File and line citations are to that commit. Web
sources were opened on **2026-11-29 (UTC)**.

As in [v2.0.md](v2.0.md), **facts** (what the code does, measured) are kept apart from
**recommendations**.

## Summary

| Item | Proposal |
|---|---|
| Id | `CURRENCY_MISMATCH` (new id; the 2026-11-29 "38 ids are final" decision covers existing ids only) |
| Kind | Compare rule (multi-source), dimension `consistency` |
| Severity | `warning` by default; `info` when one side has no usable currency, when a known sub-unit pair shares no date, or when the labels are a known sub-unit pair, the close ratio is within `scaleTolerance` of the factor and the median gap after rescaling is within `residualTolerance` |
| Fires on | both currencies present and different; one present and one absent; known sub-unit pairs (GBX/GBP, ZAC/ZAR, ILA/ILS, factor 100) |
| `defaultParams` | `scaleTolerance: 0.2`, `minSharedDates: 5`, `residualTolerance: 0.005` |
| Overlap | `CLOSE_DIVERGENCE`, `PRICE_DATE_MISMATCH` and the amount branch of `DIVIDEND_MISMATCH` stand down when both currencies are present and differ |
| References | GnuCash user list: NWG.L 480.5 from Alpha Vantage vs 4.803 from Yahoo, plus the Finance::Quote maintainer's explanation; Twelve Data documentation for the factors |
| Real-case fixture | NWG.L, Yahoo chart API (labelled `GBp`) vs Alpha Vantage `TIME_SERIES_DAILY` (no currency) |
| Version | **minor** (new rule) |
| Recommendation | **Add**, with the conditions in [Recommendation](#recommendation) |

## 1. The problem

### Facts: what the compare corpus reads

- The compare engine runs only the 8 compare rules in
  [`src/compare/registry.ts`](../../src/compare/registry.ts) (lines 12-21): `SYMBOL_MISMATCH`,
  `INSUFFICIENT_OVERLAP`, `SERIES_TAIL_TRUNCATED`, `CLOSE_DIVERGENCE`, `PRICE_DATE_MISMATCH`,
  `DIVIDEND_MISMATCH`, `SPLIT_MISMATCH`, `VOLUME_DIVERGENCE`. `compareDatasets`
  ([`src/compare/comparator.ts`](../../src/compare/comparator.ts), line 30) calls only
  `runCompareRules`, so the single-source currency rules (`CURRENCY_SUSPECT`,
  `CURRENCY_SCALE_SUSPECT`, `DIVIDEND_FX_MISMATCH`) do not run in `mdsc compare`.
- None of the 8 compare rules reads `a.currency` or `b.currency`
  (`grep -rn currency src/compare/` finds the word only in comments and explanation text:
  [`close-divergence.ts`](../../src/compare/rules/close-divergence.ts) lines 12 and 61, and
  [`dividend-mismatch.ts`](../../src/compare/rules/dividend-mismatch.ts) line 74).
- `CLOSE_DIVERGENCE` fires when the **median** per-date close divergence across at least 10 shared
  dates is above 0.5%; `PRICE_DATE_MISMATCH` (info) fires per date above 2% with at least 5 shared
  dates. Divergence is `|a − b| / max(a, b)`, so a 100× gap reads as 99%.
- The schema accepts any three uppercase letters as a currency
  ([`src/schema/market-data.ts`](../../src/schema/market-data.ts), lines 12-15). `GBX` is valid;
  the mixed-case vendor spellings `GBp` and `ZAc` are rejected. In `compare --files`, both files are
  parsed with that schema (`src/cli.ts`, lines 477-488), and `--currency` sets **one** currency for
  both files (`src/cli.ts`, line 476), so two different currencies can only come from JSON files.
  Since 1.10, `--currency a,b` labels each file.
  In `compare --providers`, the datasets are **not** parsed with the schema (`src/cli.ts`,
  lines 492-494): the Yahoo connector copies `meta.currency` verbatim (`src/connectors/yahoo.ts`,
  line 174), so a London symbol arrives as `GBp`, and the Alpha Vantage connector sets no currency
  at all (`src/connectors/alphavantage.ts`, lines 35-37).

### Facts: measured on the CLI

Four synthetic JSON datasets, same symbol (`GSK.L`), 15 weekday sessions from 2026-10-01, closes
between 1450 and 1494 with `open = high = low = close`, volume 1,000,000. `gbx` carries the same
numbers as `usd`; `gbp` carries them divided by 100. Built `dist/cli.js` at `f3836c8`, Node 22,
`mdsc compare --files <a>,<b>` with the default table format:

**USD vs GBX, identical numbers** (the labels say the two series are in different currencies):

```text
GSK.L — feed-a vs feed-b — consistency_score: 100/100
compared dates: 15 · only in feed-a: 0 · only in feed-b: 0
findings: 0 critical · 0 warning · 0 info
  No findings. Both sources agree within tolerance across 15 shared dates.
```

Exit code 0. A USD series and a pence series that "agree" to the cent are reported as perfectly
consistent; the currency labels are never compared.

**GBX vs GBP, 100× scale difference** (the labels and the numbers are mutually consistent; the
feeds are the same prices in two units):

```text
GSK.L — feed-b vs feed-c — consistency_score: 80/100
compared dates: 15 · only in feed-b: 0 · only in feed-c: 0
findings: 0 critical · 1 warning · 1 info
  WARNING  CLOSE_DIVERGENCE [2026-10-05] → flag
           feed-b and feed-c disagree on GSK.L closes by a median of 99.00% across 15 shared dates (worst: 99.00% on 2026-10-05). Systematic divergence usually means different adjustment policies, different venues, or a currency/scale mismatch — reconcile before mixing the feeds in one pipeline.
  INFO     PRICE_DATE_MISMATCH ×15 [2026-10-01] → review
           feed-b and feed-c disagree on the GSK.L close on 2026-10-01: 1450 vs 14.5 (99.00% apart). An isolated per-date gap this size — while the feeds agree elsewhere — is typically a bad print from one of the two, a failure mode Kibot documents when comparing vendors. Verify that session against a third source before trusting either close.
```

Exit code 0. The only hint is the generic "or a currency/scale mismatch" in a list of three
causes; nothing says that the labels already explain the gap exactly, and `PRICE_DATE_MISMATCH`
calls a gap on **every** shared date "isolated".

Two more pairs, same data:

| Pair | Result |
|---|---|
| GBX vs no currency, identical numbers | 100/100, no findings, exit 0 |
| GBX vs GBP, identical numbers (one label is wrong: the mislabel case in reference R3) | 100/100, no findings, exit 0 |
| `ZAc` (vendor spelling) vs GBP | exit 2: `"currency": currency must be a 3-letter uppercase code (e.g. USD, EUR, GBX)` |

So, today, every currency disagreement between two sources is invisible unless the numbers also
disagree, and when they do it is reported as a price problem, not a unit problem.

## 2. The proposed rule

### Id, kind and severity

- **Id:** `CURRENCY_MISMATCH`. The compare corpus names pair-level disagreements `<THING>_MISMATCH`
  (`SYMBOL_MISMATCH`, `DIVIDEND_MISMATCH`, `SPLIT_MISMATCH`, `PRICE_DATE_MISMATCH`); the id is not
  used anywhere in the repository today (`grep -rn CURRENCY_MISMATCH` finds nothing), and it does not
  clash with the single-source `CURRENCY_SUSPECT`, `CURRENCY_SCALE_SUSPECT` or `DIVIDEND_FX_MISMATCH`.
- **Dimension:** `consistency`, like the other compare rules that judge agreement.
- **Default severity: `warning`** (flag). Not `critical`: unlike `SYMBOL_MISMATCH`, a currency
  disagreement can be a labelling slip on otherwise correct data (reference R3: Yahoo labelling a
  pence series GBP), so the comparison is suspect, not proven meaningless. The contract asks for the
  lower severity when in doubt.
- **Deliberate downgrades to `info`** (each explained in a code comment, as `CURRENCY_SUSPECT` does):
  - one side has no currency: a completeness gap, the same reasoning as `CURRENCY_SUSPECT`'s
    `currency_missing` case;
  - a known sub-unit pair whose observed close ratio matches the factor and whose median gap after
    rescaling is within `residualTolerance`: the finding says how to rescale;
  - a known sub-unit pair whose two series share no date: `INSUFFICIENT_OVERLAP` already reports it
    (critical), and nothing suggests a wrong label;
  - a label the schema rejects (`info`, `currency_invalid_a` / `currency_invalid_b` /
    `currency_invalid_both`): it counts as no usable currency, so nothing proves the units differ.

### What fires it

Currencies are compared after normalising vendor spellings, so that `--providers` datasets (which
skip the schema) behave like files: `GBp` → `GBX`, `ZAc` → `ZAC`. Then, with `ca = a.currency`,
`cb = b.currency`:

| Case | Condition | Severity | `reason` |
|---|---|---|---|
| Neither present | both undefined | no finding (`CURRENCY_SUSPECT` covers this per dataset in `check`) | — |
| One present, one absent | exactly one undefined | `info` | `currency_missing_a` / `currency_missing_b` |
| Invalid label | a non-empty label the schema rejects after mapping `GBp`/`ZAc`, on one side or both | `info` | `currency_invalid_a` / `currency_invalid_b` / `currency_invalid_both` |
| Same | `ca === cb` | no finding | — |
| Known sub-unit pair, scaled as labelled | pair in the table below, and the median close ratio (sub-unit side ÷ (major-unit side × factor)) is within `scaleTolerance` of 1, so `scaleTolerance: 0.2` means 80× to 120×, and the median gap after rescaling is within `residualTolerance` | `info` | `sub_unit_pair` |
| Known sub-unit pair, gap left after rescaling | ratio within `scaleTolerance`, but the median over the same shared dates of `abs(s − m) / max(s, m)` (sub-unit close ÷ factor against major-unit close, `CLOSE_DIVERGENCE`'s formula) is above `residualTolerance` | `warning` | `sub_unit_residual` |
| Known sub-unit pair, **not** scaled as labelled | pair in the table, ratio outside tolerance (for example ≈ 1: one label is wrong; or ≈ 100 the wrong way) | `warning` | `sub_unit_label_conflict` |
| Known sub-unit pair, ratio not measurable | fewer than `minSharedDates` shared dates with positive closes on both sides (`info` when the series share no date) | `warning` | `sub_unit_pair` (ratio `null`) |
| Different currencies | any other `ca !== cb` | `warning` | `different_currency` |

Known sub-unit pairs (factor 100 in every case, from reference R5):

| Sub-unit code (schema form / vendor form) | Major unit | Factor |
|---|---|---|
| `GBX` / `GBp` (pence) | `GBP` | 100 |
| `ZAC` / `ZAc` (South African cents) | `ZAR` | 100 |
| `ILA` (agorot) | `ILS` | 100 |

`ZAC` is not an ISO 4217 code and the schema today rejects `ZAc`; see
[Open questions](#open-questions) (Q2). One occurrence per comparison: the defect belongs to the
pair, not to a date, so the finding has no `where.date`.

### Evidence

| Field | Type | Always | Meaning |
|---|---|---|---|
| `reason` | string | yes | one of the reasons above, or `currency_invalid_a` / `currency_invalid_b` / `currency_invalid_both` (`info`) when a label fails the schema |
| `currency_a`, `currency_b` | string or `null` | yes | as found in the datasets, before normalisation; `invalid` for a label the schema rejects |
| `expected_factor` | number | sub-unit cases | 100 |
| `observed_ratio` | number or `null` | sub-unit, one-absent and invalid-label cases | median over shared dates with finite positive closes on both sides of `close_a / close_b`, 4 decimals |
| `shared_dates` | number | when a ratio was computed | dates used for the median |
| `median_residual_pct` | number | `sub_unit_residual` | median gap after rescaling, in percent, 3 decimals |

Keys are snake_case, like every compare rule's evidence (`median_divergence_pct`, `symbol_a`).
The explanation names both labels, the measured ratio and the next step (for example, abridged: "feed-b
labels GSK.L in GBX and feed-c in GBP; the closes differ by 100.00×, consistent with the GBX/GBP factor
within scaleTolerance 0.2. Divide feed-b by 100 before comparing: after rescaling, the median gap between the
closes is within residualTolerance 0.005; single dates are not compared").

### `defaultParams`

- `scaleTolerance: 0.2` — the tolerance `CURRENCY_SCALE_SUSPECT` already uses around 100× for the
  same pence/pounds defect ([`currency-scale-suspect.ts`](../../src/rules/price/currency-scale-suspect.ts),
  line 28), so the two rules agree on what "about 100×" means. Here it bounds `observed_ratio`
  against the factor's prediction (0.8 to 1.2 after rescaling).
- `minSharedDates: 5` — the minimum `INSUFFICIENT_OVERLAP` and `PRICE_DATE_MISMATCH` already use.
  Below it the labels are still reported; only the ratio is `null`.

- `residualTolerance: 0.005` — `CLOSE_DIVERGENCE`'s `medianTolerancePct` and its Kibot reference,
  applied to the gap left after rescaling, because that rule stands down on the pair.

No new magic number is introduced.

### How it avoids reporting the same defect twice

**Within `mdsc compare`.** Today a GBX/GBP pair yields `CLOSE_DIVERGENCE` + `PRICE_DATE_MISMATCH ×N`
for what is one unit difference. Proposed:

- `CLOSE_DIVERGENCE`, `PRICE_DATE_MISMATCH` and the `amount_differs` branch of `DIVIDEND_MISMATCH`
  return no findings when **both** currencies are present and differ (after normalisation).
  `CURRENCY_MISMATCH` owns that pair. A shared helper (for example `currenciesDiffer(a, b)` in
  `src/compare/`) keeps the three rules consistent. The repository already uses this pattern:
  `SERIES_TAIL_TRUNCATED` returns nothing on zero overlap because `INSUFFICIENT_OVERLAP` owns it
  ([`series-tail-truncated.ts`](../../src/compare/rules/series-tail-truncated.ts), line 42).
- When one side has **no** currency, the price rules still run as today: nothing proves the units
  differ, and the 100× gap is exactly what `CLOSE_DIVERGENCE` should surface (the NWG.L case,
  reference R1). `CURRENCY_MISMATCH` adds an `info` with the observed ratio, so the reader sees
  "ratio 100.0, one side unlabelled" next to the divergence.
- Unchanged: `SPLIT_MISMATCH` (ratios are unit-free), `VOLUME_DIVERGENCE` (volumes are unit-free),
  missing-dividend branches of `DIVIDEND_MISMATCH` (presence is unit-free), and the guards
  `SYMBOL_MISMATCH`, `INSUFFICIENT_OVERLAP`, `SERIES_TAIL_TRUNCATED`.

An alternative is to rescale one side by the factor and let the price rules compare the rescaled
closes. It is not recommended: it rewrites data inside the engine, which goes against "flag, don't
delete", and it would hide a wrong label (reason `sub_unit_label_conflict`).

**Against the single-source rules.** They never run in the same report (see section 1), and they
judge a different defect:

- `CURRENCY_SCALE_SUSPECT` finds a ~100× level shift **inside one series** (blocks in different
  units, EZJ.L and AET.L fixtures). `CURRENCY_MISMATCH` compares the **labels** of two series and
  one pair-wide ratio. A series that flips scale mid-way gives no stable median ratio; that case
  stays with `CURRENCY_SCALE_SUSPECT` in `check` and with `PRICE_DATE_MISMATCH` in `compare`.
- `CURRENCY_SUSPECT` judges one label against one series' magnitude (a `.L` series labelled GBP with
  pence-sized prices). `CURRENCY_MISMATCH` needs no magnitude threshold: the second source is the
  evidence.
- `DIVIDEND_FX_MISMATCH` compares a dividend's currency with its own series; not related.

## 3. The rule contract

### References for the defect class

Each source below was opened in this session on 2026-11-29 (UTC) with `curl` (HTTP 200, plain
HTML; nothing needed JavaScript or a browser). Quotes are exact; line breaks of the mailing-list
archive are joined with spaces.

- **R1. Two feeds disagree by 100× on the same London symbol.** GnuCash user list, Adrian Holbrook,
  "Re: [GNC] Problems getting prices from Yahoo as JSON", 4 March 2025.
  <https://lists.gnucash.org/pipermail/gnucash-user/2025-March/115793.html>
  > "When I checked this morning NXR was returning the correct price (I do not understand what has
  > changed) but with NWG I realised that I was retrieving the price from Alphavantage not Yahoo and
  > that was showing 480.5. When I changed the source to Yahoo as JSON it worked correctly and shows
  > 4.803."

  NWG.L at 480.5 from one feed and 4.803 from the other: the same price in pence and in pounds.
- **R2. Why: one feed carries no currency.** Reply from Bruce Schuck (Finance::Quote maintainer),
  same thread, 4 March 2025.
  <https://lists.gnucash.org/pipermail/gnucash-user/2025-March/115797.html>
  > "It's a known issue with AlphaVantage, noted in the Caveat section of the
  > Finance::Quote::AlphaVantage(3) man page. The AV API does not return the currency, so all ".L"
  > symbols are assumed to be GBP."

  And, earlier, "[GNC] Finance::Quote - AlphaVantage Trade Currencies", 16 July 2023,
  <https://lists.gnucash.org/pipermail/gnucash-user/2023-July/107866.html>:
  > "So stocks like GBP.L and GBPG.L get mapped to GBP. The problem is that GBP.L (Global Petroleum
  > Limited) is traded in GBX (aka GBp) and GBPG.L (Goldman Sachs Access UK Gilts 1-10) is traded in
  > GBP. But the AV module as written cannot differentiate since the currency used is not part of
  > the data. Stocks from South Africa have a similar issue."

  This is the one-present-one-absent case, and the reason the price rules must keep running then.
- **R3. A feed's label is wrong while its numbers are pence.** GnuCash user list, Adrian Holbrook,
  "[GNC] Finance::Quote sometimes returns stock prices in pence", 2 March 2025.
  <https://lists.gnucash.org/pipermail/gnucash-user/2025-March/115763.html>
  > "Looking at the file it appears that the division by 100 is applied if the stock currency is
  > identified as GBp or GBX and then the currency is changed to GBP as well. So I assume that the
  > currency on Yahoo is incorrectly identified as GBP for the two stocks above."

  This is the `sub_unit_label_conflict` case (labels GBX vs GBP, ratio ≈ 1).
- **R4. Supporting: one provider mixing GBP and GBX prices.** Portfolio Performance forum, "Quote
  data from the built-in provider for GBX security sometimes contains prices in GBP", first post
  14 January 2026.
  <https://forum.portfolio-performance.info/t/quote-data-from-the-built-in-provider-for-gbx-security-sometimes-contains-prices-in-gbp/38633>
  > "It looks like the data provided has a mix of GBP and GBX prices."

  Within one feed, so it supports `CURRENCY_SCALE_SUSPECT` more than this rule; listed for context,
  not proposed as a `references` entry.
- **R5. The sub-unit factors.** Twelve Data Support, "Why are some securities quoted in smaller
  currency units?", modified 2025-09-23.
  <https://support.twelvedata.com/en/articles/12383853-why-are-some-securities-quoted-in-smaller-currency-units>
  > "1 GBP = 100 GBp." · "1 ZAR = 100 ZAc." · "1 ILS = 100 ILA." · "To avoid confusion, the Twelve
  > Data API always specifies the currency in the currency field."

  Documentation, not an incident: it justifies the factor table (no magic number) and shows the
  vendor spellings `GBp` and `ZAc`.

**Assessment.** R1 meets the contract as the incident reference: a public page, two named feeds,
one symbol, both numbers. R2 explains it from the maintainer of the client that consumed both feeds.
Proposed `references` for the rule: R1, R2 (115797) and R5. There is no public reference found for
ZAR/ZAc or ILS/ILA **between two feeds**; R2 says only "Stocks from South Africa have a similar
issue". Those two pairs rest on R5's factors and on the same mechanism, not on an incident.

### Proposed real-case fixture

**NWG.L (NatWest Group, LSE), two sources, about 20 daily sessions in one window.**

- **Side A, Yahoo chart API** (keyless, the source the repository's existing London fixtures come
  from, such as `ezj-l-gbx-to-gbp-switch.json`):
  `https://query1.finance.yahoo.com/v8/finance/chart/NWG.L?range=1mo&interval=1d`. Checked in this
  session on 2026-11-29: HTTP 200, `meta.currency` = `GBp`, `meta.exchangeName` = `LSE`,
  `regularMarketPrice` = 600.0 (pence). The `mdsc` Yahoo connector would store `currency: "GBp"`.
- **Side B, Alpha Vantage `TIME_SERIES_DAILY`** for `NWG.LON` with a free API key (the connector
  the repository already ships). Per R2, the payload has no currency; the connector leaves
  `currency` undefined. **Not fetched in this session** (no key here); the person who builds the
  fixture records the request date and the exact query.
- **Why it is real.** It is the symbol and the feed pair of R1, fetched through the repository's own
  connectors, so it reproduces what `mdsc compare --providers yahoo,alpha-vantage` sees. Expected
  golden: `CURRENCY_MISMATCH` `info`, `reason: currency_missing_b`, `observed_ratio` ≈ 1.0 (both raw
  feeds are in pence; the 100× gap in R1 came from Finance::Quote dividing the Yahoo side). The
  fixture therefore proves the "unlabelled side" path on real data, and pins that no price rule fires.
- **Obtaining it legally.** Store only the rows needed (symbol, date, OHLCV, the currency field
  as returned), as the existing Yahoo fixtures do. Alpha Vantage's terms of service must be read by
  the maintainer before a 20-row excerpt of its output is committed; if they do not allow it, use a
  second keyless source that also omits currency for London symbols, or keep only the Yahoo side
  real and say so in `docs/fixtures.md`.
- **What stays synthetic.** The GBX-vs-GBP 100× path and the label-conflict path have no public
  two-series capture (R1 gives two numbers, R3 gives no numbers). Those paths would be covered by
  unit tests built from the R1 numbers (480.5 / 4.803) and labelled synthetic, not by a golden.
- **Two practical constraints** the fixture pull request must handle: the two symbols differ
  (`NWG.L` vs `NWG.LON`, which `SYMBOL_MISMATCH` would block, so the fixture records one symbol and
  says so), and the schema rejects `GBp`, so a file fixture must carry `GBX` unless Q2 is settled
  first.

## 4. Cost

Files a follow-up "add the rule" pull request would touch:

| File | Change |
|---|---|
| `src/compare/rules/currency-mismatch.ts` | new rule |
| `src/compare/registry.ts` | register it; proposed position right after `INSUFFICIENT_OVERLAP` (guards first) |
| `src/compare/rules/close-divergence.ts`, `price-date-mismatch.ts`, `dividend-mismatch.ts` + a small helper | stand down when both currencies are present and differ |
| `tests/compare/currency-mismatch.test.ts` | new: every row of the "What fires it" table, normalisation of `GBp`/`ZAc`, and the stand-down of the three price rules |
| `tests/property/compare.property.test.ts` | the existing per-rule totality loop picks it up; check it still passes |
| `tests/rule-references.test.ts` | count 38 → 39 (line 15) |
| `tests/readme-catalog.test.ts` | follows the registry; passes once the README row is added |
| `README.md` | catalog row under "Compare (multi-source, 8)" → 9, and "38 rules" → 39 (lines 17, 342, 462, 469) |
| `llms.txt`, `docs/assets/trust-layer-flow.svg` | "38 rules" → 39 |
| `tests/fixtures/compare/…` + golden | the NWG.L pair. `tests/golden.test.ts` today reads only top-level `tests/fixtures/*.json` as **single** datasets through `checkMarketData`, so a pair fixture needs a subdirectory and a small compare-golden loop (new code, the larger part of the cost) |
| `docs/fixtures.md` | document the fixture |
| `.changeset/*.md` | `minor` |

Proposed README row:

```markdown
| `CURRENCY_MISMATCH` | warning / info | The two sources carry different currencies, or one has none; GBX/GBP, ZAC/ZAR and ILA/ILS recognised with their ×100 factor (info when the closes match the factor, or one side is unlabelled) |
```

**Version.** A new rule users can see in `compare` output is a **minor** under
[RELEASING.md](../../RELEASING.md), rule 1 (it adds something without breaking what users already
use). The stand-down changes existing output only for pairs with two different currency labels:
some `CLOSE_DIVERGENCE` / `PRICE_DATE_MISMATCH` findings are replaced by one `CURRENCY_MISMATCH`.
The `consistency_score` of those pairs changes. That fits the same minor, and the changeset should
say it. The two-source calibration (Yahoo vs Alpha Vantage) is not affected by the stand-down,
because Alpha Vantage never sets a currency; it would gain one `info` per pair where Yahoo has one.

## Recommendation

**Add the rule**, with these conditions:

1. The incident reference is R1 (with R2), which shows two feeds disagreeing 100× on one symbol
   because one carries no currency. The contract is met for GBX/GBP; ZAC/ZAR and ILA/ILS rest on
   R5's documented factors and are flagged as such in the rule's comment.
2. The real-case fixture is the NWG.L Yahoo / Alpha Vantage pair, subject to the maintainer
   checking Alpha Vantage's terms for a committed excerpt; the 100× and label-conflict paths are
   covered by labelled synthetic unit tests.
3. The stand-down of the three price rules ships in the same pull request, so the GBX/GBP case
   reports one finding, not 1 + 1 + N.

If the maintainer prefers not to change existing rules, the rule alone still closes the USD/GBX
blind spot (100/100 today), but the GBX/GBP pair would then report the same defect three times.

## Open questions

- **Q1.** Severity for `different_currency`: `warning` (proposed) or `critical`, like
  `SYMBOL_MISMATCH`?
- **Q2.** Vendor spellings: should the schema (or the connectors) normalise `GBp` → `GBX` and
  `ZAc` → `ZAC`? Today the Yahoo connector stores `GBp` (`yahoo.ts`, line 174), which `check`
  rejects as `SCHEMA_INVALID` and `compare --providers` passes through unvalidated. The rule
  proposed here normalises for its own comparison either way; the schema question is separate and
  is noted in [the Yahoo pence incident](../../incidents/yahoo-pence-quoted-london-bars-absorb-1-100th-of-each-dividend.md).
- **Q3.** Is the compare-golden harness (pair fixtures) worth building for one rule, or should the
  first pair fixture be pinned by a dedicated test instead of a golden?
