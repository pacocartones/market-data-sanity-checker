# Property tests

`tests/property/` holds [fast-check](https://fast-check.dev) properties: instead of one hand-written example, a property states a rule that must hold for *every* generated dataset, and fast-check searches for (and shrinks) a counter-example. They run as part of `pnpm test`; run only them with:

```bash
pnpm test:property
```

| Variable | Meaning | Default |
| --- | --- | --- |
| `FC_NUM_RUNS` | cases per property | 100 in CI, 25 locally |
| `FC_SEED` | integer seed, or `random` to explore new inputs | fixed (so CI is reproducible) |
| `FC_PATH` | the `path` printed with a failure; re-runs just that case | unset |

**Replaying a failure.** A failing property prints the shrunk counter-example, the seed and the path, plus a ready-made `Replay:` line. Re-run it with the same values, for example `FC_SEED=20261015 FC_NUM_RUNS=25 FC_PATH=0:0:1 pnpm test:property`. To hunt for new failures, try `FC_SEED=random FC_NUM_RUNS=1000 pnpm test:property`. If you find a real bug, keep the shrunk input as an ordinary example test next to the fix.

**Adding a property for a rule.** Rules are covered by the defect-injection table in `tests/property/defects.property.test.ts`: start from a dataset that is clean by construction, inject one known defect, and require the rule to fire.

1. Read the rule and write down exactly what triggers it (and what it ignores).
2. Add one entry to `DEFECTS` with the rule id, a short label and an `inject(clean, draw)` function. `clean` is a generated gentle random walk (30 to 60 weekdays, USD, no corporate actions) that no rule objects to; `draw` gives three numbers in [0, 1) that you map to a position and a magnitude with `pickInt` and `lerp`. Return the new dataset, plus the expected `date` (and `severity`, if it is not the default) when the finding points at one site.
3. Comment WHY the injected defect must trigger the rule, citing the rule's own condition.
4. Check the test can fail: temporarily weaken the rule and see the property go red.

**Compare mode.** `tests/property/compare.property.test.ts` covers `runCompareRules(a, b)`: a valid dataset compared with an identical copy gives no finding (`INSUFFICIENT_OVERLAP` is excluded below 5 shared days, by design); the engine never throws on wild or valid pairs, and its findings are well formed; every compare rule is symmetric under swapping `a` and `b` once its evidence is mapped (`missing_in_a` ↔ `missing_in_b`, `close_a` ↔ `close_b`, and so on); the amount and ratio mismatches of `DIVIDEND_MISMATCH` and `SPLIT_MISMATCH` carry the `a`-side ex-date in `exDate` (and the `b`-side one in `exDate_b` when it differs), so they are compared as unordered pairs of (value, ex-date) sides, on every pair (their corporate-action matching is one-to-one and independent of the argument order); and `COMPARE_DEFECTS` injects one defect per compare rule into a clean pair (`b` is a copy of `a`). `CURRENCY_MISMATCH` is symmetric in severity and reason (`currency_missing_a` ↔ `currency_missing_b`, `currency_invalid_a` ↔ `currency_invalid_b`; a dedicated check gives the pairs invalid labels, which the generators never produce); its `observed_ratio` is `close_a / close_b`, so a swap inverts it, and `INVERTED_RATIO` checks the two values are inverses within the 4-decimal rounding. To cover a new compare rule, add it to `SWAP` and add a `COMPARE_DEFECTS` entry; both tables are checked against the registry.

Generators live in `tests/property/support/arbitraries.ts` (`cleanDataset`, `validDataset`, `wildDataset`). Keep properties fast: no more than a few hundred milliseconds each at the default run count.

A dedicated property in `compare.property.test.ts` builds the sub-unit side of a GBX/GBP, ZAC/ZAR or ILA/ILS pair as the generated series × 100 × (1 + e), with one e for the whole series, and requires `CURRENCY_MISMATCH` to give one info `sub_unit_pair` for |e| up to 0.004 and one `sub_unit_residual` with the same `median_residual_pct` in both argument orders for |e| from 0.006 to 0.15.
