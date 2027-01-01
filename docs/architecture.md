# Architecture Overview

Synapse splits live agent observability into **independent processes** that communicate strictly through files on disk. A coding agent launches the stdio MCP server (`synapse-mindmap mcp`), the user runs the local HTTP + SSE viewer (`synapse-mindmap viewer`), and both share only `SYNAPSE_DATA_DIR` (default `~/.synapse/data`).

![Synapse process and module topology showing the MCP server process, shared SYNAPSE_DATA_DIR files, the HTTP and SSE viewer server, the framework-free browser bundle, and the shared src/model contract.](diagrams/system-topology.excalidraw)

## Design philosophy

- **No database, no daemon.** Each mindmap is a validated JSON document (`<mindmapId>.json`). MCP servers and the viewer can start, crash, upgrade, or restart in any order without coordinating over sockets or IPC.
- **Process boundaries enforce safety.** `src/cli.ts` dispatches `init`, `viewer`, and `mcp`. The MCP server writes logs only to `stderr` so `stdout` stays clean JSON-RPC; the viewer binds strictly to `127.0.0.1` and validates `Host` and `Origin` headers.
- **Single source of truth for the data model.** `src/model/schema.ts` defines every persisted type with Zod and checks structural tree invariants (`checkTree`). Both the MCP tools and the viewer HTTP server parse untrusted input at their boundaries.
- **Zero-framework, pure-core viewer.** Browser code under `viewer/` compiles with `esbuild` to a single ESM bundle (`dist/web/app.js`). Layouts, curved link routing, FLIP animations, conflict detection, timeline math, and answer-box state machines are pure functions unit-tested in `bun:test` without a DOM.
- **Forward-compatible across versions.** Because `npx` may run an older server alongside a newer viewer, every stored Zod object uses `z.looseObject` (`stored(...)`) so unknown fields survive round-trips, and `savedBy` prevents older versions from deleting unreadable newer sessions.

> [!NOTE]
> An experimental MCP server written in [Blood](https://github.com/anomalyco/blood) (`blood/`) shares the exact same `SYNAPSE_DATA_DIR` contract, tool catalog (`blood/catalog.blood`), and `.questions` protocol. The viewer detects sessions last written by it via `server: "blood"` and draws their cells with drops.

## Deep dives

::: cards

- [MCP Server & Tools](architecture-mcp.md) Stdio transport lifecycle, Zod validation in `defineTool`, compact `Ack` replies, `map_architecture` resolution, and the `wait_for_answer` polling loop.
- [Live Viewer & Sync](architecture-viewer.md) HTTP + SSE server (`80ms` debounce, `1s` question check), framework-free state management, neuron and card-tree layouts, FLIP motion, and `data-keep` DOM preservation.
- [Persistence & Git Sync](architecture-persistence.md) Mindmap schema invariants, `O_EXCL` PID locking with `.break` recovery, summary caching, 100-entry activity eviction, workspace watcher filters, and cross-session overlap paths.

:::

## Shared model contract

The `src/model/` directory is deliberately split between **Node-only schema validation** and **browser-safe runtime helpers** so the viewer bundle never pulls in `zod`.

| Module | Runtime deps | Purpose |
|---|---|---|
| `src/model/schema.ts` | `zod`, `nanoid`, `kinds.ts` | Branded IDs (`MindmapId`, `NodeId`, `LinkId`, `QuestionId`, `Timestamp`), discriminated unions (`FileTouch`, `MindmapNode`, `CodeChange`), `stored()` helper, `checkTree()` invariants |
| `src/model/kinds.ts` | none (`import type` only) | Single `as const` source for `TASK_TYPES`, `ANNOTATION_TYPES`, `CONCEPT_TYPES`, `TASK_STATUSES`, `FILE_ACTIONS`, `CHANGE_KINDS`, `LINK_STYLES`, type guards, `assertNever` |
| `src/model/file-stats.ts` | none (`import type` only) | `mergeChanges`, `combineTouches`, `aggregateFiles`, `isAutoDetected`, and `isFileEvent` |
| `src/model/changed-paths.ts` | `file-stats.ts` | Workspace-relative normalization, `checkoutOf`, `placeOf`, `worktreeRoots`, `COMPARED_WITHIN_MS` (`24h`), `MAX_CHANGED_PATHS_TEXT` (`8000`) |
| `src/model/handoff.ts` | `kinds.ts`, `file-stats.ts`, `changed-paths.ts` | `handoffOf()` and `handoffCounts()` — builds finished-session review views from `doc.handoff` or falls back to map risks, decisions, and top 3 changed files |
| `src/model/file-touch.ts` | `file-stats.ts`, `board-steps.ts`, `kinds.ts`, `node.ts`, `schema.ts` | `upsertFileTouches` (indexed for large batches), `collectsWorkspaceChanges`, `fileTouchTarget`, `recordedPaths` |
| `src/model/node.ts` | `kinds.ts`, `schema.ts` | `createChild`, `attachChild`, `reparent`, `retype` |
| `src/model/board-steps.ts` | `kinds.ts`, `schema.ts` | `tasksInOrder`, `latestWithStatus`, `boardSteps`, `isFinished` |
| `src/model/printable-path.ts` | none | Escapes control characters, line separators, and bidi marks before file paths enter text output |

> [!IMPORTANT]
> `viewer/` imports types from `src/model/schema.ts` using `import type` only (`verbatimModuleSyntax` is enabled in both `tsconfig.json` and `viewer/tsconfig.json`). Importing a runtime value from `schema.ts` would bundle Zod into `dist/web/app.js`. That is why `viewer/layout.ts` declares `export const ROOT = "root" as NodeId`.

## Module map

<div class="filterable" data-label="Filter modules">

| Path | Layer | Role |
|---|---|---|
| `src/cli.ts` | Entry | Parses `init`, `viewer`, `mcp`, `--version`, `--help`; falls back to MCP when `stdin` is piped |
| `src/index.ts` | MCP server | Creates `McpServer`, registers 17 tools and `track-coding-plan` prompt, connects `StdioServerTransport`, handles graceful shutdown |
| `src/tools.ts` | MCP server | `defineTool()` wrapper, Zod input schemas, `updateMindmap()` lock+watch helper, all 17 tool handlers |
| `src/questions.ts` | MCP + Viewer | Shared `<id>.questions` protocol: `waitForAnswer`, `sendAnswer`, `questionViews`, client wait windows, `GRACE_MS` |
| `src/store.ts` | Persistence | `SYNAPSE_DATA_DIR` layout, `O_EXCL` PID locking, atomic writes, `recordActivity` eviction, summary stat cache, `.claim` files |
| `src/watcher.ts` | Git & FS | `inspectGitChanges` (`-z`), `ensureWorkspaceWatcher`, fallback ignores, `kept` fast path, rebase/reflog churn filtering, `repoRoot`, `checkoutAt` |
| `src/viewer.ts` | Viewer server | Local HTTP + SSE server, port probe (`127.0.0.1` + `::1`), `isTrustedRequest`, `/api/*` handlers, `watchMindmaps` debounce |
| `src/installer.ts` | CLI | Detects and configures Claude Code, Claude Desktop, Cursor, OpenCode, and Codex with `.bak-<timestamp>` backups |
| `src/blood-server.ts` | CLI | Installs the optional Blood server binary to `~/.synapse/bin/synapse-mcp` |
| `src/renderer.ts` | Export | Renders `mermaid`, `mermaid-flowchart`, `text`, and `json` with entity escaping for Mermaid strings |
| `src/version.ts` | Shared | Reads `package.json` version and provides semver `isNewer()` |
| `src/errors.ts` | Shared | `errorCode()` helper to read Node.js errno codes safely without casting |
| `viewer/app.ts` | Browser | Entry point composing `render()`, toolbar controls, `syncGit`, local file upload, and `connectSSE()` |
| `viewer/state.ts` | Browser | Mutable `ViewerState`, `resetSelection()`, `selectNode()`, `FILE_PAGE = 50`, `onRender()` subscribers |
| `viewer/sessions.ts` | Browser | Left session list, `latestFetch` race guard, `applyToSessions()`, `LIVE_WINDOW_MS`, Delete confirmation arming |
| `viewer/neuron-layout.ts` | Pure viewer | Places cells, sub-steps, and code branches; folds long plans (`MAX_STEPS = 7`, `MAX_PARTS = 14`); computes `workedOn` links |
| `viewer/neuron-shape.ts` | Pure viewer | Seeded organic cell membranes and curved axons as SVG paths |
| `viewer/layout.ts` | Pure viewer | Card-tree layout (`all`, `plan`, `hld`), centered split mode, wrapped sibling grids (`GRID_MIN = 7`) |
| `viewer/link-routing.ts` | Pure viewer | Quadratic curve routing for flow links with spread/stack de-confliction and label pill placement |
| `viewer/map-motion.ts` | Pure viewer | FLIP animation deltas (`MOTION_MS = 260`), `easeOutCubic`, interpolated Bezier `treeEdgeD` |
| `viewer/overlaps.ts` | Pure viewer | Cross-session conflict detection across worktrees in the same repository |
| `viewer/answer.ts` | Pure viewer | 9-state answer box state machine (`open`, `resend`, `sending`, `sent`, `unknown`, `delivered`, `missed`, `taken`, `idle`) |
| `viewer/dom.ts` | Browser | `byId`/`query` runtime-checked selectors, `serverJson`, `setHtml` with `data-keep` and `data-focus` preservation |

</div>

For end-user setup and the visual overview of the app, see [How It Works](guide/how-it-works.md) and [Development](development.md).
