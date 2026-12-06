/**
 * The reviewed call stub that runs inside the sandbox, one container per test case: import the module,
 * call the function with the case's arguments, print one JSON line. It never sees expected values; the
 * evaluator compares outside the sandbox. A patch can only cheat a hidden case by guessing it.
 */
import { canonicalize } from "@fedora/domain";

export const STUB_FILE = "__fedora_call.py";

export const STUB = [
  "import importlib, json, sys",
  "target, args = sys.argv[1], json.loads(sys.argv[2])",
  "module, _, fn = target.rpartition('.')",
  "try:",
  "    value = getattr(importlib.import_module(module), fn)(*args)",
  "    out = {'ok': value}",
  "except Exception as e:",
  "    out = {'raised': type(e).__name__}",
  "try:",
  "    line = json.dumps(out, sort_keys=True)",
  "except (TypeError, ValueError):",
  "    line = json.dumps({'unserializable': type(out.get('ok')).__name__})",
  "sys.stdout.write('\\n' + line + '\\n')",
  "",
].join("\n");

export interface TestCase {
  id: string;
  call: string;
  args: unknown[];
  expect: { ok: unknown } | { raised: string };
}

export const CALL_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}(\.[A-Za-z_][A-Za-z0-9_]{0,63}){1,4}$/;

/** A case is well-formed data: an id, a dotted call, JSON arguments, an expected value or exception. */
export function caseIssues(c: unknown): string | null {
  const t = c as TestCase;
  if (!t || typeof t !== "object") return "not an object";
  if (typeof t.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(t.id)) return "bad id";
  if (typeof t.call !== "string" || !CALL_PATTERN.test(t.call)) return `bad call in ${t.id}`;
  if (!Array.isArray(t.args) || canonicalize(t.args).length > 4096) return `bad args in ${t.id}`;
  const e = t.expect as Record<string, unknown>;
  if (
    !e ||
    typeof e !== "object" ||
    Object.keys(e).length !== 1 ||
    !("ok" in e || typeof e.raised === "string")
  )
    return `bad expect in ${t.id}`;
  return null;
}

/** The observed outcome from a container's stdout: its last line, as JSON; anything else is an error. */
export function observed(stdout: string): unknown {
  const last = stdout.trimEnd().split("\n").pop() ?? "";
  try {
    return JSON.parse(last);
  } catch {
    return { error: "no result" };
  }
}

export const sameOutcome = (got: unknown, expect: unknown) => {
  try {
    return canonicalize(got) === canonicalize(expect);
  } catch {
    return false;
  }
};
