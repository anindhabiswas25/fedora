// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IJobEscrow} from "./interfaces/IJobEscrow.sol";
import {IVaultFactory} from "./interfaces/IVaultFactory.sol";
import {FedoraTypes} from "./lib/FedoraTypes.sol";

/// @title JobEscrow
/// @notice Shared, non-upgradeable escrow for Fedora P0 jobs (PRD §12–§14, ADR-001).
/// @dev Lifecycle: FUNDED -> SUBMITTED -> COMPLETED | REJECTED, and FUNDED | SUBMITTED -> EXPIRED.
///      Settlement credits claimables atomically; tokens leave only through `claim` (pull payout).
///      There is no admin, no sweep, no pause and no upgrade path. Tokens sent here directly are never
///      credited to anyone (SC-05).
contract JobEscrow is IJobEscrow, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice tUSD8 on Aevum. Only this token can fund jobs.
    address public immutable token;
    /// @notice Platform fee recipient, fixed at deployment (PRD §12).
    address public immutable platform;
    /// @notice Only the deployer may bind the factory, and only once.
    address public immutable deployer;
    /// @notice VaultFactory acting as the vault registry. Set once by `bindFactory`.
    address public factory;

    /// @notice Sum of all funded-but-unsettled totals plus all unclaimed credits. Invariant: token balance >= this.
    uint256 public totalLiabilities;

    mapping(bytes32 jobId => Job) internal _jobs;
    mapping(bytes32 jobId => mapping(address beneficiary => uint256)) public claimable;

    constructor(address token_, address platform_) {
        if (token_ == address(0) || platform_ == address(0)) revert ZeroAddress();
        token = token_;
        platform = platform_;
        deployer = msg.sender;
    }

    /// @notice One-time binding of the vault factory. Must run before any job can be funded.
    function bindFactory(address factory_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (factory != address(0)) revert FactoryAlreadyBound();
        if (factory_ == address(0)) revert ZeroAddress();
        if (IVaultFactory(factory_).escrow() != address(this) || IVaultFactory(factory_).token() != token) {
            revert FactoryMismatch();
        }
        factory = factory_;
        emit FactoryBound(factory_);
    }

    /// @notice Creates a FUNDED job and pulls the exact total from the calling vault.
    /// @dev Callable only by a factory-registered vault funding its own quote. The vault has already checked
    ///      the provider signature, mandate caps and tuple approval (FedoraVault.fundJob).
    function createFunded(FedoraTypes.Quote calldata q) external nonReentrant {
        address f = factory;
        if (f == address(0)) revert FactoryNotBound();
        if (msg.sender != q.vault || !IVaultFactory(f).isVault(msg.sender)) revert NotRegisteredVault();
        if (q.token != token) revert WrongToken();
        if (q.platform != platform) revert WrongPlatform();
        if (q.jobId == bytes32(0)) revert ZeroJobId();
        if (_jobs[q.jobId].status != Status.NONE) revert JobExists();
        if (
            q.provider == address(0) || q.evaluator == address(0) || q.provider == q.evaluator
                || q.evaluator == q.platform
        ) revert InvalidParties();
        if (!(block.timestamp < q.deliveryDeadline && q.deliveryDeadline < q.reviewDeadline)) {
            revert InvalidDeadlines();
        }
        uint256 total = FedoraTypes.totalFees(q);
        if (total == 0) revert ZeroTotal();

        _jobs[q.jobId] = Job({
            vault: q.vault,
            deliveryDeadline: q.deliveryDeadline,
            provider: q.provider,
            reviewDeadline: q.reviewDeadline,
            evaluator: q.evaluator,
            status: Status.FUNDED,
            workerFee: q.workerFee,
            evaluatorFee: q.evaluatorFee,
            platformFee: q.platformFee,
            mandateId: q.mandateId,
            serviceVersionHash: q.serviceVersionHash,
            termsHash: q.termsHash,
            evidenceHash: bytes32(0),
            reasonHash: bytes32(0)
        });
        totalLiabilities += total;
        emit JobFunded(q.jobId, q.vault, q.provider, q.termsHash, total);

        IERC20 t = IERC20(token);
        uint256 before = t.balanceOf(address(this));
        t.safeTransferFrom(msg.sender, address(this), total);
        uint256 received = t.balanceOf(address(this)) - before;
        if (received != total) revert UnexpectedBalanceDelta(total, received);
    }

    /// @notice Provider commits exactly one evidence hash before the delivery deadline.
    function submit(bytes32 jobId, bytes32 evidenceHash) external {
        Job storage job = _jobs[jobId];
        if (job.status != Status.FUNDED) revert InvalidStatus(job.status);
        if (msg.sender != job.provider) revert NotProvider();
        if (block.timestamp >= job.deliveryDeadline) revert DeadlinePassed();
        if (evidenceHash == bytes32(0)) revert ZeroEvidence();
        job.evidenceHash = evidenceHash;
        job.status = Status.SUBMITTED;
        emit EvidenceSubmitted(jobId, evidenceHash);
    }

    /// @notice Applies the assigned evaluator's signed ACCEPT or REJECT. Anyone may relay it; the signature
    ///         binds the job, the evidence and the decision, and the recipients and amounts come from storage.
    function settle(bytes32 jobId, FedoraTypes.Verdict calldata v, bytes calldata evaluatorSig)
        external
        nonReentrant
    {
        Job storage job = _jobs[jobId];
        if (job.status != Status.SUBMITTED) revert InvalidStatus(job.status);
        if (block.timestamp >= job.reviewDeadline) revert DeadlinePassed();
        if (v.jobId != jobId || v.evidenceHash != job.evidenceHash) revert VerdictMismatch();
        if (block.timestamp >= v.validUntil) revert VerdictExpired();
        if (v.decision != FedoraTypes.DECISION_ACCEPT && v.decision != FedoraTypes.DECISION_REJECT) {
            revert InvalidDecision(v.decision);
        }
        address signer =
            ECDSA.recover(FedoraTypes.digest(domainSeparator(), FedoraTypes.hashVerdict(v)), evaluatorSig);
        if (signer != job.evaluator) revert NotEvaluator(signer);

        job.reasonHash = v.reasonHash;
        if (v.decision == FedoraTypes.DECISION_ACCEPT) {
            job.status = Status.COMPLETED;
            _credit(jobId, job.provider, job.workerFee);
            _credit(jobId, job.evaluator, job.evaluatorFee);
            _credit(jobId, platform, job.platformFee);
        } else {
            job.status = Status.REJECTED;
            _credit(jobId, job.evaluator, job.evaluatorFee);
            _credit(jobId, job.vault, job.workerFee + job.platformFee);
        }
        // forge-lint: disable-next-line(reentrancy-events) the only prior call is the ecrecover precompile
        emit JobFinalized(jobId, job.status, v.reasonHash);
    }

    /// @notice Permissionless timeout: a full refund to the vault once the applicable deadline has passed.
    function expire(bytes32 jobId) external nonReentrant {
        Job storage job = _jobs[jobId];
        Status s = job.status;
        bool expirable = (s == Status.FUNDED && block.timestamp >= job.deliveryDeadline)
            || (s == Status.SUBMITTED && block.timestamp >= job.reviewDeadline);
        if (!expirable) {
            if (s != Status.FUNDED && s != Status.SUBMITTED) revert InvalidStatus(s);
            revert NotExpirable();
        }
        job.status = Status.EXPIRED;
        _credit(jobId, job.vault, job.workerFee + job.evaluatorFee + job.platformFee);
        emit JobFinalized(jobId, Status.EXPIRED, bytes32(0));
    }

    /// @notice Permissionless payout trigger. Transfers only to the recorded beneficiary. A failed transfer
    ///         reverts and leaves the credit claimable; other beneficiaries are unaffected.
    function claim(bytes32 jobId, address beneficiary) external nonReentrant {
        uint256 amount = claimable[jobId][beneficiary];
        if (amount == 0) revert NothingToClaim();
        claimable[jobId][beneficiary] = 0;
        totalLiabilities -= amount;
        emit ClaimPaid(jobId, beneficiary, amount);
        IERC20(token).safeTransfer(beneficiary, amount);
    }

    function getJob(bytes32 jobId) external view returns (Job memory) {
        return _jobs[jobId];
    }

    /// @notice EIP-712 domain for Verdict and Delivery messages: "Fedora", "1", chainid, this contract.
    function domainSeparator() public view returns (bytes32) {
        return FedoraTypes.domainSeparator(block.chainid, address(this));
    }

    /// @dev Moves `amount` from the job's funded balance into a claimable credit. totalLiabilities is unchanged.
    function _credit(bytes32 jobId, address beneficiary, uint256 amount) private {
        if (amount == 0) return;
        claimable[jobId][beneficiary] += amount;
        // forge-lint: disable-next-line(reentrancy-events) callers only made ecrecover (settle) or no calls (expire)
        emit ClaimCredited(jobId, beneficiary, amount);
    }
}
