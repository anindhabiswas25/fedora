"""Reference provider for data.retrieve (profile data-provenance-v1), in Python. First-party (disclosed).

Retrieves only from the sources the agreement licenses; never scrapes; delivers records exactly as served.
Environment as providers/reference-data-transform/provider.py. One round: sign quotes, run one job.
"""

import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "packages", "provider-sdk-py"))
sys.path.insert(0, HERE)

from fedora_provider import HandlerOutput, Provider, Refusal, canonicalize  # noqa: E402
from retrieve import SourceError, retrieve  # noqa: E402

RUNNER = "fedora-reference-data-retrieve/0.1.0 (python)"
LICENSES = {"owned", "synthetic", "cc0-1.0", "cc-by-4.0"}


def handler(job):
    a = job["agreement"]
    if a["profile"]["id"] != "data-provenance-v1":
        return Refusal(["PROFILE_NOT_SUPPORTED"])
    if any(s["license"] not in LICENSES for s in a["input"]["sources"]):
        return Refusal(["SOURCE_NOT_LICENSED"])
    started = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    try:
        d = retrieve(a["input"], a["deliveryDeadline"])
    except SourceError as e:
        # A fixed code only: never echo remote content or exception text.
        return Refusal(["SOURCE_UNAVAILABLE", str(e)] if str(e).isidentifier() and str(e).isupper() else ["SOURCE_UNAVAILABLE"])
    recs = d["records"]
    return HandlerOutput(
        files={"dataset.json": (canonicalize(d).encode("utf-8"), "application/json")},
        summary={"records": len(recs), "sources": len({r["sourceId"] for r in recs})},
        started_at=started,
        ended_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        output_file="dataset.json",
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
