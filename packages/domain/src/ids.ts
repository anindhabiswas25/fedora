import { randomBytes } from "node:crypto";

const BYTES32 = /^0x[0-9a-f]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export type Hex32 = `0x${string}`;

export function isBytes32(value: unknown): value is Hex32 {
  return typeof value === "string" && BYTES32.test(value);
}

export function isAddress(value: unknown): value is `0x${string}` {
  return typeof value === "string" && ADDRESS.test(value);
}

/** Random 32 bytes, lowercase hex. Used for on-chain jobId and mandateId (PRD §08). */
export function randomBytes32(): Hex32 {
  return `0x${randomBytes(32).toString("hex")}`;
}

/** Random commitment salt (256-bit, above the PRD minimum of 128-bit), lowercase hex. */
export function randomSalt(): Hex32 {
  return randomBytes32();
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** ULID: 48-bit millisecond time plus 80 random bits, lexicographically sortable (internal IDs, PRD §23). */
export function ulid(now: number = Date.now()): string {
  if (!Number.isSafeInteger(now) || now < 0 || now > 2 ** 48 - 1)
    throw new RangeError("bad ULID time");
  let time = "";
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const random = randomBytes(10);
  let bits = 0n;
  for (const byte of random) bits = (bits << 8n) | BigInt(byte);
  let rand = "";
  for (let i = 0; i < 16; i++) {
    rand = CROCKFORD[Number(bits & 31n)] + rand;
    bits >>= 5n;
  }
  return time + rand;
}

export type IdPrefix =
  | "org"
  | "usr"
  | "prn"
  | "prv"
  | "svc"
  | "sv"
  | "qual"
  | "trial"
  | "tgt"
  | "quote"
  | "exec"
  | "evt"
  | "req"
  | "chl"
  | "wb"
  | "mdt"
  | "job"
  | "eval"
  | "pv"
  | "sin"
  | "rev"
  | "sch"
  | "srun"
  | "wf"
  | "wrun"
  | "exp"
  | "inv"
  | "evr"
  | "lse";

/** Prefixed internal ID, e.g. "svc_01JABC...". The prefix makes the ID type obvious in logs and APIs. */
export function newId(prefix: IdPrefix): string {
  return `${prefix}_${ulid()}`;
}
