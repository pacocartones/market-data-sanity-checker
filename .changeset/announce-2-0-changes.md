---
"market-data-sanity-checker": minor
---

Announces the changes planned for 2.0 (around April 2027), so you can prepare before they happen. The notices change nothing else: for the cases below, exit codes, stdout and the JSON, Markdown and HTML reports stay exactly as they were. The full plan is in [docs/proposals/v2.0.md](https://github.com/pacocartones/market-data-sanity-checker/blob/main/docs/proposals/v2.0.md).

- **`mdsc rules <unknown-id>` will exit `2`, not `1`.** It now also prints `mdsc: note: from 2.0 an unknown rule id exits 2 (usage error), not 1.` on stderr.
- **Command-line usage errors will exit `2`, not `1`:** an unknown option or command, a missing option value, a missing required option (`mdsc history` without `--symbol`) or extra arguments. After the parser's own message, stderr now also shows `mdsc: note: from 2.0 usage errors exit 2, not 1.` `--help` and `--version` are unchanged.
- **`mdsc compare` on structurally invalid input will report `SCHEMA_INVALID` and exit `1`, like `mdsc check`.** Today it is an operational error (exit `2`, nothing on stdout); after the list of problems, stderr now also shows `mdsc: note: from 2.0 invalid input to compare is reported as SCHEMA_INVALID and exits 1, like check.`
- **New `ReportedFinding` type export:** a `Finding` with `references` and `occurrences` required. In 2.0 the `findings` of `SanityReport` and `ComparisonReport` become `ReportedFinding[]`, so TypeScript code that builds reports by hand will need both fields; `rule.check()` keeps returning `Finding`. `Finding` and the report shapes do not change now.
- **`registry`, `compareRegistry` and `SEVERITY_PENALTY` will be read-only** (typed `readonly` and frozen) in 2.0, so code that mutates them will stop working, and rule ids will have to match the report schema's rule-id pattern (SCREAMING_SNAKE_CASE). Tune or disable rules through the config instead. Nothing is frozen or retyped in 1.x.
- **The Node.js minimum will move to a newer Node.js LTS line** in 2.0, when Node.js 22 leaves support. Every 1.x release keeps working on Node.js 22.12 or newer.

The README's exit-code paragraph and SDK section now describe these changes and link the plan.
