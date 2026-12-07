#!/usr/bin/env bash
# Sign the contents of an artifact downloaded from the current workflow run.
set -euo pipefail
assets=$1
destination=$2
[[ $assets == /* && $destination == /* ]]
[[ $SIGNING_FINGERPRINT =~ ^[A-Fa-f0-9]{40}$ ]]
umask 077
GNUPGHOME=$(mktemp -d)
export GNUPGHOME
trap 'gpgconf --kill gpg-agent; rm -rf -- "$GNUPGHOME"' EXIT
printf '%s\n' "$SIGNING_KEY" | gpg --batch --import
unset SIGNING_KEY
mkdir "$destination"
mkdir "$destination/signatures"
cd "$assets"
[[ -z $(find . ! -type f ! -type d -print -quit) ]]
find . -type f -print0 > "$GNUPGHOME/files"
[[ -s $GNUPGHOME/files ]]
while IFS= read -r -d '' file; do
  output="$destination/signatures/$file.asc"
  mkdir -p -- "$(dirname -- "$output")"
  gpg --batch --pinentry-mode loopback --passphrase-fd 3 --local-user "${SIGNING_FINGERPRINT}!" \
    --armor --detach-sign --output "$output" -- "$file" 3<<<"$SIGNING_PASSPHRASE"
  gpg --batch --verify "$output" "$file"
done < "$GNUPGHOME/files"
gpg --armor --export "$SIGNING_FINGERPRINT" > "$destination/release-key.asc"
