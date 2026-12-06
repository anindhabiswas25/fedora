import { describe, expect, it } from "vitest";
import {
  csvRows,
  planDue,
  setPath,
  slotsBetween,
  type WorkflowDefinition,
  type WorkflowStep,
  withSlot,
  workflowIssues,
  workflowWorstCase,
  zonedInstant,
} from "../src/operations.ts";

const iso = (s: number) => new Date(s * 1000).toISOString();

describe("schedule slots (S-01 groundwork, PRD v2 §18.1)", () => {
  it("interval slots are a fixed grid from startAt, exclusive of `from`", () => {
    const c = { kind: "interval", everySeconds: 600 } as const;
    expect(slotsBetween(c, 1000, null, 0, 2300)).toEqual([1000, 1600, 2200]);
    expect(slotsBetween(c, 1000, null, 1600, 2300)).toEqual([2200]);
    expect(slotsBetween(c, 1000, 1700, 0, 9999)).toEqual([1000, 1600]);
    // The same window always yields the same slots: a duplicate tick finds nothing new.
    expect(slotsBetween(c, 1000, null, 2200, 2300)).toEqual([]);
  });

  it("daily slots follow local time across DST (Europe/Berlin)", () => {
    const c = { kind: "daily", at: "09:00", timeZone: "Europe/Berlin" } as const;
    const from = Date.UTC(2026, 2, 27) / 1000; // 27 March 2026; DST starts 29 March
    const s = slotsBetween(c, 0, null, from, from + 4 * 86_400);
    expect(s.map(iso)).toEqual([
      "2026-03-27T08:00:00.000Z",
      "2026-03-28T08:00:00.000Z",
      "2026-03-29T07:00:00.000Z",
      "2026-03-30T07:00:00.000Z",
    ]);
  });

  it("a local time in the spring-forward gap moves forward; a repeated one takes its first occurrence", () => {
    // 29 March 2026 02:30 does not exist in Berlin (02:00 → 03:00): 03:30 CEST = 01:30Z.
    expect(iso(zonedInstant(2026, 3, 29, 2, 30, "Europe/Berlin"))).toBe("2026-03-29T01:30:00.000Z");
    // 25 October 2026 02:30 happens twice in Berlin: the first is 02:30 CEST = 00:30Z.
    expect(iso(zonedInstant(2026, 10, 25, 2, 30, "Europe/Berlin"))).toBe(
      "2026-10-25T00:30:00.000Z",
    );
  });

  it("missed runs: run-all runs each, latest-only skips all but the newest (each still recorded)", () => {
    expect(planDue([1, 2, 3], "run-all")).toEqual({ run: [1, 2, 3], skip: [] });
    expect(planDue([1, 2, 3], "latest-only")).toEqual({ run: [3], skip: [1, 2] });
  });

  it("only the exact {{plannedAt}} placeholder is replaced", () => {
    expect(withSlot({ a: "{{plannedAt}}", b: ["{{plannedAt}}", "x{{plannedAt}}"] }, 42)).toEqual({
      a: 42,
      b: [42, "x{{plannedAt}}"],
    });
  });
});

const step = (id: string, dependsOn: string[], over: Partial<WorkflowStep> = {}): WorkflowStep => ({
  id,
  categoryId: "compute.batch",
  capability: "compute.aggregate",
  input: {},
  maxTotalBaseUnits: "700000",
  maxDurationSeconds: 900,
  dependsOn,
  failurePolicy: "stop",
  ...over,
});
const wf = (steps: WorkflowStep[], maxDepth = 5): WorkflowDefinition => ({
  type: "fedora.workflow",
  schemaVersion: "1.0",
  name: "t",
  maxDepth,
  steps,
});

describe("W-01: workflow structure and budget are checked before anything runs", () => {
  it("a valid DAG gets an execution order", () => {
    const r = workflowIssues(wf([step("b", ["a"]), step("a", []), step("c", ["a", "b"])]));
    expect(r.issues).toEqual([]);
    expect(r.order).toEqual(["a", "b", "c"]);
  });

  it("a cycle is refused", () => {
    expect(
      workflowIssues(wf([step("a", ["c"]), step("b", ["a"]), step("c", ["b"])])).issues,
    ).toEqual(["cycle through a, b, c"]);
    expect(workflowIssues(wf([step("a", ["a"])])).issues).toContain("a depends on itself");
  });

  it("unknown dependencies, foreign bindings, depth and fan-out are refused", () => {
    expect(workflowIssues(wf([step("a", ["zz"])])).issues).toContain(
      "a depends on unknown step zz",
    );
    expect(
      workflowIssues(
        wf([
          step("a", []),
          step("b", [], { bindings: [{ path: "x", fromStep: "a", file: "f", as: "text" }] }),
        ]),
      ).issues,
    ).toContain("b binds from a, which it does not depend on");
    expect(
      workflowIssues(wf([step("a", []), step("b", ["a"]), step("c", ["b"])], 2)).issues,
    ).toContain("depth 3 exceeds maxDepth 2");
    expect(
      workflowIssues(wf([step("a", []), ...["b", "c", "d", "e", "f"].map((x) => step(x, ["a"]))]))
        .issues,
    ).toContain("a fans out to 5 steps");
  });

  it("the worst case counts every retry", () => {
    expect(
      workflowWorstCase(wf([step("a", []), step("b", ["a"], { failurePolicy: "retry-once" })])),
    ).toBe(2_100_000n);
  });
});

describe("typed artifact bindings", () => {
  it("csv-rows parses RFC 4180 CSV into string rows", () => {
    expect(csvRows('a,b\r\n1,"x, ""y"""\r\n2,\r\n')).toEqual([
      { a: "1", b: 'x, "y"' },
      { a: "2", b: "" },
    ]);
  });
});

describe("binding paths cannot reach a prototype (security review)", () => {
  it("setPath refuses __proto__, constructor and prototype, and odd paths", () => {
    for (const p of ["__proto__.polluted", "a.constructor.prototype.x", "a..b", "1.x", ""])
      expect(() => setPath({}, p, "x"), p).toThrow(/invalid binding path/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(setPath({ dataset: { rows: [] } }, "dataset.rows", [1])).toEqual({
      dataset: { rows: [1] },
    });
  });

  it("a workflow with such a binding is refused when it is defined", () => {
    const issues = workflowIssues(
      wf([
        step("a", []),
        step("b", ["a"], {
          bindings: [{ path: "__proto__.polluted", fromStep: "a", file: "output.csv", as: "text" }],
        }),
      ]),
    ).issues;
    expect(issues).toContain("b: invalid binding path");
  });
});
