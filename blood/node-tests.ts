/**
 * Runs Synapse's own tests against the Blood server: preloaded, it sends the tools' calls there over stdio.
 *
 *   BLOOD_SERVER=/path/to/binary bun test --preload ./blood/node-tests.ts tests/tools.test.ts …
 */
import { mock } from "bun:test";
import type { ChildProcess } from "node:child_process";
import path from "node:path";
import * as stdio from "@modelcontextprotocol/sdk/client/stdio.js";
import * as realTools from "../src/tools.js";
import * as realWatcher from "../src/watcher.js";
import { start } from "./client.mjs";

const program = process.env.BLOOD_SERVER;
if (!program) throw new Error("Set BLOOD_SERVER to the server's path");

interface Server {
  child: ChildProcess;
  open(): Promise<unknown>;
  call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
}

/** One server per data directory, started when a test first calls a tool. */
const servers = new Map<string, { server: Server; ready: Promise<unknown>; watched: Map<string, string> }>();

function serverFor(dir: string) {
  const running = servers.get(dir);
  if (running) return running;
  const server: Server = start([program], dir, {}, "pipe");
  const watched = new Map<string, string>();
  let rest = "";
  server.child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      const watching = /^\[synapse\] watching (.*) for (\S+)$/.exec(line);
      const stopped = /^\[synapse\] stopped watching (.*)$/.exec(line);
      if (watching?.[1] && watching[2]) watched.set(watching[1], watching[2]);
      else if (stopped?.[1]) watched.delete(stopped[1]);
      else if (process.env.SHOW_STDERR) console.error(line);
    }
  });
  const started = { server, ready: server.open(), watched };
  servers.set(dir, started);
  return started;
}

const dataDir = () => process.env.SYNAPSE_DATA_DIR ?? "";

const tools = realTools.tools.map((tool) => ({
  ...tool,
  async handler(args: Record<string, unknown>) {
    const { server, ready } = serverFor(dataDir());
    await ready;
    const { text, isError } = await server.call(tool.name, args);
    // What it said about its watchers comes over another pipe, maybe a little later.
    await Bun.sleep(5);
    return { content: [{ type: "text" as const, text }], ...(isError ? { isError } : {}) };
  },
}));

mock.module("../src/tools.js", () => ({ ...realTools, tools }));
mock.module("../src/watcher.js", () => ({
  ...realWatcher,
  watchedMindmap: (dir: string) => servers.get(dataDir())?.watched.get(path.resolve(dir)),
  /** Nothing asks a server to do this from outside, so it goes away instead. */
  stopWorkspaceWatcher(id: string) {
    const running = servers.get(dataDir());
    if (!running || ![...running.watched.values()].includes(id)) return;
    running.server.child.kill("SIGKILL");
    servers.delete(dataDir());
  },
}));
mock.module("@modelcontextprotocol/sdk/client/stdio.js", () => ({
  ...stdio,
  StdioClientTransport: class extends stdio.StdioClientTransport {
    constructor(server: stdio.StdioServerParameters) {
      super({ ...server, command: program, args: [] });
    }
  },
}));

process.on("exit", () => {
  for (const { server } of servers.values()) server.child.kill("SIGKILL");
});
