# @fedora/cli

The `fedora` command line. Humans, CI and agents use the same policy-controlled API: register and qualify a
provider, set a capped mandate on your vault, quote, fund and follow jobs, and hire any category.

> **Testnet only.** Fedora runs on QDay Aevum testnet (chain 44005). tUSD8 has no value and the contracts are
> unaudited. Do not use real funds. Docs: the `docs/` folder of the Fedora repository.

```bash
npm install -g @fedora/cli
fedora --help
fedora categories --hireable --api https://api.example
fedora hire --category data.transform --capability csv.normalize --input input.json --max 0.2
```

Every transaction the CLI prepares is checked against your flags and the chain before your wallet signs it.
Exit codes: 0 ok, 1 error, 2 not yet, 3 refused by policy, 4 agent limit, 10 waiting for a human, 64 usage.

Apache-2.0
