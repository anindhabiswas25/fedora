---
title: Network (testnet)
lede: Fedora settles on QDay Aevum testnet. Nothing on it has value.
---

# Network (testnet)

## Chain settings

| Setting | Value |
| --- | --- |
| Network | QDay Aevum testnet |
| Chain ID | `44005` |
| RPC | `https://rpc-test.qday.info` |
| Explorer | [explorer-test.qday.info](https://explorer-test.qday.info) |
| Gas token | tQDAY |
| Settlement token | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals) |

## Behaviour to expect

- Blocks arrive about every second.
- The indexer waits for **3 confirmations** before it treats funding as real.
- `eth_getLogs` is capped at 1,000 blocks per request, so indexers page through history.

All contract addresses are on [Deployments](/docs/aevum-deployment).
