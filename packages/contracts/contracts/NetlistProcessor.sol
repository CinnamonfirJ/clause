// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IClauseProcessor} from "./interfaces/IClauseProcessor.sol";

/// @title NetlistProcessor — runs a Clause rule circuit gate by gate on-chain.
/// @notice A circuit is a NAND2 netlist (`clause-nand-netlist/1`, see packages/core/src/netlist.ts):
///           wires 0…327  the 41-byte input, byte 0 first, most-significant bit first
///           wire  328    constant 0,  wire 329  constant 1
///           wire  330+g  NAND(gates[g].a, gates[g].b), gates in topological order
///         `eval` reads the 41 bytes, evaluates every gate and returns the output wire (1 = pay, 0 = refund).
///         There are no rules in this contract: the verdict comes only from the registered gates.
///
///         Circuits are content-addressed and immutable. `circuitId = keccak256(gates ‖ output)`, so anyone
///         can download the published netlist, hash it and check it is the circuit an escrow service uses.
///         The gate list is stored as contract code (SSTORE2) and can be read back with `netlistOf`.
///
///         This is the Clause-side circuit evaluator. A TapeOut processor on X Layer implements the same
///         `IClauseProcessor` boundary and can replace it per service without changing ClauseEscrow.
contract NetlistProcessor is IClauseProcessor {
    uint256 public constant INPUT_BYTES = 41;
    uint256 public constant INPUT_BITS = 328;
    uint256 public constant FIRST_GATE = 330; // after the two constant wires
    uint256 public constant MAX_GATES = 6000;

    struct Circuit {
        address data; // SSTORE2 pointer: code = 0x00 ‖ gates (4 bytes per gate: uint16 a, uint16 b, big-endian)
        uint32 gates;
        uint32 output;
    }

    mapping(uint256 => Circuit) private _circuits;

    event CircuitRegistered(uint256 indexed circuitId, address data, uint32 gates, uint32 output, string label);

    error EmptyNetlist();
    error TooManyGates();
    error BadOutput();
    error NotTopological(uint256 gate);
    error UnknownCircuit(uint256 circuitId);
    error BadInputLength();
    error StoreFailed();

    /// @notice Register a netlist. Permissionless and idempotent: the same gates always get the same id.
    /// @param gates  4 bytes per gate, big-endian uint16 input wires (a, b)
    /// @param output wire whose value is the verdict
    /// @param label  free text for explorers (e.g. "Template B: |delivered − quoted| ≤ tolerance …")
    function register(bytes calldata gates, uint32 output, string calldata label) external returns (uint256 circuitId) {
        uint256 n = gates.length / 4;
        if (n == 0 || gates.length % 4 != 0) revert EmptyNetlist();
        if (n > MAX_GATES) revert TooManyGates();
        if (output >= FIRST_GATE + n) revert BadOutput();

        circuitId = uint256(keccak256(abi.encodePacked(gates, output)));
        if (_circuits[circuitId].data != address(0)) return circuitId;

        // Every gate may only read wires that already exist (inputs, constants, earlier gates).
        for (uint256 g; g < n; ++g) {
            uint256 word = uint32(bytes4(gates[g * 4:g * 4 + 4]));
            uint256 limit = FIRST_GATE + g;
            if ((word >> 16) >= limit || (word & 0xffff) >= limit) revert NotTopological(g);
        }

        address data = _store(gates);
        _circuits[circuitId] = Circuit({data: data, gates: uint32(n), output: output});
        emit CircuitRegistered(circuitId, data, uint32(n), output, label);
    }

    function circuit(uint256 circuitId) external view returns (Circuit memory) {
        Circuit memory c = _circuits[circuitId];
        if (c.data == address(0)) revert UnknownCircuit(circuitId);
        return c;
    }

    /// @notice The registered gate list, for anyone who wants to replay a verdict off-chain.
    function netlistOf(uint256 circuitId) external view returns (bytes memory gates, uint32 output) {
        Circuit memory c = _circuits[circuitId];
        if (c.data == address(0)) revert UnknownCircuit(circuitId);
        gates = new bytes(uint256(c.gates) * 4);
        address data = c.data;
        assembly {
            extcodecopy(data, add(gates, 0x20), 1, mload(gates))
        }
        output = c.output;
    }

    /// @inheritdoc IClauseProcessor
    /// @dev Returns one byte: bit 0 is the verdict (TAP-02 output packing). Input wiring inside this contract's own
    ///      netlist format stays MSB-first per byte; the returned shape is what ClauseEscrow and TapeOut expect.
    function eval(uint256 circuitId, bytes calldata input) external view returns (bytes memory outputs) {
        uint8 verdict = _verdict(circuitId, input);
        outputs = new bytes(1);
        outputs[0] = bytes1(verdict);
    }

    function _verdict(uint256 circuitId, bytes calldata input) private view returns (uint8 verdict) {
        Circuit memory c = _circuits[circuitId];
        if (c.data == address(0)) revert UnknownCircuit(circuitId);
        if (input.length != INPUT_BYTES) revert BadInputLength();

        address data = c.data;
        uint256 n = c.gates;
        uint256 out = c.output;
        assembly {
            // Memory: [wires: one byte per wire][gates: 4 bytes per gate]
            let wires := mload(0x40)
            let nWires := add(FIRST_GATE, n)
            let gatesPtr := add(wires, and(add(nWires, 63), not(31)))
            let gLen := mul(n, 4)
            mstore(0x40, add(gatesPtr, add(gLen, 32)))
            extcodecopy(data, gatesPtr, 1, gLen)

            // Input bits, MSB first.
            for { let i := 0 } lt(i, INPUT_BYTES) { i := add(i, 1) } {
                let b := byte(0, calldataload(add(input.offset, i)))
                let base := add(wires, shl(3, i))
                for { let j := 0 } lt(j, 8) { j := add(j, 1) } {
                    mstore8(add(base, j), and(shr(sub(7, j), b), 1))
                }
            }
            mstore8(add(wires, INPUT_BITS), 0)
            mstore8(add(wires, add(INPUT_BITS, 1)), 1)

            // Gates, in order.
            let dst := add(wires, FIRST_GATE)
            for { let g := 0 } lt(g, n) { g := add(g, 1) } {
                let w := mload(add(gatesPtr, shl(2, g)))
                let a := byte(0, mload(add(wires, shr(240, w))))
                let b := byte(0, mload(add(wires, and(shr(224, w), 0xffff))))
                mstore8(add(dst, g), iszero(and(a, b)))
            }
            verdict := byte(0, mload(add(wires, out)))
        }
    }

    /// @dev SSTORE2: deploy a contract whose code is 0x00 ‖ data (the leading STOP makes it uncallable).
    function _store(bytes calldata gates) private returns (address ptr) {
        bytes memory runtime = abi.encodePacked(hex"00", gates);
        // PUSH4 len, DUP1, PUSH1 0x0e, PUSH1 0, CODECOPY, PUSH1 0, RETURN
        bytes memory init = abi.encodePacked(hex"63", uint32(runtime.length), hex"80600e6000396000f3", runtime);
        assembly {
            ptr := create(0, add(init, 0x20), mload(init))
        }
        if (ptr == address(0)) revert StoreFailed();
    }
}
