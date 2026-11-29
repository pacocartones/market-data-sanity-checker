#!/usr/bin/env bash
# Commit policy for pull requests (new commits only: BASE..HEAD, never the history before).
# The rules apply to commits written under a maintainer identity only: a maintainer name
# (pacocartones, Paco Cartones, maintainer, agent:*) or a maintainer address (the account's
# noreply, or an internal @hq.local address). A contributor is never checked, whatever their
# name: they may use any address and may be assisted by AI tools if their change is verified.
#  1. No AI attribution trailers or footers in the commit message.
#  2. The maintainer identity is exactly "Paco Cartones" with the account's noreply address,
#     never a tool or agent name.
# Branch names are checked by the shared reusable workflow from pacocartones/.github
# (the branch-rule job in .github/workflows/commit-policy.yml), not here.
# Usage: scripts/check-commit-policy.sh <base-sha> <head-sha>
set -euo pipefail

base="${1:?base sha}"
head="${2:?head sha}"

ai_pattern='co-authored-by:[[:space:]]*(claude|gpt|chatgpt|copilot|codebuff|gemini|cursor|aider|devin|anthropic|openai|agent:)|generated (with|by) (claude|chatgpt|copilot|codex|gemini|an? ai)|🤖'
maintainer_names='^(pacocartones|paco cartones|maintainer|agent:.*)$'
maintainer_emails='(^|\+)pacocartones@users\.noreply\.github\.com$|@hq\.local$'
maintainer_name='Paco Cartones'
maintainer_email='253313177+pacocartones@users.noreply.github.com'

fail=0
while IFS= read -r sha; do
  msg="$(git log -1 --format=%B "$sha")"
  maintainer=0
  for pair in "$(git log -1 --format='%an|%ae' "$sha")" "$(git log -1 --format='%cn|%ce' "$sha")"; do
    name="${pair%%|*}"; email="${pair#*|}"
    lower="$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]')"
    if printf '%s' "$lower" | grep -Eq "$maintainer_names" || printf '%s' "$email" | grep -Eiq "$maintainer_emails"; then
      maintainer=1
      if [ "$name" != "$maintainer_name" ] || [ "$email" != "$maintainer_email" ]; then
        echo "::error title=Maintainer identity::${sha:0:10} is written as '$name <$email>'; maintainer commits use '$maintainer_name <$maintainer_email>' (git config user.name and user.email)."
        fail=1
      fi
    fi
  done
  if [ "$maintainer" -eq 1 ] && printf '%s\n' "$msg" | grep -Eiq "$ai_pattern"; then
    echo "::error title=AI attribution in a maintainer commit::${sha:0:10} carries an AI trailer or footer; remove it (git rebase -i, reword)."
    fail=1
  fi
done < <(git rev-list --no-merges "${base}..${head}")

[ "$fail" -eq 0 ] && echo "commit policy: ok"
exit "$fail"
