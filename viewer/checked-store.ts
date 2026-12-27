/** The finished sessions you've marked checked, remembered per session in local storage. */

import type { MindmapListItem } from "../src/model/schema.js";

const PREFIX = "synapse.checked.";
const storageKey = (sessionId: string) => `${PREFIX}${sessionId}`;

/** Read once per session: the list and the overview ask for every session on every redraw. */
const cache = new Map<string, string | undefined>();

/** The `updatedAt` the session had when you marked it checked. A later one means it has changed since. */
export function checkedAtOf(sessionId: string): string | undefined {
  if (!cache.has(sessionId)) {
    let at: string | null = null;
    try {
      at = localStorage.getItem(storageKey(sessionId));
    } catch {
      // Storage blocked: as if never marked.
    }
    cache.set(sessionId, at !== null && !Number.isNaN(Date.parse(at)) ? at : undefined);
  }
  return cache.get(sessionId);
}

export function setChecked(s: MindmapListItem, checked: boolean): void {
  cache.set(s.id, checked ? s.updatedAt : undefined);
  try {
    if (checked) localStorage.setItem(storageKey(s.id), s.updatedAt);
    else localStorage.removeItem(storageKey(s.id));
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
