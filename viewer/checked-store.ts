/** The finished sessions you've marked checked, remembered per session in local storage. */

import type { Known } from "./agent-lanes.js";

const PREFIX = "synapse.checked.";
/** Stored in place of a time once you take the mark back. */
const UNCHECKED = "unchecked";
const storageKey = (sessionId: string) => `${PREFIX}${sessionId}`;

/** Read once per session: the list and the overview ask for every session on every redraw. */
const cache = new Map<string, Known["checkedAt"]>();

/** The `updatedAt` the session had when you marked it checked. A later one means it has changed since. Null if you took the mark back. */
export function checkedAtOf(sessionId: string): Known["checkedAt"] {
  if (!cache.has(sessionId)) {
    let at: string | null = null;
    try {
      at = localStorage.getItem(storageKey(sessionId));
    } catch {
      // Storage blocked: as if never marked.
    }
    cache.set(sessionId, at === UNCHECKED ? null : at !== null && !Number.isNaN(Date.parse(at)) ? at : undefined);
  }
  return cache.get(sessionId);
}

/** Marks a session checked as it was at `at`, the `updatedAt` you had on screen, or takes the mark back with null. */
export function setChecked(sessionId: string, at: string | null): void {
  cache.set(sessionId, at);
  try {
    localStorage.setItem(storageKey(sessionId), at ?? UNCHECKED);
  } catch {
    // Storage blocked or full: the mark lasts until the page is closed.
  }
}

/** Run `redraw` when another tab marks or unmarks a session, after forgetting this tab's copy. */
export function onCheckedElsewhere(redraw: () => void): void {
  window.addEventListener("storage", (e) => {
    if (e.key === null) cache.clear(); // the other tab cleared storage
    else if (e.key.startsWith(PREFIX)) cache.delete(e.key.slice(PREFIX.length));
    else return;
    redraw();
  });
}
