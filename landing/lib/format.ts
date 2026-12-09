/** Formatting that never uses floating point for money (AGENTS.md: bigint base units in code). */

export const TUSD8_DECIMALS = 6;
export const EXPLORER = process.env.NEXT_PUBLIC_QDAY_EXPLORER ?? "https://explorer-test.qday.info";
export const CHAIN_ID = Number(process.env.NEXT_PUBLIC_CHAIN_ID ?? 44005);
/** Named from the configured chain, so a local devnet is never labelled as Aevum. */
export const CHAIN_NAME =
  CHAIN_ID === 44005 ? "QDay Aevum testnet" : CHAIN_ID === 31337 ? "Local devnet" : `Test chain ${CHAIN_ID}`;

/** "200000" (base units) → "0.200000". Throws on anything that is not a non-negative integer string. */
export function baseUnitsToDecimal(value: string | bigint, decimals = TUSD8_DECIMALS): string {
  const v = typeof value === "bigint" ? value : parseBaseUnits(value);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const s = abs.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals);
  return `${neg ? "-" : ""}${whole}${decimals ? `.${frac}` : ""}`;
}

/** Trims trailing zeros to at least three decimals: 0.200000 → 0.200, 1.396000 → 1.396. */
export function displayAmount(value: string | bigint, decimals = TUSD8_DECIMALS): string {
  const d = baseUnitsToDecimal(value, decimals);
  const [w, f = ""] = d.split(".");
  let frac = f.replace(/0+$/, "");
  if (frac.length < 3) frac = frac.padEnd(Math.min(3, decimals), "0");
  return frac ? `${w}.${frac}` : (w ?? "0");
}

export function parseBaseUnits(s: string): bigint {
  if (!/^(0|[1-9][0-9]{0,77})$/.test(s)) throw new Error(`not base units: ${s}`);
  return BigInt(s);
}

/** "0.25" → 250000n for a 6-decimal token. Rejects more precision than the token has. */
export function decimalToBaseUnits(input: string, decimals = TUSD8_DECIMALS): bigint {
  const s = input.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error("Enter a number such as 0.25");
  const [w = "0", f = ""] = s.split(".");
  if (f.length > decimals) throw new Error(`At most ${decimals} decimal places`);
  return BigInt(w) * 10n ** BigInt(decimals) + BigInt(f.padEnd(decimals, "0") || "0");
}

export function shortHash(h: string | null | undefined, head = 6, tail = 4): string {
  if (!h) return "—";
  return h.length <= head + tail + 2 ? h : `${h.slice(0, head + 2)}…${h.slice(-tail)}`;
}

export const explorerTx = (h: string) => `${EXPLORER}/tx/${h}`;
export const explorerAddress = (a: string) => `${EXPLORER}/address/${a}`;
export const isTxHash = (h: unknown): h is string => typeof h === "string" && /^0x[0-9a-fA-F]{64}$/.test(h);

/** ISO or Unix seconds → "7 Dec 2026, 14:05 UTC". Always shows UTC so audit times are unambiguous. */
export function utc(t: string | number | null | undefined): string {
  if (t === null || t === undefined || t === "") return "—";
  const d = typeof t === "number" ? new Date(t * 1000) : new Date(t);
  if (Number.isNaN(d.getTime())) return String(t);
  return `${d.toLocaleString("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })} UTC`;
}

export function relative(t: string | number, now = Date.now()): string {
  const ms = (typeof t === "number" ? t * 1000 : new Date(t).getTime()) - now;
  const abs = Math.abs(ms);
  const unit: [Intl.RelativeTimeFormatUnit, number][] = [
    ["day", 86_400_000],
    ["hour", 3_600_000],
    ["minute", 60_000],
    ["second", 1000],
  ];
  const fmt = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  for (const [u, size] of unit) if (abs >= size || u === "second") return fmt.format(Math.round(ms / size), u);
  return "";
}

/** The PRD's status vocabulary (AGENTS.md "Status honesty"), as a badge tone and plain words. */
export function statusTone(label: string): "ok" | "info" | "warn" | "bad" | "plan" | "violet" {
  switch (label.toUpperCase()) {
    case "ACTIVE_TESTNET":
    case "APPROVED_PILOT":
    case "ACTIVE":
    case "COMPLETED":
    case "ACCEPT":
    case "ACCEPTED":
    case "SIGNED":
    case "PAID":
    case "DECIDED":
      return "ok";
    case "TESTED_AEVUM":
    case "FUNDED":
    case "SUBMITTED":
    case "DISPATCHED":
    case "QUALIFIED":
      return "info";
    case "TESTED_LOCAL":
    case "IMPLEMENTED":
    case "FUNDING_PENDING":
    case "PENDING_SIGNATURE":
    case "OPEN":
    case "PENDING":
    case "INVITED":
    case "PAUSED":
      return "warn";
    case "REJECTED":
    case "REJECT":
    case "EXPIRED":
    case "DECLINED":
    case "SUSPENDED":
    case "REVOKED":
    case "RETIRED":
    case "CANCELLED":
    case "FAILED":
      return "bad";
    case "PLANNED":
      return "plan";
    default:
      return "violet";
  }
}

const WORDS: Record<string, string> = {
  ACTIVE_TESTNET: "Active on testnet",
  TESTED_AEVUM: "Tested on Aevum",
  TESTED_LOCAL: "Tested locally",
  IMPLEMENTED: "Implemented, not hireable",
  PLANNED: "Planned",
  APPROVED_PILOT: "Approved pilot",
  SUSPENDED: "Suspended",
  FUNDING_PENDING: "Funding pending",
  FUNDED: "Funded",
  SUBMITTED: "Delivery submitted",
  COMPLETED: "Delivery accepted",
  REJECTED: "Delivery rejected",
  EXPIRED: "Expired",
  PENDING_SIGNATURE: "Waiting for provider signature",
  SIGNED: "Quote ready",
  DECLINED: "Declined",
};
export const statusWords = (s: string) => WORDS[s.toUpperCase()] ?? s.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
