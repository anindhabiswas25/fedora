"""normalize-dedupe-v1 (data-transform-v1), the reference provider's own implementation in Python.

Written separately from the evaluator's TypeScript (categories/data-transform/src/recipe.ts) from the same
specification (categories/data-transform/README.md), so the evaluator's recomputation is an independent
check of this worker, not a copy of it. Standard library only; deterministic.
"""

import json
import re
from typing import Any

SPACE = " \t"
FORMULA_START = ("=", "+", "-", "@")


class Unprocessable(Exception):
    """The input is outside the specification: the provider refuses the job."""


def records(text: str) -> list[list[str]]:
    if text.startswith("﻿"):
        text = text[1:]
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    out: list[list[str]] = []
    row: list[str] = []
    cur: list[str] = []
    state = "start"  # start | plain | quoted | closed
    pos = 0
    n = len(text)

    def finish_row():
        row.append("".join(cur))
        cur.clear()
        if row != [""]:
            out.append(list(row))
        row.clear()

    while pos < n:
        ch = text[pos]
        if state == "quoted":
            if ch == '"':
                if pos + 1 < n and text[pos + 1] == '"':
                    cur.append('"')
                    pos += 2
                    continue
                state = "closed"
            else:
                cur.append(ch)
        elif ch == ",":
            row.append("".join(cur))
            cur.clear()
            state = "start"
        elif ch == "\n":
            finish_row()
            state = "start"
        elif state == "closed":
            raise Unprocessable("text after a closing quote")
        elif ch == '"':
            if state != "start":
                raise Unprocessable("quote inside an unquoted field")
            state = "quoted"
        else:
            cur.append(ch)
            state = "plain"
        pos += 1
    if state == "quoted":
        raise Unprocessable("unterminated quote")
    if cur or row or state == "closed":
        finish_row()
    return out


def strip(v: str) -> str:
    return v.strip(SPACE)


def ascii_case(v: str, mode: str | None) -> str:
    if mode == "lower":
        return "".join(chr(ord(c) + 32) if "A" <= c <= "Z" else c for c in v)
    if mode == "upper":
        return "".join(chr(ord(c) - 32) if "a" <= c <= "z" else c for c in v)
    return v


def to_scaled(v: str, places: int) -> int | None:
    m = re.fullmatch(r"([+-]?)([0-9]+)(?:\.([0-9]+))?", v)
    if not m:
        return None
    frac = m.group(3) or ""
    digits = m.group(2) + (frac + "0" * places)[:places]
    value = int(digits)
    if len(frac) > places and frac[places] >= "5":
        value += 1
    return -value if m.group(1) == "-" else value


def from_scaled(n: int, places: int) -> str:
    sign = "-" if n < 0 else ""
    s = str(abs(n)).rjust(places + 1, "0")
    return sign + (s if places == 0 else s[:-places] + "." + s[-places:])


def is_leap(y: int) -> bool:
    return y % 4 == 0 and (y % 100 != 0 or y % 400 == 0)


def to_date(v: str) -> str | None:
    m = re.fullmatch(r"([0-9]{4})[-/]([0-9]{2})[-/]([0-9]{2})", v)
    if m and v[4] == v[7]:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    else:
        m = re.fullmatch(r"([0-9]{2})\.([0-9]{2})\.([0-9]{4})", v)
        if not m:
            return None
        d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if y < 1 or not 1 <= mo <= 12 or d < 1:
        return None
    days = [31, 29 if is_leap(y) else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]
    if d > days:
        return None
    return f"{y:04d}-{mo:02d}-{d:02d}"


def cell(col: dict[str, Any], raw: str) -> tuple[str | None, str | None]:
    """(value, problem)."""
    v = strip(raw)
    if v == "":
        return (None, "missing") if col["required"] else ("", None)
    t = col["type"]
    if t == "string":
        v = ascii_case(re.sub(r"[ \t]+", " ", v), col.get("case"))
        return ("'" + v if v.startswith(FORMULA_START) else v), None
    if t == "integer":
        if not re.fullmatch(r"[+-]?[0-9]+", v):
            return None, "format"
        return str(int(v)), None
    if t == "decimal":
        n = to_scaled(v, col["decimals"])
        return (None, "format") if n is None else (from_scaled(n, col["decimals"]), None)
    d = to_date(v)
    return (None, "format") if d is None else (d, None)


def validate_recipe(recipe: dict[str, Any], header: list[str]) -> None:
    cols = recipe["columns"]
    names = [c["name"] for c in cols]
    if len(set(names)) != len(names):
        raise Unprocessable("duplicate column name")
    for c in cols:
        if c["source"] not in header:
            raise Unprocessable(f"missing source column {c['source']}")
        if (c["type"] == "decimal") != ("decimals" in c):
            raise Unprocessable("decimals only and always for decimal columns")
        if c["type"] != "string" and c.get("case", "none") != "none":
            raise Unprocessable("case only for string columns")
    by = {c["name"]: c for c in cols}
    for k in recipe["keyColumns"]:
        if k not in by or not by[k]["required"]:
            raise Unprocessable(f"bad key column {k}")
    for t in recipe["totals"]:
        if t not in by or by[t]["type"] not in ("integer", "decimal"):
            raise Unprocessable(f"bad total column {t}")


def quote(v: str) -> str:
    return '"' + v.replace('"', '""') + '"' if any(c in v for c in ',"\n') else v


def transform(agreement_input: dict[str, Any]) -> dict[str, Any]:
    """Returns {"csv": str, "mapping": dict, "report": dict}. Raises Unprocessable."""
    recipe = agreement_input["recipe"]
    recs = records(agreement_input["dataset"]["content"])
    if not recs:
        raise Unprocessable("no header")
    header = [strip(h) for h in recs[0]]
    if len(set(header)) != len(header):
        raise Unprocessable("duplicate header")
    validate_recipe(recipe, header)
    cols = recipe["columns"]
    names = [c["name"] for c in cols]
    key_pos = [names.index(k) for k in recipe["keyColumns"]]

    kept: list[list[str]] = []
    mapping: list[dict[str, Any]] = []
    seen: dict[tuple[str, ...], int] = {}
    dup = bad = 0
    for number, fields in enumerate(recs[1:], start=1):
        if len(fields) != len(header):
            bad += 1
            mapping.append({"input": number, "output": None, "status": "invalid", "column": None, "problem": "field_count"})
            continue
        values: list[str] = []
        problem = None
        for c in cols:
            value, problem = cell(c, fields[header.index(c["source"])])
            if problem:
                bad += 1
                mapping.append({"input": number, "output": None, "status": "invalid", "column": c["name"], "problem": problem})
                break
            values.append(value)
        if problem:
            continue
        key = tuple(values[i] for i in key_pos)
        if key in seen:
            dup += 1
            mapping.append({"input": number, "output": None, "status": "duplicate", "duplicateOf": seen[key]})
            continue
        seen[key] = number
        kept.append(values)
        mapping.append({"input": number, "output": len(kept), "status": "kept"})

    totals = {}
    for t in recipe["totals"]:
        col = next(c for c in cols if c["name"] == t)
        places = col.get("decimals", 0) if col["type"] == "decimal" else 0
        i = names.index(t)
        totals[t] = from_scaled(sum(to_scaled(r[i], places) for r in kept if r[i] != ""), places)

    csv = "".join(",".join(quote(v) for v in r) + "\n" for r in [names, *kept])
    return {
        "csv": csv,
        "mapping": {"type": "fedora.data-transform-mapping", "schemaVersion": "1.0", "rows": mapping},
        "report": {
            "type": "fedora.data-transform-report",
            "schemaVersion": "1.0",
            "recipe": "normalize-dedupe-v1",
            "inputRows": len(recs) - 1,
            "outputRows": len(kept),
            "duplicates": dup,
            "invalid": bad,
            "totals": totals,
        },
    }


if __name__ == "__main__":
    import sys

    def run(i):
        try:
            return transform(i)
        except Unprocessable as e:
            return {"unprocessable": str(e)}

    data = json.load(sys.stdin)
    print(json.dumps([run(i) for i in data] if isinstance(data, list) else run(data)))
