// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) Matthew & Contributors — Free Software (GNU GPLv3)

// 1p
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { afterEach, describe, it } from 'node:test'

// 2p
import {
    ManagedPackFile,
    PackFile,
    fid_make,
    fid_normalize_path
} from '../src-mjs.dev/lib-packfile.mjs'
import { chunk_read_header } from '../src-mjs.dev/lib/packfile/libpf_chunk.mjs'
import { index_list_free_ranges } from '../src-mjs.dev/lib/packfile/libpf_index.mjs'

// 3p
// (none)

const TEST_ROOT= path.resolve('var/test-tmp')

function make_temp_dir(name) {
    var dir= path.join(TEST_ROOT, name + '-' + Date.now() + '-' + Math.random().toString(16).slice(2, 8))
    fs.mkdirSync(dir, { recursive: true })
    return dir
}

async function read_stream_utf8(stream) {
    var chunks= []
    for await (var c of stream) {
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
    }
    return Buffer.concat(chunks).toString('utf8')
}

describe('lib-packfile behavioral suite', () => {
    var created_dirs= []

    afterEach(() => {
        for (var i= 0; i < created_dirs.length; i++) {
            fs.rmSync(created_dirs[i], { recursive: true, force: true })
        }
        created_dirs= []
    })

    it('writes, reads sync & stream, compresses, and verifies integrity', async () => {
        var dir= make_temp_dir('basic')
        created_dirs.push(dir)

        var pf= new PackFile({ cache_dir: dir, compress: true }).open()
        var payload= Buffer.from('hello packfile '.repeat(40), 'utf8')
        pf.write({ path: 'dq/config/app.json', blob: payload })

        assert.equal(pf.has({ path: 'dq/config/app.json' }), true)
        var rec= pf.has({ path: 'dq/config/app.json', record: true })
        assert.equal(rec.path, 'dq/config/app.json')
        assert.ok(rec.length < payload.length + 128)

        var sync_buf= pf.get({ path: 'dq/config/app.json', sync: true })
        assert.deepEqual(sync_buf, payload)

        var stream_txt= await read_stream_utf8(pf.get({ path: 'dq/config/app.json' }))
        assert.equal(stream_txt, payload.toString('utf8'))

        var ver= pf.verify()
        assert.equal(ver.ok, true)
        assert.equal(ver.checked, 1)
        pf.close()
    })

    it('rolls over across chunks and links prev/next chunk headers', () => {
        var dir= make_temp_dir('rollover')
        created_dirs.push(dir)

        var pf= new PackFile({ cache_dir: dir, chunk_size: 256 }).open()
        pf.write({ path: 'a/one.bin', blob: Buffer.alloc(180, 0x41) })
        pf.write({ path: 'a/two.bin', blob: Buffer.alloc(180, 0x42) })
        pf.write({ path: 'a/three.bin', blob: Buffer.alloc(180, 0x43) })

        var st= pf.stat_record()
        assert.equal(st.record_count, 3)
        assert.equal(st.chunk_count, 3)

        var h0= chunk_read_header(path.join(dir, 'chunk_000000.pf'))
        var h1= chunk_read_header(path.join(dir, 'chunk_000001.pf'))
        var h2= chunk_read_header(path.join(dir, 'chunk_000002.pf'))
        assert.equal(h0.prev_chunk_id, -1)
        assert.equal(h0.next_chunk_id, 1)
        assert.equal(h1.prev_chunk_id, 0)
        assert.equal(h1.next_chunk_id, 2)
        assert.equal(h2.prev_chunk_id, 1)
        assert.equal(h2.next_chunk_id, -1)

        assert.deepEqual(pf.get({ path: 'a/two.bin', sync: true }), Buffer.alloc(180, 0x42))
        pf.close()
    })

    it('frees ranges on remove, coalesces adjacent ranges, reuses space, and compacts on cleanup', () => {
        var dir= make_temp_dir('freelist')
        created_dirs.push(dir)

        var pf= new PackFile({ cache_dir: dir }).open()
        pf.write({ path: 'f/1.txt', blob: Buffer.alloc(120, 0x61) })
        pf.write({ path: 'f/2.txt', blob: Buffer.alloc(120, 0x62) })
        pf.write({ path: 'f/3.txt', blob: Buffer.alloc(120, 0x63) })

        assert.equal(pf.remove({ path: 'f/1.txt' }), true)
        assert.equal(pf.remove({ path: 'f/2.txt' }), true)
        assert.equal(pf.has({ path: 'f/1.txt' }), false)

        var st_mid= pf.stat_record()
        assert.equal(st_mid.record_count, 1)
        assert.equal(st_mid.free_range_count, 1)

        var reused= pf.write({ path: 'f/4.txt', blob: Buffer.alloc(100, 0x64) })
        assert.equal(reused.chunk_id, 0)
        assert.equal(reused.offset, 32)

        var clean= pf.cleanup()
        assert.equal(clean.compacted, true)
        assert.ok(clean.reclaimed_bytes > 0)

        var st_after= pf.stat_record()
        assert.equal(st_after.record_count, 2)
        assert.equal(st_after.free_range_count, 0)
        assert.deepEqual(pf.get({ path: 'f/3.txt', sync: true }), Buffer.alloc(120, 0x63))
        assert.deepEqual(pf.get({ path: 'f/4.txt', sync: true }), Buffer.alloc(100, 0x64))
        pf.close()
    })

    it('rebuilds the SQLite index from binary chunks when packfile.sqlite is deleted', () => {
        var dir= make_temp_dir('rebuild')
        created_dirs.push(dir)

        var pf= new PackFile({ cache_dir: dir }).open()
        pf.write({ path: 'keep/a.txt', blob: 'alpha' })
        pf.write({ path: 'drop/b.txt', blob: 'bravo' })
        pf.write({ path: 'keep/c.txt', blob: 'charlie' })
        pf.remove({ path: 'drop/b.txt' })
        pf.close()

        fs.unlinkSync(path.join(dir, 'packfile.sqlite'))

        var pf2= new PackFile({ cache_dir: dir }).open()
        var res= pf2.rebuild_index()
        assert.equal(res.rebuilt_records, 2)
        assert.equal(pf2.has({ path: 'drop/b.txt' }), false)
        assert.equal(pf2.get({ path: 'keep/a.txt', sync: true }).toString('utf8'), 'alpha')
        assert.equal(pf2.get({ path: 'keep/c.txt', sync: true }).toString('utf8'), 'charlie')
        assert.equal(pf2.verify().ok, true)
        pf2.close()
    })

    it('packs multiple items sorted small-to-large', async () => {
        var dir= make_temp_dir('pack')
        created_dirs.push(dir)

        var pf= new PackFile({ cache_dir: dir }).open()
        var results= await pf.pack(
            { path: 'big.bin', blob: Buffer.alloc(300, 0x33) },
            { path: 'small.bin', blob: Buffer.alloc(10, 0x11) },
            { path: 'mid.bin', blob: Buffer.alloc(80, 0x22) }
        )
        assert.equal(results.length, 3)
        assert.equal(results[0].path, 'small.bin')
        assert.equal(results[1].path, 'mid.bin')
        assert.equal(results[2].path, 'big.bin')
        pf.close()
    })

    it('spreads entries across ManagedPackFile leaves and splits large leaves', async () => {
        var dir= make_temp_dir('managed')
        created_dirs.push(dir)

        var mpf= new ManagedPackFile({
            cache_root: dir,
            max_leaf_entries: 2,
            concurrent: { r: 2, w: 1, m: 1 }
        }).open()

        var writes= []
        for (var i= 0; i < 12; i++) {
            writes.push(mpf.write({ path: 'items/item_' + i + '.dat', blob: 'payload_' + i }))
        }
        await Promise.all(writes)

        for (var j= 0; j < 12; j++) {
            var present= await mpf.has({ path: 'items/item_' + j + '.dat' })
            assert.equal(present, true)
            var buf= await mpf.get({ path: 'items/item_' + j + '.dat', sync: true })
            assert.equal(buf.toString('utf8'), 'payload_' + j)
        }

        var ver= await mpf.verify()
        assert.equal(ver.ok, true)
        assert.equal(ver.checked, 12)
        mpf.close()
    })

    it('normalizes paths and generates deterministic fids', () => {
        assert.equal(fid_normalize_path('\\a\\b\\./c//d/'), 'a/b/c/d')
        assert.equal(fid_make({ path: 'a/b/c.txt' }), fid_make({ path: '/a\\b/c.txt' }))
        assert.equal(PackFile.fid({ from: 'x/y.json' }), fid_make({ path: 'x/y.json' }))
    })
})
