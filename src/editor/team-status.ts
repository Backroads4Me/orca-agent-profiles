// What the team viewer says about the file it is showing.
//
// Three lists, kept apart because they answer different questions, and grouped by the shared
// `entryGroup` so no surface invents its own division. `problems` is the counted layer - the
// structure entries, a file written a way that will not load - and it is the reason the viewer says
// the file will not load as a team. `reported` is what the rules raised without refusing it: a host
// rule this machine's facts turned down, or a slot the file left for somebody to choose. `held` is
// every host rule this machine could not answer at all, which stays non-blocking and is never
// allowed to read as a defect (amendment 2): the frame has no filesystem and no CLI, so in the
// shipped editor every host rule arrives there. `entries` is the same entries once more, each with
// the layer it was raised at, which is what a badge reads.
//
// Badges are read from the one table in `src/shared/badges.ts`, which the panel reads too. A badge
// reports one slot at one layer, and the layer is half of the fact: labelling from the slot alone
// let an agent nobody could check read as an agent that is missing, which is a claim about the
// owner's machine that nothing ever made.
//
// The frame makes no slot comparisons of its own: the validator's entries arrive at the path that
// names the field, and the row lists them. A hand-written trim or fold here is how a viewer and a
// validator start disagreeing about the same team.
//
// Browser-safe: it imports no runtime code.

import { entryGroup } from "../shared/protocol.ts";
import type { SlotEntry } from "../shared/badges.ts";

// The badge vocabulary lives with the rules it describes rather than with either screen that draws
// it, so the panel and the frame cannot drift into two phrasings of one entry.
export { BADGE_LABEL, BADGE_SLOTS, BADGE_TONE, badgeFor } from "../shared/badges.ts";
export type { Badge, BadgeLayer, BadgeSlot, BadgeTone, SlotEntry } from "../shared/badges.ts";
import { validateTeam, type HostFacts, type UnverifiedEntry, type ValidationIssue, type TeamFile } from "../shared/schema.ts";

/** How one member reads in the member list. */
export type MemberStatus = {
  /** The member as the file spells it, which is the label a person reads. */
  name: string;
  /** `problem` is a line the validator reported, `unverified` only colours the row, `ok` is nothing to report. */
  tone: "ok" | "unverified" | "problem";
  /** The lines under the member, in the order the validator raised them. */
  lines: string[];
};


/** The team as the viewer draws it. */
export type TeamStatus = {
  /** The counted layer: the entries the rules refuse, which is what keeps this file from loading as a team, and what the headline numbers. */
  problems: ValidationIssue[];
  /** The entries the rules raised and do not refuse: a slot left to choose, a rule turned down. */
  reported: ValidationIssue[];
  /** Host rules this machine could not answer. Shown, never blocking (amendment 2). */
  held: UnverifiedEntry[];
  /** Every validator entry at the path that names its field, with the layer it was raised at, which is what a badge reads. */
  entries: SlotEntry[];
  members: MemberStatus[];
  /** The one line the viewer's header shows. */
  headline: string;
};

/** Every validator entry for the team, with the layer each one was raised at. */
function slotEntries(result: { issues: ValidationIssue[]; unverified: UnverifiedEntry[] }): SlotEntry[] {
  return [
    ...result.issues.map((issue) => ({ path: issue.path, layer: issue.layer })),
    ...result.unverified.map((entry) => ({ path: entry.path, layer: "unverified" as const })),
  ];
}

/** `members.3.whenToUse` and `members.3` belong to slot 3; nothing else does. */
function belongsTo(path: string, index: number): boolean {
  return path === `members.${index}` || path.startsWith(`members.${index}.`);
}

/**
 * The report for the team as the file holds it. `host` is absent in the frame, which is what turns
 * the host rules into held entries rather than problems (D9).
 */
export function teamStatus(team: TeamFile, host?: HostFacts): TeamStatus {
  const result = validateTeam(team, host);
  // "What is wrong with this file" is the counted layer: the entries the rules refuse. The
  // reported layer - a slot the file left for somebody to choose, and a host rule this machine
  // turned down - is on the page too, under its own heading, so a headline that called the file
  // fine over it would be a number disagreeing with the list beneath it (ruling S8). The held
  // entries belong to the held card, and a row wearing a neutral badge never sits under a card
  // that says the file is fine either.
  const problems = result.issues.filter((issue) => entryGroup(issue.layer) === "counted");
  const reported = result.issues.filter((issue) => entryGroup(issue.layer) === "reported");

  const members = team.members.map((member, index): MemberStatus => {
    const lines: string[] = [];
    for (const issue of result.issues) {
      if (belongsTo(issue.path, index)) lines.push(`${issue.path}: ${issue.message}`);
    }
    for (const entry of result.unverified) {
      if (belongsTo(entry.path, index)) lines.push(`${entry.path}: ${entry.message}`);
    }
    // The row's list is the validator's entries for this member and nothing else. A blank `agent`
    // is already raised there, at its own path, in the validator's own words; a second line about
    // the same slot in the frame's words gave one file two entries for one fact. And a file with no
    // `model` raises nothing at all - the agent's own default runs, which is what an absent model
    // means - so the frame inventing a line there was reporting a finding the rules never made. The
    // field row is where an absent slot is reported, as the file's own silence.
    const hasProblem = result.issues.some((issue) => belongsTo(issue.path, index));
    const hasUnverified = result.unverified.some((entry) => belongsTo(entry.path, index));
    const name = typeof member.name === "string" ? member.name : "";
    return {
      name,
      tone: hasProblem ? "problem" : hasUnverified ? "unverified" : "ok",
      lines,
    };
  });

  const problemCount = problems.length;
  const reportedCount = reported.length;
  const heldCount = result.unverified.length;
  // Three readings, and the digit in each is the length of the list that sits under it. The
  // counted entries keep the sentence about loading: a refused entry means the loader refuses the
  // file too. Reported entries are the file's own unfinished business - `loads as a team` is true
  // of them and is said - so the headline names how many there are rather than calling the file
  // fine with them on the page. The quiet reading states the two counts and the held count, which is
  // all the answer established: the frame has no filesystem and no CLI, so every host rule arrives
  // unanswered here, and a verdict of `OK` over values nobody on this machine checked would be a
  // cleanliness claim the answer did not make (D68).
  const headline =
    problemCount > 0
      ? `${String(problemCount)} ${problemCount === 1 ? "problem" : "problems"}: this file will not load as a team. Ask your agent to fix ${problemCount === 1 ? "it" : "them"}; this view cannot.`
      : reportedCount > 0
        ? `${String(reportedCount)} ${reportedCount === 1 ? "entry" : "entries"} reported. The file loads as a team, and each one is listed under the card it belongs to.`
        : heldCount > 0
          ? `Nothing was counted and nothing was reported. ${String(heldCount)} ${heldCount === 1 ? "value was" : "values were"} not checked on this host, so they are shown as unverified.`
          : "Nothing was counted and nothing was reported.";

  return { problems, reported, held: result.unverified, entries: slotEntries(result), members, headline };
}

/**
 * The status a document the viewer cannot read shows: its reason, and no team to draw.
 *
 * The headline is the plugin's own sentence and does not repeat the decoder's words. The decoder's
 * exact text belongs on the card beneath it, at the path that names it, which is where an agent reads
 * the key to fix; a headline that interpolates it says the same thing twice, and promises a key when
 * the file may not even parse. `reason` reaches the page once, as the card's line.
 */
const REFUSED_HEADLINE =
  "This file is not shown as a team. Ask your agent to fix the file; it is left exactly as it is.";

export function refusedStatus(reason: string): TeamStatus {
  const issue: ValidationIssue = { path: "file", message: reason, layer: "structure" };
  return {
    problems: [issue],
    reported: [],
    held: [],
    entries: [{ path: issue.path, layer: issue.layer }],
    members: [],
    headline: REFUSED_HEADLINE,
  };
}

/**
 * The viewer is mounted and Orca has not sent a document yet. Nothing has been read, so nothing can be
 * reported wrong: the refusal wording names a key and sends the person to their agent, which would
 * describe a defect nobody found.
 */
export function waitingStatus(): TeamStatus {
  return { problems: [], reported: [], held: [], entries: [], members: [], headline: "Waiting for Orca to send this file. Nothing has been read yet." };
}
