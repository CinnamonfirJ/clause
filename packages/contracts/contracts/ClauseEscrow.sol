// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IClauseProcessor} from "./interfaces/IClauseProcessor.sol";

/// @title ClauseEscrow — a smart, temporary escrow for x402 machine payments.
/// @notice No owner. No upgradeability. No pause. No admin withdrawal.
///         The contract routes on the circuit's output; it holds no rules of its own.
///
///         Pot flow (one paid call):
///           1. open      the buyer's signed voucher locks the price in a pot for this call
///           2. terms     the voucher commits to them (sealed quote, value, tolerance, deadline)
///           3. receipt   the seller signs Success (claim) or Failed (reportFailure)
///           4. decision  Failed by the seller        → instant refund
///                        buyer confirms              → instant pay
///                        buyer disputes a Success    → the circuit evaluates the signed receipt
///                                                      against the terms: 0 refunds, 1 pays
///                        buyer silent                → seller paid when the dispute window ends
///                        nobody reports before expiry → refund
///         Funds move only via these decisions, settleBatch verdicts, reclaim, or a delayed withdraw.
///
///         Seller bond: a seller may stake a bond behind a service. Every refund takes up to the call's price
///         from it and credits the buyer, so a failure costs the seller, not just the sale. Every settlement
///         also updates the service's on-chain reputation (paid, refunded, disputes won/lost, total slashed).
contract ClauseEscrow is EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ─── Constants ────────────────────────────────────────────────────────────
    /// @dev Must exceed the maximum voucher lifetime (PRD §5: "use 15 min").
    uint256 public constant WITHDRAW_DELAY = 15 minutes;
    /// @dev expiry − issuedAt is capped so every voucher signed before a withdraw request
    ///      expires before that withdrawal can execute.
    uint32 public constant MAX_VOUCHER_LIFETIME = 10 minutes;
    uint16 public constant MAX_FEE_BPS = 1_000;
    uint256 public constant INPUT_LENGTH = 41;
    /// @notice Max |arrival − sentAt| in seconds. `sentAt` is signed by the seller, `arrival` by the gateway,
    ///         so the gateway alone can no longer move a delivery's time by more than this window.
    ///         Covers network transit plus clock skew between the two parties (sellers should run NTP).
    uint32 public constant MAX_TRANSIT_SKEW = 3;

    bytes32 public constant VOUCHER_TYPEHASH = keccak256(
        "Voucher(bytes32 callId,address buyer,uint256 serviceId,uint64 nonce,uint96 maxAmount,bytes8 sealedHash,uint32 quotedValue,uint32 tolerance,uint32 issuedAt,uint32 deadline,uint32 expiry)"
    );
    bytes32 public constant SELLER_RECEIPT_TYPEHASH =
        keccak256("SellerReceipt(bytes32 callId,bytes8 responseHash,uint32 deliveredValue,uint32 sentAt)");
    /// @notice Signed by the seller (admits it failed) or, before any claim, by the gateway (seller unreachable).
    bytes32 public constant FAILURE_TYPEHASH = keccak256("Failure(bytes32 callId)");
    /// @notice Signed by the buyer: the delivery was good, pay now.
    bytes32 public constant CONFIRM_TYPEHASH = keccak256("Confirm(bytes32 callId)");
    /// @notice Signed by the buyer: the seller's claimed success breaks the terms, let the circuit decide.
    bytes32 public constant DISPUTE_TYPEHASH = keccak256("Dispute(bytes32 callId)");
    bytes32 public constant GATEWAY_ATTESTATION_TYPEHASH = keccak256(
        "GatewayAttestation(bytes32 callId,bytes8 responseHash,uint32 deliveredValue,uint32 sentAt,uint32 arrival,bool statusOK)"
    );

    // ─── Types ────────────────────────────────────────────────────────────────
    enum CallStatus {
        Unused,
        Paid,
        Refunded,
        Reclaimed,
        Open, // price locked in a pot, waiting for the seller's receipt
        Claimed // seller signed Success; the buyer may confirm or dispute until disputeUntil
    }

    /// @dev Mirrored in packages/core/src/escrow-abi.ts (RESOLUTIONS).
    enum Resolution {
        None,
        SellerFailed, // seller signed Failed → refund
        GatewayFailed, // seller never answered, gateway attested the failure → refund
        BuyerConfirmed, // buyer confirmed → pay
        DisputeRefunded, // buyer disputed, circuit verdict 0 → refund
        DisputeRejected, // buyer disputed, circuit verdict 1 → pay
        WindowElapsed, // buyer silent through the dispute window → pay
        Unreported // no receipt before the voucher expired → refund
    }

    /// @notice One call's locked payment and, once the seller claims success, its signed receipt.
    struct Pot {
        address buyer;
        uint96 amount;
        uint256 serviceId;
        bytes8 sealedHash; // terms (buyer voucher)
        uint32 quotedValue;
        uint32 tolerance;
        uint32 deadline;
        uint32 expiry; // the seller must report by this time
        bytes8 responseHash; // receipt (seller-signed)
        uint32 deliveredValue;
        uint32 arrival; // gateway-attested, within MAX_TRANSIT_SKEW of the seller's signed send time
        uint32 disputeUntil;
    }

    /// @dev Mirrored in packages/core/src/escrow-abi.ts (SKIP_REASONS).
    enum SkipReason {
        None,
        LengthMismatch,
        BadVoucherSig,
        BadSellerSig,
        BadGatewaySig,
        CallAlreadyResolved,
        VoucherExpired,
        MaxAmountBelowPrice,
        IssuedAfterWithdrawRequest,
        InsufficientBalance,
        UnknownService,
        ProcessorCallFailed,
        CallIdMismatch,
        BadFailureAttestation,
        VoucherLifetimeTooLong,
        ArrivalOutOfBounds
    }

    /// @notice All fields immutable after registration.
    /// @dev `gateway` is an addition to the PRD struct: the address whose signature over
    ///      {arrival, statusOK} the escrow accepts. Without it, anyone could call the
    ///      permissionless settleBatch with a rewritten arrival and force a refund.
    struct Service {
        address processor;
        uint256 circuitId;
        address payee;
        address signer;
        address gateway;
        address token;
        uint96 price;
        uint32 grace;
        uint16 feeBps;
    }

    struct Voucher {
        bytes32 callId;
        address buyer;
        uint256 serviceId;
        uint64 nonce;
        uint96 maxAmount;
        bytes8 sealedHash;
        uint32 quotedValue;
        uint32 tolerance;
        uint32 issuedAt;
        uint32 deadline;
        uint32 expiry;
        bytes sig; // buyer EIP-712
    }

    struct Attestation {
        bytes32 callId;
        bytes8 responseHash;
        uint32 deliveredValue;
        uint32 sentAt; // seller-signed send time (0 on the failure path)
        uint32 arrival;
        bool statusOK;
        bytes sellerSig; // empty only on the failure path (statusOK == false)
        bytes gatewaySig;
    }

    struct Withdrawal {
        uint256 amount;
        uint64 requestedAt;
    }

    // ─── Immutable configuration ──────────────────────────────────────────────
    address public immutable treasury;
    uint16 public immutable feeBps;
    /// @notice How long the buyer has to confirm or dispute after the seller claims success.
    uint32 public immutable disputeWindow;
    uint32 public constant MAX_DISPUTE_WINDOW = 1 days;

    // ─── State ────────────────────────────────────────────────────────────────
    uint256 public serviceCount;
    mapping(uint256 => Service) private _services;
    /// @notice account => token => internal balance (buyers, payees, treasury).
    mapping(address => mapping(address => uint256)) public balanceOf;
    /// @notice token => Σ balanceOf. Invariant: totalBalance[token] ≤ token.balanceOf(this).
    mapping(address => uint256) public totalBalance;
    mapping(address => mapping(address => Withdrawal)) public pendingWithdrawal;
    mapping(bytes32 => CallStatus) public callStatus;
    mapping(bytes32 => Pot) private _pots;
    /// @notice token => Σ amounts locked in open pots. Invariant: Σ balanceOf + locked == totalBalance.
    mapping(address => uint256) public locked;

    /// @notice serviceId => the seller's bond, in the service's token. Kept apart from balanceOf:
    ///         Invariant: totalBalance[token] + bonded[token] ≤ token.balanceOf(this).
    mapping(uint256 => uint256) public bondOf;
    /// @notice token => Σ bondOf over the services in that token.
    mapping(address => uint256) public bonded;
    /// @notice serviceId => pending bond withdrawal (same delay as buyer withdrawals; still slashable meanwhile).
    mapping(uint256 => Withdrawal) public pendingBondWithdrawal;

    /// @notice On-chain track record of a service, written only by the escrow's own settlement paths.
    struct Reputation {
        uint64 paid; // calls the seller was paid for
        uint64 refunded; // calls refunded to the buyer (failed, unreported or lost dispute)
        uint64 disputesWon; // disputes the circuit decided for the seller
        uint64 disputesLost; // disputes the circuit decided for the buyer
        uint128 slashed; // total bond taken and given to buyers
    }
    mapping(uint256 => Reputation) private _reputation;

    // ─── Events ───────────────────────────────────────────────────────────────
    event ServiceRegistered(
        uint256 indexed serviceId,
        address indexed payee,
        address processor,
        uint256 circuitId,
        address signer,
        address gateway,
        address token,
        uint96 price,
        uint32 grace,
        uint16 feeBps
    );
    event Deposited(address indexed account, address indexed token, uint256 amount, address indexed from);
    event WithdrawRequested(address indexed account, address indexed token, uint256 amount, uint64 requestedAt);
    event Withdrawn(address indexed account, address indexed token, uint256 amount);
    /// @notice Replayable by anyone: feed `input` to the circuit and compare `verdict`.
    event Adjudicated(bytes32 indexed callId, uint256 circuitId, uint8 verdict, bytes input);
    event Paid(bytes32 indexed callId, uint256 indexed serviceId, address payee, uint256 amount, uint256 fee);
    event Refunded(bytes32 indexed callId, uint256 indexed serviceId, address buyer, uint256 amount);
    event Reclaimed(bytes32 indexed callId, address indexed buyer);
    event Skipped(bytes32 indexed callId, uint8 reason);
    event PotOpened(bytes32 indexed callId, uint256 indexed serviceId, address indexed buyer, uint256 amount, uint32 expiry);
    event Claimed(bytes32 indexed callId, bytes8 responseHash, uint32 deliveredValue, uint32 arrival, uint32 disputeUntil);
    event Disputed(bytes32 indexed callId, address by);
    event Resolved(bytes32 indexed callId, uint8 resolution);
    event BondPosted(uint256 indexed serviceId, address indexed from, uint256 amount, uint256 bond);
    event BondWithdrawRequested(uint256 indexed serviceId, uint256 amount, uint64 requestedAt);
    event BondWithdrawn(uint256 indexed serviceId, address indexed to, uint256 amount, uint256 bond);
    /// @notice The seller's bond compensated the buyer for a failed call, on top of the refund.
    event Slashed(bytes32 indexed callId, uint256 indexed serviceId, address buyer, uint256 amount, uint256 bondLeft);

    // ─── Errors ───────────────────────────────────────────────────────────────
    error ZeroAddress();
    error InvalidParam();
    error NotAContract();
    error LengthMismatch();
    error UnknownService();
    error BadInputLength();
    error ProcessorCallFailed();
    error NothingPending();
    error WithdrawLocked(uint256 unlocksAt);
    error InsufficientBalance();
    error CallIdMismatch();
    error AlreadyResolved();
    error NotExpired();
    error BadVoucherSig();
    error BadSig();
    error NotOpen();
    error NotClaimed();
    error VoucherExpired();
    error VoucherLifetimeTooLong();
    error MaxAmountBelowPrice();
    error IssuedAfterWithdrawRequest();
    error DisputeWindowClosed();
    error NotFinalizable();
    error BadReceipt(uint8 reason);
    error NotPayee();

    constructor(address treasury_, uint16 feeBps_, uint32 disputeWindow_) EIP712("ClauseEscrow", "1") {
        if (treasury_ == address(0)) revert ZeroAddress();
        if (feeBps_ > MAX_FEE_BPS) revert InvalidParam();
        if (disputeWindow_ == 0 || disputeWindow_ > MAX_DISPUTE_WINDOW) revert InvalidParam();
        treasury = treasury_;
        feeBps = feeBps_;
        disputeWindow = disputeWindow_;
    }

    // ─── Services ─────────────────────────────────────────────────────────────
    function registerService(
        address processor,
        uint256 circuitId,
        address payee,
        address signer,
        address gateway,
        address token,
        uint96 price,
        uint32 grace
    ) external returns (uint256 serviceId) {
        if (processor == address(0) || payee == address(0) || signer == address(0) || gateway == address(0) || token == address(0)) {
            revert ZeroAddress();
        }
        if (processor.code.length == 0 || token.code.length == 0) revert NotAContract();
        if (price == 0) revert InvalidParam();

        serviceId = ++serviceCount;
        _services[serviceId] = Service({
            processor: processor,
            circuitId: circuitId,
            payee: payee,
            signer: signer,
            gateway: gateway,
            token: token,
            price: price,
            grace: grace,
            feeBps: feeBps
        });
        emit ServiceRegistered(serviceId, payee, processor, circuitId, signer, gateway, token, price, grace, feeBps);
    }

    function getService(uint256 serviceId) external view returns (Service memory) {
        if (serviceId == 0 || serviceId > serviceCount) revert UnknownService();
        return _services[serviceId];
    }

    // ─── Funds ────────────────────────────────────────────────────────────────
    function deposit(address token, uint256 amount) external nonReentrant {
        _deposit(msg.sender, token, amount);
    }

    /// @notice Credit another account (e.g. fund an agent's escrow balance). Pulls from msg.sender.
    function depositFor(address beneficiary, address token, uint256 amount) external nonReentrant {
        if (beneficiary == address(0)) revert ZeroAddress();
        _deposit(beneficiary, token, amount);
    }

    function _deposit(address account, address token, uint256 amount) internal {
        if (amount == 0) revert InvalidParam();
        uint256 before = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = IERC20(token).balanceOf(address(this)) - before;
        balanceOf[account][token] += received;
        totalBalance[token] += received;
        emit Deposited(account, token, received, msg.sender);
    }

    /// @notice Start the 15-minute withdraw delay. Vouchers issued after this moment are rejected.
    function requestWithdraw(address token, uint256 amount) external {
        if (amount == 0) revert InvalidParam();
        if (amount > balanceOf[msg.sender][token]) revert InsufficientBalance();
        uint64 nowTs = uint64(block.timestamp);
        pendingWithdrawal[msg.sender][token] = Withdrawal({amount: amount, requestedAt: nowTs});
        emit WithdrawRequested(msg.sender, token, amount, nowTs);
    }

    function executeWithdraw(address token) external nonReentrant {
        Withdrawal memory w = pendingWithdrawal[msg.sender][token];
        if (w.amount == 0) revert NothingPending();
        uint256 unlocksAt = uint256(w.requestedAt) + WITHDRAW_DELAY;
        if (block.timestamp < unlocksAt) revert WithdrawLocked(unlocksAt);
        uint256 bal = balanceOf[msg.sender][token];
        uint256 amount = w.amount < bal ? w.amount : bal; // settlements during the delay may have reduced it
        delete pendingWithdrawal[msg.sender][token];
        balanceOf[msg.sender][token] = bal - amount;
        totalBalance[token] -= amount;
        IERC20(token).safeTransfer(msg.sender, amount);
        emit Withdrawn(msg.sender, token, amount);
    }

    // ─── Seller bond ──────────────────────────────────────────────────────────
    /// @notice Stake a bond behind a service. Anyone may add to it; only the payee can take it out.
    ///         Each refund the seller causes takes up to the call's price from it and credits the buyer.
    function postBond(uint256 serviceId, uint256 amount) external nonReentrant {
        if (serviceId == 0 || serviceId > serviceCount) revert UnknownService();
        if (amount == 0) revert InvalidParam();
        address token = _services[serviceId].token;
        uint256 before = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = IERC20(token).balanceOf(address(this)) - before;
        bondOf[serviceId] += received;
        bonded[token] += received;
        emit BondPosted(serviceId, msg.sender, received, bondOf[serviceId]);
    }

    /// @notice Start the withdraw delay for part of the bond. It stays slashable until executed.
    function requestBondWithdraw(uint256 serviceId, uint256 amount) external {
        if (serviceId == 0 || serviceId > serviceCount) revert UnknownService();
        if (msg.sender != _services[serviceId].payee) revert NotPayee();
        if (amount == 0 || amount > bondOf[serviceId]) revert InvalidParam();
        uint64 nowTs = uint64(block.timestamp);
        pendingBondWithdrawal[serviceId] = Withdrawal({amount: amount, requestedAt: nowTs});
        emit BondWithdrawRequested(serviceId, amount, nowTs);
    }

    function executeBondWithdraw(uint256 serviceId) external nonReentrant {
        if (serviceId == 0 || serviceId > serviceCount) revert UnknownService();
        Service storage s = _services[serviceId];
        if (msg.sender != s.payee) revert NotPayee();
        Withdrawal memory w = pendingBondWithdrawal[serviceId];
        if (w.amount == 0) revert NothingPending();
        uint256 unlocksAt = uint256(w.requestedAt) + WITHDRAW_DELAY;
        if (block.timestamp < unlocksAt) revert WithdrawLocked(unlocksAt);
        uint256 bond = bondOf[serviceId];
        uint256 amount = w.amount < bond ? w.amount : bond; // slashes during the delay may have reduced it
        delete pendingBondWithdrawal[serviceId];
        bondOf[serviceId] = bond - amount;
        bonded[s.token] -= amount;
        IERC20(s.token).safeTransfer(s.payee, amount);
        emit BondWithdrawn(serviceId, s.payee, amount, bond - amount);
    }

    function reputation(uint256 serviceId) external view returns (Reputation memory) {
        return _reputation[serviceId];
    }

    // ─── Settlement ───────────────────────────────────────────────────────────
    /// @notice Permissionless. Each item is settled or skipped (with a Skipped event) independently.
    function settleBatch(Voucher[] calldata v, Attestation[] calldata a) external nonReentrant {
        if (v.length != a.length) revert LengthMismatch();
        for (uint256 i; i < v.length; ++i) {
            SkipReason r = _settle(v[i], a[i]);
            if (r != SkipReason.None) emit Skipped(v[i].callId, uint8(r));
        }
    }

    /// @dev PRD §5 "settleBatch — exact order per call". The processor is evaluated before any
    ///      state write so a skipped item leaves no trace; the observable effect equals the
    ///      PRD order (debit → eval → route) executed atomically.
    function _settle(Voucher calldata v, Attestation calldata a) internal returns (SkipReason) {
        if (a.callId != v.callId) return SkipReason.CallIdMismatch;
        if (v.serviceId == 0 || v.serviceId > serviceCount) return SkipReason.UnknownService;
        Service storage s = _services[v.serviceId];

        // 1. Recover voucher signer == buyer.
        if (v.buyer == address(0) || _recover(_voucherDigest(v), v.sig) != v.buyer) return SkipReason.BadVoucherSig;

        // 2. Recover sellerSig over {callId, responseHash, deliveredValue, sentAt} == service.signer.
        //    The gateway's arrival must sit within MAX_TRANSIT_SKEW of the seller's signed send time, so a
        //    gateway acting alone cannot turn a late delivery into an on-time one (or the reverse).
        //    Failure path: if the seller never answered, there is nothing for it to sign. The gateway
        //    (already trusted for statusOK, PRD §8) may then attest statusOK = false with zeroed
        //    delivery fields. Every template ANDs statusOK, so this path can only produce a refund.
        bool delivered = a.statusOK || a.sellerSig.length != 0;
        if (delivered) {
            if (_recover(_sellerDigest(a), a.sellerSig) != s.signer) return SkipReason.BadSellerSig;
        } else if (a.responseHash != bytes8(0) || a.deliveredValue != 0 || a.sentAt != 0) {
            return SkipReason.BadFailureAttestation;
        }
        //    Gateway signature over {arrival, statusOK} (see Service.gateway).
        if (_recover(_gatewayDigest(a), a.gatewaySig) != s.gateway) return SkipReason.BadGatewaySig;
        //    Both parties signed their side of the timing; they must agree within the window.
        if (delivered && !_withinTransit(a.sentAt, a.arrival)) return SkipReason.ArrivalOutOfBounds;

        // 3. Reject if callId used, now > expiry, or maxAmount < price.
        if (callStatus[v.callId] != CallStatus.Unused) return SkipReason.CallAlreadyResolved;
        if (block.timestamp > v.expiry) return SkipReason.VoucherExpired;
        if (v.maxAmount < s.price) return SkipReason.MaxAmountBelowPrice;
        if (v.expiry < v.issuedAt || v.expiry - v.issuedAt > MAX_VOUCHER_LIFETIME) return SkipReason.VoucherLifetimeTooLong;

        // 4. Reject if pending withdrawal and issuedAt > withdrawRequestedAt.
        Withdrawal storage w = pendingWithdrawal[v.buyer][s.token];
        if (w.amount != 0 && v.issuedAt > w.requestedAt) return SkipReason.IssuedAfterWithdrawRequest;

        uint256 price = s.price;
        if (balanceOf[v.buyer][s.token] < price) return SkipReason.InsufficientBalance;

        // 6. Build 41-byte input: commitments from voucher, delivery from attestation, grace from service.
        bytes memory input = _buildInput(v, a, s.grace);

        // 7. processor.eval(circuitId, input) → verdict.
        (bool ok, uint8 verdict) = _eval(s.processor, s.circuitId, input);
        if (!ok) return SkipReason.ProcessorCallFailed;

        // 5. Debit price from buyer balance; mark used.
        balanceOf[v.buyer][s.token] -= price;
        callStatus[v.callId] = verdict == 1 ? CallStatus.Paid : CallStatus.Refunded;

        // 8. 1 → price − fee to payee, fee to fixed treasury. 0 → credit buyer.
        if (verdict == 1) {
            uint256 fee = (price * s.feeBps) / 10_000;
            balanceOf[s.payee][s.token] += price - fee;
            if (fee != 0) balanceOf[treasury][s.token] += fee;
            _reputation[v.serviceId].paid++;
            emit Paid(v.callId, v.serviceId, s.payee, price - fee, fee);
        } else {
            balanceOf[v.buyer][s.token] += price;
            emit Refunded(v.callId, v.serviceId, v.buyer, price);
            _slash(v.callId, v.serviceId, s.token, v.buyer, price);
        }

        // 9. Emit Adjudicated(callId, circuitId, verdict, fullInputBytes).
        emit Adjudicated(v.callId, s.circuitId, verdict, input);
        return SkipReason.None;
    }

    /// @notice Timeout reclaim: after expiry, finalize an unsettled call as refunded.
    /// @dev Funds never leave the buyer's balance before adjudication, so this moves no tokens;
    ///      it voids the voucher permanently and gives the call a terminal on-chain state.
    ///      Permissionless, but requires the buyer's real signature so nobody can grief a
    ///      seller by voiding a callId with a forged voucher.
    function reclaim(bytes32 callId, Voucher calldata v) external {
        if (v.callId != callId) revert CallIdMismatch();
        if (callStatus[callId] != CallStatus.Unused) revert AlreadyResolved();
        if (block.timestamp <= v.expiry) revert NotExpired();
        if (v.buyer == address(0) || _recover(_voucherDigest(v), v.sig) != v.buyer) revert BadVoucherSig();
        callStatus[callId] = CallStatus.Reclaimed;
        emit Reclaimed(callId, v.buyer);
    }

    // ─── Pot flow ─────────────────────────────────────────────────────────────
    /// @notice Step 1: lock the price for this call. Permissionless; the buyer's voucher signature authorises it.
    function open(Voucher calldata v) external nonReentrant {
        if (callStatus[v.callId] != CallStatus.Unused) revert AlreadyResolved();
        if (v.serviceId == 0 || v.serviceId > serviceCount) revert UnknownService();
        Service storage s = _services[v.serviceId];
        if (v.buyer == address(0) || _recover(_voucherDigest(v), v.sig) != v.buyer) revert BadVoucherSig();
        if (block.timestamp > v.expiry) revert VoucherExpired();
        if (v.expiry < v.issuedAt || v.expiry - v.issuedAt > MAX_VOUCHER_LIFETIME) revert VoucherLifetimeTooLong();
        if (v.maxAmount < s.price) revert MaxAmountBelowPrice();
        Withdrawal storage w = pendingWithdrawal[v.buyer][s.token];
        if (w.amount != 0 && v.issuedAt > w.requestedAt) revert IssuedAfterWithdrawRequest();
        uint96 price = s.price;
        if (balanceOf[v.buyer][s.token] < price) revert InsufficientBalance();

        balanceOf[v.buyer][s.token] -= price;
        locked[s.token] += price;
        callStatus[v.callId] = CallStatus.Open;
        _pots[v.callId] = Pot({
            buyer: v.buyer,
            amount: price,
            serviceId: v.serviceId,
            sealedHash: v.sealedHash,
            quotedValue: v.quotedValue,
            tolerance: v.tolerance,
            deadline: v.deadline,
            expiry: v.expiry,
            responseHash: bytes8(0),
            deliveredValue: 0,
            arrival: 0,
            disputeUntil: 0
        });
        emit PotOpened(v.callId, v.serviceId, v.buyer, price, v.expiry);
    }

    /// @notice Step 3, Success: the seller's signed receipt plus the gateway's arrival attestation.
    ///         Starts the dispute window. Nothing is evaluated unless the buyer disputes.
    function claim(Attestation calldata a) external nonReentrant {
        if (callStatus[a.callId] != CallStatus.Open) revert NotOpen();
        Pot storage p = _pots[a.callId];
        if (block.timestamp > p.expiry) revert VoucherExpired();
        Service storage s = _services[p.serviceId];
        if (!a.statusOK) revert BadReceipt(uint8(SkipReason.BadFailureAttestation));
        if (_recover(_sellerDigest(a), a.sellerSig) != s.signer) revert BadReceipt(uint8(SkipReason.BadSellerSig));
        if (_recover(_gatewayDigest(a), a.gatewaySig) != s.gateway) revert BadReceipt(uint8(SkipReason.BadGatewaySig));
        if (!_withinTransit(a.sentAt, a.arrival)) revert BadReceipt(uint8(SkipReason.ArrivalOutOfBounds));

        uint32 until = uint32(block.timestamp) + disputeWindow;
        p.responseHash = a.responseHash;
        p.deliveredValue = a.deliveredValue;
        p.arrival = a.arrival;
        p.disputeUntil = until;
        callStatus[a.callId] = CallStatus.Claimed;
        emit Claimed(a.callId, a.responseHash, a.deliveredValue, a.arrival, until);
    }

    /// @notice Step 3, Failed → instant refund. The seller may admit failure at any time before the pot
    ///         resolves; the gateway may attest one only before the seller has claimed success
    ///         (the seller never answered). Either way it can only refund the buyer.
    function reportFailure(bytes32 callId, bytes calldata sig) external nonReentrant {
        CallStatus st = callStatus[callId];
        if (st != CallStatus.Open && st != CallStatus.Claimed) revert NotOpen();
        Pot storage p = _pots[callId];
        Service storage s = _services[p.serviceId];
        address signer = _recover(_hashTypedDataV4(keccak256(abi.encode(FAILURE_TYPEHASH, callId))), sig);
        Resolution how;
        if (signer == s.signer) how = Resolution.SellerFailed;
        else if (signer == s.gateway && st == CallStatus.Open) how = Resolution.GatewayFailed;
        else revert BadSig();
        _refundPot(callId, p, s, how);
    }

    /// @notice Buyer confirms the delivery → instant pay. `sig` may be empty when the buyer sends the tx.
    function confirm(bytes32 callId, bytes calldata sig) external nonReentrant {
        CallStatus st = callStatus[callId];
        if (st != CallStatus.Open && st != CallStatus.Claimed) revert NotOpen();
        Pot storage p = _pots[callId];
        _requireBuyer(p.buyer, CONFIRM_TYPEHASH, callId, sig);
        _payPot(callId, p, _services[p.serviceId], Resolution.BuyerConfirmed);
    }

    /// @notice Buyer disputes the seller's claimed success. The circuit evaluates the seller-signed receipt
    ///         against the voucher's terms: verdict 0 (the data broke the terms) refunds, 1 pays the seller.
    function dispute(bytes32 callId, bytes calldata sig) external nonReentrant {
        if (callStatus[callId] != CallStatus.Claimed) revert NotClaimed();
        Pot storage p = _pots[callId];
        if (block.timestamp > p.disputeUntil) revert DisputeWindowClosed();
        _requireBuyer(p.buyer, DISPUTE_TYPEHASH, callId, sig);
        Service storage s = _services[p.serviceId];

        bytes memory input = potInput(callId);
        (bool ok, uint8 verdict) = _eval(s.processor, s.circuitId, input);
        if (!ok) revert ProcessorCallFailed();
        emit Disputed(callId, msg.sender);
        if (verdict == 1) {
            _reputation[p.serviceId].disputesWon++;
            _payPot(callId, p, s, Resolution.DisputeRejected);
        } else {
            _reputation[p.serviceId].disputesLost++;
            _refundPot(callId, p, s, Resolution.DisputeRefunded);
        }
        emit Adjudicated(callId, s.circuitId, verdict, input);
    }

    /// @notice Permissionless timer. A claimed pot whose window ended pays the seller (buyer silent);
    ///         an open pot past its expiry with no receipt refunds the buyer.
    function finalize(bytes32 callId) external nonReentrant {
        if (!_finalize(callId)) revert NotFinalizable();
    }

    /// @notice Batch form of `finalize` for keepers: skips anything not yet due. Returns how many resolved.
    function finalizeMany(bytes32[] calldata callIds) external nonReentrant returns (uint256 done) {
        for (uint256 i; i < callIds.length; ++i) {
            if (_finalize(callIds[i])) ++done;
        }
    }

    function getPot(bytes32 callId) external view returns (Pot memory) {
        return _pots[callId];
    }

    /// @notice The 41 bytes the circuit sees for this pot (terms + receipt). Same layout as settleBatch.
    function potInput(bytes32 callId) public view returns (bytes memory) {
        Pot storage p = _pots[callId];
        return abi.encodePacked(
            p.responseHash,
            p.sealedHash,
            p.arrival,
            p.deadline,
            _services[p.serviceId].grace,
            p.disputeUntil != 0 ? uint8(1) : uint8(0), // statusOK: the seller claimed success
            p.deliveredValue,
            p.quotedValue,
            p.tolerance
        );
    }

    function _finalize(bytes32 callId) internal returns (bool) {
        CallStatus st = callStatus[callId];
        Pot storage p = _pots[callId];
        if (st == CallStatus.Claimed && block.timestamp > p.disputeUntil) {
            _payPot(callId, p, _services[p.serviceId], Resolution.WindowElapsed);
            return true;
        }
        if (st == CallStatus.Open && block.timestamp > p.expiry) {
            _refundPot(callId, p, _services[p.serviceId], Resolution.Unreported);
            return true;
        }
        return false;
    }

    function _requireBuyer(address buyer, bytes32 typehash, bytes32 callId, bytes calldata sig) internal view {
        if (msg.sender == buyer && sig.length == 0) return;
        if (_recover(_hashTypedDataV4(keccak256(abi.encode(typehash, callId))), sig) != buyer) revert BadSig();
    }

    function _payPot(bytes32 callId, Pot storage p, Service storage s, Resolution how) internal {
        uint256 amount = p.amount;
        uint256 fee = (amount * s.feeBps) / 10_000;
        locked[s.token] -= amount;
        balanceOf[s.payee][s.token] += amount - fee;
        if (fee != 0) balanceOf[treasury][s.token] += fee;
        callStatus[callId] = CallStatus.Paid;
        _reputation[p.serviceId].paid++;
        emit Paid(callId, p.serviceId, s.payee, amount - fee, fee);
        emit Resolved(callId, uint8(how));
    }

    function _refundPot(bytes32 callId, Pot storage p, Service storage s, Resolution how) internal {
        uint256 amount = p.amount;
        locked[s.token] -= amount;
        balanceOf[p.buyer][s.token] += amount;
        callStatus[callId] = CallStatus.Refunded;
        emit Refunded(callId, p.serviceId, p.buyer, amount);
        _slash(callId, p.serviceId, s.token, p.buyer, amount);
        emit Resolved(callId, uint8(how));
    }

    /// @dev Every refund is a call the seller failed to deliver as promised: record it, and compensate the buyer
    ///      from the seller's bond with up to the call's price (whatever bond is left).
    function _slash(bytes32 callId, uint256 serviceId, address token, address buyer, uint256 price) internal {
        Reputation storage r = _reputation[serviceId];
        r.refunded++;
        uint256 bond = bondOf[serviceId];
        uint256 take = price < bond ? price : bond;
        if (take == 0) return;
        bondOf[serviceId] = bond - take;
        bonded[token] -= take;
        balanceOf[buyer][token] += take;
        totalBalance[token] += take;
        r.slashed += uint128(take);
        emit Slashed(callId, serviceId, buyer, take, bond - take);
    }

    /// @notice Gas-free verdict preview through the same processor the escrow uses.
    function previewVerdict(uint256 serviceId, bytes calldata input) external view returns (uint8) {
        if (serviceId == 0 || serviceId > serviceCount) revert UnknownService();
        if (input.length != INPUT_LENGTH) revert BadInputLength();
        Service storage s = _services[serviceId];
        (bool ok, uint8 verdict) = _eval(s.processor, s.circuitId, input);
        if (!ok) revert ProcessorCallFailed();
        return verdict;
    }

    // ─── Internals ────────────────────────────────────────────────────────────
    /// @dev The ONLY place the processor ABI is used. TAP-02 §6: `eval(uint256 id, bytes inputs) returns (bytes)`;
    ///      the verdict is output 0 = bit 0 of the first returned byte (LSB-first packing).
    ///      The return data is read defensively: at most 32 bytes are copied at a time (no return-data bomb),
    ///      and anything that is not well-formed ABI `bytes` with at least one byte — a revert, an empty
    ///      return, a pre-TAP-02 `uint8` word, an out-of-range offset — yields ok = false, which settleBatch
    ///      skips as ProcessorCallFailed and dispute/previewVerdict revert on. Funds never move on a bad answer.
    function _eval(address processor, uint256 circuitId, bytes memory input) internal view returns (bool ok, uint8 verdict) {
        bytes memory data = abi.encodeCall(IClauseProcessor.eval, (circuitId, input));
        bool success;
        uint256 first; // 0 = no usable output byte; otherwise 1 + the first output byte
        assembly ("memory-safe") {
            success := staticcall(gas(), processor, add(data, 0x20), mload(data), 0, 0)
            let size := returndatasize()
            // ABI `bytes`: [offset][length][data, padded]. Need offset + 0x40 <= size, i.e. a length word and one data word.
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

    /// @dev 41-byte unified input, PRD §4. Big-endian packed. [VERIFY against real eval ABI]
    function _buildInput(Voucher calldata v, Attestation calldata a, uint32 grace) internal pure returns (bytes memory) {
        return abi.encodePacked(
            a.responseHash, //  0..8   seller-signed attestation
            v.sealedHash, //    8..16  buyer voucher
            a.arrival, //      16..20  gateway attestation
            v.deadline, //     20..24  buyer voucher
            grace, //          24..28  service registration
            a.statusOK ? uint8(1) : uint8(0), // 28 gateway attestation
            a.deliveredValue, // 29..33 seller-signed attestation
            v.quotedValue, //  33..37  buyer voucher
            v.tolerance //     37..41  buyer voucher
        );
    }

    function _voucherDigest(Voucher calldata v) internal view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    VOUCHER_TYPEHASH,
                    v.callId,
                    v.buyer,
                    v.serviceId,
                    v.nonce,
                    v.maxAmount,
                    v.sealedHash,
                    v.quotedValue,
                    v.tolerance,
                    v.issuedAt,
                    v.deadline,
                    v.expiry
                )
            )
        );
    }

    function _sellerDigest(Attestation calldata a) internal view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(SELLER_RECEIPT_TYPEHASH, a.callId, a.responseHash, a.deliveredValue, a.sentAt))
        );
    }

    function _withinTransit(uint32 sentAt, uint32 arrival) internal pure returns (bool) {
        uint32 gap = arrival >= sentAt ? arrival - sentAt : sentAt - arrival;
        return gap <= MAX_TRANSIT_SKEW;
    }

    function _gatewayDigest(Attestation calldata a) internal view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    GATEWAY_ATTESTATION_TYPEHASH, a.callId, a.responseHash, a.deliveredValue, a.sentAt, a.arrival, a.statusOK
                )
            )
        );
    }

    function _recover(bytes32 digest, bytes calldata sig) internal pure returns (address) {
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, sig);
        return err == ECDSA.RecoverError.NoError ? signer : address(0);
    }

    /// @notice EIP-712 domain separator (for off-chain tooling).
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }
}
