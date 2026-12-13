"""Verify two untrusted Sigstore bundles against an independently fixed release policy."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

ISSUER = "https://github.com/slsa-framework/actions"
SIGNER = ("sigstore::https://token.actions.githubusercontent.com::"
          f"{ISSUER}/.github/workflows/compute_slsa_source.yml@319b4deaa17afa912337a6f797b78fbe611eaf0a")


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "Ambiguous JSON object")
    return result


def snapshot(source, target):
    require(source.is_file() and not source.is_symlink() and source.stat().st_size <= 8 << 20,
            "Expected a regular Sigstore bundle up to 8 MiB")
    raw = source.read_bytes()
    bundle = json.loads(raw, object_pairs_hook=unique)
    envelope = bundle["dsseEnvelope"]
    require(envelope["payloadType"] == "application/vnd.in-toto+json" and
            len(envelope["signatures"]) == 1, "Expected a singly signed statement")
    payload = base64.b64decode(envelope["payload"], validate=True)
    statement = json.loads(payload, object_pairs_hook=unique)
    target.write_bytes(raw)
    return statement, hashlib.sha256(raw).hexdigest()


def main():
    env = os.environ
    sha, repo = env["GITHUB_SHA"], env["GITHUB_REPOSITORY"]
    require(re.fullmatch(r"[0-9a-f]{40}", sha) and env["DEFAULT_BRANCH"], "Missing release context")
    branch = "refs/heads/" + env["DEFAULT_BRANCH"]
    url = "https://github.com/" + repo
    policy = f"https://github.com/slsa-framework/source-policies/blob/main/policy/github.com/{repo}/source-policy.json"
    subject = "gitCommit:" + sha
    with tempfile.TemporaryDirectory() as tmp:
        source, vsa = Path(tmp) / "source.json", Path(tmp) / "vsa.json"
        provenance, source_digest = snapshot(Path(env["PROVENANCE"]), source)
        summary, vsa_digest = snapshot(Path(env["VSA"]), vsa)
        for statement in (provenance, summary):
            item, = statement["subject"]
            require(item["digest"]["gitCommit"] == sha, "Evidence must cover the event commit")
        require(provenance["predicateType"] ==
                "https://github.com/slsa-framework/source-tool/source-provenance/v1",
                "Expected v1 branch source provenance")
        require(summary["predicateType"] == "https://slsa.dev/verification_summary/v1",
                "Expected a v1 VSA")
        annotations = summary["subject"][0]["annotations"]
        # source-tool v0.7.4 spells the spec's sourceRefs as source_refs.
        refs = [annotations[k] for k in ("source_refs", "sourceRefs") if k in annotations]
        require(len(refs) == 1 and isinstance(refs[0], list) and branch in refs[0],
                "VSA does not cover the default branch")
        subprocess.run([env["VERIFIER"], "source", str(source), "--spec", "1.2",
                        "--require-signatures", "--signer", SIGNER, "--subject", subject,
                        "--expected-repo", url, "--expected-branch", branch, "--level", "4"], check=True)
        subprocess.run([env["VERIFIER"], "vsa", str(vsa), "--require-signatures",
                        "--verifier", ISSUER + "=" + SIGNER, "--subject", subject,
                        "--resource", "git+" + url, "--policy", policy,
                        "--level", "SLSA_SOURCE_LEVEL_4"], check=True)
    with open(env["GITHUB_OUTPUT"], "a") as output:
        print(f"commit={sha}\nprovenance-sha256={source_digest}\nvsa-sha256={vsa_digest}", file=output)


if __name__ == "__main__":
    main()
