import { startFixture, type Variant } from "./index.ts";

// pnpm --filter @fedora/staging-app start   (PORT, VARIANT=rev-1|rev-2)
const f = await startFixture({
  port: Number(process.env.PORT ?? 48080),
  variant: (process.env.VARIANT as Variant | undefined) ?? "rev-1",
});
console.log(`staging fixture ${f.variant} at ${f.baseUrl}, revision ${f.revision}`);
