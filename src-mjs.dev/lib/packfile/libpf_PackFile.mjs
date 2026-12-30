// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) Matthew & Contributors — Free Software (GNU GPLv3)

// 1p
// (none)

// 2p
import { fid_make } from '../fid/libpf_fid.mjs'
import {
    PACKFILE_DEFAULTS,
    PACKFILE_META,
    PACKFILE_MODES,
    packfile_cleanup,
    packfile_close,
    packfile_get,
    packfile_has,
    packfile_init_ctx,
    packfile_list,
    packfile_mode,
    packfile_open,
    packfile_pack,
    packfile_rebuild_index,
    packfile_remove,
    packfile_stat_record,
    packfile_verify,
    packfile_write
} from './libpf_ops.mjs'

// 3p
// (none)

export class PackFile {
    static NAME_LONG= PACKFILE_META.name_long
    static NAME_SHORT= PACKFILE_META.name_short
    static VER_MAJ= PACKFILE_META.ver_maj
    static VER_MIN= PACKFILE_META.ver_min
    static VER_PATCH= PACKFILE_META.ver_patch
    static VERSION= PACKFILE_META.version
    static NAME_QUAL= PACKFILE_META.name_qual
    static MODES= PACKFILE_MODES
    static DEFAULTS= PACKFILE_DEFAULTS

    #ctx

    constructor(options= {}) {
        this.#ctx= packfile_init_ctx(options)
    }

    static fid(input= {}) {
        return fid_make(input)
    }

    open() {
        packfile_open(this.#ctx)
        return this
    }

    close() {
        packfile_close(this.#ctx)
    }

    mode(mode_mask) {
        return packfile_mode(this.#ctx, mode_mask)
    }

    has(query) {
        return packfile_has(this.#ctx, query)
    }

    stat_record(query) {
        return packfile_stat_record(this.#ctx, query)
    }

    list() {
        return packfile_list(this.#ctx)
    }

    get(query) {
        return packfile_get(this.#ctx, query)
    }

    write(opts) {
        return packfile_write(this.#ctx, opts)
    }

    remove(query) {
        return packfile_remove(this.#ctx, query)
    }

    pack(...items) {
        return packfile_pack(this.#ctx, ...items)
    }

    verify() {
        return packfile_verify(this.#ctx)
    }

    rebuild_index() {
        return packfile_rebuild_index(this.#ctx)
    }

    cleanup() {
        return packfile_cleanup(this.#ctx)
    }
}
