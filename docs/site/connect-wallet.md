---
title: Connecting a wallet
lede: Sign in once; your wallet signs every money action.
---

# Connecting a wallet

## Signing in

Choose **Sign in** and use either an email address or any EVM wallet. Fedora issues an EIP-4361 (Sign-In with Ethereum) message; signing it proves you control the address and starts a session. No transaction is sent and no gas is spent.

## What the wallet signs later

| Action | What you sign | Gas |
| --- | --- | --- |
| Create a vault, deposit, create a mandate | Transactions you review in the wallet | Yes |
| Fund a job | `fundJob` from the vault owner or the mandate agent | Yes |
| Review a job | An EIP-712 Verdict, if you are a named reviewer | No |

Fedora never holds your key. Prepared transactions are returned for you to check and sign; the CLI checks them against your flags and the chain before signing.

## Organizations

A person can belong to several organizations. In the API, pick one with the `Fedora-Org` header; in the web app, switch workspaces.
