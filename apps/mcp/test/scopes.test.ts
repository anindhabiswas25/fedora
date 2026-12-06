import type { BuyerClient } from "@fedora/buyer-sdk";
import { describe, expect, it } from "vitest";
import { createFedoraMcpServer, FORBIDDEN_TOOLS, MCP_TOOLS } from "../src/index.ts";

const client = {} as BuyerClient;
const tools = (scopes: string[]) => createFedoraMcpServer({ client, scopes }).tools.sort();

describe("MCP tool exposure follows the principal's scopes (PRD v2 §15)", () => {
  it("a full buyer gets the nine buyer tools and nothing that moves money by itself", () => {
    const all = tools(["quotes:create", "quotes:read", "jobs:prepare", "jobs:fund", "jobs:read"]);
    expect(all).toEqual(Object.keys(MCP_TOOLS).sort());
    for (const f of FORBIDDEN_TOOLS) expect(all).not.toContain(f);
  });

  it("a read-only principal gets read tools only", () => {
    expect(tools(["jobs:read"])).toEqual(["get_evidence", "get_job", "get_receipt"]);
  });

  it("jobs:fund alone grants no tool: funding is never a tool", () => {
    expect(tools(["jobs:fund"])).toEqual([]);
  });
});
