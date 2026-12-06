"""Reference provider for documents.extract (profile document-grounding-v1), in Python.

First-party (disclosed); uses only the Python provider SDK and its own extraction implementation.
Environment as providers/reference-data-transform/provider.py. One round: sign quotes, run one job.
"""

import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "packages", "provider-sdk-py"))
sys.path.insert(0, HERE)

from extract import extract  # noqa: E402
from fedora_provider import HandlerOutput, Provider, Refusal, canonicalize  # noqa: E402

RUNNER = "fedora-reference-documents/0.1.0 (python)"


def handler(job):
    a = job["agreement"]
    if a["profile"]["id"] != "document-grounding-v1":
        return Refusal(["PROFILE_NOT_SUPPORTED"])
    if a["input"]["document"].get("format") != "synthetic-invoice-text-v1":
        return Refusal(["FORMAT_NOT_SUPPORTED"])
    started = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    e = extract(a["input"])
    return HandlerOutput(
        files={"extraction.json": (canonicalize(e).encode("utf-8"), "application/json")},
        summary={"fields": len(e["fields"]), "lineItems": len(e["lineItems"]), "anomalies": len(e["anomalies"])},
        started_at=started,
        ended_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        output_file="extraction.json",
        runtime_declared=RUNNER,
    )


def main():
    p = Provider(
        api_url=os.environ["FEDORA_API"],
        principal_id=os.environ["PRINCIPAL_ID"],
        client_secret=os.environ["CLIENT_SECRET"],
        private_key=os.environ["PROVIDER_KEY"],
        rpc_url=os.environ["RPC_URL"],
        chain_id=int(os.environ["CHAIN_ID"]),
        escrow=os.environ["ESCROW"],
        handler=handler,
        quote_prices=json.loads(os.environ.get("QUOTE_PRICES", "{}")),
    )
    print(json.dumps({"quotes": p.sign_pending_quotes(), "job": p.poll_once()}), flush=True)


if __name__ == "__main__":
    main()
