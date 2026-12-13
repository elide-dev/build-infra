"""Compute release subjects on the hosted runner, without executing build output."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

ENV = os.environ
NAME = r"[a-zA-Z0-9][a-zA-Z0-9._+-]*"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def subjects(root):
    require(root.is_dir() and not root.is_symlink(), "Expected a release directory")
    files = sorted(root.iterdir())
    require(0 < len(files) <= 1024, "Expected 1 to 1024 release files")
    result = []
    for path in files:
        require(re.fullmatch(NAME, path.name) and not path.is_symlink() and path.is_file(),
                "Expected flat release assets with safe filenames")
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        result.append({"name": path.name, "digest": {"sha256": digest}})
    return result


def verify(expected, bundle, envelope):
    signer = ENV["SIGNER"]
    require(re.fullmatch(NAME + r"\.ya?ml", signer), "Require a trusted workflow filename")
    repo, sha = ENV["GITHUB_REPOSITORY"], ENV["GITHUB_SHA"]
    # gh authenticates the entire signed statement using one subject. Compare
    # every signed name and digest below, including files missing from disk.
    output = subprocess.check_output([
        "gh", "attestation", "verify", str(Path(ENV["ASSETS"]).resolve() / expected[0]["name"]),
        "--bundle", str(bundle), "--repo", repo, "--format", "json",
        "--signer-workflow", f"{repo}/.github/workflows/{signer}",
        "--signer-digest", sha, "--source-digest", sha, "--source-ref", ENV["GITHUB_REF"],
        "--predicate-type", "https://slsa.dev/provenance/v1", "--deny-self-hosted-runners",
    ])
    verified, = json.loads(output)
    signed = verified["verificationResult"]["statement"]["subject"]
    require(sorted(signed, key=lambda item: item["name"]) == expected,
            "Release files differ from the verified subjects")
    require(json.loads(bundle.read_bytes())["dsseEnvelope"] == json.loads(envelope.read_bytes()),
            "Detached envelope differs from the bundle")


def main():
    prefix = ENV["PREFIX"]
    require(re.fullmatch(NAME, prefix), "Invalid provenance prefix")
    evidence = Path(ENV["EVIDENCE"])
    bundle = evidence / (prefix + ".sigstore.json")
    envelope = evidence / (prefix + ".intoto.jsonl")
    assets = Path(ENV["ASSETS"])
    require(not evidence.resolve().is_relative_to(assets.resolve()), "Separate evidence from assets")
    expected = subjects(assets)
    require(not any(item["name"] in (bundle.name, envelope.name) for item in expected),
            "Asset collides with provenance filename")
    if ENV["MODE"] == "verify":
        require(not ENV["REBUILD"], "Compare rebuilds in attest mode")
        require(not evidence.is_symlink() and set(evidence.iterdir()) == {bundle, envelope}
                and all(p.is_file() and not p.is_symlink() for p in (bundle, envelope)),
                "Expected only the bundle and detached envelope")
        verify(expected, bundle, envelope)
        return

    require(ENV["MODE"] == "attest" and not ENV["SIGNER"], "Invalid attestation configuration")
    require(ENV["SIGNING_RUNNER"] == "github-hosted", "Require a GitHub-hosted signer")
    require(not evidence.exists(), "Use a fresh evidence directory")
    if ENV["REBUILD"]:
        rebuild = Path(ENV["REBUILD"])
        require(not assets.samefile(rebuild) and subjects(rebuild) == expected,
                "Independent rebuild differs from release")
    with tempfile.NamedTemporaryFile(mode="w", dir=ENV["RUNNER_TEMP"], delete=False) as sums:
        for item in expected:
            print(item["digest"]["sha256"], item["name"], sep="  ", file=sums)
    with open(ENV["GITHUB_OUTPUT"], "a") as output:
        print(f"checksums={sums.name}", file=output)


if __name__ == "__main__":
    main()
