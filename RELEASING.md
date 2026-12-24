# Releasing

How releases of this repository are made and what every release looks like. The same
standard applies to the pacocartones account's other public repositories.

## Rules

1. **Versioning:** SemVer. A **patch** fixes something users noticed as wrong (a bug, a false
   positive, a misleading message) and adds nothing; a **minor** adds something users can use
   without breaking what they already use; a **major** breaks something they already use (an
   option removed, a different output format or schema, a changed exit code). Documentation,
   tests, CI, refactors with no visible effect, Marketplace or README metadata, and crediting a
   contributor are **not** a reason for a version: they merge without a changeset (or with an
   empty one), and the thanks ship with the next real release.
2. **Tags:** `vX.Y.Z`, never moved. They are annotated tags on the published commit, created by the release workflow; tags created before this rule stay as they are. The GitHub Action also has a moving major tag (`v1`)
   that follows the latest compatible release; users who want certainty pin a commit SHA. The
   README's Action example pins the commit of the latest release, with its version in the
   comment; update it in the same change that moves `v1`.
3. **Source:** only from `main`, with every check green, from the exact commit that was tested. After
   2.0.0, a security fix for 1.x ([SECURITY.md](SECURITY.md#supported-versions)) comes the same way from the
   protected branch `1.x`, created from the last 1.x tag when it is first needed. npm gives it the
   dist-tag `latest-1`; `v1` moves to it, `v2` does not. Its reason is (b): the check accepts (a)
   only for a patch of the highest release tag. Never approve a 1.x release while 2.0.0 is being published:
   wait until npm shows 2.0.0 as `latest`, or the 1.x release could read the old one and take `latest`.
4. **Approval:** publishing to npm runs in the `release` environment, which needs a
   maintainer's approval. The Version Packages pull request does not: it is opened and updated
   without that environment, and a release waiting for approval does not hold it back. When no
   version is waiting to be published, the release job is skipped and no approval is asked.
   If a publish fails or is rejected, re-run the failed release job of that same run before
   merging the next Version Packages pull request; otherwise a newer changeset makes `pending`
   true, the release job is skipped, and the next version moves past the one that never reached
   npm. A later merge to `main` that brings no changeset (or only empty ones) makes the `check`
   job fail, not skip (the merged pull request is not a Version Packages pull request); the fix
   is still to re-run the original run.
   Re-running that same job also finishes a version that reached npm without its tag or its GitHub
   release: it publishes nothing again, creates only what is missing, and leaves the *Latest* mark on
   a newer release if there is one. Until then the `check` job fails on every push to `main` (it only
   warns while a changeset is pending), so finish it before merging the next Version Packages pull
   request; a push in the moments between npm and the release can fail the same way, and re-running
   that push's run clears it. If the step *Tag and release notes are right* fails, look at the tag and
   the release instead of only re-running: both exist by then, so a re-run passes without checking
   them again. Correct the release by hand; a tag is never moved (rule 2).
5. **Changelog:** generated from changesets with `@changesets/changelog-github`, one entry per pull request, never edited by hand
   on a branch. The plugin adds the pull request link and `Thanks @user` for the author (maintainers are
   left out of the release notes); an entry may also say `Thanks @user` itself. The section is
   rewritten by `pnpm version-packages` into `Added` (minor), `Fixed` (patch) and `Changed`
   (major), and is never edited by hand. Pending changes are the files in `.changeset/`; the date
   of a version is in the first line of its section, not in its heading, where the shared
   standard asks for it. The file itself has no line naming its format: its versions follow
   rule 1 (SemVer) and its sections, this rule.
6. **Attribution:** no AI attribution or AI co-author trailers in the title, the notes, the
   changelog or the tags.
7. **Pre-releases:** `vX.Y.Z-rc.N` for a major version, marked as pre-release on GitHub.
8. **Verification:** npm packages are published from CI with provenance (trusted publishing);
   the notes say how to check it.
9. **Cadence:** changesets accumulate in the `changeset-release/main` pull request
   (`changeset-release/1.x` for the branch `1.x`); merging a
   pull request is not releasing. Each minor or major version has a
   [milestone](https://github.com/pacocartones/market-data-sanity-checker/milestones) named
   `vX.Y.Z` with the pull requests and issues it ships. A release is cut only when one of these
   holds: (a) a fix for a bug users are hitting, or a security fix: a patch, released soon, the
   same day if needed, in a milestone of its own named after that patch; (b) the version's
   milestone is complete (every pull request in it merged, every issue in it closed or moved to a
   later milestone); (c) 30 days since the last release, with changes users would notice merged
   and not yet released: the version rule 1 gives, in the milestone of that version (one named
   after it, if it is a patch); then a release goes out. Never two releases on the same day
   except under (a). Once the last changeset of the release
   is merged and before the Version Packages pull request merges, the maintainer adds it to its
   milestone and adds a line `Release reason: (a)`, `(b)` or `(c)` to its body (changesets rewrites
   the body on every push to `main`, so add the line last); the *Release reason* check fails without both. The release workflow does not read the
   reason: the *Release reason* check (not a required check of `main`) fails on the Version
   Packages pull request without a milestone named exactly `vX.Y.Z`, exactly one
   `Release reason:` line, and a reason that holds. Before asking for the approval, the release
   workflow refuses to publish (its `check` job fails, so no approval is requested) when the
   merged Version Packages pull request has no milestone `vX.Y.Z` (for a pre-release, the version
   without its `-rc.N`) or the latest *Release reason* run on its head commit is not green
   (red, still running or never run). The fix is to set the milestone or the `Release reason:`
   line on that merged pull request, which re-runs the check, and then to re-run the failed
   workflow run. If both are right but the latest *Release reason* run failed for a transient
   error, re-running that run (from the Version Packages pull request's checks) is enough, then
   the failed workflow run; if it never ran, setting the milestone or editing the body starts it.
   The maintainer who approves the publish reads the reason in that merged pull request.
10. **GitHub Marketplace:** the Action is listed from a release; a maintainer ticks
    "Publish this Action to the GitHub Marketplace" on that release in the web interface.
11. **0.x, 1.0 and 2.0:** **0.x** may change its interface in a minor version, said in the notes
    (this package left 0.x with 1.0.0 and does not go back: npm never reuses a version number).
    **1.0** needed the public interface fully documented and tested, a deprecation policy (what
    will be removed warns for at least one minor release first), a real outside user, and the
    owner's approval as a milestone. **2.0** needs the breaking change justified in writing, a
    migration guide in the notes, at least one `-rc.N` first (rule 7), and breaking changes grouped
    rather than spent one at a time. Candidates in view: promoting the v1 JSON schemas of `check` and
    `compare` (published since 1.9.0) to a strict contract, and final rule names.

## What a release looks like

**Title:** `vX.Y.Z — <one-line summary>`

**Notes:** that version's section of [CHANGELOG.md](CHANGELOG.md), word for word, as
`pnpm version-packages` writes it:

- the date it was released;
- a summary: what changes for users and whether they need to do anything (the text in
  `.github/release-summary.md` when there is one, otherwise the first sentence of the first entry);
  the release title is that first sentence, so the release author keeps it short, under 90
  characters, in the summary or, without one, in the first changeset, because the title, `vX.Y.Z — `
  included, is cut at 90 characters (the v1.12.0 title was cut this way);
- "No breaking changes." unless it is a major version, whose breaking entries start with
  **BREAKING:** under `Changed`;
- `Added` (minor changesets) and `Fixed` (patch changesets);
- in bold, not as headings: who else merged something, the contributors, and how to check
  the npm provenance of this version.

The release workflow publishes that section, checks it and the tag, and sets the title; the
`Release notes` workflow checks a release that a person edits. Releases published before this
rule keep their notes.

## Coverage badge

The README's coverage badge is a [shields.io endpoint badge](https://shields.io/badges/endpoint-badge)
fed by `coverage-badge.json`, which the `Deploy API Docs` workflow publishes next to the API docs
on GitHub Pages. On every push to `main` (while docs automation is enabled, see [`docs/automation-docs.md`](docs/automation-docs.md)) it runs `pnpm test:coverage` (vitest with the v8 provider)
and `pnpm coverage:badge`, which turns `coverage/coverage-summary.json` into the endpoint file.
No coverage service and no secret are involved.

It shows **line coverage of `src/`** as a whole percent, rounded down, so it never overstates:
red below 60, yellow below 80, green from 80. Excluded from the measurement (see
`vitest.config.ts`): tests, scripts, config files, the `index.ts` barrel, type-only files.
Statement, function and branch coverage are in the `pnpm test:coverage` output but not on the
badge. Coverage says which lines the tests executed, not that they assert the right thing: a
high number is not evidence that the rules are correct. The golden and calibration suites are
what speak to correctness. If the coverage run fails or the summary is missing or unusable, no badge file is written and
the docs still deploy; the badge then shows as invalid until the next successful run on `main`,
which is the visible signal (a stale or invented number is never published). The badge only
appears after the first successful deploy of that workflow.

## Social preview

The social preview's source is `docs/assets/social-preview.svg`: regenerate the PNG with `cargo install resvg && resvg docs/assets/social-preview.svg docs/assets/social-preview.png`, then upload it in Settings → General → Social preview.
