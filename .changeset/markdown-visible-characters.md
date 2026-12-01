---
"market-data-sanity-checker": patch
---

The Markdown report now shows control characters, line separators and direction overrides as text (for example `\x07`) and removes terminal escape sequences, as the terminal output already does; the Action's job summary leaves those characters out. Output for any other text does not change.
