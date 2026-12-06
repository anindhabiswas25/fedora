/** Synthetic datasets for compute-replay-v1 (invented values; no real person or company). */
import type { ComputeInput } from "./compute.ts";

const SALES = [
  ["north", "120.50", "3"],
  ["south", "80", "1"],
  ["north", "99.995", "2"],
  ["east", "", "4"],
  ["south", "-15.25", "1"],
  ["", "10", "1"],
  ["east", "42.125", null],
  ["north", "0.004", "7"],
] as const;

const rows = SALES.map(([region, amount, units]) => ({ region, amount, units }));

export const SALES_STATS: ComputeInput = {
  computation: "stats-v1",
  scale: 4,
  dataset: { rows },
  params: { columns: ["amount", "units"] },
};

export const SALES_BY_REGION: ComputeInput = {
  computation: "group-sum-v1",
  scale: 2,
  dataset: { rows },
  params: { groupBy: "region", sum: ["amount", "units"] },
};

/** Odd count, negative values and a column with no values at all. */
export const SENSOR_STATS: ComputeInput = {
  computation: "stats-v1",
  scale: 6,
  dataset: {
    rows: [
      { t: "-3.5", h: "" },
      { t: "1.25", h: null },
      { t: "7", h: "" },
      { t: "2.00000001", h: "" },
      { t: "-0.75", h: "" },
    ],
  },
  params: { columns: ["t", "h"] },
};
