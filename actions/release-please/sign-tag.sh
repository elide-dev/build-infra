#!/usr/bin/env bash
# Run against a bare remote. Never check out or execute files from a caller.
set -euo pipefail
remote=$1
tag=$2
commit=$3
[[ $commit =~ ^[a-f0-9]{40}$ ]]
git check-ref-format "refs/tags/$tag"
[[ $tag != -* ]]

umask 077
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
printf '%s\n' "$TAG_SIGNING_KEY" > "$work/key"
unset TAG_SIGNING_KEY
ssh-keygen -y -P '' -f "$work/key" > "$work/public"
printf 'roboelide %s\n' "$(cat "$work/public")" > "$work/allowed"
git init --bare -q "$work/repo"
cd "$work/repo"
git config user.name 'roboelide[bot]'
git config user.email '252246622+roboelide[bot]@users.noreply.github.com'
git config gpg.format ssh
git config user.signingKey "$work/key"
git config gpg.ssh.allowedSignersFile "$work/allowed"
git config credential.https://github.com.helper '!gh auth git-credential'
git remote add origin "$remote"
ref="refs/tags/$tag"
existing=$(git ls-remote --refs origin "$ref")
if [[ -n $existing ]]; then
  git fetch -q --no-tags --depth=1 origin "$ref:$ref"
  # Check the embedded name too. A valid signature for another tag on the
  # same commit must never authorize this release.
  [[ $(git for-each-ref --format='%(objecttype) %(tag) %(*objecttype) %(*objectname)' "$ref") == "tag $tag commit $commit" ]]
  git verify-tag "$ref"
else
  git fetch -q --no-tags --depth=1 origin "$commit"
  [[ $(git cat-file -t "$commit") == commit ]]
  git -c core.hooksPath=/dev/null tag -s -m "Release $tag" -- "$tag" "$commit"
  git verify-tag "$ref"
  git push origin "$ref:$ref"
fi
