// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IClauseProcessor} from "./interfaces/IClauseProcessor.sol";

/// @title Tap02Processor — a Clause-written, NAND-only implementation of the TAP-02 processor interface.
/// @notice NOT the TapeOut processor. It exists so a local chain (and the tests) run the exact netlist BYTES and
///         the exact ABI that are taped out on X Layer, instead of a look-alike:
///           tapeout(bytes netlist, uint32 nIn, uint32 nOut) → id   (sequential ids from 1, like TapeOut)
///           eval(uint256 id, bytes inputs) → bytes                 (TAP-02 §4–§5 semantics)
///           circuitInfo(id), netlist(id), nextId()
///         Supported: NAND records only (0x00 a:u24 b:u24), i.e. combinational circuits. LATCH/REF are refused
///         at tape-out. No fee and no transistor tokens. Signals: 0 = constant 0, 1 = constant 1,
///         2 + i = input i (bit i mod 8 of byte ⌊i/8⌋, LSB first; missing bytes read as 0), then one per gate.
///         Outputs are the last nOut signals, packed LSB-first into ⌈nOut/8⌉ bytes.
///         Parity with the live processor is tested on a circuit copied from X Layer (Tap02.test.cjs).
contract Tap02Processor is IClauseProcessor {
    string public constant NOTICE = "Clause local TAP-02 processor (NAND-only) - not the TapeOut processor";
    uint256 public constant MAX_NETLIST_BYTES = 24_000; // one SSTORE2 chunk
    uint256 public constant MAX_PINS = 65_536;

    struct Circuit {
        address data; // SSTORE2 pointer: code = 0x00 ‖ netlist
        uint32 nIn;
        uint32 nOut;
        uint32 gates;
    }

    mapping(uint256 => Circuit) private _circuits;
    uint256 public nextId = 1;

    event TapedOut(uint256 indexed id, address indexed by, uint32 nIn, uint32 nOut, uint32 gates, bytes32 netlistHash);

    error NoCircuit();
    error FeeNotAccepted();
    error BadNetlist();
    error BadPins();
    error OnlyNand(uint256 record);
    error NotTopological(uint256 record);
    error StoreFailed();

    function tapeout(bytes calldata netlist_, uint32 nIn, uint32 nOut) external payable returns (uint256 id) {
        if (msg.value != 0) revert FeeNotAccepted();
        uint256 len = netlist_.length;
        if (len == 0 || len % 7 != 0 || len > MAX_NETLIST_BYTES) revert BadNetlist();
        uint256 n = len / 7;
        if (nIn > MAX_PINS || nOut == 0 || nOut > MAX_PINS || nOut > n) revert BadPins();
        uint256 first = 2 + uint256(nIn);
        for (uint256 g; g < n; ++g) {
            uint256 p = g * 7;
            if (uint8(netlist_[p]) != 0) revert OnlyNand(g);
            uint256 a = uint24(bytes3(netlist_[p + 1:p + 4]));
            uint256 b = uint24(bytes3(netlist_[p + 4:p + 7]));
            uint256 limit = first + g;
            if (a >= limit || b >= limit) revert NotTopological(g);
        }
        id = nextId++;
        _circuits[id] = Circuit({data: _store(netlist_), nIn: nIn, nOut: nOut, gates: uint32(n)});
        emit TapedOut(id, msg.sender, nIn, nOut, uint32(n), keccak256(netlist_));
    }

    function circuitInfo(uint256 id) external view returns (uint32 nIn, uint32 nOut, uint32 nState, uint32 gateCount) {
        Circuit memory c = _circuits[id];
        if (c.data == address(0)) revert NoCircuit();
        return (c.nIn, c.nOut, 0, c.gates);
    }

    function netlist(uint256 id) external view returns (bytes memory out) {
        Circuit memory c = _circuits[id];
        if (c.data == address(0)) revert NoCircuit();
        out = new bytes(uint256(c.gates) * 7);
        address data = c.data;
        assembly {
            extcodecopy(data, add(out, 0x20), 1, mload(out))
        }
    }

    /// @inheritdoc IClauseProcessor
    function eval(uint256 id, bytes calldata inputs) external view returns (bytes memory outputs) {
        Circuit memory c = _circuits[id];
        if (c.data == address(0)) revert NoCircuit();
        address data = c.data;
        uint256 nIn = c.nIn;
        uint256 n = c.gates;
        uint256 nOut = c.nOut;
        uint256 nSig = 2 + nIn + n;
        outputs = new bytes((nOut + 7) / 8);
        assembly {
            // Memory: [signals: one byte each][records: 7 bytes each]
            let sig := mload(0x40)
            let gp := add(sig, and(add(nSig, 63), not(31)))
            let glen := mul(n, 7)
            mstore(0x40, add(gp, add(glen, 64)))
            extcodecopy(data, gp, 1, glen)

            mstore8(sig, 0)
            mstore8(add(sig, 1), 1)
            let inLen := inputs.length
            for { let i := 0 } lt(i, nIn) { i := add(i, 1) } {
                let bi := shr(3, i)
                let v := 0
                if lt(bi, inLen) { v := and(shr(and(i, 7), byte(0, calldataload(add(inputs.offset, bi)))), 1) }
                mstore8(add(sig, add(2, i)), v)
            }

            let dst := add(sig, add(2, nIn))
            for { let g := 0 } lt(g, n) { g := add(g, 1) } {
                let w := mload(add(gp, mul(g, 7))) // op(8) a(24) b(24) …
                let a := and(shr(224, w), 0xffffff)
                let b := and(shr(200, w), 0xffffff)
                mstore8(add(dst, g), iszero(and(byte(0, mload(add(sig, a))), byte(0, mload(add(sig, b))))))
            }

            let out := add(outputs, 0x20)
            let from := sub(nSig, nOut)
            for { let j := 0 } lt(j, nOut) { j := add(j, 1) } {
                if byte(0, mload(add(sig, add(from, j)))) {
                    let ptr := add(out, shr(3, j))
                    mstore8(ptr, or(byte(0, mload(ptr)), shl(and(j, 7), 1)))
                }
            }
        }
    }

    /// @dev SSTORE2: deploy a contract whose code is 0x00 ‖ data (the leading STOP makes it uncallable).
    function _store(bytes calldata blob) private returns (address ptr) {
        bytes memory runtime = abi.encodePacked(hex"00", blob);
        bytes memory init = abi.encodePacked(hex"63", uint32(runtime.length), hex"80600e6000396000f3", runtime);
        assembly {
            ptr := create(0, add(init, 0x20), mload(init))
        }
        if (ptr == address(0)) revert StoreFailed();
    }
}
