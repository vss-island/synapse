# Synapse

A live mindmap of what your coding agent is planning, thinking, and changing. An MCP server and web viewer for Claude Code, Claude Desktop, Cursor, OpenCode, Codex, Windsurf, and any other MCP client.

![How Synapse works: your coding agent talks to the MCP server over stdio, which watches your git workspace and writes mindmaps, locks, claims, and question files into ~/.synapse/data. The local viewer server watches those files and streams live updates over SSE to the browser UI, with user actions sent back over HTTP.](diagrams/how-it-works.excalidraw)

## See it

<video src="public/demo.mp4" poster="public/demo-poster.jpg" width="1920" height="1080" muted playsinline loop controls preload="metadata" aria-label="Silent demo of the Synapse viewer: an agent's plan and the code it touches drawn as neurons, answering a waiting agent on the overview board, two agents joined by a file they both changed, and the handoff of a finished session"></video>

In the demo, an agent's plan fills in live, and its mental model of the code appears as cells joined to the steps that touch them. When the agent gets stuck, its question turns coral and gets its answer right on the overview board, which also shows which agents need you and which ones changed the same file. Once the last step is done, the session's handoff lists what to settle before you merge.

## What it shows

::: cards

- [The plan, live](guide/viewer.md#views) Tasks with planned, in progress, completed, and blocked statuses update in the viewer as the agent works through them.
- [The agent's mental model](guide/viewer.md#views) Components, data flows, decisions, hypotheses, and risks, joined by labeled arrows, show how the agent understands your code.
- [What changed, and how](guide/viewer.md#changes-tab) Every touched file is attached to the task that touched it, with symbol-level changes such as add, fix, refactor, rename, remove, and test.
- [Works with any MCP client](guide/clients.md) One command, `npx synapse-mindmap init`, configures the clients you have installed. You can also add it to any client by hand.
- [Git aware](guide/how-it-works.md#git-sync-and-the-workspace-watcher) A workspace watcher and git sync attach changed files on their own, so files show up even when the agent forgets to log them.
- [Local and plain](architecture-persistence.md) Each mindmap is a JSON file on your machine. There is no account and no cloud service.

:::

## Explore the docs

::: cards

- [Getting Started](guide/getting-started.md) Install Synapse, connect your coding agent, and open the live viewer in under two minutes.
- [Architecture Overview](architecture.md) Process topology, design philosophy, module map, and the shared `src/model/` contract.
- [MCP Server & Tools](architecture-mcp.md) How the stdio server registers tools, validates input, and runs the `wait_for_answer` polling loop.
- [Live Viewer & Sync](architecture-viewer.md) HTTP + SSE sync, neuron and card-tree layouts, FLIP animations, and overlap detection.
- [Persistence & Git Sync](architecture-persistence.md) `O_EXCL` PID locking, atomic writes, version tolerance, and the git-aware watcher.
- [MCP Tools Reference](reference/tools.md) All 17 tools, parameter tables, enums, and example payloads.

:::
