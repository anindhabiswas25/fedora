"""Runs one v2 job with the Python provider SDK (driven by e2e-v2.test.ts). Test keys only.

The work itself is delegated to WORKER_URL (the test's reference worker), the way a Python provider would
call its own service; everything Fedora-facing (lease, on-chain check, upload, manifest, Delivery
signature, delivery) is the Python SDK. Prints the outcome as JSON.
"""

import base64
import json
import os
import sys
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "..", "packages", "provider-sdk-py"))

from fedora_provider import HandlerOutput, Provider, Refusal  # noqa: E402


def handler(job):
    req = urllib.request.Request(
        os.environ["WORKER_URL"],
        data=json.dumps(job).encode(),
        method="POST",
        headers={"content-type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        out = json.loads(r.read())
    if "refuse" in out:
        return Refusal(out["refuse"])
    return HandlerOutput(
        files={n: (base64.b64decode(f["b64"]), f["mediaType"]) for n, f in out["files"].items()},
        summary=out["summary"],
        started_at=out["startedAt"],
        ended_at=out["endedAt"],
        output_file=out.get("outputFile"),
        runtime_declared=out.get("runtimeDeclared"),
    )


p = Provider(
    api_url=os.environ["FEDORA_API"],
    principal_id=os.environ["PRINCIPAL_ID"],
    client_secret=os.environ["CLIENT_SECRET"],
    private_key=os.environ["PROVIDER_KEY"],
    rpc_url=os.environ["RPC_URL"],
    chain_id=int(os.environ["CHAIN_ID"]),
    escrow=os.environ["ESCROW"],
    handler=handler,
)
print(json.dumps(p.poll_once()))
