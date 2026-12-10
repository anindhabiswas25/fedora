// Shared tsdown settings for the packages published to npm (buyer-sdk, provider-sdk, plugin-sdk, mcp, cli).
// Output: ESM JavaScript and bundled type declarations in each package's dist/. Internal @fedora/* workspace
// packages are bundled in, so nothing published depends on an unpublished package; npm dependencies stay
// external and are listed in each package's "dependencies". Inside the monorepo, packages still run from src/.
import type { UserConfig } from "tsdown";

export function publicPackage(entry: Record<string, string>, extra: UserConfig = {}): UserConfig {
  return {
    entry,
    format: "esm",
    platform: "node",
    target: "node22",
    outDir: "dist",
    clean: true,
    dts: { tsgo: {}, tsconfig: "tsconfig.build.json" },
    // Bundle only the internal workspace packages; any other dependency must be declared, or the build fails.
    deps: { alwaysBundle: [/^@fedora\//], onlyBundle: [/^@fedora\//] },
    ...extra,
  };
}
