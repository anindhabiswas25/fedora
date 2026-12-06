"""Reference extractor for documents.extract (profile document-grounding-v1), in Python.

First-party (disclosed). Written separately from the evaluator's TypeScript parser: it reads the synthetic
invoice text format with its own line scanner and reports each field with the page and line it was read
from. Unreadable fields are reported as unknown (value null, confidence 0), never guessed, and anomalies
(an inconsistent total, mixed currencies, a known invoice number, illegible text) are flagged so that a
human reviewer sees them. Nothing here pays anything.

As a script: reads a JSON list of inputs on stdin and prints the list of extractions.
"""

import hashlib
import json
import re
import sys
from decimal import Decimal

ORDER = ["ARITHMETIC_MISMATCH", "MULTIPLE_CURRENCIES", "DUPLICATE_INVOICE", "ILLEGIBLE_TEXT"]
MONEY_FIELDS = ("subtotal", "tax", "total")
AMOUNT_RE = re.compile(r"^(\d{1,12}\.\d{2})(?: ([A-Z]{3}))?$")
LABEL_TO_FIELD = (
    (re.compile(r"^Invoice No$"), "invoiceNumber"),
    (re.compile(r"^Issue Date$"), "issueDate"),
    (re.compile(r"^Vendor$"), "vendorName"),
    (re.compile(r"^Currency$"), "currency"),
    (re.compile(r"^Subtotal$"), "subtotal"),
    (re.compile(r"^Tax( \([^)]{1,20}\))?$"), "tax"),
    (re.compile(r"^Total$"), "total"),
)
CONFIDENT = 0.99


def _field_for(label):
    for pattern, name in LABEL_TO_FIELD:
        if pattern.match(label):
            return name
    return None


def _clean_value(name, raw, currencies):
    if not raw or "[illegible]" in raw:
        return None
    if name in MONEY_FIELDS:
        m = AMOUNT_RE.match(raw)
        if not m:
            return None
        if m.group(2):
            currencies.add(m.group(2))
        return m.group(1)
    if name == "currency" and not re.fullmatch(r"[A-Z]{3}", raw):
        return None
    if name == "issueDate" and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw):
        return None
    return raw


def extract(inp):
    text = inp["document"]["text"]
    found = {}
    items = []
    items_unreadable = False
    currencies = set()
    for page_no, page in enumerate(text.split("\f"), start=1):
        for line_no, raw_line in enumerate(re.split(r"\r?\n", page), start=1):
            line = raw_line.strip()
            parts = line.split(" | ")
            if len(parts) == 4:
                if parts[0] == "Description":
                    continue
                desc, qty, unit, amount = (p.strip() for p in parts)
                mu, ma = AMOUNT_RE.match(unit), AMOUNT_RE.match(amount)
                if not (mu and ma and re.fullmatch(r"\d{1,6}", qty) and desc):
                    items_unreadable = True
                    continue
                for m in (mu, ma):
                    if m.group(2):
                        currencies.add(m.group(2))
                items.append(
                    {
                        "description": desc,
                        "quantity": qty,
                        "unitPrice": mu.group(1),
                        "amount": ma.group(1),
                        "page": page_no,
                        "line": line_no,
                    }
                )
                continue
            label, sep, rest = line.partition(":")
            if not sep or not label.strip():
                continue
            name = _field_for(label.strip())
            if name is None or name in found:
                continue
            found[name] = (_clean_value(name, rest.strip(), currencies), page_no, line_no)

    fields = {}
    for name in inp["fields"]:
        if name in found:
            value, page_no, line_no = found[name]
            fields[name] = {
                "value": value,
                "page": page_no,
                "line": line_no,
                "confidence": CONFIDENT if value is not None else 0,
            }
        else:
            fields[name] = {"value": None, "page": None, "line": None, "confidence": 0}

    def value(name):
        v = found.get(name)
        return v[0] if v else None

    def dec(s):
        return Decimal(s) if s is not None else None

    flags = set()
    sub, tax, total = dec(value("subtotal")), dec(value("tax")), dec(value("total"))
    if any(Decimal(i["unitPrice"]) * int(i["quantity"]) != Decimal(i["amount"]) for i in items):
        flags.add("ARITHMETIC_MISMATCH")
    if not items_unreadable and items and sub is not None and sum(Decimal(i["amount"]) for i in items) != sub:
        flags.add("ARITHMETIC_MISMATCH")
    if sub is not None and tax is not None and total is not None and sub + tax != total:
        flags.add("ARITHMETIC_MISMATCH")
    if any(c != value("currency") for c in currencies):
        flags.add("MULTIPLE_CURRENCIES")
    if value("invoiceNumber") is not None and value("invoiceNumber") in inp["knownInvoiceNumbers"]:
        flags.add("DUPLICATE_INVOICE")
    if "[illegible]" in text:
        flags.add("ILLEGIBLE_TEXT")

    return {
        "type": "fedora.document-extraction",
        "schemaVersion": "1.0",
        "documentSha256": "sha256:" + hashlib.sha256(text.encode("utf-8")).hexdigest(),
        "fields": fields,
        "lineItems": items if inp["lineItems"] else [],
        "anomalies": [a for a in ORDER if a in flags],
    }


if __name__ == "__main__":
    print(json.dumps([extract(i) for i in json.load(sys.stdin)]))
