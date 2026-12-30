// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) Matthew & Contributors — Free Software (GNU GPLv3)

// 1p
import { createHash } from 'node:crypto'

// 2p
import { invariant } from '../internal/libpf_invariant.mjs'
import { arg_get_opt } from '../arg/libpf_arg.mjs'

// 3p
// (none)

export const FID_CONSTANTS= Object.freeze({
    default_version: '1.1.1',
    hex_len: 32,
    bucket_hex_len: 4
})

/**
 * Normalizes a VFS path into canonical POSIX form without leading slashes or '..' traversal.
 */
export function fid_normalize_path(raw_path) {
    invariant(typeof raw_path === 'string' && raw_path.length > 0, 'fid_normalize_path: non-empty string required')
    var replaced= raw_path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '')
    invariant(replaced.length > 0, 'fid_normalize_path: path resolves to empty')
    var parts= replaced.split('/')
    var out= []
    for (var i= 0; i < parts.length; i++) {
        var seg= parts[i]
        if (seg === '.' || seg === '') {
            continue
        }
        invariant(seg !== '..', 'fid_normalize_path: parent traversal ".." is forbidden')
        out.push(seg)
    }
    invariant(out.length > 0, 'fid_normalize_path: path resolves to empty')
    return out.join('/')
}

/**
 * Computes a deterministic fid hex string from path, version, and optional salt/options.
 * Leading 4 hex chars encode the 16-bit address-space cluster for leaf spreading.
 */
export function fid_make(input= {}) {
    var from= arg_get_opt(input, 'from', undefined)
    var path_val= arg_get_opt(input, 'path', from)
    var maybe= arg_get_opt(input, 'maybe', undefined)
    if (maybe !== undefined && fid_is_valid(maybe)) {
        return maybe.toLowerCase()
    }
    invariant(typeof path_val === 'string' && path_val.length > 0, 'fid_make: path or from required')
    var norm_path= fid_normalize_path(path_val)
    var version= String(arg_get_opt(input, 'version', FID_CONSTANTS.default_version))
    var opts= arg_get_opt(input, 'options', null)
    var opt_str= opts ? JSON.stringify(opts) : ''
    var digest= createHash('sha256')
        .update(version)
        .update('\0')
        .update(norm_path)
        .update('\0')
        .update(opt_str)
        .digest('hex')
    return digest.slice(0, FID_CONSTANTS.hex_len)
}

/**
 * Validates that a candidate fid is a lowercase/uppercase hex string of expected length.
 */
export function fid_is_valid(candidate) {
    return typeof candidate === 'string' && /^[0-9a-fA-F]{16,64}$/.test(candidate)
}

/**
 * Computes the 16-bit cluster prefix and leaf bucket key for path spreading.
 */
export function fid_leaf_bucket(fid, width= 2) {
    invariant(fid_is_valid(fid), 'fid_leaf_bucket: valid fid required')
    var w= Math.max(1, Math.min(8, Math.floor(width)))
    return fid.slice(0, w).toLowerCase()
}

/**
 * Computes SHA-256 hex digest for a Buffer/Uint8Array payload.
 */
export function fid_hash_bytes(buf) {
    invariant(Buffer.isBuffer(buf) || buf instanceof Uint8Array, 'fid_hash_bytes: Buffer or Uint8Array required')
    return createHash('sha256').update(buf).digest('hex')
}
