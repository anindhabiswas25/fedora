# @fedora/plugin-sdk

Define a Fedora service category as a profile plugin: its input and output schemas, its gold cases and the
verifier the evaluator runs. Jobs, escrow and receipts never change when a category is added.

> **Testnet only.** Fedora runs on QDay Aevum testnet (chain 44005). tUSD8 has no value and the contracts are
> unaudited. Do not use real funds. Docs: the `docs/` folder of the Fedora repository.

```bash
npm install @fedora/plugin-sdk
```

- `@fedora/plugin-sdk`: the `ProfilePlugin` contract and helpers (`evaluateWithProfile`, `profileRefOf`,
  `goldSetHashOf`, `inputHashOf`, `payloadValidator`, `reviewedVerdict`).
- `@fedora/plugin-sdk/conformance`: the conformance kit every plugin must pass before review.

Apache-2.0
