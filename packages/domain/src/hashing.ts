import { createHash } from "node:crypto";

/**
 * Hash labelling (PRD §08, ADR-003). File digests are SHA-256 and always carry a "sha256:" prefix.
 * EVM commitments are keccak256 and are plain 0x-hex (see @fedora/qday). The two forms are not
 * interchangeable, and the prefix makes that visible.
 */
export type Sha256Label = `sha256:${string}`;

const SHA256_LABEL = /^sha256:[0-9a-f]{64}$/;

export function isSha256Label(value: unknown): value is Sha256Label {
  return typeof value === "string" && SHA256_LABEL.test(value);
}

/** SHA-256 of the exact bytes, labelled. */
export function sha256Label(bytes: Uint8Array | string): Sha256Label {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  return `sha256:${createHash("sha256").update(data).digest("hex")}`;
}
