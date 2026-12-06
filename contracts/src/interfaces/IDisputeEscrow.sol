// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {FedoraTypes} from "../lib/FedoraTypes.sol";

/// @title IDisputeEscrow
/// @notice Settlement mode "dispute-v1" (ADR-006): JobEscrow's fixed-price lifecycle plus a challenge window
///         and a fixed arbitrator. Deployed beside JobEscrow, never instead of it.
interface IDisputeEscrow {
    /// @dev Frozen order; must match packages/qday settlement adapter "dispute-v1".
    enum Status {
        NONE,
        FUNDED,
        SUBMITTED,
        DECIDED,
        DISPUTED,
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
        uint8 proposed;
        uint64 challengeDeadline;
        uint64 resolutionDeadline;
        uint256 workerFee;
        uint256 evaluatorFee;
        uint256 platformFee;
        bytes32 mandateId;
        bytes32 serviceVersionHash;
        bytes32 termsHash;
        bytes32 evidenceHash;
        bytes32 reasonHash;
        bytes32 disputeReasonHash;
    }

    /// @notice The arbitrator's decision on a disputed job: same fields as a Verdict, its own type.
    struct Resolution {
        bytes32 jobId;
        bytes32 evidenceHash;
        uint8 decision;
        bytes32 reasonHash;
        uint64 validUntil;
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
    event VerdictProposed(
        bytes32 indexed jobId, uint8 decision, bytes32 reasonHash, uint64 challengeDeadline
    );
    event Disputed(
        bytes32 indexed jobId, address indexed disputant, bytes32 reasonHash, uint64 resolutionDeadline
    );
    event Resolved(bytes32 indexed jobId, uint8 decision, bytes32 reasonHash);
    event JobFinalized(bytes32 indexed jobId, Status indexed status, bytes32 reasonHash);
    event ClaimCredited(bytes32 indexed jobId, address indexed beneficiary, uint256 amount);
    event ClaimPaid(bytes32 indexed jobId, address indexed beneficiary, uint256 amount);

    error NotDeployer();
    error FactoryAlreadyBound();
    error FactoryNotBound();
    error FactoryMismatch();
    error ZeroAddress();
    error InvalidWindows();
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
    error NotFinalizable();
    error VerdictMismatch();
    error VerdictExpired();
    error InvalidDecision(uint8 decision);
    error NotEvaluator(address recovered);
    error NotArbitrator(address recovered);
    error NotDisputant();
    error ZeroReason();
    error NothingToClaim();

    function token() external view returns (address);
    function platform() external view returns (address);
    function arbitrator() external view returns (address);
    function challengeWindow() external view returns (uint64);
    function resolutionWindow() external view returns (uint64);
    function factory() external view returns (address);
    function bindFactory(address factory_) external;

    function createFunded(FedoraTypes.Quote calldata q) external;
    function submit(bytes32 jobId, bytes32 evidenceHash) external;
    function settle(bytes32 jobId, FedoraTypes.Verdict calldata v, bytes calldata evaluatorSig) external;
    function dispute(bytes32 jobId, bytes32 reasonHash) external;
    function resolve(bytes32 jobId, Resolution calldata r, bytes calldata arbitratorSig) external;
    function finalize(bytes32 jobId) external;
    function expire(bytes32 jobId) external;
    function claim(bytes32 jobId, address beneficiary) external;

    function getJob(bytes32 jobId) external view returns (Job memory);
    function claimable(bytes32 jobId, address beneficiary) external view returns (uint256);
    function totalLiabilities() external view returns (uint256);
    function domainSeparator() external view returns (bytes32);
}
