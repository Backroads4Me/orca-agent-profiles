// The panel and the worker are two JavaScript contexts that never share an object: every
// fact the panel shows arrives as JSON from a worker handler, and every change the panel
// makes is a request the worker validates before it writes anything. This module is that
// contract in one place, imported by both sides, so a request name or an answer's shape
// cannot drift from one side to the other without the type-check noticing.
//
// Which team file is being talked about is never part of a request. The worker resolves it
// the one way every surface resolves it - the named file, else the nearest above the working
// directory (D15) - and the panel shows what that resolution holds, so the panel, the status
// line and the MCP server cannot end up describing different files.
//
// It is browser-safe by construction: types, names, and the shapes of the plugin's own
// display state, and nothing else. `tests/paths.test.ts` bundles it for the browser with the
// rest of `src/shared`, which is what keeps `dist/panel.mjs` loadable inside the 1 MiB one
// file may take in the browser sandbox (amendment 53).

import type { ScrubAcceptance, ScrubFinding } from "./scrubber.ts";
import type { ValidationLayer } from "./schema.ts";

// ---------------------------------------------------------------------------
// The request and event names. A panel asks by one of these; the worker answers.
// ---------------------------------------------------------------------------

/** The status line's own data, so the panel and the item cannot disagree. */
export const STATUS_REQUEST = "agent-profiles.status";
/** The team files this plugin knows of, and which of them the surfaces show. */
export const TEAM_LIST_REQUEST = "agent-profiles.teamList";
/** The team file the surfaces show, and everything the validator said about it. */
export const TEAM_STATUS_REQUEST = "agent-profiles.teamStatus";
/** Enable or disable one member by name. The only mutation the panel can make. */
export const SET_MEMBER_REQUEST = "agent-profiles.setMember";
/** Run the check behind the status line now, rather than only at activation. */
export const RECHECK_REQUEST = "agent-profiles.recheck";
/** What an export of the current team would carry that looks private: classes, never matches. */
export const SCRUB_REQUEST = "agent-profiles.scrub";
/** What still blocks an export once the owner's acceptances are counted in. */
export const READINESS_REQUEST = "agent-profiles.readiness";
/** What the worker posts after it writes a team file, so open panels catch up. */
export const TEAM_CHANGED_EVENT = "agent-profiles.teamChanged";

/** Every name a panel may ask for, so a test can hold both sides to the same list. */
export const PANEL_REQUESTS = [
  STATUS_REQUEST,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  SET_MEMBER_REQUEST,
  RECHECK_REQUEST,
  SCRUB_REQUEST,
  READINESS_REQUEST,
] as const;

// ---------------------------------------------------------------------------
// Plugin-storage keys. Display-only state is not team data: it never goes in `~/.orca`
// and never goes in the team file (brief 304-306), and each key holds one atom's value
// under its own name. Acceptances are not here: they are never persisted (amendment 70).
// ---------------------------------------------------------------------------

/** The member table's sort, as Orca reported it. */
export const MEMBER_SORT_KEY = "agent-profiles.memberSort";
/** Which of the panel's collapsible sections were last open. */
export const SECTIONS_KEY = "agent-profiles.sections";

/** The member table's sort column; `member` is the order the file itself is in. */
export type MemberSortColumn = "member" | "whenToUse" | "agent" | "model" | "writes" | "selection";
export type MemberSort = { column: MemberSortColumn; direction: "asc" | "desc" };
/** The sections whose open state the panel remembers between openings. */
export type PanelSections = { held: boolean; export: boolean };

// ---------------------------------------------------------------------------
// The status line's data. How it is built is the worker's business (`runCheck`);
// this is the shape the panel reads it in.
// ---------------------------------------------------------------------------

export type WorkerStatus = {
  /** `Profiles: checking`, `Profiles: OK`, or `Profiles: N`. */
  text: string;
  tone: "neutral" | "success" | "warning";
  tooltip: string;
  /** The problems behind the count, one line each. */
  problems: string[];
  /** Whether the first check has finished. */
  checked: boolean;
  /** The team file the count is about, when one could be resolved. */
  teamFile?: string;
  /** Host facts the check could not read, named rather than dropped. */
  hostFactsUnavailable: string[];
};

// ---------------------------------------------------------------------------
// One team, as a panel draws it.
// ---------------------------------------------------------------------------

/**
 * One entry the validator reported, with the layer that decides what a surface may do with
 * it. `unverified` is added here: it is the report's fourth answer, the one a read-only
 * surface shows and counts as no problem at all (amendment 2).
 */
export type TeamStatusIssue = { path: string; message: string; layer: ValidationLayer | "unverified" };

/** The lead's profile fields, as the lead card names them. */
export type TeamStatusLead = {
  name: string;
  bot: string;
  agent: string;
  /** Always intended, never confirmed: no supported source reports a bot chat's model (D21). */
  model?: string;
  dispatchSkill: boolean;
  projectMode: string;
};

/** One member as the panel reads it: the cells a table can hold, and nothing else. */
export type TeamStatusMember = {
  name: string;
  enabled: boolean;
  selection: string;
  whenToUse: string;
  notFor: string;
  writes: boolean;
  /** `""` is a value here: a shipped starter leaves the choice to the host (amendment 5). */
  agent: string;
  model: string;
};

/**
 * The team a panel shows: the resolved file's fields, its members, and the validator's whole
 * answer. `members` is the roster the table draws and the control rows toggle; `issues` is
 * what the badges and the problem list read, addressed by the same dotted paths the validator
 * uses, so the panel adds no rules of its own to what a team's problems are.
 */
export type TeamStatus = {
  path?: string;
  /** Why the file could not be read or parsed. One line, shown rather than guessed around. */
  failure?: string;
  team?: string;
  description?: string;
  /** The lead's name, which is also what the status tooltip reads. */
  lead?: string;
  leadProfile?: TeamStatusLead;
  members: TeamStatusMember[];
  /** The structure issues, in the words the status line counts them in. */
  problems: string[];
  /** The unverified entries, named here and counted nowhere. */
  held: { path: string; message: string }[];
  /** Every entry, with the layer that decides how a surface treats it. */
  issues: TeamStatusIssue[];
};

/** Which team files the plugin knows of, and which one its surfaces show. */
export type TeamList = {
  /** Absolute paths the worker itself listed, sorted, `.team.json` only. */
  files: string[];
  /** The one the surfaces show, when one could be resolved. */
  current?: string;
  /** The directory the search reached, so an empty list says where it looked. */
  dir?: string;
};

/** What the panel asks for when it shows a member to the lead, or hides it. */
export type SetMemberInput = { name: string; enabled: boolean };

/** What that change did. `refused` wrote nothing, and `reason` says why. */
export type SetMemberResult = {
  status: "saved" | "unchanged" | "refused";
  reason?: string;
  /** The team as the worker sees it now, so the panel draws an answer and not a guess. */
  team: TeamStatus;
};

/** One team's export-readiness scan, with no matched text anywhere in it. */
export type ScrubAnswer = {
  path?: string;
  /** How many of the team's strings were scanned. */
  fields: number;
  clean: boolean;
  counts: Record<string, number>;
  findings: ScrubFinding[];
  /** `path: N [possible ]class`, in the scrubber's own words, one per finding. */
  lines: string[];
  /** Identity classes this host could not answer, named rather than dropped. */
  unavailable: string[];
};

/**
 * The owner's acceptances, sent to the worker as plain data. Nothing in them identifies who
 * gave them or proves it: the worker recomputes the report from the file and matches each
 * acceptance by path, class and digest, so an acceptance only ever resolves what it was made
 * against (amendment 74). A panel never decides readiness on its own authority.
 */
export type ReadinessInput = { accepted: ScrubAcceptance[] };

/** The worker's answer about an export the panel is not permitted to perform. */
export type Readiness = {
  allowed: boolean;
  /** Findings no acceptance resolved. */
  unresolved: ScrubFinding[];
  /** What the scan covered, so `allowed: true` on a team with nothing scanned reads honestly. */
  fields: number;
};

// ---------------------------------------------------------------------------
// The declaration merging that types the two sides against each other.
// ---------------------------------------------------------------------------

declare module "orca" {
  interface PluginRequests {
    "agent-profiles.status": { output: WorkerStatus };
    "agent-profiles.teamList": { output: TeamList };
    "agent-profiles.teamStatus": { output: TeamStatus };
    "agent-profiles.setMember": { input: SetMemberInput; output: SetMemberResult };
    "agent-profiles.recheck": { output: WorkerStatus };
    "agent-profiles.scrub": { output: ScrubAnswer };
    "agent-profiles.readiness": { input: ReadinessInput; output: Readiness };
  }
  interface PluginPanelEvents {
    "agent-profiles.teamChanged": { path: string; reason: "saved" | "unchanged" };
  }
}
