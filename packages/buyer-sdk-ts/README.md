# @fedora/buyer-sdk

Typed client for buying services on Fedora: discover services, request a fixed quote, prepare the funding
transaction your mandate allows, follow the job and read the receipt. Retries reuse the idempotency key, so a
retried call never acts twice.

> **Testnet only.** Fedora runs on QDay Aevum testnet (chain 44005). tUSD8 has no value and the contracts are
> unaudited. Do not use real funds. Docs: the `docs/` folder of the Fedora repository.

```bash
npm install @fedora/buyer-sdk
```

```ts
import { createBuyerClient } from "@fedora/buyer-sdk";

// A wallet-session token, or a service principal (principalId + clientSecret) refreshed automatically.
const fedora = createBuyerClient({ apiUrl: "https://api.example", token: process.env.FEDORA_TOKEN });

const { data: categories } = await fedora.v2.categories();
const quote = await fedora.v2.requestQuote(intent); // intent: category, capability, input, budget, mandate
const signed = await fedora.v2.waitForSignedQuote(quote.quoteId);
const prepared = await fedora.v2.prepareJob(signed.quoteId, mandateId); // an unsigned fundJob transaction
// ...check it and send it from the mandate's agent wallet, then:
await fedora.v2.reportFunding(prepared.jobId, txHash);
const job = await fedora.v2.waitForJob(prepared.jobId, (j) => j.status === "COMPLETED" || j.status === "REJECTED");
const receipt = await fedora.v2.getReceipt(prepared.jobId);
```

The SDK never holds a key and never sends a transaction: funding is signed by your own wallet or signer.

Apache-2.0
