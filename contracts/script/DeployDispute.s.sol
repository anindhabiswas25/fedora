// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {Script, console} from "forge-std/Script.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {DisputeEscrow} from "../src/DisputeEscrow.sol";
import {VaultFactory} from "../src/VaultFactory.sol";

/// @notice Deploys settlement mode "dispute-v1" (ADR-006): DisputeEscrow and its own, unchanged VaultFactory,
///         beside the existing JobEscrow deployment (which is not touched). UNAUDITED: testnet only.
/// @dev Env: CHAIN_ID, TOKEN_ADDRESS, PLATFORM_FEE_ADDRESS, ARBITRATOR_ADDRESS, CHALLENGE_WINDOW,
///      RESOLUTION_WINDOW (seconds).
contract DeployDispute is Script {
    function run() external returns (address escrow, address factory) {
        uint256 expectedChainId = vm.envUint("CHAIN_ID");
        address token = vm.envAddress("TOKEN_ADDRESS");
        address platform = vm.envAddress("PLATFORM_FEE_ADDRESS");
        address arbitrator = vm.envAddress("ARBITRATOR_ADDRESS");
        uint64 challenge = uint64(vm.envUint("CHALLENGE_WINDOW"));
        uint64 resolution = uint64(vm.envUint("RESOLUTION_WINDOW"));

        require(block.chainid == expectedChainId, "DeployDispute: unexpected chain id");
        require(token.code.length > 0, "DeployDispute: no code at token address");
        require(IERC20Metadata(token).decimals() == 6, "DeployDispute: token decimals != 6");
        require(arbitrator != address(0) && arbitrator != platform, "DeployDispute: bad arbitrator");

        vm.startBroadcast();
        DisputeEscrow e = new DisputeEscrow(token, platform, arbitrator, challenge, resolution);
        VaultFactory f = new VaultFactory(token, address(e));
        e.bindFactory(address(f));
        vm.stopBroadcast();

        require(e.factory() == address(f), "DeployDispute: factory not bound");
        require(f.escrow() == address(e) && f.token() == token, "DeployDispute: factory misconfigured");
        require(
            e.token() == token && e.platform() == platform && e.arbitrator() == arbitrator
                && e.challengeWindow() == challenge && e.resolutionWindow() == resolution,
            "DeployDispute: escrow misconfigured"
        );
        console.log("DisputeEscrow", address(e));
        console.log("VaultFactory ", address(f));
        return (address(e), address(f));
    }
}
