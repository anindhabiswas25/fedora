"""data-provenance-v1 retrieval: the reference provider's own implementation (Python, standard library).

Follows categories/data-retrieve/README.md: from each licensed source's listing, in agreement order, the
records that are fresh (updated at or after deliveryDeadline - maxAgeSeconds), match the filter and carry
every required field, delivered exactly as served with recordHash = sha256(JCS({sourceId, id, updatedAt,
fields})); at most `limit` in total.
"""

import json
import os
import sys
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "packages", "provider-sdk-py"))

from fedora_provider import canonicalize, sha256_label  # noqa: E402

USER_AGENT = "fedora-reference-data-retrieve/0.1"


class SourceError(Exception):
    pass


def listing(base_url: str, record_type: str) -> list[dict]:
    url = base_url.rstrip("/") + "/records/" + urllib.parse.quote(record_type, safe="")
    req = urllib.request.Request(url, headers={"user-agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            body = json.loads(r.read(4_194_304))
    except Exception as e:
        raise SourceError(f"{base_url}: {e}") from None
    return body["records"]


def record_hash(source_id: str, r: dict) -> str:
    return sha256_label(canonicalize({"sourceId": source_id, "id": r["id"], "updatedAt": r["updatedAt"], "fields": r["fields"]}))


def retrieve(inp: dict, delivery_deadline: int, fetch=listing) -> dict:
    q = inp["query"]
    fresh_from = delivery_deadline - q["maxAgeSeconds"]
    out = []
    for s in inp["sources"]:
        for r in fetch(s["baseUrl"], q["recordType"]):
            if len(out) >= q["limit"]:
                break
            if r["updatedAt"] < fresh_from:
                continue
            if any(str(r["fields"].get(f)) != v if f in r["fields"] else True for f, v in (q.get("filter") or {}).items()):
                continue
            if any(f not in r["fields"] for f in q["fields"]):
                continue
            out.append({
                "sourceId": s["sourceId"],
                "recordId": r["id"],
                "updatedAt": r["updatedAt"],
                "fields": r["fields"],
                "recordHash": record_hash(s["sourceId"], r),
            })
    return {"type": "fedora.retrieved-dataset", "schemaVersion": "1.0", "records": out}


if __name__ == "__main__":
    req = json.load(sys.stdin)
    print(json.dumps(retrieve(req["input"], req["deliveryDeadline"])))
