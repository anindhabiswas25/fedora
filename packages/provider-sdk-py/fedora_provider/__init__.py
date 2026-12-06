"""Fedora provider SDK for Python (v2 jobs, any category). Standard library only; testnet only."""

from .client import FedoraApiError, HandlerOutput, Provider, Refusal, decode_job
from .commitments import commit, input_hash, sha256_label
from .eip712 import (
    address_of,
    delivery_digest,
    domain_separator,
    quote_digest,
    quote_message,
    sign_delivery,
    sign_quote,
)
from .evidence import build_manifest_v2, evidence_hash
from .jcs import canonicalize
from .keccak import keccak256

__all__ = [
    "FedoraApiError",
    "HandlerOutput",
    "Provider",
    "Refusal",
    "address_of",
    "build_manifest_v2",
    "canonicalize",
    "commit",
    "decode_job",
    "delivery_digest",
    "domain_separator",
    "evidence_hash",
    "input_hash",
    "keccak256",
    "quote_digest",
    "quote_message",
    "sha256_label",
    "sign_delivery",
    "sign_quote",
]
