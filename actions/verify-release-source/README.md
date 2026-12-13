# Source evidence for releases

Pin each shared workflow to a reviewed build-infra commit. Start with
`check-source.yml` on manual dispatch with contents read. It checks the
[source-tool GitHub rules](https://github.com/slsa-framework/source-tool/blob/v0.7.4/pkg/ghcontrol/checklevel.go).
Review actual bypass permissions separately. Check for moving tag consumers
before enforcing immutability for all tags.

For public projects, call `issue-source.yml` on protected default-branch pushes
with contents write and id-token write only in that job. This invokes the
upstream source authority and writes Git notes. It can issue below L4.
Do not grant the build or publication jobs these permissions. Private projects
need a separate private authority and policy store before opting into issuance.

Call `verify-source.yml` with contents read to fetch, verify and archive the
event revision's evidence. Make the build depend on successful verification.
It returns `commit`, `provenance-sha256` and `vsa-sha256`. Wait for issuance
on the same push. A separate tag workflow must also wait for the source note
or retry after issuance. This check alone cannot qualify the build platform.

## Direct bundle inputs

Run in a fresh GitHub-hosted Ubuntu 24.04 job with read-only contents access
before allocating release workers. The trusted reusable builder must depend on
this job and build the same event commit. Do not execute project code in the
verification job. The two file paths carry evidence only. Neither the producer
nor an artifact can select a signer, policy, expected revision or lower level.

```yaml
- id: source
  uses: elide-dev/build-infra/actions/verify-release-source@COMMIT_SHA
  with:
    provenance: evidence/source.sigstore.json
    vsa: evidence/summary.sigstore.json
```

## Evidence contract

1. Register the repository's policy and actual enforcement start date with
   [source-policies](https://github.com/slsa-framework/source-policies).
   Review historical enforcement, identity, expunging and bypass controls.
   A current ruleset snapshot cannot establish past continuity.
2. Have the source authority issue evidence for each protected default-branch
   update. This prototype expects the [SLSA workflow](https://github.com/slsa-framework/actions/blob/319b4deaa17afa912337a6f797b78fbe611eaf0a/.github/workflows/compute_slsa_source.yml)
   called at that exact SHA. Assess its permissions, configurable tool inputs,
   and issuer trust before deployment. It needs write access to store notes.
3. Retrieve the event commit's evidence from Git notes or an artifact store.
   Supply one signed Sigstore JSON bundle per file. Separate any JSONL records
   before invoking the action. The verifier checks the branch provenance against
   the v1.2 L4 controls and separately requires a passing Source L4 VSA from
   the same pinned identity for this repository, branch and commit.
   Missing evidence, including a race with issuance, must block the build.
4. Preserve both files and bind the returned commit and bundle digests to the
   release record. Verify the digests again on publication. Gate any tag signer
   on the exact candidate SHA. A branch-triggered Release Please job can select
   an older merge, so its event SHA alone cannot authorize that tag.

## Remaining qualification

Test a genuine signed passing pair before enabling this gate. The policy URL
matches source-tool's GitHub file location and does not pin policy contents.
Review policy revision history independently. Confirm the workflow certificate,
policy URL, control dates and subject annotations with a live issuer.

[Legacy SLSA L4](https://slsa.dev/spec/v0.1/requirements) needs separate build
evidence. A trusted builder must resolve the complete immutable input set before
execution, enforce network isolation during the build, and sign provenance
covering those inputs and resulting outputs. Check builder identity, input
manifest digest, source SHA and all output hashes against that evidence.
Independent rebuild comparison is an additional release policy here. A Source
VSA or a caller-provided hermeticity flag cannot substitute for builder evidence.
