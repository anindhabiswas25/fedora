// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IFedoraVault} from "./interfaces/IFedoraVault.sol";
import {IJobEscrow} from "./interfaces/IJobEscrow.sol";
import {FedoraTypes} from "./lib/FedoraTypes.sol";

/// @title FedoraVault
/// @notice One customer's treasury. The immutable owner deposits and withdraws, and grants capped mandates
///         that let a buyer agent fund jobs, and nothing else (PRD §09, FR-05, SEC-01).
/// @dev Funded money moves to JobEscrow, so the vault's token balance is exactly its available balance.
///      Caps count gross reservations; refunds never restore spending authority. Days are UTC buckets
///      floor(block.timestamp / 86400), not a rolling 24 hours.
contract FedoraVault is IFedoraVault, ReentrancyGuard {
    using SafeERC20 for IERC20;

    address public immutable owner;
    address public immutable token;
    address public immutable escrow;
    address public immutable factory;

    mapping(bytes32 mandateId => Mandate) internal _mandates;
    mapping(bytes32 mandateId => mapping(bytes32 tupleHash => bool)) internal _allowed;
    mapping(bytes32 mandateId => uint256) public cumulativeReserved;
    mapping(bytes32 mandateId => mapping(uint256 day => uint256)) public dailyReserved;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address owner_, address token_, address escrow_) {
        if (owner_ == address(0) || token_ == address(0) || escrow_ == address(0)) revert ZeroAddress();
        owner = owner_;
        token = token_;
        escrow = escrow_;
        factory = msg.sender;
    }

    // ---------------------------------------------------------------- treasury

    /// @notice Pulls `amount` from the owner. Rejects fee-on-transfer behavior by checking the balance delta.
    function deposit(uint256 amount) external nonReentrant onlyOwner {
        if (amount == 0) revert ZeroAmount();
        emit Deposited(address(this), amount);
        IERC20 t = IERC20(token);
        uint256 before = t.balanceOf(address(this));
        t.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = t.balanceOf(address(this)) - before;
        if (received != amount) revert UnexpectedBalanceDelta(amount, received);
    }

    /// @notice Withdraws available funds, always to the immutable owner. Escrowed funds are not here.
    function withdrawAvailable(uint256 amount) external nonReentrant onlyOwner {
        if (amount == 0) revert ZeroAmount();
        if (amount > IERC20(token).balanceOf(address(this))) revert InsufficientBalance();
        emit Withdrawn(address(this), amount);
        IERC20(token).safeTransfer(owner, amount);
    }

    // ---------------------------------------------------------------- mandates

    function createMandate(bytes32 mandateId, MandateParams calldata m) external onlyOwner {
        if (mandateId == bytes32(0)) revert InvalidMandate();
        if (_mandates[mandateId].exists) revert MandateExists();
        if (m.agent == address(0)) revert ZeroAddress();
        if (
            m.validUntil <= m.validFrom || m.maxJobDuration == 0 || m.perJobCap == 0
                || m.perJobCap > m.dailyCap || m.dailyCap > m.totalCap
        ) revert InvalidMandate();
        _mandates[mandateId] = Mandate({
            agent: m.agent,
            validFrom: m.validFrom,
            validUntil: m.validUntil,
            maxJobDuration: m.maxJobDuration,
            exists: true,
            active: true,
            totalCap: m.totalCap,
            dailyCap: m.dailyCap,
            perJobCap: m.perJobCap
        });
        emit MandateCreated(mandateId, m.agent);
    }

    /// @notice Approves or removes a (service version, provider, evaluator) tuple for a mandate.
    function setAllowed(
        bytes32 mandateId,
        bytes32 serviceHash,
        address provider,
        address evaluator,
        bool allowed
    ) external onlyOwner {
        if (!_mandates[mandateId].exists) revert UnknownMandate();
        if (
            serviceHash == bytes32(0) || provider == address(0) || evaluator == address(0)
                || provider == evaluator
        ) {
            revert InvalidTuple();
        }
        bytes32 tupleHash = FedoraTypes.allowedTupleHash(serviceHash, provider, evaluator);
        _allowed[mandateId][tupleHash] = allowed;
        emit AllowedChanged(mandateId, tupleHash, allowed);
    }

    /// @notice Permanently stops new funding under the mandate. Funded jobs keep their terms.
    function revokeMandate(bytes32 mandateId) external onlyOwner {
        Mandate storage m = _mandates[mandateId];
        if (!m.exists) revert UnknownMandate();
        m.active = false;
        emit MandateRevoked(mandateId);
    }

    // ---------------------------------------------------------------- funding

    /// @notice Funds a provider-signed quote under a mandate (PRD §09 ALLOW rule). Funding is atomic: the
    ///         counters, the exact transfer and the job creation all happen or none do.
    function fundJob(FedoraTypes.Quote calldata q, bytes calldata providerSig) external nonReentrant {
        Mandate storage m = _mandates[q.mandateId];
        if (!m.exists) revert UnknownMandate();
        if (msg.sender != m.agent && msg.sender != owner) revert NotAuthorizedCaller();
        if (!m.active) revert MandateInactive();
        if (block.timestamp < m.validFrom || block.timestamp >= m.validUntil) revert OutsideValidityWindow();
        if (q.vault != address(this)) revert WrongVault();
        if (q.token != token) revert WrongToken();
        if (!_allowed[
                q.mandateId
            ][FedoraTypes.allowedTupleHash(q.serviceVersionHash, q.provider, q.evaluator)]) {
            revert TupleNotAllowed();
        }
        if (block.timestamp >= q.quoteExpiry) revert QuoteExpired();
        if (
            ECDSA.recover(FedoraTypes.digest(domainSeparator(), FedoraTypes.hashQuote(q)), providerSig)
                != q.provider
        ) {
            revert BadProviderSignature();
        }

        uint256 total = FedoraTypes.totalFees(q);
        if (total == 0) revert ZeroTotal();
        if (total > m.perJobCap) revert PerJobCapExceeded();
        uint256 cumulative = cumulativeReserved[q.mandateId] + total;
        if (cumulative > m.totalCap) revert TotalCapExceeded();
        uint256 day = block.timestamp / 1 days;
        uint256 daily = dailyReserved[q.mandateId][day] + total;
        if (daily > m.dailyCap) revert DailyCapExceeded();
        if (!(block.timestamp < q.deliveryDeadline && q.deliveryDeadline < q.reviewDeadline
                    && q.reviewDeadline <= block.timestamp + m.maxJobDuration)) revert InvalidDeadlines();

        IERC20 t = IERC20(token);
        uint256 before = t.balanceOf(address(this));
        if (before < total) revert InsufficientBalance();

        cumulativeReserved[q.mandateId] = cumulative;
        dailyReserved[q.mandateId][day] = daily;
        // forge-lint: disable-next-line(reentrancy-events) prior calls are ecrecover and a view balanceOf
        emit JobReserved(q.mandateId, q.jobId, total, day);

        t.forceApprove(escrow, total);
        IJobEscrow(escrow).createFunded(q);
        if (t.allowance(address(this), escrow) != 0) revert AllowanceNotConsumed();
        uint256 sent = before - t.balanceOf(address(this));
        if (sent != total) revert UnexpectedBalanceDelta(total, sent);
    }

    // ---------------------------------------------------------------- views

    function getMandate(bytes32 mandateId) external view returns (Mandate memory) {
        return _mandates[mandateId];
    }

    function isAllowed(bytes32 mandateId, bytes32 serviceHash, address provider, address evaluator)
        external
        view
        returns (bool)
    {
        return _allowed[mandateId][FedoraTypes.allowedTupleHash(serviceHash, provider, evaluator)];
    }

    function availableBalance() external view returns (uint256) {
        return IERC20(token).balanceOf(address(this));
    }

    /// @notice EIP-712 domain for Quote messages: "Fedora", "1", chainid, this vault.
    function domainSeparator() public view returns (bytes32) {
        return FedoraTypes.domainSeparator(block.chainid, address(this));
    }
}
