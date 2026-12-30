// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) Matthew & Contributors — Free Software (GNU GPLv3)

// 1p
// (none)

// 2p
// (none)

// 3p
// (none)

/**
 * Halting invariant assertion for non-operational preconditions.
 */
export function invariant(cond, msg= 'Invariant failed') {
    if (!cond) {
        throw new Error(msg)
    }
}
