# Trial: Synapse's MCP server in Blood

An experiment from 2026-12-31 to help decide whether to move the server to [Blood](https://github.com/anomalyco/blood). It isn't shipped, nothing uses it, and it isn't meant for main.

## What it does

It has 7 of the 17 tools: `create_mindmap`, `add_node`, `update_plan_status`, `log_file_touch`, `get_mindmap`, `list_mindmaps` and `delete_mindmap`. It reads and writes the same JSON files as the Node server, with the same lock, so both can work on one mindmap at once. It lists all 17 tools, so that starting it costs what it would with all of them, and answers the other 10 with an error.

Not ported: the other 10 tools, the prompt, the file watcher, and cleaning up on signals. The replies to invalid input are worded differently, and `create_mindmap` doesn't record nested worktrees.

`watch-probe/` is a separate small program that only shows what Blood's `watch` library costs.

## Results

Synapse 1.7.0 (main at 347e9a4) on Node 22.24 against Blood 0.0.28, on a 4-core Linux x86-64 cloud machine. Medians. Not measured on a Mac.

| | Node | Blood |
|---|---|---|
| Start until `initialize` is answered | 139 ms | 2.7 ms |
| `log_file_touch`, mindmap growing to 200 files | 2.9 ms | 0.9 ms |
| Memory after start (resident) | 66 MB | 3.2 MB |
| Memory after 201 calls (resident) | 113 MB | 3.7 MB |
| 8 idle servers together (shared memory counted once) | 262 MB | 5 MB |

Agents start the server with `npx`, and npm stays running next to it. Both packed as local npm packages and started that way, from npm's cache:

| Through `npx` | Node | Blood |
|---|---|---|
| Start until `initialize` is answered | 661 ms | 396 ms |
| Memory of everything started (shared memory counted once) | 111 MB | 63 MB, of which the server is 2 MB |

- **npm route:** one package per platform plus a small main package works, tried with Linux only. The main package's launcher replaces itself with the binary through `process.execve`. Without that, which Node 20 doesn't have, a second Node process stays and the total is 75 MB.
- **Cheaper step in Node:** bundling today's server into one file with esbuild took the start without npx from 135 to 94 ms, and to 79 ms with Node's compile cache. Memory went from 48 to 49 and 43 MB.
- **Watching files:** `watch-probe` used 2.6 MB for a folder of 1,188 directories, or 2.4 MB following `.gitignore`. The Node server grew from 66 to 98 MB on the same folder.
- **Same answers:** `compare.mjs` runs 143 steps on both; all agree, including the stored files. For 7 kinds of invalid input it only checks that both refuse. Two servers of each kind then made 200 changes to one mindmap at once, and none was lost.
- **Binary:** 1.35 MB, 0.67 MB compressed. Built on Ubuntu 24.04 it needs glibc 2.34 or newer. Building for macOS or Linux arm64 from here failed for want of a linker and system files, so each platform needs its own CI machine or more setup.

## Run it

```sh
blood check && blood test
blood build -o /tmp/synapse-blood
export NODE_SERVER="node ../../dist/index.js" BLOOD_SERVER=/tmp/synapse-blood   # after `bun run build` in the repository
node compare.mjs
node bench.mjs   # Linux only: reads /proc
```

`catalog.blood` holds what the Node server 1.7.0 answers to `initialize` and `tools/list`.
