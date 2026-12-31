/** Gives both servers the same calls and compares every answer and every stored mindmap; then lets them share one mindmap. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { commandOf, start } from "./client.mjs";

const commands = { node: commandOf("NODE_SERVER"), blood: commandOf("BLOOD_SERVER") };
const temp = (name) => realpathSync(mkdtempSync(path.join(os.tmpdir(), `synapse-${name}-`)));

const workspace = temp("workspace");
execFileSync("git", ["init", "-q", workspace]);

/** Random ids become n1, n2… in the order they appear; times become "T". */
function normalizer() {
  const ids = new Map();
  return (text) =>
    text
      .replace(/\b(mm|n|l)_[A-Za-z0-9_-]{6,8}(?![A-Za-z0-9_-])/g, (id) => ids.get(id) ?? (ids.set(id, `${id.split("_")[0]}#${ids.size + 1}`), ids.get(id)))
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "T");
}

async function scenario(command) {
  const dir = temp("data");
  const server = start(command, dir);
  const normal = normalizer();
  const steps = [];
  const call = async (name, args) => {
    const answer = await server.call(name, args);
    let shown = normal(answer.text);
    try {
      shown = JSON.parse(shown);
    } catch {}
    steps.push({ name, isError: answer.isError, answer: shown });
    return answer.isError ? undefined : answer.text.startsWith("{") ? JSON.parse(answer.text) : answer.text;
  };
  const init = await server.open();
  steps.push({ instructions: init.instructions, protocol: init.protocolVersion });
  const listed = await server.request("tools/list", {});
  steps.push(listed.result.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })));

  await call("list_mindmaps", {});
  const made = await call("create_mindmap", {
    title: "  Trial “ünïcode” 🧠 ",
    workspacePath: workspace,
    initialPlan: [
      { label: "First", status: "in_progress", notes: "line one\nline \"two\"\t\u0001", children: [{ label: "Sub A" }, { label: "Sub note", type: "note" }] },
      { label: "Second", type: "plan" },
      { label: "A part", type: "component" },
    ],
  });
  const mindmapId = made.mindmapId;
  const [first, subA, , second, part] = made.nodes.map((n) => n.id);
  await call("add_node", { mindmapId, parentId: first, label: "Added", type: "code", status: "blocked", notes: "why", files: [{ path: "a.ts", action: "read" }] });
  await call("add_node", { mindmapId, parentId: "root", label: "Risky", type: "risk" });
  const touch = (args) => call("log_file_touch", { mindmapId, ...args });
  await touch({ path: "src/a.ts", action: "read" });
  await touch({ path: "src/a.ts", action: "create", lines: "1-20", symbols: ["f"], summary: "made it", changes: [{ kind: "add", symbol: "f", detail: "d" }, { kind: "fix", symbol: "g" }] });
  await touch({ path: "src/a.ts", changes: [{ kind: "add", symbol: "f" }, { kind: "rename", previousSymbol: "x", symbol: "y" }] });
  await touch({ path: "src/a.ts", action: "read" });
  await touch({ path: "src/b.ts", action: "rename", previousPath: "src/a.ts" });
  await touch({ path: "src/b.ts", action: "modify", createChildNode: true, lines: "3", summary: "child" });
  await touch({ path: "src/b.ts", action: "delete", createChildNode: true });
  await touch({ nodeId: subA, path: "src/c.ts" });
  await touch({ nodeId: part, path: "src/d.ts", action: "read" });
  await call("update_plan_status", { mindmapId, nodeId: first, status: "completed", notes: "done", nextNodeId: second });
  await call("update_plan_status", { mindmapId, nodeId: second, status: "blocked" });
  for (let i = 0; i < 60; i++) await touch({ path: `src/many-${i}.ts`, nodeId: second });
  for (let i = 0; i < 45; i++) await touch({ path: `src/many-${i}.ts`, nodeId: second, summary: "again" });
  // Mistakes an agent can make: compared by whether they fail, since the wording of a schema error differs.
  const mistakes = [
    ["update_plan_status", { mindmapId, nodeId: part, status: "completed" }],
    ["update_plan_status", { mindmapId, nodeId: "n_nothere", status: "completed" }],
    ["update_plan_status", { mindmapId, nodeId: first, status: "finished" }],
    ["add_node", { mindmapId, parentId: "root", label: "   " }],
    ["add_node", { mindmapId, parentId: "root", label: "x", type: "note", status: "planned" }],
    ["add_node", { mindmapId, parentId: "root", label: "x", type: "root" }],
    ["log_file_touch", { mindmapId, path: "x", action: "rename" }],
    ["log_file_touch", { mindmapId, path: "x", action: "read", changes: [{ kind: "add", symbol: "f" }] }],
    ["get_mindmap", { mindmapId: "../../etc/passwd" }],
    ["get_mindmap", { mindmapId: "mm_missing1" }],
    ["get_mindmap", {}],
    ["delete_mindmap", { mindmapId: "mm_missing1" }],
  ];
  const schemaErrors = new Set([2, 3, 5, 6, 7, 8, 10]);
  for (const [i, [name, args]] of mistakes.entries()) {
    const { text, isError } = await server.call(name, args);
    steps.push({ mistake: i, isError, text: schemaErrors.has(i) ? undefined : normal(text) });
  }
  await call("get_mindmap", { mindmapId });
  const other = await call("create_mindmap", { title: "Other", initialPlan: [{ label: "Only" }] });
  await call("update_plan_status", { mindmapId: other.mindmapId, nodeId: other.nodes[0].id, status: "completed" });
  await call("list_mindmaps", { workspacePath: `${workspace}/` });
  await call("list_mindmaps", { workspacePath: "/nowhere" });
  writeFileSync(path.join(dir, "mm_damaged.json"), "{");
  const damaged = await server.call("get_mindmap", { mindmapId: "mm_damaged" });
  steps.push({ damaged: damaged.isError });
  await call("delete_mindmap", { mindmapId: other.mindmapId });
  await server.close();
  const claims = readdirSync(dir).filter((f) => f.endsWith(".claim"));
  steps.push({ files: readdirSync(dir).map(normal).sort(), claim: claims.map((f) => normal(readFileSync(path.join(dir, f), "utf8"))) });
  steps.push({ stored: JSON.parse(normal(readFileSync(path.join(dir, `${mindmapId}.json`), "utf8"))) });
  return steps;
}

const [fromNode, fromBlood] = await Promise.all([scenario(commands.node), scenario(commands.blood)]);
let differences = 0;
fromNode.forEach((step, i) => {
  try {
    assert.deepEqual(fromBlood[i], step);
  } catch (err) {
    differences++;
    console.log(`step ${i} (${step.name ?? Object.keys(step)}) differs:\n${err.message.slice(0, 1500)}\n`);
  }
});
console.log(`${fromNode.length - differences} of ${fromNode.length} steps give the same answer`);

/* Both servers change one mindmap at the same time, in one data directory: nothing may be lost. */
const shared = temp("shared");
const [a, b, c, d] = [commands.node, commands.blood, commands.blood, commands.node].map((command) => start(command, shared));
await Promise.all([a, b, c, d].map((s) => s.open()));
const { mindmapId } = JSON.parse((await a.call("create_mindmap", { title: "Shared", initialPlan: [{ label: "One" }] })).text);
// Fields this trial has no tool for must survive it.
await a.call("write_handoff", { mindmapId, outcome: "kept", toSettle: [{ text: "t" }], choices: [] });
await a.call("map_architecture", { mindmapId, nodes: [{ key: "p", label: "P" }, { key: "q", label: "Q" }], links: [{ from: "p", to: "q", label: "calls" }] });
const EACH = 50;
const failures = [];
await Promise.all(
  [a, b, c, d].map(async (server, who) => {
    for (let i = 0; i < EACH; i++) {
      const { text, isError } = await server.call("add_node", { mindmapId, parentId: "root", label: `${who}-${i}` });
      if (isError) failures.push(text);
    }
  }),
);
const viaNode = JSON.parse((await a.call("get_mindmap", { mindmapId })).text);
const viaBlood = JSON.parse((await b.call("get_mindmap", { mindmapId })).text);
assert.deepEqual(viaBlood, viaNode);
const added = Object.values(viaNode.nodes).filter((n) => /^\d-\d+$/.test(n.label)).length;
console.log(`shared mindmap: ${added} of ${EACH * 4} changes kept, ${failures.length} failed, handoff ${viaNode.handoff ? "kept" : "LOST"}, ${viaNode.links.length} link(s)`);
await Promise.all([a, b, c, d].map((s) => s.close()));
console.log(`left behind: ${readdirSync(shared).filter((f) => !f.endsWith(".json")).join(", ") || "nothing"}`);
process.exitCode = differences || failures.length || added !== EACH * 4 ? 1 : 0;
