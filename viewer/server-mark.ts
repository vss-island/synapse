/** What tells sessions recorded by the experimental MCP server written in Blood from the rest: drops for nuclei. */

import type { MindmapDocument, MindmapListItem } from "../src/model/schema.js";

type Recorded = Pick<MindmapDocument | MindmapListItem, "server">;

export const isBlood = (session: Recorded | null | undefined): boolean => session?.server === "blood";

/** The class that says whether the nuclei of the cells inside it are drops. */
export const serverClass = (session: Recorded | null | undefined): string => (isBlood(session) ? "by-blood" : "by-node");

export interface HeaderMark {
  shown: boolean;
  title: string;
}

/** The mark beside the logo: about the open session, or on the overview about every one that isn't archived. */
export function headerMark(open: Recorded | null, sessions: readonly MindmapListItem[]): HeaderMark {
  if (open) return { shown: isBlood(open), title: "This session was last recorded by Synapse's experimental server, written in Blood" };
  const listed = sessions.filter((s) => !s.archivedAt);
  const count = listed.filter(isBlood).length;
  return { shown: count > 0, title: `${count} of ${listed.length} session${listed.length === 1 ? "" : "s"} last recorded by Synapse's experimental server, written in Blood` };
}
