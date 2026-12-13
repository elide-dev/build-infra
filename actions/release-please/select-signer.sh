#!/usr/bin/env bash
set -euo pipefail
jq -er --arg signer "$SIGNER" --arg repo "$GITHUB_REPOSITORY_ID" '
  .[$signer] // error("Unknown release signer")
  | select(.repositories == null or (.repositories | index($repo) != null))
  | to_entries[] | select(.key != "repositories") | "\(.key)=\(.value)"
' "$(dirname "$0")/signers.json" >> "$GITHUB_OUTPUT"
