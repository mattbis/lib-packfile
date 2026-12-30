// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) Matthew & Contributors — Free Software (GNU GPLv3)

// 1p
import * as fs from 'node:fs'
import * as path from 'node:path'

// 2p
// (none)

// 3p
// (none)

export const JOURNAL_FILES= Object.freeze({
    op_log: 'op_log.jsonl',
    pending: 'op_log.pending'
})

/**
 * Records an in-flight operation intent to op_log.pending atomically.
 */
export function journal_begin(cache_dir, op_entry) {
    var pending_path= path.join(cache_dir, JOURNAL_FILES.pending)
    var tmp_path= pending_path + '.tmp'
    var payload= JSON.stringify({
        ts: Date.now(),
        op: op_entry.op,
        fid: op_entry.fid || null,
        path: op_entry.path || null,
        chunk_id: op_entry.chunk_id ?? null,
        offset: op_entry.offset ?? null,
        length: op_entry.length ?? null
    })
    fs.writeFileSync(tmp_path, payload, 'utf8')
    fs.renameSync(tmp_path, pending_path)
}

/**
 * Appends a committed operation to op_log.jsonl and clears op_log.pending.
 */
export function journal_commit(cache_dir, op_entry) {
    var log_path= path.join(cache_dir, JOURNAL_FILES.op_log)
    var line= JSON.stringify({
        ts: Date.now(),
        op: op_entry.op,
        fid: op_entry.fid || null,
        path: op_entry.path || null,
        chunk_id: op_entry.chunk_id ?? null,
        offset: op_entry.offset ?? null,
        length: op_entry.length ?? null
    }) + '\n'
    fs.appendFileSync(log_path, line, 'utf8')
    journal_clear_pending(cache_dir)
}

/**
 * Reads an incomplete pending journal entry if one exists.
 */
export function journal_read_pending(cache_dir) {
    var pending_path= path.join(cache_dir, JOURNAL_FILES.pending)
    if (!fs.existsSync(pending_path)) {
        return null
    }
    var raw= fs.readFileSync(pending_path, 'utf8').trim()
    if (!raw) {
        return null
    }
    return JSON.parse(raw)
}

/**
 * Removes op_log.pending if present.
 */
export function journal_clear_pending(cache_dir) {
    var pending_path= path.join(cache_dir, JOURNAL_FILES.pending)
    if (fs.existsSync(pending_path)) {
        fs.unlinkSync(pending_path)
    }
}

/**
 * Reads all committed operations from op_log.jsonl.
 */
export function journal_read_log(cache_dir) {
    var log_path= path.join(cache_dir, JOURNAL_FILES.op_log)
    if (!fs.existsSync(log_path)) {
        return []
    }
    var lines= fs.readFileSync(log_path, 'utf8').split('\n')
    var out= []
    for (var i= 0; i < lines.length; i++) {
        var line= lines[i].trim()
        if (line.length > 0) {
            out.push(JSON.parse(line))
        }
    }
    return out
}

/**
 * Truncates op_log.jsonl after cleanup/compaction.
 */
export function journal_truncate_log(cache_dir) {
    var log_path= path.join(cache_dir, JOURNAL_FILES.op_log)
    if (fs.existsSync(log_path)) {
        fs.writeFileSync(log_path, '', 'utf8')
    }
}
