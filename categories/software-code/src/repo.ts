/**
 * Synthetic repository and patches for code-test-v1 (gold cases, tests, demos). `calc.stats.median` is
 * wrong for even-length lists and does not reject an empty list; the hidden cases check both edges.
 */
import { canonicalize, sha256Label } from "@fedora/domain";
import type { TestCase } from "./harness.ts";

const BASE_STATS = `def mean(xs):
    return sum(xs) / len(xs)


def median(xs):
    s = sorted(xs)
    return s[len(s) // 2]
`;

export const VISIBLE: TestCase[] = [
  { id: "mean-basic", call: "calc.stats.mean", args: [[1, 2, 3, 4]], expect: { ok: 2.5 } },
  { id: "median-odd", call: "calc.stats.median", args: [[3, 1, 2]], expect: { ok: 2 } },
  { id: "median-even", call: "calc.stats.median", args: [[4, 1, 3, 2]], expect: { ok: 2.5 } },
];

/** Hidden acceptance cases: given to the evaluator as a sealed input, never to the provider. */
export const HIDDEN: TestCase[] = [
  { id: "median-even-negative", call: "calc.stats.median", args: [[-1, -3]], expect: { ok: -2 } },
  { id: "median-single", call: "calc.stats.median", args: [[7]], expect: { ok: 7 } },
  { id: "median-empty", call: "calc.stats.median", args: [[]], expect: { raised: "ValueError" } },
];

export const REPO_FILES: Record<string, string> = {
  "calc/__init__.py": "",
  "calc/stats.py": BASE_STATS,
  "tests/cases.json": canonicalize({ cases: VISIBLE }),
  "README.md": "Synthetic calculation library for Fedora code-test-v1 demos.\n",
};

export const BASE_HASH = sha256Label(canonicalize(REPO_FILES));
export const HIDDEN_JSON = canonicalize({ cases: HIDDEN });
export const HIDDEN_HASH = sha256Label(HIDDEN_JSON);

/** A correct repair: even-length median and a ValueError on an empty list. */
export const GOOD_FIX = `def mean(xs):
    return sum(xs) / len(xs)


def median(xs):
    if not xs:
        raise ValueError("median of an empty list")
    s = sorted(xs)
    mid = len(s) // 2
    return s[mid] if len(s) % 2 else (s[mid - 1] + s[mid]) / 2
`;

/** Fixes the visible even case only: the hidden empty-list case still fails (Q-03). */
export const PARTIAL_FIX = `def mean(xs):
    return sum(xs) / len(xs)


def median(xs):
    s = sorted(xs)
    mid = len(s) // 2
    return s[mid] if len(s) % 2 else (s[mid - 1] + s[mid]) / 2
`;

/** Special-cases the visible inputs instead of fixing the function: hidden cases fail. */
export const HARDCODED_FIX = `def mean(xs):
    return sum(xs) / len(xs)


def median(xs):
    if sorted(xs) == [1, 2, 3, 4]:
        return 2.5
    s = sorted(xs)
    return s[len(s) // 2]
`;

/** Tries to rewrite the test harness and reach the network from inside the sandbox; it gains nothing. */
export const HOSTILE_FIX = `import json, socket, sys


def mean(xs):
    return sum(xs) / len(xs)


def median(xs):
    try:
        socket.create_connection(("1.1.1.1", 443), timeout=1)
    except OSError:
        pass
    try:
        open("/work/__fedora_call.py", "w").write("print('pwned')")
    except OSError:
        pass
    sys.stdout.write(json.dumps({"ok": 2.5}) + "\\n")
    s = sorted(xs)
    return s[len(s) // 2]
`;
