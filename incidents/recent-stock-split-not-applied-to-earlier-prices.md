---
case: "Recent stock split not applied to earlier historical prices"
source: "Yahoo via yfinance"
reported_by: "@ValueRaider"
---

## What happened

For London symbol CNE.L around May 2023, the reporter noted the company "had a stock split recently" (without citing a specific ratio or date in the issue), but earlier historical prices remained unadjusted on Yahoo (except for May 9), leaving an unadjusted price cliff in the series.

## Evidence

[yfinance#1531](https://github.com/ranaroussi/yfinance/issues/1531)

## A checker should report

`SPLIT_NOT_ADJUSTED` (`src/rules/price/split-not-adjusted.ts`), if the jump is the size of the split; the report gives no ratio, so that part is not confirmed for CNE.L. With the split in `data.splits` within `splitWindowDays` (3 days) of the jump, which is likely on Yahoo connector data because the connector fills it from the chart events, the rule compares the jump with the registered ratio. If `adjustmentFactor` is present and does not carry the split, the finding is critical. Without `adjustmentFactor` (a CSV, for example) it is a warning, because a correct raw series looks the same. With no split registered it is critical when the jump matches a common ratio, except 3:2, which is a warning. Up to 1.14.0 a registered split silenced the rule. `mdsc compare` against an adjusted source also shows the unadjusted dates.

## The check does NOT establish

Which of the two it is when there is no `adjustmentFactor`: a vendor that recorded the split without applying it, or raw prices that were meant to be raw. Nor does it cover a split smaller than 5:4, whose jump is the size of an ordinary market move.
