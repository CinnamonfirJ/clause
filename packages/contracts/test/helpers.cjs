const { ethers } = require('hardhat');
const { registerNetlists, tapeoutNetlists } = require('../scripts/netlist-lib.cjs');

const VOUCHER_TYPES = {
  Voucher: [
    { name: 'callId', type: 'bytes32' },
    { name: 'buyer', type: 'address' },
    { name: 'serviceId', type: 'uint256' },
    { name: 'nonce', type: 'uint64' },
    { name: 'maxAmount', type: 'uint96' },
    { name: 'sealedHash', type: 'bytes8' },
    { name: 'quotedValue', type: 'uint32' },
    { name: 'tolerance', type: 'uint32' },
    { name: 'issuedAt', type: 'uint32' },
    { name: 'deadline', type: 'uint32' },
    { name: 'expiry', type: 'uint32' },
  ],
};
const SELLER_TYPES = {
  SellerReceipt: [
    { name: 'callId', type: 'bytes32' },
    { name: 'responseHash', type: 'bytes8' },
    { name: 'deliveredValue', type: 'uint32' },
    { name: 'sentAt', type: 'uint32' },
  ],
};
const GATEWAY_TYPES = {
  GatewayAttestation: [
    { name: 'callId', type: 'bytes32' },
    { name: 'responseHash', type: 'bytes8' },
    { name: 'deliveredValue', type: 'uint32' },
    { name: 'sentAt', type: 'uint32' },
    { name: 'arrival', type: 'uint32' },
    { name: 'statusOK', type: 'bool' },
  ],
};

const SKIP = {
  None: 0,
  LengthMismatch: 1,
  BadVoucherSig: 2,
  BadSellerSig: 3,
  BadGatewaySig: 4,
  CallAlreadyResolved: 5,
  VoucherExpired: 6,
  MaxAmountBelowPrice: 7,
  IssuedAfterWithdrawRequest: 8,
  InsufficientBalance: 9,
  UnknownService: 10,
  ProcessorCallFailed: 11,
  CallIdMismatch: 12,
  BadFailureAttestation: 13,
  VoucherLifetimeTooLong: 14,
  ArrivalOutOfBounds: 15,
};

const PRICE = 10_000n; // 0.01 at 6 decimals
const FEE_BPS = 100;
const GRACE = 5;
const DISPUTE_WINDOW = 60;

async function now() {
  return (await ethers.provider.getBlock('latest')).timestamp;
}

/**
 * opts.netlist = true: services 1 (E) and 2 (B) run on NetlistProcessor with the Clause NAND netlists
 * (the real gate-by-gate circuit). Default: the DEV MOCK behavioural processor.
 */
async function deployFixture(opts = {}) {
  const [deployer, treasury, gateway, seller, payee, buyer, other] = await ethers.getSigners();
  const usd = await (await ethers.getContractFactory('MockUSD')).deploy();
  let proc;
  let circuits = { E: 1n, B: 2n };
  if (opts.tap02) {
    proc = await (await ethers.getContractFactory('Tap02Processor')).deploy();
    circuits = await tapeoutNetlists(proc);
  } else if (opts.netlist) {
    proc = await (await ethers.getContractFactory('NetlistProcessor')).deploy();
    circuits = await registerNetlists(proc);
  } else {
    proc = await (await ethers.getContractFactory('MockRuleProcessor')).deploy();
  }
  const escrow = await (await ethers.getContractFactory('ClauseEscrow')).deploy(treasury.address, FEE_BPS, opts.disputeWindow ?? DISPUTE_WINDOW);
  await escrow.registerService(proc, circuits.E, payee, seller, gateway, usd, PRICE, GRACE); // 1 = E
  await escrow.registerService(proc, circuits.B, payee, seller, gateway, usd, PRICE, GRACE); // 2 = B
  await escrow.registerService(proc, 99, payee, seller, gateway, usd, PRICE, GRACE); // 3 = unknown circuit
  await usd.mint(buyer.address, 10_000_000n);
  await usd.connect(buyer).approve(escrow, ethers.MaxUint256);
  await escrow.connect(buyer).deposit(usd, 1_000_000n);
  const { chainId } = await ethers.provider.getNetwork();
  const domain = { name: 'ClauseEscrow', version: '1', chainId, verifyingContract: await escrow.getAddress() };
  return { deployer, treasury, gateway, seller, payee, buyer, other, usd, proc, escrow, domain, circuits };
}

function hash8(bytes) {
  return ethers.sha256(bytes).slice(0, 18);
}

let counter = 0;
async function makeVoucher(ctx, overrides = {}) {
  const t = await now();
  const body = ethers.toUtf8Bytes(`{"pair":"EURUSD","value":108320,"n":${counter++}}`);
  const v = {
    callId: ethers.hexlify(ethers.randomBytes(32)),
    buyer: ctx.buyer.address,
    serviceId: 1n,
    nonce: BigInt(counter),
    maxAmount: PRICE,
    sealedHash: hash8(body),
    quotedValue: 108320,
    tolerance: 50,
    issuedAt: t,
    deadline: t + 30,
    expiry: t + 120,
    ...overrides,
  };
  const signer = overrides.signer || ctx.buyer;
  delete v.signer;
  const sig = await signer.signTypedData(ctx.domain, VOUCHER_TYPES, v);
  return { voucher: { ...v, sig }, body };
}

async function makeAttestation(ctx, voucher, overrides = {}) {
  const t = await now();
  const a = {
    callId: voucher.callId,
    responseHash: voucher.sealedHash,
    deliveredValue: voucher.quotedValue,
    arrival: t,
    statusOK: true,
    ...overrides,
  };
  // By default the seller sent at the moment the gateway recorded arrival.
  if (a.sentAt === undefined) a.sentAt = a.arrival;
  const sellerSigner = overrides.sellerSigner || ctx.seller;
  const gatewaySigner = overrides.gatewaySigner || ctx.gateway;
  delete a.sellerSigner;
  delete a.gatewaySigner;
  const sellerSig =
    overrides.sellerSig !== undefined
      ? overrides.sellerSig
      : await sellerSigner.signTypedData(ctx.domain, SELLER_TYPES, {
          callId: a.callId,
          responseHash: a.responseHash,
          deliveredValue: a.deliveredValue,
          sentAt: a.sentAt,
        });
  const gatewaySig =
    overrides.gatewaySig !== undefined
      ? overrides.gatewaySig
      : await gatewaySigner.signTypedData(ctx.domain, GATEWAY_TYPES, {
          callId: a.callId,
          responseHash: a.responseHash,
          deliveredValue: a.deliveredValue,
          sentAt: a.sentAt,
          arrival: a.arrival,
          statusOK: a.statusOK,
        });
  return {
    callId: a.callId,
    responseHash: a.responseHash,
    deliveredValue: a.deliveredValue,
    sentAt: a.sentAt,
    arrival: a.arrival,
    statusOK: a.statusOK,
    sellerSig,
    gatewaySig,
  };
}

/** Failure-path attestation: seller unreachable → no seller signature, zeroed delivery fields. */
async function makeFailureAttestation(ctx, voucher, overrides = {}) {
  return makeAttestation(ctx, voucher, {
    responseHash: '0x0000000000000000',
    deliveredValue: 0,
    sentAt: 0,
    statusOK: false,
    sellerSig: '0x',
    ...overrides,
  });
}

function expectedInput(voucher, att, grace = GRACE) {
  return ethers.solidityPacked(
    ['bytes8', 'bytes8', 'uint32', 'uint32', 'uint32', 'uint8', 'uint32', 'uint32', 'uint32'],
    [att.responseHash, voucher.sealedHash, att.arrival, voucher.deadline, grace, att.statusOK ? 1 : 0, att.deliveredValue, voucher.quotedValue, voucher.tolerance],
  );
}

/** Signs Failure / Confirm / Dispute {callId}. */
async function signCall(ctx, signer, kind, callId) {
  return signer.signTypedData(ctx.domain, { [kind]: [{ name: 'callId', type: 'bytes32' }] }, { callId });
}

module.exports = {
  signCall,
  DISPUTE_WINDOW,
  VOUCHER_TYPES,
  SELLER_TYPES,
  GATEWAY_TYPES,
  SKIP,
  PRICE,
  FEE_BPS,
  GRACE,
  now,
  deployFixture,
  makeVoucher,
  makeAttestation,
  makeFailureAttestation,
  expectedInput,
  hash8,
};
