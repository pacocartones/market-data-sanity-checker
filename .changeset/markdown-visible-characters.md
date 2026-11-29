---
"market-data-sanity-checker": patch
---

The Markdown report now shows characters that do not print as visible text (control characters, escape sequences, line separators and direction overrides) as text, for example `\x1B`, as the terminal output already does, and the Action's job summary leaves them out. Output for any other text does not change.
