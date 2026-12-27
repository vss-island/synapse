import { describe, expect, it } from "bun:test";
import { MindmapId, NodeId, type MindmapListItem } from "../src/model/schema.js";
import { attentionChange, blockedSince, byNeed, CHECK_WITHIN_MS, isStalled, laneOf, needsCheck, parseOverviewRepo, repoKey, sessionsByLane, STALLED_AFTER_MS, tabTitle, type Known } from "../viewer/agent-lanes.js";
import { IDLE_AFTER_MS } from "../viewer/session-filter.js";

const UPDATED = "2026-10-30T12:00:00.000Z";
const NOW = new Date(UPDATED).getTime() + 60_000;

function session(id: string, fields: Partial<MindmapListItem> = {}): MindmapListItem {
  const counts = { nodeCount: 1, completedTasks: 0, totalTasks: 2, blockedTasks: 0, fileCount: 0, loggedFileCount: 0, searchText: "" };
  return { id: MindmapId.parse(id), title: id, updatedAt: UPDATED, createdAt: UPDATED, ...counts, ...fields };
}

const UNKNOWN: Known = { seen: undefined, checkedAt: undefined };
const LATER = "2026-10-30T12:05:00.000Z";

describe("overview lanes", () => {
  it("puts a blocked session in front of you, whatever else it is doing", () => {
    expect(laneOf(session("mm_a", { blockedTasks: 1, activeTask: "Other" }), UNKNOWN, NOW)).toBe("needs");
    expect(laneOf(session("mm_a", { activeTask: "Doing" }), UNKNOWN, NOW)).toBe("running");
  });

  it("puts finished work in front of you until it's checked", () => {
    const done = session("mm_a", { completedTasks: 2 });
    expect(laneOf(done, UNKNOWN, NOW)).toBe("needs");
    expect(laneOf(done, { ...UNKNOWN, checkedAt: UPDATED }, NOW)).toBe("finished");
  });

  it("counts an agent between two steps as running, until it has gone quiet", () => {
    expect(laneOf(session("mm_a"), UNKNOWN, NOW)).toBe("running");
    expect(laneOf(session("mm_a"), UNKNOWN, Date.parse(UPDATED) + STALLED_AFTER_MS)).toBe("resting");
  });

  it("counts an active task nobody has touched for a day as paused, not running", () => {
    expect(laneOf(session("mm_a", { activeTask: "Doing" }), UNKNOWN, NOW + IDLE_AFTER_MS)).toBe("resting");
  });

  it("notices a working agent that has gone quiet, but not a blocked, finished or abandoned one", () => {
    const at = Date.parse(UPDATED) + STALLED_AFTER_MS;
    expect(isStalled(session("mm_a", { activeTask: "Doing" }), at - 1)).toBe(false);
    expect(isStalled(session("mm_a", { activeTask: "Doing" }), at)).toBe(true);
    expect(isStalled(session("mm_a", { activeTask: "Doing", blockedTasks: 1 }), at)).toBe(false);
    expect(isStalled(session("mm_a", { completedTasks: 2 }), at)).toBe(false);
    expect(isStalled(session("mm_a", { activeTask: "Doing" }), Date.parse(UPDATED) + IDLE_AFTER_MS + 1)).toBe(false);
  });

  it("leaves archived sessions off the board and keeps each lane in the order given", () => {
    const lanes = sessionsByLane(
      [
        session("mm_new", { activeTask: "A" }),
        session("mm_old", { activeTask: "B" }),
        session("mm_archived", { activeTask: "C", archivedAt: UPDATED }),
      ],
      () => UNKNOWN,
      NOW,
    );
    expect(lanes.running.map((s): string => s.id)).toEqual(["mm_new", "mm_old"]);
    expect([...lanes.needs, ...lanes.resting, ...lanes.finished]).toEqual([]);
  });
});

describe("attention changes", () => {
  it("speaks up when a session gets a newly blocked task, naming it", () => {
    expect(attentionChange(session("mm_a"), session("mm_a", { blockedTasks: 1, blockedTask: "Deploy" }))).toEqual({ kind: "blocked", task: "Deploy" });
    expect(attentionChange(session("mm_a", { blockedTasks: 1 }), session("mm_a", { blockedTasks: 2 }))).toEqual({ kind: "blocked" });
  });

  it("speaks up when the last task completes", () => {
    expect(attentionChange(session("mm_a", { completedTasks: 1 }), session("mm_a", { completedTasks: 2 }))).toEqual({ kind: "finished" });
  });

  it("stays quiet about new, archived, unchanged and recovering sessions", () => {
    expect(attentionChange(undefined, session("mm_a", { blockedTasks: 1 }))).toBeNull();
    expect(attentionChange(session("mm_a"), session("mm_a", { blockedTasks: 1, archivedAt: UPDATED }))).toBeNull();
    expect(attentionChange(session("mm_a", { blockedTasks: 1 }), session("mm_a", { blockedTasks: 1 }))).toBeNull();
    expect(attentionChange(session("mm_a", { blockedTasks: 1 }), session("mm_a"))).toBeNull();
    expect(attentionChange(session("mm_a", { completedTasks: 2 }), session("mm_a", { completedTasks: 2 }))).toBeNull();
  });
});

describe("tab title", () => {
  it("counts the sessions that need you, but not archived ones", () => {
    expect(tabTitle("Synapse", [session("mm_a")])).toBe("Synapse");
    const blocked = [session("mm_a", { blockedTasks: 2 }), session("mm_b", { blockedTasks: 1 }), session("mm_c", { blockedTasks: 1, archivedAt: UPDATED })];
    expect(tabTitle("Synapse", blocked)).toBe("(2 blocked) Synapse");
  });
});

describe("work to check", () => {
  const looked = { at: UPDATED, nodes: {} };
  const done = session("mm_a", { completedTasks: 2 });
  const toSettle = session("mm_a", { completedTasks: 2, handoff: { written: true, settle: 2, notes: 0 } });

  it("is done with once you've opened it, until it changes", () => {
    expect(needsCheck(done, UNKNOWN, NOW)).toBe(true);
    expect(needsCheck(done, { ...UNKNOWN, seen: looked }, NOW)).toBe(false);
    expect(needsCheck({ ...done, updatedAt: LATER }, { ...UNKNOWN, seen: looked }, NOW)).toBe(true);
    expect(needsCheck(session("mm_a", { activeTask: "Doing" }), UNKNOWN, NOW)).toBe(false);
  });

  it("stays after opening while the agent left something to settle, until you mark it checked", () => {
    expect(needsCheck(toSettle, { ...UNKNOWN, seen: looked }, NOW)).toBe(true);
    expect(needsCheck(toSettle, { seen: looked, checkedAt: UPDATED }, NOW)).toBe(false);
    expect(needsCheck({ ...toSettle, updatedAt: LATER }, { seen: looked, checkedAt: UPDATED }, NOW)).toBe(true);
    // Risks it only noted on the map weren't put to you.
    expect(needsCheck({ ...toSettle, handoff: { written: false, settle: 2, notes: 0 } }, { ...UNKNOWN, seen: looked }, NOW)).toBe(false);
  });

  it("comes back when you take the mark back, though you've seen it", () => {
    expect(needsCheck(done, { seen: looked, checkedAt: null }, NOW)).toBe(true);
  });

  it("stops asking about old work you never opened, unless there's something to settle", () => {
    const later = Date.parse(UPDATED) + CHECK_WITHIN_MS + 1;
    expect(needsCheck(done, UNKNOWN, later)).toBe(false);
    expect(needsCheck(toSettle, UNKNOWN, later)).toBe(true);
  });
});

describe("the order of what needs you", () => {
  it("goes from a waiting agent to blocked steps to work to settle to the rest", () => {
    const items = [
      session("mm_done", { completedTasks: 2 }),
      session("mm_settle", { completedTasks: 2, handoff: { written: true, settle: 1, notes: 0 } }),
      session("mm_new", { blockedTasks: 1, updatedAt: LATER }),
      session("mm_old", { blockedTasks: 1 }),
      session("mm_asks", { blockedTasks: 1, updatedAt: LATER }),
    ];
    const ids = (pins: string[]) => byNeed(items, (s) => s.id === "mm_asks", pins).map((s): string => s.id);
    expect(ids([])).toEqual(["mm_asks", "mm_old", "mm_new", "mm_settle", "mm_done"]);
    expect(ids(["mm_done", "mm_new"])).toEqual(["mm_asks", "mm_new", "mm_old", "mm_settle", "mm_done"]);
  });

  it("counts from when the step was blocked, not from the session's last change", () => {
    const id = NodeId.parse("t");
    const steps = { earlier: 0, later: 0, current: id, shown: [], blockedAt: UPDATED };
    expect(blockedSince(session("mm_a", { blockedTasks: 1, updatedAt: LATER, steps }))).toBe(UPDATED);
    expect(blockedSince(session("mm_a", { blockedTasks: 1, updatedAt: LATER }))).toBe(LATER);
  });
});

describe("the board's repository", () => {
  it("is the one a session's worktrees share, or its folder, or none", () => {
    expect(repoKey(session("mm_a", { repoPath: "/code/app", workspacePath: "/code/app-wt" }))).toBe("/code/app");
    expect(repoKey(session("mm_a", { workspacePath: "/code/lib" }))).toBe("/code/lib");
    expect(repoKey(session("mm_a"))).toBe("");
  });

  it("is read back from storage, also as 1.7.0 stored it, or is all of them", () => {
    expect(parseOverviewRepo({ repo: "/a", needsMe: true })).toBe("/a");
    expect(parseOverviewRepo({ repo: 3 })).toBeNull();
    expect(parseOverviewRepo(null)).toBeNull();
  });
});
