// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title BadProcessor — TEST ONLY. Answers `eval` in malformed or hostile ways so the escrow's decoder can be
///        shown to fail closed (ProcessorCallFailed, no funds moved) instead of mis-reading a verdict.
///        The circuit id selects the behaviour.
contract BadProcessor {
    function eval(uint256 mode, bytes calldata) external pure returns (bytes memory) {
        assembly {
            switch mode
            case 1 { revert(0, 0) } //                                   reverts
            case 2 { return(0, 0) } //                                   empty return
            case 3 { mstore(0, 1) return(0, 0x20) } //                    pre-TAP-02 `uint8` word (1)
            case 4 { mstore(0, 0x20) mstore(0x20, 0) mstore(0x40, 0) return(0, 0x60) } //  bytes of length 0
            case 5 { mstore(0, 0xffffff) mstore(0x20, 1) mstore(0x40, 0) return(0, 0x60) } // offset out of range
            case 6 { mstore(0, 0x20) mstore(0x20, 1) mstore(0x40, shl(248, 0x03)) return(0, 0x60) } // 0x03 → verdict 1
            case 7 { mstore(0, 0x20) mstore(0x20, 1) mstore(0x40, shl(248, 0xfe)) return(0, 0x60) } // 0xfe → verdict 0
            default { invalid() }
        }
    }
}
