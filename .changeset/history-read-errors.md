---
"market-data-sanity-checker": patch
---

`mdsc history` now shows the error and exits 2 when the history file exists but cannot be read, for example without permission. It said "No audit history" and exited 0. A missing file or directory still exits 0. In the SDK, `readHistory` rejects with that error instead of returning an empty list. Code that calls it should handle the rejection.
