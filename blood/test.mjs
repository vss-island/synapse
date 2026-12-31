/**
 * Checks the Blood server against the Node one, which has to be built (dist/): runs Synapse's own tests of the
 * tools and the file watcher against it, and compares the two servers' answers.
 *
 *   BLOOD_SERVER=/path/to/binary bun run test:blood
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
if (!process.env.BLOOD_SERVER) throw new Error("Set BLOOD_SERVER to the server's path");
const env = { ...process.env, BLOOD_SERVER: path.resolve(process.env.BLOOD_SERVER), NODE_SERVER: "node dist/index.js" };

// These depend on one server handling two calls at once, which this one doesn't: a call that changes a mindmap
// runs to its end, and nothing is recorded meanwhile.
const NOT_THIS_WAY = ["keeps every change when calls on one mindmap overlap", "stops watching before it deletes, not once it has the lock"];

const bunTest = (files, only) => ["bun", ["test", "--preload", "./blood/node-tests.ts", "-t", `^(?!.*(${NOT_THIS_WAY.join("|")}))${only}`, ...files]];
// The watcher's tests mostly wait, so parts of them run at the same time.
const PARTS = ["records .*(tracked|git rm|delete)", "records", "(keeps|skips)", "(stops|leaves|doesn't|attaches|summarises)"];
const part = (at) => PARTS.slice(0, at).map((p) => `(?!.*watcher ${p})`).join("") + (PARTS[at] ? `.*watcher ${PARTS[at]}` : "");
const runs = {
  "side by side": ["node", ["blood/compare.mjs"]],
  tools: bunTest(["tests/tools.test.ts", "tests/checkout.test.ts", "tests/newer-versions.test.ts", "tests/mcp-wait.test.ts"], ""),
};
for (let at = 0; at <= PARTS.length; at++) runs[`watcher, part ${at + 1}`] = bunTest(["tests/watcher.test.ts"], part(at));

const results = await Promise.all(
  Object.entries(runs).map(
    ([name, [command, args]]) =>
      new Promise((resolve) => {
        let output = "";
        const startedAt = Date.now();
        const child = spawn(command, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
        for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (chunk) => (output += chunk));
        child.on("error", (err) => (output += err.message));
        child.on("close", (code) => {
          console.log(`\n=== ${name}: ${code === 0 ? "ok" : `FAILED (${code})`}, ${Math.round((Date.now() - startedAt) / 1000)} s\n${output.trim()}`);
          resolve(code === 0);
        });
      }),
  ),
);
process.exitCode = results.every(Boolean) ? 0 : 1;
