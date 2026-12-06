// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice One approval registry per published Looker route.
contract RouteApproval {
    // Looker reads this value at storage slot zero.
    bytes32 public approvedDigest;
    address public immutable governedAccount;

    error Unauthorized();
    event ApprovalChanged(bytes32 indexed digest);

    constructor(address account) {
        if (account.code.length == 0) revert Unauthorized();
        governedAccount = account;
    }

    /// @notice Approves the route digest, or revokes publication with bytes32(0).
    function approveRoute(bytes32 digest) external {
        if (msg.sender != governedAccount) revert Unauthorized();
        approvedDigest = digest;
        emit ApprovalChanged(digest);
    }
}
