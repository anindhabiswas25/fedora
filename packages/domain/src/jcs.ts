/**
 * RFC 8785 JSON Canonicalization Scheme (PRD §08, ADR-003).
 *
 * - Object keys are sorted by UTF-16 code units, which is JavaScript's default string ordering.
 * - Numbers are serialized with the ECMAScript Number-to-string algorithm, which RFC 8785 adopts.
 *   NaN and Infinity are rejected.
 * - Strings use JSON.stringify escaping. Lone surrogates are rejected, because RFC 8785 inputs
 *   must be I-JSON.
 * - Only plain JSON values are accepted: no undefined, bigint, functions, Dates or class instances.
 */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function serializeString(value: string): string {
  if (LONE_SURROGATE.test(value)) throw new TypeError("JCS: string contains a lone surrogate");
  return JSON.stringify(value);
}

function serialize(value: unknown, path: string): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new TypeError(`JCS: non-finite number at ${path}`);
      return JSON.stringify(value);
    case "string":
      return serializeString(value);
    case "object": {
      if (Array.isArray(value)) {
        return `[${value.map((item, i) => serialize(item, `${path}[${i}]`)).join(",")}]`;
      }
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        throw new TypeError(`JCS: non-plain object at ${path}`);
      }
      const keys = Object.keys(value).sort();
      const members = keys.map((key) => {
        const member = (value as Record<string, unknown>)[key];
        return `${serializeString(key)}:${serialize(member, `${path}.${key}`)}`;
      });
      return `{${members.join(",")}}`;
    }
    default:
      throw new TypeError(`JCS: unsupported ${typeof value} at ${path}`);
  }
}

/** Canonical JSON text. */
export function canonicalize(value: unknown): string {
  return serialize(value, "$");
}

/** Canonical JSON as UTF-8 bytes; these exact bytes are what gets hashed and stored. */
export function canonicalBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(canonicalize(value));
}
