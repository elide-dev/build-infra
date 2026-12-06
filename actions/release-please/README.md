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

## Configure trust once in Google Cloud

The **release job is trusted with the roboelide App private key**. Its Google
identity reads that key from Secret Manager. The pinned token action mints a
caller-repository installation token with contents, issues and pull requests
write access and revokes it at teardown. The App key itself has authority
across the installation. Protect changes to the shared workflow, its scripts,
dependencies, consumer release configuration and cloud IAM accordingly.

Use a dedicated workload identity pool for these GitHub release workloads.
Enable the IAM, Security Token Service, IAM Service Account Credentials and
Secret Manager APIs. Create an OIDC provider with issuer
`https://token.actions.githubusercontent.com`, Google's default provider
audience, and the following attribute mapping:

```text
google.subject=assertion.repository_id + ':' + assertion.environment
```

For a caller at `.github/workflows/release.yml` on `main`, this provider
attribute condition admits the two job identities. Substitute the reviewed
SHA for `COMMIT_SHA` (the ref comparisons below use the
claim). For another caller path or branch, authorize its exact combination
with its repository ID. Keep other identity providers in separate pools.

```text
assertion.repository_owner_id == '101684957' &&
assertion.repository_id in ['1384767932', '1407988407', '1443699242', '1443698968'] &&
assertion.runner_environment == 'github-hosted' &&
assertion.event_name in ['push', 'workflow_dispatch'] &&
assertion.ref == 'refs/heads/main' &&
string(assertion.ref_protected) == 'true' &&
assertion.workflow_ref == assertion.repository + '/.github/workflows/release.yml@refs/heads/main' &&
assertion.job_workflow_sha in ['COMMIT_SHA'] &&
(
  (assertion.environment == 'release' &&
   assertion.job_workflow_ref == 'elide-dev/build-infra/.github/workflows/release-please.yml@' + assertion.job_workflow_sha) ||
  (assertion.environment == 'release-signing' &&
   assertion.job_workflow_ref == 'elide-dev/build-infra/.github/workflows/sign-release-assets.yml@' + assertion.job_workflow_sha)
)
```

The IDs above are Komodo, Myna, TruffleData and TruffleCEL respectively.
Grant access only as each consumer is onboarded. For each repo, create a
release service account and, if needed, an asset-signing service account.
Grant `roles/iam.workloadIdentityUser` **on each individual account** to
the corresponding pool subject. For example, Komodo's release subject is
`principal://iam.googleapis.com/projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/POOL/subject/1384767932:release`.
Use `1384767932:release-signing` for its asset signer. Grant each service
account `roles/secretmanager.secretAccessor` on **only its listed secrets**.

| GitHub environment | Nonsecret Actions variables | Secret Manager contents |
| --- | --- | --- |
| `release` | `RELEASE_WIF_PROVIDER`, `RELEASE_SERVICE_ACCOUNT`, `ROBOELIDE_KEY_SECRET`, `RELEASE_TAG_KEY_SECRET` | The shared roboelide PEM and the tag signing key (OpenSSH by default, or OpenPGP as described below) |
| `release-signing` | `ASSET_WIF_PROVIDER`, `ASSET_SERVICE_ACCOUNT`, `ASSET_GPG_KEY_SECRET`, `ASSET_GPG_PASSPHRASE_SECRET`, `ASSET_GPG_FINGERPRINT` | An ASCII-armored OpenPGP secret signing subkey export and its passphrase |

Set provider variables to `projects/NUMBER/locations/global/workloadIdentityPools/POOL/providers/PROVIDER`
and service account variables to account emails. Secret variables contain
resource **names**, for example `project/komodo-tag-key/1`. Store multiline
keys as their original text. Use the full OpenPGP fingerprint. Configure both
environments with default-branch deployment restrictions. Organization variables
can supply shared names. Pin secret versions for controlled rotation.

Publish the SSH public key and OpenPGP fingerprint to verifiers through a
trusted channel. Protect release tag patterns against update and deletion,
and allow roboelide to create them. To verify a tag locally, put
`roboelide ssh-ed25519 PUBLIC_KEY_DATA` in an allowed-signers file and run
`git -c gpg.ssh.allowedSignersFile=/absolute/path/to/allowed-signers verify-tag TAG`.
On a retry the workflow accepts a pre-existing tag only when its signature,
embedded tag name and commit match. Finish interrupted releases before
rotating the signing key. Allow a newly reviewed workflow SHA in Google before
updating callers, then remove the old SHA after migration.

## Sign tags as elidebot with OpenPGP

Set `RELEASE_TAG_SIGNING_FORMAT=openpgp` in the protected `release`
environment. The tagger is `elidebot <elidebot@elide.dev>`. The release job
still pushes with the repository-scoped roboelide installation token.
Configure these three variables:

| Variable | Value |
| --- | --- |
| `RELEASE_TAG_KEY_SECRET` | Secret Manager version containing an ASCII-armored secret signing subkey export |
| `RELEASE_TAG_PASSPHRASE_SECRET` | Secret Manager version containing its passphrase |
| `RELEASE_TAG_FINGERPRINT` | Full 40-character uppercase fingerprint of the exact signing key or subkey |

Grant the release service account access to both secret versions through
their owning secrets. Register the corresponding public certificate, including
the signing subkey and verified email `elidebot@elide.dev`, on the personal
GitHub account `elidebot`. A dedicated release signing subkey allows the primary
private key to stay offline. Distribute the public certificate so consumers can
check the fingerprint and run `git verify-tag TAG` in a trusted keyring.

The workflow checks the tag signature locally against the pinned fingerprint.
After pushing, it checks GitHub's verification result for the annotated tag
object before creating the release. If GitHub reports an unregistered key,
correct the public key registration and rerun against the same signed tag.

## Sign qualified assets

Call the asset signer after the build, checksum and provenance gates have
passed. Upload all files to sign in a single current-run artifact. Include
the provenance bundle in that artifact if it should receive a signature too.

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
```

The publisher downloads `needs.sign.outputs.artifact`. It contains
`signatures/<original-path>.asc` for each input file and `release-key.asc`.
Verify a signature with the trusted release key and
`gpg --verify signatures/PATH.asc PATH`. The signer runs on a fresh hosted
runner, reads the two GPG secrets for its signing step and removes the temporary
keyring at exit.

## Consumer cutover

- **Komodo** can keep its draft, assembly, provenance, publication and R2 jobs.
  Change the publication check to peel the annotated tag to a commit. For
  example, `gh api "repos/$GH_REPO/commits/$TAG" --jq .sha` must match
  `release_sha`. The Git ref itself now points to a tag object. Upload the
  detached signatures alongside the original assets.
- **TruffleCEL** should keep its dependency gate in a preceding read-only job
  and call the release workflow only when the gate passes. Check App-triggered
  PR CI before retiring the explicit CI dispatch job.
- **Myna and TruffleData** need a Release Please configuration and an initial
  manifest based on their existing release history. Keep Myna's tag-triggered
  container pipeline. A tag-push job can start before the GitHub release
  record exists. Jobs that require that record should depend on the shared
  workflow or listen for release publication.

Test the first caller with a release PR and a disposable release target.
Check the PR author, signed tag and peeled commit, signatures, draft state and
expected downstream runs before removing its old release job. Enable one
release producer per branch.

[Google workload identity federation](https://cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines) ·
[GitHub reusable workflow identity](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts) ·
[GitHub App installation tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app)
