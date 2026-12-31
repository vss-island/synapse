/**
 * Gives both servers the same calls and compares every answer and every stored mindmap, then how they wait for
 * an answer and how they stop. Last, lets them share one mindmap.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { commandOf, start } from "./client.mjs";

const commands = { node: commandOf("NODE_SERVER"), blood: commandOf("BLOOD_SERVER") };
const temp = (name) => realpathSync(mkdtempSync(path.join(os.tmpdir(), `synapse-${name}-`)));

const workspace = temp("workspace");
execFileSync("git", ["init", "-q", workspace]);

/** Random ids become n1, n2… in the order they appear; times become "T". The Blood server's mark is checked at the end. */
function normalizer() {
  const ids = new Map();
  return (text) =>
    text
      .replace(/\b(mm|n|l|q)_[A-Za-z0-9_-]{6,10}(?![A-Za-z0-9_-])/g, (id) => ids.get(id) ?? (ids.set(id, `${id.split("_")[0]}#${ids.size + 1}`), ids.get(id)))
      .replace(/"server": ?"blood",\s*/g, "")
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "T");
}

async function calls(command) {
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

/** The other tools, a file a newer version wrote, and prompts. */
async function otherTools(command) {
  const dir = temp("data");
  const repo = temp("repo");
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
  git("init", "-q");
  for (const name of ["kept.ts", "old name.ts", "gone.ts"]) writeFileSync(path.join(repo, name), `${name}\n`.repeat(9));
  git("add", ".");
  git("commit", "-qm", "first");
  const server = start(command, dir);
  const clean = normalizer();
  const normal = (text) => clean(text.replaceAll(repo, "REPO"));
  const steps = [];
  const call = async (name, args) => {
    const { text, isError } = await server.call(name, args);
    // The wording of a schema error differs.
    let answer = isError && /^(MCP error -32602|Invalid input)/.test(text) ? "invalid" : normal(text);
    try {
      answer = JSON.parse(answer);
      // The Node server stores link_nodes' mindmapId in the link too, by accident.
      for (const link of answer.links ?? []) delete link.mindmapId;
    } catch {}
    steps.push({ name, args: normal(JSON.stringify(args)), isError, answer });
    return !isError && text.startsWith("{") ? JSON.parse(text) : undefined;
  };
  await server.open();
  steps.push({ prompts: (await server.request("prompts/list", {})).result.prompts });
  for (const args of [{}, { task: "Fix it", workspacePath: "/work/a b" }]) {
    steps.push({ prompt: (await server.request("prompts/get", { name: "track-coding-plan", arguments: args })).result.messages });
  }
  const { mindmapId, nodes } = await call("create_mindmap", { title: "Tools", workspacePath: repo, initialPlan: [{ label: "One", status: "in_progress", children: [{ label: "Sub" }] }, { label: "Two" }] });
  const [one, sub, two] = nodes.map((n) => n.id);
  const on = (name, args) => call(name, { mindmapId, ...args });

  await on("map_architecture", {
    parentId: one,
    nodes: [
      { key: "api", label: "API", files: [{ path: "src/api.ts", action: "read" }] },
      { key: "db", label: "DB", parentKey: "api", type: "data_flow", notes: "n" },
      { key: "why", label: "Why", type: "decision" },
    ],
    links: [{ from: "api", to: "db", label: "reads", style: "animated" }, { from: "why", to: two, label: "explains", notes: "because" }],
  });
  await on("map_architecture", { nodes: [{ key: "a", label: "A", parentKey: "missing" }] });
  await on("map_architecture", { nodes: [{ key: "a", label: "A", parentKey: "b" }, { key: "b", label: "B", parentKey: "a" }] });
  await on("map_architecture", { nodes: [{ key: "a", label: "A" }, { key: "a", label: "B" }] });
  await on("link_nodes", { from: sub, to: two, label: " calls " });
  await on("link_nodes", { from: sub, to: two, label: "calls", style: "dashed", notes: "again" });
  await on("link_nodes", { from: sub, to: sub, label: "self" });
  await on("link_nodes", { from: sub, to: "n_missing", label: "x" });
  await on("unlink_nodes", { from: sub, to: two, label: "calls" });
  await on("unlink_nodes", { from: sub, to: two });
  await on("unlink_nodes", {});
  await on("unlink_nodes", { linkId: "l_missing" });
  await on("update_node", { nodeId: sub, label: " Renamed ", notes: "Some\nnotes", files: [{ path: "a.ts", action: "create" }, { path: "b.ts" }] });
  await on("update_node", { nodeId: sub, removeFiles: ["a.ts", "none.ts"], status: "completed" });
  await on("update_node", { nodeId: sub, type: "note" });
  await on("update_node", { nodeId: sub, type: "code" });
  await on("update_node", { nodeId: sub, parentId: two });
  await on("update_node", { nodeId: two, parentId: sub });
  await on("update_node", { nodeId: "root", parentId: sub });
  await on("update_node", { nodeId: "root", label: "Root", status: "completed" });
  await on("update_node", { nodeId: sub });

  writeFileSync(path.join(repo, "kept.ts"), "changed\n");
  writeFileSync(path.join(repo, "ünï “new”.ts"), "new\n");
  git("mv", "old name.ts", "new name.ts");
  git("rm", "-q", "gone.ts");
  await on("sync_git_status", {});
  await on("sync_git_status", { targetNodeId: two, workspacePath: repo });
  await on("sync_git_status", { workspacePath: "/nowhere" });
  await on("write_handoff", {
    outcome: "Did it.",
    toSettle: [{ text: "Which one?", detail: "a\nb", nodeId: two }],
    choices: [{ text: "This", insteadOf: "That" }],
    readFirst: [{ path: "src/api.ts", why: "the point" }],
  });
  await on("write_handoff", { outcome: "x", toSettle: [{ text: "t", nodeId: "n_missing" }], choices: [] });
  await on("write_handoff", { outcome: "x".repeat(5000), toSettle: [], choices: [] });
  await on("update_plan_status", { nodeId: two, status: "in_progress" });
  for (const format of ["mermaid", "mermaid-flowchart", "text", "json"]) await on("render_mindmap", { format });
  await on("get_plan_summary", {});
  await on("remove_node", { nodeId: one });
  await on("remove_node", { nodeId: "root" });
  await on("render_mindmap", { format: "text" });

  // A file from a newer version of the same format: its fields stay, wherever they are.
  const file = path.join(dir, `${mindmapId}.json`);
  const doc = JSON.parse(readFileSync(file, "utf8"));
  Object.assign(doc, { savedBy: "99.0.0", topNew: { a: [1, 2.5, "$x"] } });
  doc.nodes[two].nodeNew = "ü \\ \"";
  for (const touch of doc.nodes[two].files) touch.touchNew = [true, null];
  doc.handoff.handoffNew = 1;
  Object.assign(doc.handoff.toSettle[0], { pointNew: 1e21, insteadOf: { odd: 1 } });
  doc.activityLog[0].entryNew = {};
  writeFileSync(file, JSON.stringify(doc));
  await on("log_file_touch", { nodeId: two, path: "kept.ts", action: "modify", summary: "more" });
  await on("get_mindmap", {});
  // A kind of node this version doesn't know.
  const later = JSON.parse(readFileSync(file, "utf8"));
  // A field that another kind of node or touch has is unknown on this one, so it stays too.
  const note = Object.values(doc.nodes).find((n) => n.type === "note" || n.type === "decision" || n.type === "component");
  Object.assign(note ?? {}, { status: { odd: true }, files: [{ path: "odd.ts", action: "read", timestamp: doc.updatedAt, changes: "odd" }] });
  writeFileSync(file, JSON.stringify(doc));
  await on("add_node", { parentId: "root", label: "beside it", type: "note" });
  await on("get_mindmap", {});
  await on("unlink_nodes", { from: "root", to: two, label: null });
  // Such a field gives way when the node or the touch becomes one that has it.
  if (note) {
    await on("update_node", { nodeId: note.id, type: "task", status: "planned" });
    await on("log_file_touch", { nodeId: note.id, path: "odd.ts", action: "modify", changes: [{ kind: "add", symbol: "f" }] });
    await on("get_mindmap", {});
  }
  later.nodes[two].type = "hologram";
  later.savedBy = "99.0.0";
  writeFileSync(file, JSON.stringify(later));
  await on("get_mindmap", {});
  await on("add_node", { parentId: "root", label: "x" });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), later);
  writeFileSync(file, JSON.stringify({ ...doc, archivedAt: "2026-01-01T00:00:00.000Z" }));
  await call("list_mindmaps", {});
  await call("list_mindmaps", { includeArchived: true });
  await server.close();
  const stored = JSON.parse(normal(readFileSync(file, "utf8")));
  for (const link of stored.links) delete link.mindmapId;
  steps.push({ stored });
  return steps;
}

/** What a user does in the viewer: answers the question a task is waiting on. */
function sendAnswer(dir, mindmapId, answer) {
  const file = path.join(dir, `${mindmapId}.questions`);
  const questions = JSON.parse(readFileSync(file, "utf8"));
  for (const q of Object.values(questions)) q.answer = answer;
  // Never half written, as the viewer does it: a server may be reading it.
  writeFileSync(`${file}.tmp`, JSON.stringify(questions));
  renameSync(`${file}.tmp`, file);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await sleep(25);
  }
  throw new Error(`${what} didn't happen`);
}

/** wait_for_answer, and what each way of stopping leaves behind. */
async function waiting(command) {
  const steps = [];
  const stop = {
    eof: (server) => server.child.stdin.end(),
    SIGTERM: (server) => server.child.kill("SIGTERM"),
    SIGINT: (server) => server.child.kill("SIGINT"),
  };
  await Promise.all(
    ["answered", "moved", "cancelled", "refused", ...Object.keys(stop)].map(async (how, at) => {
      const dir = temp("data");
      const server = start(command, dir);
      const normal = normalizer();
      const show = ({ text }) => normal(text);
      const read = (name) => (existsSync(path.join(dir, name)) ? normal(readFileSync(path.join(dir, name), "utf8").replace(/"(pid|call)":("[^"]*"|\d+)/g, '"$1":0')) : undefined);
      await server.open();
      const made = JSON.parse((await server.call("create_mindmap", { title: "Wait", initialPlan: [{ label: "Ask", status: "in_progress" }, { label: "Note", type: "note" }] })).text);
      const mindmapId = made.mindmapId;
      const [ask, note] = made.nodes.map((n) => n.id);
      normal(`${mindmapId} ${ask} ${note}`);
      const questions = `${mindmapId}.questions`;
      const wait = (question = "Which key?", nodeId = ask, extra) => server.call("wait_for_answer", { mindmapId, nodeId, question }, extra);
      const asked = (question = "Which key?") => until("asking", () => JSON.parse(readFileSync(path.join(dir, `${mindmapId}.json`), "utf8")).nodes[ask].notes === question);
      const seen = [];
      steps[at] = { how, seen };
      if (how === "refused") {
        seen.push(show(await wait("Q", note)), show(await wait("Q", "n_missing")), (await wait("  ")).isError, (await wait("x".repeat(4001))).isError);
        seen.push(show(await server.call("wait_for_answer", { mindmapId: "mm_missing1", nodeId: "x", question: "Q" })), read(questions));
      } else {
        const waiting = wait(undefined, undefined, { _meta: { progressToken: 7 } });
        const requestId = server.lastId();
        await asked();
        seen.push(read(questions));
        // Other calls go on meanwhile.
        seen.push(show(await server.call("get_plan_summary", { mindmapId })));
        if (how === "answered") {
          sendAnswer(dir, mindmapId, `staging 🔑\n${"é".repeat(250)}`);
          seen.push(show(await waiting), read(questions));
          const again = wait("And now?");
          await asked("And now?");
          seen.push(read(questions));
          sendAnswer(dir, mindmapId, "ok");
          seen.push(show(await again));
        } else if (how === "moved") {
          await server.call("update_plan_status", { mindmapId, nodeId: ask, status: "completed" });
          seen.push(show(await waiting), read(questions));
        } else if (how === "cancelled") {
          server.send({ method: "notifications/cancelled", params: { requestId } });
          await until("letting go", () => !/"pid"/.test(readFileSync(path.join(dir, questions), "utf8")));
          sendAnswer(dir, mindmapId, "late");
          seen.push(show(await wait()), read(questions));
        } else {
          stop[how](server);
          await Promise.race([server.exited, sleep(3000).then(() => server.child.kill("SIGKILL"))]);
          await server.exited;
          seen.push(read(questions));
        }
      }
      seen.push(JSON.parse(read(`${mindmapId}.json`)));
      if (server.child.exitCode === null && server.child.signalCode === null) await server.close();
      seen.push(server.child.exitCode, readdirSync(dir).map(normal).sort());
    }),
  );
  return steps;
}

/** The mindmap can't be saved after an answer arrived: a limit on file size lets only the small questions file through. */
async function unsaved([program, ...args]) {
  const dir = temp("data");
  const normal = normalizer();
  const first = start([program, ...args], dir);
  await first.open();
  const made = JSON.parse((await first.call("create_mindmap", { title: "Full", initialPlan: [{ label: "Ask", notes: "n".repeat(400_000) }, { label: "Other", notes: "n".repeat(400_000) }] })).text);
  const { mindmapId } = made;
  const nodeId = made.nodes[0].id;
  normal(`${mindmapId} ${nodeId}`);
  const question = "Which key?";
  await first.call("update_plan_status", { mindmapId, nodeId, status: "blocked", notes: question });
  await first.close();
  const file = path.join(dir, `${mindmapId}.questions`);
  const stored = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8"))[nodeId] : undefined);

  // Ignoring the signal turns going over the limit into a failed write.
  const limited = start(["bash", "-c", 'trap "" XFSZ; ulimit -f 100; exec "$@"', "limited", program, ...args], dir);
  await limited.open();
  const failing = limited.call("wait_for_answer", { mindmapId, nodeId, question });
  await until("asking", stored);
  sendAnswer(dir, mindmapId, "staging");
  const { isError } = await failing;
  assert.ok(isError, "saving the mindmap should have failed");
  const { answer, deliveredAt, pid, until: open } = stored() ?? {};
  await limited.close();
  const next = start([program, ...args], dir);
  await next.open();
  const { text } = await next.call("wait_for_answer", { mindmapId, nodeId, question });
  await next.close();
  assert.equal(JSON.parse(text).answer, "staging");
  return [{ name: "unsaved", isError, answer, deliveredAt, pid, closed: open <= new Date().toISOString(), text: normal(text) }];
}

let differences = 0;
const run = async (scenario) => ({ scenario, fromNode: await scenario(commands.node), fromBlood: await scenario(commands.blood) });
for (const { scenario, fromNode, fromBlood } of await Promise.all([calls, otherTools, waiting, unsaved].map(run))) {
  let different = 0;
  fromNode.forEach((step, i) => {
    try {
      assert.deepEqual(fromBlood[i], step);
    } catch (err) {
      different++;
      console.log(`${scenario.name}, step ${i} (${step.name ?? step.how ?? Object.keys(step)}) differs:\n${err.message.slice(0, 1800)}\n`);
    }
  });
  differences += different;
  console.log(`${scenario.name}: ${fromNode.length - different} of ${fromNode.length} steps give the same answer`);
}

/* Both servers change one mindmap at the same time, in one data directory: nothing may be lost. */
const shared = temp("shared");
const [a, b, c, d] = [commands.node, commands.blood, commands.blood, commands.node].map((command) => start(command, shared));
await Promise.all([a, b, c, d].map((s) => s.open()));
const { mindmapId } = JSON.parse((await a.call("create_mindmap", { title: "Shared", initialPlan: [{ label: "One" }] })).text);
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
// The viewer marks the sessions whose last change came from the Blood server.
const serverAfter = async (server) => {
  await server.call("add_node", { mindmapId, parentId: "root", label: "Whose" });
  return JSON.parse(readFileSync(path.join(shared, `${mindmapId}.json`), "utf8")).server;
};
assert.equal(await serverAfter(b), "blood");
assert.equal(await serverAfter(a), undefined);
await Promise.all([a, b, c, d].map((s) => s.close()));
const leftBehind = readdirSync(shared).filter((f) => !f.endsWith(".json"));
console.log(`left behind: ${leftBehind.join(", ") || "nothing"}`);
assert.deepEqual(leftBehind, []);
assert.equal(viaNode.handoff?.outcome, "kept");
assert.deepEqual(viaNode.links.map((l) => l.label), ["calls"]);
process.exitCode = differences || failures.length || added !== EACH * 4 ? 1 : 0;
