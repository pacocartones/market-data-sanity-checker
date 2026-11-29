---
"market-data-sanity-checker": patch
---

`SYMBOL_MAPPING_SUSPECT` no longer reports a valid lower-case ISIN (for example `us0378331005`) as an invalid checksum and a country mismatch. Lower-case ISINs are now upper-cased before the checksum and country checks; findings still show the ISIN as given.
