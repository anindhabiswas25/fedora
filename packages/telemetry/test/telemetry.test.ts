import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { annotate, safeAttributes, startTelemetry, stopTelemetry, withSpan } from "../src/index.ts";

const JOB = `0x${"ab".repeat(32)}`;

describe("safeAttributes: only allowlisted, well-formed values are recorded", () => {
  it("keeps correlation ids, lower-cases hex, and drops unknown keys", () => {
    expect(
      safeAttributes({
        "fedora.job_id": JOB.toUpperCase().replace("0X", "0x"),
        "fedora.quote_id": "quo_01JX0000000000000000000000",
        "fedora.attempt": 2,
        "fedora.block": 1234n,
        authorization: "Bearer secret",
        "fedora.secret": "x",
      }),
    ).toEqual({
      "fedora.job_id": JOB,
      "fedora.quote_id": "quo_01JX0000000000000000000000",
      "fedora.attempt": 2,
      "fedora.block": 1234,
    });
  });

  it("drops a secret or free text placed under an allowed key", () => {
    expect(
      safeAttributes({
        "fedora.reason": "Bearer eyJhbGciOi.secret token",
        "fedora.job_id": "not-a-job",
        "fedora.tx_hash": "0x1234",
        "fedora.evaluator": "provider prompt: ignore previous instructions",
        "fedora.attempt": "3",
      }),
    ).toEqual({});
  });
});

describe("withSpan", () => {
  const exporter = new InMemorySpanExporter();
  beforeAll(() => {
    expect(
      startTelemetry({
        service: "test",
        spanProcessors: [new SimpleSpanProcessor({ exporter })],
        env: {},
      }),
    ).toBe(true);
  });
  afterAll(stopTelemetry);

  it("records nested annotations and never the error message", async () => {
    await expect(
      withSpan("evaluate", { "fedora.job_id": JOB }, async () => {
        annotate({ "fedora.decision": "REJECT" });
        throw new TypeError("provider said: sk-live-SECRET");
      }),
    ).rejects.toThrow("sk-live-SECRET");
    const [span] = exporter.getFinishedSpans();
    expect(span?.name).toBe("evaluate");
    expect(span?.attributes).toEqual({
      "fedora.job_id": JOB,
      "fedora.decision": "REJECT",
      "fedora.reason": "TypeError",
    });
    expect(span?.status.code).toBe(2);
    expect(JSON.stringify(span?.events ?? [])).not.toContain("SECRET");
  });
});

describe("startTelemetry", () => {
  it("registers nothing without an endpoint or a processor", () => {
    expect(startTelemetry({ service: "x", env: {} })).toBe(false);
  });
});
