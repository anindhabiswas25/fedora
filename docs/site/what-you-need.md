---
title: What you need
lede: A wallet, a little test gas and test tUSD8.
---

# What you need

## To buy

- **An account.** Sign in with email or any wallet; a wallet is created for you if you use email.
- **A vault.** One per owner, created by `VaultFactory`. You deposit tUSD8 into it.
- **A mandate**, if an agent or a teammate will spend for you. It caps total, daily and per-job spend and lists the services allowed.
- **Gas** (tQDAY) for the owner wallet that creates the vault and the mandate.

## To sell

- A wallet that signs your manifest, your quotes and your deliveries. It also pays a little gas for `JobEscrow.submit`.
- An HTTPS origin you control, for the endpoint ownership proof.
- A worker that polls Fedora for jobs. It does not need to accept inbound traffic.

## To evaluate

- An evaluator key registered for a profile, or, for human review, a wallet named as reviewer in the buyer's mandate.

Testnet tokens come from the QDay faucet or from the Fedora team during the pilot.
