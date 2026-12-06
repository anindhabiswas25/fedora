"""compute-replay-v1 computations (stats-v1, group-sum-v1): the reference provider's own implementation.

Written separately from the evaluator's TypeScript (categories/compute-batch/src/compute.ts) from the same
specification (categories/compute-batch/README.md). Exact arithmetic with Python's fractions; standard
library only.
"""

import json
import re
from fractions import Fraction
from math import floor, isqrt

NUM = re.compile(r"-?[0-9]{1,30}(\.[0-9]{1,8})?")


class Unprocessable(Exception):
    pass


def parse(v: str) -> Fraction:
    if not NUM.fullmatch(v):
        raise Unprocessable(f"not a decimal: {v[:40]!r}")
    return Fraction(v)


def rnd(x: Fraction, scale: int) -> str:
    """Round half away from zero to `scale` places."""
    q = abs(x) * 10**scale
    n = floor(q + Fraction(1, 2))
    if n == 0:
        return format_int(0, scale)
    return ("-" if x < 0 else "") + format_int(n, scale)


def format_int(n: int, scale: int) -> str:
    s = str(n).rjust(scale + 1, "0")
    return s if scale == 0 else s[:-scale] + "." + s[-scale:]


def present(v) -> bool:
    return v is not None and v != ""


def stats(xs: list[Fraction], scale: int) -> dict:
    if not xs:
        return {k: None for k in ("sum", "min", "max", "mean", "median", "variance", "stddev")} | {"count": 0}
    n = len(xs)
    s = sorted(xs)
    mean = sum(xs) / n
    median = s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2
    var = sum((x - mean) ** 2 for x in xs) / n
    scaled_var = var * 10 ** (2 * scale)
    return {
        "count": n,
        "sum": rnd(sum(xs), scale),
        "min": rnd(s[0], scale),
        "max": rnd(s[-1], scale),
        "mean": rnd(mean, scale),
        "median": rnd(median, scale),
        "variance": rnd(var, scale),
        "stddev": format_int(isqrt(scaled_var.numerator // scaled_var.denominator), scale),
    }


def compute(inp: dict) -> dict:
    rows = inp["dataset"]["rows"]
    scale = inp["scale"]
    if not (isinstance(scale, int) and 0 <= scale <= 8):
        raise Unprocessable("scale")
    p = inp["params"]
    if inp["computation"] == "stats-v1":
        cols = p.get("columns")
        if not cols:
            raise Unprocessable("stats-v1 needs columns")
        results = {"columns": {c: stats([parse(r[c]) for r in rows if present(r.get(c))], scale) for c in cols}}
    elif inp["computation"] == "group-sum-v1":
        by, sums = p.get("groupBy"), p.get("sum")
        if not isinstance(by, str) or not sums:
            raise Unprocessable("group-sum-v1 needs groupBy and sum")
        groups: dict[str, dict] = {}
        skipped = 0
        for r in rows:
            k = r.get(by)
            if not present(k):
                skipped += 1
                continue
            g = groups.setdefault(k, {"count": 0, "sums": {c: Fraction(0) for c in sums}})
            g["count"] += 1
            for c in sums:
                if present(r.get(c)):
                    g["sums"][c] += parse(r[c])
        results = {
            "groups": [
                {"key": k, "count": groups[k]["count"], "sums": {c: rnd(groups[k]["sums"][c], scale) for c in sums}}
                for k in sorted(groups, key=lambda s: s.encode("utf-8"))
            ],
            "skipped": skipped,
        }
    else:
        raise Unprocessable("unknown computation")
    return {
        "type": "fedora.compute-results",
        "schemaVersion": "1.0",
        "computation": inp["computation"],
        "scale": scale,
        "inputRows": len(rows),
        "results": results,
    }


if __name__ == "__main__":
    import sys

    def run(i):
        try:
            return compute(i)
        except Unprocessable as e:
            return {"unprocessable": str(e)}

    data = json.load(sys.stdin)
    print(json.dumps([run(i) for i in data] if isinstance(data, list) else run(data)))
