import { parseArgs } from "node:util";
import { agent } from "./agent.ts";
import { discover, expire, fund, quote, receipt, status, targets } from "./buyer.ts";
import { categories, hire } from "./hire.ts";
import { mandate, org, target } from "./owner.ts";
import { principal, qualify, register } from "./provider.ts";
import { type Ctx, type Io, reportError, UsageError } from "./support.ts";

export const HELP = `fedora: the Fedora command line (PRD §21). Humans, CI and agents use the same policy-controlled API.

Provider
  register  --manifest <file> --slug <slug> [--name <display name>] [--serve <port>] [--state <file>]
            Wallet sign-in (FEDORA_WALLET_KEY), provider org and profile, endpoint proof, service and a
            signed manifest version. Resumable through the state file.
  qualify   --version <sv_…> [--wait] [--publish]

Any organization
  principal --name <name> --scopes <a,b,…> [--out <file>]
            A service principal with only these scopes, for a worker, agent or CI job. The secret is
            shown once; --out writes it to a new owner-only file as FEDORA_PRINCIPAL_ID/FEDORA_CLIENT_SECRET.

Owner (customer organization)
  org       --name <name> [--kind customer|provider]    an organization; you become its owner
  target    --name <name> --url <base url> --suite <id>[,…] [--revision <sha256:…>]
            an approved staging target and the pinned suites it may be tested with
  mandate   --agent <0x…> --service <sv_…>[,…] --total <tUSD8> --per-job <tUSD8>
            [--daily <tUSD8>] [--deposit <tUSD8>] [--days 7] [--max-job-seconds 900]
            [--reviewer <0x…>[,…]]   human reviewers approved as evaluator of record (ADR-012)
            Vault, deposit and capped mandate, signed with your wallet (FEDORA_WALLET_KEY) after every
            prepared transaction is checked against these flags and the chain (QDAY_RPC_URL, CHAIN_ID,
            VAULT_FACTORY_ADDRESS, ESCROW_ADDRESS; EVALUATOR_ADDRESS pins the evaluator).

Buyer
  targets                         approved targets and their suites
  discover  [--capability api_validation] [--profile api-replay-v1]
  quote     --target <id|name|url> [--suite <id>] [--service <sv_…>] --max <tUSD8> [--mandate <0x…>] [--no-wait]
  fund      --quote <quote_…> [--mandate <0x…>] [--no-wait]
            Signs through the scoped signer (FEDORA_SIGNER_URL + FEDORA_SIGNER_TOKEN) or, with
            FEDORA_WALLET_KEY, applies the same signer checks locally (VAULT_ADDRESS, CHAIN_ID, QDAY_RPC_URL).
  status    --job <0x…>
  receipt   --job <0x…>
  expire    --job <0x…> [--claim]  permissionless timeout, straight to the contract
            (QDAY_RPC_URL, ESCROW_ADDRESS, FEDORA_WALLET_KEY pays gas)

Any category (v2)
  categories [--hireable]         categories, their evidence-based status and capabilities
  hire      --capability <id>[,…] --input <file.json> --max <tUSD8> [--category <id>] [--service <sv_…>]
            [--profile <id>] [--assurance <mode>[,…]] [--data-class public] [--acceptance <file.json>]
            [--max-seconds 900] [--mandate <0x…>] [--reviewer <0x…> --rubric <text>] [--dry-run] [--no-wait]
            --dry-run shows every eligible and excluded service with its reasons; nothing is quoted.
            Then fund, status and receipt work as for any job (v1 or v2 is detected).

Agent (predefined templates; the agent proposes, policy decides)
  agent "<request>"               e.g. fedora agent "validate the staging api, at most 2 tUSD8"
  agent --approve <quote_…> --as <name>   a human approves funding of a validated quote
            Needs FEDORA_MANDATE_ID, VAULT_ADDRESS, CHAIN_ID, FEDORA_MAX_PER_JOB; FEDORA_AUTO_FUND_MAX
            (default 0: a human approves every job).

Common
  --json    machine-readable output        --api <url> (FEDORA_API_URL)
  Credentials: FEDORA_TOKEN, or FEDORA_PRINCIPAL_ID + FEDORA_CLIENT_SECRET, or FEDORA_WALLET_KEY.
  EXPLORER_URL adds explorer links to transaction hashes.

Exit codes: 0 ok, 1 error, 2 not yet (deadline), 3 refused by policy, 4 agent limit reached,
10 waiting for a human, 64 usage.`;

const COMMANDS: Record<string, (ctx: Ctx) => Promise<number | undefined | void>> = {
  register,
  qualify,
  principal,
  org,
  target,
  mandate,
  targets,
  discover,
  quote,
  fund,
  status,
  receipt,
  expire,
  agent,
  categories,
  hire,
};

const STRING_OPTIONS = [
  "api",
  "token",
  "manifest",
  "slug",
  "name",
  "org-name",
  "serve",
  "state",
  "version",
  "capability",
  "profile",
  "target",
  "suite",
  "service",
  "max",
  "mandate",
  "quote",
  "job",
  "rpc",
  "escrow",
  "key",
  "chain-id",
  "vault",
  "signer-token",
  "timeout",
  "approve",
  "as",
  "max-per-job",
  "auto-fund-max",
  "poll-ms",
  "scopes",
  "out",
  "kind",
  "url",
  "revision",
  "agent",
  "total",
  "per-job",
  "daily",
  "deposit",
  "days",
  "max-job-seconds",
  "factory",
  "category",
  "input",
  "acceptance",
  "assurance",
  "reviewer",
  "rubric",
  "data-class",
  "max-seconds",
];
const BOOLEAN_OPTIONS = [
  "json",
  "wait",
  "publish",
  "no-wait",
  "claim",
  "help",
  "dry-run",
  "hireable",
];
const OPTIONS: Record<string, { type: "string" | "boolean" }> = Object.fromEntries([
  ...STRING_OPTIONS.map((n) => [n, { type: "string" as const }]),
  ...BOOLEAN_OPTIONS.map((n) => [n, { type: "boolean" as const }]),
]);

/** Runs one CLI invocation; returns the exit code. In-process, so tests drive it directly. */
export async function runCli(
  argv: string[],
  env: Record<string, string | undefined>,
  io: Io,
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === "help" || command === "--help") {
    io.out(HELP);
    return 0;
  }
  const run = COMMANDS[command];
  if (!run) {
    io.err(`unknown command: ${command}`);
    io.err("run `fedora help` for usage");
    return 64;
  }
  try {
    const { values, positionals } = parseArgs({
      args: rest,
      options: OPTIONS,
      allowPositionals: true,
      strict: true,
    });
    if (values.help) {
      io.out(HELP);
      return 0;
    }
    // Output functions return nothing, so no command can leak a value into its exit code.
    const quiet: Io = { out: (l) => void io.out(l), err: (l) => void io.err(l) };
    const ctx: Ctx = {
      env,
      flags: values,
      positionals,
      io: quiet,
      json: values.json === true,
      fetch: fetchImpl,
    };
    return (await run(ctx)) ?? 0;
  } catch (e) {
    if (e instanceof TypeError && (e as { code?: string }).code?.startsWith("ERR_PARSE_ARGS")) {
      return reportError(io, new UsageError(e.message));
    }
    return reportError(io, e);
  }
}
