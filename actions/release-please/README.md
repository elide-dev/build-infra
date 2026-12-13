# Release with roboelide

Call the shared workflow on a push to the protected default branch. It loads the
caller's Release Please manifest through the GitHub API, opens release PRs as
`roboelide[bot]`, and signs each release candidate's tag at its merged commit
before creating its GitHub release. Draft and prerelease settings come from the
manifest. App-authored PRs and tag pushes can trigger downstream workflows.

```yaml
name: Release
on:
  push:
    branches: [main]
  workflow_dispatch:
permissions: {}
jobs:
  release-please:
    permissions:
      contents: read
      id-token: write
    uses: elide-dev/build-infra/.github/workflows/release-please.yml@COMMIT_SHA
```

Replace `COMMIT_SHA` with the full reviewed build-infra revision. Keep
`release-please-config.json` and `.release-please-manifest.json` in the caller,
or pass their paths as `config-file` and `manifest-file`. For the root package,
downstream jobs can test `needs.release-please.outputs.release_created == 'true'`
and read `tag_name`, `release_sha` and `version`. For monorepos,
`releases_created` covers all packages and `releases` is a JSON array of
`{path, tag_name, version, sha, draft}`. `prs_created` and `prs` describe
the release PRs opened or updated, including their number and branch names.

Use [release provenance](../release-provenance/README.md) to attest release files in an isolated job,
compare independent rebuilds and verify every file before publication.

## Require verified source

Set `require-source-l4: true` after [source issuance](../verify-release-source/README.md)
is operating. Order this call after issuance on the same push. This opt-in
requires a verified default-branch VSA and source provenance before the release
job can access credentials. The tag signer rejects a release candidate other
than the verified event commit. Older pending release candidates need separate
qualification. Existing callers default to disabled. Update cloud trust for
the reviewed workflow SHA before switching the privileged release pin.

## Require release review

Set `with.require-release-review: true` on the reusable workflow call to
check the exact candidate before signing. The default is false for existing
callers. Require one merged PR targeting the default branch with this merge
SHA and a human approval on its final head from someone other than the PR
author. The vote must predate the merge and remain effective. Direct pushes,
ambiguous merges, missing evidence and API errors block tagging. Enable
required reviews and stale approval dismissal before opting in. A release
merged without qualifying review needs a new reviewed release candidate.

This checks only the release PR. [SLSA v1.2 Source L4](https://slsa.dev/spec/v1.2/source-requirements)
also needs continuous review enforcement for all changes, trusted identities,
history and tag protection, source provenance and evidence of control
continuity. Enforce reviewer eligibility and independence from change authors
in the source control system, including for bot-created PRs. Preserve policy
and audit records separately from the build attestation.

## Choose a signer

Omit `signer` to use the organization’s `default` identity. For a different
identity, pass its registered name to both the release and asset workflows.

```yaml
  sign:
    needs: assemble
    permissions:
      actions: read
      contents: read
      id-token: write
    uses: elide-dev/build-infra/.github/workflows/sign-release-assets.yml@COMMIT_SHA
    with:
      artifact: release-assets
      signer: default
      scheme: both
```

The default asset job creates an OpenPGP detached signature
(`signatures/PATH.asc`), the public certificate (`release-key.asc`), and a
keyless Sigstore bundle (`signatures/PATH.sigstore.json`) for every input.
Set `scheme` to `openpgp` or `sigstore` for a single format. Download the
artifact named by the job’s `artifact` output and attach its files alongside
the originals. Sigstore binds the signature to the workflow’s GitHub OIDC
identity. Selecting a named profile selects the managed key for keyed signing.

Verify OpenPGP signatures using a trusted certificate and
`gpg --verify signatures/PATH.asc PATH`. For Sigstore, verify both the
reviewed reusable workflow identity and the expected caller repository:

```sh
cosign verify-blob --bundle signatures/PATH.sigstore.json \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity "https://github.com/elide-dev/build-infra/.github/workflows/sign-release-assets.yml@WORKFLOW_SHA" \
  --certificate-github-workflow-repository OWNER/REPO PATH
```

Release tags use the profile’s `tag_format`. The default uses OpenPGP
with the verified tagger email `elidebot@elide.dev`. Register the public
certificate on that GitHub account. SSH profiles use an OpenSSH signing key
and Git’s allowed-signers verification. Consumers verify the annotated
tag with `git verify-tag TAG`.

## Organization setup

The reviewed [signer registry](signers.json) maps names to pinned Secret
Manager versions. Store armored secret signing subkeys, passphrases, and exact
40-character uppercase signing fingerprints in the referenced versions. Keep
separate keys for tags and downloads. An SSH tag profile needs only
`tag_key` and `tag_format: ssh` for its tag settings. An optional
`repositories` array of numeric repository IDs encoded as strings limits
access to a named profile. Unknown or unauthorized names fail closed.

Configure the shared Google workload identity provider in the `elide-ci`
project. In its dedicated pool map `google.subject` to
`assertion.repository_owner_id + ':' + assertion.environment`. Restrict
the provider to the GitHub Actions issuer and the following condition,
substituting a reviewed full build-infra revision for `COMMIT_SHA`:

```text
assertion.repository_owner_id == '101684957' &&
assertion.runner_environment == 'github-hosted' &&
assertion.event_name in ['push', 'workflow_dispatch'] &&
assertion.ref.startsWith('refs/heads/') &&
string(assertion.ref_protected) == 'true' &&
assertion.job_workflow_sha == 'COMMIT_SHA' &&
(
  (assertion.environment == 'release' &&
   assertion.job_workflow_ref == 'elide-dev/build-infra/.github/workflows/release-please.yml@' + assertion.job_workflow_sha) ||
  (assertion.environment == 'release-signing' &&
   assertion.job_workflow_ref == 'elide-dev/build-infra/.github/workflows/sign-release-assets.yml@' + assertion.job_workflow_sha)
)
```

The pinned workflows also require the caller’s default branch. Grant
`roles/iam.workloadIdentityUser` on each shared account to the corresponding
pool subject. Use `101684957:release` for `release@elide-ci.iam.gserviceaccount.com`
and `101684957:release-signing` for `asset-signer@elide-ci.iam.gserviceaccount.com`.
Grant Secret Accessor on the App and tag secrets to the release account and on
asset secrets to the asset account. Install the roboelide App on participating
repositories. Each caller supplies its release manifest and pins the reusable
workflow revision. Allow new reviewed revisions in the provider before
updating callers. Protect released tags against updates and deletion.
