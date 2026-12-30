// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) Matthew & Contributors — Free Software (GNU GPLv3)

// 1p
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as zlib from 'node:zlib'

// 2p
import { invariant } from '../internal/libpf_invariant.mjs'
import { arg_get_opt } from '../arg/libpf_arg.mjs'
import { fid_hash_bytes } from '../fid/libpf_fid.mjs'

// 3p
// (none)

export const CHUNK_MAGIC= 'PFCH'
export const ENTRY_MAGIC= 'PFEN'
export const CHUNK_HEADER_SIZE= 32
export const ENTRY_HEADER_SIZE= 84
export const CHUNK_FORMAT_VERSION= 1

export const CHUNK_ENTRY_FLAGS= Object.freeze({
    active: 0x01,
    deleted: 0x02,
    compressed: 0x04
})

export function chunk_filename(chunk_id) {
    invariant(Number.isInteger(chunk_id) && chunk_id >= 0, 'chunk_filename: non-negative integer chunk_id required')
    return 'chunk_' + String(chunk_id).padStart(6, '0') + '.pf'
}

export function chunk_snapshot_filename(chunk_id) {
    invariant(Number.isInteger(chunk_id) && chunk_id >= 0, 'chunk_snapshot_filename: non-negative integer chunk_id required')
    return 'chunk_' + String(chunk_id).padStart(6, '0') + '.idx.json'
}

export function chunk_create(cache_dir, chunk_id, prev_chunk_id= -1) {
    var fname= chunk_filename(chunk_id)
    var fpath= path.join(cache_dir, fname)
    if (fs.existsSync(fpath)) {
        var st= fs.statSync(fpath)
        return { chunk_id: chunk_id, filename: fname, file_path: fpath, used_bytes: st.size }
    }
    var hdr= Buffer.alloc(CHUNK_HEADER_SIZE)
    hdr.write(CHUNK_MAGIC, 0, 4, 'ascii')
    hdr.writeUInt32LE(CHUNK_FORMAT_VERSION, 4)
    hdr.writeUInt32LE(chunk_id, 8)
    hdr.writeInt32LE(prev_chunk_id, 12)
    hdr.writeInt32LE(-1, 16)
    hdr.writeBigUInt64LE(BigInt(Date.now()), 20)
    hdr.writeUInt32LE(0, 28)

    var fd= fs.openSync(fpath, 'w')
    try {
        fs.writeSync(fd, hdr, 0, CHUNK_HEADER_SIZE, 0)
        fs.fsyncSync(fd)
    } finally {
        fs.closeSync(fd)
    }
    return { chunk_id: chunk_id, filename: fname, file_path: fpath, used_bytes: CHUNK_HEADER_SIZE }
}

export function chunk_read_header(file_path) {
    var fd= fs.openSync(file_path, 'r')
    try {
        var hdr= Buffer.alloc(CHUNK_HEADER_SIZE)
        var n= fs.readSync(fd, hdr, 0, CHUNK_HEADER_SIZE, 0)
        invariant(n === CHUNK_HEADER_SIZE, 'chunk_read_header: truncated chunk header')
        var magic= hdr.toString('ascii', 0, 4)
        invariant(magic === CHUNK_MAGIC, 'chunk_read_header: invalid chunk magic')
        return {
            version: hdr.readUInt32LE(4),
            chunk_id: hdr.readUInt32LE(8),
            prev_chunk_id: hdr.readInt32LE(12),
            next_chunk_id: hdr.readInt32LE(16),
            created_at: Number(hdr.readBigUInt64LE(20)),
            flags: hdr.readUInt32LE(28)
        }
    } finally {
        fs.closeSync(fd)
    }
}

export function chunk_link_next(file_path, next_chunk_id) {
    var fd= fs.openSync(file_path, 'r+')
    try {
        var buf= Buffer.alloc(4)
        buf.writeInt32LE(next_chunk_id, 0)
        fs.writeSync(fd, buf, 0, 4, 16)
        fs.fsyncSync(fd)
    } finally {
        fs.closeSync(fd)
    }
}

function encode_entry_buffer(entry) {
    var raw_buf= Buffer.isBuffer(entry.payload) ? entry.payload : Buffer.from(entry.payload)
    var compress= Boolean(arg_get_opt(entry, 'compress', false))
    var stored_buf= compress ? zlib.deflateSync(raw_buf) : raw_buf
    var flags= CHUNK_ENTRY_FLAGS.active | (compress ? CHUNK_ENTRY_FLAGS.compressed : 0)
    var fid_buf= Buffer.from(entry.fid, 'utf8')
    var path_buf= Buffer.from(entry.path, 'utf8')
    var sha_hex= fid_hash_bytes(raw_buf)
    var sha_buf= Buffer.from(sha_hex, 'hex')

    var total= ENTRY_HEADER_SIZE + fid_buf.length + path_buf.length + stored_buf.length
    var buf= Buffer.allocUnsafe(total)
    buf.write(ENTRY_MAGIC, 0, 4, 'ascii')
    buf.writeUInt32LE(flags, 4)
    buf.writeUInt16LE(fid_buf.length, 8)
    buf.writeUInt16LE(path_buf.length, 10)
    buf.writeBigUInt64LE(BigInt(stored_buf.length), 12)
    buf.writeBigUInt64LE(BigInt(raw_buf.length), 20)
    buf.writeBigUInt64LE(BigInt(entry.created_at || Date.now()), 28)
    buf.writeUInt32LE(entry.version || 1, 36)
    buf.writeBigUInt64LE(BigInt(entry.seq || 0), 40)
    buf.writeUInt32LE(0, 48)
    sha_buf.copy(buf, 52, 0, 32)

    var pos= ENTRY_HEADER_SIZE
    fid_buf.copy(buf, pos)
    pos += fid_buf.length
    path_buf.copy(buf, pos)
    pos += path_buf.length
    stored_buf.copy(buf, pos)

    return { buffer: buf, total_bytes: total, stored_len: stored_buf.length, raw_len: raw_buf.length, flags: flags, sha256: sha_hex }
}

export function chunk_write_entry(file_path, offset, entry) {
    var encoded= encode_entry_buffer(entry)
    var fd= fs.openSync(file_path, 'r+')
    try {
        fs.writeSync(fd, encoded.buffer, 0, encoded.total_bytes, offset)
        fs.fsyncSync(fd)
    } finally {
        fs.closeSync(fd)
    }
    return {
        offset: offset,
        total_bytes: encoded.total_bytes,
        stored_len: encoded.stored_len,
        raw_len: encoded.raw_len,
        flags: encoded.flags,
        sha256: encoded.sha256
    }
}

export function chunk_mark_deleted(file_path, offset) {
    var fd= fs.openSync(file_path, 'r+')
    try {
        var buf= Buffer.alloc(4)
        fs.readSync(fd, buf, 0, 4, offset + 4)
        var flags= (buf.readUInt32LE(0) & ~CHUNK_ENTRY_FLAGS.active) | CHUNK_ENTRY_FLAGS.deleted
        buf.writeUInt32LE(flags, 0)
        fs.writeSync(fd, buf, 0, 4, offset + 4)
        fs.fsyncSync(fd)
    } finally {
        fs.closeSync(fd)
    }
}

function parse_entry_header(hdr) {
    var magic= hdr.toString('ascii', 0, 4)
    invariant(magic === ENTRY_MAGIC, 'parse_entry_header: invalid entry magic')
    return {
        flags: hdr.readUInt32LE(4),
        fid_len: hdr.readUInt16LE(8),
        path_len: hdr.readUInt16LE(10),
        stored_len: Number(hdr.readBigUInt64LE(12)),
        raw_len: Number(hdr.readBigUInt64LE(20)),
        created_at: Number(hdr.readBigUInt64LE(28)),
        version: hdr.readUInt32LE(36),
        seq: Number(hdr.readBigUInt64LE(40)),
        sha256: hdr.subarray(52, 84).toString('hex')
    }
}

export function chunk_read_entry(file_path, offset, verify_hash= true) {
    var fd= fs.openSync(file_path, 'r')
    try {
        var hdr_buf= Buffer.alloc(ENTRY_HEADER_SIZE)
        var n= fs.readSync(fd, hdr_buf, 0, ENTRY_HEADER_SIZE, offset)
        invariant(n === ENTRY_HEADER_SIZE, 'chunk_read_entry: truncated entry header')
        var meta= parse_entry_header(hdr_buf)
        var body_len= meta.fid_len + meta.path_len + meta.stored_len
        var body= Buffer.allocUnsafe(body_len)
        var bn= fs.readSync(fd, body, 0, body_len, offset + ENTRY_HEADER_SIZE)
        invariant(bn === body_len, 'chunk_read_entry: truncated entry body')

        var fid= body.toString('utf8', 0, meta.fid_len)
        var entry_path= body.toString('utf8', meta.fid_len, meta.fid_len + meta.path_len)
        var stored= body.subarray(meta.fid_len + meta.path_len)
        var payload= (meta.flags & CHUNK_ENTRY_FLAGS.compressed)
            ? zlib.inflateSync(stored)
            : Buffer.from(stored)

        if (verify_hash) {
            var actual= fid_hash_bytes(payload)
            invariant(actual === meta.sha256, 'chunk_read_entry: sha256 mismatch for ' + entry_path)
        }
        return {
            offset: offset,
            total_bytes: ENTRY_HEADER_SIZE + body_len,
            fid: fid,
            path: entry_path,
            payload: payload,
            raw_len: meta.raw_len,
            stored_len: meta.stored_len,
            flags: meta.flags,
            sha256: meta.sha256,
            version: meta.version,
            created_at: meta.created_at,
            seq: meta.seq
        }
    } finally {
        fs.closeSync(fd)
    }
}

export function chunk_scan_entries(file_path) {
    var st= fs.statSync(file_path)
    var entries= []
    var offset= CHUNK_HEADER_SIZE
    var fd= fs.openSync(file_path, 'r')
    try {
        while (offset + ENTRY_HEADER_SIZE <= st.size) {
            var hdr_buf= Buffer.alloc(ENTRY_HEADER_SIZE)
            fs.readSync(fd, hdr_buf, 0, ENTRY_HEADER_SIZE, offset)
            if (hdr_buf.toString('ascii', 0, 4) !== ENTRY_MAGIC) {
                break
            }
            var meta= parse_entry_header(hdr_buf)
            var total= ENTRY_HEADER_SIZE + meta.fid_len + meta.path_len + meta.stored_len
            if (offset + total > st.size) {
                break
            }
            var id_buf= Buffer.allocUnsafe(meta.fid_len + meta.path_len)
            fs.readSync(fd, id_buf, 0, id_buf.length, offset + ENTRY_HEADER_SIZE)
            entries.push({
                offset: offset,
                total_bytes: total,
                fid: id_buf.toString('utf8', 0, meta.fid_len),
                path: id_buf.toString('utf8', meta.fid_len),
                flags: meta.flags,
                raw_len: meta.raw_len,
                stored_len: meta.stored_len,
                sha256: meta.sha256,
                version: meta.version,
                created_at: meta.created_at,
                seq: meta.seq
            })
            offset += total
        }
    } finally {
        fs.closeSync(fd)
    }
    return entries
}

export function chunk_write_snapshot(cache_dir, chunk_id, snapshot) {
    var snap_path= path.join(cache_dir, chunk_snapshot_filename(chunk_id))
    var tmp_path= snap_path + '.tmp'
    fs.writeFileSync(tmp_path, JSON.stringify(snapshot, null, 2), 'utf8')
    fs.renameSync(tmp_path, snap_path)
    return snap_path
}

export function chunk_read_snapshot(cache_dir, chunk_id) {
    var snap_path= path.join(cache_dir, chunk_snapshot_filename(chunk_id))
    if (!fs.existsSync(snap_path)) {
        return null
    }
    return JSON.parse(fs.readFileSync(snap_path, 'utf8'))
}
