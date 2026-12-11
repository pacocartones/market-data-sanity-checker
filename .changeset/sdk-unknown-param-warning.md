---
"market-data-sanity-checker": minor
---

A rule override passed to the SDK (`CheckerConfig` or `CompareConfig`) that names a param the rule does not have now emits a Node.js warning (code `MDSC_UNKNOWN_PARAM`), once per rule and param, instead of being ignored silently. Nothing else changes: the key is still ignored and the default used. From 2.0 such a key is rejected, as a config file already does.
