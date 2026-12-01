# API Docs automation activation

The workflow keeps push/main and manual/main and checks out the event SHA. It rejects other refs/repositories/events and rechecks the current main SHA before publication.

The workflow runs only while the repository variable DOCS_AUTOMATION_READY is exactly true. An absent flag fails before the build or environment jobs; the flag is an operator acknowledgement, not an independent authorization policy.

While it is active, these conditions must hold, each approved and verified separately:
- github-pages allows only the intended main branch; inventory any legitimate gh-pages deployment first.
- main updates require a PR and the intended human writer, with no automation bypass; keep required checks.
- a non-main ref and an old token cannot publish through another workflow definition.

Local guards do not govern historical definitions. Source/main checks and deployment are separate operations, not an atomic transaction. If main advanced, start a new run. Coverage remains optional for docs availability and only a successful measurement refreshes the badge.
