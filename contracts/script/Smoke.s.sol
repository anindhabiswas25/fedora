// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {JobEscrow} from "../src/JobEscrow.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {FedoraVault} from "../src/FedoraVault.sol";
import {IFedoraVault} from "../src/interfaces/IFedoraVault.sol";
import {IJobEscrow} from "../src/interfaces/IJobEscrow.sol";
import {FedoraTypes} from "../src/lib/FedoraTypes.sol";

/// @notice Real funded jobs against a deployed system (T-SC12). Each role signs with its own key.
/// @dev Env: ESCROW_ADDRESS, VAULT_FACTORY_ADDRESS, OWNER_PK, AGENT_PK, PROVIDER_PK, EVALUATOR_PK, KEEPER_PK.
///      Entry points: accept(), reject(), fundShort(), expireAndClaim(bytes32).
///      Amounts are tiny: one job costs 0.02 tUSD8.
contract Smoke is Script {
    uint256 internal constant WORKER_FEE = 16_000;
    uint256 internal constant EVALUATOR_FEE = 2_500;
    uint256 internal constant PLATFORM_FEE = 1_500;
    uint256 internal constant TOTAL = WORKER_FEE + EVALUATOR_FEE + PLATFORM_FEE;
    bytes32 internal constant MANDATE = keccak256("fedora.smoke.mandate.v1");
    bytes32 internal constant SERVICE = keccak256("fedora.smoke.service.reference-api@1.0.0");

    JobEscrow internal escrow;
    VaultFactory internal factory;
    IERC20 internal token;
    uint256 internal ownerPk;
    uint256 internal agentPk;
    uint256 internal providerPk;
    uint256 internal evaluatorPk;
    uint256 internal keeperPk;

    function _load() internal {
        escrow = JobEscrow(vm.envAddress("ESCROW_ADDRESS"));
        factory = VaultFactory(vm.envAddress("VAULT_FACTORY_ADDRESS"));
        token = IERC20(escrow.token());
        ownerPk = vm.envUint("OWNER_PK");
        agentPk = vm.envUint("AGENT_PK");
        providerPk = vm.envUint("PROVIDER_PK");
        evaluatorPk = vm.envUint("EVALUATOR_PK");
        keeperPk = vm.envUint("KEEPER_PK");
    }

    /// Creates the owner's vault, deposits, creates the mandate and approves the tuple if needed.
    function _ensureVault() internal returns (FedoraVault vault) {
        address owner = vm.addr(ownerPk);
        address existing = factory.vaultOf(owner);
        vm.startBroadcast(ownerPk);
        vault = existing == address(0) ? FedoraVault(factory.createVault()) : FedoraVault(existing);
        uint256 balance = token.balanceOf(address(vault));
        if (balance < TOTAL) {
            uint256 topUp = TOTAL * 5;
            require(token.balanceOf(owner) >= topUp, "Smoke: owner needs 0.1 tUSD8 (faucet)");
            token.approve(address(vault), topUp);
            vault.deposit(topUp);
        }
        if (!vault.getMandate(MANDATE).exists) {
            vault.createMandate(
                MANDATE,
                IFedoraVault.MandateParams({
                    agent: vm.addr(agentPk),
                    validFrom: uint64(block.timestamp),
                    validUntil: uint64(block.timestamp + 90 days),
                    maxJobDuration: 1 hours,
                    totalCap: 1_000_000,
                    dailyCap: 500_000,
                    perJobCap: 50_000
                })
            );
        }
        if (!vault.isAllowed(MANDATE, SERVICE, vm.addr(providerPk), vm.addr(evaluatorPk))) {
            vault.setAllowed(MANDATE, SERVICE, vm.addr(providerPk), vm.addr(evaluatorPk), true);
        }
        vm.stopBroadcast();
    }

    function _fund(FedoraVault vault, uint64 deliveryIn, uint64 reviewIn) internal returns (bytes32 jobId) {
        jobId = keccak256(abi.encode("fedora.smoke.job", address(vault), block.timestamp, gasleft()));
        FedoraTypes.Quote memory q = FedoraTypes.Quote({
            jobId: jobId,
            vault: address(vault),
            mandateId: MANDATE,
            provider: vm.addr(providerPk),
            evaluator: vm.addr(evaluatorPk),
            platform: escrow.platform(),
            token: address(token),
            serviceVersionHash: SERVICE,
            termsHash: keccak256(abi.encode("fedora.smoke.terms", jobId)),
            workerFee: WORKER_FEE,
            evaluatorFee: EVALUATOR_FEE,
            platformFee: PLATFORM_FEE,
            quoteExpiry: uint64(block.timestamp + 120),
            deliveryDeadline: uint64(block.timestamp + deliveryIn),
            reviewDeadline: uint64(block.timestamp + reviewIn)
        });
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(providerPk, FedoraTypes.digest(vault.domainSeparator(), FedoraTypes.hashQuote(q)));
        vm.startBroadcast(agentPk);
        vault.fundJob(q, abi.encodePacked(r, s, v));
        vm.stopBroadcast();
        console.log("funded job");
        console.logBytes32(jobId);
    }

    function _submitAndSettle(bytes32 jobId, uint8 decision) internal {
        bytes32 evidenceHash = keccak256(abi.encode("fedora.smoke.evidence", jobId));
        vm.startBroadcast(providerPk);
        escrow.submit(jobId, evidenceHash);
        vm.stopBroadcast();

        FedoraTypes.Verdict memory verdict = FedoraTypes.Verdict({
            jobId: jobId,
            evidenceHash: evidenceHash,
            decision: decision,
            reasonHash: keccak256(abi.encode("fedora.smoke.verdict", jobId, decision)),
            validUntil: uint64(block.timestamp + 300)
        });
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(evaluatorPk, FedoraTypes.digest(escrow.domainSeparator(), FedoraTypes.hashVerdict(verdict)));
        vm.startBroadcast(keeperPk); // the keeper relays the evaluator's signed verdict
        escrow.settle(jobId, verdict, abi.encodePacked(r, s, v));
        vm.stopBroadcast();
    }

    function _claimAll(bytes32 jobId, address vault) internal {
        address[4] memory who = [vm.addr(providerPk), vm.addr(evaluatorPk), escrow.platform(), vault];
        vm.startBroadcast(keeperPk);
        for (uint256 i; i < who.length; ++i) {
            if (escrow.claimable(jobId, who[i]) > 0) escrow.claim(jobId, who[i]);
        }
        vm.stopBroadcast();
    }

    function _report(bytes32 jobId) internal view {
        IJobEscrow.Job memory job = escrow.getJob(jobId);
        console.log("status (1 FUNDED 2 SUBMITTED 3 COMPLETED 4 REJECTED 5 EXPIRED):", uint8(job.status));
        console.log("escrow liabilities:", escrow.totalLiabilities());
    }

    function accept() external {
        _load();
        FedoraVault vault = _ensureVault();
        bytes32 jobId = _fund(vault, 300, 600);
        _submitAndSettle(jobId, FedoraTypes.DECISION_ACCEPT);
        _claimAll(jobId, address(vault));
        _report(jobId);
    }

    function reject() external {
        _load();
        FedoraVault vault = _ensureVault();
        bytes32 jobId = _fund(vault, 300, 600);
        _submitAndSettle(jobId, FedoraTypes.DECISION_REJECT);
        _claimAll(jobId, address(vault));
        _report(jobId);
    }

    /// Funds a job with a 30 s delivery window and no submission, so it can be expired afterwards.
    function fundShort() external {
        _load();
        FedoraVault vault = _ensureVault();
        bytes32 jobId = _fund(vault, 30, 60);
        _report(jobId);
    }

    function expireAndClaim(bytes32 jobId) external {
        _load();
        vm.startBroadcast(keeperPk);
        escrow.expire(jobId);
        vm.stopBroadcast();
        _claimAll(jobId, escrow.getJob(jobId).vault);
        _report(jobId);
    }
}
