// The contract between the panel, the editor and the worker.
//
// This module is the *shared* half of the plugin: a panel and a worker are separate runtimes
// with no shared memory, so anything they must agree on - the request and event names, the
// payload of each, the status line's shape - lives here and is imported by both. A type that
// only one side can build is still worth putting here, because the other side is the one that
// would otherwise guess.
//
// What is shared is the *facts*, and what each surface owns is its *sentences*. `TeamAnswer`
// is the single answer about the team file; every surface switches on `answer.state` and
// renders what that state established. The status bar's own wording lives under `bar` and
// belongs to the bar: a panel that printed it would tell a person standing inside the panel to
// open the panel. Agreement therefore comes from both surfaces consuming one answer, not from
// both printing one string - two surfaces that share a sentence can still disagree about where
// a person is standing, and this one did. `tests/state-table.ts` is what holds them to it.
import type { ProjectMode, Selection, UnverifiedEntry, ValidationIssue, ValidationLayer } from "./schema.ts";
// `TeamTargetOrigin` is a type-only import: the panel bundles this module, and the resolver it
// names reads the disk through `node:fs`, which has no business in a renderer's bundle.
import type { TeamTargetOrigin } from "./team-target.ts";
// `TeamChange` is type-only for the same reason: the change is data a screen builds and the
// worker applies, and the module that applies it pulls in the validator.
import type { EditRefusal, TeamChange } from "./proposal.ts";

/**
 * The four answers a filesystem gives when reading a path fails, named once so every surface that
 * reports a failed read reports one of these four. `read` returning undefined does not distinguish
 * them; the filesystem's `cause` does, and only the filesystem may say which one it is.
 *
 * The list lives here, with the field that carries it, because both sides of the boundary need the
 * same four words: a screen that kept its own copy could name a cause the worker never gave.
 */
export const READ_CAUSES = ["no file at this path", "not readable", "a directory", "not a file"] as const;

/** One of the four things the filesystem can say about a path it was asked to read. */
export type ReadCause = (typeof READ_CAUSES)[number];

/** Whether a value is one of the causes. Data arriving over a boundary is checked, not trusted. */
export function isReadCause(value: unknown): value is ReadCause {
  return (READ_CAUSES as readonly unknown[]).includes(value);
}

/**
 * Why the path a person aimed at is not one of the team files being listed. The first four are what
 * the filesystem said about it (`READ_CAUSES`, verbatim); the fifth is the plugin's own naming rule,
 * which is a fact about the name rather than about the disk.
 *
 * The list is written once, off `READ_CAUSES`, so the sentence a screen gives for a directory is
 * about the same observation the read side reports for a directory. Values are enumerable, which is
 * what lets a test hold a row against each one and refuse an unknown one.
 */
export const AIMED_PATH_REFUSALS = [...READ_CAUSES, "not a team file name"] as const;

/** One of the reasons the worker may give for not listing the path a person aimed at. */
export type AimedPathRefusal = (typeof AIMED_PATH_REFUSALS)[number];

/** Whether a value is one of the reasons. A reason crossing a boundary is checked, not trusted. */
export function isAimedPathRefusal(value: unknown): value is AimedPathRefusal {
  return (AIMED_PATH_REFUSALS as readonly unknown[]).includes(value);
}

/** Requests the panel makes to the worker. Names are protocol: Orca routes by them. */
export const STATUS_REQUEST = "agent-profiles.status" as const;
export const TEAM_LIST_REQUEST = "agent-profiles.teamList" as const;
export const TEAM_STATUS_REQUEST = "agent-profiles.teamStatus" as const;
export const SET_MEMBER_REQUEST = "agent-profiles.setMember" as const;
export const RECHECK_REQUEST = "agent-profiles.recheck" as const;
export const SCRUB_REQUEST = "agent-profiles.scrub" as const;
export const READINESS_REQUEST = "agent-profiles.readiness" as const;

/** The worker posts this after it has written a team file, so open panels re-read (D18). */
export const TEAM_CHANGED_EVENT = "agent-profiles.teamChanged" as const;

export type PanelRequestName =
  | typeof STATUS_REQUEST
  | typeof TEAM_LIST_REQUEST
  | typeof TEAM_STATUS_REQUEST
  | typeof SET_MEMBER_REQUEST
  | typeof RECHECK_REQUEST
  | typeof SCRUB_REQUEST
  | typeof READINESS_REQUEST;

/** Every panel request name, so a test can assert the check fixture answers all of them. */
export const PANEL_REQUESTS: readonly PanelRequestName[] = [
  STATUS_REQUEST,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  SET_MEMBER_REQUEST,
  RECHECK_REQUEST,
  SCRUB_REQUEST,
  READINESS_REQUEST,
];

/** The tones Orca's status bar item and badges accept; the worker may not invent others. */
export type StatusTone = "neutral" | "success" | "warning";

/** The status bar item's own rendering. Only the bar prints it; the panel never reads it. */
export type StatusBarButton = { text: string; tone: StatusTone; tooltip: string };

/**
 * What one validation report said about one path, in the validator's own terms.
 *
 * A surface may style, sort and label an entry, and may say "this blocks Import" or
 * "this blocks Install" because the validator's own gate answers that; it may not coin
 * a category name of its own. A surface that said "this member is broken" would be a
 * second set of rules, and the two sets would disagree the first time the validator
 * changed (amendment 55).
 */
export type TeamStatusIssue = { path: string; message: string; layer: ValidationLayer | "unverified" };

/**
 * The three groups a validation entry belongs to, decided once for every surface.
 *
 * `counted` is the list a number on a screen may be taken from: an entry the rules refuse, which
 * the status line numbers and the panel lists. `reported` is an entry the rules raised and do not
 * refuse - a slot the file left for somebody to choose (`incomplete`), and a host rule this machine
 * answered with "not offered" - and `held` is a rule nobody here could ask at all (amendment 2).
 *
 * The distinction is not a matter of wording. A reported entry is printed on the page, so a badge
 * that reads as a clean bill of health above it is a number that disagrees with the list beneath it,
 * which is the defect ruling S8 refuses: a number on screen equals the list it describes. Whether an
 * `incomplete` entry blocks a save is the validator's gate's answer (`gateIssues`), and it is no
 * surface's to restate; what the surface may not do is call a file clean while its entries show.
 *
 * The three groups are exhaustive over `ValidationLayer | "unverified"`. A surface takes its
 * grouping from here rather than naming layers itself, so the panel, the viewer and the bar cannot
 * put the same entry in two groups.
 */
export const COUNTED_LAYERS: readonly ValidationLayer[] = ["structure"];
export const REPORTED_LAYERS: readonly ValidationLayer[] = ["host", "incomplete"];

/** Which of the three groups one entry's layer puts it in. */
export function entryGroup(layer: ValidationLayer | "unverified"): "counted" | "reported" | "held" {
  if (layer === "unverified") return "held";
  return COUNTED_LAYERS.includes(layer) ? "counted" : "reported";
}

/** The entries the rules raised without refusing them: the list a "reported" number describes. */
export function reportedIssues(issues: readonly TeamStatusIssue[]): TeamStatusIssue[] {
  return issues.filter((issue) => entryGroup(issue.layer) === "reported");
}

/**
 * How many entries this answer reports without refusing, which is the number a surface prints
 * when it has nothing counted and the page is not empty. Read off the answer, so the bar's clause,
 * the panel's badge and the viewer's headline all count the validator's own entries.
 */
export function reportedCount(answer: TeamAnswer): number {
  return answer.state === "team" ? reportedIssues(answer.issues).length : 0;
}

/**
 * How many entries this answer holds back unverified, which is the number a surface prints when
 * nothing is counted, nothing is reported, and the check still did not get to look. An entry nobody
 * was able to check is not an entry that passed: the slots behind it were never examined, so a
 * surface that renders the two alike tells a person their profiles were verified when the only thing
 * that happened is that nobody could ask. Counted through `entryGroup`, so no surface names a layer
 * of the validator's to reach its own number.
 */
export function heldCount(answer: TeamAnswer): number {
  return answer.state === "team" ? answer.issues.filter((issue) => entryGroup(issue.layer) === "held").length : 0;
}

/**
 * The bar's own text limit, and the two rules that read it.
 *
 * The item's text is the one string in this plugin that a person reads without asking for it, and
 * three things decide it: the state's fixed phrase, how many entries the rules counted against the
 * answer, and - when nothing was counted - how many the rules reported without refusing and how many
 * this host could not answer for. It lives here, beside `statusTone` and the two counts, because the
 * line is the ruling, not the worker's opinion of it: the worker prints what these functions return
 * and the state table holds the printed line to the same reading, so a second copy of the rule could
 * only ever be a copy that stopped reading.
 */
export const BAR_TEXT_LIMIT = 64;

/**
 * An unlistable directory in the bar's text, shortened from the front when the whole path cannot be
 * shown. The name of the directory is the part a person can act on, so the tail stays and the head
 * becomes the ellipsis.
 */
export function barDir(dir: string): string {
  const whole = `Profiles: could not read ${dir}`;
  if (whole.length <= BAR_TEXT_LIMIT) return whole;
  const marker = "Profiles: could not read …/";
  return `${marker}${dir.slice(-(BAR_TEXT_LIMIT - marker.length))}`;
}

/**
 * The item's text for this answer, and the only place that sentence is written.
 *
 * The count is the number of entries the rules *counted* against the answer, which the worker
 * measured; the two numbers below it are read off the answer itself, so no surface can print a total
 * the validator did not raise. `Profiles: OK` is the last arm and the narrowest: a team the rules had
 * nothing to say about at all. Entries reported without being refused are listed on the panel, so the
 * line numbers them instead of calling the file clean, and entries this host could not check are
 * `unverified`, the validator's own layer name and the card's word, so the line and the card say one
 * thing at two lengths.
 */
export function barTextFor(answer: TeamAnswer, problems: readonly string[]): string {
  const count = String(problems.length);
  switch (answer.state) {
    case "unchecked":
      return "Profiles: checking";
    case "none":
      return "Profiles: no team file";
    case "unlistable":
      return barDir(answer.dir);
    case "unreadable":
    case "invalid":
    case "refused":
      return `Profiles: ${count}`;
    case "ambiguous":
      return "Profiles: choose a team file";
    case "checkFailed":
      return "Profiles: the check failed";
    case "team": {
      if (problems.length !== 0) return `Profiles: ${count}`;
      const reported = reportedCount(answer);
      const held = heldCount(answer);
      // Both figures when the answer carries both kinds of entry. An answer can hold entries the rules
      // reported without refusing and entries this host could not check at the same time, and a line
      // naming only one of the two leaves a person reading a file they were never told was partly
      // unread. The unverified figure comes first: of the two claims, an entry nobody could check is
      // the one that cannot be recovered from anywhere else, so it is the one that outranks the other.
      // The item's limit is not tested here because it cannot bind - the two counts would have to reach
      // into the trillions to push this line past 64 characters - which is why `barDir` is the place
      // where `BAR_TEXT_LIMIT` does real work.
      if (reported !== 0 || held !== 0) {
        const parts: string[] = [];
        if (held !== 0) parts.push(`${String(held)} ${UNVERIFIED_WORD}`);
        if (reported !== 0) parts.push(`${String(reported)} reported`);
        return `Profiles: ${parts.join(", ")}`;
      }
      return "Profiles: OK";
    }
  }
}

/**
 * The one word a person meets for an entry this host could not check, whether it is the bar, the
 * status tooltip, the card's description, the Problems card, or a row in the unverified list. The
 * layer is named `unverified` and the internal group is `held`; those are the vocabulary surfaces
 * read from, and this is the sentence they put in front of a person. Kept beside the groups it
 * describes so a surface cannot quietly pick a synonym of its own, which is how `held` and
 * `not verified` both used to pass the suite over the same entry.
 */
export const UNVERIFIED_WORD = "unverified";

/** A member row, as the roster shows it. The toggle's checked state is `enabled`. */
export type TeamStatusMember = {
  name: string;
  enabled: boolean;
  /**
   * How the file says this member may be chosen, carried as the file said it. Absent is its own
   * fact: the file never mentions `selection`, and `SELECTION_DEFAULT` is what the lead may do with
   * the member because the schema decides so, not because anybody wrote it. A surface prints an
   * absent one with `defaultedText`, never as a bare token the author never chose.
   */
  selection?: Selection;
  whenToUse: string;
  notFor: string;
  writes: boolean;
};

/** The lead as the team file describes it, including the preset the plugin would write. */
export type TeamStatusLead = {
  name: string;
  bot: string;
  agent: string;
  model?: string;
  /**
   * What the file says about the lead's dispatch skill, carried as the file said it. Absent is
   * its own fact and a surface renders it as absent, taking the default from `DISPATCH_SKILL_DEFAULT`
   * in the schema: this branch installs nothing, so no read here may turn silence into a value,
   * and no surface may call the result installed or not.
   */
  dispatchSkill?: boolean;
  /** The mode the file names, or absent when it names none; the default is the schema's to hold. */
  projectMode?: ProjectMode;
};

/**
 * The one answer about the team file, and the only shape any surface may read.
 *
 * Each variant carries what that state established and nothing else: `path` exists only where a
 * file was resolved, `failure` only where a read failed, `names` only where a directory holds
 * candidates the plugin will not choose between. There is deliberately no optional `path` or
 * `failure`: an answer that could be a bare `{}` is an answer every surface has to guess at, and
 * guessing is how two files in a directory came to be drawn as "No team file". A state's tag is
 * the only thing that decides what a surface may say, so `none` and `ambiguous` can never again
 * arrive looking like each other, and neither can arrive looking like a team.
 *
 * `unchecked` and `checkFailed` are the two states of the *check* rather than of the file:
 * nothing has answered yet, and the check threw. They carry no file facts precisely so a
 * crashed or pending check cannot be read as a finished one, which is the collapse that left
 * `Profiles: checking` on screen forever.
 */
export type TeamAnswer =
  | { state: "unchecked" }
  | {
      state: "none";
      /** The directory the walk ran up from, which is the one the advice names. */
      searchedFrom: string;
    }
  | { state: "unlistable"; dir: string }
  | {
      state: "unreadable";
      path: string;
      origin: TeamTargetOrigin;
      failure: string;
      /**
       * Which of the four things a filesystem can say about a path this is, as the filesystem said
       * it. Absent when nothing would say, which is the one case a surface may not name a cause in.
       */
      cause?: ReadCause;
    }
  | { state: "invalid"; path: string; origin: TeamTargetOrigin; failure: string }
  | {
      state: "refused";
      path: string;
      origin: TeamTargetOrigin;
      failure: string;
      /**
       * Every entry the shape rules raised, in the validator's own paths, for the `refused` state
       * only. `failure` quotes the first of them for the surfaces that print one line; a surface
       * that counts what is wrong with the file counts this list, so a file with three things wrong
       * has three of them everywhere rather than one here and three there.
       */
      issues?: TeamStatusIssue[];
    }
  | { state: "ambiguous"; dir: string; names: string[] }
  | { state: "checkFailed"; failure: string }
  | {
      state: "team";
      path: string;
      /** How this file was chosen, so a surface can name it instead of implying it. */
      origin: TeamTargetOrigin;
      team: string;
      description?: string;
      lead: string;
      leadProfile: TeamStatusLead;
      members: TeamStatusMember[];
      issues: TeamStatusIssue[];
    };

/** Every state the union declares, in the order the status line and the check scenarios list them. */
export const TEAM_ANSWER_STATES = [
  "unchecked",
  "none",
  "unlistable",
  "unreadable",
  "invalid",
  "refused",
  "ambiguous",
  "checkFailed",
  "team",
] as const;

export type TeamAnswerState = (typeof TEAM_ANSWER_STATES)[number];

/**
 * The tone an answer earns, read by both surfaces so one answer cannot be coloured two ways.
 *
 * Success means exactly one thing: the check finished, the answer is a team, and the rules had
 * nothing to say about it at all - nothing counted against it, nothing they reported without
 * refusing, and nothing this host could not answer for. An entry reported without being refused is
 * printed on the page under the badge, so a green light above it is the reading S8 refuses; it is
 * not amber either, because nothing refuses. An entry nobody was able to check is not a pass at all
 * - the slots behind it were never examined - so it is amber, and a light that says the profiles
 * were verified when nobody could ask would be the same lie in the other direction.
 * Every other state names itself - a directory nobody could read, a file nobody could parse, a
 * directory holding candidates nobody chose - and none of them is green.
 */
export function statusTone(answer: TeamAnswer, problems: readonly string[]): StatusTone {
  if (answer.state !== "team") {
    if (answer.state === "unchecked" || answer.state === "none" || answer.state === "ambiguous") return "neutral";
    return "warning";
  }
  if (problems.length !== 0) return "warning";
  if (heldCount(answer) !== 0) return "warning";
  return reportedCount(answer) === 0 ? "success" : "neutral";
}

/**
 * The one sentence that says what a refusal did to the person's file.
 *
 * It is shared because it is a claim about what the plugin *did*, and two surfaces worded two ways
 * are two claims about one act. Every refusal naming a file carries it, and a refusal that carries
 * it wrote nothing: the write path is the worker's single writer, and every refusal returns before
 * a byte is asked for.
 */
export const FILE_LEFT_AS_IT_IS = "The file is left exactly as it is";

/** What the worker knows, and what both surfaces render in their own words. */
export type WorkerStatus = {
  /** Whether a check has finished. False while the first one is outstanding and after one threw. */
  checked: boolean;
  /** The one answer every surface derives from. Built once, by the worker. */
  team: TeamAnswer;
  /** The lines the count counts, in the worker's own words. The panel lists exactly these. */
  problems: string[];
  /** Classes the scrubber could not check here. Named on both surfaces, never counted. */
  hostFactsUnavailable: string[];
  /** The status bar item's private rendering: text, tone and tooltip are the bar's sentences. */
  bar: StatusBarButton;
};

/**
 * A team file a person named on a surface, carried with the request that reads it.
 *
 * It travels with every request rather than being held by the worker, so the worker has no
 * aim of its own: two open panels can be looking at two files, and a request that names no
 * file gets the search the worker can run unaided. `path` is the text as the person typed it;
 * the resolver decides what it means.
 */
export type TeamRequestTarget = { path: string };

/** The one field every read-side panel request carries: what to read, when the person named it. */
export type TargetedRequest = { target?: TeamRequestTarget };

/** What the panel may ask to change about one member: the only in-UI write the plugin has. */
export type SetMemberInput = { name: string; enabled: boolean } & TargetedRequest;

/**
 * The answer to that write, and the only thing that establishes the `write` claim class.
 *
 * `saved` and `unchanged` mean the worker wrote the member's `enabled` bit through the one write
 * path and re-read the file from disk, so the `team` answer is what the file holds now - not what
 * the click implied, and not a promise about what the lead will see, which is bot wiring this
 * branch does not have. `refused` is the worker answering and declining, with its own reason, and
 * the team answer is the file as it stands.
 */
export type SetMemberResult = {
  status: "saved" | "unchanged" | "refused" | "written-but-readback-failed";
  reason?: string;
  /** The team file re-read from disk, so the panel draws what the worker found after the write. */
  team: TeamAnswer;
};

/** One privacy finding: a class, a count, the path it was found at, and the field's digest. */
export type ScrubFinding = {
  path: string;
  rule: string;
  tier: "definite" | "possible";
  count: number;
  digest: string;
};

/** The worker's scan of the current team file: what an export would carry, in classes. */
export type ScrubAnswer = {
  path?: string;
  fields: number;
  clean: boolean;
  counts: Record<string, number>;
  findings: ScrubFinding[];
  /** The scrubber's own summary lines, in the scrubber's words; the panel shows them verbatim. */
  lines: string[];
  /** Classes the worker could not check here, in the words the status line and panel show. */
  unavailable: string[];
};

/** Whether an export may go ahead once the owner's acceptances are counted in. */
export type Readiness = { allowed: boolean; unresolved: ScrubFinding[]; fields: number };

/** A finding the owner has decided is not private, as the panel sends it and the worker checks it. */
export type ScrubAcceptance = { path: string; rule: string; digest: string };

/** The panel's answer to the readiness request: the acceptances it holds, as plain data. */
export type ReadinessInput = { accepted: readonly ScrubAcceptance[] } & TargetedRequest;

/**
 * The team files the plugin knows of. A listing, not a switcher: the worker resolves which one.
 *
 * `origin` says how the listed file was chosen, and the card must say it. "The plugin's own
 * resolution" is true of a search and false of a path a person typed, and a card that used the
 * first phrase for the second case would dress a person's own file in the plugin's authority.
 */
export type TeamList = {
  current?: string;
  dir?: string;
  files: string[];
  /**
   * A directory the search could not open. It travels with no `files`, because an empty listing
   * means "looked and found none" and this means nobody looked: a card that drew the two the same
   * would claim an absence the failed listing cannot support.
   */
  unreadableDir?: string;
  /** How the listed file was chosen, or absent when nothing was chosen. */
  origin?: TeamTargetOrigin;
  /** The directory an unaided search walked up from, which its advice has to name. */
  searchedFrom?: string;
  /**
   * The path a person aimed at, and what the worker established about it. Only the worker reads
   * the disk, so only the worker may say which of these happened; a card that guessed a cause
   * would be making the claim about the owner's disk that the walk never checked.
   *
   * `listed` says whether that path is among `files`. When it is not, `reason` names what was
   * measured - one of `AIMED_PATH_REFUSALS`, or absent when nothing would say - and the card says
   * that instead of the search's sentence about finding nothing.
   */
  aimed?: { path: string; listed: boolean; reason?: AimedPathRefusal };
};


// ---------------------------------------------------------------------------
// The proposal and save contract.
//
// Every team-file write a surface asks the worker to make goes through one pair
// of worker operations: `previewTeamWrite`, then `saveTeamWrite`. A caller never
// sends whole file bytes and never resolves a path of its own; it names a target
// and a change, and the worker reads, applies, validates, writes and reads back.
// The command line writes team files as well, from a process with no worker in
// it: it shares the proposal logic, the validator and the privacy scan named
// here, and states the guarantee it gives in `dev-docs/worker-save-contract.md`.
// The types below are that boundary, and `dev-docs/worker-save-contract.md` is the
// prose a caller builds against.
// ---------------------------------------------------------------------------

/** The preview request: nothing is written, and the answer carries the proposal. */
export const PROPOSAL_PREVIEW_REQUEST = "agent-profiles.proposalPreview" as const;
/** The confirmed write: the same target, change and tokens, and the caller's action behind it. */
export const PROPOSAL_SAVE_REQUEST = "agent-profiles.proposalSave" as const;

/** The two write requests, kept apart from `PANEL_REQUESTS` until a surface asks them. */
export const TEAM_WRITE_REQUESTS: readonly (typeof PROPOSAL_PREVIEW_REQUEST | typeof PROPOSAL_SAVE_REQUEST)[] = [
  PROPOSAL_PREVIEW_REQUEST,
  PROPOSAL_SAVE_REQUEST,
];

/**
 * Every request name the worker answers, and the only names it answers. Handler
 * registration is driven from this list, so a name outside it reaches no handler
 * at runtime: the list is the boundary, not a description of one. A save asks more
 * than a name, too - see `ProposalBase` for the token a save cannot do without.
 */
export const WORKER_REQUESTS: readonly (PanelRequestName | typeof PROPOSAL_PREVIEW_REQUEST | typeof PROPOSAL_SAVE_REQUEST)[] = [
  ...PANEL_REQUESTS,
  ...TEAM_WRITE_REQUESTS,
];

/**
 * What the caller holds about the bytes it read, echoed back on the save.
 *
 * The token is issued by the worker that answers the save and is not computed by
 * the caller: it is what a preview hands back as `readToken`, and a save
 * without one is refused. That is what makes "this was previewed" a fact the worker
 * checks instead of a claim a caller makes, so a caller cannot write a file it never
 * previewed, because it cannot produce a token for it. A token naming bytes the file
 * no longer holds is refused as `stale`; one this worker did not issue, or issued
 * before it was restarted, is refused by name. `absent` is the token for a file the
 * preview read and found not there, and it is what makes a create refuse to
 * overwrite a file that appeared in the meantime.
 */
export type ProposalBase = { kind: "bytes"; token: string } | { kind: "absent"; token: string };

/** The file a write is aimed at, named by the caller. The worker never picks one. */
export type ProposalTarget = { path: string };

/** What the caller approved in the preview, echoed back so the save can bind to it. */
export type ProposalApproval = { path: string; digest: string };

/** One request, in the shape the panel sends it. */
export type ProposalRequest = {
  /** The file to write, as the person named it on the surface. */
  target?: ProposalTarget;
  /** The change to apply. The worker applies it to the file's own document. */
  change?: TeamChange;
  /** What the caller read. A save without it has nothing to compare the file against. */
  base?: ProposalBase;
  /** The whole document a create would write. Required when `base` says the file is absent. */
  document?: unknown;
  /** The preview the person approved. Required for a save; it binds approval to the bytes. */
  approved?: ProposalApproval;
  /** Findings the owner already decided are not private, carried from the scrubber. */
  accepted?: readonly ScrubAcceptance[];
};

/** Every outcome one of the two write operations can report, by name. */
export const SAVE_OUTCOMES = [
  "previewed",
  "saved",
  "unchanged",
  "stale",
  "invalid",
  "ambiguous",
  "unreadable",
  "missing",
  "refused",
  "write-failed",
  "written-but-readback-failed",
  // A create whose bytes reached the file and then failed. `wrote` is true, because bytes did
  // reach it, and an entry is standing at the path: a create removes nothing, so the answer says
  // what the path holds and what the person can do about it rather than promising an empty path.
  "written-but-unfinished",
] as const;

export type SaveOutcome = (typeof SAVE_OUTCOMES)[number];

/** Whether a value is one of the outcomes a write may report. */
export function isSaveOutcome(value: unknown): value is SaveOutcome {
  return typeof value === "string" && (SAVE_OUTCOMES as readonly string[]).includes(value);
}

/**
 * The names a `refused` answer carries, so a caller branches on a name rather
 * than on a sentence.
 *
 * These are the refusals that are neither a stale read, an invalid proposal, nor
 * an ambiguous target, and each is a different next step for the person: aim at
 * a file, choose between candidates, fix a name, get an approval, decide a
 * finding, or wait for the owner.
 */
export const SAVE_REFUSAL_NAMES = [
  "no target",
  "not a team file name",
  "target is not the file on screen",
  "already holds a file",
  "approval is not for this write",
  "privacy finding is unresolved",
  "plugin check",
  "no document",
  "nothing to change",
  "not a team object",
  "no read token",
  "unknown read token",
] as const;

export type SaveRefusalName = (typeof SAVE_REFUSAL_NAMES)[number];

/** Whether a value is one of the named refusals. */
export function isSaveRefusalName(value: unknown): value is SaveRefusalName {
  return typeof value === "string" && (SAVE_REFUSAL_NAMES as readonly string[]).includes(value);
}

/** The bytes an answer reports about a file: what is on disk, or what was to be. */
export type ProposalBytes = { text: string; token: string };

/** What one write operation answered. `outcome` is the discriminator. */
export type WriteAnswer = {
  outcome: SaveOutcome;
  /** The file the answer is about, once one was settled on. */
  path?: string;
  /** How that file was arrived at, when one was. */
  origin?: TeamTargetOrigin;
  /**
   * Whether this call put bytes on disk. It is stated on every answer, because
   * the question a refusal leaves is exactly that; only `saved` and
   * `written-but-readback-failed` can say true, and the second says it because a
   * rename already happened.
   */
  wrote: boolean;
  /**
   * Whose look the writer's decision rested on, in the writer's own words: `false` when the write
   * decided from the answer it was handed, `true` when it asked the filesystem again. It is stated only
   * where a writer door made such a decision, so its absence says the answer came by another road - a
   * create proves the name free with its exclusive open and asked nothing beforehand. The claims it
   * covers are the bytes and the permission bits together, which is what lets `saved` be read as both.
   */
  reobserved?: boolean;
  /** The refusal's name, when `outcome` is `refused`. */
  refusal?: SaveRefusalName | EditRefusal;
  /** One sentence for a surface to show, in the worker's words. */
  reason?: string;
  /** The structure issues the save gate refused on: what `invalid` carries. */
  issues?: ValidationIssue[];
  /** The unrecognized keys, by name, which strict schema refusals report. */
  unknownKeys?: string[];
  /** The candidates a person must choose between: what `ambiguous` carries. */
  candidates?: { dir: string; names: string[] };
  /** What the filesystem said, when the answer is `unreadable`. */
  cause?: ReadCause;
  /** The bytes the file holds now, with the token to pass back on the next save. */
  current?: ProposalBytes;
  /** The bytes this call wrote or would write, with their digest. */
  intended?: ProposalBytes;
  /** What the change does, in one clause. The preview shows it; the save repeats it. */
  summary?: string;
  /** Host findings beside the save. They never gate it (plan, Owner decisions 1). */
  hostFindings?: ValidationIssue[];
  /** Host rules the host could not answer, so a surface says unverified rather than clean. */
  unverified?: UnverifiedEntry[];
  /**
   * The `incomplete` findings, which say a field is still unset rather than wrong.
   * They travel beside the save, exactly as host findings do, because the save gate
   * is structure only and a half-filled team stays savable.
   */
  incompleteFindings?: ValidationIssue[];
  /**
   * The credential a preview issues and its save has to carry back as `base.token`.
   * Signed by the worker that answered, over the file, the bytes it read and the
   * bytes it would write, so it is something only that worker could have produced
   * and something a caller cannot compute for a file it never previewed.
   */
  readToken?: string;
  /** Possible privacy findings: reported beside the save, decided by a person. */
  warnings?: ScrubFinding[];
  /** The classes the scrubber could not check here, named on both surfaces. */
  unavailable?: string[];
};

/** The answer to a preview, which is a `WriteAnswer` that wrote nothing. */
export type PreviewAnswer = WriteAnswer & { outcome: "previewed" };

/** The answer to a confirmed save. */
export type SaveAnswer = WriteAnswer;
// The two declarations below are the whole reason this module is shared rather than one file
// per side. They tell TypeScript the names in this file are real, so `plugin.request` and
// `plugin.on` type-check against the payloads above. A panel or worker that asks for a name
// this module does not declare fails to compile rather than meeting `undefined` at runtime,
// which is the cheaper place to find out.
declare module "orca" {
  interface PluginRequests {
    // Every read-side request names what to read. A request that carries no target gets the
    // search the worker can run unaided, and one that carries a target gets exactly that file:
    // the aim travels with the request, so the worker holds none of its own.
    [STATUS_REQUEST]: { input: TargetedRequest | undefined; output: WorkerStatus };
    [TEAM_LIST_REQUEST]: { input: TargetedRequest | undefined; output: TeamList };
    [TEAM_STATUS_REQUEST]: { input: TargetedRequest | undefined; output: TeamAnswer };
    [SET_MEMBER_REQUEST]: { input: SetMemberInput; output: SetMemberResult };
    [RECHECK_REQUEST]: { input: TargetedRequest | undefined; output: WorkerStatus };
    [SCRUB_REQUEST]: { input: TargetedRequest | undefined; output: ScrubAnswer };
    [READINESS_REQUEST]: { input: ReadinessInput | undefined; output: Readiness };
    // The two write requests. A preview takes the same request as the save and answers
    // without writing, so one shape travels both ways and a save cannot be aimed at a
    // different change than the one a person saw.
    [PROPOSAL_PREVIEW_REQUEST]: { input: ProposalRequest | undefined; output: WriteAnswer };
    [PROPOSAL_SAVE_REQUEST]: { input: ProposalRequest | undefined; output: WriteAnswer };
  }

  interface PluginPanelEvents {
    [TEAM_CHANGED_EVENT]: { path: string; reason: string };
  }
}
