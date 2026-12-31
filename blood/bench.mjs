/** Startup time and memory of both servers, on Linux. Rounds alternate between them, so that a busy moment hits both. */
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { commandOf, start } from "./client.mjs";

const commands = { node: commandOf("NODE_SERVER"), blood: commandOf("BLOOD_SERVER") };
if (process.env.EXTRA_SERVER) commands.extra = commandOf("EXTRA_SERVER");
const names = Object.keys(commands);
const temp = () => mkdtempSync(path.join(os.tmpdir(), "synapse-bench-"));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const at = (values, q) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * q)];
const summary = (values, digits = 1) => `median ${at(values, 0.5).toFixed(digits)}, 10th to 90th percentile ${at(values, 0.1).toFixed(digits)} to ${at(values, 0.9).toFixed(digits)}`;
/** MB. Pss counts a page shared by n processes as 1/n, so the Pss of several servers can be added up. */
function memory(pid) {
  const text = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
  const field = (name) => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(text)[1]) / 1024;
  return { rss: field("Rss"), pss: field("Pss") };
}
const results = Object.fromEntries(names.map((n) => [n, { ready: [], listed: [], idle: [], worked: [], call: [], bigCall: [] }]));

const ROUNDS = Number(process.env.ROUNDS ?? 30);
for (let round = 0; round < ROUNDS; round++) {
  for (const name of round % 2 ? [...names].reverse() : names) {
    const server = start(commands[name], temp());
    await server.open();
    results[name].ready.push(performance.now() - server.startedAt);
    await server.request("tools/list", {});
    results[name].listed.push(performance.now() - server.startedAt);
    await server.close();
  }
}

/* One session's work: 200 logged files over 10 steps. No workspace, so that Node's file watcher doesn't count. */
for (let round = 0; round < 3; round++) {
  for (const name of names) {
    const server = start(commands[name], temp());
    await server.open();
    await server.request("tools/list", {});
    await sleep(300);
    results[name].idle.push(memory(server.pid).rss);
    const made = JSON.parse((await server.call("create_mindmap", { title: "Bench", initialPlan: Array.from({ length: 10 }, (_, i) => ({ label: `Step ${i}` })) })).text);
    for (let i = 0; i < 200; i++) {
      const before = performance.now();
      const { isError } = await server.call("log_file_touch", { mindmapId: made.mindmapId, nodeId: made.nodes[i % 10].id, path: `src/file-${i}.ts`, summary: "Changed something here", changes: [{ kind: "add", symbol: `fn${i}`, detail: "A detail" }] });
      if (isError) throw new Error(`${name} failed`);
      if (i >= 20) results[name].call.push(performance.now() - before);
    }
    await sleep(300);
    results[name].worked.push(memory(server.pid).rss);
    await server.close();
  }
}

/* Eight servers at once, as with eight agents. */
const EIGHT = 8;
const eight = {};
for (const name of names) {
  const dir = temp();
  const servers = Array.from({ length: EIGHT }, () => start(commands[name], dir));
  await Promise.all(servers.map((s) => s.open()));
  await Promise.all(servers.map((s) => s.request("tools/list", {})));
  await sleep(500);
  eight[name] = servers.reduce((sum, s) => sum + memory(s.pid).pss, 0);
  await Promise.all(servers.map((s) => s.close()));
}

for (const name of names) {
  const r = results[name];
  console.log(`\n${name}: ${commands[name].join(" ")}`);
  console.log(`  start until initialize is answered (ms, ${r.ready.length} runs): ${summary(r.ready)}`);
  console.log(`  start until tools/list is answered (ms): ${summary(r.listed)}`);
  console.log(`  log_file_touch on a mindmap growing to 200 files (ms, ${r.call.length} calls): ${summary(r.call, 2)}`);
  console.log(`  memory after tools/list (MB resident, 3 runs): ${r.idle.map((x) => x.toFixed(1)).join(", ")}`);
  console.log(`  memory after 201 calls (MB resident, 3 runs): ${r.worked.map((x) => x.toFixed(1)).join(", ")}`);
  console.log(`  ${EIGHT} idle servers together (MB, shared pages counted once): ${eight[name].toFixed(1)}`);
}
