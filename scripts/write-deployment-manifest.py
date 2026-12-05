#!/usr/bin/env python3
"""Writes contracts/deployments/<label>/deployment.json from Foundry's broadcast output (PRD §11).

Records addresses, tx hashes, blocks, gas, on-chain runtime code hashes, ABI digests, the compiler
settings and the git commit, so the deployment can be audited and reproduced.
"""
import argparse
import datetime
import hashlib
import json
import os
import pathlib
import re
import subprocess

ROOT = pathlib.Path(__file__).resolve().parent.parent
CONTRACTS = ROOT / "contracts"


def sh(*args: str) -> str:
    return subprocess.run(args, capture_output=True, text=True, check=True).stdout.strip()


def main() -> None:
    ap = argparse.ArgumentParser()
    for flag in ("--label", "--rpc", "--chain-id", "--token", "--platform", "--deployer"):
        ap.add_argument(flag, required=True)
    ap.add_argument("--explorer", default="https://explorer-test.qday.info", help='"none" for a localnet')
    a = ap.parse_args()

    run = json.loads((CONTRACTS / "broadcast/Deploy.s.sol" / a.chain_id / "run-latest.json").read_text())
    receipts = {r["transactionHash"]: r for r in run["receipts"]}
    toml = (CONTRACTS / "foundry.toml").read_text()
    setting = lambda key: re.search(rf'^{key}\s*=\s*"?([^"\n]+)"?', toml, re.M).group(1)

    contracts, calls = {}, []
    for tx in run["transactions"]:
        rcpt = receipts[tx["hash"]]
        if int(rcpt["status"], 16) != 1:
            raise SystemExit(f"transaction {tx['hash']} failed")
        entry = {"tx": tx["hash"], "block": int(rcpt["blockNumber"], 16), "gasUsed": int(rcpt["gasUsed"], 16)}
        if tx["transactionType"] == "CREATE":
            address = tx["contractAddress"]
            code = sh("cast", "code", address, "--rpc-url", a.rpc)
            artifact = json.loads((CONTRACTS / f"out/{tx['contractName']}.sol/{tx['contractName']}.json").read_text())
            contracts[tx["contractName"]] = {
                "address": address,
                **entry,
                "runtimeCodeKeccak": sh("cast", "keccak", code),
                "abiSha256": hashlib.sha256(json.dumps(artifact["abi"], sort_keys=True).encode()).hexdigest(),
            }
        else:
            calls.append({"function": tx.get("function"), "to": tx.get("contractAddress"), **entry})

    # Provenance. A local chain built in a container has no git checkout: the commit is then recorded as
    # unknown (FEDORA_GIT_COMMIT if the builder passed one), never guessed. A live deployment needs git.
    if (ROOT / ".git").exists():
        commit = sh("git", "-C", str(ROOT), "rev-parse", "HEAD")
        dirty = bool(sh("git", "-C", str(ROOT), "status", "--porcelain", "--", "contracts/src"))
    elif a.explorer == "none":
        commit, dirty = os.environ.get("FEDORA_GIT_COMMIT") or None, None
    else:
        raise SystemExit("a live deployment manifest must be written from a git checkout")
    manifest = {
        "schemaVersion": "1.0",
        "label": a.label,
        "chainId": int(a.chain_id),
        "rpc": a.rpc,
        "explorer": None if a.explorer == "none" else a.explorer,
        "token": a.token,
        "platformFeeRecipient": a.platform,
        "deployer": a.deployer,
        "contracts": contracts,
        "calls": calls,
        "compiler": {
            "solc": setting("solc_version"),
            "evmVersion": setting("evm_version"),
            "optimizerRuns": int(setting("optimizer_runs")),
        },
        "gitCommit": commit,
        "contractsSourceDirty": dirty,
        "createdAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    out = CONTRACTS / "deployments" / a.label
    out.mkdir(parents=True, exist_ok=True)
    (out / "deployment.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(json.dumps({k: v["address"] for k, v in contracts.items()}, indent=2))


if __name__ == "__main__":
    main()
