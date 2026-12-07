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
cleanup() {
  if [[ -d $work/gnupg ]]; then gpgconf --kill gpg-agent; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
git init --bare -q "$work/repo"
cd "$work/repo"
format=${TAG_SIGNING_FORMAT:-ssh}
case "$format" in
  ssh)
    printf '%s\n' "$TAG_SIGNING_KEY" > "$work/key"
    ssh-keygen -y -P '' -f "$work/key" > "$work/public"
    printf 'roboelide %s\n' "$(cat "$work/public")" > "$work/allowed"
    git config user.name 'roboelide[bot]'
    git config user.email '252246622+roboelide[bot]@users.noreply.github.com'
    git config user.signingKey "$work/key"
    git config gpg.ssh.allowedSignersFile "$work/allowed"
    ;;
  openpgp)
    [[ $TAG_SIGNING_FINGERPRINT =~ ^[0-9A-F]{40}$ ]]
    export GNUPGHOME="$work/gnupg"
    mkdir -m 700 "$GNUPGHOME"
    printf '%s\n' "$TAG_SIGNING_KEY" | gpg --batch --import
    printf '%s\n' "$TAG_SIGNING_PASSPHRASE" > "$GNUPGHOME/passphrase"
    cat > "$work/gpg" <<'GPG'
#!/bin/sh
exec gpg --batch --pinentry-mode loopback --passphrase-file "$GNUPGHOME/passphrase" "$@"
GPG
    chmod 700 "$work/gpg"
    git config gpg.program "$work/gpg"
    git config user.name elidebot
    git config user.email elidebot@elide.dev
    git config user.signingKey "${TAG_SIGNING_FINGERPRINT}!"
    ;;
  *) echo 'Unsupported tag signature format' >&2; exit 1 ;;
esac
unset TAG_SIGNING_KEY TAG_SIGNING_PASSPHRASE
git config gpg.format "$format"
git config credential.https://github.com.helper '!gh auth git-credential'
git remote add origin "$remote"
ref="refs/tags/$tag"
existing=$(git ls-remote --refs origin "$ref")
if [[ -n $existing ]]; then
  git fetch -q --no-tags --depth=1 origin "$ref:$ref"
  # Check the embedded name too. A valid signature for another tag on the
  # same commit must never authorize this release.
  [[ $(git for-each-ref --format='%(objecttype) %(tag) %(*objecttype) %(*objectname)' "$ref") == "tag $tag commit $commit" ]]
else
  git fetch -q --no-tags --depth=1 origin "$commit"
  [[ $(git cat-file -t "$commit") == commit ]]
  git -c core.hooksPath=/dev/null tag -s -m "Release $tag" -- "$tag" "$commit"
fi
if [[ $format == openpgp ]]; then
  # An import can contain several keys. Require the exact signing fingerprint
  # and tagger even when resuming a run against an existing remote tag.
  [[ $(git for-each-ref --format='%(taggeremail)' "$ref") == '<elidebot@elide.dev>' ]]
  status=$(git verify-tag --raw "$ref" 2>&1)
  awk -v expected="$TAG_SIGNING_FINGERPRINT" \
    '$1 == "[GNUPG:]" && $2 == "VALIDSIG" && $3 == expected { valid=1 } END { exit !valid }' <<<"$status"
else
  git verify-tag "$ref"
fi
if [[ -z $existing ]]; then
  git push origin "$ref:$ref"
fi
if [[ $format == openpgp && $remote == https://github.com/* ]]; then
  repo=${remote#https://github.com/}
  tag_object=$(git rev-parse "$ref")
  reason=$(gh api "repos/${repo%.git}/git/tags/$tag_object" --jq '.verification.reason')
  if [[ $reason != valid ]]; then
    echo "GitHub could not verify the elidebot tag signature ($reason)." >&2
    exit 1
  fi
fi
