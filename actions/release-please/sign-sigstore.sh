#!/usr/bin/env bash
set -euo pipefail
assets=$1
destination=$2
cd "$assets"
[[ -z $(find . ! -type f ! -type d -print -quit) ]]
files=$(mktemp)
trap 'rm -f "$files"' EXIT
find . -type f -print0 > "$files"
[[ -s $files ]]
while IFS= read -r -d '' file; do
  bundle="$destination/signatures/${file#./}.sigstore.json"
  mkdir -p "$(dirname "$bundle")"
  cosign sign-blob --yes --bundle "$bundle" "$file"
done < "$files"
