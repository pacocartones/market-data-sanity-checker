---
case: "Temporary multi-symbol loss of split adjustment in adjusted close"
source: "Yahoo via yfinance"
reported_by: "@bruce1095"
---

## What happened

From Friday 2021-12-10, adjusted close for the symbols the reporter named as Apple, Nvidia and Tesla (start date 2018-01-01) "no longer reflect the stock splits", and the charts showed a steep decline on each split date; a commenter added that "the price is no longer adjusted to splits, and split info is missing". The reporter later confirmed that "the adjusted price issue has been fixed as of 12.14.2021", so the report covers a temporary window, 2021-12-10 to 2021-12-14, and the issue was closed as not planned in October 2022.

## Evidence

[yfinance#906](https://github.com/ranaroussi/yfinance/issues/906)

## A checker should report

Read the precondition first: `SPLIT_NOT_ADJUSTED` looks for the jump in `close` (`src/rules/price/split-not-adjusted.ts`), and the Yahoo connector stores adjusted close as a ratio, `bar.adjustmentFactor = adjclose / close` (`src/connectors/yahoo.ts`), which the rule reads only once `close` jumps near a registered split. So the incident is visible to the rule only when the adjusted series was ingested as `close` — a file whose close column carries adjusted values, or a snapshot taken that way. With that satisfied and no split metadata on the series, the rule matches the one-session drop against common split ratios (`matchSplitRatio`), finds no registered split inside the window and blocks. When the split list is present but the prices were never adjusted, the finding is critical if `adjustmentFactor` does not carry the split and a warning if there is no factor (up to 1.14.0 the rule stayed silent). The report describes the first shape, split info missing along with the adjustment.

## The check does NOT establish

That the vendor's own fix reached the consumer: a database snapshot ingested during 2021-12-10 to 2021-12-14 keeps the broken split history after Yahoo corrects its side, and the rule says nothing about an adjusted close that broke while `close` stayed continuous. Re-fetching the window and running `mdsc compare` against an independent provider is what turns "no finding" into evidence.
