/**
 * Money rules (PRD §08, §09, §23): token amounts are unsigned integers in base units.
 * They travel as canonical decimal strings and are handled as bigint. JS `number` is never
 * used for money.
 */

export const MAX_UINT256 = (1n << 256n) - 1n;
export const TUSD8_DECIMALS = 6;

const CANONICAL_UINT = /^(0|[1-9][0-9]*)$/;

/** A canonical decimal string of an integer amount in base units, e.g. "2000000". */
export type BaseUnitsString = string;

export function isBaseUnitsString(value: unknown): value is BaseUnitsString {
  return typeof value === "string" && CANONICAL_UINT.test(value) && BigInt(value) <= MAX_UINT256;
}

/** Parses a canonical base-unit string. Rejects signs, leading zeros, decimals, whitespace and overflow. */
export function parseBaseUnits(value: string): bigint {
  if (!CANONICAL_UINT.test(value)) {
    throw new RangeError(`not a canonical base-unit integer string: ${JSON.stringify(value)}`);
  }
  const amount = BigInt(value);
  if (amount > MAX_UINT256) throw new RangeError("amount exceeds uint256");
  return amount;
}

export function formatBaseUnits(amount: bigint): BaseUnitsString {
  if (amount < 0n || amount > MAX_UINT256) throw new RangeError("amount outside uint256 range");
  return amount.toString(10);
}

/** Converts a human token amount such as "2.5" into base units. Excess precision is an error, not a rounding. */
export function parseTokenAmount(human: string, decimals: number): bigint {
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(human);
  if (!match) throw new RangeError(`invalid token amount: ${JSON.stringify(human)}`);
  const whole = match[1] ?? "0";
  const fraction = match[2] ?? "";
  if (fraction.length > decimals) {
    throw new RangeError(`amount has more than ${decimals} decimal places`);
  }
  return parseBaseUnits(
    formatBaseUnits(
      BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0"),
    ),
  );
}

/** Formats base units for display only. Trailing fractional zeros are trimmed. */
export function formatTokenAmount(amount: bigint, decimals: number): string {
  formatBaseUnits(amount);
  const base = 10n ** BigInt(decimals);
  const whole = amount / base;
  const fraction = (amount % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export interface FeeSplit {
  worker: BaseUnitsString;
  evaluator: BaseUnitsString;
  platform: BaseUnitsString;
}

/** Sum of a fee split; this sum is the job's gross reservation (PRD §09, SC-05 "sum fees = total"). */
export function totalFees(fees: FeeSplit): bigint {
  const total =
    parseBaseUnits(fees.worker) + parseBaseUnits(fees.evaluator) + parseBaseUnits(fees.platform);
  if (total === 0n) throw new RangeError("job total must be greater than zero");
  return parseBaseUnits(formatBaseUnits(total));
}

export type SettlementPath = "ACCEPTED" | "REJECTED" | "EXPIRED";

export interface SettlementAllocation {
  provider: bigint;
  evaluator: bigint;
  platform: bigint;
  refund: bigint;
}

/**
 * P0 settlement table (PRD §13). ACCEPT pays all three parties. REJECT pays only the evaluator
 * and refunds the rest. EXPIRED refunds everything. The Solidity escrow must match this exactly.
 */
export function settlementAllocation(fees: FeeSplit, path: SettlementPath): SettlementAllocation {
  const worker = parseBaseUnits(fees.worker);
  const evaluator = parseBaseUnits(fees.evaluator);
  const platform = parseBaseUnits(fees.platform);
  const total = totalFees(fees);
  switch (path) {
    case "ACCEPTED":
      return { provider: worker, evaluator, platform, refund: 0n };
    case "REJECTED":
      return { provider: 0n, evaluator, platform: 0n, refund: total - evaluator };
    case "EXPIRED":
      return { provider: 0n, evaluator: 0n, platform: 0n, refund: total };
  }
}
