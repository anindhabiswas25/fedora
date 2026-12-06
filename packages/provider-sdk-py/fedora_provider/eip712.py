"""EIP-712 Delivery signing (PRD §08) with a pure-Python secp256k1 and RFC 6979 nonces.

Only the Delivery message is built here: it is the one signature a provider adds to its evidence. The
domain is name "Fedora", version "1", the chain id and JobEscrow. Keys stay in the caller's process.
"""

import hashlib
import hmac

from .keccak import keccak256

_P = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F
_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
_G = (
    0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798,
    0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8,
)

DOMAIN_TYPE = "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
DELIVERY_TYPE = "Delivery(bytes32 jobId,bytes32 termsHash,bytes32 evidenceHash)"


def _add(p, q):
    if p is None:
        return q
    if q is None:
        return p
    if p[0] == q[0] and (p[1] + q[1]) % _P == 0:
        return None
    if p == q:
        lam = 3 * p[0] * p[0] * pow(2 * p[1], -1, _P) % _P
    else:
        lam = (q[1] - p[1]) * pow(q[0] - p[0], -1, _P) % _P
    x = (lam * lam - p[0] - q[0]) % _P
    return (x, (lam * (p[0] - x) - p[1]) % _P)


def _mul(k: int, p=_G):
    r = None
    while k:
        if k & 1:
            r = _add(r, p)
        p = _add(p, p)
        k >>= 1
    return r


def _b32(h: str) -> bytes:
    b = bytes.fromhex(h[2:] if h.startswith("0x") else h)
    if len(b) != 32:
        raise ValueError("expected 32 bytes")
    return b


def address_of(private_key: str) -> str:
    x, y = _mul(int(private_key, 16))
    return "0x" + keccak256(x.to_bytes(32, "big") + y.to_bytes(32, "big"))[-20:].hex()


def domain_separator(chain_id: int, verifying_contract: str) -> bytes:
    return keccak256(
        keccak256(DOMAIN_TYPE.encode())
        + keccak256(b"Fedora")
        + keccak256(b"1")
        + chain_id.to_bytes(32, "big")
        + bytes(12)
        + bytes.fromhex(verifying_contract[2:])
    )


def delivery_struct_hash(job_id: str, terms_hash: str, evidence_hash: str) -> bytes:
    return keccak256(keccak256(DELIVERY_TYPE.encode()) + _b32(job_id) + _b32(terms_hash) + _b32(evidence_hash))


def delivery_digest(chain_id: int, escrow: str, job_id: str, terms_hash: str, evidence_hash: str) -> bytes:
    return keccak256(
        b"\x19\x01" + domain_separator(chain_id, escrow) + delivery_struct_hash(job_id, terms_hash, evidence_hash)
    )


def _rfc6979(key: int, digest: bytes) -> int:
    x = key.to_bytes(32, "big")
    h = (int.from_bytes(digest, "big") % _N).to_bytes(32, "big")
    v, k = b"\x01" * 32, b"\x00" * 32
    k = hmac.new(k, v + b"\x00" + x + h, hashlib.sha256).digest()
    v = hmac.new(k, v, hashlib.sha256).digest()
    k = hmac.new(k, v + b"\x01" + x + h, hashlib.sha256).digest()
    v = hmac.new(k, v, hashlib.sha256).digest()
    while True:
        v = hmac.new(k, v, hashlib.sha256).digest()
        t = int.from_bytes(v, "big")
        if 1 <= t < _N:
            return t
        k = hmac.new(k, v + b"\x00", hashlib.sha256).digest()
        v = hmac.new(k, v, hashlib.sha256).digest()


def sign_digest(private_key: str, digest: bytes) -> str:
    """65-byte r||s||v signature, low-s (canonical), v in {27, 28}, as Ethereum wallets produce."""
    d = int(private_key, 16)
    if not 1 <= d < _N:
        raise ValueError("invalid private key")
    z = int.from_bytes(digest, "big")
    k = _rfc6979(d, digest)
    rx, ry = _mul(k)
    r = rx % _N
    s = pow(k, -1, _N) * (z + r * d) % _N
    recid = (ry & 1) | (2 if rx >= _N else 0)
    if s > _N // 2:
        s = _N - s
        recid ^= 1
    return "0x" + r.to_bytes(32, "big").hex() + s.to_bytes(32, "big").hex() + format(27 + recid, "02x")


def sign_delivery(private_key: str, chain_id: int, escrow: str, job_id: str, terms_hash: str, evidence_hash: str) -> str:
    return sign_digest(private_key, delivery_digest(chain_id, escrow, job_id, terms_hash, evidence_hash))
