# Live Viewer & Sync

The viewer consists of two halves: a minimal local HTTP + SSE server (`src/viewer.ts`) and a framework-free browser bundle (`viewer/app.ts` → `dist/web/app.js` via `esbuild`). All layout, routing, motion, overlap detection, and reply state logic is pure TypeScript unit-tested outside the DOM.

![Live viewer sync and rendering pipeline: src/viewer.ts watches SYNAPSE_DATA_DIR with an 80ms per-file debounce and 1s question check, streams SSE events to the browser bundle, updates state.ts and sessions.ts, feeds pure layout and feature engines, and renders the SVG canvas with FLIP motion and data-keep DOM preservation.](diagrams/viewer-sync.excalidraw)

## HTTP and SSE server

`startViewer()` in `src/viewer.ts` checks `missingAssets()` first so a partial build fails loudly instead of serving a blank page (`viewer/index.html`, `dist/web/app.js`, `viewer/fonts/sora.woff2`, `docs/public/logo.png`, `docs/public/favicon.png`).

### Port selection and security

- **Dual-loopback probe:** macOS allows binding `127.0.0.1:<port>` even when another process owns the wildcard address, and browsers may resolve `localhost` to `::1`. Before calling `server.listen(port, "127.0.0.1")`, `listen()` opens probe TCP sockets to both `127.0.0.1` and `::1` (`500 ms` timeout). If either answers, the port counts as occupied (`EADDRINUSE`).
- **Fallback search:** Without `--port` or `SYNAPSE_PORT`, `listenOnFreePort()` starts at `4040` and tries up to `PORT_SEARCH_RANGE = 20` consecutive ports before letting the OS assign port `0`.
- **Host & Origin enforcement (`isTrustedRequest`):** Every route requires `Host` to match `localhost:<port>`, `127.0.0.1:<port>`, or `[::1]:<port>` (returning `403` otherwise to block DNS rebinding). Non-`GET`/`HEAD` requests also reject cross-origin `Origin` headers with `403`.
- **Body limits:** `readJsonBody()` enforces `Content-Type: application/json` (`415`), consumes and drops bytes past `MAX_BODY_LENGTH = 100_000` (`413`, sized for a 10,000-character answer with every character escaped), and parses JSON safely (`400`).

### File watching and SSE broadcast

`watchMindmaps()` monitors `SYNAPSE_DATA_DIR` with Node's `fs.watch`:

- **`.json` files:** Debounced **per filename** for `80 ms` so concurrent writes from two agents never swallow each other's events. Events pass through a serialized promise chain (`announcing = announcing.then(...)`) so a slow disk read can never emit an older summary after a newer one.
- **`.questions` files:** Broadcast immediately via `tellQuestions()`. A `setInterval` ticks every `QUESTION_CHECK_MS = 1000 ms` over entries whose last snapshot contained `"open"` or `"sent"`, so expired waits or killed MCP servers update the UI even with no filesystem write.
- **New SSE clients:** Immediately receive `{ type: "connected", timestamp }` followed by the current `questions` snapshot for every mindmap in `told`.
- **Legacy workspace lookup (`perWorkspace`):** Mindmaps saved before `repoPath` or `checkout` existed have them resolved lazily via memoized promises keyed by `workspacePath` so concurrent requests share a single `git` invocation. `forPage()` strips `changedPaths`, `detectedPaths`, and `checkout` from sessions older than `COMPARED_WITHIN_MS` (`24 h`) so stale sessions don't bloat `/api/mindmaps` or trigger false overlap warnings.

For the full list of HTTP routes and SSE event shapes, see [How It Works → Viewer HTTP API](guide/how-it-works.md#viewer-http-api).

## Browser state and live updates

The frontend lives in `viewer/` with **zero runtime dependencies**. `viewer/state.ts` holds a single `ViewerState` object; modules mutate it and invoke `render()`, which triggers registered subscribers (`onRender`).

- **SSE reconnection (`connectSSE` in `viewer/app.ts`):** When `EventSource("/events")` opens for the first time, `init()` already loaded the session list. On any subsequent `"connected"` event (`reconnecting = true`), the viewer calls `reloadSessions()` to reconcile missed updates. On `onerror`, it marks the header **Reconnecting…** and calls `loseQuestions()` so answer boxes switch to `unknown` instead of silently claiming delivery.
- **Race-safe mindmap fetching (`latestFetch` in `viewer/sessions.ts`):** Each `fetchMindmapById()` increments a counter; responses are ignored if the user switched sessions or a newer fetch already started.
- **Scoped updates:** When a `mindmap_updated` event arrives for an inactive session, `applyToSessions()` updates only its sidebar row (and the Overview board). The canvas only refetches when `event.id === state.currentId`.
- **Cross-tab sync & browser persistence:** Multiple tabs share client-side state via `localStorage` and `storage` events:

| Module | What `localStorage` persists |
|---|---|
| `viewer/pin-store.ts` | Pinned session IDs in pin order |
| `viewer/collapse.ts` | Folded branch IDs per session |
| `viewer/seen-store.ts` | Last-seen timestamps per card (drives **Catch up** blue dots and **Activity** `new` badges) |
| `viewer/viewed-store.ts` | **Viewed** review marks on changed files (evicts oldest-marked session past 5,000 marks) |
| `viewer/checked-store.ts` | Finished sessions marked **Checked** on the Overview / Handoff |
| `viewer/sessions.ts` | Collapsed repository groups (`synapse.collapsedGroups`) and Recent toggle (`synapse.sessionsRecent`) |
| `viewer/panels.ts` | Sidebar visibility, legend toggle, editor choice, card/neuron style, centered layout, repository filter |

## Rendering engines and pure modules

Every non-DOM algorithm is isolated in a pure module so `bun test` covers it directly without a browser.

### 1. Neuron canvas (default)

- **`viewer/neuron-layout.ts`:** Places top-level plan steps left-to-right (`PITCH = 214`) with sub-steps indented underneath (`INDENT = 26`). To keep large sessions legible:
  - Plans with more than `MAX_STEPS = 7` top-level steps fold runs of completed earlier steps (`run:done`) and far-future planned steps (`run:later`) whenever at least `MIN_FOLD = 3` steps can be tucked away (keeping `KEEP_DONE = 1` done step and `KEEP_NEXT = 2` next steps visible).
  - Code models with more than `MAX_PARTS = 14` parts fold quiet branches that no active task is touching.
  - `workedOn()` connects tasks to concept nodes that share a non-`read` file path: up to **3** axons for an `in_progress` task, and **1** axon (the most-shared part) for a finished task.
- **`viewer/neuron-shape.ts` & `viewer/neuron-render.ts`:** Generates organic membranes, nuclei, dendrites, and curved axons deterministically from each node's ID seed so shapes never jitter across live re-renders.

### 2. Card-tree canvas (`▤ Cards`)

- **`viewer/layout.ts`:** Supports `all` (Split), `plan`, and `hld` (Code) views. In `plan` or `hld` mode, ancestor nodes needed to attach visible nodes to `root` are kept in a `context` set and drawn faded. Sibling leaf runs of `GRID_MIN = 7` or more wrap into a framed grid (max 5 rows × 4 columns). In **Centered** mode (`↔ Centered`), Split puts plan steps on the right (`side = 1`) and the HLD model on the left (`side = -1`).
- **`viewer/link-routing.ts`:** Draws quadratic Bezier flow links, fanning parallel edges between the same pair (`PARALLEL_SPREAD = 28`), truncating labels at `24` chars, and nudging label pills up to `MAX_NUDGES = 12` times to avoid overlaps.

### 3. Smooth motion & DOM preservation

- **FLIP animation (`viewer/map-motion.ts`):** Between layouts, `planCardTweens()` computes `fromDx`/`fromDy` offsets for moved cards and subtle parent-relative fade-ins for new cards. `svg-render.ts` drives `requestAnimationFrame` for `MOTION_MS = 260` using `easeOutCubic`, calling `currentCardPoses()` to retarget mid-flight updates and keep Bezier `treeEdgeD()` edges glued to moving cards.
- **Camera glides (`viewer/canvas.ts`):** Programmatic pan/zoom transitions use the Web Animations API and respect `prefers-reduced-motion`.
- **Focus-safe re-renders (`viewer/dom.ts`):** `setHtml()` tracks `scrollTop`, the active element's `data-focus` key, and text selection carets. Elements marked `data-keep` are patched in place rather than replaced, preserving open IME compositions, undo history, and typed draft answers across live SSE updates.

### 4. Cross-session overlap detection

`findOverlaps()` in `viewer/overlaps.ts` compares every non-archived session updated within `COMPARED_WITHIN_MS` (`24 h`) in the browser each time the session list changes:

- Paths are mapped via `checkoutOf()` + `placeOf()` so the same file edited in different git worktrees (even nested worktrees) resolves to the same `(repo, path)` key.
- Within the **same working tree**, watcher/git-detected files do **not** count (because the watcher cannot distinguish which session wrote them) — both agents must have logged the file. Finished sessions also only compare against *other* worktrees.
- Across **separate worktrees**, both logged and auto-detected changes count, including finished sessions that may not have merged yet.

## Answering waiting agents

`viewer/answer.ts` tracks replies purely in memory (reloading clears unsent drafts) using a 9-state machine per `(mindmapId, nodeId)`:

| State | Meaning |
|---|---|
| `open` | Agent is actively waiting; input can be submitted |
| `resend` | Previous answer was `missed` and the agent asked again; draft is retained |
| `sending` | `POST /api/answer` is in flight |
| `sent` | Stored in `<id>.questions`; awaiting MCP server poll pickup |
| `unknown` | Sent, but SSE disconnected before delivery confirmation |
| `delivered` | Agent's `wait_for_answer` returned the answer and moved the task to `in_progress` |
| `missed` | Wait expired or MCP process exited before pickup (kept for retry) |
| `taken` | Server returned `409` because another tab already answered this `questionId` |
| `idle` | Nobody is currently waiting; typed draft stays visible until discarded |

`setQuestions()` also checks `view.previous === reply.sent` so even if a browser tab missed the transient `delivered` event before a follow-up question replaced it, it still resolves the prior answer as delivered and clears the box for the new question.
