# Persistence, Locking & Git Sync

Synapse stores all state as plain files in `SYNAPSE_DATA_DIR` (default `~/.synapse/data`), coordinated across independent processes with `O_EXCL` lock files, atomic temp-file renames, and a git-aware recursive filesystem watcher.

![Persistence, locking, and workspace watcher pipeline showing fs.watch batching, git filtering, the 100-file batch cap, fileTouchTarget resolution, O_EXCL PID locking, Zod parsing with unknown-field preservation, 100-entry activity eviction, and atomic temp-file renames.](diagrams/persistence-and-git.excalidraw)

## Data directory layout

Every file inside `SYNAPSE_DATA_DIR` has a single purpose. Non-`.json` suffixes keep auxiliary files invisible to mindmap listings.

| File pattern | Owner | Purpose |
|---|---|---|
| `<mindmapId>.json` | `src/store.ts` | Full `MindmapDocument` (pretty-printed JSON) |
| `<mindmapId>.json.lock` | `src/store.ts` | Exclusive `O_EXCL` lock file containing the holder's PID |
| `<mindmapId>.json.lock.break` | `src/store.ts` | Guard file ensuring only one waiter removes a stale lock |
| `<mindmapId>.<pid>.<uuid>.tmp` | `src/store.ts` | Short-lived staging file renamed atomically over `<mindmapId>.json` |
| `<mindmapId>.questions` | `src/questions.ts` | Pending user questions (`Record<NodeId, Question>`); kept separate so renewing a wait never bumps `updatedAt` |
| `<sha256-32>.claim` | `src/store.ts` | First 32 hex chars of SHA-256 of resolved `workspacePath`; stores the `mindmapId` that last claimed that directory |

> [!IMPORTANT]
> `MindmapId`, `NodeId`, `LinkId`, and `QuestionId` all enforce `^[A-Za-z0-9_-]+$` via Zod branded schemas. Every store path and HTTP `:id` route validates through these schemas so an ID can never traverse outside `SYNAPSE_DATA_DIR`.

## Mindmap data model

`src/model/schema.ts` defines the persisted shape with Zod discriminated unions:

- **IDs & root:** `mm_<8>` mindmap IDs, `n_<6>` node IDs, `l_<6>` link IDs, `q_<10>` question IDs (generated with `nanoid`). The root node is always `"root"`.
- **Node union (`MindmapNode`):**
  - `RootNode`: `type: "root"`, `parent: null`
  - `TaskNode`: `type: "plan" | "task" | "code"`, carries `status` (`planned`, `in_progress`, `completed`, `blocked`)
  - `AnnotationNode`: `type: "note" | "file"` (no status)
  - `ConceptNode`: `type: "component" | "data_flow" | "hypothesis" | "decision" | "risk"` (no status)
- **FileTouch union (`FileTouch`):** Discriminated on `action`. `"read"` carries no `changes`; `"rename"` always requires `previousPath`; `"create" | "modify" | "delete"` default `changes` to `[]` for older files.
- **CodeChange union (`CodeChange`):** Discriminated on `kind` (`add`, `modify`, `fix`, `refactor`, `rename`, `remove`, `test`). `"rename"` always requires `previousSymbol`.
- **Tree invariants (`checkTree()`):** Every `MindmapDocument.safeParse` verifies:
  1. Each node's `id` matches its record key.
  2. Only `"root"` has `type: "root"`.
  3. Parent/child pointers agree bidirectionally with no duplicate children.
  4. Every node is reachable from `"root"` (no orphans or cycles).
  5. Every link's `from` and `to` nodes exist.

## File locking and atomic writes

Because multiple MCP server processes (e.g., two terminals in one repo) and the viewer server can modify the same session concurrently, `src/store.ts` serializes mutations through `withLock()`:

1. **Acquire:** Opens `<file>.lock` with flag `"wx"` (`O_EXCL`), writes `String(process.pid)`, and closes it. Contending callers poll every `10 ms` up to `LOCK_WAIT_MS = 15_000 ms`, throwing an error that names the holding PID on timeout.
2. **Stale detection (`isStaleLock`):** Age alone cannot distinguish a slow save of a huge mindmap from a dead process, so Synapse reads the PID from the lock:
   - With a PID: stale if `!isRunning(pid)` (`ESRCH`) or older than `MAX_LOCK_MS = 5 * 60_000 ms` (5 min, guarding against PID reuse).
   - Without a PID: stale if older than `STALE_LOCK_MS = 5_000 ms`.
3. **Race-free lock breaking (`breakLock`):** Two waiters discovering a stale lock could race and delete a *new* live lock. Instead, waiters create `<lock>.break` with `"wx"`, re-check `isStaleLock(lock)`, and only then unlink `<lock>`. A `.break` file older than `5 s` is cleaned up if a breaker died mid-step.
4. **No-op write skip (`store.update`):** Stamps `updatedAt` and `savedBy` *before* serializing `before`, runs synchronous `mutate(doc)`, then serializes `after`. If `after === before`, it skips writing to disk entirely.
5. **Atomic commit (`write`):** Re-validates with `MindmapDocument.parse(doc)`, writes to `<file>.<pid>.<uuid>.tmp` (unique per write so concurrent temp files never interleave tails), and calls `rename(tmp, file)`. On error, it unlinks the temp file.

`store.save()` preserves the on-disk `archivedAt` field so an agent's stale copy can never accidentally unarchive a session. `store.setArchived()` updates `archivedAt` under the lock *without* bumping `updatedAt`. `store.remove(id, { keepNewer: true })` refuses to delete files that only a newer Synapse version can parse.

## Version tolerance and unknown fields

Every persisted Zod object in `src/model/schema.ts` is wrapped in:

```ts
const stored = <S extends z.ZodRawShape>(shape: S): z.ZodObject<S> =>
  z.looseObject(shape) as z.ZodObject<S>;
```

At runtime, `z.looseObject` preserves unknown properties added by newer versions of Synapse, while the cast hides them from TypeScript so typos remain compile errors.

- **`savedBy`:** `stampVersion()` updates `doc.savedBy` to `VERSION` only when the existing `savedBy` is missing or not newer (`isNewer()`).
- **Unreadable newer files:** If `MindmapDocument.safeParse()` fails, `readDocument()` checks `Saved` (`{ savedBy }`). When `isNewer(savedBy)` is true, it raises `UnreadableMindmapError` with `newerVersion`, telling the user to update Synapse and blocking deletion from the viewer (`409`).
- **`server` marker:** Only MCP server processes call `servesAgents()`, which deletes `doc.server` on save. Viewer-side saves preserve it.

## Activity log eviction

`recordActivity()` in `src/store.ts` keeps `activityLog` newest-first and capped at `MAX_ACTIVITY = 100` entries (also enforced by Zod `.max(100)`):

- Whenever an entry sets `status: "in_progress"` and `doc.handoff` exists, its `nodeId` is appended to `doc.handoff.startedSince` so the handoff survives eviction of the activity log entry.
- When length exceeds `100`, `recordActivity()` searches from the back for the oldest watcher file event (`isFileEvent()`, matching `/^File (create|modify|delete): /`) and evicts **that** entry first.
- Only when no watcher file events remain does it drop the oldest overall entry. A busy workspace therefore cannot push out task transitions, links, or agent-logged edits.

## Listing and summary cache

`store.list()` reads all `.json` files in `SYNAPSE_DATA_DIR` with a bounded worker pool of `MAX_CONCURRENT_READS = 16` open files at a time so large data directories do not hit `EMFILE`.

- Each readable file's `MindmapListItem` is cached in `summaries` keyed by `(mtimeMs, size, mode)`. Including `mode` ensures a `chmod` that makes a file unreadable invalidates the cache.
- Unreadable files are **never** cached, because the failure may be transient.
- `searchText` puts node labels **first**, then notes, truncated to `MAX_SEARCH_TEXT = 8000` characters so long notes never crowd out searchable titles.
- `lastActivity` is truncated to `MAX_PREVIEW_TEXT = 240` characters; `blockedNote` allows up to `MAX_QUESTION_LENGTH = 4000`.

## Workspace watcher and git sync

`src/watcher.ts` provides two automatic file-tracking mechanisms:

### Recursive workspace watcher

When `ensureWorkspaceWatcher(mindmapId, workspacePath)` runs:

1. **Cross-process ownership:** Writes `mindmapId` synchronously to `<sha256-32>.claim`. At the start of every batch flush, `takenOver()` reads that claim; if another active (non-archived, non-finished) mindmap claimed the directory more recently, this watcher closes itself and drops the batch.
2. **Fast-path filtering (`kept` set):** Events under `FALLBACK_IGNORED_SEGMENTS` (`node_modules`, `dist`, `build`, `.next`, `coverage`, `.cache`, `.gradle`, `.venv`, `__pycache__`, `target`, `.turbo`, `DerivedData`, `Pods`, etc.), `.git`, `data/*.json`, and editor/atomic temp files (`*~`, `*.swp`, `*.tmp`, `*.tmp.<pid>.<hex>`, `.!<pid>!*`) are dropped immediately as they arrive unless already in `kept` (git-tracked files in those dirs plus paths listed in the mindmap). `refreshKept()` re-queries `git ls-files` at most once per `KEPT_REFRESH_MS = 1000 ms`.
3. **Batching:** Debounces for `DEBOUNCE_MS = 600 ms` with a hard ceiling of `MAX_WAIT_MS = 3000 ms` so nonstop file streams cannot starve flushes. If git holds `index.lock`, flushes wait up to `VCS_SETTLE_MS = 30_000 ms`.
4. **Git filters inside `flushBatch()`:** All git calls run *before* acquiring the mindmap lock:
   - `git check-ignore --stdin -z` honors `.gitignore`, `.git/info/exclude`, and global excludes.
   - `git worktree list --porcelain` skips nested worktrees (such as `.claude/worktrees/*`) so their edits belong to their own sessions.
   - `git ls-files -z` (chunked at 1,000 paths) checks tracked status. Deleted files already listed in the mindmap count as tracked even after `git rm`.
   - `rebase-merge` / `rebase-apply` suppresses attribution during rebases with one summary activity entry.
   - `git reflog -1 --date=unix` detects non-commit HEAD moves (`checkout`, `reset`, `merge`, `pull`) within `VCS_SETTLE_MS = 30 s` and suppresses files that match `HEAD` (`git diff --relative --name-only HEAD`), recording one churn summary instead.
5. **State-based classification & cap:** Files are classified by their state before the batch (`tracked` or already in `recordedPaths(doc)` → `modify`, not `create` even when editors save via atomic rename). Files that appear and disappear inside one batch are skipped. Batches exceeding `MAX_BATCH_TOUCHES = 100` record a single `"Bulk workspace change"` activity entry instead of attaching individually.

### Git sync (`inspectGitChanges`)

Both `sync_git_status` and `POST /api/sync-git` run:

- `git rev-parse --show-prefix`
- `git status --porcelain -z` (NUL-delimited so spaces, quotes, and non-ASCII names are unquoted)
- `git diff --numstat -z HEAD`

Note the field-order difference in `-z` output that `inspectGitChanges()` handles explicitly: `numstat` emits `old` then `new`, while `status --porcelain -z` emits `new` then `old` for renames/copies (`[RC]`). Paths are rebased relative to `workspacePath` and stamped `source: "git"`.

## File touch attachment and overlap paths

`fileTouchTarget(doc, nodeId?)` in `src/model/file-touch.ts` resolves the target node for `log_file_touch`, git sync, and the watcher in strict priority order:

1. The explicitly passed `nodeId`, if it exists in `doc.nodes`.
2. The most recently updated task node with `status === "in_progress"`.
3. A top-level `file` node labeled `"Touched Files"` under `root` (created on first use).

When merging touches via `upsertFileTouches()`, `node.files` is indexed once in a `Map` so large batches stay linear. Merging rules in `src/model/file-stats.ts`:

- **Provenance:** An agent-logged touch (`source === undefined`) always outranks an auto-detected touch (`source: "watcher" | "git"`), replacing boilerplate summaries and clearing `source`.
- **Actions:** `delete` wins; `modify` after `create` stays `create`; `modify` after `rename` preserves `previousPath`.
- **Symbol changes:** Merged on `(kind, symbol)`; a later entry updates the earlier one while preserving `detail` if omitted.

For cross-session conflict detection, `changedPaths()` in `src/model/changed-paths.ts` collects every non-`read` path (including both `path` and `previousPath` for renames), normalizes it relative to `workspacePath` (or the symlink-resolved `checkout.root + checkout.prefix`), ranks logged files ahead of auto-detected ones and newer ahead of older, and stops at `MAX_CHANGED_PATHS_TEXT = 8000` characters (~200 typical files).
