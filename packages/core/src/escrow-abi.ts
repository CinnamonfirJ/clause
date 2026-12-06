/**
 * Human-readable ABI for ClauseEscrow. Kept in sync with the compiled artifact by
 * packages/contracts/test/abi-sync.test.cjs.
 */
export const VOUCHER_TUPLE =
  'tuple(bytes32 callId, address buyer, uint256 serviceId, uint64 nonce, uint96 maxAmount, bytes8 sealedHash, uint32 quotedValue, uint32 tolerance, uint32 issuedAt, uint32 deadline, uint32 expiry, bytes sig)';
export const ATTESTATION_TUPLE =
  'tuple(bytes32 callId, bytes8 responseHash, uint32 deliveredValue, uint32 sentAt, uint32 arrival, bool statusOK, bytes sellerSig, bytes gatewaySig)';

export const POT_TUPLE =
  'tuple(address buyer, uint96 amount, uint256 serviceId, bytes8 sealedHash, uint32 quotedValue, uint32 tolerance, uint32 deadline, uint32 expiry, bytes8 responseHash, uint32 deliveredValue, uint32 arrival, uint32 disputeUntil)';

export const CLAUSE_ESCROW_ABI = [
  'function registerService(address processor, uint256 circuitId, address payee, address signer, address gateway, address token, uint96 price, uint32 grace) returns (uint256 serviceId)',
  'function deposit(address token, uint256 amount)',
  'function depositFor(address beneficiary, address token, uint256 amount)',
  'function requestWithdraw(address token, uint256 amount)',
  'function executeWithdraw(address token)',
  `function settleBatch(${VOUCHER_TUPLE}[] v, ${ATTESTATION_TUPLE}[] a)`,
  `function reclaim(bytes32 callId, ${VOUCHER_TUPLE} v)`,
  'function previewVerdict(uint256 serviceId, bytes input) view returns (uint8)',
  `function open(${VOUCHER_TUPLE} v)`,
  `function claim(${ATTESTATION_TUPLE} a)`,
  'function reportFailure(bytes32 callId, bytes sig)',
  'function confirm(bytes32 callId, bytes sig)',
  'function dispute(bytes32 callId, bytes sig)',
  'function finalize(bytes32 callId)',
  'function finalizeMany(bytes32[] callIds) returns (uint256 done)',
  `function getPot(bytes32 callId) view returns (${POT_TUPLE})`,
  'function potInput(bytes32 callId) view returns (bytes)',
  'function locked(address token) view returns (uint256)',
  'function disputeWindow() view returns (uint32)',
  'function getService(uint256 serviceId) view returns (tuple(address processor, uint256 circuitId, address payee, address signer, address gateway, address token, uint96 price, uint32 grace, uint16 feeBps))',
  'function serviceCount() view returns (uint256)',
  'function balanceOf(address account, address token) view returns (uint256)',
  'function totalBalance(address token) view returns (uint256)',
  'function pendingWithdrawal(address account, address token) view returns (uint256 amount, uint64 requestedAt)',
  'function callStatus(bytes32 callId) view returns (uint8)',
  'function treasury() view returns (address)',
  'function feeBps() view returns (uint16)',
  'function WITHDRAW_DELAY() view returns (uint256)',
  'function MAX_VOUCHER_LIFETIME() view returns (uint32)',
  'function MAX_TRANSIT_SKEW() view returns (uint32)',
  'function postBond(uint256 serviceId, uint256 amount)',
  'function requestBondWithdraw(uint256 serviceId, uint256 amount)',
  'function executeBondWithdraw(uint256 serviceId)',
  'function bondOf(uint256 serviceId) view returns (uint256)',
  'function bonded(address token) view returns (uint256)',
  'function pendingBondWithdrawal(uint256 serviceId) view returns (uint256 amount, uint64 requestedAt)',
  'function reputation(uint256 serviceId) view returns (tuple(uint64 paid, uint64 refunded, uint64 disputesWon, uint64 disputesLost, uint128 slashed))',
  'event ServiceRegistered(uint256 indexed serviceId, address indexed payee, address processor, uint256 circuitId, address signer, address gateway, address token, uint96 price, uint32 grace, uint16 feeBps)',
  'event Deposited(address indexed account, address indexed token, uint256 amount, address indexed from)',
  'event WithdrawRequested(address indexed account, address indexed token, uint256 amount, uint64 requestedAt)',
  'event Withdrawn(address indexed account, address indexed token, uint256 amount)',
  'event Adjudicated(bytes32 indexed callId, uint256 circuitId, uint8 verdict, bytes input)',
  'event Paid(bytes32 indexed callId, uint256 indexed serviceId, address payee, uint256 amount, uint256 fee)',
  'event Refunded(bytes32 indexed callId, uint256 indexed serviceId, address buyer, uint256 amount)',
  'event Reclaimed(bytes32 indexed callId, address indexed buyer)',
  'event Skipped(bytes32 indexed callId, uint8 reason)',
  'event PotOpened(bytes32 indexed callId, uint256 indexed serviceId, address indexed buyer, uint256 amount, uint32 expiry)',
  'event Claimed(bytes32 indexed callId, bytes8 responseHash, uint32 deliveredValue, uint32 arrival, uint32 disputeUntil)',
  'event Disputed(bytes32 indexed callId, address by)',
  'event Resolved(bytes32 indexed callId, uint8 resolution)',
  'event BondPosted(uint256 indexed serviceId, address indexed from, uint256 amount, uint256 bond)',
  'event BondWithdrawRequested(uint256 indexed serviceId, uint256 amount, uint64 requestedAt)',
  'event BondWithdrawn(uint256 indexed serviceId, address indexed to, uint256 amount, uint256 bond)',
  'event Slashed(bytes32 indexed callId, uint256 indexed serviceId, address buyer, uint256 amount, uint256 bondLeft)',
  'error AlreadyResolved()',
  'error UnknownService()',
  'error BadVoucherSig()',
  'error BadSig()',
  'error NotOpen()',
  'error NotClaimed()',
  'error VoucherExpired()',
  'error VoucherLifetimeTooLong()',
  'error MaxAmountBelowPrice()',
  'error IssuedAfterWithdrawRequest()',
  'error InsufficientBalance()',
  'error DisputeWindowClosed()',
  'error NotFinalizable()',
  'error ProcessorCallFailed()',
  'error NotPayee()',
  'error BadReceipt(uint8 reason)',
  'error ZeroAddress()',
  'error InvalidParam()',
  'error NotAContract()',
  'error LengthMismatch()',
  'error BadInputLength()',
  'error NothingPending()',
  'error WithdrawLocked(uint256 unlocksAt)',
  'error CallIdMismatch()',
  'error NotExpired()',
  'error ReentrancyGuardReentrantCall()',
  'error SafeERC20FailedOperation(address token)',
] as const;

/** Mirror of ClauseEscrow.Resolution: how a pot was decided. */
export const RESOLUTIONS = [
  'none',
  'seller-failed',
  'gateway-failed',
  'buyer-confirmed',
  'dispute-refunded',
  'dispute-rejected',
  'window-elapsed',
  'unreported',
] as const;
export type Resolution = (typeof RESOLUTIONS)[number];

export const NETLIST_PROCESSOR_ABI = [
  'function register(bytes gates, uint32 output, string label) returns (uint256 circuitId)',
  'function eval(uint256 circuitId, bytes input) view returns (bytes)',
  'function circuit(uint256 circuitId) view returns (tuple(address data, uint32 gates, uint32 output))',
  'function netlistOf(uint256 circuitId) view returns (bytes gates, uint32 output)',
] as const;

/** Reasons emitted in Skipped(callId, reason). Mirror of ClauseEscrow.SkipReason. */
export const SKIP_REASONS = [
  'none',
  'length-mismatch',
  'bad-voucher-sig',
  'bad-seller-sig',
  'bad-gateway-sig',
  'call-already-resolved',
  'voucher-expired',
  'max-amount-below-price',
  'issued-after-withdraw-request',
  'insufficient-balance',
  'unknown-service',
  'processor-call-failed',
  'callid-mismatch',
  'bad-failure-attestation',
  'voucher-lifetime-too-long',
  'arrival-out-of-bounds',
] as const;

/** Mirror of ClauseEscrow.MAX_VOUCHER_LIFETIME / WITHDRAW_DELAY (seconds). */
export const MAX_VOUCHER_LIFETIME = 600;
export const WITHDRAW_DELAY = 900;

/** ClauseEscrow.callStatus values. */
export const CALL_STATUS = ['unused', 'paid', 'refunded', 'reclaimed', 'open', 'claimed'] as const;
