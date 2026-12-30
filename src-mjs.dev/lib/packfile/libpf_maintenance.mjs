// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) Matthew & Contributors — Free Software (GNU GPLv3)

// 1p
import * as fs from 'node:fs'
import * as path from 'node:path'

// 2p
import { invariant } from '../internal/libpf_invariant.mjs'
import {
    CHUNK_ENTRY_FLAGS,
    CHUNK_HEADER_SIZE,
    chunk_create,
    chunk_filename,
    chunk_read_entry,
    chunk_read_header,
    chunk_scan_entries
} from './libpf_chunk.mjs'
import {
    index_add_free_range,
    index_clear_all,
    index_list_records,
    index_stat,
    index_upsert_chunk,
    index_upsert_record
} from './libpf_index.mjs'
import {
    journal_clear_pending,
    journal_truncate_log
} from './libpf_journal.mjs'

// 3p
// (none)

export function packfile_verify(ctx) {
    invariant(ctx && ctx.opened, 'packfile_verify: packfile must be open')
    var errors= []
    var checked= 0
    var recs= index_list_records(ctx.db)
    for (var i= 0; i < recs.length; i++) {
        var rec= recs[i]
        var chunk_path= path.join(ctx.cache_dir, chunk_filename(rec.chunk_id))
        if (!fs.existsSync(chunk_path)) {
            errors.push('missing chunk: ' + chunk_filename(rec.chunk_id))
            continue
        }
        try {
            chunk_read_header(chunk_path)
            chunk_read_entry(chunk_path, rec.offset, true)
            checked += 1
        } catch (err) {
            errors.push(rec.path + ': ' + err.message)
        }
    }
    return { ok: errors.length === 0, checked: checked, errors: errors }
}

export function packfile_rebuild_index(ctx) {
    invariant(ctx && ctx.opened, 'packfile_rebuild_index: packfile must be open')
    index_clear_all(ctx.db)
    var files= fs.readdirSync(ctx.cache_dir).filter((f) => /^chunk_\d+\.pf$/.test(f)).sort()
    var rebuilt= 0
    for (var i= 0; i < files.length; i++) {
        var fpath= path.join(ctx.cache_dir, files[i])
        var hdr= chunk_read_header(fpath)
        var entries= chunk_scan_entries(fpath)
        var active_count= 0
        var end_pos= CHUNK_HEADER_SIZE
        for (var j= 0; j < entries.length; j++) {
            var e= entries[j]
            end_pos= Math.max(end_pos, e.offset + e.total_bytes)
            if (e.flags & CHUNK_ENTRY_FLAGS.active) {
                index_upsert_record(ctx.db, {
                    fid: e.fid,
                    path: e.path,
                    chunk_id: hdr.chunk_id,
                    offset: e.offset,
                    length: e.total_bytes,
                    raw_len: e.raw_len,
                    flags: e.flags,
                    sha256: e.sha256,
                    version: e.version,
                    created_at: e.created_at
                })
                active_count += 1
                rebuilt += 1
            } else {
                index_add_free_range(ctx.db, hdr.chunk_id, e.offset, e.total_bytes)
            }
        }
        index_upsert_chunk(ctx.db, {
            chunk_id: hdr.chunk_id,
            filename: files[i],
            used_bytes: end_pos,
            capacity_bytes: ctx.chunk_bytes,
            entry_count: active_count
        })
    }
    return { rebuilt_records: rebuilt, chunk_count: files.length }
}

export function packfile_cleanup(ctx, write_fn) {
    invariant(ctx && ctx.opened, 'packfile_cleanup: packfile must be open')
    var st= index_stat(ctx.db)
    if (st.free_range_count === 0) {
        journal_clear_pending(ctx.cache_dir)
        journal_truncate_log(ctx.cache_dir)
        return { compacted: false, reclaimed_bytes: 0 }
    }
    var recs= index_list_records(ctx.db)
    var payloads= []
    for (var i= 0; i < recs.length; i++) {
        var rec= recs[i]
        var entry= chunk_read_entry(path.join(ctx.cache_dir, chunk_filename(rec.chunk_id)), rec.offset, true)
        payloads.push({
            path: rec.path,
            fid: rec.fid,
            blob: entry.payload,
            compress: Boolean(rec.flags & CHUNK_ENTRY_FLAGS.compressed),
            version: rec.version
        })
    }
    var old_files= fs.readdirSync(ctx.cache_dir).filter((f) => /^chunk_\d+\.(pf|idx\.json)$/.test(f))
    for (var j= 0; j < old_files.length; j++) {
        fs.unlinkSync(path.join(ctx.cache_dir, old_files[j]))
    }
    index_clear_all(ctx.db)
    var c0= chunk_create(ctx.cache_dir, 0, -1)
    index_upsert_chunk(ctx.db, {
        chunk_id: 0,
        filename: c0.filename,
        used_bytes: c0.used_bytes,
        capacity_bytes: ctx.chunk_bytes,
        entry_count: 0
    })
    for (var k= 0; k < payloads.length; k++) {
        write_fn(ctx, payloads[k])
    }
    journal_clear_pending(ctx.cache_dir)
    journal_truncate_log(ctx.cache_dir)
    return { compacted: true, reclaimed_bytes: st.free_bytes }
}
