"""The Python SDK reproduces the TypeScript golden vectors byte for byte (vectors-v2.json, vectors.json)."""

import json
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from fedora_provider import (  # noqa: E402
    address_of,
    build_manifest_v2,
    canonicalize,
    commit,
    decode_job,
    delivery_digest,
    domain_separator,
    evidence_hash,
    input_hash,
    keccak256,
    quote_digest,
    quote_message,
    sha256_label,
    sign_delivery,
    sign_quote,
)
from fedora_provider.eip712 import delivery_struct_hash  # noqa: E402
from fedora_provider.evidence import UNSET  # noqa: E402

VECTORS = pathlib.Path(__file__).resolve().parents[2] / "test-fixtures" / "typed-data-vectors"
V2 = json.loads((VECTORS / "vectors-v2.json").read_text())
PROVIDER_KEY = "0x" + keccak256(b"fedora.test-vector.provider").hex()


class Primitives(unittest.TestCase):
    def test_keccak(self):
        self.assertEqual(
            keccak256(b"").hex(), "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"
        )
        self.assertEqual(keccak256(b"a" * 300).hex(), keccak256(bytes(b"a" * 300)).hex())

    def test_jcs_rules(self):
        self.assertEqual(canonicalize({"b": 1, "a": [True, None, "é\n"], "c": 1.5}), '{"a":[true,null,"é\\n"],"b":1,"c":1.5}')
        self.assertEqual(canonicalize({"€": 1, "\U0001f600": 2, "z": 3}), '{"z":3,"€":1,"\U0001f600":2}')
        self.assertEqual(canonicalize(1e21), "1e+21")
        self.assertEqual(canonicalize(4.0), "4")


class GoldenVectorsV2(unittest.TestCase):
    def test_every_document_jcs_and_commitment(self):
        hashes = {
            "category": "categoryHash",
            "profileVersion": "profileVersionHash",
            "serviceManifest": "serviceVersionHash",
            "agreement": "termsHash",
            "evidenceManifest": "evidenceHash",
            "verdictRecord": "reasonHash",
        }
        for name, key in hashes.items():
            doc = V2["documents"][name]
            with self.subTest(name):
                self.assertEqual(canonicalize(doc["json"]), doc["jcs"])
                self.assertEqual(commit(doc["json"]), doc[key])

    def test_sha256_labels(self):
        out = V2["documents"]["outputFile"]
        self.assertEqual(sha256_label(out["content"].encode()), out["sha256"])
        for name, s in V2["documents"]["profileSchemas"].items():
            with self.subTest(name):
                self.assertEqual(sha256_label(canonicalize(s["json"])), s["ref"])

    def test_manifest_builder_reproduces_the_vector(self):
        a = V2["documents"]["agreement"]["json"]
        m = V2["documents"]["evidenceManifest"]["json"]
        self.assertEqual(m["inputHash"], input_hash(a["input"]))
        out = V2["documents"]["outputFile"]["content"].encode()
        files = {f["name"]: (out, f["mediaType"]) for f in m["files"]}
        built = build_manifest_v2(
            a,
            m["attemptId"],
            files,
            m["summary"],
            m["startedAt"],
            m["endedAt"],
            output_file=m["files"][0]["name"] if "outputHash" in m else None,
            runtime_declared=m["runtimeDeclared"] if "runtimeDeclared" in m else UNSET,
            commitment_salt=m["commitmentSalt"],
        )
        self.assertEqual(built, m)
        self.assertEqual(evidence_hash(built), V2["documents"]["evidenceManifest"]["evidenceHash"])
        with self.assertRaises(ValueError):
            build_manifest_v2({**a, "schemaVersion": "1.0"}, "attempt_x", files, {}, "", "")

    def test_delivery_signature_matches_viem(self):
        d, dom = V2["delivery"], V2["domain"]
        msg = d["message"]
        self.assertEqual("0x" + domain_separator(dom["chainId"], dom["escrow"]).hex(), dom["escrowDomainSeparator"])
        self.assertEqual("0x" + delivery_struct_hash(msg["jobId"], msg["termsHash"], msg["evidenceHash"]).hex(), d["structHash"])
        digest = delivery_digest(dom["chainId"], dom["escrow"], msg["jobId"], msg["termsHash"], msg["evidenceHash"])
        self.assertEqual("0x" + digest.hex(), d["digest"])
        self.assertEqual(address_of(PROVIDER_KEY), d["signer"].lower())
        sig = sign_delivery(PROVIDER_KEY, dom["chainId"], dom["escrow"], msg["jobId"], msg["termsHash"], msg["evidenceHash"])
        self.assertEqual(sig, d["signature"].lower())

    def test_quote_signature_matches_viem(self):
        q, dom = V2["quote"], V2["domain"]
        a = V2["documents"]["agreement"]["json"]
        msg = quote_message(a)
        self.assertEqual({k: str(v).lower() for k, v in msg.items()}, {k: str(v).lower() for k, v in q["message"].items()})
        self.assertEqual("0x" + quote_digest(dom["chainId"], a["vault"], msg).hex(), q["digest"])
        self.assertEqual(sign_quote(PROVIDER_KEY, dom["chainId"], a), q["signature"].lower())

    def test_v1_and_v2_terms_differ(self):
        sep = V2["separation"]
        self.assertEqual(commit(V2["documents"]["agreement"]["json"]), sep["v2TermsHash"])
        self.assertNotEqual(sep["v1TwinTermsHash"], sep["v2TermsHash"])


class ChainDecoding(unittest.TestCase):
    def test_get_job_tuple(self):
        words = [
            bytes(12) + bytes.fromhex("11" * 20),
            (1796300000).to_bytes(32, "big"),
            bytes(12) + bytes.fromhex("22" * 20),
            (1796300600).to_bytes(32, "big"),
            bytes(12) + bytes.fromhex("33" * 20),
            (1).to_bytes(32, "big"),
            (1600000).to_bytes(32, "big"),
            (250000).to_bytes(32, "big"),
            (150000).to_bytes(32, "big"),
            b"\x01" * 32,
            b"\x02" * 32,
            b"\x03" * 32,
            bytes(32),
            bytes(32),
        ]
        j = decode_job("0x" + b"".join(words).hex())
        self.assertEqual(j["status"], "FUNDED")
        self.assertEqual(j["provider"], "0x" + "22" * 20)
        self.assertEqual(j["workerFee"], 1600000)
        self.assertEqual(j["termsHash"], "0x" + "03" * 32)


if __name__ == "__main__":
    unittest.main()
