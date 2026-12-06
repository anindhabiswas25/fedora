#!/usr/bin/env node
/**
 * Fedora MCP server over stdio. Configuration from the environment, never from the client:
 *   FEDORA_API                       the API base URL
 *   FEDORA_TOKEN                     a bearer token, or
 *   FEDORA_PRINCIPAL_ID + FEDORA_CLIENT_SECRET   a service principal (least-privilege scopes advised)
 * The tools offered follow the principal's scopes (GET /v1/me). Logs go to stderr; stdout is the protocol.
 */
import { createBuyerClient } from "@fedora/buyer-sdk";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createFedoraMcpServer } from "./index.ts";

const env = process.env;
if (!env.FEDORA_API) throw new Error("FEDORA_API is required");
const client = createBuyerClient({
  apiUrl: env.FEDORA_API,
  ...(env.FEDORA_TOKEN
    ? { token: env.FEDORA_TOKEN }
    : { principalId: env.FEDORA_PRINCIPAL_ID ?? "", clientSecret: env.FEDORA_CLIENT_SECRET ?? "" }),
});
const me = (await client.call("GET", "/me")) as { scopes: string[] };
const { server, tools } = createFedoraMcpServer({ client, scopes: me.scopes });
process.stderr.write(`fedora-mcp: ${tools.length} tools for scopes ${me.scopes.join(",")}\n`);
await server.connect(new StdioServerTransport());
