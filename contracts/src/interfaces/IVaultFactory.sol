// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

/// @title IVaultFactory
/// @notice Creates one FedoraVault per owner wallet and is the vault registry JobEscrow trusts (PRD §12).
interface IVaultFactory {
    event VaultCreated(address indexed owner, address indexed vault);

    error VaultExists(address vault);
    error EscrowTokenMismatch();
    error ZeroAddress();

    function token() external view returns (address);
    function escrow() external view returns (address);
    function isVault(address vault) external view returns (bool);
    function vaultOf(address owner) external view returns (address);
    function createVault() external returns (address vault);
    function predictVault(address owner) external view returns (address);
}
