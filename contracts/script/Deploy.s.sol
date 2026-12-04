// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {Script, console} from "forge-std/Script.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {JobEscrow} from "../src/JobEscrow.sol";
import {VaultFactory} from "../src/VaultFactory.sol";

/// @notice Deploys JobEscrow and VaultFactory, binds them, and verifies the binding (ADR-001, PRD §11).
/// @dev Aborts before broadcasting on an unexpected chain, token code or decimals. Run through
///      scripts/deploy-contracts.sh, which runs the chain preflight first and writes the deployment manifest.
///      Env: CHAIN_ID, TOKEN_ADDRESS, PLATFORM_FEE_ADDRESS.
contract Deploy is Script {
    function run() external returns (address escrow, address factory) {
        uint256 expectedChainId = vm.envUint("CHAIN_ID");
        address token = vm.envAddress("TOKEN_ADDRESS");
        address platform = vm.envAddress("PLATFORM_FEE_ADDRESS");

        require(block.chainid == expectedChainId, "Deploy: unexpected chain id");
        require(token.code.length > 0, "Deploy: no code at token address");
        require(IERC20Metadata(token).decimals() == 6, "Deploy: token decimals != 6");
        require(platform != address(0), "Deploy: platform fee address unset");

        vm.startBroadcast();
        JobEscrow e = new JobEscrow(token, platform);
        VaultFactory f = new VaultFactory(token, address(e));
        e.bindFactory(address(f));
        vm.stopBroadcast();

        require(e.factory() == address(f), "Deploy: factory not bound");
        require(f.escrow() == address(e) && f.token() == token, "Deploy: factory misconfigured");
        require(e.token() == token && e.platform() == platform, "Deploy: escrow misconfigured");

        console.log("JobEscrow   ", address(e));
        console.log("VaultFactory", address(f));
        return (address(e), address(f));
    }
}
