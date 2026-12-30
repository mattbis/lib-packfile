// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) Matthew & Contributors — Free Software (GNU GPLv3)

// 1p
import * as fs from 'node:fs'
import * as path from 'node:path'

// 2p
import { invariant } from '../internal/libpf_invariant.mjs'
import { arg_get_opt, arg_parse_bytes } from '../arg/libpf_arg.mjs'
import { fid_leaf_bucket, fid_make, fid_normalize_path } from '../fid/libpf_fid.mjs'
import {
    PACKFILE_DEFAULTS,
    packfile_close,
    packfile_get,
    packfile_has,
    packfile_init_ctx,
    packfile_open,
    packfile_remove,
    packfile_stat_record,
    packfile_verify,
    packfile_write,
    packfile_cleanup
} from './libpf_ops.mjs'
import { PackFile } from './libpf_PackFile.mjs'

// 3p
// (none)

function create_semaphore(limit) {
    var active= 0
    var queue= []
    return {
        async run(fn) {
            if (active >= limit) {
                await new Promise((resolve) => queue.push(resolve))
            }
            active += 1
            try {
                return await fn()
            } finally {
                active -= 1
                if (queue.length > 0) {
                    var next= queue.shift()
                    next()
                }
            }
        }
    }
}

export function managed_init_ctx(options= {}) {
    var cache_root= path.resolve(arg_get_opt(options, 'cache_root', arg_get_opt(options, 'cache_dir', 'var/packfile-managed')))
    var concurrent= arg_get_opt(options, 'concurrent', PACKFILE_DEFAULTS.concurrent)
    return {
        cache_root: cache_root,
        chunk_bytes: arg_parse_bytes(arg_get_opt(options, 'chunk_size', PACKFILE_DEFAULTS.chunks)),
        max_leaf_bytes: arg_parse_bytes(arg_get_opt(options, 'max_leaf_bytes', '64mb'), 64 * 1024 * 1024),
        max_leaf_entries: arg_get_opt(options, 'max_leaf_entries', 512),
        leaf_width: arg_get_opt(options, 'leaf_width', 2),
        compress: Boolean(arg_get_opt(options, 'compress', false)),
        mode: arg_get_opt(options, 'mode', 'rw'),
        leaves: new Map(),
        sem_r: create_semaphore(arg_get_opt(concurrent, 'r', 2)),
        sem_w: create_semaphore(arg_get_opt(concurrent, 'w', 1)),
        sem_m: create_semaphore(arg_get_opt(concurrent, 'm', 1)),
        opened: false
    }
}

function resolve_leaf_key(ctx, fid) {
    var base= fid_leaf_bucket(fid, ctx.leaf_width)
    var sub_marker= path.join(ctx.cache_root, base, '.split')
    if (fs.existsSync(sub_marker)) {
        return path.join(base, fid.slice(ctx.leaf_width, ctx.leaf_width * 2).toLowerCase())
    }
    return base
}

function get_or_open_leaf(ctx, leaf_key) {
    var existing= ctx.leaves.get(leaf_key)
    if (existing) {
        return existing
    }
    var leaf_ctx= packfile_init_ctx({
        cache_dir: path.join(ctx.cache_root, leaf_key),
        chunk_size: ctx.chunk_bytes,
        compress: ctx.compress,
        mode: ctx.mode
    })
    packfile_open(leaf_ctx)
    ctx.leaves.set(leaf_key, leaf_ctx)
    return leaf_ctx
}

function maybe_split_leaf(ctx, base_key, leaf_ctx) {
    if (base_key.includes('/') || base_key.includes('\\')) {
        return
    }
    var st= packfile_stat_record(leaf_ctx)
    if (st.record_count < ctx.max_leaf_entries && st.used_bytes < ctx.max_leaf_bytes) {
        return
    }
    var marker_path= path.join(ctx.cache_root, base_key, '.split')
    fs.writeFileSync(marker_path, String(Date.now()), 'utf8')
}

export function managed_open(ctx) {
    invariant(ctx && typeof ctx === 'object', 'managed_open: valid ctx required')
    if (ctx.opened) {
        return ctx
    }
    fs.mkdirSync(ctx.cache_root, { recursive: true })
    ctx.opened= true
    return ctx
}

export function managed_close(ctx) {
    if (!ctx || !ctx.opened) {
        return
    }
    for (var leaf of ctx.leaves.values()) {
        packfile_close(leaf)
    }
    ctx.leaves.clear()
    ctx.opened= false
}

function resolve_fid(query= {}) {
    var fid= arg_get_opt(query, 'fid', null)
    if (fid) {
        return fid
    }
    var p= arg_get_opt(query, 'path', null)
    invariant(typeof p === 'string' && p.length > 0, 'managed: path or fid required')
    return fid_make({ path: fid_normalize_path(p) })
}

export function managed_write(ctx, opts= {}) {
    invariant(ctx && ctx.opened, 'managed_write: must be open')
    return ctx.sem_w.run(() => {
        var fid= resolve_fid(opts)
        var leaf_key= resolve_leaf_key(ctx, fid)
        var leaf= get_or_open_leaf(ctx, leaf_key)
        var res= packfile_write(leaf, { ...opts, fid: fid })
        maybe_split_leaf(ctx, leaf_key, leaf)
        return res
    })
}

export function managed_get(ctx, query= {}) {
    invariant(ctx && ctx.opened, 'managed_get: must be open')
    return ctx.sem_r.run(() => {
        var fid= resolve_fid(query)
        var leaf_key= resolve_leaf_key(ctx, fid)
        var leaf= get_or_open_leaf(ctx, leaf_key)
        var res= packfile_get(leaf, { ...query, fid: fid })
        if (res === null && (leaf_key.includes('/') || leaf_key.includes('\\'))) {
            var parent_leaf= get_or_open_leaf(ctx, leaf_key.split(/[\\/]/)[0])
            return packfile_get(parent_leaf, { ...query, fid: fid })
        }
        return res
    })
}

export function managed_has(ctx, query= {}) {
    invariant(ctx && ctx.opened, 'managed_has: must be open')
    return ctx.sem_r.run(() => {
        var fid= resolve_fid(query)
        var leaf_key= resolve_leaf_key(ctx, fid)
        var leaf= get_or_open_leaf(ctx, leaf_key)
        var hit= packfile_has(leaf, { ...query, fid: fid })
        if (!hit && (leaf_key.includes('/') || leaf_key.includes('\\'))) {
            var parent_leaf= get_or_open_leaf(ctx, leaf_key.split(/[\\/]/)[0])
            return packfile_has(parent_leaf, { ...query, fid: fid })
        }
        return hit
    })
}

export function managed_remove(ctx, query= {}) {
    invariant(ctx && ctx.opened, 'managed_remove: must be open')
    return ctx.sem_w.run(() => {
        var fid= resolve_fid(query)
        var leaf_key= resolve_leaf_key(ctx, fid)
        var leaf= get_or_open_leaf(ctx, leaf_key)
        var removed= packfile_remove(leaf, { ...query, fid: fid })
        if (!removed && (leaf_key.includes('/') || leaf_key.includes('\\'))) {
            var parent_leaf= get_or_open_leaf(ctx, leaf_key.split(/[\\/]/)[0])
            return packfile_remove(parent_leaf, { ...query, fid: fid })
        }
        return removed
    })
}

export function managed_verify(ctx) {
    invariant(ctx && ctx.opened, 'managed_verify: must be open')
    return ctx.sem_m.run(() => {
        var total_checked= 0
        var all_errors= []
        for (var leaf of ctx.leaves.values()) {
            var r= packfile_verify(leaf)
            total_checked += r.checked
            for (var i= 0; i < r.errors.length; i++) {
                all_errors.push(r.errors[i])
            }
        }
        return { ok: all_errors.length === 0, checked: total_checked, errors: all_errors }
    })
}

export function managed_cleanup(ctx) {
    invariant(ctx && ctx.opened, 'managed_cleanup: must be open')
    return ctx.sem_m.run(() => {
        var reclaimed= 0
        for (var leaf of ctx.leaves.values()) {
            var r= packfile_cleanup(leaf)
            reclaimed += r.reclaimed_bytes
        }
        return { compacted: reclaimed > 0, reclaimed_bytes: reclaimed }
    })
}

export function managed_stat_record(ctx) {
    invariant(ctx && ctx.opened, 'managed_stat_record: must be open')
    var total_records= 0
    var total_used= 0
    var total_free= 0
    for (var leaf of ctx.leaves.values()) {
        var s= packfile_stat_record(leaf)
        total_records += s.record_count
        total_used += s.used_bytes
        total_free += s.free_bytes
    }
    return {
        leaf_count: ctx.leaves.size,
        record_count: total_records,
        used_bytes: total_used,
        free_bytes: total_free
    }
}

export class ManagedPackFile {
    static DEFAULTS= PackFile.DEFAULTS

    #ctx

    constructor(options= {}) {
        this.#ctx= managed_init_ctx(options)
    }

    open() {
        managed_open(this.#ctx)
        return this
    }

    close() {
        managed_close(this.#ctx)
    }

    has(query) {
        return managed_has(this.#ctx, query)
    }

    get(query) {
        return managed_get(this.#ctx, query)
    }

    write(opts) {
        return managed_write(this.#ctx, opts)
    }

    remove(query) {
        return managed_remove(this.#ctx, query)
    }

    verify() {
        return managed_verify(this.#ctx)
    }

    cleanup() {
        return managed_cleanup(this.#ctx)
    }

    stat_record() {
        return managed_stat_record(this.#ctx)
    }
}
