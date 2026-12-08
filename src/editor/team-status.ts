// What the team viewer says about the file it is showing.
//
// Two lists, kept apart because they answer different questions. `problems` is the structure
// layer: the file is written in a way that will not load, and it is the reason the viewer says
// plainly that the team is not OK. `held` is every host rule this machine could not answer,
// which stays non-blocking and is never allowed to read as a defect (amendment 2): the frame has
// no filesystem and no CLI, so in the shipped editor every host rule arrives there.
//
// A badge reports one slot at one layer, and the layer is half of the fact. Saying which slot is
// wrong without saying what was established about it let an agent nobody could check read as an
// agent that is missing, which is a claim about the owner's machine that nothing ever made. So a
// slot nobody could ask about reads `not checked here`, and `missing` belongs only to a slot the
// validator found empty. This is the same table the panel draws, for the same reason.
//
// The frame makes no slot comparisons of its own: the validator's entries arrive at the path that
// names the field, and the row lists them. A hand-written trim or fold here is how a viewer and a
// validator start disagreeing about the same team.
//
// Browser-safe: it imports no runtime code.

import { entryGroup } from "../shared/protocol.ts";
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

/** What a badge is drawn as, so the stylesheet can colour it without reading the label. */
export type BadgeTone = "problem" | "warning" | "neutral";

/** One member's badge: what the validator established about the slot it got to. */
export type Badge = { tone: BadgeTone; label: string };

/** The team as the viewer draws it. */
export type TeamStatus = {
  /** The structure layer: what keeps this file from loading as a team. */
  /** The counted layer: the entries the rules refuse, which the headline numbers. */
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

/**
 * The slots a badge reports, most consequential first: no agent means nothing runs, and a member
 * with no `whenToUse` can never be chosen by the lead.
 */
export const BADGE_SLOTS = ["agent", "whenToUse", "model", "effort"] as const;
export type BadgeSlot = (typeof BADGE_SLOTS)[number];

/** The layer a badge was earned at, including the one that is not a layer at all. */
export type BadgeLayer = ValidationIssue["layer"] | "unverified";

/**
 * What each slot at each layer establishes, in the words the badge shows.
 *
 * `incomplete` is a slot the file carries and leaves blank, `host` is a value this machine turned
 * down, `unverified` is nobody having been able to ask, and `structure` is a value too malformed
 * to use.
 *
 * A slot carries a label only at a layer the rules can raise it at, which is not every layer for
 * every slot. `incomplete` is raised at `agent` and nowhere else: an `agent` the file omits
 * altogether is refused by the shape rules, and `model` and `effort` are legitimately absent - the
 * agent's own default runs and the agent's own effort goes with it - so a label for them there
 * would be a word for a finding the rules cannot make. `whenToUse` is nobody's host rule, so it is
 * raised at `structure` only. The set is checked against the validator's own answer in
 * `tests/team-editor.test.ts`, which is what keeps this table from growing a label, or losing one,
 * that nothing on any disk can earn.
 *
 * The one phrase for one fact: a slot left blank is `left blank`, the word the file's own field row
 * uses (`FILE_SAYS_BLANK`). It is not `missing`, which is absence wording about a key the frame has
 * seen, and not `not chosen`, because choosing is what the lead does with a member and says nothing
 * about what the author wrote.
 */
export const BADGE_LABEL: Record<BadgeSlot, Partial<Record<BadgeLayer, string>>> = {
  agent: { structure: "agent unusable", host: "agent not offered", incomplete: "agent left blank", unverified: "agent not checked here" },
  whenToUse: { structure: "whenToUse empty" },
  model: { structure: "model unusable", host: "model not offered", unverified: "model not checked here" },
  effort: { structure: "effort unusable", host: "effort refused", unverified: "effort not checked here" },
};

export const BADGE_TONE: Record<BadgeLayer, BadgeTone> = {
  structure: "problem",
  host: "warning",
  incomplete: "warning",
  unverified: "neutral",
};

/** The entries a badge can be earned from, one per slot, at the path that names the field. */
export type SlotEntry = { path: string; layer: BadgeLayer };

/**
 * The badge for one member or the lead: the first slot with something to report decides both the
 * label and the colour, and the layer is what the label claims. A member with entries the badge
 * has no slot for still says so rather than going quiet.
 */
export function badgeFor(path: string, entries: readonly SlotEntry[]): Badge | undefined {
  for (const slot of BADGE_SLOTS) {
    const entry = entries.find((each) => each.path === `${path}.${slot}`);
    if (entry === undefined) continue;
    const label = BADGE_LABEL[slot][entry.layer];
    // The first slot with something to report is the one the row speaks for, so an entry at that
    // slot whose layer the table has no word for is not passed over in favour of a later slot: it
    // sends the person to the list, which is what an entry the frame cannot name deserves.
    return label === undefined ? { tone: BADGE_TONE[entry.layer], label: "read the list" } : { tone: BADGE_TONE[entry.layer], label };
  }
  // An entry the badge has no slot for - `members.3` itself, or a field the validator invented -
  // still sends the person to the list rather than leaving the row looking clean.
  const first = entries.find((each) => each.path === path || each.path.startsWith(`${path}.`));
  return first === undefined ? undefined : { tone: BADGE_TONE[first.layer], label: "read the list" };
}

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
  // fine with them on the page. Only a file with neither earns the short `Team OK`.
  const headline =
    problemCount > 0
      ? `${String(problemCount)} ${problemCount === 1 ? "problem" : "problems"}: this file will not load as a team. Ask your agent to fix ${problemCount === 1 ? "it" : "them"}; this view cannot.`
      : reportedCount > 0
        ? `${String(reportedCount)} ${reportedCount === 1 ? "entry" : "entries"} reported. The file loads as a team, and each one is listed under the card it belongs to.`
        : heldCount > 0
          ? `Team OK. ${String(heldCount)} ${heldCount === 1 ? "value was" : "values were"} not checked on this host, so they are shown as unverified.`
          : "Team OK";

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
