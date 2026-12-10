# Contributing

1. `pnpm install --frozen-lockfile`
2. `pnpm check` runs lint, typecheck, unit tests, golden-vector drift and Foundry tests.
3. Shared schemas, EIP-712 types and hashing rules are **frozen** (ADR-003). Changing them needs a version bump, regenerated vectors (`pnpm vectors:generate`) and sign-off from the blockchain, backend and AI leads.
4. Money is always bigint base units or a canonical decimal string. Never use JS `number` for money.
5. Record design changes as ADRs in `docs/adr/`.
6. Published packages (`@fedora/buyer-sdk`, `@fedora/provider-sdk`, `@fedora/plugin-sdk`, `@fedora/mcp`, `@fedora/cli`, `fedora_provider`): after changing one, or anything it bundles, run `pnpm packages:smoke`. It packs them, installs them into an empty project and type-checks a consumer. A new npm library used by a bundled `@fedora/*` package must also be added to the published package's `dependencies`, or its build fails.
