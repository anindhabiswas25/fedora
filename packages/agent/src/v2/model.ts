import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";

/**
 * Provider-neutral model access for the AI layer (plan Step 10; PRD v2 §15). A model only turns text into
 * a JSON object that matches a schema; everything it returns is untrusted, validated again and resolved by
 * policy outside it. No model gets a key, an address to pay, a tool to call or the power to approve.
 */
export interface ModelRequest {
  /** Stable instructions (frozen per planner version). */
  system: string;
  /** The untrusted request and the context the model may choose from. */
  user: string;
  /** JSON Schema of the only output accepted. */
  schema: Record<string, unknown>;
  /** Output ceiling for this call. */
  maxTokens: number;
}

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ModelResult {
  /** Parsed JSON, or the raw text when it did not parse (the caller refuses it). */
  output: unknown;
  usage: ModelUsage;
  /** "end_turn", "max_tokens", "refusal", ... as reported by the provider. */
  stopReason: string | null;
}

export interface ModelClient {
  /** Provider name, e.g. "anthropic". */
  provider: string;
  /** Exact model identifier, frozen per run. */
  model: string;
  complete(req: ModelRequest, signal?: AbortSignal): Promise<ModelResult>;
}

/** The default model for the planner: the smallest current Claude model, kept configurable. */
export const DEFAULT_PLANNER_MODEL = "claude-haiku-5-5";

/**
 * Claude through the official SDK, with structured JSON output (output_config.format) and low effort:
 * planning is a short classification task. The key is passed in by the caller (read from `.secrets/`),
 * never logged.
 */
export function claudeModel(o: {
  apiKey: string;
  model?: string;
  timeoutMs?: number;
  maxRetries?: number;
}): ModelClient {
  const client = new Anthropic({
    apiKey: o.apiKey,
    timeout: o.timeoutMs ?? 60_000,
    maxRetries: o.maxRetries ?? 1,
  });
  const model = o.model ?? DEFAULT_PLANNER_MODEL;
  return {
    provider: "anthropic",
    model,
    async complete(req, signal) {
      const r = await client.messages.create(
        {
          model,
          max_tokens: req.maxTokens,
          system: req.system,
          messages: [{ role: "user", content: req.user }],
          output_config: { effort: "low", format: { type: "json_schema", schema: req.schema } },
        },
        signal ? { signal } : {},
      );
      const text = r.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");
      let output: unknown = text;
      try {
        output = JSON.parse(text);
      } catch {
        // left as text: the planner refuses anything that is not a valid object
      }
      return {
        output,
        usage: { inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens },
        stopReason: r.stop_reason ?? null,
      };
    },
  };
}

/** Recordings are keyed by everything that determines the answer. */
export function recordingKey(model: string, req: ModelRequest): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        model,
        system: req.system,
        user: req.user,
        schema: req.schema,
        max: req.maxTokens,
      }),
    )
    .digest("hex")
    .slice(0, 32);
}

interface Recording {
  key: string;
  model: string;
  recordedAt: string;
  result: ModelResult;
}

/**
 * Replays recorded model answers from `dir` (one JSON file per request). With `live` it calls the inner
 * model only for requests that have no recording yet and saves the answer, so each request is paid for
 * once. Without `live`, a missing recording is an error: tests never reach the network by accident.
 */
export function recordedModel(o: {
  dir: string;
  model: string;
  live?: ModelClient;
}): ModelClient & {
  /** Live calls made through this client (zero in replay). */
  liveCalls(): { calls: number; usage: ModelUsage };
} {
  let calls = 0;
  const usage: ModelUsage = { inputTokens: 0, outputTokens: 0 };
  return {
    provider: o.live?.provider ?? "recorded",
    model: o.model,
    liveCalls: () => ({ calls, usage: { ...usage } }),
    async complete(req, signal) {
      const key = recordingKey(o.model, req);
      const file = path.join(o.dir, `${key}.json`);
      if (existsSync(file)) return (JSON.parse(readFileSync(file, "utf8")) as Recording).result;
      if (!o.live)
        throw new Error(
          `no recorded model answer ${key} in ${o.dir}; record it with FEDORA_LIVE_LLM=1`,
        );
      const result = await o.live.complete(req, signal);
      calls++;
      usage.inputTokens += result.usage.inputTokens;
      usage.outputTokens += result.usage.outputTokens;
      mkdirSync(o.dir, { recursive: true });
      const rec: Recording = { key, model: o.model, recordedAt: new Date().toISOString(), result };
      writeFileSync(file, `${JSON.stringify(rec, null, 2)}\n`);
      return result;
    },
  };
}

/** Reads the API key from a secrets file; null when absent. Never prints it. */
export function readApiKey(file: string): string | null {
  if (!existsSync(file)) return null;
  const k = readFileSync(file, "utf8").trim();
  return k.length > 0 ? k : null;
}
