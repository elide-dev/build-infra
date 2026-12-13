# Release provenance

Use this action inside a repository's **input-free reusable builder**. This keeps
the workflow that controls the build as the Sigstore signer. The action has
no access to Roboelide's App key or OpenPGP keys.

For Roboelide, configure Release Please to draft releases. Build from the
signed tag push and check the tag against the expected protected source.
Upload verified files to the matching draft and publish only after verification.
Wait for the draft if the tag push arrives first. For existing tag-driven
publishers, keep the tag trigger and release creation after verification.
Do not run two workflows that both create the same release.

## Builder

In the same repository, call the builder by relative path so its revision is
the source commit. Grant the calling job contents read, id-token write and
attestations write. Set the reusable workflow default to contents read.
Keep the build job read-only. Have it check out the event SHA without persisted
credentials, test it and upload a flat artifact named release-assets.
Use a fresh GitHub-hosted Ubuntu 24.04 job for the following steps. Replace
COMMIT_SHA with a reviewed full build-infra commit.

```yaml
provenance:
  needs: build
  runs-on: ubuntu-24.04
  permissions:
    contents: read
    id-token: write
    attestations: write
  steps:
    - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333
      with:
        name: release-assets
        path: dist
    - uses: elide-dev/build-infra/actions/release-provenance@COMMIT_SHA
      with:
        mode: attest
    - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9
      with:
        name: release-provenance
        path: evidence/
        if-no-files-found: error
```

## Publication

In each publisher (including mirrors), download the same run's release-assets
into dist and release-provenance into evidence. No checkout, OIDC or attestation
writes are needed. Run this step before uploading dist/* and evidence/*.
Use the actual reusable builder filename. Never derive it from an artifact.

```yaml
- uses: elide-dev/build-infra/actions/release-provenance@COMMIT_SHA
  with:
    mode: verify
    signer: job.release-build.yml
```

The verifier uses gh to authenticate the signed statement for the exact source
ref, source commit, signer workflow and signer commit on GitHub-hosted Actions.
It compares the entire signed set against locally computed SHA-256 hashes and
names. Keep the bundle and matching in-toto envelope with the release.
Use the same optional prefix in both jobs to customize the evidence filenames.
Both modes need Python 3.11+ on Linux. Use 1–1024 regular files with ASCII
alphanumeric initial characters and only letters, digits, dots, underscores,
plus or minus signs. Check required outputs for each platform before attesting.
No build scripts, checkout, caches or unpacking release archives in the signer.

## Adoption levels

1. Ship and verify signed provenance for new releases. Protect tag creation,
   updates and deletion. Require review for workflow and dependency changes.
2. For [SLSA v1.2 Build L3](https://slsa.dev/spec/v1.2/build-requirements),
   assess the build platform and preserve isolation evidence. Require fresh
   single-job workers, private caches, trusted orchestration and no build access
   to signing credentials. Prevent caller-selected revisions, commands,
   or substituted artifacts. Verify the runner lifecycle independently.
   The hosted-runner certificate check covers only the signer.
3. For [legacy L4](https://slsa.dev/spec/v0.1/requirements) goals, require
   two-person review, pin and record the complete input closure, enforce offline
   builds after trusted materialization and repeat on independent clean workers.
   Download the second job's artifact to rebuilt and set `rebuild: rebuilt`
   in the attest step. This requires identical filenames and bytes before
   signing. An empty rebuild input disables comparison. The workflow must
   enforce independent execution and retain build records. Matching bytes alone
   cannot establish hermeticity or review. Build L3 is the highest v1.2 level.

Test with a separate smoke workflow identity before production. Include cases
for a wrong signer, wrong source revision, missing file and modified bytes.
Keep historical release evidence unchanged.

## Qualify independent builds before publication

Use `mode: qualify` as a separate read-only step after
[source verification](../verify-release-source/README.md). Download primary
outputs into `assets`, second outputs into `rebuild`, and their signed SLSA v1
bundles into `evidence/primary.sigstore.json` and `evidence/rebuild.sigstore.json`.
The action checks both signatures, event source, signer workflow and revision,
complete subject sets, identical bytes, distinct invocation IDs, builder,
build type, external parameters and exact resolved dependency sets.
It does not issue an attestation in this mode.

Set `builder-policy` to JSON from the trusted workflow or a reviewed lock file,
never a build output. The following schema example uses illustrative values.

```json
{
  "workflow": "elide-dev/example/.github/workflows/offline.yml",
  "revision": "0123456789abcdef0123456789abcdef01234567",
  "builder": "https://example.org/builders/isolated",
  "buildType": "https://example.org/build-types/offline/v1",
  "externalParameters": {"platform": "linux-amd64"},
  "inputs": {"https://example.org/compiler": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}
}
```

The source dependency is derived from the event as
`git+https://github.com/OWNER/REPO@REF` with `gitCommit`. Declare every other
material by URI and SHA-256. Include the source evidence digests from the
verification job as materials if the builder consumes them.

Only trust an independently assessed builder that enforces offline execution,
complete predeclared inputs, independent clean workers and platform-controlled
provenance. The GitHub-hosted check applies to the signer. Two invocation IDs
cannot prove worker isolation. A generic GitHub attestation does not implement
this contract. No builder is authorized by default. Keep both signed records
with the release and repeat the check before mirroring.
