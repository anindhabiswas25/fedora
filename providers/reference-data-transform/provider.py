"""Reference provider for data.transform (profile data-transform-v1), in Python.

First-party: built by Fedora's team, a disclosed trust assumption; it exists to prove the category end to
end in a second language. It uses only the Python provider SDK and its own transform implementation.

Environment: FEDORA_API, PRINCIPAL_ID, CLIENT_SECRET, PROVIDER_KEY (test key only), RPC_URL, CHAIN_ID,
ESCROW, and QUOTE_PRICES as JSON {serviceVersionHash: workerBaseUnits}. Runs one round: sign pending
quotes, then run at most one job; prints the outcome as JSON. ONCE=0 keeps polling.
"""

import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "packages", "provider-sdk-py"))
sys.path.insert(0, HERE)

from fedora_provider import HandlerOutput, Provider, Refusal, canonicalize  # noqa: E402
from transform import Unprocessable, transform  # noqa: E402

RUNNER = "fedora-reference-data-transform/0.1.0 (python)"


def handler(job):
    a = job["agreement"]
    if a["profile"]["id"] != "data-transform-v1":
        return Refusal(["PROFILE_NOT_SUPPORTED"])
    if a["dataPolicy"]["class"] != "public":
        return Refusal(["DATA_CLASS_NOT_ACCEPTED"])
    started = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    try:
        r = transform(a["input"])
    except Unprocessable:
        # Refusal reasons are codes (^[A-Z][A-Z0-9_]{1,63}$): never free text.
        return Refusal(["INPUT_UNPROCESSABLE"])
    report = r["report"]
    return HandlerOutput(
        files={
            "output.csv": (r["csv"].encode("utf-8"), "text/plain"),
            "mapping.json": (canonicalize(r["mapping"]).encode("utf-8"), "application/json"),
            "report.json": (canonicalize(report).encode("utf-8"), "application/json"),
        },
        summary={k: report[k] for k in ("inputRows", "outputRows", "duplicates", "invalid")},
        started_at=started,
        ended_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        output_file="report.json",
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
    while True:
        quotes = p.sign_pending_quotes()
        job = p.poll_once()
        print(json.dumps({"quotes": quotes, "job": job}), flush=True)
        if os.environ.get("ONCE", "1") == "1":
            return
        time.sleep(2)


if __name__ == "__main__":
    main()
