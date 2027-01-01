# Getting Started

Synapse has two parts:

- An **MCP server**. Your coding agent calls its tools to record its plan, its mental model of the code, and the files it touches.
- A **live viewer**. A local web page that draws all of that as a mindmap and updates as the agent works.

Both run from the `synapse-mindmap` npm package. You need **Node.js 20 or newer**.

## 1. Connect your agent

::: steps

1. **Run the installer.**

   ```sh
   npx synapse-mindmap init
   ```

   The installer detects Claude Code, Claude Desktop, Cursor, OpenCode, and Codex (which also covers the ChatGPT desktop app and the Codex IDE extension), shows what it will change, and asks `Configure <name>? [Y/n]`. Every config file it edits is backed up to `<file>.bak-<timestamp>`. Clients that already have a `synapse` entry are skipped unless you pass `--force`.

2. **Restart your client**, or reconnect its MCP servers, so it starts the Synapse server and loads its instructions and tools.

:::

> [!TIP]
> Preview changes safely with `npx synapse-mindmap init --dry-run`. To configure specific clients without prompts, use `npx synapse-mindmap init --client cursor --client claude-code --yes`.

To set up a client by hand, or to add one the installer doesn't automate (such as Windsurf), see [Connecting Clients](./clients.md).

## 2. Open the viewer

::: code-group

```sh [npx (recommended)]
npx synapse-mindmap viewer --open
```

```sh [Custom port]
npx synapse-mindmap viewer --port 5050 --open
```

```sh [Custom data directory]
SYNAPSE_DATA_DIR=/path/to/data npx synapse-mindmap viewer --open
```

:::

The viewer runs at `http://localhost:4040`. If port 4040 is taken, it uses the next free port and prints the URL. It only accepts connections from your own machine. Leave it running in a terminal. It picks up new and updated mindmaps on its own, so you don't have to reload the page.

## 3. Give your agent a task

The Synapse server sends usage instructions to the client when it connects, so most agents start using it without extra prompting. Ask for something multi-step, for example:

> Add rate limiting to the login endpoint. Track your plan in Synapse.

A typical session in the viewer looks like this:

1. **A new session appears** in the left sidebar as soon as the agent calls `create_mindmap`. Its plan steps show up on the map from left to right, with the first one, in progress, as a large, bright cell.
2. **The mental model fills in.** When the agent explores the code, it calls `map_architecture`, and the parts of the code appear below the plan: components, data flows, decisions, hypotheses, and risks, connected by labeled lines. A step that changes a file is joined to the part that has it.
3. **Files attach to tasks.** Each `log_file_touch` call counts towards the files under the active task's name. Click the task to see them in the Inspector, or open the **Changes** tab to see every file and change, newest first.
4. **Progress moves.** When the agent calls `update_plan_status`, the finished step shrinks to a cell with a round nucleus and the next one becomes the large, bright one. The session's progress updates too.
5. **It asks when it's stuck.** If the agent calls `wait_for_answer`, its task turns coral with the question on it. [Answer it in the viewer](./viewer.md#answering-a-waiting-agent), and the agent carries on.
6. **It hands over.** When every step is done and the agent has called `write_handoff`, the session opens on its [handoff](./viewer.md#handoff): what to settle before you merge, what the agent chose without asking, and which files to read first.

![Plan view with the Changes tab filtered to fixes, and the steps with fixes ringed on the map](../screenshots/plan-and-files.png)

If the agent doesn't use Synapse on its own, ask it to, or run the `track-coding-plan` prompt. For agents that need it spelled out, add the rules from [Agent Instructions](./agent-instructions.md) to your `CLAUDE.md`, `AGENTS.md`, or `.cursorrules`.

## Where data lives

> [!IMPORTANT]
> The MCP server and the viewer must point at the **same** `SYNAPSE_DATA_DIR`. If you override it for one, override it for both. See [Connecting Clients → Custom data directory](./clients.md#custom-data-directory).

Mindmaps are stored as JSON files in `~/.synapse/data`.

## Next steps

::: cards

- [The Viewer](./viewer.md) Views, the Inspector, change filters, Overview board, and keyboard shortcuts.
- [How It Works](./how-it-works.md) High-level architecture, git sync, questions, and the data model.
- [Architecture Deep Dives](../architecture.md) Source-grounded internals of the MCP server, viewer sync, and persistence layer.
- [MCP Tools](../reference/tools.md) Every tool the agent can call.

:::
