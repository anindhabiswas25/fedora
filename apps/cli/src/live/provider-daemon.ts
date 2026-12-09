/**
 * Keeps the first-party reference compute.batch provider online on QDay Aevum (44005), so a buyer using the
 * web app or the CLI gets a signed quote and a delivery without a scripted run. Each round runs the Python
 * reference provider once (sign pending quotes, then deliver at most one funded job) and sends its `submit`
 * transaction from the provider's own key after checking it goes to the escrow.
 *
 *   docker run --rm --network fedora-aevum_default -v "$PWD/.secrets/aevum:/app/.secrets/aevum" \
 *     -e FEDORA_API_URL=http://api:8080 fedora:devnet node apps/cli/src/live/provider-daemon.ts
 *
 * It reuses the provider principal and service version from the Step 7 run (`live-step7.json`). Stop it
 * with Ctrl-C; nothing is left half-sent, since a round only submits a delivery it has fully built.
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { jobEscrowAbi } from "@fedora/qday";
import { createWalletClient, encodeFunctionData, type Hex, http } from "viem";
import {
  API,
  account,
  chain,
  chainEnv,
  key,
  log,
  publicClient,
  ROOT,
  sleep,
  stateFile,
} from "./common.ts";

const PRICE = "160000"; // 0.16 worker + Aevum fees 0.04 = 0.2 tUSD8 per job
const INTERVAL_MS = Number(process.env.INTERVAL_MS ?? 5000);
const { state } = stateFile<Record<string, any>>("live-step7.json");
if (!state.providerSp || !state.compute?.svHash)
  throw new Error("live-step7.json has no compute service");
const svHash = state.compute.svHash as Hex;

function round(): Promise<{ quotes: unknown; job: any }> {
  return new Promise((resolve, reject) => {
    execFile(
      "python3",
      ["-I", path.join(ROOT, "providers/reference-compute/provider.py")],
      {
        encoding: "utf8",
        timeout: 300_000,
        env: {
          PATH: process.env.PATH ?? "",
          FEDORA_API: API,
          PRINCIPAL_ID: state.providerSp.principalId,
          CLIENT_SECRET: state.providerSp.clientSecret,
          PROVIDER_KEY: key("provider"),
          RPC_URL: chainEnv.QDAY_RPC_URL as string,
          CHAIN_ID: chainEnv.CHAIN_ID as string,
          ESCROW: chainEnv.ESCROW_ADDRESS as string,
          QUOTE_PRICES: JSON.stringify({ [svHash]: PRICE }),
        },
      },
      (e, out, err) =>
        e
          ? reject(new Error(`${e.message}\n${err}`))
          : resolve(JSON.parse(out.trim().split("\n").pop()!)),
    );
  });
}

const wallet = createWalletClient({
  account: account("provider"),
  chain,
  transport: http(chainEnv.QDAY_RPC_URL),
});

let stop = false;
process.on("SIGINT", () => (stop = true));
process.on("SIGTERM", () => (stop = true));
log("reference compute provider online", {
  provider: account("provider").address,
  serviceVersion: svHash,
});

while (!stop) {
  try {
    const r = await round();
    const q = r.quotes as { signed?: unknown[]; declined?: unknown[] };
    if (q?.signed?.length || q?.declined?.length) log("quotes", q);
    if (r.job?.kind === "delivered") {
      const tx = r.job.submit as { to: Hex; data: Hex };
      if (tx.to.toLowerCase() !== chainEnv.ESCROW_ADDRESS?.toLowerCase())
        throw new Error("submit is not to the escrow");
      // Sign only JobEscrow.submit(jobId, evidenceHash) for this round's job: rebuild the calldata and compare.
      const expected = encodeFunctionData({
        abi: jobEscrowAbi,
        functionName: "submit",
        args: [r.job.jobId as Hex, r.job.evidenceHash as Hex],
      });
      if (tx.data.toLowerCase() !== expected.toLowerCase())
        throw new Error("submit calldata does not match the delivered job");
      const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: 0n });
      const rc = await publicClient.waitForTransactionReceipt({ hash });
      log("delivered", { evidenceHash: r.job.evidenceHash, submitTx: hash, status: rc.status });
    } else if (r.job && r.job.kind !== "idle") {
      log("job round", r.job);
    }
  } catch (e) {
    log("round failed", (e as Error).message.slice(0, 400));
  }
  await sleep(INTERVAL_MS);
}
log("stopped");
