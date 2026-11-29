---
"market-data-sanity-checker": patch
---

`mdsc check --currency GBX,GBP` still exits `2` before reading the file, and its message now also says that check reads one file and takes one code, and that one code per file is for `mdsc compare --files`. Any value with a comma gets that hint; any other invalid code gives the same message as before.
