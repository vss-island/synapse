import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { retype } from "../src/model/node.js";
import { combineTouches, mergeChanges } from "../src/model/file-stats.js";
import { FileTouch, MindmapDocument, MindmapId, NodeId, now } from "../src/model/schema.js";
import * as store from "../src/store.js";
import { tools } from "../src/tools.js";
import { VERSION, isNewer } from "../src/version.js";
import { checkoutAt } from "../src/watcher.js";
import { addChild, emptyDoc } from "./fixtures.js";

const NEWER = "999.0.0";

/** `value` with a field no version knows added to every object in it, except the maps keyed by ID. */
function fromTheFuture(value: unknown, isMap = false): unknown {
  if (Array.isArray(value)) return value.map((item) => fromTheFuture(item));
  if (typeof value !== "object" || value === null) return value;
  const fields = Object.entries(value).map(([key, field]) => [key, fromTheFuture(field, key === "nodes")]);
  return { ...Object.fromEntries(fields), ...(isMap ? {} : { future: { kept: true } }) };
}

const countFuture = (value: unknown): number => JSON.stringify(value).split('"future"').length - 1;

describe("sharing the data directory with a newer version", () => {
  let tmpDir: string;
  const savedDataDir = process.env.SYNAPSE_DATA_DIR;
  const file = (id: string) => path.join(tmpDir, `${id}.json`);
  const onDisk = async (id: string): Promise<unknown> => JSON.parse(await readFile(file(id), "utf-8"));

  beforeAll(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "synapse-newer-test-"));
    process.env.SYNAPSE_DATA_DIR = tmpDir;
  });

  afterAll(async () => {
    if (savedDataDir === undefined) delete process.env.SYNAPSE_DATA_DIR;
    else process.env.SYNAPSE_DATA_DIR = savedDataDir;
    await rm(tmpDir, { recursive: true, force: true });
  });

  /** A session with one of everything, as a newer version would have saved it. */
  async function saveFromTheFuture(id: string): Promise<unknown> {
    const doc = emptyDoc(id, "Shared");
    const at = now();
    const step = addChild(doc, {
      id: "step",
      type: "task",
      label: "Step",
      files: [
        { path: "a.ts", action: "modify", timestamp: at, changes: [{ kind: "add", symbol: "a" }, { kind: "rename", symbol: "b", previousSymbol: "c" }] },
        { path: "b.ts", action: "read", timestamp: at },
        { path: "c.ts", action: "rename", previousPath: "d.ts", timestamp: at, changes: [] },
      ],
    });
    addChild(doc, { id: "concept", type: "component", label: "Part" });
    addChild(doc, { id: "note", type: "note", label: "Note" });
    doc.checkout = { root: "/repo", prefix: "" };
    store.recordActivity(doc, "Something", { nodeId: step.id });
    const json = MindmapDocument.parse({
      ...doc,
      savedBy: NEWER,
      links: [{ id: "l_1", from: "step", to: "concept", label: "uses", style: "solid" }],
      handoff: { writtenAt: at, outcome: "Done", toSettle: [{ text: "A" }], choices: [{ text: "B" }], readFirst: [{ path: "a.ts" }] },
    });
    const future: unknown = JSON.parse(JSON.stringify(fromTheFuture(json)));
    await writeFile(file(id), JSON.stringify(future));
    return future;
  }

  it("keeps every field it doesn't know when it saves a session", async () => {
    const before = await saveFromTheFuture("mm_fields");
    const id = MindmapId.parse("mm_fields");
    await store.update(id, (doc) => void (doc.title = "Renamed"));
    expect(await onDisk("mm_fields")).toMatchObject({ ...(before as object), title: "Renamed", updatedAt: expect.any(String) });

    await store.setArchived(id, true);
    expect(countFuture(await onDisk("mm_fields"))).toBe(countFuture(before));
  });

  it("keeps them when a tool changes what they're on", async () => {
    const before = await saveFromTheFuture("mm_tools");
    const call = async (name: string, args: object) => {
      const result = await tools.find((t) => t.name === name)!.handler({ mindmapId: "mm_tools", ...args });
      expect(result.isError).toBeUndefined();
    };
    await call("log_file_touch", { nodeId: "step", path: "a.ts", action: "modify", changes: [{ kind: "add", symbol: "a", detail: "Again" }] });
    await call("update_node", { nodeId: "step", type: "note" });
    expect(countFuture(await onDisk("mm_tools"))).toBe(countFuture(before));
  });

  it("doesn't save fields an agent makes up", async () => {
    await store.save(emptyDoc("mm_input"));
    const change = { kind: "add", symbol: "a", madeUp: 1 };
    const result = await tools.find((t) => t.name === "log_file_touch")!.handler({ mindmapId: "mm_input", path: "a.ts", madeUp: 1, changes: [change] });
    expect(result.isError).toBeUndefined();
    const saved = JSON.stringify(await onDisk("mm_input"));
    expect(saved).toContain('"changes":[{"kind":"add","symbol":"a"}]');
    expect(saved).not.toContain("madeUp");
  });

  it("keeps what it doesn't know about a checkout when it syncs from git", async () => {
    const repo = path.join(tmpDir, "repo");
    await mkdir(repo);
    execFileSync("git", ["init", "-q"], { cwd: repo });
    await writeFile(path.join(repo, "a.ts"), "x");
    const doc = emptyDoc("mm_sync");
    const checkout = { ...(await checkoutAt(repo))!, nested: ["gone"], future: 1 };
    await store.save({ ...doc, workspacePath: repo, checkout });
    const result = await tools.find((t) => t.name === "sync_git_status")!.handler({ mindmapId: "mm_sync" });
    expect(result.isError).toBeUndefined();
    expect(await onDisk("mm_sync")).toMatchObject({ checkout: { root: checkout.root, future: 1 } });
    expect(await onDisk("mm_sync")).not.toHaveProperty("checkout.nested");
  });

  it("records the newest version that saved a session", async () => {
    await store.save(emptyDoc("mm_stamp"));
    expect(await onDisk("mm_stamp")).toMatchObject({ savedBy: VERSION });
    await saveFromTheFuture("mm_stamp");
    await store.update(MindmapId.parse("mm_stamp"), (doc) => void (doc.title = "Older touch"));
    expect(await onDisk("mm_stamp")).toMatchObject({ savedBy: NEWER, title: "Older touch" });

    await writeFile(file("mm_stamp"), JSON.stringify({ ...emptyDoc("mm_stamp"), savedBy: "999-not-a-version" }));
    await store.update(MindmapId.parse("mm_stamp"), (doc) => void (doc.title = "Fixed"));
    expect(await onDisk("mm_stamp")).toMatchObject({ savedBy: VERSION });
  });

  it("doesn't rewrite a session only to record its version", async () => {
    const text = JSON.stringify(emptyDoc("mm_idle"));
    await writeFile(file("mm_idle"), text);
    await store.update(MindmapId.parse("mm_idle"), () => {});
    expect(await readFile(file("mm_idle"), "utf-8")).toBe(text);
  });

  it("says to update when a newer version saved something it can't read, and leaves the file alone", async () => {
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      const doc = emptyDoc("mm_newer");
      const root = { ...doc.nodes[NodeId.parse("root")], children: ["m"] };
      const text = JSON.stringify({ ...doc, savedBy: NEWER, nodes: { root, m: { ...root, id: "m", type: "milestone", parent: "root", children: [] } } });
      await writeFile(file("mm_newer"), text);
      const summary = await store.summaryOf("mm_newer");
      expect(summary).toMatchObject({ id: "mm_newer", newerVersion: NEWER, error: expect.stringContaining("Update Synapse") });
      const update = store.update(MindmapId.parse("mm_newer"), (d) => void (d.title = "x"));
      expect(update).rejects.toThrow("Update Synapse");
      await update.catch(() => {});
      expect(await readFile(file("mm_newer"), "utf-8")).toBe(text);

      const id = MindmapId.parse("mm_newer");
      const removal = store.remove(id, { keepNewer: true });
      expect(removal).rejects.toThrow("Update Synapse");
      await removal.catch(() => {});
      expect(await readFile(file("mm_newer"), "utf-8")).toBe(text);
      expect(await store.remove(id)).toBe(true);

      await writeFile(file("mm_odd"), JSON.stringify({ savedBy: "999.0.0 <b>not a version</b>" }));
      expect(await store.summaryOf("mm_odd")).not.toHaveProperty("newerVersion");
      await writeFile(file("mm_damaged"), JSON.stringify({ savedBy: VERSION }));
      expect(await store.summaryOf("mm_damaged")).not.toHaveProperty("newerVersion");
    } finally {
      errors.mockRestore();
    }
  });
});

describe("isNewer", () => {
  it("compares versions by number", () => {
    expect(isNewer("1.10.0", "1.9.9")).toBe(true);
    expect(isNewer("2.0.0", "1.99.0")).toBe(true);
    expect(isNewer("1.8.0", "1.8.0")).toBe(false);
    expect(isNewer("1.7.9", "1.8.0")).toBe(false);
    expect(isNewer("nonsense", "1.8.0")).toBe(false);
  });
});

describe("fields of a newer version", () => {
  const at = now();
  const touch = (fields: object) => FileTouch.parse({ path: "a.ts", timestamp: at, changes: [], ...fields });

  it("survive a merge, without reviving a known field that the merge drops", () => {
    const merged = combineTouches(touch({ action: "rename", previousPath: "b.ts", future: 1 }), touch({ action: "delete" }));
    expect(merged).toMatchObject({ action: "delete", future: 1 });
    expect(merged).not.toHaveProperty("previousPath");
    expect(combineTouches(touch({ action: "modify", future: 1 }), touch({ action: "read", later: 2 }))).toMatchObject({ action: "modify", future: 1, later: 2 });
    const earlier = { kind: "add" as const, symbol: "a", future: 1 };
    expect(mergeChanges([earlier], [{ kind: "add", symbol: "a", detail: "x" }])).toEqual([{ ...earlier, detail: "x" }]);
  });

  it("survive a change of type, while a status goes with the task", () => {
    const doc = emptyDoc();
    const task = Object.assign(addChild(doc, { type: "task", label: "T", status: "blocked" }), { future: 1 });
    const note = retype(task, "note");
    expect(note).toMatchObject({ type: "note", label: "T", future: 1 });
    expect(note).not.toHaveProperty("status");
  });
});
