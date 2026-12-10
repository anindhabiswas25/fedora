# @fedora/mcp

An MCP server that gives agent runtimes scoped Fedora buyer tools: `discover_services`, `get_service`,
`request_quote`, `check_authority`, `prepare_job`, `get_job`, `get_evidence`, `get_receipt` and
`request_approval`. Each tool appears only if the principal's scopes allow it. It holds no key and has no
`fund_job`: `prepare_job` returns an unsigned transaction that only the mandate's agent wallet can send.

> **Testnet only.** Fedora runs on QDay Aevum testnet (chain 44005). tUSD8 has no value and the contracts are
> unaudited. Do not use real funds. Docs: the `docs/` folder of the Fedora repository.

```bash
FEDORA_API=https://api.example FEDORA_PRINCIPAL_ID=prn_... FEDORA_CLIENT_SECRET=... npx @fedora/mcp
```

The command is `fedora-mcp` (stdio). For a token instead of a principal, set `FEDORA_TOKEN`. To embed the
server, use `createFedoraMcpServer` from the package.

Apache-2.0
