// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IClauseProcessor — the circuit-processor boundary ClauseEscrow calls.
/// @notice Matches the TapeOut processor ABI from TAP-02 §6 ("Circuit Netlist Format and Evaluation Semantics",
///         TapeOutProtocol/TAPs), confirmed by eth_call against the live X Layer processor
///         0xDd3F87Ef37e0CA4f04431eB70D8Ecb9227f4e82f: `eval(1, 0x9f)` returns `bytes 0x01`.
///
///         - `inputs` are packed LSB-first: input i is bit (i mod 8) of byte ⌊i/8⌋. The Clause circuits take the
///           41-byte input as 328 input bits in exactly this packing (see packages/core/src/tap02.ts).
///         - The return value is the packed outputs, ⌈nOut/8⌉ bytes, LSB-first. The Clause verdict is
///           output 0 = bit 0 of byte 0: 1 = pay the seller, 0 = refund the buyer.
interface IClauseProcessor {
    function eval(uint256 id, bytes calldata inputs) external view returns (bytes memory outputs);
}
