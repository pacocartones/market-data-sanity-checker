---
title: yfinance close price does not match Yahoo
---

# yfinance close price does not match Yahoo

**Symptom.** The `Close` you get from yfinance is a little lower than the "Close" on Yahoo's website. The
days since the last dividend match, and the difference grows as you go back in time.

**Cause.** Dividends, not bad data. `yf.download()` and `Ticker.history()` use `auto_adjust=True` by default,
which puts Yahoo's "Adj Close" in the `Close` column and drops the original
([source](https://github.com/ranaroussi/yfinance/blob/76a51077463d0d493fd11c6dfb5790d26c01f5c3/yfinance/utils.py#L510-L527)).
Yahoo [lowers the adjusted close](https://help.yahoo.com/kb/SLN28256.html) of every day before a dividend, so
each new dividend changes the past prices again. In `yf.download()` this has been the default
[since version 0.2.51](https://github.com/pacocartones/market-data-sanity-checker/blob/main/incidents/adjustment-default-changes-across-client-versions.md).
Results saved from `yf.download()` in an older version, with its default settings, show Yahoo's "Close"
instead.

## See it in pandas

```python
import yfinance as yf
df = yf.download("AAPL", period="1y", auto_adjust=False, multi_level_index=False)
print(df[["Close", "Adj Close"]])
```

`Close` is now Yahoo's "Close", and `Adj Close` is the number you were getting before.
`multi_level_index=False` only keeps the column names simple. `Ticker.history()` takes `auto_adjust=False` too.

## Which one to use

- **Returns and backtests:** the adjusted price, so a dividend does not look like a loss.
- **Matching the website, or comparing with another source:** `auto_adjust=False`, and compare `Close`
  with `Close`.
- **Saved files:** note which one you saved, and don't append new adjusted prices to an old adjusted file.
  A dividend paid in between leaves the two parts on different scales.

## Do you need mdsc for this?

No. This page belongs to [`mdsc`](https://github.com/pacocartones/market-data-sanity-checker), a
free tool that looks for errors in CSV and JSON price files. Adjusted prices are not an error, and
`mdsc check` does not report them.

If your problem is not a dividend, see
[Yahoo Finance shows a 50% drop that never happened](yfinance-50-percent-drop.md) or
[A trading day is missing from yfinance](yfinance-missing-trading-day.md).
