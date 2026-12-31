import { describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { MindmapListItem } from "../src/model/schema.js";
import * as store from "../src/store.js";
import { headerMark, serverClass } from "../viewer/server-mark.js";
import { emptyDoc } from "./fixtures.js";

// The mark reads only these two fields, so the cast can leave out the rest.
const listed = (server?: string, archivedAt?: string) => ({ ...(server ? { server } : {}), ...(archivedAt ? { archivedAt } : {}) }) as MindmapListItem;

describe("the Blood server's mark in the viewer", () => {
  it("is about the open session, whatever the others are", () => {
    expect(headerMark(listed("blood"), []).shown).toBe(true);
    expect(headerMark(listed(), [listed("blood")]).shown).toBe(false);
    expect([serverClass(listed("blood")), serverClass(listed()), serverClass(undefined)]).toEqual(["by-blood", "by-node", "by-node"]);
  });

  it("counts the sessions on the overview, without archived ones", () => {
    expect(headerMark(null, [listed("blood"), listed(), listed("blood", "2026-01-01T00:00:00.000Z")])).toMatchObject({ shown: true, title: expect.stringContaining("1 of 2 sessions") });
    expect(headerMark(null, [listed(), listed("blood", "2026-01-01T00:00:00.000Z")]).shown).toBe(false);
  });
});

describe("which server a session was recorded by", () => {
  it("stays through the viewer's own saves, and goes once the Node server saves", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-server-mark-"));
    const saved = process.env.SYNAPSE_DATA_DIR;
    process.env.SYNAPSE_DATA_DIR = dir;
    try {
      const doc = { ...emptyDoc("mm_mark", "Mark"), server: "blood" };
      await store.save(doc);
      await store.setArchived(doc.id, true);
      expect((await store.list()).mindmaps[0]?.server).toBe("blood");
      // In a process of its own, as that is what an agent's server is.
      const code = `const s = await import(${JSON.stringify(fileURLToPath(new URL("../src/store.ts", import.meta.url)))}); s.servesAgents(); await s.update("mm_mark", (d) => { d.title = "Changed"; });`;
      const { exitCode, stderr } = Bun.spawnSync(["bun", "-e", code], { env: { ...process.env, SYNAPSE_DATA_DIR: dir } });
      expect([exitCode, stderr.toString()]).toEqual([0, ""]);
      expect(JSON.parse(await readFile(store.mindmapFile(doc.id), "utf-8"))).toMatchObject({ title: "Changed" });
      expect((await store.load(doc.id))?.server).toBeUndefined();
    } finally {
      if (saved === undefined) delete process.env.SYNAPSE_DATA_DIR;
      else process.env.SYNAPSE_DATA_DIR = saved;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
