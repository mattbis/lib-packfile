// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) Matthew & Contributors — Free Software (GNU GPLv3)

// 1p
import { DatabaseSync } from 'node:sqlite'

// 2p
import { invariant } from '../internal/libpf_invariant.mjs'
import { arg_get_opt } from '../arg/libpf_arg.mjs'

// 3p
// (none)

const SCHEMA_SQL= `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS chunks (
    chunk_id INTEGER PRIMARY KEY,
    filename TEXT NOT NULL,
    used_bytes INTEGER NOT NULL,
    capacity_bytes INTEGER NOT NULL,
    entry_count INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS records (
    fid TEXT PRIMARY KEY,
    path TEXT UNIQUE NOT NULL,
    chunk_id INTEGER NOT NULL,
    offset INTEGER NOT NULL,
    length INTEGER NOT NULL,
    raw_len INTEGER NOT NULL,
    flags INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_records_chunk ON records(chunk_id);

CREATE TABLE IF NOT EXISTS free_ranges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chunk_id INTEGER NOT NULL,
    offset INTEGER NOT NULL,
    length INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_free_chunk_len ON free_ranges(chunk_id, length);
`

export function index_open(db_path) {
    invariant(typeof db_path === 'string' && db_path.length > 0, 'index_open: db_path required')
    var db= new DatabaseSync(db_path)
    db.exec(SCHEMA_SQL)
    return db
}

export function index_close(db) {
    if (db) {
        db.close()
    }
}

export function index_upsert_chunk(db, info) {
    var stmt= db.prepare(`
        INSERT INTO chunks (chunk_id, filename, used_bytes, capacity_bytes, entry_count, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(chunk_id) DO UPDATE SET
            filename = excluded.filename,
            used_bytes = excluded.used_bytes,
            capacity_bytes = excluded.capacity_bytes,
            entry_count = excluded.entry_count,
            updated_at = excluded.updated_at
    `)
    stmt.run(info.chunk_id, info.filename, info.used_bytes, info.capacity_bytes, info.entry_count || 0, Date.now())
}

export function index_get_chunks(db) {
    return db.prepare('SELECT * FROM chunks ORDER BY chunk_id ASC').all()
}

export function index_upsert_record(db, rec) {
    var now= Date.now()
    var stmt= db.prepare(`
        INSERT INTO records (fid, path, chunk_id, offset, length, raw_len, flags, sha256, version, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(fid) DO UPDATE SET
            path = excluded.path,
            chunk_id = excluded.chunk_id,
            offset = excluded.offset,
            length = excluded.length,
            raw_len = excluded.raw_len,
            flags = excluded.flags,
            sha256 = excluded.sha256,
            version = excluded.version,
            updated_at = excluded.updated_at
    `)
    stmt.run(
        rec.fid,
        rec.path,
        rec.chunk_id,
        rec.offset,
        rec.length,
        rec.raw_len,
        rec.flags,
        rec.sha256,
        rec.version || 1,
        rec.created_at || now,
        now
    )
}

export function index_get_record(db, query= {}) {
    var fid= arg_get_opt(query, 'fid', null)
    var rec_path= arg_get_opt(query, 'path', null)
    if (fid) {
        return db.prepare('SELECT * FROM records WHERE fid = ?').get(fid) || null
    }
    if (rec_path) {
        return db.prepare('SELECT * FROM records WHERE path = ?').get(rec_path) || null
    }
    return null
}

export function index_delete_record(db, query= {}) {
    var existing= index_get_record(db, query)
    if (!existing) {
        return null
    }
    db.prepare('DELETE FROM records WHERE fid = ?').run(existing.fid)
    return existing
}

export function index_list_records(db, chunk_id= null) {
    if (chunk_id !== null && chunk_id !== undefined) {
        return db.prepare('SELECT * FROM records WHERE chunk_id = ? ORDER BY offset ASC').all(chunk_id)
    }
    return db.prepare('SELECT * FROM records ORDER BY path ASC').all()
}

export function index_add_free_range(db, chunk_id, offset, length) {
    if (length <= 0) {
        return
    }
    var ranges= db.prepare('SELECT * FROM free_ranges WHERE chunk_id = ? ORDER BY offset ASC').all(chunk_id)
    var start= offset
    var end= offset + length
    var to_delete= []

    for (var i= 0; i < ranges.length; i++) {
        var r= ranges[i]
        var r_end= r.offset + r.length
        if (r_end === start) {
            start= r.offset
            to_delete.push(r.id)
        } else if (r.offset === end) {
            end= r_end
            to_delete.push(r.id)
        }
    }
    for (var j= 0; j < to_delete.length; j++) {
        db.prepare('DELETE FROM free_ranges WHERE id = ?').run(to_delete[j])
    }
    db.prepare('INSERT INTO free_ranges (chunk_id, offset, length) VALUES (?, ?, ?)').run(chunk_id, start, end - start)
}

export function index_alloc_free_range(db, needed_bytes, min_split_tail= 96) {
    var hit= db.prepare('SELECT * FROM free_ranges WHERE length >= ? ORDER BY length ASC, offset ASC LIMIT 1').get(needed_bytes)
    if (!hit) {
        return null
    }
    db.prepare('DELETE FROM free_ranges WHERE id = ?').run(hit.id)
    var rem= hit.length - needed_bytes
    if (rem >= min_split_tail) {
        db.prepare('INSERT INTO free_ranges (chunk_id, offset, length) VALUES (?, ?, ?)').run(
            hit.chunk_id,
            hit.offset + needed_bytes,
            rem
        )
        return { chunk_id: hit.chunk_id, offset: hit.offset, allocated_len: needed_bytes }
    }
    return { chunk_id: hit.chunk_id, offset: hit.offset, allocated_len: hit.length }
}

export function index_list_free_ranges(db, chunk_id= null) {
    if (chunk_id !== null && chunk_id !== undefined) {
        return db.prepare('SELECT * FROM free_ranges WHERE chunk_id = ? ORDER BY offset ASC').all(chunk_id)
    }
    return db.prepare('SELECT * FROM free_ranges ORDER BY chunk_id ASC, offset ASC').all()
}

export function index_stat(db) {
    var rec= db.prepare('SELECT COUNT(*) AS cnt, COALESCE(SUM(length), 0) AS bytes, COALESCE(SUM(raw_len), 0) AS raw_bytes FROM records').get()
    var chk= db.prepare('SELECT COUNT(*) AS cnt, COALESCE(SUM(used_bytes), 0) AS used_bytes FROM chunks').get()
    var fr= db.prepare('SELECT COUNT(*) AS cnt, COALESCE(SUM(length), 0) AS free_bytes FROM free_ranges').get()
    return {
        record_count: rec.cnt,
        record_bytes: rec.bytes,
        raw_bytes: rec.raw_bytes,
        chunk_count: chk.cnt,
        used_bytes: chk.used_bytes,
        free_range_count: fr.cnt,
        free_bytes: fr.free_bytes
    }
}

export function index_clear_all(db) {
    db.exec('DELETE FROM records; DELETE FROM free_ranges; DELETE FROM chunks;')
}
