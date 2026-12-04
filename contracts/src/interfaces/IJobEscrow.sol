// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {FedoraTypes} from "../lib/FedoraTypes.sol";

/// @title IJobEscrow
/// @notice Shared escrow for Fedora jobs (PRD §12–§14). Holds funded jobs and pays out by pull-based claims.
interface IJobEscrow {
    /// @dev Frozen order; must match packages/domain/src/states.ts OnChainJobStatus.
    enum Status {
        NONE,
        FUNDED,
        SUBMITTED,
        COMPLETED,
        REJECTED,
        EXPIRED
    }

    struct Job {
        address vault;
        uint64 deliveryDeadline;
        address provider;
        uint64 reviewDeadline;
        address evaluator;
        Status status;
        uint256 workerFee;
        uint256 evaluatorFee;
        uint256 platformFee;
        bytes32 mandateId;
        bytes32 serviceVersionHash;
        bytes32 termsHash;
        bytes32 evidenceHash;
        bytes32 reasonHash;
    }

    event FactoryBound(address indexed factory);
    event JobFunded(
        bytes32 indexed jobId,
        address indexed vault,
        address indexed provider,
        bytes32 termsHash,
        uint256 total
    );
    event EvidenceSubmitted(bytes32 indexed jobId, bytes32 evidenceHash);
    event JobFinalized(bytes32 indexed jobId, Status indexed status, bytes32 reasonHash);
    event ClaimCredited(bytes32 indexed jobId, address indexed beneficiary, uint256 amount);
    event ClaimPaid(bytes32 indexed jobId, address indexed beneficiary, uint256 amount);

    error NotDeployer();
    error FactoryAlreadyBound();
    error FactoryNotBound();
    error FactoryMismatch();
    error ZeroAddress();
    error NotRegisteredVault();
    error WrongToken();
    error WrongPlatform();
    error InvalidParties();
    error InvalidDeadlines();
    error ZeroTotal();
    error ZeroJobId();
    error JobExists();
    error UnexpectedBalanceDelta(uint256 expected, uint256 actual);
    error InvalidStatus(Status actual);
    error NotProvider();
    error ZeroEvidence();
    error DeadlinePassed();
    error NotExpirable();
    error VerdictMismatch();
    error VerdictExpired();
    error InvalidDecision(uint8 decision);
    error NotEvaluator(address recovered);
    error NothingToClaim();

    function token() external view returns (address);
    function platform() external view returns (address);
    function factory() external view returns (address);
    function bindFactory(address factory_) external;

    function createFunded(FedoraTypes.Quote calldata q) external;
    function submit(bytes32 jobId, bytes32 evidenceHash) external;
    function settle(bytes32 jobId, FedoraTypes.Verdict calldata v, bytes calldata evaluatorSig) external;
    function expire(bytes32 jobId) external;
    function claim(bytes32 jobId, address beneficiary) external;

    function getJob(bytes32 jobId) external view returns (Job memory);
    function claimable(bytes32 jobId, address beneficiary) external view returns (uint256);
    function totalLiabilities() external view returns (uint256);
    function domainSeparator() external view returns (bytes32);
}
