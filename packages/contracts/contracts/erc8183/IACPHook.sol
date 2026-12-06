// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

/// @title IACPHook — ERC-8183 (Agentic Commerce, draft 2026-02-25) hook interface.
/// @notice Called by the job contract before and after each hookable action (setProvider, setBudget, fund,
///         submit, complete, reject; createJob calls afterAction only). `selector` is the core function's
///         selector; `data` is that function's arguments, encoded as the spec's table says. Never called
///         on claimRefund, so a hook can never block a refund after expiry.
interface IACPHook is IERC165 {
    function beforeAction(uint256 jobId, bytes4 selector, bytes calldata data) external;
    function afterAction(uint256 jobId, bytes4 selector, bytes calldata data) external;
}
