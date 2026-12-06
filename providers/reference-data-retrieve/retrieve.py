"""data-provenance-v1 retrieval: the reference provider's own implementation (Python, standard library).

Follows categories/data-retrieve/README.md: from each licensed source's listing, in agreement order, the
records that are fresh (updated at or after deliveryDeadline - maxAgeSeconds), match the filter and carry
every required field, delivered exactly as served (with the source's signature); at most `limit`.

Fetching is SSRF-safe, because the URL comes from the buyer: HTTPS only, every resolved address must be
public, the connection is pinned to the checked address, no redirects, a capped body and a timeout.
ALLOW_PRIVATE_SOURCES=1 (local tests only) also allows plain HTTP to private addresses.
"""

import http.client
import ipaddress
import json
import os
import socket
import ssl
import sys
import urllib.parse

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "packages", "provider-sdk-py"))

from fedora_provider import canonicalize, sha256_label  # noqa: E402

USER_AGENT = "fedora-reference-data-retrieve/0.1"
MAX_BYTES = 4_194_304
TIMEOUT = 10


class SourceError(Exception):
    """A source could not be used. The message is a fixed code, never remote or exception text."""


def _checked_address(host: str, port: int, allow_private: bool) -> str:
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError:
        raise SourceError("DNS_RESOLUTION_FAILED") from None
    addrs = [info[4][0] for info in infos]
    if not addrs:
        raise SourceError("DNS_RESOLUTION_FAILED")
    for a in addrs:
        ip = ipaddress.ip_address(a.split("%")[0])
        if not allow_private and not ip.is_global:
            raise SourceError("NON_PUBLIC_ADDRESS")
    return addrs[0]


class _PinnedHTTPS(http.client.HTTPSConnection):
    def __init__(self, host, port, ip, **kw):
        super().__init__(host, port, timeout=TIMEOUT, context=ssl.create_default_context(), **kw)
        self._ip = ip

    def connect(self):
        sock = socket.create_connection((self._ip, self.port), self.timeout)
        self.sock = self._context.wrap_socket(sock, server_hostname=self.host)


class _PinnedHTTP(http.client.HTTPConnection):
    def __init__(self, host, port, ip):
        super().__init__(host, port, timeout=TIMEOUT)
        self._ip = ip

    def connect(self):
        self.sock = socket.create_connection((self._ip, self.port), self.timeout)


def safe_get_json(url: str, allow_private: bool = False):
    u = urllib.parse.urlsplit(url)
    if u.username or u.password or not u.hostname:
        raise SourceError("URL_INVALID")
    if u.scheme == "https":
        port = u.port or 443
    elif u.scheme == "http" and allow_private:
        port = u.port or 80
    else:
        raise SourceError("SCHEME_NOT_ALLOWED")
    ip = _checked_address(u.hostname, port, allow_private)
    conn = (_PinnedHTTPS if u.scheme == "https" else _PinnedHTTP)(u.hostname, port, ip)
    path = (u.path or "/") + (f"?{u.query}" if u.query else "")
    try:
        conn.request("GET", path, headers={"user-agent": USER_AGENT, "accept": "application/json"})
        r = conn.getresponse()
        if 300 <= r.status < 400:
            raise SourceError("REDIRECT")
        if r.status != 200:
            raise SourceError(f"HTTP_{r.status}")
        body = r.read(MAX_BYTES + 1)
        if len(body) > MAX_BYTES:
            raise SourceError("RESPONSE_TOO_LARGE")
        return json.loads(body)
    except SourceError:
        raise
    except (OSError, ValueError, http.client.HTTPException):
        raise SourceError("SOURCE_UNAVAILABLE") from None
    finally:
        conn.close()


def listing(base_url: str, record_type: str) -> list[dict]:
    allow_private = os.environ.get("ALLOW_PRIVATE_SOURCES") == "1"
    url = base_url.rstrip("/") + "/records/" + urllib.parse.quote(record_type, safe="")
    body = safe_get_json(url, allow_private)
    if not isinstance(body, dict) or not isinstance(body.get("records"), list):
        raise SourceError("SOURCE_PROTOCOL")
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
            if any(f not in r["fields"] or str(r["fields"][f]) != v for f, v in (q.get("filter") or {}).items()):
                continue
            if any(f not in r["fields"] for f in q["fields"]):
                continue
            out.append({
                "sourceId": s["sourceId"],
                "recordId": r["id"],
                "updatedAt": r["updatedAt"],
                "fields": r["fields"],
                "recordHash": record_hash(s["sourceId"], r),
                "signature": r["signature"],
            })
    return {"type": "fedora.retrieved-dataset", "schemaVersion": "1.0", "records": out}


if __name__ == "__main__":
    req = json.load(sys.stdin)
    print(json.dumps(retrieve(req["input"], req["deliveryDeadline"])))
