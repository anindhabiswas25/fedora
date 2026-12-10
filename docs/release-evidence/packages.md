# SDK packages: ready to publish to npm and PyPI (not yet published)

Date: 2026-12-10. Branch `platform-v2`.

**Status.** Six packages build, pack and install cleanly outside the monorepo. They're attached to the GitHub
pre-release [v0.1.0-testnet](https://github.com/anindhabiswas25/fedora/releases/tag/v0.1.0-testnet), and installing from its URLs was tested (npm and pip). **They are not on
npm or PyPI yet:** that needs the npm `@fedora` scope and a PyPI project, which only the owner can set up
(see below).

| Package | Registry | Built from | Size (packed) |
|---|---|---|---|
| `@fedora/buyer-sdk` | npm | `packages/buyer-sdk-ts` | 11 kB |
| `@fedora/provider-sdk` | npm | `packages/provider-sdk-ts` | 27 kB |
| `@fedora/plugin-sdk` (+ `/conformance`) | npm | `packages/plugin-sdk` | 25 kB |
| `@fedora/mcp` (command `fedora-mcp`) | npm | `apps/mcp` | 16 kB |
| `@fedora/cli` (command `fedora`) | npm | `apps/cli` | 43 kB |
| `fedora_provider` | PyPI | `packages/provider-sdk-py` | 17 kB wheel |

## How the npm packages are built

- **Build tool.** [tsdown](https://tsdown.dev) (Rolldown), configured once in `scripts/package-build.ts`. The
  output is ESM JavaScript plus bundled type declarations in each package's `dist/`.
- **Internal packages are bundled in.** The `@fedora/*` workspace packages (`domain`, `qday`, `schemas`,
  `agent`, `profiles`, `netguard`, `signer`) are compiled into the published files and moved to
  `devDependencies`. No published package depends on an unpublished one.
- **External libraries stay external.** `deps.onlyBundle` makes the build fail if anything except
  `@fedora/*` would be inlined, so every npm library a package needs is declared in its `dependencies`.
- **The monorepo is unchanged.** Each package still exports its `src/*.ts` for development and tests. The
  `publishConfig` swaps in `dist/` (exports and commands) only when packing or publishing.
- **Manifests.** `private` removed; Apache-2.0 licence (with a LICENSE file); description; Node ≥ 22; `files`
  limited to `dist`, README and LICENSE. Each package has its own README.
- **Code changes needed for portable declarations.** One: `qdayAevumTestnet` in `packages/qday/src/chain.ts`
  now has an explicit type (`AevumChain`). Its inferred type referred to viem internals that a published
  declaration file can't name. No behaviour changed.

## The Python package

`packages/provider-sdk-py/pyproject.toml` (hatchling): standard library only, Python ≥ 3.11, Apache-2.0. The
wheel contains only the seven `fedora_provider` modules and the licence.

## Tests run

| Check | Result |
|---|---|
| `pnpm packages:smoke`: pack the five npm packages, install them into an empty project from the public registry, import every package and entry point, run `fedora --help`, type-check a consumer file with library checks on | ok. Only the five public `@fedora` packages are installed. A deliberately wrong call is rejected by the types. |
| Installed `fedora categories --hireable` against the live Aevum API (test customer key) | exit 0; 8 hireable categories listed |
| Installed `fedora-mcp`, driven over stdio by the official MCP client with a scoped test principal (created for the test, then revoked) | 8 tools for the scopes `quotes:read`, `quotes:create` and `jobs:read`; `prepare_job` withheld because the principal lacks `jobs:prepare`; `fund_job` never offered; `discover_services` returned live data |
| `fedora_provider` wheel installed into a clean virtualenv; the golden-vector tests run against the installed copy, not the source | 9 tests OK |
| `pnpm check` (lint, types, 327 unit tests, Python tests, vectors, 103 Foundry tests, opcodes, ABI, OpenAPI) | exit 0 |
| Docs updated to the package names, install commands and release status: README (Packages section, layout), `docs/site/sdks.md`, `docs/site/mcp.md`, `docs/provider-guide.md`, `CONTRIBUTING.md`, `/developers` | rebuilt site serves them |

## Publishing

`.github/workflows/publish-packages.yml` runs only when triggered by hand. Its default is a dry run that
builds, packs and smoke-tests without publishing. A real run publishes:

- **npm:** with provenance under the `testnet` tag, using the `NPM_TOKEN` repository secret;
- **PyPI:** through trusted publishing (OIDC), with no token stored.

The workflow is hardened because it can publish:

- **Pinned actions.** Every action is pinned to a full commit SHA, with the tag in a comment.
- **Separate build and publish jobs.** The build jobs install third-party dependencies with read-only
  permissions and no secrets. The publish jobs install nothing: they only download the built files and publish
  them, and only they can mint the OIDC token or read `NPM_TOKEN`.

**Still needed from the owner:**

1. **Claim the npm scope.** Create the npm organisation `fedora` (`npm org create fedora`). Nothing is
   published under `@fedora` today, but the registry won't confirm without a login whether the scope is free.
2. **Set up PyPI.** Create the `fedora_provider` project, or configure trusted publishing for this repository.
3. **Push the repository to GitHub** and add the `NPM_TOKEN` secret. Alternatively, publish from a local
   login: `pnpm packages:pack`, then `npm publish dist-packages/<file>.tgz --access public --tag testnet` for
   each, and `uv publish` for the wheel.

## Limitations

- **The CI workflow is still unpinned.** The existing `ci.yml` still references actions by tag (`@v4`). It
  holds no publishing rights, but pinning it the same way is a sensible follow-up.

- **Testnet only.** Each README says so. Versions are `0.1.0` and go under the `testnet` tag, so an untagged
  `npm install` won't pick them up.
- **Internal names in `devDependencies`.** The published manifests list the internal `@fedora/*` names under
  `devDependencies`. npm never installs a package's devDependencies for its users, so this is harmless, but
  the names are visible.
- **The developers page is still accurate.** `/developers` says the packages aren't on npm or PyPI yet, which
  stays true until they're published.
- **The name.** `fedora` on PyPI sits next to Red Hat's Fedora-project packages; trademark clearance is still
  an open gate.
