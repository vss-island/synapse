/** The overview board: what needs you first, then the agents that run without you, and the rest folded away. */

import type { MindmapListItem } from "../src/model/schema.js";
import { byNeed, isStalled, parseOverviewRepo, repoKey, sessionsByLane, type Known, type Lane } from "./agent-lanes.js";
import { answerStatus, canSend, setDraft } from "./answer.js";
import { postAnswer } from "./answer-send.js";
import { drawMeeting, drawQuestion, isAsking } from "./board-draw.js";
import { checkedAtOf, setChecked } from "./checked-store.js";
import { handoffText } from "./display.js";
import { byId, errorMessage, escXml, setHtml, shortcutBlocked } from "./dom.js";
import { blockedReply } from "./handoff-prompt.js";
import { hueOf } from "./hue.js";
import { isBlood, serverClass } from "./server-mark.js";
import { miniCell, progressBeads, sessionLook } from "./mini-cell.js";
import { overlapsAmong } from "./overlap-view.js";
import { overlapPairs, type OverlapPair } from "./overlaps.js";
import { renderPeek } from "./peek.js";
import { pins } from "./pin-store.js";
import { PIN_MARK, pinnedFirst } from "./pins.js";
import { groupSessions, repoName, worktreeName } from "./session-groups.js";
import { isFinished } from "./session-filter.js";
import { sessionHash } from "./session-link.js";
import { LIVE_WINDOW_MS, closeOverview, onSessionsChange, openOverview, renderSessions, selectSession } from "./sessions.js";
import { changedSince } from "./seen.js";
import { seenOf } from "./seen-store.js";
import { render, state } from "./state.js";
import { timeAgo } from "./time.js";
import { duration } from "./timeline.js";
import { toast } from "./toast.js";

const board = byId("overview");
const overviewBtn = byId("overview-btn");

const FILTER_KEY = "synapse.overviewFilter";

function storedRepo(): string | null {
  try {
    return parseOverviewRepo(JSON.parse(localStorage.getItem(FILTER_KEY) ?? "null"));
  } catch {
    return null; // storage blocked or a damaged record
  }
}

/** The repository the board shows, or null for every one. */
let repo = storedRepo();

function setRepo(next: string | null) {
  repo = next;
  try {
    localStorage.setItem(FILTER_KEY, JSON.stringify({ repo }));
  } catch {
    // Storage blocked or full: the filter lasts until the page is closed.
  }
  renderOverview();
}

/** Over the board: which repository to show, where there's more than one. */
function filterHtml(active: readonly MindmapListItem[]): string {
  const repos = groupSessions(active);
  if (repos.length < 2) return "";
  const options = [`<option value="" ${repo === null ? "selected" : ""}>All repositories (${active.length})</option>`]
    .concat(repos.map((g) => `<option value="repo:${escXml(g.key)}" title="${escXml(g.hint)}" ${repo === g.key ? "selected" : ""}>${escXml(g.name)} (${g.items.length})</option>`))
    .join("");
  return `<div class="overview-filters"><label class="overview-repo">Repository <select data-overview-repo data-focus="overview-repo">${options}</select></label></div>`;
}

const knownOf = (s: MindmapListItem): Known => ({ seen: seenOf(s.id), checkedAt: checkedAtOf(s.id) });

const place = (s: MindmapListItem): string => [repoName(s), worktreeName(s)].filter(Boolean).join(" · ");

/** The board's inner width, from which the questions are drawn. Two columns only where both have room for their words. */
const TWO_COLUMNS_FROM = 880;
const COLUMN_GAP = 28;
const NEEDS_SHARE = 0.6;
const MAX_WIDTH = 1360;
/** Where there's no layout to measure, such as in tests. */
const DEFAULT_W = 1200;
let boardWidth = 0;

const titleHtml = (s: MindmapListItem, nowMs: number): string => {
  const live = nowMs - Date.parse(s.updatedAt) < LIVE_WINDOW_MS;
  return `<div class="agent-title">${changedSince(s, seenOf(s.id)) ? `<span class="unseen-dot" title="Changed since you last looked"></span>` : ""}${live ? `<span class="session-live-dot" title="Updated in the last 2 minutes"></span>` : ""}${pins().includes(s.id) ? PIN_MARK : ""}<span class="agent-name">${escXml(s.title)}</span></div>`;
};

interface CardParts {
  /** What's in the link to the session. */
  body: string;
  /** What goes over or beside it: a link can't hold buttons or an answer box. */
  beside?: string;
  cls: string;
  hue?: string;
}

function cardHtml(s: MindmapListItem, { body, beside = "", cls, hue = hueOf(s.id) }: CardParts): string {
  return `
    <div class="agent-card-wrap ${cls} hue-${hue} ${serverClass(s)}" data-keep="row:${escXml(s.id)}">
      <a class="agent-card ${changedSince(s, seenOf(s.id)) ? "unseen" : ""}" href="${escXml(sessionHash(s.id))}" data-session-id="${escXml(s.id)}" data-focus="card:${escXml(s.id)}" aria-label="${escXml(cardName(s))}">${body}</a>
      ${beside}
      <button class="peek-btn" type="button" data-peek="${escXml(s.id)}" data-focus="peek:${escXml(s.id)}" aria-controls="peek" aria-expanded="false" aria-label="${escXml(`Peek at “${s.title}”`)}" title="Peek without opening ( Space )">◨</button>
    </div>`;
}

/** What a row is called to a screen reader, which reads this instead of what's in the link. */
function cardName(s: MindmapListItem): string {
  const now = s.blockedTasks > 0 ? `waiting on you${s.blockedTask ? `: ${s.blockedTask}` : ""}${s.blockedNote ? `. ${s.blockedNote}` : ""}` : s.activeTask ? `now: ${s.activeTask}` : s.handoff ? leftText(s) : "";
  const progress = s.totalTasks > 0 ? `${s.completedTasks} of ${s.totalTasks} steps done` : "no steps yet";
  return [s.title, progress, now, isBlood(s) ? "recorded by the Blood server" : ""].filter(Boolean).join(", ");
}

/** What a finished session left, starting with the first thing to settle. */
function leftText(s: MindmapListItem): string {
  if (!s.handoff) return "Every step is done";
  const { first, settle } = s.handoff;
  return `${handoffText(s.handoff)}${first ? `${settle > 1 ? ", first" : ""}: ${first}` : ""}`;
}

/** A question an agent is waiting on, to answer right here. */
function questionHtml(s: MindmapListItem, width: number, nowMs: number): string {
  const { svg, form, height } = drawQuestion(s, width, nowMs);
  return cardHtml(s, { cls: "board-asks", body: svg, beside: `<div class="agent-over" data-keep="over" style="height:${height}px">${form}</div>` });
}

/** A step blocked on you with no agent waiting for the answer here. */
function blockedHtml(s: MindmapListItem, nowMs: number): string {
  const more = s.blockedTasks > 1 ? ` <span class="agent-more">+${s.blockedTasks - 1} more</span>` : "";
  const why = [s.blockedTask, s.blockedNote?.trim()].filter(Boolean).join(": ") || "Waiting on you";
  return cardHtml(s, {
    cls: "board-row",
    body: `${miniCell("hot", s.id)}<div class="board-said">${titleHtml(s, nowMs)}
      <div class="agent-waiting">${escXml(why)}${more}</div>
      <div class="agent-meta">${escXml([timeAgo(s.updatedAt, nowMs), place(s)].filter(Boolean).join(" · "))}</div>
      <div class="agent-meta wraps">No agent is waiting for an answer here, so reply in its chat.</div></div>`,
    beside: `<div class="board-actions"><button class="handoff-button" type="button" data-board-reply-copy="${escXml(s.id)}" data-focus="reply:${escXml(s.id)}" title="Copy the start of a reply, to finish in the agent's chat">Copy a reply</button></div>`,
  });
}

/** Finished work you haven't checked. */
function checkHtml(s: MindmapListItem, nowMs: number): string {
  const id = escXml(s.id);
  return cardHtml(s, {
    cls: "board-row",
    body: `${miniCell("done", s.id)}<div class="board-said">${titleHtml(s, nowMs)}
      <div class="${s.handoff?.written ? "agent-waiting" : "agent-left"}">${escXml(leftText(s))}</div>
      <div class="agent-meta">${escXml([`Finished ${timeAgo(s.updatedAt, nowMs)}`, place(s)].filter(Boolean).join(" · "))}</div></div>`,
    beside: `<div class="board-actions">
      <a class="handoff-button ${s.handoff?.written ? "primary" : ""}" href="${escXml(sessionHash(s.id))}" data-board-open="${id}" data-focus="check:${id}" aria-label="${escXml(`Check “${s.title}”`)}">Check it</a>
      <button class="handoff-button quiet" type="button" data-board-checked="${id}" data-focus="checked:${id}" aria-label="${escXml(`Mark “${s.title}” checked`)}">Mark checked</button></div>`,
  });
}

function needHtml(s: MindmapListItem, width: number, nowMs: number): string {
  if (isAsking(s)) return questionHtml(s, width, nowMs);
  return s.blockedTasks > 0 ? blockedHtml(s, nowMs) : checkHtml(s, nowMs);
}

/** A session that wants nothing from you: what it's at, and how far. */
function quietHtml(s: MindmapListItem, nowMs: number): string {
  const next = s.steps?.shown.find((step) => step.id === s.steps?.current);
  const at = isFinished(s) ? leftText(s) : (s.activeTask ?? (next ? `Next: ${next.label}` : "No steps planned yet"));
  const progress = s.totalTasks > 0 && !isFinished(s) ? `${s.completedTasks} of ${s.totalTasks} done` : "";
  const when = isStalled(s, nowMs)
    ? `<div class="agent-stalled" title="Nothing has been logged and no file change picked up for this long. The agent may be on a long step, or it may have stopped.">Quiet for ${duration(nowMs - Date.parse(s.updatedAt))}</div>`
    : `<div class="board-when">${escXml(timeAgo(s.updatedAt, nowMs))}</div>`;
  return cardHtml(s, {
    cls: "board-row board-quiet",
    hue: isFinished(s) ? "grey" : undefined,
    body: `${miniCell(sessionLook(s), s.id)}<div class="board-said" title="${escXml([s.title, at, [progress, place(s)].filter(Boolean).join(" · ")].filter(Boolean).join("\n"))}">
      <div class="board-line">${titleHtml(s, nowMs)}${when}</div>
      <div class="board-line"><div class="agent-meta">${escXml(at)}</div>${isFinished(s) ? "" : progressBeads({ total: s.totalTasks, done: s.completedTasks, at: s.activeTask ? "now" : null })}</div></div>`,
  });
}

/** This many are drawn as cells; the words say it for the rest. */
const DRAWN_CONFLICTS = 2;

/** Two sessions that changed the same files, which may conflict when the second is merged. */
function conflictHtml(pair: OverlapPair, drawn: boolean): string {
  const [first = "", ...rest] = pair.files;
  const who = (s: MindmapListItem) => `<a href="${escXml(sessionHash(s.id))}" data-board-open="${escXml(s.id)}" data-focus="${escXml(`meets:${pair.a.id}:${pair.b.id}:${s.id}`)}">${escXml(s.title)}</a>${isFinished(s) ? " (finished)" : ""}`;
  return `
    <div class="board-conflict" title="${escXml(pair.files.join("\n"))}">
      <code>${escXml(first)}</code>${rest.length ? ` <span class="agent-more">and ${rest.length} more file${rest.length === 1 ? "" : "s"}</span>` : ""}
      <p>Changed by ${who(pair.a)} and by ${who(pair.b)}. Whichever you merge second may conflict.</p>
      ${drawn ? drawMeeting(pair) : ""}
    </div>`;
}

/** The folded lanes you've opened, which a redraw would otherwise close again. */
const unfolded = new Set<string>();

function foldedHtml(lane: Lane, title: string, items: readonly MindmapListItem[], nowMs: number): string {
  if (items.length === 0) return "";
  return `
    <details class="overview-lane lane-${lane}" data-keep="${lane}" data-fold="${lane}" ${unfolded.has(lane) ? "open" : ""}>
      <summary data-focus="fold:${lane}">${title} <span class="overview-count">${items.length}</span></summary>
      <div class="board-list" data-keep="list">${items.map((s) => quietHtml(s, nowMs)).join("")}</div>
    </details>`;
}

export function renderOverview(): void {
  drawBoard();
  renderPeek(); // after the board: it marks the card it's about, and closes with the overview
}

/** The width inside the board's padding, which makes room for the peek panel. */
function contentWidth(): number {
  const { paddingLeft, paddingRight } = getComputedStyle(board);
  return Math.min(MAX_WIDTH, (board.clientWidth || DEFAULT_W) - (parseFloat(paddingLeft) || 0) - (parseFloat(paddingRight) || 0));
}

// A question is drawn as wide as there's room for when the window, or the peek panel, changes the board's width.
new ResizeObserver(() => {
  if (state.overview && Math.abs(contentWidth() - boardWidth) > 1) renderOverview();
}).observe(board);

function drawBoard(): void {
  overviewBtn.setAttribute("aria-pressed", String(state.overview));
  if (!state.overview) return;
  const nowMs = Date.now();
  boardWidth = contentWidth();
  const active = state.sessions.filter((s) => !s.archivedAt);
  if (active.length === 0) {
    setHtml(board, `<div class="overview-empty">No sessions yet. When an agent calls <code>create_mindmap</code>, it shows up here.</div>`);
    return;
  }
  // A repository with no sessions left shows everything rather than an empty board.
  if (repo !== null && !active.some((s) => repoKey(s) === repo)) repo = null;
  const shown = active.filter((s) => repo === null || repoKey(s) === repo);
  const lanes = sessionsByLane(pinnedFirst(shown, pins()), knownOf, nowMs);
  const needs = byNeed(lanes.needs, isAsking, pins());
  // Compared over every session: the filter mustn't hide who else changed a file.
  const conflicts = overlapPairs(state.sessions, overlapsAmong(state.sessions, nowMs)).filter(({ a, b }) => shown.includes(a) || shown.includes(b));
  const split = needs.length > 0 && boardWidth >= TWO_COLUMNS_FROM;
  const needsWidth = split ? Math.floor((boardWidth - COLUMN_GAP) * NEEDS_SHARE) : boardWidth;
  setHtml(
    board,
    `${filterHtml(active)}<div class="board-columns" data-keep="columns" style="max-width:${MAX_WIDTH}px;${split ? `grid-template-columns:${needsWidth}px minmax(0,1fr);column-gap:${COLUMN_GAP}px` : ""}">
      <section class="overview-lane lane-needs" data-keep="needs" aria-label="Needs you">
        <h2>${needs.length === 0 ? "Nothing needs you right now" : `${needs.length} thing${needs.length === 1 ? " needs" : "s need"} you`}</h2>
        ${needs.map((s) => needHtml(s, needsWidth, nowMs)).join("")}
      </section>
      <div class="board-rest" data-keep="rest">
        ${lanes.running.length ? `<section class="overview-lane lane-running" data-keep="running" aria-label="Running without you">
          <h2>${lanes.running.length} running without you</h2>
          <div class="board-list" data-keep="list">${lanes.running.map((s) => quietHtml(s, nowMs)).join("")}</div>
        </section>` : ""}
        ${conflicts.length ? `<section class="overview-lane board-conflicts" aria-label="Possible conflicts">
          <h2>${conflicts.length} possible conflict${conflicts.length === 1 ? "" : "s"}</h2>
          <div class="board-list">${conflicts.map((pair, i) => conflictHtml(pair, i < DRAWN_CONFLICTS)).join("")}</div>
        </section>` : ""}
        ${foldedHtml("resting", "Not started or paused", lanes.resting, nowMs)}
        ${foldedHtml("finished", "Finished and checked", lanes.finished, nowMs)}
      </div>
    </div>`,
  );
}

/** Marks a finished session checked, or not, wherever that shows. */
function markChecked(id: string, checked: boolean): void {
  const s = state.sessions.find((item) => item.id === id);
  if (!s) return;
  setChecked(id, checked ? s.updatedAt : null);
  renderSessions();
  render();
  if (checked) toast(`Marked “${s.title}” checked`, { action: { label: "Undo", run: () => markChecked(id, false) } });
}

async function copyReply(id: string): Promise<void> {
  const s = state.sessions.find((item) => item.id === id);
  if (!s) return;
  try {
    await navigator.clipboard.writeText(blockedReply(s));
    toast("Copied. Paste it in the agent's chat and finish the last line.");
  } catch (err) {
    toast(`Could not copy the reply: ${errorMessage(err)}`, { error: true });
  }
}

board.addEventListener(
  "toggle",
  (e) => {
    if (!(e.target instanceof HTMLDetailsElement) || e.target.dataset.fold === undefined) return;
    if (e.target.open) unfolded.add(e.target.dataset.fold);
    else unfolded.delete(e.target.dataset.fold);
  },
  true, // it doesn't bubble
);

onSessionsChange(renderOverview);

board.addEventListener("change", (e) => {
  if (!(e.target instanceof HTMLSelectElement) || e.target.dataset.overviewRepo === undefined) return;
  const { value } = e.target;
  setRepo(value.startsWith("repo:") ? value.slice("repo:".length) : null);
});

board.addEventListener("click", (e) => {
  if (!(e.target instanceof Element)) return;
  const { boardChecked, boardReplyCopy } = e.target.closest<HTMLElement>("[data-board-checked], [data-board-reply-copy]")?.dataset ?? {};
  if (boardChecked !== undefined) return markChecked(boardChecked, true);
  if (boardReplyCopy !== undefined) return void copyReply(boardReplyCopy);
  const sendButton = e.target.closest("[data-board-send]");
  if (sendButton) return send(sendButton.parentElement?.querySelector("textarea"));
  const link = e.target.closest<HTMLElement>(".agent-card, [data-board-open]");
  // Opening one in a new tab or window is the browser's job.
  if (!link || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  void selectSession(link.dataset.boardOpen ?? link.dataset.sessionId);
});

function send(box: HTMLTextAreaElement | null | undefined): void {
  const { mindmap, boardReply } = box?.dataset ?? {};
  if (mindmap !== undefined && boardReply !== undefined) void postAnswer(mindmap, boardReply);
}

board.addEventListener("input", (e) => {
  if (!(e.target instanceof HTMLTextAreaElement)) return;
  const { mindmap, boardReply } = e.target.dataset;
  if (mindmap === undefined || boardReply === undefined) return;
  setDraft(mindmap, boardReply, e.target.value);
  e.target.parentElement?.querySelector("[data-board-send]")?.toggleAttribute("disabled", !canSend(answerStatus(mindmap, boardReply), e.target.value));
});

// One line, so Enter sends; Shift+Enter starts another.
board.addEventListener("keydown", (e) => {
  if (!(e.target instanceof HTMLTextAreaElement) || e.key !== "Enter" || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  send(e.target);
});

const toggleOverview = () => (state.overview ? void closeOverview() : openOverview());
overviewBtn.addEventListener("click", toggleOverview);

document.addEventListener("keydown", (e) => {
  if (e.key === "o" && !shortcutBlocked(e) && !e.metaKey && !e.ctrlKey && !e.altKey) toggleOverview();
});
