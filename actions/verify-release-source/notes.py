"""Extract a unique default-branch evidence pair from a source-tool Git note."""
import base64
import json
import os
from pathlib import Path

SOURCE = "https://github.com/slsa-framework/source-tool/source-provenance/v1"
VSA = "https://slsa.dev/verification_summary/v1"


def extract(note, branch):
    pair = {}
    for raw in note.splitlines():
        if not raw.strip():
            continue
        envelope = json.loads(raw)["dsseEnvelope"]
        statement = json.loads(base64.b64decode(envelope["payload"], validate=True))
        kind = statement["predicateType"]
        if kind == SOURCE and statement["predicate"].get("branch") == branch:
            name = "source"
        elif kind == VSA:
            subject, = statement["subject"]
            annotations = subject.get("annotations", {})
            if branch not in annotations.get("source_refs", annotations.get("sourceRefs", [])):
                continue
            name = "summary"
        else:
            continue
        # Replayed identical records are harmless. Never choose between conflicting claims.
        if pair.setdefault(name, raw) != raw:
            raise SystemExit("Multiple distinct records for the same branch and evidence type")
    if set(pair) != {"source", "summary"}:
        raise SystemExit("Missing default-branch source provenance or VSA")
    return pair


if __name__ == "__main__":
    directory = Path(os.environ["RUNNER_TEMP"]) / "source-evidence"
    directory.mkdir()
    evidence = extract((directory.parent / "source-note.jsonl").read_bytes(),
                       "refs/heads/" + os.environ["DEFAULT_BRANCH"])
    for label, data in evidence.items():
        (directory / f"{label}.sigstore.json").write_bytes(data)
