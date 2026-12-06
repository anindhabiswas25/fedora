/**
 * Host access to an approved candidate endpoint (evaluator and reference assessor). Not part of the
 * profile's codeHash. Requests go through netguard (public HTTPS only unless allowPrivate; pinned, no
 * redirects, capped body, timeout); only the candidate protocol's single path is ever requested.
 */
import { canonicalize } from "@fedora/domain";
import { guardedGet } from "@fedora/netguard";
import { responseIssues, type Task } from "./grading.ts";
import type { AgentAccess } from "./verify.ts";

export function agentAccess(opts: { baseUrl: string; allowPrivate?: boolean }): AgentAccess {
  return {
    async call(task: Pick<Task, "id" | "prompt" | "tools">) {
      const q = Buffer.from(
        canonicalize({ taskId: task.id, prompt: task.prompt, tools: task.tools }),
      ).toString("base64url");
      const url = `${opts.baseUrl.replace(/\/$/, "")}/agent/task?q=${q}`;
      const r = await guardedGet(url, {
        timeoutMs: 15_000,
        maxBytes: 65_536,
        allowPrivate: opts.allowPrivate ?? false,
      });
      if (!r.ok) return "UNREACHABLE";
      if (r.status !== 200) return "INVALID";
      try {
        const body = JSON.parse(r.body.toString("utf8"));
        if (responseIssues(body) !== null) return "INVALID";
        return {
          answer: body.answer,
          toolCalls: body.toolCalls.map((c: { name: string; args: object }) => ({
            name: c.name,
            args: c.args,
          })),
        };
      } catch {
        return "INVALID";
      }
    },
  };
}
