/** Draws what the overview board has besides text: a question as a cell you can answer in, and the synapse between two sessions that changed the same files. */

import type { MindmapListItem } from "../src/model/schema.js";
import { blockedSince } from "./agent-lanes.js";
import { ANSWER_NOTES, answerStatus, askedOf, canSend, draftOf, problemOf, replyKey } from "./answer.js";
import { MAX_ANSWER } from "./answer-send.js";
import { escXml } from "./dom.js";
import { hueOf } from "./hue.js";
import { serverClass } from "./server-mark.js";
import { FONT_FAMILY, measurer } from "./measure.js";
import { sessionLook } from "./mini-cell.js";
import { axon, cellSvg, membraneRadius, stretchedCellSvg } from "./neuron-shape.js";
import type { OverlapPair } from "./overlaps.js";
import { wrapLines } from "./text-fit.js";
import { duration } from "./timeline.js";

// These match .question-text and .question-task in index.html.
const questionWidth = measurer(`700 17px ${FONT_FAMILY}`, 9.6);
const detailWidth = measurer(`400 12.5px ${FONT_FAMILY}`, 7);

const QUESTION_PAD = 34;
/** Around the cell, for its dendrites. */
const MARGIN = { x: 14, top: 36, bottom: 40 } as const;

/** Whether the board opens a session's blocked step up as a question: an agent is waiting on it, or you've written or sent something. */
export function isAsking(s: MindmapListItem): boolean {
  const task = s.steps?.current;
  return s.blockedTasks > 0 && task !== undefined && (answerStatus(s.id, task) !== "idle" || draftOf(s.id, task) !== "");
}

export interface QuestionDrawing {
  svg: string;
  /** The answer box, which goes over the drawing. */
  form: string;
  height: number;
}

/** A session's question, `width` pixels wide, with its answer box while an agent is waiting for the answer. */
export function drawQuestion(s: MindmapListItem, width: number, nowMs: number): QuestionDrawing {
  const w = width - 2 * MARGIN.x;
  const task = s.steps?.current ?? "";
  const status = answerStatus(s.id, task);
  const draft = draftOf(s.id, task);
  // Something typed stays on screen even if the agent stops waiting.
  const box = status === "open" || status === "resend" || status === "sending" || (draft !== "" && status === "idle");
  const note = problemOf(s.id, task) ?? (box && status !== "resend" && status !== "idle" ? "" : ANSWER_NOTES[status]);
  const inner = w - 2 * QUESTION_PAD;
  const said = (askedOf(s.id, task) ?? s.blockedNote)?.replace(/\s+/g, " ").trim();
  const more = s.blockedTasks > 1 ? `, and ${s.blockedTasks - 1} more blocked` : "";
  const about = [s.title, said ? s.blockedTask : "", `waiting for ${duration(nowMs - Date.parse(blockedSince(s)))}${more}`].filter(Boolean).join(" · ");
  const top = wrapLines(about, inner, 2, detailWidth);
  const words = wrapLines(said || (s.blockedTask ?? "Waiting on you"), inner, Infinity, questionWidth);
  const noteLines = note ? wrapLines(note, inner, 3, detailWidth) : [];
  const h = 44 + top.length * 18 + 4 + words.length * 23 + (box ? 54 : 0) + (noteLines.length ? 6 + noteLines.length * 17 : 0);
  let y = MARGIN.top + 22;
  const left = MARGIN.x + QUESTION_PAD;
  const put = (cls: string, lines: readonly string[], step: number, drop: number) => {
    const out = lines.map((line, i) => `<text class="${cls}" x="${left}" y="${y + drop + i * step}">${escXml(line)}</text>`).join("");
    y += lines.length * step;
    return out;
  };
  let text = put("question-task", top, 18, 13);
  y += 4;
  text += put("question-text", words, 23, 17);
  const formY = y + 12;
  if (box) y += 54;
  y += 6;
  text += put("question-task", noteLines, 17, 13);
  const height = MARGIN.top + h + MARGIN.bottom;
  const cell = `<g transform="translate(${width / 2} ${MARGIN.top + h / 2})">${stretchedCellSvg(`${s.id}:${task}`, w, h)}</g>`;
  return { svg: `<svg class="board-question" width="${width}" height="${height}"><g class="hot">${cell}${text}</g></svg>`, form: box ? formHtml(s, task, { x: left, y: formY, w: inner }) : "", height };
}

function formHtml(s: MindmapListItem, task: string, at: { x: number; y: number; w: number }): string {
  const status = answerStatus(s.id, task);
  const draft = draftOf(s.id, task);
  const key = escXml(replyKey(s.id, task));
  const sent = status === "sending";
  // The parser drops a line break right after <textarea>, so a draft that starts with one needs another.
  const lead = draft.startsWith("\n") ? "\n" : "";
  // data-keep: a redraw leaves the box you're typing in on the page (see setHtml).
  return `<div class="board-answer" data-keep="answer:${key}" style="left:${at.x}px;top:${at.y}px;width:${at.w}px">
      <textarea data-keep="text" rows="1" maxlength="${MAX_ANSWER}" data-board-reply="${escXml(task)}" data-mindmap="${escXml(s.id)}" data-focus="board-reply:${key}" aria-label="${escXml(`Your answer to “${s.title}”`)}" placeholder="Your answer" ${sent ? "readonly" : ""}>${lead}${escXml(draft)}</textarea>
      <button type="button" data-keep="send" data-board-send data-focus="board-send:${key}" ${canSend(status, draft) ? "" : "disabled"}>${sent ? "Sending" : "Send"}</button>
    </div>`;
}

const MEETING = { width: 360, height: 104, r: 27 } as const;

/** Two sessions' cells joined by a synapse, for the files they both changed. The words are beside it. */
export function drawMeeting({ a, b }: OverlapPair): string {
  const { width, height, r } = MEETING;
  const y = height / 2;
  const ends = [a, b].map((s, i) => ({ s, look: sessionLook(s), x: i === 0 ? 62 : width - 62 }));
  const [from, to] = ends.map(({ look, x }) => ({ x, y, reach: membraneRadius(r, look) }));
  const shape = from && to ? axon({ from, to, live: true, width: 7 }) : null;
  const cells = ends.map(({ s, look, x }, i) => {
    const dendrites = i === 0 ? [110, 150, 210, 250] : [70, 30, 330, 290];
    return `<g class="hue-${hueOf(s.id)} ${serverClass(s)}"><g class="look-${look} ${look === "hot" ? "hot" : ""}" transform="translate(${x} ${y})">${cellSvg({ seed: s.id, r, look, dendrites, arms: i === 0 ? [0] : [] })}</g></g>`;
  });
  return `<svg class="board-synapse" viewBox="0 0 ${width} ${height}" aria-hidden="true"><g class="hot">${shape?.svg ?? ""}</g>${cells.join("")}<g class="hot">${shape?.over ?? ""}</g></svg>`;
}
