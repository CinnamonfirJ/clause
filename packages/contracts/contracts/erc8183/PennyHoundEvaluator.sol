// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {IACPHook} from "./IACPHook.sol";
import {IAgenticCommerce} from "./IAgenticCommerce.sol";
import {IClauseProcessor} from "../interfaces/IClauseProcessor.sol";

/// @title PennyHoundEvaluator — a trustless ERC-8183 evaluator + hook with a provider bond.
/// @notice ERC-8183 lets one evaluator address complete (pay) or reject (refund) a job, and its draft admits a
///         malicious evaluator can decide anything. Here the evaluator is code: the job's terms are fixed before
///         funding, the hook timestamps the delivery on-chain, and `evaluate` (permissionless) runs a PennyHound
///         TAP-02 circuit over the 41-byte input. Verdict 1 completes the job, 0 rejects it. Same input, same
///         verdict, for anyone.
///
///         Job setup (client): createJob(provider, evaluator = this, expiredAt, description, hook = this),
///         then setTerms. Funding is blocked until terms exist; terms are frozen from that moment.
///         Provider: submit(deliverable = keccak256(abi.encodePacked(responseHash, deliveredValue))).
///         Anyone: evaluate(jobId, responseHash, deliveredValue).
///
///         Bond: a provider may stake a bond here. A rejected or expired job slashes up to the job's budget from
///         it to the client, on top of the refund. Reputation counts completed, rejected and expired jobs.
contract PennyHoundEvaluator is IACPHook, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant WITHDRAW_DELAY = 15 minutes;

    /// @notice The single job contract this evaluator serves. Bonds can only be slashed by its jobs.
    IAgenticCommerce public immutable acp;
    IERC20 public immutable token;

    /// @notice What the delivery must satisfy, in the same fields as PennyHound's x402 vouchers.
    struct Terms {
        address processor; // TAP-02 processor (eval(uint256, bytes) returns (bytes))
        uint256 circuitId;
        bytes8 sealedHash; // template E: hash of the promised bytes
        uint32 quotedValue; // template B: the promised value
        uint32 tolerance; // template B: allowed deviation
        uint32 deadline; // unix time the delivery is due
        uint32 grace; // seconds of grace after the deadline
    }

    struct JobState {
        bool termsSet;
        bool frozen; // set when the job is funded
        bool settled; // evaluated, or slashed after expiry
        uint32 arrival; // block time of submit, recorded by the hook
        bytes32 deliverable;
    }

    struct Reputation {
        uint64 completed;
        uint64 rejected;
        uint64 expired;
        uint128 slashed;
    }

    struct Withdrawal {
        uint256 amount;
        uint64 requestedAt;
    }

    mapping(uint256 => Terms) private _terms;
    mapping(uint256 => JobState) private _state;
    mapping(address => uint256) public bondOf;
    mapping(address => Withdrawal) public pendingWithdrawal;
    mapping(address => Reputation) private _reputation;

    event TermsSet(uint256 indexed jobId, address processor, uint256 circuitId, bytes8 sealedHash, uint32 quotedValue, uint32 tolerance, uint32 deadline, uint32 grace);
    event Delivered(uint256 indexed jobId, bytes32 deliverable, uint32 arrival);
    event Evaluated(uint256 indexed jobId, uint256 circuitId, uint8 verdict, bytes input);
    event BondPosted(address indexed provider, address indexed from, uint256 amount, uint256 bond);
    event BondWithdrawRequested(address indexed provider, uint256 amount, uint64 requestedAt);
    event BondWithdrawn(address indexed provider, uint256 amount, uint256 bond);
    event Slashed(uint256 indexed jobId, address indexed provider, address client, uint256 amount, uint256 bondLeft);

    error OnlyACP();
    error NotThisEvaluator();
    error Unauthorized();
    error WrongStatus();
    error TermsMissing();
    error TermsFrozen();
    error DeliverableMismatch();
    error ProcessorCallFailed();
    error AlreadySettled();
    error InvalidParam();
    error NothingPending();
    error WithdrawLocked(uint256 unlocksAt);

    constructor(IAgenticCommerce acp_) {
        acp = acp_;
        token = acp_.paymentToken();
    }

    // ─── Client: terms ────────────────────────────────────────────────────────
    function setTerms(uint256 jobId, Terms calldata t) external {
        IAgenticCommerce.Job memory j = acp.getJob(jobId);
        if (j.evaluator != address(this) || j.hook != address(this)) revert NotThisEvaluator();
        if (msg.sender != j.client) revert Unauthorized();
        if (j.status != IAgenticCommerce.JobStatus.Open) revert WrongStatus();
        JobState storage s = _state[jobId];
        if (s.frozen) revert TermsFrozen();
        if (t.processor == address(0) || t.processor.code.length == 0) revert InvalidParam();
        _terms[jobId] = t;
        s.termsSet = true;
        emit TermsSet(jobId, t.processor, t.circuitId, t.sealedHash, t.quotedValue, t.tolerance, t.deadline, t.grace);
    }

    // ─── Hook ─────────────────────────────────────────────────────────────────
    function beforeAction(uint256 jobId, bytes4 selector, bytes calldata) external override {
        if (msg.sender != address(acp)) revert OnlyACP();
        if (selector == IAgenticCommerce.fund.selector) {
            JobState storage s = _state[jobId];
            if (!s.termsSet) revert TermsMissing(); // a job is never funded without terms to judge it by
            s.frozen = true;
        }
    }

    function afterAction(uint256 jobId, bytes4 selector, bytes calldata data) external override {
        if (msg.sender != address(acp)) revert OnlyACP();
        if (selector == IAgenticCommerce.submit.selector) {
            (bytes32 deliverable,) = abi.decode(data, (bytes32, bytes));
            JobState storage s = _state[jobId];
            s.deliverable = deliverable;
            s.arrival = uint32(block.timestamp);
            emit Delivered(jobId, deliverable, s.arrival);
        }
    }

    function supportsInterface(bytes4 interfaceId) external pure override returns (bool) {
        return interfaceId == type(IACPHook).interfaceId || interfaceId == type(IERC165).interfaceId;
    }

    // ─── Evaluation (permissionless) ──────────────────────────────────────────
    /// @notice Reveal what was delivered; the circuit decides. 1 → complete (provider paid), 0 → reject
    ///         (client refunded, provider's bond slashed to the client).
    function evaluate(uint256 jobId, bytes8 responseHash, uint32 deliveredValue) external nonReentrant returns (uint8 verdict) {
        IAgenticCommerce.Job memory j = acp.getJob(jobId);
        if (j.evaluator != address(this)) revert NotThisEvaluator();
        if (j.status != IAgenticCommerce.JobStatus.Submitted) revert WrongStatus();
        JobState storage s = _state[jobId];
        if (s.settled) revert AlreadySettled();
        if (keccak256(abi.encodePacked(responseHash, deliveredValue)) != s.deliverable) revert DeliverableMismatch();

        Terms storage t = _terms[jobId];
        bytes memory input = jobInput(jobId, responseHash, deliveredValue);
        bool ok;
        (ok, verdict) = _eval(t.processor, t.circuitId, input);
        if (!ok) revert ProcessorCallFailed();
        s.settled = true;
        emit Evaluated(jobId, t.circuitId, verdict, input);

        bytes32 reason = keccak256(input);
        if (verdict == 1) {
            _reputation[j.provider].completed++;
            acp.complete(jobId, reason, "");
        } else {
            _reputation[j.provider].rejected++;
            acp.reject(jobId, reason, "");
            _slash(jobId, j.provider, j.client, j.budget);
        }
    }

    /// @notice A job that expired (never delivered, or never evaluated in time) slashes the provider's bond.
    function slashExpired(uint256 jobId) external nonReentrant {
        IAgenticCommerce.Job memory j = acp.getJob(jobId);
        if (j.evaluator != address(this)) revert NotThisEvaluator();
        if (j.status != IAgenticCommerce.JobStatus.Expired) revert WrongStatus();
        JobState storage s = _state[jobId];
        if (s.settled) revert AlreadySettled();
        s.settled = true;
        _reputation[j.provider].expired++;
        _slash(jobId, j.provider, j.client, j.budget);
    }

    /// @notice The 41 bytes the circuit sees, in PennyHound's layout:
    ///         responseHash · sealedHash · arrival · deadline · grace · statusOK · delivered · quoted · tolerance.
    function jobInput(uint256 jobId, bytes8 responseHash, uint32 deliveredValue) public view returns (bytes memory) {
        Terms storage t = _terms[jobId];
        return abi.encodePacked(
            responseHash, t.sealedHash, _state[jobId].arrival, t.deadline, t.grace, uint8(1), deliveredValue, t.quotedValue, t.tolerance
        );
    }

    function terms(uint256 jobId) external view returns (Terms memory) {
        return _terms[jobId];
    }

    function jobState(uint256 jobId) external view returns (JobState memory) {
        return _state[jobId];
    }

    function reputation(address provider) external view returns (Reputation memory) {
        return _reputation[provider];
    }

    // ─── Provider bond ────────────────────────────────────────────────────────
    function postBond(address provider, uint256 amount) external nonReentrant {
        if (provider == address(0) || amount == 0) revert InvalidParam();
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = token.balanceOf(address(this)) - before;
        bondOf[provider] += received;
        emit BondPosted(provider, msg.sender, received, bondOf[provider]);
    }

    function requestBondWithdraw(uint256 amount) external {
        if (amount == 0 || amount > bondOf[msg.sender]) revert InvalidParam();
        uint64 nowTs = uint64(block.timestamp);
        pendingWithdrawal[msg.sender] = Withdrawal({amount: amount, requestedAt: nowTs});
        emit BondWithdrawRequested(msg.sender, amount, nowTs);
    }

    function executeBondWithdraw() external nonReentrant {
        Withdrawal memory w = pendingWithdrawal[msg.sender];
        if (w.amount == 0) revert NothingPending();
        uint256 unlocksAt = uint256(w.requestedAt) + WITHDRAW_DELAY;
        if (block.timestamp < unlocksAt) revert WithdrawLocked(unlocksAt);
        uint256 bond = bondOf[msg.sender];
        uint256 amount = w.amount < bond ? w.amount : bond; // slashes during the delay may have reduced it
        delete pendingWithdrawal[msg.sender];
        bondOf[msg.sender] = bond - amount;
        token.safeTransfer(msg.sender, amount);
        emit BondWithdrawn(msg.sender, amount, bond - amount);
    }

    // ─── Internals ────────────────────────────────────────────────────────────
    function _slash(uint256 jobId, address provider, address client, uint256 budget) internal {
        uint256 bond = bondOf[provider];
        uint256 take = budget < bond ? budget : bond;
        if (take == 0) return;
        bondOf[provider] = bond - take;
        _reputation[provider].slashed += uint128(take);
        token.safeTransfer(client, take);
        emit Slashed(jobId, provider, client, take, bond - take);
    }

    /// @dev Same defensive TAP-02 read as ClauseEscrow._eval: output 0 = bit 0 of the first returned byte;
    ///      anything that is not well-formed ABI `bytes` with at least one byte yields ok = false.
    function _eval(address processor, uint256 circuitId, bytes memory input) internal view returns (bool ok, uint8 verdict) {
        bytes memory data = abi.encodeCall(IClauseProcessor.eval, (circuitId, input));
        bool success;
        uint256 first;
        assembly ("memory-safe") {
            success := staticcall(gas(), processor, add(data, 0x20), mload(data), 0, 0)
            let size := returndatasize()
            if and(success, iszero(lt(size, 0x60))) {
                returndatacopy(0, 0, 0x20)
                let off := mload(0)
                if and(lt(off, size), iszero(gt(add(off, 0x40), size))) {
                    returndatacopy(0, off, 0x20)
                    if iszero(iszero(mload(0))) {
                        returndatacopy(0, add(off, 0x20), 0x20)
                        first := add(1, byte(0, mload(0)))
                    }
                }
            }
        }
        if (!success || first == 0) return (false, 0);
        return (true, uint8((first - 1) & 1));
    }
}
