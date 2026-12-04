<!-- Thanks for contributing. Delete any section or checkbox that does not apply. -->

## What changed and why

<!-- Use `Closes #123` only if this fully resolves the issue; `Related to #123` for partial work. -->

## How I tested it

<!-- The exact commands you ran and their results, plus any manual checks. Sources (link and UTC day read) for rule references and incident facts. If a check could not run, give the error. -->

## Follow-ups noticed

<!-- Optional; delete it if there is nothing. Things you noticed outside this PR's scope and did not fix here (a bug, a stale doc, a missing test, a risk): one bullet each with what it is, where (file:line or URL), why it matters and the smallest follow-up you propose. Report security problems privately as SECURITY.md says, not here. -->

## Checklist

- [ ] `pnpm test && pnpm typecheck && pnpm lint` are green locally, and I recorded the commands and results above.
- [ ] **New rule:** the full [rule contract](https://github.com/pacocartones/market-data-sanity-checker/blob/main/CONTRIBUTING.md#the-rule-contract): stable ID, severity, reference URL, fixture, and a hand-reviewed golden in `tests/golden/` (never updated blindly).
- [ ] **User-visible change:** I added a changeset (`pnpm changeset`) and updated the docs it affects (`README.md` rule catalog, `docs/fixtures.md`).
- [ ] **Factual change:** every fact comes from a primary source I opened myself, linked above with the day I read it.
- [ ] **Outside contributors, if an AI tool helped:** I disclosed it with an `Assisted-by: <tool>/<model>` line (see the [AI policy](https://github.com/pacocartones/market-data-sanity-checker/blob/main/AI_POLICY.md)), and I have read and tested every line.
