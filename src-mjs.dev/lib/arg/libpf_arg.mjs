// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) Matthew & Contributors — Free Software (GNU GPLv3)

// 1p
// (none)

// 2p
// (none)

// 3p
// (none)

/**
 * Prototype-pollution-safe option extractor using Object.hasOwn.
 */
export function arg_get_opt(options, key, fallback= undefined) {
    if (options && typeof options === 'object' && Object.hasOwn(options, key)) {
        var val= options[key]
        return val !== undefined ? val : fallback
    }
    return fallback
}

/**
 * Parses a byte-size number or human string ('250mb', '64kb', '1gb') into integer bytes.
 */
export function arg_parse_bytes(spec, fallback= 250 * 1024 * 1024) {
    if (typeof spec === 'number' && Number.isFinite(spec) && spec > 0) {
        return Math.floor(spec)
    }
    if (typeof spec !== 'string') {
        return fallback
    }
    var trimmed= spec.trim().toLowerCase()
    var match= /^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/.exec(trimmed)
    if (!match) {
        return fallback
    }
    var num= Number(match[1])
    var unit= match[2] || 'b'
    var mult= unit === 'gb'
        ? 1024 * 1024 * 1024
        : unit === 'mb'
            ? 1024 * 1024
            : unit === 'kb'
                ? 1024
                : 1
    return Math.max(1, Math.floor(num * mult))
}
