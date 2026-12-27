import { describe, expect, it } from "bun:test";
import { boardSteps } from "../src/model/board-steps.js";
import type { TaskStatus } from "../src/model/kinds.js";
import { NodeId, Timestamp, type MindmapDocument } from "../src/model/schema.js";
import { addChild, emptyDoc } from "./fixtures.js";

function planOf(...statuses: TaskStatus[]): MindmapDocument {
  const doc = emptyDoc();
  statuses.forEach((status, i) => addChild(doc, { type: "task", label: `T${i}`, status, id: `t${i}` }));
  return doc;
}

const done = (n: number): TaskStatus[] => Array.from({ length: n }, () => "completed");
const planned = (n: number): TaskStatus[] => Array.from({ length: n }, () => "planned");

describe("boardSteps", () => {
  it("says when the current step got blocked, whatever was edited on it since", () => {
    const doc = planOf("blocked");
    const nodeId = NodeId.parse("t0");
    const entry = (minute: number, status?: TaskStatus) => ({ timestamp: Timestamp.parse(`2026-01-01T00:0${minute}:00.000Z`), message: "x", nodeId, ...(status ? { status } : {}) });
    expect(boardSteps(doc)?.blockedAt).toBe(doc.nodes[nodeId]?.updatedAt); // the log has nothing on it
    doc.activityLog = [entry(6), entry(5, "blocked"), entry(4, "blocked"), entry(3, "in_progress"), entry(2, "blocked")];
    expect(boardSteps(doc)?.blockedAt).toBe("2026-01-01T00:04:00.000Z");
    expect(boardSteps(planOf("in_progress"))?.blockedAt).toBeUndefined();
  });

  const labels = (doc: MindmapDocument) => boardSteps(doc)?.shown.map((s) => s.label);

  it("shows the steps around the current one and counts the rest", () => {
    const steps = boardSteps(planOf(...done(5), "in_progress", ...planned(6)));
    expect(steps?.shown.map((s) => s.label)).toEqual(["T4", "T5", "T6", "T7"]);
    expect([steps?.earlier, steps?.current, steps?.later]).toEqual([4, boardSteps(planOf(...done(5), "in_progress"))?.current, 4]);
  });

  it("puts a blocked step before one in progress, and never counts a single step", () => {
    expect(String(boardSteps(planOf("in_progress", "completed", "blocked"))?.current)).toBe("t2");
    const one = boardSteps(planOf("completed", "completed", "in_progress", ...planned(3)));
    expect([one?.earlier, one?.later, one?.shown.length]).toEqual([0, 0, 6]);
  });

  it("keeps the last steps of a finished plan, lists nested tasks in order, and has nothing for no tasks", () => {
    expect(labels(planOf(...done(9)))).toEqual(["T5", "T6", "T7", "T8"]);
    const nested = planOf("completed", "planned");
    addChild(nested, { type: "task", label: "Sub", status: "completed", id: "sub", parent: Object.values(nested.nodes).find((n) => n.label === "T0")?.id });
    expect(labels(nested)).toEqual(["T0", "Sub", "T1"]);
    expect(boardSteps(emptyDoc())).toBeUndefined();
  });
});
