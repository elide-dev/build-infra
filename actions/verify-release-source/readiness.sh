#!/usr/bin/env bash
# Mirror the technical prerequisites in source-tool v0.7.4's GitHub evaluator.
# A live rules snapshot cannot establish a level or historical continuity.
set -euo pipefail
repo=${GITHUB_REPOSITORY:?}
branch=${DEFAULT_BRANCH:?}
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
gh api "repos/$repo/rules/branches/$(jq -rn --arg b "$branch" '$b|@uri')" >"$dir/rules"
gh api --paginate --slurp "repos/$repo/rulesets?includes_parents=true&per_page=100" >"$dir/pages"
jq -r '.[][] | select(.target=="tag" and .enforcement=="active") | .id' "$dir/pages" >"$dir/ids"
tags=false
while read -r id; do
  gh api "repos/$repo/rulesets/$id?includes_parents=true" >"$dir/tag"
  if jq -e '
    (.conditions.ref_name.include | index("~ALL") != null) and
    (.conditions.ref_name.exclude | length == 0) and
    ([.rules[].type] | contains(["deletion","update","non_fast_forward"])) and
    (.bypass_actors | length == 0)' "$dir/tag" >/dev/null; then
    tags=true
  fi
done <"$dir/ids"
continuity=$(jq '[.[].type] | contains(["deletion","non_fast_forward"])' "$dir/rules")
review=$(jq 'any(.[]; .type == "pull_request" and (.parameters |
  .required_approving_review_count > 0 and .dismiss_stale_reviews_on_push and
  .require_code_owner_review and .require_last_push_approval))' "$dir/rules")
{
  echo '### Source control prerequisites'
  echo "| Default branch continuity | Final review | All tags immutable |"
  echo '| --- | --- | --- |'
  echo "| $continuity | $review | $tags |"
  echo 'This snapshot does not verify historical enforcement, hidden bypass permissions or signed evidence.'
} | tee -a "${GITHUB_STEP_SUMMARY:?}"
[[ $continuity == true && $review == true && $tags == true ]]
