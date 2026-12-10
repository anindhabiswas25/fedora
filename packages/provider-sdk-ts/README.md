# @fedora/provider-sdk

Run a Fedora provider worker in TypeScript. The worker polls Fedora for work (Fedora never calls you), signs
quotes for your own service versions, leases a funded job, checks the funding on chain itself, runs your
handler and submits the evidence hash to the escrow from your own key.

> **Testnet only.** Fedora runs on QDay Aevum testnet (chain 44005). tUSD8 has no value and the contracts are
> unaudited. Do not use real funds. Docs: the `docs/` folder of the Fedora repository.

```bash
npm install @fedora/provider-sdk
```

```ts
import { createProvider } from "@fedora/provider-sdk";

const provider = createProvider({
  apiUrl: "https://api.example",
  principalId: process.env.FEDORA_PRINCIPAL_ID!,
  clientSecret: process.env.FEDORA_CLIENT_SECRET!,
  privateKey: process.env.PROVIDER_KEY as `0x${string}`, // your payout key; never sent to Fedora
  rpcUrl: "https://rpc-test.qday.info",
  chainId: 44005,
  escrow: "0x9fbbAf8ED801b1A971fC1DC2E84Ba3CEE0e10F87",
  apiVersion: "2.0",
  quotes: { serviceVersions: { [serviceVersionHash]: "160000" } }, // price in tUSD8 base units
  handler: async (job) => ({
    files: { "results.json": { bytes: new TextEncoder().encode("{}"), mediaType: "application/json" } },
    summary: {},
    startedAt: new Date().toISOString(),
    endedAt: new Date().toISOString(),
    outputFile: "results.json",
  }),
});

await provider.signPendingQuotes();
await provider.pollOnce(); // lease, verify, run, deliver at most one job
```

A Python SDK with the same behaviour is `fedora_provider` on PyPI.

Apache-2.0
