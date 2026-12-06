"""Fedora provider client for v2 jobs (any category), standard library only.

The same steps as the TypeScript SDK (packages/provider-sdk-ts), on the /v2 provider routes:
  lease -> verify (recompute termsHash; read JobEscrow.getJob ITSELF over JSON-RPC) -> ack -> run the
  handler -> upload the exact bytes -> v2 manifest -> deliver with an EIP-712 Delivery signature.
Then JobEscrow.submit(jobId, evidenceHash) must be sent from the provider address. This SDK does not sign
Ethereum transactions: it returns the submit transaction for the provider's own wallet, or calls the
`send_transaction` hook you pass. The signing key never leaves this process and is never sent to Fedora.
"""

import json
import re
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime
from dataclasses import dataclass
from typing import Any, Callable

from .commitments import commit
from .eip712 import address_of, sign_delivery, sign_quote
from .evidence import build_manifest_v2, evidence_hash
from .keccak import keccak256

USER_AGENT = "fedora-provider-sdk-py/0.1"
REASON = re.compile(r"[A-Z][A-Z0-9_]{1,63}")
STATUS = ["NONE", "FUNDED", "SUBMITTED", "COMPLETED", "REJECTED", "EXPIRED"]
_GET_JOB = keccak256(b"getJob(bytes32)")[:4]


class FedoraApiError(Exception):
    def __init__(self, status: int, body: Any):
        code = body.get("code") if isinstance(body, dict) else "HTTP_ERROR"
        super().__init__(f"Fedora API {status} {code}")
        self.status = status
        self.body = body


@dataclass
class HandlerOutput:
    files: dict[str, tuple[bytes, str]]
    summary: dict[str, Any]
    started_at: str
    ended_at: str
    output_file: str | None = None
    runtime_declared: Any = None


@dataclass
class Refusal:
    reasons: list[str]


Handler = Callable[[dict[str, Any]], "HandlerOutput | Refusal"]


def decode_job(data: str) -> dict[str, Any]:
    """Decodes JobEscrow.getJob's static tuple (14 words)."""
    raw = bytes.fromhex(data[2:])
    w = [raw[i * 32 : (i + 1) * 32] for i in range(14)]
    addr = lambda b: "0x" + b[12:].hex()  # noqa: E731
    num = lambda b: int.from_bytes(b, "big")  # noqa: E731
    return {
        "vault": addr(w[0]),
        "deliveryDeadline": num(w[1]),
        "provider": addr(w[2]),
        "reviewDeadline": num(w[3]),
        "evaluator": addr(w[4]),
        "status": STATUS[num(w[5])] if num(w[5]) < len(STATUS) else "NONE",
        "workerFee": num(w[6]),
        "evaluatorFee": num(w[7]),
        "platformFee": num(w[8]),
        "termsHash": "0x" + w[11].hex(),
    }


class Provider:
    def __init__(
        self,
        api_url: str,
        principal_id: str,
        client_secret: str,
        private_key: str,
        rpc_url: str,
        chain_id: int,
        escrow: str,
        handler: Handler,
        send_transaction: Callable[[dict[str, Any]], str] | None = None,
        quote_prices: dict[str, str] | None = None,
    ):
        self.base = api_url.rstrip("/")
        self.principal_id = principal_id
        self.client_secret = client_secret
        self.private_key = private_key
        self.address = address_of(private_key)
        self.rpc_url = rpc_url
        self.chain_id = chain_id
        self.escrow = escrow.lower()
        self.handler = handler
        self.send_transaction = send_transaction
        # serviceVersionHash -> worker price (base units) this provider agrees to sign for.
        self.quote_prices = {k.lower(): v for k, v in (quote_prices or {}).items()}
        self._token: tuple[str, float] | None = None

    # -- transport -----------------------------------------------------------------------------------
    def _http(self, method: str, url: str, body: Any = None, headers: dict[str, str] | None = None) -> tuple[int, Any]:
        data = None if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode())
        # Some RPC gateways refuse urllib's default agent; send a generic one (no user or host details).
        req = urllib.request.Request(
            url, data=data, method=method, headers={"user-agent": USER_AGENT, **(headers or {})}
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                text = r.read()
                return r.status, (json.loads(text) if text else None)
        except urllib.error.HTTPError as e:
            text = e.read()
            try:
                parsed = json.loads(text) if text else None
            except ValueError:
                parsed = None
            raise FedoraApiError(e.code, parsed) from None

    def _access_token(self) -> str:
        if self._token and self._token[1] - 30 > time.time():
            return self._token[0]
        _, body = self._http(
            "POST",
            f"{self.base}/v1/auth/token",
            {"principalId": self.principal_id, "clientSecret": self.client_secret},
            {"content-type": "application/json"},
        )
        expires = datetime.fromisoformat(body["expiresAt"].replace("Z", "+00:00")).timestamp()
        self._token = (body["token"], expires)
        return body["token"]

    def api(self, method: str, path: str, body: Any = None, headers: dict[str, str] | None = None) -> tuple[int, Any]:
        h = {"authorization": f"Bearer {self._access_token()}", **(headers or {})}
        if method == "POST":
            h["idempotency-key"] = str(uuid.uuid4())
            h["content-type"] = "application/json"
            if body is None:
                body = {}
        return self._http(method, f"{self.base}/v2{path}", body, h)

    def _rpc(self, method: str, params: list[Any]) -> Any:
        _, body = self._http(
            "POST",
            self.rpc_url,
            {"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
            {"content-type": "application/json"},
        )
        if "error" in body:
            raise RuntimeError(f"rpc error: {body['error']}")
        return body["result"]

    # -- checks --------------------------------------------------------------------------------------
    def on_chain_job(self, job_id: str) -> dict[str, Any]:
        data = "0x" + _GET_JOB.hex() + job_id[2:]
        return decode_job(self._rpc("eth_call", [{"to": self.escrow, "data": data}, "latest"]))

    def verify_funding(self, lease: dict[str, Any]) -> list[str]:
        """The provider trusts the chain, not the API (PRD §06 step 4)."""
        a = lease["agreement"]
        problems: list[str] = []
        if a.get("schemaVersion") != "2.0":
            return ["SCHEMA_VERSION_MISMATCH"]
        if commit(a) != lease["termsHash"].lower():
            problems.append("TERMS_HASH_MISMATCH")
        if a["provider"].lower() != self.address:
            problems.append("NOT_OUR_JOB")
        if a["chainId"] != self.chain_id or lease["chain"]["chainId"] != self.chain_id:
            problems.append("CHAIN_MISMATCH")
        if lease["chain"]["escrow"].lower() != self.escrow:
            problems.append("ESCROW_MISMATCH")
        if problems:
            return problems
        if int(self._rpc("eth_chainId", []), 16) != self.chain_id:
            return ["RPC_CHAIN_MISMATCH"]
        j = self.on_chain_job(a["jobId"])
        if j["status"] != "FUNDED":
            return [f"ONCHAIN_{j['status']}"]
        if j["termsHash"] != lease["termsHash"].lower():
            problems.append("ONCHAIN_TERMS_MISMATCH")
        if j["provider"] != self.address:
            problems.append("ONCHAIN_PROVIDER_MISMATCH")
        if j["workerFee"] != int(a["price"]["worker"]):
            problems.append("ONCHAIN_FEE_MISMATCH")
        if j["deliveryDeadline"] != int(a["deliveryDeadline"]):
            problems.append("ONCHAIN_DEADLINE_MISMATCH")
        return problems

    # -- quotes --------------------------------------------------------------------------------------
    def quote_problems(self, q: dict[str, Any], now: float) -> list[str]:
        """Why this provider must not sign (empty: sign). Built from the agreement, never the API's typed data."""
        a = q["agreement"]
        problems = []
        price = self.quote_prices.get(a["serviceVersionHash"].lower())
        if price is None:
            problems.append("UNKNOWN_SERVICE_VERSION")
        elif a["price"]["worker"] != price:
            problems.append("PRICE_MISMATCH")
        if a["provider"].lower() != self.address:
            problems.append("NOT_MY_ADDRESS")
        if a["chainId"] != self.chain_id:
            problems.append("CHAIN_MISMATCH")
        if a.get("schemaVersion") != "2.0":
            problems.append("SCHEMA_VERSION_MISMATCH")
        if not a["quoteExpiry"] > now:
            problems.append("QUOTE_EXPIRED")
        if not a["quoteExpiry"] < a["deliveryDeadline"] < a["reviewDeadline"]:
            problems.append("DEADLINES_OUT_OF_ORDER")
        if commit(a) != q["termsHash"].lower():
            problems.append("TERMS_HASH_MISMATCH")
        return problems

    def sign_pending_quotes(self) -> dict[str, list[Any]]:
        """Signs (or declines, with reasons) every v2 quote waiting for this provider."""
        out: dict[str, list[Any]] = {"signed": [], "declined": []}
        _, page = self.api("GET", "/provider/quotes?limit=20")
        for q in (page or {}).get("data", []):
            reasons = self.quote_problems(q, time.time())
            try:
                if reasons:
                    self.api("POST", f"/quotes/{q['quoteId']}/decline")
                    out["declined"].append({"quoteId": q["quoteId"], "reasons": reasons})
                    continue
                sig = sign_quote(self.private_key, self.chain_id, q["agreement"])
                self.api("POST", f"/quotes/{q['quoteId']}/signature", {"signature": sig})
                out["signed"].append(q["quoteId"])
            except FedoraApiError:
                pass  # expired or withdrawn meanwhile; the API refuses and will not list it again
        return out

    # -- one job -------------------------------------------------------------------------------------
    def poll_once(self) -> dict[str, Any]:
        status, lease = self.api("POST", "/provider/jobs/lease")
        if status == 204 or not lease:
            return {"kind": "idle"}
        job_id = lease["jobId"]
        lh = {"fedora-lease": lease["leaseToken"]}

        def refuse(reasons: list[str]) -> dict[str, Any]:
            # The API accepts reason codes only (^[A-Z][A-Z0-9_]{1,63}$); anything else would be refused.
            reasons = [r if REASON.fullmatch(r) else "UNSPECIFIED" for r in reasons][:10] or ["UNSPECIFIED"]
            self.api("POST", f"/provider/jobs/{job_id}/refuse", {"reasons": reasons}, lh)
            return {"kind": "refused", "jobId": job_id, "reasons": reasons}

        problems = self.verify_funding(lease)
        if problems:
            return refuse(problems)
        self.api("POST", f"/provider/jobs/{job_id}/ack", {}, lh)
        out = self.handler(
            {
                "jobId": job_id,
                "attemptId": lease["attemptId"],
                "agreement": lease["agreement"],
                "target": lease.get("target"),
                "deliveryDeadline": lease["deliveryDeadline"],
            }
        )
        if isinstance(out, Refusal):
            return refuse(out.reasons)
        manifest = build_manifest_v2(
            lease["agreement"],
            lease["attemptId"],
            out.files,
            out.summary,
            out.started_at,
            out.ended_at,
            out.output_file,
            out.runtime_declared,
        )
        _, declared = self.api("POST", f"/provider/jobs/{job_id}/artifacts", {"files": manifest["files"]}, lh)
        for f in declared["files"]:
            self._http("PUT", f["uploadUrl"], out.files[f["name"]][0], {"content-type": "application/octet-stream"})
        eh = evidence_hash(manifest)
        sig = sign_delivery(self.private_key, self.chain_id, self.escrow, job_id, lease["termsHash"], eh)
        _, delivered = self.api(
            "POST", f"/provider/jobs/{job_id}/delivery", {"manifest": manifest, "deliverySignature": sig}, lh
        )
        if delivered["evidenceHash"] != eh:
            raise RuntimeError("platform computed a different evidenceHash")
        tx = delivered["submit"]
        if tx["to"].lower() != self.escrow or tx["chainId"] != self.chain_id:
            raise RuntimeError("submit transaction names another chain or escrow")
        result = {"kind": "delivered", "jobId": job_id, "evidenceHash": eh, "submit": tx}
        if self.send_transaction:
            result["kind"] = "submitted"
            result["txHash"] = self.send_transaction(tx)
        return result
