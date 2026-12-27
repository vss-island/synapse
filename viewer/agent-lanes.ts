/**
 * The overview board: which lane each session's agent is in, and which live changes deserve a
 * message. Pure (the current time is a parameter), so it is unit-tested without a DOM.
 */

import type { MindmapListItem } from "../src/model/schema.js";
import { changedSince, type Seen } from "./seen.js";
import { isFinished, isIdle } from "./session-filter.js";

/** In the order the board shows them: what needs you first, what's finished and checked last. */
export const LANES = ["needs", "running", "resting", "finished"] as const;
export type Lane = (typeof LANES)[number];

/** What this browser knows of a session: what you've seen of it, and up to when you've marked it checked. */
export interface Known {
  seen: Seen | undefined;
  /** Null once you've taken the mark back, which outweighs having seen it. */
  checkedAt: string | null | undefined;
}

/** You marked a session checked, and it hasn't changed since. */
export const isChecked = (s: MindmapListItem, checkedAt: Known["checkedAt"]): boolean => typeof checkedAt === "string" && s.updatedAt.localeCompare(checkedAt) <= 0;

/** Finished work you never opened stops asking to be checked after this long. */
export const CHECK_WITHIN_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Whether a finished session's work is still to be checked. Opening it is enough, unless the agent left
 * something to settle: that stays until you mark the session checked.
 */
export function needsCheck(s: MindmapListItem, { seen, checkedAt }: Known, nowMs: number): boolean {
  if (!isFinished(s) || isChecked(s, checkedAt)) return false;
  if (checkedAt === null || (s.handoff?.written && s.handoff.settle > 0)) return true;
  if (seen !== undefined && !changedSince(s, seen)) return false;
  return nowMs - Date.parse(s.updatedAt) <= CHECK_WITHIN_MS;
}

/** The lane a session belongs in. A blocked step outranks everything: it's waiting on you. */
export function laneOf(s: MindmapListItem, known: Known, nowMs: number): Lane {
  if (s.blockedTasks > 0) return "needs";
  if (isFinished(s)) return needsCheck(s, known, nowMs) ? "needs" : "finished";
  if (s.activeTask !== undefined && !isIdle(s, nowMs)) return "running";
  // An agent between two steps, or still planning, hasn't stopped.
  return nowMs - Date.parse(s.updatedAt) < STALLED_AFTER_MS ? "running" : "resting";
}

/**
 * A working session unchanged for this long is worth a look: its agent may have stopped. Files the
 * workspace watcher picks up count as changes, so an agent that edits without logging isn't quiet.
 */
export const STALLED_AFTER_MS = 30 * 60 * 1000;

/** Whether a session with a step under way has gone quiet. Long steps go quiet too, so this is a hint, not a lane. */
export function isStalled(s: MindmapListItem, nowMs: number): boolean {
  return s.blockedTasks === 0 && s.activeTask !== undefined && !isIdle(s, nowMs) && nowMs - Date.parse(s.updatedAt) >= STALLED_AFTER_MS;
}

/** The sessions that aren't archived, by lane, each lane in the order `items` gives them. */
export function sessionsByLane(items: readonly MindmapListItem[], knownOf: (s: MindmapListItem) => Known, nowMs: number): Record<Lane, MindmapListItem[]> {
  const lanes: Record<Lane, MindmapListItem[]> = { needs: [], running: [], resting: [], finished: [] };
  for (const s of items) if (!s.archivedAt) lanes[laneOf(s, knownOf(s), nowMs)].push(s);
  return lanes;
}

/** When the step a session is blocked on got blocked. */
export const blockedSince = (s: MindmapListItem): string => s.steps?.blockedAt ?? s.updatedAt;

/**
 * What needs you, most pressing first: questions an agent is waiting on (`asking`), other blocked steps, work
 * with something to settle, then the rest to check. Pinned ones lead their kind, then the longest blocked, or the latest finished.
 */
export function byNeed(items: readonly MindmapListItem[], asking: (s: MindmapListItem) => boolean, pinned: readonly string[]): MindmapListItem[] {
  const rank = (s: MindmapListItem) => (s.blockedTasks > 0 ? (asking(s) ? 0 : 1) : s.handoff?.written && s.handoff.settle > 0 ? 2 : 3);
  const pin = (s: MindmapListItem) => (pinned.includes(s.id) ? pinned.indexOf(s.id) : pinned.length);
  const time = (a: MindmapListItem, b: MindmapListItem) => (a.blockedTasks > 0 ? blockedSince(a).localeCompare(blockedSince(b)) : b.updatedAt.localeCompare(a.updatedAt));
  return [...items].sort((a, b) => rank(a) - rank(b) || pin(a) - pin(b) || time(a, b));
}

/** The repository a session is grouped under, as in the session list: "" outside one. */
export const repoKey = (s: MindmapListItem): string => s.repoPath ?? s.workspacePath ?? "";

/** The repository the board shows, read back from storage: its path, "" for sessions outside one, or null for all of them. */
export function parseOverviewRepo(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const repo: unknown = Reflect.get(value, "repo");
  return typeof repo === "string" ? repo : null;
}

/** Something a live update changed that is worth telling someone who isn't looking at that session. */
export type Attention = { kind: "blocked"; task?: string } | { kind: "finished" };

/**
 * What changed for the worse or for good between two summaries of one session: a newly blocked task,
 * or the last task completed. Archived sessions and new ones say nothing: nobody has seen them yet.
 */
export function attentionChange(before: MindmapListItem | undefined, after: MindmapListItem): Attention | null {
  if (!before || after.archivedAt) return null;
  if (after.blockedTasks > before.blockedTasks) return { kind: "blocked", task: after.blockedTask };
  if (isFinished(after) && !isFinished(before)) return { kind: "finished" };
  return null;
}

/** The browser tab's title, counting the sessions that need you so a background tab shows it. */
export function tabTitle(base: string, items: readonly MindmapListItem[]): string {
  const blocked = items.filter((s) => !s.archivedAt && s.blockedTasks > 0).length;
  return blocked > 0 ? `(${blocked} blocked) ${base}` : base;
}
