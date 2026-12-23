---
case: "Real demerger reported as a phantom price drop"
source: "Yahoo Finance via yfinance"
reported_by: "@sahilpurav"
---

## What happened

For RAYMOND.NS on 2025-05-14, the daily close went from 1564.30 to 551.20 and the reporter filed it as wrong data with no corporate action behind it. The same day they corrected the report: the fall was Raymond Ltd.'s real estate demerger, and 2025-05-14 was its ex-date. The price was right; what the reporter had not found was the demerger.

## Evidence

[yfinance#2519](https://github.com/ranaroussi/yfinance/issues/2519), and the reporter's [correction in the same issue](https://github.com/ranaroussi/yfinance/issues/2519#issuecomment-2915502351)

## A checker should report

A move to verify, not a defect. Today `mdsc check` is too strong here: when the file has no split or dividend for that date, `SPLIT_NOT_ADJUSTED` is critical, because −64.8% is within 5% of the −66.7% that a 3:1 split implies, and `RETURN_SPIKE` leaves split-shaped moves to it. This is a known false positive: a demerger can have the size of a split.

## The check does NOT establish

That the new price is wrong. A single source without the corporate action cannot tell a demerger from a split that was never adjusted; the issuer's or the exchange's notice can. Look for a split, a bonus issue or a demerger on that date before discarding the data.
