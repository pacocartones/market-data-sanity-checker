---
title: Yahoo Finance shows a 50% drop that never happened
---

# Yahoo Finance shows a 50% drop that never happened

**Symptom.** Your daily prices halve overnight, or fall to a third or a quarter, and stay there. The
company had no bad news, and a chart from another source shows no crash.

**Cause.** Usually a stock split. After a 2-for-1 split each share is worth half, so a vendor halves all
the earlier prices to keep the series continuous. When the vendor does not do it, the split day looks like
a −50% crash. yfinance [documents this error](https://ranaroussi.github.io/yfinance/advanced/price_repair.html)
in Yahoo's data. A reverse split does the opposite: a jump up that never happened.

## See it in pandas

Put your ticker instead of `AAPL`:

```python
import yfinance as yf
df = yf.Ticker("AAPL").history(period="1y", auto_adjust=False)

change = df["Close"].pct_change()
print(change[(change < -0.3) | (change > 0.4)])
```

This prints the days that fell more than 30% or rose more than 40%, which catches splits of 3-for-2 and
larger; an empty result means there is no such day. Then look for a split on that date:
`yf.Ticker("AAPL").splits` lists the ones Yahoo knows about, and the company's own announcement settles it.

## See it with mdsc

[`mdsc`](https://github.com/pacocartones/market-data-sanity-checker) is a free command-line tool that
checks a price file. You need a [supported version of Node.js](https://github.com/pacocartones/market-data-sanity-checker#install); `npx`, which comes with it, downloads and runs `mdsc`.
To try it, save these synthetic numbers as `prices.csv`:

```text
Date,Open,High,Low,Close,Volume
2026-03-02,100.4,101.9,99.8,101.2,810000
2026-03-03,101.0,102.3,100.5,101.8,795000
2026-03-04,101.9,102.6,100.9,101.1,824000
2026-03-05,101.3,102.8,101.0,102.4,803000
2026-03-06,51.1,51.9,50.8,51.3,1630000
2026-03-09,51.4,51.8,50.9,51.6,1585000
2026-03-10,51.5,52.2,51.2,51.9,1604000
2026-03-11,51.8,52.3,51.4,51.7,1597000
2026-03-12,51.6,52.1,51.1,52.0,1612000
2026-03-13,52.1,52.7,51.7,52.4,1589000
```

```bash
npx market-data-sanity-checker check --file prices.csv --symbol DEMO --currency USD
```

```text
DEMO (csv) — sanity_score: 60/100
findings: 1 critical · 0 warning · 0 info
  CRITICAL SPLIT_NOT_ADJUSTED [2026-03-06] → block
           Price moved -49.9% in one session, matching an unadjusted 2:1 split, but no split is registered near this date. Hypothesis: the vendor recorded the split without adjusting historical prices. Supporting evidence: volume moved 2.0× in the opposite direction, as unadjusted feeds typically do.

mdsc: gate failed — 1 critical finding(s)
```

`block` means: don't use this data until you have checked it. If the file also has yfinance's `Stock Splits`
column with that split in it, the finding is only a warning, because some feeds record the split and leave
the prices unadjusted on purpose. The `df` above already has that column: `df.to_csv("prices.csv")`.

There are more ways to export your data in
[the recipes](https://github.com/pacocartones/market-data-sanity-checker/blob/main/docs/recipes.md#coming-from-python).

`mdsc` reports the jump and does not change your file. It cannot prove that it was a split: the fall of
RAYMOND.NS in May 2025 has the size of a 3-for-1 split and was a
[real demerger](https://github.com/pacocartones/market-data-sanity-checker/blob/main/incidents/phantom-price-drop-without-corporate-action.md).

## When you don't need mdsc

- You check one or two tickers by hand: the pandas lines above are enough.
- You only use Yahoo and want the prices fixed: add `repair=True` to the
  `history()` call above. It needs `pip install "yfinance[repair]"`; the yfinance page linked above describes it.
- Your provider sends prices without split adjustment on purpose: the jump is correct. Divide the earlier
  prices by the split ratio (2 for a 2-for-1) before you compute returns.

See also: [yfinance close price does not match Yahoo](yfinance-close-does-not-match-yahoo.md) ·
[A trading day is missing from yfinance](yfinance-missing-trading-day.md)
