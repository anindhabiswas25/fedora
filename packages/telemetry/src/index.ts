import {
  type Attributes,
  context,
  type Meter,
  metrics,
  type Span,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import {
  BatchSpanProcessor,
  type SpanExporter,
  type SpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";

/**
 * OpenTelemetry for every Fedora process (plan Step 16; PRD v2 §21 "correlation across intent, quote,
 * job, attempt, evaluator and tx hash").
 *
 * Correlation is by attribute, not by one trace: an intent, its quote, its funded job, each execution
 * attempt, the evaluator's verdict and every chain transaction carry the same `fedora.*` keys, so one
 * query on `fedora.job_id` returns the API request, the indexer projection, the dispatch, the evaluation
 * and the keeper's settle and claim transactions, whichever process emitted them.
 *
 * Redaction is by construction: only the keys in ATTRIBUTE_KEYS are ever recorded, and each value must
 * match its pattern (ids, hex hashes, addresses, small enums, numbers). A token, secret, prompt or raw
 * provider error cannot pass, whatever a caller puts in. Without OTEL_EXPORTER_OTLP_ENDPOINT nothing is
 * exported and every call is a no-op.
 */

const ID = /^[a-z][a-z0-9]*_[0-9A-Za-z]{10,40}$/; // newId(): prefix_ulid
const HEX32 = /^0x[0-9a-f]{64}$/;
const ADDRESS = /^0x[0-9a-f]{40}$/;
const CODE = /^[A-Za-z0-9_.:/-]{1,80}$/; // enums, reason codes, category and profile ids, routes
const ANY_ID = /^[A-Za-z0-9_.:-]{1,80}$/; // request ids and correlation ids (uuid, evt_…, block:…)

export const ATTRIBUTE_KEYS = {
  "fedora.correlation_id": ANY_ID,
  "fedora.intent_id": ID,
  "fedora.quote_id": ID,
  "fedora.job_id": HEX32,
  "fedora.job_row_id": ID,
  "fedora.attempt": "number",
  "fedora.execution_id": ID,
  "fedora.evaluator": ADDRESS,
  "fedora.tx_hash": HEX32,
  "fedora.tx_action": CODE,
  "fedora.category_id": CODE,
  "fedora.profile_id": CODE,
  "fedora.event_type": CODE,
  "fedora.decision": CODE,
  "fedora.reason": CODE,
  "fedora.status": CODE,
  "fedora.org_id": ID,
  "fedora.block": "number",
  "fedora.events": "number",
  "fedora.discrepancies": "number",
  "http.request.method": CODE,
  "http.route": CODE,
  "http.response.status_code": "number",
} as const satisfies Record<string, RegExp | "number">;

export type FedoraAttribute = keyof typeof ATTRIBUTE_KEYS;
export type FedoraAttributes = Partial<Record<FedoraAttribute, string | number | bigint | null>>;

/** Keeps only allowlisted keys whose values match their pattern; everything else is dropped. */
export function safeAttributes(input: Record<string, unknown>): Attributes {
  const out: Attributes = {};
  for (const [k, raw] of Object.entries(input)) {
    const rule = (ATTRIBUTE_KEYS as Record<string, RegExp | "number">)[k];
    if (!rule || raw === null || raw === undefined) continue;
    if (rule === "number") {
      const n = typeof raw === "bigint" ? Number(raw) : raw;
      if (typeof n === "number" && Number.isFinite(n)) out[k] = n;
      continue;
    }
    const v = typeof raw === "string" ? (HEX_LIKE.test(raw) ? raw.toLowerCase() : raw) : null;
    if (v !== null && rule.test(v)) out[k] = v;
  }
  return out;
}
const HEX_LIKE = /^0x[0-9a-fA-F]+$/;

const SCOPE = "fedora";
export const tracer = () => trace.getTracer(SCOPE);
export const meter = (): Meter => metrics.getMeter(SCOPE);

/** Sets correlation attributes on the active span (no-op when none is active). */
export function annotate(attrs: FedoraAttributes): void {
  trace.getActiveSpan()?.setAttributes(safeAttributes(attrs));
}

/**
 * Runs `fn` inside a span. The error message is never recorded (it may carry provider output or a
 * secret); only the error's class name, as `fedora.reason`.
 */
export async function withSpan<T>(
  name: string,
  attrs: FedoraAttributes,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  return tracer().startActiveSpan(name, { attributes: safeAttributes(attrs) }, async (span) => {
    try {
      const r = await fn(span);
      span.setStatus({ code: SpanStatusCode.OK });
      return r;
    } catch (e) {
      span.setAttributes(safeAttributes({ "fedora.reason": (e as Error)?.name ?? "Error" }));
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw e;
    } finally {
      span.end();
    }
  });
}

/** Starts a span that the caller ends (request hooks). */
export function startSpan(name: string, attrs: FedoraAttributes): Span {
  return tracer().startSpan(name, { attributes: safeAttributes(attrs) });
}

// ------------------------------------------------------------------ metrics (PRD v2 §21)

const instruments = new Map<string, unknown>();
function cached<T>(name: string, make: () => T): T {
  if (!instruments.has(name)) instruments.set(name, make());
  return instruments.get(name) as T;
}

/** Increments a counter. Attribute values pass the same allowlist as spans. */
export function count(name: MetricName, attrs: FedoraAttributes = {}, by = 1): void {
  cached(`c:${name}`, () => meter().createCounter(name)).add(by, safeAttributes(attrs));
}

/** Records a duration or lag in seconds. */
export function observe(name: MetricName, seconds: number, attrs: FedoraAttributes = {}): void {
  if (!Number.isFinite(seconds)) return;
  cached(`h:${name}`, () => meter().createHistogram(name, { unit: "s" })).record(
    seconds,
    safeAttributes(attrs),
  );
}

export type MetricName =
  | "fedora.queue.lag"
  | "fedora.provider.ack_time"
  | "fedora.evaluator.latency"
  | "fedora.evidence.failures"
  | "fedora.evaluations"
  | "fedora.chain.confirmation_delay"
  | "fedora.chain.reorgs"
  | "fedora.claims.paid"
  | "fedora.keeper.tx_failures"
  | "fedora.policy.denials"
  | "fedora.reconciliation.discrepancies";

// ------------------------------------------------------------------ setup

export interface TelemetryOptions {
  service: string;
  /** Extra span processors (tests pass an in-memory one). */
  spanProcessors?: SpanProcessor[];
  /** Explicit exporter; otherwise OTLP over HTTP when OTEL_EXPORTER_OTLP_ENDPOINT is set. */
  spanExporter?: SpanExporter;
  env?: NodeJS.ProcessEnv;
}

let active: { traces: TracerProvider; metrics: MeterProvider | null } | null = null;

/**
 * Registers the global tracer and meter providers once per process. Returns false (and registers
 * nothing) when there is nowhere to send telemetry, so a process without an endpoint pays nothing.
 */
export function startTelemetry(o: TelemetryOptions): boolean {
  if (active) return true;
  const env = o.env ?? process.env;
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const processors = [...(o.spanProcessors ?? [])];
  if (o.spanExporter) processors.push(new BatchSpanProcessor({ exporter: o.spanExporter }));
  else if (endpoint) processors.push(new BatchSpanProcessor({ exporter: new OTLPTraceExporter() }));
  if (processors.length === 0) return false;

  const resource = resourceFromAttributes({
    "service.name": env.OTEL_SERVICE_NAME ?? o.service,
    "deployment.environment.name": env.FEDORA_ENVIRONMENT ?? "local",
  });
  const traces = new TracerProvider({ resource, spanProcessors: processors });
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(traces);
  let meters: MeterProvider | null = null;
  if (endpoint) {
    meters = new MeterProvider({
      resource,
      readers: [
        new PeriodicExportingMetricReader({
          exporter: new OTLPMetricExporter(),
          exportIntervalMillis: 15_000,
        }),
      ],
    });
    metrics.setGlobalMeterProvider(meters);
  }
  active = { traces, metrics: meters };
  return true;
}

/** Flushes and shuts down (process exit, tests). */
export async function stopTelemetry(): Promise<void> {
  if (!active) return;
  const a = active;
  active = null;
  await a.traces.shutdown();
  await a.metrics?.shutdown();
  trace.disable();
  metrics.disable();
  context.disable();
  instruments.clear();
}
export type { Span } from "@opentelemetry/api";
export { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
