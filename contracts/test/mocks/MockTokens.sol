// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Plain 6-decimal token for unit tests. Live Aevum work always uses the real tUSD8.
contract MockERC20 is ERC20 {
    constructor() ERC20("Mock tUSD8", "mUSD8") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice Takes a 1% fee on every transfer while `feeOn` is true (T-SC08).
contract FeeOnTransferERC20 is MockERC20 {
    bool public feeOn;

    function setFee(bool on) external {
        feeOn = on;
    }

    function _update(address from, address to, uint256 value) internal override {
        if (feeOn && from != address(0) && to != address(0)) {
            uint256 fee = value / 100;
            super._update(from, address(0xFEE), fee);
            super._update(from, to, value - fee);
        } else {
            super._update(from, to, value);
        }
    }
}

/// @notice Calls an arbitrary target during every transfer to simulate a malicious token callback (T-SC07).
contract CallbackERC20 is MockERC20 {
    address public hookTarget;
    bytes public hookData;
    bool private _inHook;
    bool public lastHookOk;
    bytes public lastHookReturn;
    uint256 public hookCalls;

    function setHook(address target, bytes calldata data) external {
        hookTarget = target;
        hookData = data;
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (hookTarget != address(0) && !_inHook && from != address(0)) {
            _inHook = true;
            (bool ok, bytes memory ret) = hookTarget.call(hookData);
            lastHookOk = ok;
            lastHookReturn = ret;
            hookCalls++;
            _inHook = false;
        }
    }
}

/// @notice Reverts transfers to blocklisted addresses, like an issuer freeze (T-SC07, PRD §25).
contract BlockableERC20 is MockERC20 {
    mapping(address => bool) public blocked;

    error Blocked(address account);

    function setBlocked(address account, bool isBlocked) external {
        blocked[account] = isBlocked;
    }

    function _update(address from, address to, uint256 value) internal override {
        if (blocked[to]) revert Blocked(to);
        super._update(from, to, value);
    }
}
