---
"market-data-sanity-checker": minor
---

`checkMarketData` and `compareDatasets` now warn about a rule id they do not have, such as a misspelled one, with a Node.js warning (code `MDSC_UNKNOWN_RULE`), once per function and id. Until now the override was ignored and nothing said so. It is still ignored and the report does not change; 2.0 will reject it, as a config file already does. If you pass the same `rules` object to both functions, split it: each function has its own rules, like `rules` and `compareRules` in a config file.
