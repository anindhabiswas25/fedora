"""The v2 evidence manifest (PRD v2 §10), built exactly as the TypeScript SDK builds it."""

import secrets
from typing import Any

from .commitments import commit, input_hash, sha256_label

MEDIA_TYPES = {"application/json", "text/plain"}

# runtimeDeclared may be omitted or explicitly null; they commit differently.
UNSET: Any = object()


def build_manifest_v2(
    agreement: dict[str, Any],
    attempt_id: str,
    files: dict[str, tuple[bytes, str]],
    summary: dict[str, Any],
    started_at: str,
    ended_at: str,
    output_file: str | None = None,
    runtime_declared: Any = UNSET,
    commitment_salt: str | None = None,
) -> dict[str, Any]:
    """files: name -> (bytes, media type). The manifest commits to the exact agreement, profile and input."""
    if agreement.get("schemaVersion") != "2.0":
        raise ValueError("not a v2 agreement")
    for name, (_, media) in files.items():
        if media not in MEDIA_TYPES:
            raise ValueError(f"{name}: media type {media} is not allowed")
    if output_file is not None and output_file not in files:
        raise ValueError(f"outputFile {output_file} is not among the files")
    m: dict[str, Any] = {
        "type": "fedora.evidence-manifest",
        "schemaVersion": "2.0",
        "jobId": agreement["jobId"],
        "termsHash": commit(agreement),
        "serviceVersionHash": agreement["serviceVersionHash"],
        "profile": agreement["profile"],
        "attemptId": attempt_id,
        "inputHash": input_hash(agreement["input"]),
        "startedAt": started_at,
        "endedAt": ended_at,
        "files": [
            {"name": n, "sha256": sha256_label(b), "bytes": len(b), "mediaType": media}
            for n, (b, media) in sorted(files.items())
        ],
        "summary": summary,
        "commitmentSalt": commitment_salt or "0x" + secrets.token_hex(32),
    }
    if output_file is not None:
        m["outputHash"] = sha256_label(files[output_file][0])
    if runtime_declared is not UNSET:
        m["runtimeDeclared"] = runtime_declared
    return m


def evidence_hash(manifest: dict[str, Any]) -> str:
    return commit(manifest)
