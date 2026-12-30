// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) Matthew & Contributors — Free Software (GNU GPLv3)

// 1p
import * as fs from 'node:fs'
import * as path from 'node:path'
import { Readable } from 'node:stream'

// 2p
import { invariant } from '../internal/libpf_invariant.mjs'
import { arg_get_opt, arg_parse_bytes } from '../arg/libpf_arg.mjs'
import { fid_make, fid_normalize_path } from '../fid/libpf_fid.mjs'
import {
    CHUNK_HEADER_SIZE,
    ENTRY_HEADER_SIZE,
    chunk_create,
    chunk_filename,
    chunk_link_next,
    chunk_mark_deleted,
    chunk_read_entry,
    chunk_write_entry,
    chunk_write_snapshot
} from './libpf_chunk.mjs'
import {
    index_add_free_range,
    index_alloc_free_range,
    index_close,
    index_delete_record,
    index_get_chunks,
    index_get_record,
    index_list_free_ranges,
    index_list_records,
    index_open,
    index_stat,
    index_upsert_chunk,
    index_upsert_record
} from './libpf_index.mjs'
import {
    journal_begin,
    journal_clear_pending,
    journal_commit,
    journal_read_pending
} from './libpf_journal.mjs'
import {
    packfile_cleanup as maintenance_cleanup,
    packfile_rebuild_index,
    packfile_verify
} from './libpf_maintenance.mjs'

// 3p
// (none)

export const PACKFILE_META= Object.freeze({
    name_long: 'PackFile',
    name_short: 'PF',
    ver_maj: 1,
    ver_min: 1,
    ver_patch: 1,
    version: '1.1.1',
    name_qual: 'PF.1.1.1'
})

export const PACKFILE_MODES= Object.freeze({
    r: 0x01,
    w: 0x02,
    rw: 0x03,
    m: 0x04,
    all: 0x07
})

export const PACKFILE_DEFAULTS= Object.freeze({
    concurrent: Object.freeze({ r: 2, w: 1, m: 1 }),
    chunks: '250mb',
    compress: false
})

function parse_mode_mask(mode_val) {
    if (typeof mode_val === 'number') {
        return mode_val & PACKFILE_MODES.all
    }
    if (typeof mode_val !== 'string') {
        return PACKFILE_MODES.rw
    }
    var mask= 0
    if (mode_val.includes('r')) {
        mask |= PACKFILE_MODES.r
    }
    if (mode_val.includes('w')) {
        mask |= PACKFILE_MODES.w
    }
    if (mode_val.includes('m')) {
        mask |= PACKFILE_MODES.m
    }
    return mask || PACKFILE_MODES.rw
}

export function packfile_init_ctx(options= {}) {
    var cache_dir= arg_get_opt(options, 'cache_dir', path.resolve('var/packfile'))
    var chunk_spec= arg_get_opt(options, 'chunk_size', arg_get_opt(options, 'chunks', PACKFILE_DEFAULTS.chunks))
    var mode_opt= arg_get_opt(options, 'mode', 'rw')
    return {
        cache_dir: path.resolve(cache_dir),
        db_path: path.join(path.resolve(cache_dir), 'packfile.sqlite'),
        chunk_bytes: arg_parse_bytes(chunk_spec, 250 * 1024 * 1024),
        compress: Boolean(arg_get_opt(options, 'compress', PACKFILE_DEFAULTS.compress)),
        mode_mask: parse_mode_mask(mode_opt),
        seq: 0,
        db: null,
        opened: false
    }
}

export function packfile_mode(ctx, mode_mask) {
    invariant(ctx && typeof ctx === 'object', 'packfile_mode: valid ctx required')
    if (mode_mask !== undefined) {
        ctx.mode_mask= parse_mode_mask(mode_mask)
    }
    return ctx.mode_mask
}

export function packfile_open(ctx) {
    invariant(ctx && typeof ctx === 'object', 'packfile_open: valid ctx required')
    if (ctx.opened) {
        return ctx
    }
    fs.mkdirSync(ctx.cache_dir, { recursive: true })
    ctx.db= index_open(ctx.db_path)
    ctx.opened= true

    var pending= journal_read_pending(ctx.cache_dir)
    if (pending) {
        packfile_rebuild_index(ctx)
        journal_clear_pending(ctx.cache_dir)
    }

    var chunks= index_get_chunks(ctx.db)
    if (chunks.length === 0 && (ctx.mode_mask & PACKFILE_MODES.w)) {
        var c0= chunk_create(ctx.cache_dir, 0, -1)
        index_upsert_chunk(ctx.db, {
            chunk_id: 0,
            filename: c0.filename,
            used_bytes: c0.used_bytes,
            capacity_bytes: ctx.chunk_bytes,
            entry_count: 0
        })
    }
    return ctx
}

export function packfile_close(ctx) {
    if (ctx && ctx.opened) {
        index_close(ctx.db)
        ctx.db= null
        ctx.opened= false
    }
}

function resolve_query(query= {}) {
    var path_val= arg_get_opt(query, 'path', null)
    var fid_val= arg_get_opt(query, 'fid', null)
    if (!fid_val && path_val) {
        var norm= fid_normalize_path(path_val)
        return { path: norm, fid: fid_make({ path: norm }) }
    }
    return { path: path_val ? fid_normalize_path(path_val) : null, fid: fid_val }
}

export function packfile_has(ctx, query= {}) {
    invariant(ctx && ctx.opened, 'packfile_has: packfile must be open')
    var q= resolve_query(query)
    var rec= index_get_record(ctx.db, q)
    if (arg_get_opt(query, 'record', false)) {
        return rec
    }
    return rec !== null
}

export function packfile_stat_record(ctx, query= null) {
    invariant(ctx && ctx.opened, 'packfile_stat_record: packfile must be open')
    if (query && (arg_get_opt(query, 'path', null) || arg_get_opt(query, 'fid', null))) {
        return index_get_record(ctx.db, resolve_query(query))
    }
    return index_stat(ctx.db)
}

export function packfile_list(ctx) {
    invariant(ctx && ctx.opened, 'packfile_list: packfile must be open')
    return index_list_records(ctx.db)
}

export function packfile_get(ctx, query= {}) {
    invariant(ctx && ctx.opened, 'packfile_get: packfile must be open')
    invariant((ctx.mode_mask & PACKFILE_MODES.r) !== 0, 'packfile_get: read mode not enabled')
    var rec= index_get_record(ctx.db, resolve_query(query))
    if (!rec) {
        return null
    }
    var chunk_path= path.join(ctx.cache_dir, chunk_filename(rec.chunk_id))
    var entry= chunk_read_entry(chunk_path, rec.offset, true)
    if (arg_get_opt(query, 'sync', false)) {
        return entry.payload
    }
    return Readable.from([entry.payload])
}

function update_chunk_snapshot(ctx, chunk_id) {
    var recs= index_list_records(ctx.db, chunk_id)
    var frees= index_list_free_ranges(ctx.db, chunk_id)
    chunk_write_snapshot(ctx.cache_dir, chunk_id, {
        chunk_id: chunk_id,
        updated_at: Date.now(),
        records: recs,
        free_ranges: frees
    })
}

function choose_write_slot(ctx, needed_bytes) {
    var free_slot= index_alloc_free_range(ctx.db, needed_bytes, ENTRY_HEADER_SIZE + 16)
    if (free_slot) {
        return {
            chunk_id: free_slot.chunk_id,
            offset: free_slot.offset,
            from_free_range: true
        }
    }
    var chunks= index_get_chunks(ctx.db)
    var last= chunks.length > 0 ? chunks[chunks.length - 1] : null
    if (last && (last.used_bytes + needed_bytes <= ctx.chunk_bytes || last.used_bytes === CHUNK_HEADER_SIZE)) {
        return {
            chunk_id: last.chunk_id,
            offset: last.used_bytes,
            from_free_range: false
        }
    }
    var next_id= last ? last.chunk_id + 1 : 0
    var prev_id= last ? last.chunk_id : -1
    var created= chunk_create(ctx.cache_dir, next_id, prev_id)
    if (last) {
        chunk_link_next(path.join(ctx.cache_dir, last.filename), next_id)
    }
    index_upsert_chunk(ctx.db, {
        chunk_id: next_id,
        filename: created.filename,
        used_bytes: CHUNK_HEADER_SIZE,
        capacity_bytes: ctx.chunk_bytes,
        entry_count: 0
    })
    return {
        chunk_id: next_id,
        offset: CHUNK_HEADER_SIZE,
        from_free_range: false
    }
}

function write_buffer_sync(ctx, norm_path, fid, buf, compress, version) {
    var existing= index_get_record(ctx.db, { fid: fid })
    if (existing) {
        packfile_remove(ctx, { fid: fid })
    }
    var est_len= ENTRY_HEADER_SIZE + Buffer.byteLength(fid) + Buffer.byteLength(norm_path) + buf.length
    var slot= choose_write_slot(ctx, est_len)
    var chunk_path= path.join(ctx.cache_dir, chunk_filename(slot.chunk_id))
    ctx.seq += 1

    journal_begin(ctx.cache_dir, {
        op: 'write',
        fid: fid,
        path: norm_path,
        chunk_id: slot.chunk_id,
        offset: slot.offset,
        length: est_len
    })

    var res= chunk_write_entry(chunk_path, slot.offset, {
        fid: fid,
        path: norm_path,
        payload: buf,
        compress: compress,
        version: version,
        seq: ctx.seq
    })

    index_upsert_record(ctx.db, {
        fid: fid,
        path: norm_path,
        chunk_id: slot.chunk_id,
        offset: slot.offset,
        length: res.total_bytes,
        raw_len: res.raw_len,
        flags: res.flags,
        sha256: res.sha256,
        version: version
    })

    var chunks= index_get_chunks(ctx.db)
    var cur_chunk= chunks.find((c) => c.chunk_id === slot.chunk_id)
    var new_used= slot.from_free_range
        ? cur_chunk.used_bytes
        : Math.max(cur_chunk.used_bytes, slot.offset + res.total_bytes)
    index_upsert_chunk(ctx.db, {
        chunk_id: slot.chunk_id,
        filename: chunk_filename(slot.chunk_id),
        used_bytes: new_used,
        capacity_bytes: ctx.chunk_bytes,
        entry_count: (cur_chunk ? cur_chunk.entry_count : 0) + 1
    })

    update_chunk_snapshot(ctx, slot.chunk_id)
    journal_commit(ctx.cache_dir, {
        op: 'write',
        fid: fid,
        path: norm_path,
        chunk_id: slot.chunk_id,
        offset: slot.offset,
        length: res.total_bytes
    })
    return { fid: fid, path: norm_path, chunk_id: slot.chunk_id, offset: slot.offset, length: res.total_bytes, sha256: res.sha256 }
}

async function collect_stream(stream) {
    var chunks= []
    for await (var part of stream) {
        chunks.push(Buffer.isBuffer(part) ? part : Buffer.from(part))
    }
    return Buffer.concat(chunks)
}

export function packfile_write(ctx, opts= {}) {
    invariant(ctx && ctx.opened, 'packfile_write: packfile must be open')
    invariant((ctx.mode_mask & PACKFILE_MODES.w) !== 0, 'packfile_write: write mode not enabled')
    var raw_path= arg_get_opt(opts, 'path', null)
    invariant(typeof raw_path === 'string' && raw_path.length > 0, 'packfile_write: path required')
    var norm_path= fid_normalize_path(raw_path)
    var fid= arg_get_opt(opts, 'fid', null) || fid_make({ path: norm_path })
    var compress= Boolean(arg_get_opt(opts, 'compress', ctx.compress))
    var version= arg_get_opt(opts, 'version', 1)
    var blob= arg_get_opt(opts, 'blob', null)
    invariant(blob !== null && blob !== undefined, 'packfile_write: blob required')

    if (blob instanceof Readable || (typeof blob === 'object' && typeof blob[Symbol.asyncIterator] === 'function')) {
        return collect_stream(blob).then((buf) => write_buffer_sync(ctx, norm_path, fid, buf, compress, version))
    }
    var buf= Buffer.isBuffer(blob) ? blob : Buffer.from(blob)
    return write_buffer_sync(ctx, norm_path, fid, buf, compress, version)
}

export function packfile_remove(ctx, query= {}) {
    invariant(ctx && ctx.opened, 'packfile_remove: packfile must be open')
    invariant((ctx.mode_mask & PACKFILE_MODES.w) !== 0, 'packfile_remove: write mode not enabled')
    var q= resolve_query(query)
    var rec= index_get_record(ctx.db, q)
    if (!rec) {
        return false
    }
    journal_begin(ctx.cache_dir, {
        op: 'remove',
        fid: rec.fid,
        path: rec.path,
        chunk_id: rec.chunk_id,
        offset: rec.offset,
        length: rec.length
    })

    var chunk_path= path.join(ctx.cache_dir, chunk_filename(rec.chunk_id))
    chunk_mark_deleted(chunk_path, rec.offset)
    index_delete_record(ctx.db, { fid: rec.fid })
    index_add_free_range(ctx.db, rec.chunk_id, rec.offset, rec.length)

    var chunks= index_get_chunks(ctx.db)
    var cur= chunks.find((c) => c.chunk_id === rec.chunk_id)
    if (cur) {
        index_upsert_chunk(ctx.db, {
            chunk_id: cur.chunk_id,
            filename: cur.filename,
            used_bytes: cur.used_bytes,
            capacity_bytes: cur.capacity_bytes,
            entry_count: Math.max(0, cur.entry_count - 1)
        })
    }

    update_chunk_snapshot(ctx, rec.chunk_id)
    journal_commit(ctx.cache_dir, {
        op: 'remove',
        fid: rec.fid,
        path: rec.path,
        chunk_id: rec.chunk_id,
        offset: rec.offset,
        length: rec.length
    })
    return true
}

export async function packfile_pack(ctx, ...items) {
    invariant(ctx && ctx.opened, 'packfile_pack: packfile must be open')
    var materialized= []
    for (var i= 0; i < items.length; i++) {
        var item= items[i]
        if (typeof item === 'string') {
            var buf= fs.readFileSync(item)
            materialized.push({ path: fid_normalize_path(item), blob: buf, compress: ctx.compress })
        } else if (item && typeof item === 'object') {
            var b= item.blob instanceof Readable ? await collect_stream(item.blob) : Buffer.from(item.blob)
            materialized.push({
                path: fid_normalize_path(item.path),
                fid: arg_get_opt(item, 'fid', null),
                blob: b,
                compress: Boolean(arg_get_opt(item, 'compress', ctx.compress))
            })
        }
    }
    materialized.sort((a, b) => a.blob.length - b.blob.length)
    var results= []
    for (var j= 0; j < materialized.length; j++) {
        results.push(packfile_write(ctx, materialized[j]))
    }
    return results
}

export { packfile_rebuild_index, packfile_verify }

export function packfile_cleanup(ctx) {
    invariant(ctx && ctx.opened, 'packfile_cleanup: packfile must be open')
    invariant((ctx.mode_mask & PACKFILE_MODES.w) !== 0, 'packfile_cleanup: write mode not enabled')
    return maintenance_cleanup(ctx, packfile_write)
}
