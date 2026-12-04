// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {FedoraTypes} from "../lib/FedoraTypes.sol";

/// @title IFedoraVault
/// @notice A customer's treasury: the owner deposits funds and grants capped mandates to a buyer agent
///         (PRD §09, §12).
interface IFedoraVault {
    struct MandateParams {
        address agent;
        uint64 validFrom;
        uint64 validUntil;
        uint64 maxJobDuration;
        uint256 totalCap;
        uint256 dailyCap;
        uint256 perJobCap;
    }

    struct Mandate {
        address agent;
        uint64 validFrom;
        uint64 validUntil;
        uint64 maxJobDuration;
        bool exists;
        bool active;
        uint256 totalCap;
        uint256 dailyCap;
        uint256 perJobCap;
    }

    event Deposited(address indexed vault, uint256 amount);
    event Withdrawn(address indexed vault, uint256 amount);
    event MandateCreated(bytes32 indexed id, address indexed agent);
    event MandateRevoked(bytes32 indexed id);
    event AllowedChanged(bytes32 indexed id, bytes32 indexed tupleHash, bool allowed);
    event JobReserved(bytes32 indexed mandateId, bytes32 indexed jobId, uint256 total, uint256 day);

    error NotOwner();
    error ZeroAddress();
    error ZeroAmount();
    error UnexpectedBalanceDelta(uint256 expected, uint256 actual);
    error MandateExists();
    error UnknownMandate();
    error InvalidMandate();
    error MandateInactive();
    error OutsideValidityWindow();
    error NotAuthorizedCaller();
    error WrongVault();
    error WrongToken();
    error TupleNotAllowed();
    error InvalidTuple();
    error QuoteExpired();
    error BadProviderSignature();
    error ZeroTotal();
    error PerJobCapExceeded();
    error TotalCapExceeded();
    error DailyCapExceeded();
    error InsufficientBalance();
    error InvalidDeadlines();
    error AllowanceNotConsumed();

    function owner() external view returns (address);
    function token() external view returns (address);
    function escrow() external view returns (address);

    function deposit(uint256 amount) external;
    function withdrawAvailable(uint256 amount) external;
    function createMandate(bytes32 mandateId, MandateParams calldata m) external;
    function setAllowed(
        bytes32 mandateId,
        bytes32 serviceHash,
        address provider,
        address evaluator,
        bool allowed
    ) external;
    function revokeMandate(bytes32 mandateId) external;
    function fundJob(FedoraTypes.Quote calldata q, bytes calldata providerSig) external;

    function getMandate(bytes32 mandateId) external view returns (Mandate memory);
    function isAllowed(bytes32 mandateId, bytes32 serviceHash, address provider, address evaluator)
        external
        view
        returns (bool);
    function cumulativeReserved(bytes32 mandateId) external view returns (uint256);
    function dailyReserved(bytes32 mandateId, uint256 day) external view returns (uint256);
    function availableBalance() external view returns (uint256);
    function domainSeparator() external view returns (bytes32);
}
