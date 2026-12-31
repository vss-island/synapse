/** A small MCP client over stdio, for comparing the two servers. */
import { spawn } from "node:child_process";

export const commandOf = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} to the server's command, e.g. "node dist/index.js"`);
  return value.split(" ");
};

export function start([program, ...args], dataDir, extraEnv = {}) {
  const startedAt = performance.now();
  const child = spawn(program, args, { env: { ...process.env, SYNAPSE_DATA_DIR: dataDir, ...extraEnv }, stdio: ["pipe", "pipe", process.env.SHOW_STDERR ? "inherit" : "ignore"] });
  const waiting = new Map();
  let buffer = "";
  let nextId = 1;
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    }
  });
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++;
      waiting.set(id, resolve);
      send({ id, method, params });
    });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  void exited.then((code) => {
    for (const answer of waiting.values()) answer({ error: { message: `${program} exited with ${code}` } });
  });
  return {
    pid: child.pid,
    startedAt,
    request,
    async open() {
      const answer = await request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "trial", version: "1" } });
      send({ method: "notifications/initialized" });
      return answer.result;
    },
    async call(name, args) {
      const { result, error } = await request("tools/call", { name, arguments: args });
      if (error) return { text: error.message, isError: true };
      return { text: result.content[0].text, isError: result.isError === true };
    },
    /** As the MCP SDK's client does it: close stdin, then SIGTERM a server that stays. Resolves to whether it stayed. */
    async close(graceMs = 1000) {
      child.stdin.end();
      const timer = setTimeout(() => child.kill("SIGTERM"), graceMs);
      const at = performance.now();
      await exited;
      clearTimeout(timer);
      return performance.now() - at >= graceMs;
    },
  };
}
