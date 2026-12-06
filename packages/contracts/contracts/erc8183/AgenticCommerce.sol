// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ERC165Checker} from "@openzeppelin/contracts/utils/introspection/ERC165Checker.sol";
import {IACPHook} from "./IACPHook.sol";
import {IAgenticCommerce} from "./IAgenticCommerce.sol";

/// @title AgenticCommerce — an ERC-8183 job escrow (draft 2026-02-25). No owner, no upgrades, no admin.
/// @notice One job: a client escrows a budget for a provider; the job's evaluator alone completes it
///         (provider paid) or rejects it (client refunded). After expiry anyone can refund the client.
///
///         Open ──fund──▶ Funded ──submit──▶ Submitted ──complete──▶ Completed  (provider paid, minus fee)
///          │               │                  │
///          └─reject────────┴─reject───────────┴─reject──▶ Rejected            (client refunded)
///                          └──────claimRefund─┴──────────▶ Expired             (after expiredAt; never hooked)
///
///         Fees: an optional platform fee (immutable, ≤ 10 %) is taken only on completion.
contract AgenticCommerce is IAgenticCommerce, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint16 public constant MAX_FEE_BPS = 1_000;
    /// @notice Gas forwarded to each hook call, so a hook cannot consume the whole transaction.
    uint256 public constant HOOK_GAS_LIMIT = 1_000_000;

    IERC20 public immutable override paymentToken;
    address public immutable platformTreasury;
    uint16 public immutable platformFeeBP;

    uint256 public jobCounter;
    mapping(uint256 => Job) private _jobs;

    constructor(IERC20 token, address treasury, uint16 feeBP) {
        if (address(token) == address(0) || treasury == address(0)) revert ZeroAddress();
        if (feeBP > MAX_FEE_BPS) revert FeesTooHigh();
        paymentToken = token;
        platformTreasury = treasury;
        platformFeeBP = feeBP;
    }

    // ─── Jobs ─────────────────────────────────────────────────────────────────
    function createJob(address provider, address evaluator, uint256 expiredAt, string calldata description, address hook)
        external
        nonReentrant
        returns (uint256 jobId)
    {
        if (evaluator == address(0)) revert ZeroAddress();
        if (expiredAt <= block.timestamp) revert ExpiryTooShort();
        if (hook != address(0) && !ERC165Checker.supportsInterface(hook, type(IACPHook).interfaceId)) revert InvalidJob();
        jobId = ++jobCounter;
        _jobs[jobId] = Job({
            id: jobId,
            client: msg.sender,
            provider: provider,
            evaluator: evaluator,
            description: description,
            budget: 0,
            expiredAt: expiredAt,
            status: JobStatus.Open,
            hook: hook
        });
        emit JobCreated(jobId, msg.sender, provider, evaluator, expiredAt, hook);
        _afterHook(hook, jobId, msg.sig, abi.encode(msg.sender, provider, evaluator));
    }

    function setProvider(uint256 jobId, address provider_, bytes calldata optParams) external nonReentrant {
        Job storage j = _job(jobId);
        if (msg.sender != j.client) revert Unauthorized();
        if (j.status != JobStatus.Open) revert WrongStatus();
        if (j.provider != address(0)) revert WrongStatus();
        if (provider_ == address(0)) revert ZeroAddress();
        bytes memory data = abi.encode(provider_, optParams);
        _beforeHook(j.hook, jobId, msg.sig, data);
        j.provider = provider_;
        emit ProviderSet(jobId, provider_);
        _afterHook(j.hook, jobId, msg.sig, data);
    }

    function setBudget(uint256 jobId, uint256 amount, bytes calldata optParams) external nonReentrant {
        Job storage j = _job(jobId);
        if (msg.sender != j.client && msg.sender != j.provider) revert Unauthorized();
        if (j.status != JobStatus.Open) revert WrongStatus();
        bytes memory data = abi.encode(amount, optParams);
        _beforeHook(j.hook, jobId, msg.sig, data);
        j.budget = amount;
        emit BudgetSet(jobId, amount);
        _afterHook(j.hook, jobId, msg.sig, data);
    }

    /// @param expectedBudget must equal the job's budget, so a last-moment setBudget cannot change what is paid.
    function fund(uint256 jobId, uint256 expectedBudget, bytes calldata optParams) external nonReentrant {
        Job storage j = _job(jobId);
        if (msg.sender != j.client) revert Unauthorized();
        if (j.status != JobStatus.Open) revert WrongStatus();
        if (j.provider == address(0)) revert ProviderNotSet();
        if (j.budget == 0) revert ZeroBudget();
        if (j.budget != expectedBudget) revert BudgetMismatch();
        if (block.timestamp >= j.expiredAt) revert ExpiryTooShort();
        _beforeHook(j.hook, jobId, msg.sig, optParams);
        j.status = JobStatus.Funded;
        paymentToken.safeTransferFrom(msg.sender, address(this), j.budget);
        emit JobFunded(jobId, msg.sender, j.budget);
        _afterHook(j.hook, jobId, msg.sig, optParams);
    }

    function submit(uint256 jobId, bytes32 deliverable, bytes calldata optParams) external nonReentrant {
        Job storage j = _job(jobId);
        if (msg.sender != j.provider) revert Unauthorized();
        if (j.status != JobStatus.Funded) revert WrongStatus();
        if (block.timestamp >= j.expiredAt) revert WrongStatus();
        bytes memory data = abi.encode(deliverable, optParams);
        _beforeHook(j.hook, jobId, msg.sig, data);
        j.status = JobStatus.Submitted;
        emit JobSubmitted(jobId, msg.sender, deliverable);
        _afterHook(j.hook, jobId, msg.sig, data);
    }

    function complete(uint256 jobId, bytes32 reason, bytes calldata optParams) external nonReentrant {
        Job storage j = _job(jobId);
        if (msg.sender != j.evaluator) revert Unauthorized();
        if (j.status != JobStatus.Submitted) revert WrongStatus();
        bytes memory data = abi.encode(reason, optParams);
        _beforeHook(j.hook, jobId, msg.sig, data);
        j.status = JobStatus.Completed;
        uint256 amount = j.budget;
        uint256 fee = (amount * platformFeeBP) / 10_000;
        if (fee != 0) paymentToken.safeTransfer(platformTreasury, fee);
        paymentToken.safeTransfer(j.provider, amount - fee);
        emit JobCompleted(jobId, msg.sender, reason);
        emit PaymentReleased(jobId, j.provider, amount - fee);
        _afterHook(j.hook, jobId, msg.sig, data);
    }

    /// @notice Open: the client may cancel. Funded or Submitted: only the evaluator may reject (client refunded).
    function reject(uint256 jobId, bytes32 reason, bytes calldata optParams) external nonReentrant {
        Job storage j = _job(jobId);
        JobStatus st = j.status;
        if (st == JobStatus.Open) {
            if (msg.sender != j.client) revert Unauthorized();
        } else if (st == JobStatus.Funded || st == JobStatus.Submitted) {
            if (msg.sender != j.evaluator) revert Unauthorized();
        } else {
            revert WrongStatus();
        }
        bytes memory data = abi.encode(reason, optParams);
        _beforeHook(j.hook, jobId, msg.sig, data);
        j.status = JobStatus.Rejected;
        emit JobRejected(jobId, msg.sender, reason);
        if (st != JobStatus.Open) {
            paymentToken.safeTransfer(j.client, j.budget);
            emit Refunded(jobId, j.client, j.budget);
        }
        _afterHook(j.hook, jobId, msg.sig, data);
    }

    /// @notice After expiry, anyone may return a funded or submitted job's escrow to the client. Never hooked:
    ///         no hook can block this recovery path.
    function claimRefund(uint256 jobId) external nonReentrant {
        Job storage j = _job(jobId);
        if (j.status != JobStatus.Funded && j.status != JobStatus.Submitted) revert WrongStatus();
        if (block.timestamp < j.expiredAt) revert WrongStatus();
        j.status = JobStatus.Expired;
        paymentToken.safeTransfer(j.client, j.budget);
        emit JobExpired(jobId);
        emit Refunded(jobId, j.client, j.budget);
    }

    function getJob(uint256 jobId) external view returns (Job memory) {
        return _job(jobId);
    }

    // ─── Internals ────────────────────────────────────────────────────────────
    function _job(uint256 jobId) internal view returns (Job storage j) {
        if (jobId == 0 || jobId > jobCounter) revert InvalidJob();
        j = _jobs[jobId];
    }

    function _beforeHook(address hook, uint256 jobId, bytes4 selector, bytes memory data) internal {
        if (hook != address(0)) IACPHook(hook).beforeAction{gas: HOOK_GAS_LIMIT}(jobId, selector, data);
    }

    function _afterHook(address hook, uint256 jobId, bytes4 selector, bytes memory data) internal {
        if (hook != address(0)) IACPHook(hook).afterAction{gas: HOOK_GAS_LIMIT}(jobId, selector, data);
    }
}
