"""Reference provider for compute.batch (profile compute-replay-v1), in Python.

First-party (disclosed); uses only the Python provider SDK and its own computation implementation.
Environment as providers/reference-data-transform/provider.py. One round: sign quotes, run one job.
"""

import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "packages", "provider-sdk-py"))
sys.path.insert(0, HERE)

from compute import Unprocessable, compute  # noqa: E402
from fedora_provider import HandlerOutput, Provider, Refusal, canonicalize  # noqa: E402

RUNNER = "fedora-reference-compute/0.1.0 (python)"


def outputs(r: dict) -> int:
    res = r["results"]
    if "columns" in res:
        return len(res["columns"]) * 7
    return sum(len(g["sums"]) for g in res["groups"])


def handler(job):
    a = job["agreement"]
    if a["profile"]["id"] != "compute-replay-v1":
        return Refusal(["PROFILE_NOT_SUPPORTED"])
    started = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    try:
        r = compute(a["input"])
    except Unprocessable:
        # Refusal reasons are codes (^[A-Z][A-Z0-9_]{1,63}$): never free text.
        return Refusal(["INPUT_UNPROCESSABLE"])
    return HandlerOutput(
        files={"results.json": (canonicalize(r).encode("utf-8"), "application/json")},
        summary={"computation": r["computation"], "inputRows": r["inputRows"], "outputs": outputs(r)},
        started_at=started,
        ended_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        output_file="results.json",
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
