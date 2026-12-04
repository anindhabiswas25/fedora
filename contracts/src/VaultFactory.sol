// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {IJobEscrow} from "./interfaces/IJobEscrow.sol";
import {IVaultFactory} from "./interfaces/IVaultFactory.sol";
import {FedoraVault} from "./FedoraVault.sol";

/// @title VaultFactory
/// @notice Creates one non-upgradeable FedoraVault per owner, at a CREATE2 address derived from the owner.
///         Its `isVault` registry is what JobEscrow trusts (PRD §12, ADR-001).
contract VaultFactory is IVaultFactory {
    address public immutable token;
    address public immutable escrow;

    mapping(address vault => bool) public isVault;
    mapping(address owner => address) public vaultOf;

    constructor(address token_, address escrow_) {
        if (token_ == address(0) || escrow_ == address(0)) revert ZeroAddress();
        if (IJobEscrow(escrow_).token() != token_) revert EscrowTokenMismatch();
        token = token_;
        escrow = escrow_;
    }

    /// @notice Creates the caller's vault. The caller becomes its immutable owner.
    function createVault() external returns (address vault) {
        if (vaultOf[msg.sender] != address(0)) revert VaultExists(vaultOf[msg.sender]);
        vault = address(new FedoraVault{salt: _salt(msg.sender)}(msg.sender, token, escrow));
        isVault[vault] = true;
        vaultOf[msg.sender] = vault;
        // forge-lint: disable-next-line(reentrancy-events) the only prior call deploys our own vault code
        emit VaultCreated(msg.sender, vault);
    }

    /// @notice Deterministic vault address for `owner`, before or after creation.
    function predictVault(address owner) external view returns (address) {
        bytes32 initCodeHash =
            keccak256(bytes.concat(type(FedoraVault).creationCode, abi.encode(owner, token, escrow)));
        return address(
            uint160(
                uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), _salt(owner), initCodeHash)))
            )
        );
    }

    function _salt(address owner) private pure returns (bytes32) {
        return bytes32(uint256(uint160(owner)));
    }
}
