# Synapse

A live mindmap of what your coding agent is planning, thinking, and changing. An MCP server and web viewer for Claude Code, Claude Desktop, Cursor, OpenCode, Codex, Windsurf, and any other MCP client.

## See it

<video src="public/demo.mp4" poster="public/demo-poster.jpg" width="1920" height="1080" muted playsinline loop controls preload="metadata" aria-label="Silent demo of the Synapse viewer: an agent's plan and the code it touches drawn as neurons, answering a waiting agent on the overview board, two agents joined by a file they both changed, and the handoff of a finished session"></video>

In the demo, an agent's plan fills in live, and its mental model of the code appears as cells joined to the steps that touch them. When the agent gets stuck, its question turns coral and gets its answer right on the overview board, which also shows which agents need you and which ones changed the same file. Once the last step is done, the session's handoff lists what to settle before you merge.

## What it shows

- **The plan, live.** Tasks with planned, in progress, completed, and blocked statuses update in the viewer as the agent works through them.
- **The agent's mental model.** Components, data flows, decisions, hypotheses, and risks, joined by labeled arrows, show how the agent understands your code.
- **What changed, and how.** Every touched file is attached to the task that touched it, with symbol-level changes such as add, fix, refactor, rename, remove, and test.
- **Works with any MCP client.** One command, npx synapse-mindmap init, configures the clients you have installed. You can also add it to any client by hand.
- **Git aware.** A workspace watcher and git sync attach changed files on their own, so files show up even when the agent forgets to log them.
- **Local and plain.** Each mindmap is a JSON file on your machine. There is no account and no cloud service.
