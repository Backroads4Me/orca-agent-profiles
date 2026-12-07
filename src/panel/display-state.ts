// What the panel remembers about how it drew itself.
//
// This is the panel's own display state, not part of the panel/worker contract: the worker
// never reads it, never answers it, and esbuild drops it from the worker bundle. It is also
// not team data. It goes in the plugin's own storage and never in `~/.orca` and never in the
// team file (brief 304-306), and each key holds one atom's value under its own name.
// Acceptances are deliberately absent: they are never persisted (amendment 70).

/** The member table's sort, as Orca reported it. */
export const MEMBER_SORT_KEY = "agent-profiles.memberSort";

/** Which of the panel's collapsible sections were last open. */
export const SECTIONS_KEY = "agent-profiles.sections";

/** The member table's sort column; `member` is the order the file itself is in. */
export type MemberSortColumn = "member" | "whenToUse" | "writes" | "selection";

export type MemberSort = { column: MemberSortColumn; direction: "asc" | "desc" };

/** The sections whose open state the panel remembers between openings. */
export type PanelSections = { held: boolean; export: boolean };
