# MCP Server & Tool Execution

The MCP server (`src/index.ts`, `src/tools.ts`, `src/questions.ts`) exposes 17 tools and 1 prompt (`track-coding-plan`) over standard I/O using `@modelcontextprotocol/sdk`. It contains no long-lived HTTP socket and no in-memory session database — every call loads or updates JSON files inside `SYNAPSE_DATA_DIR`.

![MCP tool call pipeline from StdioServerTransport through defineTool Zod validation, updateMindmap locked mutation, and compact Ack replies, plus the wait_for_answer ask/poll/settle loop.](diagrams/mcp-tools-flow.excalidraw)

## Server lifecycle and transport

When a client launches `npx -y synapse-mindmap mcp` (or pipes `stdin` to `synapse-mindmap` with no subcommand, handled in `src/cli.ts`), `src/index.ts` executes the following startup sequence:

::: steps

1. **Mark process role (`servesAgents()`):** Tells `src/store.ts` that this process is an agent MCP server. Whenever it saves a document, `stampVersion()` removes `doc.server` (clearing `"blood"` if an experimental Blood server touched the session earlier) and stamps `doc.savedBy` with the newer of the existing value or `VERSION`. Viewer-initiated saves (archive, git sync) do not call `servesAgents()`, so they leave `doc.server` intact.
2. **Construct `McpServer`:** Initializes `{ name: "synapse", version: VERSION }` with `AGENT_WORKFLOW_INSTRUCTIONS`, which clients supporting MCP server instructions inject into the agent's system prompt.
3. **Register tools and prompt:** Iterates `tools` from `src/tools.ts`, wiring `extra.signal`, `server.server.getClientVersion()?.name`, and an optional `notifications/progress` sender when the client supplies `_meta.progressToken`. Registers the `track-coding-plan` prompt (escaping any `workspacePath` through `printablePath()`).
4. **Connect `StdioServerTransport`:** Writes `[synapse] MCP server ready on stdio` strictly to `stderr` so `stdout` remains pure JSON-RPC.
5. **Graceful shutdown (`stop()`):** Listens for `stdin` `"end"` (because the stdio transport does not automatically detect EOF when a client exits) as well as `SIGINT`, `SIGTERM`, and `SIGHUP`. `stop()` awaits `server.close()` (aborting in-flight `AbortSignal`s) and `waitsSettled()` so active `wait_for_answer` calls clean up their `.questions` files before exit. A `2000ms` unref'd timer prevents hangs on shutdown.

:::

## Tool registration and validation

Every tool in `src/tools.ts` is built through `defineTool()`:

```ts
handler: async (args, context = {}) => {
  const input = def.inputSchema.safeParse(args ?? {});
  if (!input.success) return text(`Invalid input for ${def.name}:\n${z.prettifyError(input.error)}`, true);
  try {
    const result = await def.run(input.data, context);
    return text(typeof result === "string" ? result : JSON.stringify(result, null, 2));
  } catch (err) {
    if (err instanceof ToolError || err instanceof store.UnreadableMindmapError) return text(err.message, true);
    throw err;
  }
}
```

Key design choices in `src/tools.ts`:

- **Compact `Ack` responses.** Mutating tools never echo the whole mindmap document back (large maps quickly blow past MCP client output limits). Instead, they return `{ mindmapId, summary, ... }` plus concise `ref(node)` objects (`{ id, label, type, parent, status? }`) and optional `hint` strings. Full JSON is fetched explicitly via `get_mindmap`.
- **Single lock-and-watch path (`updateMindmap`).** Every mutating tool runs its callback synchronously inside `store.update(id, mutate)`. If `collectsWorkspaceChanges(doc)` is true (not archived and not all tasks completed), `updateMindmap()` calls `ensureWorkspaceWatcher(id, workspacePath)` right after the lock is released so the watcher tracks whichever mindmap a tool touched most recently.
- **Pre-lock slow work.** `sync_git_status` runs `inspectGitChanges(workspacePath)`, `repoRoot()`, and `checkoutAt()` **before** acquiring the mindmap lock, then re-checks `targetNodeId` inside `updateMindmap()` in case the node was deleted while git was running.
- **Own-key lookups only.** `getNode()` checks `Object.hasOwn(doc.nodes, id)` before indexing, because `"toString"` or `"constructor"` match the `[A-Za-z0-9_-]+` ID regex.
- **Strict node-role rules.** Only task nodes (`plan`, `task`, `code`) accept a `status`; `statusFor()` rejects status values on concepts, notes, files, or the root. `reparent()` via `nestUnder()` walks ancestors via `isDescendant()` to reject moving a node under its own subtree.

### Key tool behaviors

<div class="filterable" data-label="Filter tool mechanics">

| Tool(s) | Notable implementation detail |
|---|---|
| `create_mindmap` | Resolves `repoPath` and `checkout` before saving; logs explicit status entries for any initial step not starting as `planned` so the timeline captures it |
| `map_architecture` | Uses `hldContainer()` to find an existing root-level component matching `/mental model|hld|architecture/i` (or creates `"Code Mental Model (HLD)"`); keys resolve either new batch entries or existing node IDs; updates nodes if `key` matches an existing ID; skips links whose endpoints don't resolve |
| `log_file_touch` | Auto-starts a `planned` task passed explicitly as `nodeId`; optionally creates/updates a visible child `file` node (`createChildNode: true`); emits a `hint` if other tasks remain `in_progress` |
| `update_plan_status` | Supports atomic transition + `nextNodeId` start; emits a `hint` to call `wait_for_answer` when marking `blocked`, or to call `write_handoff` when finishing the last task without an up-to-date handoff |
| `update_node` | Applies `removeFiles` (erroring on any unknown path) **before** applying `files`, so putting the same path in both replaces the entry cleanly |
| `unlink_nodes` | Zod `superRefine` enforces mutual exclusion between `linkId` and `(from, to, label?)`; errors if zero links match |
| `write_handoff` | Validates every referenced `nodeId` exists; enforces `300`-char line limits, `1000`-char details, max `20` `toSettle`, `20` `choices`, `10` `readFirst`; `recordActivity()` tracks `handoff.startedSince` whenever a task restarts later |
| `list_mindmaps` | Matches `workspacePath` against both `m.workspacePath` and `m.repoPath` (so main checkouts list worktree sessions); unreadable files are always included |

</div>

For the full parameter reference of all 17 tools, see [MCP Tools](reference/tools.md).

## Waiting for user answers

`wait_for_answer` (`src/questions.ts`) lets an agent pause until a human replies in the Synapse viewer, without touching the mindmap's `updatedAt` timestamp when renewing a wait.

### Timing constants

| Constant | Value | Why |
|---|---|---|
| `WAIT_MS` | `50_000 ms` (50 s) | Default call wait — stays under MCP clients that cut off calls at 60 s and ignore progress |
| `CLIENT_WAIT_MS["claude-code"]` | `25 * 60_000 ms` (25 m) | Claude Code allows long calls and resets its 30-minute idle timer on progress notifications |
| `GRACE_MS` | `20_000 ms` (20 s) | Keeps a question open between back-to-back calls so an answer sent mid-gap isn't lost |
| `POLL_MS` | `300 ms` | Interval for polling `<mindmapId>.questions` and checking mindmap file `mtimeMs` |
| `PROGRESS_MS` | `20_000 ms` | Interval for emitting `notifications/progress` when the client provided a `progressToken` |
| `CLOSE_LOCK_MS` | `1_000 ms` | Short lock timeout when cleaning up a failed call's question inside `abandon()` |

### Step-by-step protocol

1. **`ask()`:** Acquires `store.update()`. Validates that the target node exists and is a task. If the same `question` is already open and the task is still `blocked` with `node.notes === text`, it **continues** the existing `Question` (reusing its `id`, attaching a fresh `call` UUID and `process.pid`, and extending `until = now + waitMs + graceMs`) without bumping the mindmap's `updatedAt`. Otherwise it generates a new `q_...` ID, links `previous` to the last delivered question on that node, marks the task `blocked`, and logs activity.
2. **Polling loop:** Every `300 ms`, reads `<mindmapId>.questions` and checks:
   - Did another call supersede `question.call` or delete the entry? Return `{ outcome: "withdrawn" }`.
   - Did the mindmap file's `mtimeMs` change? Only then re-read the document to verify the node still exists and is `blocked`.
   - Did `question.answer` arrive, `signal.aborted` fire, `moved` turn true, or `waitMs` elapse? Proceed to `settle()`.
3. **`settle()`:** Under `store.update()`, if an answer exists, the signal wasn't aborted, the task is still `blocked`, and `isWaiting(question)` holds, it stamps `deliveredAt`, moves the task back to `in_progress`, logs an activity entry (preview truncated at 200 chars), and returns `{ outcome: "answered", answer }`. Otherwise it strips `pid` (so the grace period no longer depends on this process) and sets `until = now + graceMs` (or `now` if `moved`).
4. **Failure cleanup (`abandon()`):** If `run()` throws (for example, the mindmap became unreadable), `abandon()` removes unanswered questions or preserves an already-sent answer with `until = now` (stripping `pid` and `deliveredAt`) so the UI does not show a stuck prompt.

> [!TIP]
> The liveness check `isWaiting()` verifies both `Date.now() < Date.parse(question.until)` and `store.isRunning(question.pid)` (`process.kill(pid, 0)`). Because PID checks only work inside the same OS PID namespace, running the MCP server inside a container while running the viewer on the host will cause `isWaiting()` to mark questions `missed`.

## Error handling

Errors fall into two distinct categories inside `defineTool()`:

- **Expected agent-fixable errors (`isError: true`):**
  - Zod schema failures from `inputSchema.safeParse()` — formatted with `z.prettifyError(input.error)`.
  - `ToolError` — unknown mindmap/node ID, invalid node type for status, missing rename `previousPath`, `read` with `changes`, removing root, moving under a descendant, unmatched `unlink_nodes`.
  - `store.UnreadableMindmapError` — damaged JSON, invalid mindmap structure, or saved by a newer version of Synapse (`newerVersion`).
  - `NotATaskError` from `wait_for_answer` — converted to `ToolError`.
- **Unexpected runtime errors:** Bubble out of `handler()` to the MCP SDK transport (for example, lock timeouts after `15 s` or filesystem permission errors on writes).
