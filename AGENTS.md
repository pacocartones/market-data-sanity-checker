# Notes for agents

This repository follows the pacocartones account's shared standard for repositories (standards v2). The
community files it inherits (Code of Conduct, SUPPORT, issue and pull request defaults) live in
[pacocartones/.github](https://github.com/pacocartones/.github) and are not in a clone, so read them
there.

Repository-specific rules come first and are in this repository:

- [CONTRIBUTING.md](CONTRIBUTING.md): setup, the rule contract, branch names and commit identity.
- [RELEASING.md](RELEASING.md): versions, changesets, tags (including the moving `v1`) and release notes.
- [AI_POLICY.md](AI_POLICY.md) and [GOVERNANCE.md](GOVERNANCE.md): how we work, and who decides.

Claims use the `/take` bot (`.github/workflows/issue-assign.yml`) for every issue type, including Data. The shared standard allows either a reviewed bot or manual assignment, at most two assigned issues per person; [CONTRIBUTING.md](CONTRIBUTING.md#claiming-an-issue) says how ours works.

A session working on a change never merges, not even its own pull request; one of the maintainers merges (see [MAINTAINERS.md](MAINTAINERS.md)).

Maintainer commits carry no AI trailer or footer, and neither do pull request bodies or comments.
