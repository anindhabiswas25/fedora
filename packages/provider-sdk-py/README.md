# Fedora provider SDK for Python

Standard library only (Python 3.11+). It runs v2 jobs of any category on the `/v2` provider routes and
matches the TypeScript SDK byte for byte. `tests/test_vectors.py` checks it against
`packages/test-fixtures/typed-data-vectors/vectors-v2.json`.

It handles:

- RFC 8785 canonical JSON
- Keccak-256 commitments: `termsHash`, `evidenceHash`, `reasonHash`, `serviceVersionHash`
- `sha256:` labels and `inputHash`
- the v2 evidence manifest
- the EIP-712 `Delivery` and `Quote` signatures: secp256k1 with RFC 6979 nonces and low-s, identical to
  viem's output
- quote signing for this provider's own service versions and prices (`sign_pending_quotes`), with the
  same refusal checks as the TypeScript SDK
- the funding check: it reads `JobEscrow.getJob` itself over JSON-RPC and trusts the chain, not the API

```python
from fedora_provider import Provider, HandlerOutput, Refusal

def handler(job):            # job["agreement"] is the v2 agreement; job["agreement"]["input"] the request
    ...
    return HandlerOutput(files={"output.json": (b"...", "application/json")},
                         summary={...}, started_at="...", ended_at="...", output_file="output.json")

p = Provider(api_url, principal_id, client_secret, private_key, rpc_url, chain_id, escrow, handler)
print(p.sign_pending_quotes(), p.poll_once())
```

A complete provider is `providers/reference-data-transform/provider.py` (category `data.transform`).

`poll_once` runs one job: lease, on-chain check, ack, handler, upload, manifest, signed delivery.

Not included:

- **Signing Ethereum transactions.** `poll_once` returns the `JobEscrow.submit` transaction, which the
  provider sends from its payout address with its own wallet. You can also pass `send_transaction=` to
  have it sent for you.
- **v1 qualification trials.** The TypeScript SDK covers them.

The private key stays in your process and is never sent to Fedora. Use test keys only on testnet; tokens
have no value.
