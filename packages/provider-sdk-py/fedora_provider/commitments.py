"""Fedora commitments (ADR-003): keccak256 over the UTF-8 of the JCS form, and sha256 labels."""

import hashlib
from typing import Any

from .jcs import canonicalize
from .keccak import keccak256


def hex0x(b: bytes) -> str:
    return "0x" + b.hex()


def commit(doc: Any) -> str:
    """termsHash, evidenceHash, reasonHash, serviceVersionHash: keccak256(UTF8(JCS(doc)))."""
    return hex0x(keccak256(canonicalize(doc).encode("utf-8")))


def sha256_label(data: bytes | str) -> str:
    raw = data.encode("utf-8") if isinstance(data, str) else data
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def input_hash(agreement_input: Any) -> str:
    """The evidence manifest's inputHash: sha256 of the JCS of agreement.input."""
    return sha256_label(canonicalize(agreement_input))
