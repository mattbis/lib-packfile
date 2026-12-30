# `lib-packfile`

#### license: GNU General Public License Version 3 ([`LICENSE`](LICENSE) — Free Software)
#### agent rules: [`AGENTS.md`](AGENTS.md)

`lib-packfile` (`libpf_`) is a zero-dependency MJS library for reading and writing to a chunked binary Virtual File System (VFS) using a bounded number of host files. Built for `dq` and sibling `mattbis` projects, it follows [`lib-agent`](../lib-agent/AGENTS.md) conventions.

## Features

- **Chunked Binary Storage (`libpf_chunk.mjs`)**: Stores entries in size-bounded binary chunk files (`chunk_<id>.pf`) with binary headers, SHA-256 integrity digests, optional zlib compression, and free-range reuse with coalescing.
- **SQLite Metadata Index (`libpf_index.mjs`)**: Uses Node's built-in `node:sqlite` (`DatabaseSync` in WAL mode) for fast `fid` and `path` lookups, free-range allocation, and chunk accounting.
- **Crash-Safe Journal (`libpf_journal.mjs`)**: Records write/remove intent to `.pending` and `op_log` before mutating chunks, with automatic index rebuild from chunk binary records (`rebuild_index()`).
- **Path Spreading & Concurrency (`libpf_managed.mjs`)**: `ManagedPackFile` shards entries across path-hashed leaf directories, splits leaves when thresholds are exceeded, and enforces configurable `r`/`w`/`m` concurrency limits.
- **Dual API**: Stateless `packfile_*` / `managed_*` primitives alongside thin `PackFile` and `ManagedPackFile` classes.

## Usage

```javascript
import { PackFile, ManagedPackFile } from 'lib-packfile'

var pf= new PackFile({ cache_dir: './var/cache/demo', mode: 'rw' })
pf.open()
pf.write({ path: 'config/app.json', blob: Buffer.from('{"ok":true}') })
var data= pf.get({ path: 'config/app.json', sync: true })
pf.close()
```

## Testing

```sh
npm test
```
