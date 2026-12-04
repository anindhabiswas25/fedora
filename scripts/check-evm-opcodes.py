#!/usr/bin/env python3
"""Fail if any compiled contract uses an opcode that QDay Aevum rejects (ADR-005).

Measured on Aevum (cdk-erigon) on 2026-12-03: PUSH0 works; TSTORE, TLOAD, MCOPY, BLOBHASH and
BLOBBASEFEE are rejected. Usage: python3 scripts/check-evm-opcodes.py [contracts/out]

Only deployable sources (contracts/src) are checked; tests and scripts never reach the chain. This is a
linear scan, so bytes embedded as data can in principle show up as false positives. Execution on a
Shanghai-hardfork Anvil fork (scripts/fork-rehearsal.sh) is the authoritative check.
"""
import json
import pathlib
import sys

FORBIDDEN = {0x5C: "TLOAD", 0x5D: "TSTORE", 0x5E: "MCOPY", 0x49: "BLOBHASH", 0x4A: "BLOBBASEFEE"}


def forbidden_ops(code: bytes) -> list[tuple[int, str]]:
    found, i = [], 0
    while i < len(code):
        op = code[i]
        if op in FORBIDDEN:
            found.append((i, FORBIDDEN[op]))
        i += 1 + (op - 0x5F if 0x60 <= op <= 0x7F else 0)  # skip PUSH1..PUSH32 immediate data
    return found


def main() -> int:
    out = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "contracts/out")
    checked, bad = 0, 0
    for artifact in sorted(out.glob("**/*.json")):
        if artifact.parent.name == "build-info":
            continue
        data = json.loads(artifact.read_text())
        target = ((data.get("metadata") or {}).get("settings") or {}).get("compilationTarget") or {}
        if not any(path.startswith("src/") for path in target):
            continue
        for kind in ("bytecode", "deployedBytecode"):
            hex_code = (data.get(kind) or {}).get("object", "")
            if not hex_code or hex_code == "0x" or "__$" in hex_code:
                continue
            checked += 1
            for offset, name in forbidden_ops(bytes.fromhex(hex_code.removeprefix("0x"))):
                bad += 1
                print(f"FORBIDDEN {name} at {offset} in {artifact.relative_to(out)} ({kind})")
    print(f"checked {checked} bytecode objects, {bad} forbidden opcodes")
    if checked == 0:
        print("ERROR: nothing was checked; build contracts first or fix the artifact filter")
        return 1
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
