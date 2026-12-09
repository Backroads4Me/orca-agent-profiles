// The state table: the one contract the panel suite, the worker suite and the `plugin check`
// scenarios are all generated from.
//
// Five review rounds rejected this panel for the same finding - a surface stating something the
// worker's answer did not establish - and twice the suite itself pinned the false claim, because
// each screen's expectations were hand-written beside the code rather than derived from the
// states. This module is the derivation. One row per state the `TeamAnswer` union declares, plus
// the three toggle outcomes and the two panel pre-states, each row carrying the situation to
// build, the sentences it must draw, and the claim classes it must not.
//
// Two rules keep the table honest. A row may fix *claims*, never *facts*: for a `drive: "worker"`
// row the expected bar rendering is what the real worker produced over the fixture, and a row whose
// hand-written `bar` disagrees with the worker is itself the failure. And a state cannot be added
// without a row: `tests/panel.test.ts` and `tests/worker.test.ts` both iterate `STATE_ROWS`, and a
// test asserts the rows cover every member of `TEAM_ANSWER_STATES`, so a new variant with no row
// fails the suite instead of going unexamined.
//
// `dev/check-scenarios.ts` renders these rows into `dist/panel.check.ts`, so a `plugin check`
// scenario cannot drift from what the worker actually answers either.
//
// The wording a row may not use is the table's to own as well: `assertNoForbiddenClaims` holds the
// panel, the worker's own sentences, the MCP server's refusal and the CLI's refusal to the one
// `CLAIMS` list, so a claim is banned once rather than once per surface.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type {
  Readiness,
  ScrubAnswer,
  TeamList,
  StatusTone,
  TeamAnswer,
  TeamAnswerState,
  TeamStatusIssue,
  WorkerStatus,
} from "../src/shared/protocol.ts";
import { statusFrom, teamAnswer } from "../src/worker/main.ts";
import type { ReadFs, TeamTargetOrigin } from "../src/shared/team-target.ts";
import { validTeam, validTeamText } from "./team-fixtures.ts";

/** How a row is produced: the real worker over a real tree, or an answer no real file yields. */
export type Drive = "worker" | "mock";

/**
 * The two states that belong to the panel rather than to the answer: the screen while a request is
 * outstanding, and the screen after a request that did not answer. Neither is a member of the answer
 * union, so no rule about the union can hold them, and their rows are the only place they are
 * written down. The ruling's §7.4 names both among the scenarios the suite must cover, which is why
 * the build insists a row exists for each.
 */
export const PANEL_PRE_STATES = ["asking", "unanswered"] as const;
/** The five things a surface can wrongly claim. Every row forbids the ones its answer lacks. */
export type ClaimClass = "absence" | "cleanliness" | "installation" | "count" | "write";

/** One claim class: sentences that give it away, and words that give it away on their own. */
export type ClaimSet = { phrases: readonly string[]; words?: readonly string[] };

/**
 * What each claim class sounds like, so "forbidding a class" is a string test and not a judgement.
 *
 * `phrases` are matched without regard to case - `No team file` and `no team file` are the same
 * claim about the owner's disk, and a list that caught only one of them would be a check on
 * punctuation. `words` are matched on word boundaries, which is what keeps an installation probe
 * from tripping on a section title that merely contains the word "Install".
 */
export const CLAIMS: Record<ClaimClass, ClaimSet> = {
  // Absence is established by exactly one state: the walk listed every directory it could and
  // found nothing. Anywhere else it is a claim about the owner's disk that nobody made.
  //
  // The last four are the owner's two walkthrough findings about the words a surface reaches for
  // when it has no answer. `agent missing`, `model missing` and `effort missing` are the member
  // and lead badges: a slot the file leaves blank is a blank in the file, and only the layer that
  // examined it may say which, so a badge that calls the agent, the model or the effort `missing`
  // states an absence nobody looked for. `there is no readable file at` is the `unreadable`
  // failure sentence, an absence verdict about a path the plugin did reach - including a path
  // that is a directory, and a file blocked by its own mode. Both are the same class of sentence:
  // one that speaks about what is not there when the only thing established is that this surface
  // could not say.
  absence: {
    phrases: [
      "No team file",
      "no team file was found",
      "no team file could be resolved",
      "no *.team.json",
      "agent missing",
      "model missing",
      "effort missing",
      "there is no readable file at",
    ],
  },
  // Cleanliness needs a file that was read *and* a count of zero; a check that never ran, or a
  // file nobody could read, earns neither.
  //
  // `Team OK` is the viewer's headline for a file with nothing counted and nothing reported, and it
  // is the bare verdict the owner's walkthrough rejected: the slots behind it are host rules this
  // machine never answered, so two words are a clean bill of health for profiles nobody asked
  // about. A qualifier in the sentence beneath it does not rescue the verdict, because the
  // qualifier is a second sentence while the headline is what a person reads first.
  cleanliness: {
    phrases: [
      "Profiles: OK",
      "no problems",
      "nothing the validator reported",
      "The structure rules found nothing",
      // The panel's own Problems card, written out because a class that forbids a neighbour of the
      // sentence on screen forbids nothing. This card drew all three, green tick included, over
      // entries the host could not check, on rows that forbid this class, and the suite passed: the
      // list carried "nothing the validator reported" while the panel said "nothing the rules
      // reported". The tone is fixed in `src/panel/panel.tsx`; these are the words that hid it.
      "Nothing the rules reported",
      "This file holds no entry the rules had a word against",
      "the rules had nothing to report about this file",
      "Team OK",
    ],
  },
  // Nothing in this branch installs, checks, or can check anything, so no surface may use the
  // vocabulary at all - the Lead card's `dispatchSkill` included.
  installation: { phrases: [], words: ["installed", "uninstalled", "installation"] },
  // The count is `WorkerStatus.problems`, and only that. It has no phrases because a count is not a
  // sentence: any wording can carry a wrong number and any wording can be reworded around, so a
  // phrase list could only ever forbid a style. The class is enforced structurally instead, in
  // `tests/panel.test.ts`: for every row the panel's listed problem lines (`Row`s keyed
  // `blocking.N`) must be exactly the worker's `problems`, in order and in the worker's own words,
  // and every digit the screen prints about problems - the badge's "N problems" and the card's
  // "N counted" - must equal that list's length, and a row whose worker counted something has to
  // print that number somewhere. All four ways a screen can lie about a count are therefore the same
  // failure on every row that has a status: a digit with no lines behind it, lines with no digit
  // behind them, a digit that disagrees, and a line the worker never wrote.
  count: { phrases: [] },
  // Only a `saved` or `unchanged` write establishes anything about a write, and then only that the
  // file holds the value. No surface may promise what the lead will see.
  write: { phrases: ["the lead will now see", "the lead now sees", "will now receive", "installed for the lead"] },
};

/**
 * What makes a forbidden phrase a word that matters, rather than a word kept on faith.
 *
 * A phrase in `CLAIMS` is either spoken by something real or is a ban on a wording that is gone or
 * refused. Both are legitimate; neither may be unnamed, because the difference between them is only
 * visible when it is written down, and a list nobody can account for is edited by memory. Four shapes,
 * and `tests/walkthrough-claims.test.ts` checks each against the tree rather than trusting the text:
 *
 * - `spokenIn` - a file under `src/` spells the phrase, so the list is refusing live text.
 * - `screenedBy` - a row's own declared strings contain it, so the list and that row disagree about a
 *   screen the row approves, which is the case a render-derived guard cannot see.
 * - `retiredBy` - a decision contains the exact refusal sentence for the phrase. The test requires
 *   one `No surface may render \`phrase\`.` sentence in that decision and nowhere else.
 * - `refusedShape` - no decision names the wording, and what is refused is a shape of sentence. This is
 *   the weakest shape and is marked as such, so it is the first place to look when a phrase needs a
 *   decision rather than a description.
 */
export type ClaimAuthority =
  | { readonly spokenIn: string }
  | { readonly screenedBy: string }
  | { readonly retiredBy: { readonly decision: string; readonly title: string } }
  | { readonly refusedShape: string };

/** Keyed by the phrase exactly as `CLAIMS` lists it. Both directions are checked; an orphan fails. */
export const CLAIM_AUTHORITIES: Readonly<Record<string, ClaimAuthority>> = {
  "No team file": { spokenIn: "src/worker/main.ts" },
  "no team file was found": { spokenIn: "src/worker/main.ts" },
  // D61 gives the absence sentence to the search surface alone, so these two are what keeps a check
  // that never listed anything from reporting an empty disk.
  "no team file could be resolved": { retiredBy: { decision: "D61", title: "advice belongs to the surface that gives it, and only a search may say there is no team file" } },
  "no *.team.json": { retiredBy: { decision: "D61", title: "advice belongs to the surface that gives it, and only a search may say there is no team file" } },
  "agent missing": { retiredBy: { decision: "D66", title: "a badge carries a word only for what the rules can raise" } },
  "model missing": { retiredBy: { decision: "D66", title: "a badge carries a word only for what the rules can raise" } },
  "effort missing": { retiredBy: { decision: "D66", title: "a badge carries a word only for what the rules can raise" } },
  "there is no readable file at": { spokenIn: "src/worker/teams.ts" },
  "Nothing the rules reported": { spokenIn: "src/panel/panel.tsx" },
  "This file holds no entry the rules had a word against": { spokenIn: "src/panel/panel.tsx" },
  "the rules had nothing to report about this file": { spokenIn: "src/panel/panel.tsx" },
  // A row that declares this bar text is the list disagreeing with itself unless the row also exempts
  // it, which is exactly the disagreement the row's own vocabulary has to settle.
  "Profiles: OK": { screenedBy: "S7-team-spotless" },
  "no problems": { spokenIn: "src/worker/main.ts" },
  "nothing the validator reported": { retiredBy: { decision: "D63", title: "the rules' entries are counted in two groups, and a screen never calls a file clean over the group it does not count" } },
  "The structure rules found nothing": { retiredBy: { decision: "D63", title: "the rules' entries are counted in two groups, and a screen never calls a file clean over the group it does not count" } },
  // Spelled by nothing under src/ since the viewer's replacement headline landed. This entry is the
  // only thing refusing the bare verdict's return, which is what a set derived from drawn pages has
  // no opinion about.
  "Team OK": { retiredBy: { decision: "D63", title: "the rules' entries are counted in two groups, and a screen never calls a file clean over the group it does not count" } },
  // All four are refused by D73, which settles what each write surface can observe and therefore what its
  // screen may say. The notes beneath gloss that decision rather than restating it, and a gloss is the
  // kind of text that outlives what it glossed: where a note and D73 disagree, the decision governs and
  // the note is what changes.
  //
  // Spelled only inside two comments that argue for the refusal, in `src/worker/main.ts` and
  // `src/panel/panel.tsx`, so no screen draws it and this was always a ban rather than a live spelling.
  "the lead will now see": { retiredBy: { decision: "D73", title: "a write screen reports what it did to the file, and promises nothing a person has to do afterwards" } },
  // The same claim in another tense: the lead's attention, where the save established bytes.
  "the lead now sees": { retiredBy: { decision: "D73", title: "a write screen reports what it did to the file, and promises nothing a person has to do afterwards" } },
  // Nothing here queues, sends or notifies anybody, so a delivery after a save is an act nobody performed.
  "will now receive": { retiredBy: { decision: "D73", title: "a write screen reports what it did to the file, and promises nothing a person has to do afterwards" } },
  // The shape sits in two classes at once and D73 refuses it in both. The plugin may still say it installed
  // its own server copy, skill set and team CLI at activation, which is a different and provable claim.
  "installed for the lead": { retiredBy: { decision: "D73", title: "a write screen reports what it did to the file, and promises nothing a person has to do afterwards" } },
};

/** One `**D<n> - heading` entry of the decision register and the text written beneath it. */
export type DecisionBody = {
  readonly id: string;
  readonly body: string;
};

/**
 * The decision register split into entries, the way the retired-wording rule reads it.
 *
 * A body begins with its own heading's words, so a citation is checked by reading the heading back
 * off the body rather than by matching a rendered line. Exported because the mutation cases plant
 * their defect in the register text this function reads, and a second parser would be a second
 * rule: the split here is the one the guard uses.
 */
export function decisionBodies(register: string): DecisionBody[] {
  const bodies: DecisionBody[] = [];
  for (const heading of register.matchAll(/^\*\*(D\d+) - /gm)) {
    const at = heading.index ?? 0;
    const next = register.indexOf("\n**D", at);
    bodies.push({ id: heading[1] as string, body: register.slice(at + heading[0].length, next < 0 ? register.length : next) });
  }
  return bodies;
}

/**
 * What the retired-wording rule finds wrong with one phrase's citation, as faults in words to act on.
 *
 * A retired phrase has one authority: exactly one sentence of the shape
 * `No surface may render \`phrase\`.` in the register as a whole, and that sentence inside the
 * decision the phrase cites. Both halves are needed, and each fails on its own: an authority that
 * appears twice says nothing about which ruling governs the wording, and an authority that lives in
 * some other decision is a citation a reader cannot follow.
 *
 * The register arrives as text and the citation as an argument, so the same function answers for
 * the register in force and for a register with a defect planted in it, which is what lets
 * `tests/walkthrough-claims.test.ts` prove the rule bites rather than trust that it does.
 */
export function retiredWordingFaults(
  phrase: string,
  retiredBy: { readonly decision: string; readonly title: string },
  register: string,
): string[] {
  const bodies = decisionBodies(register);
  const key = (value: string): string => value.replace(/\*\*/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const refusal = /^No surface may render `([^`\n]+)`\.$/gm;
  const entry = bodies.find((each) => each.id === retiredBy.decision);
  if (entry === undefined) {
    return [`${JSON.stringify(phrase)} is retired by ${retiredBy.decision}, which the register carries no heading for`];
  }
  const faults: string[] = [];
  if (!key(entry.body).startsWith(key(retiredBy.title))) {
    faults.push(`${JSON.stringify(phrase)} cites ${retiredBy.decision} as "${retiredBy.title}", which is not the heading that decision carries`);
  }
  const refusals = bodies.flatMap((body) =>
    [...body.body.matchAll(refusal)].map((match) => ({ decision: body.id, operand: match[1] ?? "" })),
  );
  const matching = refusals.filter((each) => each.operand.toLowerCase() === phrase.toLowerCase());
  if (matching.length !== 1) {
    const nearby = [...entry.body.matchAll(refusal)].map((match) => match[1] ?? "");
    const instead = nearby.length === 0 ? "" : `, while ${retiredBy.decision} refuses ${nearby.map((each) => JSON.stringify(each)).join(", ")}`;
    faults.push(
      `${JSON.stringify(phrase)} needs one exact "No surface may render" statement in the register and the register holds ${String(matching.length)}${instead}`,
    );
    return faults;
  }
  if (matching[0]?.decision !== retiredBy.decision) {
    faults.push(`${JSON.stringify(phrase)} is refused by ${matching[0]?.decision ?? "no decision"}, not ${retiredBy.decision}`);
  }
  return faults;
}

/**
 * A phrase this list forbids that one named file is still allowed to spell, with the reason it is
 * allowed and the change that retires the allowance.
 *
 * An allowance is the only way a forbidden phrase may stay in the tree, so it is written down
 * rather than left out of the list: `tests/walkthrough-claims.test.ts` reads the strings every
 * file under `src/` spells and fails on any spelling no allowance covers, fails an allowance
 * whose file has stopped spelling the phrase, and fails one with no reason or no retirement. The
 * shape is the one `tests/team-editor.test.ts` already uses for who may spell a schema default,
 * where an exemption nobody needs is a hole with paperwork.
 *
 * Two scopes decide how far an allowance reaches, and the difference is the whole of the guard.
 *
 * A `spelling` allowance lets the named file keep the words in its source and nothing more: every
 * surface is still held to the phrase, so a screen that draws it fails. This is the scope for a
 * table of labels no row renders yet, where the file has to keep compiling while its owner changes
 * the wording.
 *
 * A `wording` allowance additionally reads the phrase off the row vocabulary, so no surface is
 * caught saying it. That is the wider hole, and it is only for a sentence a surface genuinely
 * speaks today, which the suites would otherwise fail on for wording another slice owns. Each such
 * entry names the change that ends it rather than a ruling that the wording is right.
 */
export type ClaimExemption = {
  /** The forbidden phrase, as `CLAIMS` spells it. */
  phrase: string;
  /** The one file allowed to spell it, repo-relative. */
  file: string;
  /**
   * How far the allowance reaches. `spelling` forgives the file's source only; `wording` also
   * lifts the phrase out of what any surface is checked against, which is the wider concession.
   */
  scope: "spelling" | "wording";
  /**
   * The exact strings this entry forgives inside `file`, one list item per spelling.
   *
   * An allowance forgives these strings, not the file's whole vocabulary. Without this, a file named
   * by one allowance could write the forbidden phrase again in a new place and the guard would read
   * the file as forgiven rather than as holding a second claim, which is the same failure the repo
   * keeps meeting: a check that passes because it stopped looking.
   */
  forgives: readonly string[];
  /** Why this file's spelling is not the claim the list forbids. */
  because: string;
  /** The change that makes the allowance unnecessary, named so a reader can go and look. */
  retiresWhen: string;
};

/**
 * The allowances in force. Every entry is one of the owner's walkthrough findings that another
 * slice owns the wording for: findings 10 and 11 rewrite the `unreadable` sentence to name the
 * cause, and findings 4 and 16 choose one phrase for a slot the file leaves blank. Neither is
 * settled here; these entries are their deadline, and each goes the day its wording lands.
 */
export const CLAIM_EXEMPTIONS: readonly ClaimExemption[] = [
  {
    phrase: "there is no readable file at",
    file: "src/worker/teams.ts",
    scope: "wording",
    forgives: ["there is no readable file at "],
    because: "the loader's own `unreadable` failure sentence. The panel, the status bar, the CLI and the MCP server each quote it and none of them holds a copy of its own, so the one file named is the one file that writes it",
    retiresWhen: "findings 10 and 11 make a named path name the cause it failed for instead of answering with an absence verdict",
  },
];

/**
 * The phrases a `wording` allowance lifts out of every surface's check, lowercased the way the list
 * matches them.
 *
 * This is the only place an allowance reaches a check, and it reads `scope` as well as the phrase:
 * a `spelling` allowance forgives one file's source and leaves the phrase in every row's
 * vocabulary, so only a phrase a surface genuinely speaks today is lifted. Both are read off
 * `CLAIMS`, so a phrase that leaves the list takes its allowance with it.
 */
export function exemptPhraseKeys(): ReadonlySet<string> {
  const listed = new Set(
    (Object.keys(CLAIMS) as ClaimClass[]).flatMap((kind) => CLAIMS[kind].phrases.map((phrase) => phrase.toLowerCase())),
  );
  return new Set(
    CLAIM_EXEMPTIONS.filter(
      (each) => each.scope === "wording" && listed.has(each.phrase.toLowerCase()),
    ).map((each) => each.phrase.toLowerCase()),
  );
}

/**
 * Why a `wording` allowance is a hole in the guard unless three things hold about it, as the faults
 * of a table, so the check can be run on a table that is not the current one.
 *
 * Lifting a phrase out of every row's vocabulary is the widest concession the table can make: after
 * it, no surface anywhere is caught saying that sentence. So an entry may only be made when
 *
 *   - it is the **only** entry naming that phrase, because two files spelling one sentence is a
 *     convention, not one sentence in one place, and lifting a convention hides it everywhere;
 *   - its `file` is the **only** file under `src/` that spells it, for the same reason read off the
 *     tree rather than off the table, which a table entry cannot vouch for itself;
 *   - some state-table row's own declared text **speaks** it, because that is what makes the
 *     allowance load-bearing. An allowance for a sentence no checked row says forgives a claim
 *     nobody makes, and a phrase can only stop being caught by a screen that never said it.
 *
 * The third condition is the one no edit to the table can satisfy on its own: an entry whose scope
 * is widened from `spelling` to `wording` earns nothing unless a row is already being held to the
 * phrase, so widening is caught rather than rewarded.
 */
export function wordingAllowanceFaults(
  exemptions: readonly ClaimExemption[],
  options: {
    /** Every file under `src/` spelling each phrase, keyed by the lowercased phrase. */
    spellers: ReadonlyMap<string, readonly string[]>;
    /** Each checked row's own declared text, lowercased and joined per row. */
    spokenByRows: readonly string[];
  },
): string[] {
  const faults: string[] = [];
  for (const each of exemptions) {
    if (each.scope !== "wording") continue;
    const key = each.phrase.toLowerCase();
    const naming = exemptions.filter((other) => other.phrase.toLowerCase() === key);
    if (naming.length !== 1) {
      faults.push(
        `"${each.phrase}" is forgiven by ${String(naming.length)} entries, one per spelling file; a wording allowance forgives one sentence in one place, so widen nothing until the sentence itself goes`,
      );
    }
    const spellers = options.spellers.get(key) ?? [];
    if (spellers.length !== 1 || spellers[0] !== each.file) {
      faults.push(
        `"${each.phrase}" is under a wording allowance, ${spellers.length === 0 ? `and no file under src/ still spells it` : `and ${spellers.join(", ")} spell it`}, so lifting it hides the claim from every surface with ${each.file} as the only named excuse`,
      );
    }
    if (!options.spokenByRows.some((text) => text.includes(key))) {
      faults.push(
        `"${each.phrase}" is lifted from every row's vocabulary and no row's own text speaks it, so the allowance forgives a sentence no checked surface says`,
      );
    }
  }
  return faults;
}


/**
 * One row by id, so a suite outside the panel can ask the table what a state may not say instead
 * of hand-copying the wording. A row that has gone is a failure of the asking, not of the surface,
 * and it says so rather than silently checking nothing.
 */
export function stateRow(id: string): StateRow {
  const row = STATE_ROWS.find((each) => each.id === id);
  if (row === undefined) throw new Error(`the state table has no row "${id}" to take forbidden wording from`);
  return row;
}

/**
 * The claim vocabulary a row forbids: every sentence and bare word of the classes it names.
 *
 * This is the one list. The panel takes it through `tests/panel.test.ts`, and the worker's own
 * sentences, the MCP server's refusal and the CLI's refusal are held to it by
 * `assertNoForbiddenClaims`, because the claim a person reads is the same claim whichever surface
 * prints it. Three hand-written `does not include "no team file"` checks drift apart the first
 * time one sentence is rephrased, which is how the MCP server and the CLI came to be able to
 * report an unlistable directory as a directory with nothing in it while every test stayed green.
 */
export function forbiddenVocabulary(row: StateRow): { phrases: string[]; words: string[] } {
  // A phrase under allowance is read off the row's vocabulary here and nowhere else, which is what
  // lets the suites keep running while another slice owns the wording. `CLAIMS` keeps the phrase,
  // so the list still says it is a claim; `tests/walkthrough-claims.test.ts` is what bounds the
  // allowance to the one file that spells it.
  const exempt = exemptPhraseKeys();
  return {
    phrases: [...new Set(row.forbidden.flatMap((kind) => [...CLAIMS[kind].phrases]))].filter(
      (phrase) => !exempt.has(phrase.toLowerCase()),
    ),
    words: [...new Set(row.forbidden.flatMap((kind) => CLAIMS[kind].words ?? []))],
  };
}

/**
 * Which of the forbidden sentences a piece of text says.
 *
 * Matched without regard to case: `No team file` and `no team file` are the same claim about the
 * owner's disk, so a check that caught only the capitalised form would be a check on punctuation.
 */
export function forbiddenPhraseHits(text: string, phrases: readonly string[]): string[] {
  const spoken = text.toLowerCase();
  return phrases.filter((phrase) => spoken.includes(phrase.toLowerCase()));
}

/**
 * Hold the sentences one surface chose for a state to the table's vocabulary for that state.
 *
 * `surface` names who is speaking, so a failure points at the file whose sentence it is rather
 * than at a number. The classes are the row's own: the count class is deliberately phraseless in
 * `CLAIMS` and is enforced structurally in `tests/panel.test.ts`, so a surface is never failed for
 * a digit and never forgiven for a claim.
 */
export function assertNoForbiddenClaims(row: StateRow, surface: string, said: readonly string[]): void {
  const text = said.join(" | ");
  const hits = forbiddenPhraseHits(text, forbiddenVocabulary(row).phrases);
  assert.deepEqual(
    hits,
    [],
    `${surface} says ${hits.map((hit) => JSON.stringify(hit)).join(", ")} over a "${row.state}" answer. ${row.note} That is a claim this answer does not establish; it said: ${text}`,
  );
}
/**
 * Which of the bare words a claim turns on an excerpt uses, matched as whole words and without
 * regard to case.
 */
export function forbiddenWordHits(text: string, words: readonly string[]): string[] {
  const spoken = text.toLowerCase();
  return words.filter((word) => new RegExp(`\\b${word.toLowerCase()}\\b`).test(spoken));
}

/**
 * Hold a surface's *own* wording to the row's bare words.
 *
 * `CLAIMS` carries some classes as words rather than sentences - `installation` is
 * `{ phrases: [], words: ["installed", "uninstalled", "installation"] }` - so a surface checked only
 * against phrases can make such a claim in any words it likes. Words are matched where the surface
 * chose them and not where it quotes someone else: the panel applies them to the labels it writes and
 * exempts a validator sentence it repeats, and the bar's line and tooltip are the worker's own
 * wording, so they carry them. Phrases are the wider net and reach quoted text too.
 */
export function assertNoForbiddenWords(row: StateRow, surface: string, said: readonly string[]): void {
  const text = said.join(" | ");
  const hits = forbiddenWordHits(text, forbiddenVocabulary(row).words);
  assert.deepEqual(
    hits,
    [],
    `${surface} says ${hits.map((hit) => JSON.stringify(hit)).join(", ")} over a "${row.state}" answer. ${row.note} That is the vocabulary of a claim this answer does not establish; it said: ${text}`,
  );
}

/**
 * The sentences the panel is allowed to use for the three claims that arrived as three separate
 * patches once: the change the worker refused, the slot this host could not check, and the toggle
 * that saved. They are rows of this one table beside the five claim classes, so the callout and the
 * badge cannot drift into wording their own tests invented, and a sixth claim is one more row.
 */
export const WORDING = {
  /** A refusal is the worker answering. Its own title, danger tone, its own reason beneath it. */
  refusedChange: { title: "The worker refused the change", tone: "danger" },
  /** A request nobody answered is a different failure and must not wear the refusal's sentence. */
  unanswered: { title: "The worker could not answer", tone: "danger" },
  /** A slot nobody could check is named as unchecked. It is never called missing, absent or unusable. */
  unchecked: "not checked here",
  /**
   * What the plugin's only in-UI write may claim. A `saved` or `unchanged` establishes that the file
   * holds the value and nothing else, so the panel adds no sentence of its own: the roster it draws
   * is the file re-read from disk, and the switch carries the value that came back. Anything beyond
   * that - what the lead will now see, whether the bot folder exists - is `CLAIMS.write`.
   */
  writeSays: null,
} as const;

/**
 * Sentences the status bar owns. They name a place a person can only be standing in one surface,
 * so they are forbidden strings in every panel row: a person already inside the panel must not be
 * told to open the panel.
 *
 * Each entry is a sentence a file under `src/` actually spells, and
 * `tests/walkthrough-claims.test.ts` refuses an entry that no file spells: an allowlist entry nobody draws
 * is not inert, because it goes on forgiving its phrase after the wording moves on, and nothing fails
 * while it does. So presence in the code is what earns a place here, the same standard the badges and
 * `CLAIMS` are held to.
 */
const PLUGIN_PREFIX = "Agent Profiles: ";

/**
 * The item's command sentence, read off the worker's source rather than retyped here.
 * `tests/decisions.test.ts` holds the record's prose to those words by equality, so a transcription kept
 * beside it would be free to drift from the thing it is compared with. The module is read as text rather
 * than imported for the reason that guard gives: a table of expected wordings has no business dragging the
 * worker's module graph - zod, the CLI layer, the Node halves - into a comparison that wants one string.
 */
function openTeamSentence(): string {
  const source = readFileSync(new URL("../src/worker/main.ts", import.meta.url), "utf8");
  const literal = /^export const OPEN_TEAM_SENTENCE = "([^"]+)";$/m.exec(source)?.[1];
  if (literal === undefined) {
    throw new Error(
      'src/worker/main.ts no longer exports OPEN_TEAM_SENTENCE as a plain string literal, so the bar has no fixed wording to derive and this table would be forgiving a sentence nobody speaks',
    );
  }
  return literal;
}

/**
 * That sentence in every shape the bar can draw it: whole, without the plugin's own prefix, and cut at the
 * clause naming the box, each in both cases. Derived rather than listed, so what this table forgives is
 * always a rendering of the code's wording and the set is settled by the constant rather than by which
 * spelling its author remembers. Which of these the bar actually needs is the earning check's question.
 */
function openTeamSpellings(): string[] {
  const whole = openTeamSentence();
  const bare = whole.startsWith(PLUGIN_PREFIX) ? whole.slice(PLUGIN_PREFIX.length) : whole;
  const stem = bare.includes(";") ? bare.slice(0, bare.indexOf(";")) : bare;
  const capital = (value: string) => `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
  // The order is a contract, not a detail: `tests/panel.test.ts` and `tests/worker.test.ts` both read
  // BAR_ONLY[0] to build the navigation clause they expect a tooltip to carry, and the bar's own clause is
  // the short form, capitalised and with no full stop of its own. So the set leads with that reading
  // rather than leaving the first entry to fall out of the constant's shape.
  return [...new Set([capital(stem), stem, whole, capital(whole), bare, capital(bare)])];
}

export const BAR_ONLY: readonly string[] = [...openTeamSpellings()];

/**
 * Sentences the panel owns, forbidden in every bar tooltip for the same reason the other direction
 * is: they address someone reading this page. Matched as whole sentences, which is what keeps the
 * section title `Held back from Import and Install` from tripping an installation probe.
 */
export const PANEL_ONLY: readonly string[] = [
  "No agent team file yet. Ask your agent about Agent Profiles - say: \"create my first agent team.\"",
  "The panel has asked which team file the plugin resolves. What the worker answers appears here.",
  "The panel asked which team file the plugin resolves, and that request did not answer.",
  "The worker has not yet said which team file the plugin resolves",
];

/** A file carrying a key this version does not know, which the strict schema refuses by name (D53). */
export function refusedTeamText(): string {
  const document = validTeam();
  const members = document["members"] as Record<string, unknown>[];
  const first = members[0];
  if (first === undefined) throw new Error("the fixture team holds no member to carry the unknown key");
  first["futureField"] = true;
  return `${JSON.stringify(document, null, 2)}\n`;
}

/** A file that is not JSON at all, which is a different state and gets a different sentence. */
export const NOT_JSON_TEAM = '{"team": {"name": "Broken",';

/** One of the two candidates an ambiguous directory holds. */
export function candidateTeamText(name: string): string {
  return validTeamText({ team: { name } });
}

/** A valid file whose one defect blocks a save, so the count the bar shows is a real one. */
export function blockingTeamText(): string {
  const document = validTeam();
  const members = document["members"] as { whenToUse: string }[];
  const first = members[0];
  if (first === undefined) throw new Error("the fixture team holds no member to break");
  first.whenToUse = "tbd";
  return `${JSON.stringify(document, null, 2)}\n`;
}

/**
 * A team with every slot its author is asked to fill: the fixture that earns the success tone off
 * a real disk. `validTeam()` leaves the lead's `agent` blank on purpose - a starter ships it that
 * way (amendment 5) - and a blank agent is an entry the rules report without refusing, so a row
 * that means "a team with nothing to say about it" has to fill the slot as well as set no defect.
 */
export function chosenTeamText(overrides: Record<string, unknown> = {}): string {
  return validTeamText({ ...overrides, lead: { name: "Lead", bot: "lead-bot", agent: "pi" } });
}

/** What a row asks the panel to do to, and what the worker must then confirm. */
export type WriteRow = {
  name: string;
  enabled: boolean;
  /** The outcome the worker reports, and the only thing that establishes the `write` class. */
  expect: "saved" | "unchanged" | "refused";
  /** A line the file on disk must hold afterwards, so `saved` means the bytes really moved. */
  fileMustContain?: string;
  /** A line the file must still hold, so `unchanged` and `refused` mean nothing moved. */
  fileUnchanged?: string;
  /**
   * For an aimed row: a file, relative to the row's tree, that must hold none of
   * `fileMustContain` afterwards. An aim puts two readable team files in reach at once, and a
   * write that landed on the one the search reaches satisfies `fileMustContain` read across the
   * whole tree - so an aimed row names the file that must not have moved.
   */
  untouchedFile?: string;
};

export type StateRow = {
  /** Stable name, used as the test name and the `plugin check` scenario name. */
  id: string;
  /** The state this row is the truth about. */
  state: TeamAnswerState | (typeof PANEL_PRE_STATES)[number];
  /** How the panel suite drives this row: the real worker over a real tree, or a declared answer. */
  drive: Drive;
  /**
   * Whether the worker suite must also stand behind this row - its bar text, its tone and the
   * state of the answer - by driving the real worker over the row's fixture. True wherever the
   * answer comes off a real file; also true of a crashed check, which the panel can only be handed
   * but the worker can really be made to produce.
   */
  workerRow?: boolean;
  /** One sentence on what the row is proving, printed with the test. */
  note: string;
  /** Files to lay down, relative to the row's tree. A path with a `/` in a segment makes a directory. */
  files?: Record<string, string>;
  /** Environment to set for the worker; a value naming a file is joined against the tree. */
  env?: Record<string, string>;
  /** Which directory the worker works in: its root, an empty one, or one it cannot list. */
  cwd?: "root" | "empty" | "unlistable";
  /** Make this directory unreadable, the only way `unlistable` is a real failure and not an assertion. */
  unlistable?: string;
  /** Throw from the check, which is the only way `checkFailed` happens. */
  throwFromCheck?: boolean;
  /**
   * A path a person types into the panel's Team file box and presses Aim on, relative to the
   * row's tree. It is the one lever a panel has, so an aimed row drives it for real: the box is
   * typed and the button pressed, and every request that follows carries the path. The search
   * from the working directory is left running underneath, so a row can show the two answers
   * parting and each surface naming the one it answered for.
   */
  aim?: string;
  /**
   * The bar's own rendering; for a worker row the worker has to agree with it.
   *
   * `says` is the tooltip's clause about the check itself - the sentence between `Agent Profiles: `
   * and the `Team file:` clause. It is also the one thing `openTeam` does not repeat: that command
   * answers with `OPEN_TEAM_SENTENCE`, whose words are exactly "Agent Profiles: open the Agent Profiles
   * panel in the right sidebar; its Team file box names the file.", holding no state clause and no count
   * (D27, D72). It
   * belongs to the row rather than to the worker's count because it is a claim: `no problems` is a
   * verdict about the owner's profiles, and only a team the worker read and found nothing to count
   * against earns it. A state that forbids `cleanliness` therefore has to bring its own sentence,
   * which is what keeps `none` and `ambiguous` from borrowing the clean team's.
   *
   * It carries no `(host facts unavailable: ...)` suffix and no leading `Agent Profiles: `; the
   * worker adds the suffix from the classes it could not test, and the row keeps the claim.
   *
   * `text` and `tone` are written by hand and have to stay that way. The rule that produces them is
   * `barTextFor` and `statusTone` in `src/shared/protocol.ts`, and the worker prints it, so a row
   * that filled these fields by calling that rule would be comparing the worker with the function
   * that produced it: nothing can fail, and the row would still read as coverage. What keeps the row
   * honest is that somebody wrote down what this state's line says and can be contradicted by it.
   * `tests/panel.test.ts` fails the table when a declared bar stops being a literal, because a rule
   * that lives only in this comment is a rule the next author improves away.
   */
  bar?: { text: string; tone: StatusTone; says: string };
  /** The answer the worker must produce. */
  /**
   * How the file this row answers for was reached, for the rows that name one. The bar says this
   * out loud, so the build gate requires an origin for every answer that carries one and an
   * answer for every origin the resolver can report: a route no row speaks to is a route no test
   * says what may be claimed about it.
   */
  origin?: TeamTargetOrigin;
  answer?: TeamAnswerState;
  /** Sentences every surface of this row draws. */
  allowed: string[];
  /** Claim classes this row may not make anywhere. */
  forbidden: readonly ClaimClass[];
  /** A write to perform, for the toggle rows. */
  write?: WriteRow;
  /** The answer a mock row hands the panel directly. */
  /**
   * The answers a mock row hands the panel. A field left out is a request that does not answer,
   * which is its own honesty: a row that filled in a clean scan would be claiming nothing private
   * was found in a state where nobody scanned.
   */
  mock?: { status?: WorkerStatus; detail?: TeamAnswer; listing?: TeamList; scan?: ScrubAnswer; readiness?: Readiness };
  /**
   * Whether this row also becomes a `plugin check` scenario. Default true. The one exception is
   * the panel's `asking` pre-state: a check render answers every request before it draws, and a
   * request held open to keep the panel in its pre-answer state never settles, which hangs the
   * check child instead of rendering the state. The row is still driven in both suites.
   */
  checkScenario?: boolean;
};

/**
 * The team-files listing that goes with an answer: the one file the answer names, and nothing
 * beside it. A listing invented for a state that resolved no file would be a second voice
 * claiming what the directory holds, which is the claim class this table exists to keep honest.
 */
export function listingFor(answer: TeamAnswer): TeamList {
  // The four answers that name a file resolve one, and the worker's own `teamList` lists a resolved
  // path whether or not it could be read: a file that is there and unreadable is still one of the
  // team files the plugin knows of. Without it a declared row draws the empty card and is caught
  // claiming the absence its own answer forbids - the claim this helper exists to keep honest.
  if (answer.state === "team" || answer.state === "unreadable" || answer.state === "invalid" || answer.state === "refused") {
    return {
      current: answer.path,
      dir: answer.path.slice(0, answer.path.lastIndexOf("/")),
      files: [answer.path],
      origin: answer.origin,
    };
  }
  return { files: [] };
}

/** The answer of a team that carries no entry at all, which this branch's loader cannot produce. */
export const CLEAN_ANSWER: TeamAnswer = {
  state: "team",
  path: "/tmp/agent-profiles-clean.team.json",
  origin: "working directory",
  team: "Clean team",
  description: "A team with nothing at all to report.",
  lead: "Lead",
  leadProfile: { name: "Lead", bot: "lead-bot", agent: "pi", model: "provider/model", dispatchSkill: true, projectMode: "pr-only" },
  members: [
    { name: "Reviewer", enabled: true, selection: "auto", whenToUse: "Reads the whole diff line by line and reports what it finds.", notFor: "Writing the change it is reading.", writes: false },
  ],
  issues: [],
};

/** The same team with one slot nobody was able to check here: named, never counted, never missing. */
export const UNVERIFIED_ISSUE: TeamStatusIssue = {
  path: "members.0.effort",
  message: 'effort "ultra" is not on the list this host gave',
  layer: "unverified",
};

/**
 * The answer the worker's own reader produces for a file, so a mock row's screen answers for the
 * bytes its own fixture lays down.
 *
 * A mock row hands the panel an answer instead of a disk. While that answer was copied out by hand,
 * one row declared no entries at all for a file whose read reports ten slots this host could not
 * answer for: the screen drew `no problems` and the green badge, the worker's row over the same
 * directory drew ten, and only the ruling that made held entries count somewhere let anyone see the
 * two had never been the same answer. Asking `teamAnswer` the question the worker row asks it - the
 * same text, the same search, beside the running file - leaves the screen and the line one set of
 * bytes to answer for. The paths are fixed rather than a temp directory because the screen prints
 * the path it is handed, and a row that cannot say what it will draw cannot be read either.
 */
function answerFromFiles(files: ReadonlyMap<string, string>, cwd: string, selfDir: string): TeamAnswer {
  const parent = (path: string): string => path.slice(0, path.lastIndexOf("/"));
  const dirs = new Set<string>([cwd, selfDir]);
  const entries = new Map<string, string[]>();
  for (const path of files.keys()) {
    const dir = parent(path);
    entries.set(dir, [...(entries.get(dir) ?? []), path.slice(dir.length + 1)]);
    for (let up = dir; up.length > 0; up = parent(up)) dirs.add(up);
  }
  const readFs: ReadFs = {
    exists: (path) => files.has(path) || dirs.has(path),
    read: (path) => files.get(path),
    // An empty directory answers with an empty list, which is a different fact from a path that is
    // no directory at all: the search is allowed to look and find nothing.
    list: (dir) => (dirs.has(dir) ? [...(entries.get(dir) ?? []), ...[...dirs].filter((d) => parent(d) === dir).map((d) => d.slice(dir.length + 1))] : undefined),
    // What `nodeReadFs.cause` answers, and it is asked only after `read` came back undefined: a
    // file whose bytes came back has nothing left to explain, so the two must not contradict.
    cause: (path) => (files.has(path) ? undefined : dirs.has(path) ? "a directory" : "no file at this path"),
  };
  const answer = teamAnswer({ env: {}, cwd, selfDir, readFs });
  if (answer.state !== "team") {
    throw new Error(`a row whose file is written as a team has to read as one, and the worker's reader answered ${answer.state}`);
  }
  return answer;
}

/**
 * The file `S9-beside-team` lays down beside the running plugin, and the answer read off those exact
 * bytes. The row's `files` and its `mock` both come from here, so neither can be revised alone.
 */
const BESIDE_TEAM_TEXT = chosenTeamText();
const BESIDE_ROOT = "/agent-profiles-beside";
const BESIDE_TEAM = answerFromFiles(
  new Map([[`${BESIDE_ROOT}/plugin-self/team.json`, BESIDE_TEAM_TEXT]]),
  `${BESIDE_ROOT}/empty`,
  `${BESIDE_ROOT}/plugin-self`,
);

/**
 * The status a mock row pairs with an answer, produced by the worker's own renderer rather than
 * typed beside it. A mock that wrote its own tooltip could say "no problems" about a check that
 * never finished, which is the sentence this whole table exists to keep off a screen.
 */
export function mockStatus(team: TeamAnswer, problems: readonly string[] = [], hostFactsUnavailable: readonly string[] = []): WorkerStatus {
  return statusFrom(team, [...problems], [...hostFactsUnavailable]);
}

/**
 * A mock row's surfaces, all read off the one answer the row stands for.
 *
 * The panel draws its cards from the answer and its digits from the status, so a row that writes the
 * two of them as siblings on one line can put ten entries on the bar and nine on the screen: slicing
 * one copy of an answer from ten entries to nine left the whole suite green, because nothing compared
 * the pair. Deriving every surface from one value is what makes that disagreement impossible rather
 * than unlikely, and it keeps `listingFor` and `mockStatus` from being handed two different answers by
 * the time a third surface is added to the row.
 *
 * `problems` and `hostFactsUnavailable` are the worker's readings of the same file, so they travel
 * with the answer rather than beside it. `statusFrom` is the one deliberate exception, for the rows
 * whose roster belongs to the moment before the file went bad: naming it here keeps the divergence
 * something a reader is told about instead of something two sibling fields happen to do.
 */
export function mockFor(
  answer: TeamAnswer,
  options: { problems?: readonly string[]; hostFactsUnavailable?: readonly string[]; listing?: TeamList | false; statusFrom?: TeamAnswer } = {},
): NonNullable<StateRow["mock"]> {
  const mock: NonNullable<StateRow["mock"]> = {
    detail: answer,
    status: mockStatus(options.statusFrom ?? answer, [...(options.problems ?? [])], [...(options.hostFactsUnavailable ?? [])]),
  };
  if (options.listing !== false) mock.listing = options.listing ?? listingFor(answer);
  return mock;
}

/**
 * The clean file with one entry this host could not answer for. Held as a single value because the
 * screen that lists the entry and the bar that numbers it have to be reading one answer, which is the
 * disagreement this row exists to make impossible.
 */
const HELD_TEAM: TeamAnswer = { ...CLEAN_ANSWER, issues: [UNVERIFIED_ISSUE] };

/** The file a person named in the panel's Team file box, as the answer that arrives from it. */
const AIMED_TEAM: TeamAnswer = { ...CLEAN_ANSWER, origin: "argument" };

/**
 * What a check that threw leaves behind. No file on disk produces this on its own - it is what the
 * worker knows about its own last attempt - so the panel row for it is a declared answer while the
 * worker row makes the check really die.
 */
export const DEAD_CHECK: TeamAnswer = { state: "checkFailed", failure: "the check could not finish: the host facts threw" };

/**
 * A file that parsed and was refused by the shape rules, as the worker answers it. The toggle row
 * needs the refusal as an answer rather than as a file, because the roster a person pressed a
 * switch on belongs to the moment before the file went bad.
 */
export const REFUSED_ANSWER: TeamAnswer = {
  state: "refused",
  path: "/tmp/agent-profiles-refused.team.json",
  origin: "working directory",
  failure: 'members.0.futureField: unrecognized key "futureField"',
};

/**
 * The same three read failures, for the two routes no screen can be handed: `beside`, which is
 * the plugin's own step of the order, and `argument`, which is a command's file flag. Neither is
 * something a person types or a directory yields, so those rows declare the answer and hold the
 * screen to it. The sentences are the loader's own, word for word, so a declared row cannot put a
 * sentence on screen that the plugin would never say.
 */
const BESIDE = "/tmp/agent-profiles-beside/team.json";
const FLAGGED = "/tmp/agent-profiles-flagged.team.json";
const NOT_JSON_SENTENCE = "Expected double-quoted property name in JSON at position 27 (line 1 column 28)";
const REFUSED_SENTENCE = 'members.0.futureField: unrecognized key "futureField"';

export const BESIDE_UNREADABLE: TeamAnswer = { state: "unreadable", path: BESIDE, origin: "beside", failure: `there is no readable file at ${BESIDE}` };
export const BESIDE_INVALID: TeamAnswer = { state: "invalid", path: BESIDE, origin: "beside", failure: `${BESIDE} is not valid JSON: ${NOT_JSON_SENTENCE}` };
export const BESIDE_REFUSED: TeamAnswer = { state: "refused", path: BESIDE, origin: "beside", failure: REFUSED_SENTENCE };
export const FLAGGED_UNREADABLE: TeamAnswer = { state: "unreadable", path: FLAGGED, origin: "argument", failure: `there is no readable file at ${FLAGGED}` };
export const FLAGGED_INVALID: TeamAnswer = { state: "invalid", path: FLAGGED, origin: "argument", failure: `${FLAGGED} is not valid JSON: ${NOT_JSON_SENTENCE}` };
export const FLAGGED_REFUSED: TeamAnswer = { state: "refused", path: FLAGGED, origin: "argument", failure: REFUSED_SENTENCE };


const EVERY_CLAIM: readonly ClaimClass[] = ["absence", "cleanliness", "installation", "count", "write"];

/**
 * The rows. The order is the order the check scenarios run in, and every variant of
 * `TEAM_ANSWER_STATES` appears at least once - a test in `tests/panel.test.ts` insists on it.
 */
export const STATE_ROWS: readonly StateRow[] = [
  {
    id: "S0-checking",
    state: "unchecked",
    drive: "mock",
    note: "No check has finished, so the plugin knows nothing and may claim nothing.",
    bar: { text: "Profiles: checking", tone: "neutral", says: "the first check is still running" },
    allowed: ["checking"],
    forbidden: EVERY_CLAIM,
    mock: mockFor({ state: "unchecked" }, { listing: false }),
  },
  {
    id: "S1-none",
    state: "none",
    drive: "worker",
    note: "The walk listed every directory it could and found no team file: the one state that may say so.",
    cwd: "empty",
    bar: { text: "Profiles: no team file", tone: "neutral", says: "the check ran, the search listed every directory it could, and it found no team file" },
    answer: "none",
    allowed: ["No team file", "No team file was found"],
    forbidden: ["cleanliness", "installation", "count", "write"],
  },
  {
    id: "S2-unlistable",
    state: "unlistable",
    drive: "worker",
    note: "A directory on the walk could not be listed, which is not a directory with nothing in it.",
    cwd: "unlistable",
    unlistable: "unlistable",
    // The ruling's sentence for this state, written as the ruling writes it. `<dir>` stays a
    // placeholder because the directory is the temp tree this row is laid out in, and the item
    // refuses a text over 64 characters, so the worker shortens a long path from the front.
    bar: { text: "Profiles: could not read <dir>", tone: "warning", says: "1 problem" },
    answer: "unlistable",
    allowed: ["could not read"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  {
    id: "S3-unreadable-named",
    state: "unreadable",
    drive: "worker",
    note: "The file AGENT_PROFILES_TEAM names has nothing readable at it.",
    env: { AGENT_PROFILES_TEAM: "missing.team.json" },
    origin: "environment",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "unreadable",
    allowed: ["missing.team.json"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  {
    id: "S3b-unreadable-found",
    state: "unreadable",
    drive: "worker",
    note: "The same unreadable file found by the search rather than named: the route changes the wording, never the count.",
    files: { "found.team.json/keep.txt": "" },
    cwd: "root",
    origin: "working directory",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "unreadable",
    allowed: ["found.team.json"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  {
    id: "S4-invalid",
    state: "invalid",
    drive: "worker",
    note: "The bytes are there and are not JSON: a different fact from a refusal, with its own sentence.",
    files: { "bad.team.json": NOT_JSON_TEAM },
    cwd: "root",
    origin: "working directory",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "invalid",
    allowed: ["is not valid JSON"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  {
    id: "S5-refused",
    state: "refused",
    drive: "worker",
    note: "The bytes parsed and the shape rules refused them: the key is named, and nothing may read as healthy.",
    files: { "future.team.json": refusedTeamText() },
    cwd: "root",
    origin: "working directory",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "refused",
    allowed: ["futureField", "unrecognized key"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  {
    id: "S6-ambiguous",
    state: "ambiguous",
    drive: "worker",
    note: "Two candidates in one directory: not absence, not a team, and not the plugin's to choose between.",
    files: { "one.team.json": candidateTeamText("One team"), "two.team.json": candidateTeamText("Two team") },
    cwd: "root",
    bar: { text: "Profiles: choose a team file", tone: "neutral", says: "the check ran and the search found more than one team file in one directory" },
    answer: "ambiguous",
    allowed: ["one.team.json", "two.team.json", "choose a team file"],
    forbidden: ["absence", "cleanliness", "installation", "count", "write"],
  },
  {
    id: "S7-team-problems",
    state: "team",
    drive: "worker",
    note: "A file read as a team with a defect that blocks a save: the bar's number and the panel's lines are the same lines.",
    files: { "team.team.json": blockingTeamText() },
    cwd: "root",
    origin: "working directory",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "team",
    allowed: ["members.0.whenToUse"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  {
    id: "S7-team-clean",
    state: "team",
    drive: "worker",
    note: "A file the rules had nothing counted against them, and ten slots this host could not answer for: the line numbers the slots it could not look at, because a check that never got to ask a question did not pass it.",
    files: { "team.team.json": chosenTeamText() },
    cwd: "root",
    origin: "working directory",
    bar: { text: "Profiles: 10 unverified", tone: "warning", says: "the check ran and refused nothing; 10 entries are unverified, for a host that could not be asked" },
    answer: "team",
    allowed: ["The check ran and refused nothing; 10 entries are unverified, for a host that could not be asked."],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  {
    id: "S7-team-reported",
    state: "team",
    drive: "worker",
    note: "A file read as a team whose rules reported an entry they do not refuse: the badge numbers that entry instead of calling the file clean.",
    files: { "team.team.json": validTeamText() },
    cwd: "root",
    origin: "working directory",
    bar: { text: "Profiles: 9 unverified, 1 reported", tone: "warning", says: "the check ran and reported 1 entry it does not refuse" },
    answer: "team",
    allowed: ["1 reported", "lead.agent", "Reported by the rules, and refused by none of them."],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  {
    id: "S7-team-spotless",
    state: "team",
    drive: "mock",
    note: "A team with no entry at all, which this branch's loader cannot answer: it validates without host facts, so host rules stay unverified.",
    origin: "working directory",
    bar: { text: "Profiles: OK", tone: "success", says: "no problems" },
    allowed: ["no problems", "Nothing is waiting on a fact this host cannot supply."],
    forbidden: ["absence", "installation", "write"],
    mock: mockFor(CLEAN_ANSWER),
  },
  {
    id: "S7-team-held",
    state: "team",
    drive: "mock",
    note: "A slot this host could not check: named, never counted, and never called missing.",
    origin: "working directory",
    bar: { text: "Profiles: 1 unverified", tone: "warning", says: "the check ran and refused nothing; 1 entry is unverified, for a host that could not be asked" },
    allowed: ["The check ran and refused nothing; 1 entry is unverified, for a host that could not be asked.", "members.0.effort", WORDING.unchecked],
    forbidden: ["absence", "cleanliness", "count", "installation", "write"],
    mock: mockFor(HELD_TEAM),
  },
  {
    id: "S8-check-failed",
    state: "checkFailed",
    drive: "mock",
    workerRow: true,
    note: "The check threw, which a person has to be able to tell apart from a check still running.",
    throwFromCheck: true,
    bar: { text: "Profiles: the check failed", tone: "warning", says: "the check did not finish" },
    answer: "checkFailed",
    allowed: ["the check failed"],
    forbidden: ["absence", "cleanliness", "installation", "count", "write"],
    mock: mockFor(DEAD_CHECK, { listing: false }),
  },
  {
    id: "T1-toggle-saved",
    state: "team",
    // The panel is handed the worker's recorded read and write; the write itself runs on the real
    // file, in the row's own tree, through the worker's only write path. A worker in plugin check
    // refuses to write, so the live mount could not answer a toggle and the row would be testing a
    // refusal it means to test as a save.
    drive: "mock",
    workerRow: true,
    note: "The toggle's write landed and the file was re-read, which is the whole of what a save confirms.",
    files: { "team.team.json": chosenTeamText() },
    cwd: "root",
    origin: "working directory",
    bar: { text: "Profiles: 10 unverified", tone: "warning", says: "the check ran and refused nothing; 10 entries are unverified, for a host that could not be asked" },
    answer: "team",
    allowed: ["The check ran and refused nothing; 10 entries are unverified, for a host that could not be asked.", "Reviewer"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
    write: { name: "Reviewer", enabled: false, expect: "saved", fileMustContain: '"enabled": false' },
  },
  {
    id: "T2-toggle-unchanged",
    state: "team",
    // Driven by the worker's recorded read, as the saved row is; the no-op is proved by the file's
    // own bytes, which the row checks after the press.
    drive: "mock",
    workerRow: true,
    note: "The toggle was already where it was pressed, so the write was a byte-equal no-op.",
    files: { "team.team.json": chosenTeamText() },
    cwd: "root",
    origin: "working directory",
    bar: { text: "Profiles: 10 unverified", tone: "warning", says: "the check ran and refused nothing; 10 entries are unverified, for a host that could not be asked" },
    answer: "team",
    allowed: ["The check ran and refused nothing; 10 entries are unverified, for a host that could not be asked.", "Reviewer"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
    write: { name: "Reviewer", enabled: true, expect: "unchanged", fileUnchanged: '"writes": false' },
  },
  {
    id: "T3-toggle-refused",
    state: "team",
    drive: "mock",
    workerRow: true,
    note: "The worker answered and declined: a refusal is an answer, and the file is left as it was.",
    files: { "future.team.json": refusedTeamText() },
    cwd: "root",
    origin: "working directory",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "refused",
    allowed: ["futureField", WORDING.refusedChange.title],
    forbidden: ["absence", "cleanliness", "installation", "write"],
    // A refused file draws no roster, so the switch a person pressed was drawn while the file still
    // read as a team: the panel is holding the roster it was given, and the worker, asked now,
    // refuses. The roster is the stale one; the refusal is this minute's, and it is the worker's own
    // line rather than one this table typed.
    mock: mockFor(CLEAN_ANSWER, { statusFrom: REFUSED_ANSWER, problems: [`${REFUSED_ANSWER.path}: ${REFUSED_ANSWER.failure}`] }),
    // The value the switch is not already at, so the press is a real request. What the worker
    // answers does not depend on it: the file it resolved is the refused one, and it declines.
    write: { name: "Reviewer", enabled: false, expect: "refused", fileUnchanged: '"futureField": true' },
  },
  {
    id: "P1-asking",
    state: "asking",
    drive: "mock",
    // A check render answers every request before it draws, so the pre-answer state cannot be
    // rendered there without hanging the check child. Both suites still drive this row.
    checkScenario: false,
    note: "The panel has asked and nothing has come back yet, which it admits instead of guessing.",
    allowed: ["Asking the worker"],
    forbidden: EVERY_CLAIM,
    mock: { detail: undefined },
  },
  {
    id: "P2-unanswered",
    state: "unanswered",
    drive: "mock",
    note: "The request went out and did not answer: named as a failure, claiming nothing about the file.",
    allowed: ["No answer about the team file"],
    forbidden: EVERY_CLAIM,
    mock: { detail: undefined },
  },
  // ---------------------------------------------------------------------------
  // The aimed rows: a person typed a path into the panel's Team file box and
  // pressed Aim. Each is its own row because each is its own answer, and each
  // brings the bar sentence and the claim classes that answer earned. The route
  // a file arrived by changes what a surface may say about how it got there and
  // nothing else, so these rows sit beside the searched ones rather than
  // replacing them: `S1-none` remains the only screen allowed to say there is no
  // team file, and an aimed row is where that sentence must never appear even
  // when the search underneath the aim found nothing at all.
  // ---------------------------------------------------------------------------
  {
    id: "A1-aimed-team",
    state: "team",
    drive: "worker",
    workerRow: true,
    // A check render answers every request before it draws and cannot type into a box, so the
    // check child would draw the unaimed screen and testify to a state nobody aimed at. Both
    // suites still drive this row; only the rendered scenario is left out.
    checkScenario: false,
    note: "A file the person named in the panel is read as a team, in a directory where the search from the working directory finds none.",
    cwd: "empty",
    files: { "sibling/named.team.json": chosenTeamText() },
    aim: "sibling/named.team.json",
    origin: "panel",
    bar: { text: "Profiles: 10 unverified", tone: "warning", says: "the check ran and refused nothing; 10 entries are unverified, for a host that could not be asked" },
    answer: "team",
    allowed: ["The check ran and refused nothing; 10 entries are unverified, for a host that could not be asked.", "named.team.json", "the path you typed in the Team file box"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  {
    id: "A2-aimed-unreadable",
    state: "unreadable",
    drive: "worker",
    workerRow: true,
    checkScenario: false,
    note: "A named path with nothing readable at it, where the search would have found a good file: a path that is not there is a file that could not be read, and never a directory with nothing in it.",
    cwd: "root",
    files: { "searched.team.json": validTeamText() },
    aim: "nowhere.team.json",
    origin: "panel",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "unreadable",
    allowed: ["nowhere.team.json"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  {
    id: "A3-aimed-refused",
    state: "refused",
    drive: "worker",
    workerRow: true,
    checkScenario: false,
    note: "A file the person named that the shape rules refuse: the path came from them and the refusal came from the loader, so neither surface may call it missing or call the team clean.",
    cwd: "root",
    files: { "searched.team.json": validTeamText(), "future.team.json": refusedTeamText() },
    aim: "future.team.json",
    origin: "panel",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "refused",
    allowed: ["future.team.json", "futureField", "unrecognized key"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  // ---------------------------------------------------------------------------
  // The two origins no other row reaches. Each is a route a file can arrive by and a
  // sentence the bar says about it, so each needs a row of its own: an origin no row
  // speaks to is an origin no test says what may be claimed about a file that arrived
  // that way, and the build gate now refuses that.
  // ---------------------------------------------------------------------------
  {
    id: "S9-beside-team",
    state: "team",
    // The panel is handed the answer; only the worker suite hands a worker a directory of its own
    // to be beside, so the screen is drawn from a declared answer and the worker row over the
    // row's own tree is what proves the route is real.
    drive: "mock",
    workerRow: true,
    // The check child resolves beside its own bundle, not beside anything this row lays down,
    // so it would draw the unaimed search and testify to a file it never read.
    checkScenario: false,
    note: "The file beside the running file: the one step of the order a working directory cannot reach, and the only way a plugin installed with no team of its own answers for the team it ships with.",
    cwd: "empty",
    files: { "plugin-self/team.json": BESIDE_TEAM_TEXT },
    origin: "beside",
    bar: { text: "Profiles: 10 unverified", tone: "warning", says: "the check ran and refused nothing; 10 entries are unverified, for a host that could not be asked" },
    answer: "team",
    allowed: ["The check ran and refused nothing; 10 entries are unverified, for a host that could not be asked.", "team.json"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
    mock: mockFor(BESIDE_TEAM),
  },
  {
    id: "S10-argument-team",
    state: "team",
    drive: "mock",
    // The panel is handed this answer; no panel has a command line, so the route is declared
    // rather than driven. What the row pins is what the panel says about a file a command named,
    // which is a claim the panel makes and nothing else settles.
    checkScenario: false,
    note: "A file a command named with its file flag: the screen says the command named it and claims nothing beyond the read.",
    origin: "argument",
    bar: { text: "Profiles: OK", tone: "success", says: "no problems" },
    answer: "team",
    allowed: ["agent-profiles-clean.team.json"],
    forbidden: ["absence", "installation", "write"],
    mock: mockFor(AIMED_TEAM),
  },
  // ---------------------------------------------------------------------------
  // The pairs the two coverage gates cannot see on their own. The per-state gate asks
  // that every answer be drawn and the per-origin gate that every route be spoken to;
  // neither asks that every answer be drawn *for every route*, and that product is
  // where a screen can answer for a file by a route it does not name. The rows below
  // close it, and `PAIR_REQUIREMENTS` names which row owes which pair, so deleting one
  // is refused by the build rather than noticed in review. The `argument` rows are
  // declared because no panel and no worker has a command line to carry a flag: what
  // they pin is what a screen may say about a file a command named.
  // ---------------------------------------------------------------------------
  {
    id: "E1-team-environment",
    state: "team",
    drive: "worker",
    workerRow: true,
    note: "The team the environment names is read while the directory below holds two candidates: the route chose which file was read, and only the environment may be named as the one that chose it.",
    cwd: "root",
    files: {
      "searched.team.json": validTeamText(),
      "chosen.team.json": chosenTeamText({ team: { name: "Named by the environment" } }),
    },
    env: { AGENT_PROFILES_TEAM: "chosen.team.json" },
    origin: "environment",
    bar: { text: "Profiles: 10 unverified", tone: "warning", says: "the check ran and refused nothing; 10 entries are unverified, for a host that could not be asked" },
    answer: "team",
    allowed: ["The check ran and refused nothing; 10 entries are unverified, for a host that could not be asked.", "chosen.team.json"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  {
    id: "E2-invalid-environment",
    state: "invalid",
    drive: "worker",
    workerRow: true,
    note: "The bytes the environment points at are not JSON while a good team sits in the directory below: the route is the environment's and the fact is the file's, and neither may be answered as the other's.",
    cwd: "root",
    files: { "searched.team.json": validTeamText(), "broken.team.json": NOT_JSON_TEAM },
    env: { AGENT_PROFILES_TEAM: "broken.team.json" },
    origin: "environment",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "invalid",
    allowed: ["is not valid JSON"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  {
    id: "E3-refused-environment",
    state: "refused",
    drive: "worker",
    workerRow: true,
    note: "The file the environment names parsed and the shape rules refused it: the key is named, and the good team one directory down is no answer to that.",
    cwd: "root",
    files: { "searched.team.json": validTeamText(), "shaped.team.json": refusedTeamText() },
    env: { AGENT_PROFILES_TEAM: "shaped.team.json" },
    origin: "environment",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "refused",
    allowed: ["futureField", "unrecognized key"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  {
    id: "B1-unreadable-beside",
    state: "unreadable",
    // The check child resolves beside its own bundle and the panel's worker beside the built
    // panel, so neither can be handed a directory of its own to be beside: the worker suite drives
    // the route over the row's tree and the screen is drawn from the declared answer.
    drive: "mock",
    workerRow: true,
    checkScenario: false,
    note: "Something is at the file beside the running file and it cannot be read: the plugin reached it by its own step of the order, so it may say it could not read that path and nothing about what a search might have found.",
    cwd: "empty",
    files: { "plugin-self/team.json/keep.txt": "" },
    origin: "beside",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "unreadable",
    allowed: ["team.json"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
    mock: mockFor(BESIDE_UNREADABLE, { problems: [`${BESIDE_UNREADABLE.path}: ${BESIDE_UNREADABLE.failure}`] }),
  },
  {
    id: "B2-invalid-beside",
    state: "invalid",
    drive: "mock",
    workerRow: true,
    checkScenario: false,
    note: "The bytes beside the running file are not JSON: the plugin shipped a file it cannot read, which is a fact about the plugin and not about anybody's directory.",
    cwd: "empty",
    files: { "plugin-self/team.json": NOT_JSON_TEAM },
    origin: "beside",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "invalid",
    allowed: ["is not valid JSON"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
    mock: mockFor(BESIDE_INVALID, { problems: [`${BESIDE_INVALID.path}: ${BESIDE_INVALID.failure}`] }),
  },
  {
    id: "B3-refused-beside",
    state: "refused",
    drive: "mock",
    workerRow: true,
    checkScenario: false,
    note: "The file beside the running file carries a key this version does not know: the shipped file is refused by name and by key, and no surface gets to call the team healthy.",
    cwd: "empty",
    files: { "plugin-self/team.json": refusedTeamText() },
    origin: "beside",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "refused",
    allowed: ["futureField", "unrecognized key"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
    mock: mockFor(BESIDE_REFUSED, { problems: [`${BESIDE_REFUSED.path}: ${BESIDE_REFUSED.failure}`] }),
  },
  {
    id: "F1-unreadable-argument",
    state: "unreadable",
    // No panel has a command line and no worker is given one, so the route is declared and what
    // the row holds is the screen: what a surface may say about a file a command named.
    drive: "mock",
    checkScenario: false,
    note: "A file a command named has nothing readable at it: the path came from the command and the failure is the file's, and no search ran to have an opinion about anything else.",
    cwd: "empty",
    origin: "argument",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "unreadable",
    allowed: ["agent-profiles-flagged.team.json"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
    mock: mockFor(FLAGGED_UNREADABLE, { problems: [`${FLAGGED_UNREADABLE.path}: ${FLAGGED_UNREADABLE.failure}`] }),
  },
  {
    id: "F2-invalid-argument",
    state: "invalid",
    drive: "mock",
    checkScenario: false,
    note: "A file a command named holds bytes that are not JSON: the sentence belongs to the loader and the path to the command, and the screen showing them may add nothing.",
    cwd: "empty",
    origin: "argument",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "invalid",
    allowed: ["agent-profiles-flagged.team.json", "is not valid JSON"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
    mock: mockFor(FLAGGED_INVALID, { problems: [`${FLAGGED_INVALID.path}: ${FLAGGED_INVALID.failure}`] }),
  },
  {
    id: "F3-refused-argument",
    state: "refused",
    drive: "mock",
    checkScenario: false,
    note: "A file a command named carries a key this version does not know: the refusal names the key, and a file chosen by hand is no less refused for having been chosen.",
    cwd: "empty",
    origin: "argument",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "refused",
    allowed: ["agent-profiles-flagged.team.json", "futureField", "unrecognized key"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
    mock: mockFor(FLAGGED_REFUSED, { problems: [`${FLAGGED_REFUSED.path}: ${FLAGGED_REFUSED.failure}`] }),
  },
  {
    id: "A4-aimed-invalid",
    state: "invalid",
    drive: "worker",
    workerRow: true,
    checkScenario: false,
    note: "A path the person typed holds bytes that are not JSON: the screen says the file is not valid JSON and names the path they gave, and says nothing about a search it did not run.",
    cwd: "root",
    files: { "searched.team.json": validTeamText(), "scrawled.team.json": NOT_JSON_TEAM },
    aim: "scrawled.team.json",
    origin: "panel",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "invalid",
    allowed: ["scrawled.team.json", "is not valid JSON"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  {
    id: "A5-aimed-not-a-file",
    state: "unreadable",
    drive: "worker",
    workerRow: true,
    checkScenario: false,
    note: "A path the person typed is there and is a directory: something is at the path and it cannot be read, which is a different fact from nothing being there, and neither one is a search's absence.",
    cwd: "root",
    files: { "searched.team.json": validTeamText(), "folder.team.json/keep.txt": "" },
    aim: "folder.team.json",
    origin: "panel",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "unreadable",
    allowed: ["folder.team.json"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  {
    id: "A6-aimed-toggle-saved",
    state: "team",
    // The panel is handed the worker's recorded read and write, as the unaimed toggle rows are;
    // the write itself runs unguarded on the real files in this row's tree, through the request
    // the panel's press sends. A worker in plugin check refuses to write, so the live mount could
    // not answer a toggle and the row would be testing a refusal it means to test as a save.
    drive: "mock",
    workerRow: true,
    checkScenario: false,
    note: "The switch under an aim writes to the file that was aimed at: its bytes move and the file the search reaches keeps its own, which is all a save under an aim establishes, and the roster drawn afterwards is that file's.",
    cwd: "root",
    files: {
      "searched.team.json": validTeamText(),
      "elsewhere/aimed.team.json": chosenTeamText({ team: { name: "Aimed team" } }),
    },
    aim: "elsewhere/aimed.team.json",
    origin: "panel",
    bar: { text: "Profiles: 10 unverified", tone: "warning", says: "the check ran and refused nothing; 10 entries are unverified, for a host that could not be asked" },
    answer: "team",
    allowed: ["The check ran and refused nothing; 10 entries are unverified, for a host that could not be asked.", "aimed.team.json", "the path you typed in the Team file box", "Reviewer"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
    write: {
      name: "Reviewer",
      enabled: false,
      expect: "saved",
      fileMustContain: '"enabled": false',
      untouchedFile: "searched.team.json",
    },
  },
  {
    id: "A7-aimed-toggle-refused",
    state: "refused",
    drive: "mock",
    workerRow: true,
    checkScenario: false,
    note: "The switch under an aim meets a file the shape rules refuse: the refusal names the path the person gave and the key behind it, nothing is written, and the good team the search would have reached is not written instead.",
    cwd: "root",
    files: { "searched.team.json": validTeamText(), "future.team.json": refusedTeamText() },
    aim: "future.team.json",
    origin: "panel",
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "refused",
    allowed: ["future.team.json", "futureField", "unrecognized key", WORDING.refusedChange.title],
    forbidden: ["absence", "cleanliness", "installation", "write"],
    mock: mockFor(CLEAN_ANSWER, { statusFrom: REFUSED_ANSWER, problems: [`${REFUSED_ANSWER.path}: ${REFUSED_ANSWER.failure}`] }),
    write: {
      name: "Reviewer",
      enabled: false,
      expect: "refused",
      fileUnchanged: '"futureField": true',
      untouchedFile: "searched.team.json",
    },
  },
];

/** Every union state the rows speak to, so the suite can insist they are all covered. */
export function statesCovered(): TeamAnswerState[] {
  return STATE_ROWS.map((row) => row.state).filter((state): state is TeamAnswerState => !(PANEL_PRE_STATES as readonly string[]).includes(state));
}

/**
 * The rows the worker suite must reach for itself: every row whose answer comes off a real file,
 * plus the crashed check the worker can really be made to suffer. Both suites read this one rule,
 * so a row cannot be tested only from the side that flatters it.
 */
export function workerRows(): StateRow[] {
  return STATE_ROWS.filter((row) => row.bar !== undefined && (row.workerRow === true || row.drive === "worker"));
}

/** The state a row answers for, read the one way both suites and the build gate read it. */
export function answeredState(row: StateRow): TeamAnswerState | undefined {
  return row.answer ?? row.mock?.detail?.state;
}

/**
 * The answers that name a file. Only these can have arrived by one of the resolver's five routes:
 * the rest resolve no file, so there is no file for a route to have delivered.
 */
export const FILE_NAMING_STATES = ["team", "unreadable", "invalid", "refused"] as const;
export type FileNamingState = (typeof FILE_NAMING_STATES)[number];

/**
 * The states that name no file, each with the reason no route can be attached to it.
 *
 * Listed rather than skipped. The pair gate walks the whole product of the answer union and the
 * resolver's routes and consults this list, so a state the union gains is refused for sitting in
 * neither here nor `PAIR_REQUIREMENTS`, and a state that starts naming a file has to leave before
 * it can borrow an origin. An exclusion that is not written down is an accident of the traversal,
 * which is the thing this gate exists to refuse.
 */
export const ROUTELESS_STATES: readonly { state: TeamAnswerState; why: string }[] = [
  { state: "unchecked", why: "nothing has answered yet, so nothing arrived by any route" },
  { state: "none", why: "a walk that resolved no file: the walk is the fact, and no file arrived for a route to name" },
  { state: "unlistable", why: "a walk that could not look: nothing was resolved, so nothing arrived" },
  { state: "ambiguous", why: "two candidates in one directory, and nothing chosen between them to have arrived" },
  { state: "checkFailed", why: "the plugin's own check threw, which is a fact about the plugin and not about a file" },
];

/**
 * The rows that owe each answer-route pair, by id.
 *
 * An inventory, not a lower bound: the gate compares the rows answering a pair with the rows
 * named here, in both directions, so a row that is deleted leaves its pair short of a declared
 * row and the build refuses and names it. That is the difference between this and the two older
 * gates, which compare states with states and origins with origins and so let eight rows share a
 * pair any one of which could disappear unnoticed.
 *
 * Two rows share a pair only where they say different things about it. The `working directory`
 * team rows answer for the readings a read team can have - a counted problem, nothing to report,
 * an entry the rules report without refusing, no entry at all, and a rule this host could not
 * answer; the toggle rows answer for a press on a switch rather than for a read; `A5` and `A2`
 * is at the path and one because a directory is.
 */
export const PAIR_REQUIREMENTS: readonly { state: FileNamingState; origin: TeamTargetOrigin; rows: readonly string[] }[] = [
  { state: "team", origin: "argument", rows: ["S10-argument-team"] },
  { state: "team", origin: "panel", rows: ["A1-aimed-team", "A6-aimed-toggle-saved"] },
  { state: "team", origin: "environment", rows: ["E1-team-environment"] },
  { state: "team", origin: "beside", rows: ["S9-beside-team"] },
  {
    state: "team",
    origin: "working directory",
    rows: [
      "S7-team-problems",
      "S7-team-clean",
      "S7-team-reported",
      "S7-team-spotless",
      "S7-team-held",
      "T1-toggle-saved",
      "T2-toggle-unchanged",
    ],
  },
  { state: "unreadable", origin: "argument", rows: ["F1-unreadable-argument"] },
  { state: "unreadable", origin: "panel", rows: ["A2-aimed-unreadable", "A5-aimed-not-a-file"] },
  { state: "unreadable", origin: "environment", rows: ["S3-unreadable-named"] },
  { state: "unreadable", origin: "beside", rows: ["B1-unreadable-beside"] },
  { state: "unreadable", origin: "working directory", rows: ["S3b-unreadable-found"] },
  { state: "invalid", origin: "argument", rows: ["F2-invalid-argument"] },
  { state: "invalid", origin: "panel", rows: ["A4-aimed-invalid"] },
  { state: "invalid", origin: "environment", rows: ["E2-invalid-environment"] },
  { state: "invalid", origin: "beside", rows: ["B2-invalid-beside"] },
  { state: "invalid", origin: "working directory", rows: ["S4-invalid"] },
  { state: "refused", origin: "argument", rows: ["F3-refused-argument"] },
  { state: "refused", origin: "panel", rows: ["A3-aimed-refused", "A7-aimed-toggle-refused"] },
  { state: "refused", origin: "environment", rows: ["E3-refused-environment"] },
  { state: "refused", origin: "beside", rows: ["B3-refused-beside"] },
  { state: "refused", origin: "working directory", rows: ["S5-refused", "T3-toggle-refused"] },
];

// ---------------------------------------------------------------------------
// The viewer rows: what the custom editor says about one declared field.
//
// The panel's contract is a state the `TeamAnswer` union declares. The editor's is
// narrower and wider at once: it only ever draws one file it was handed, and it draws
// every field that file's schema declares. So its rows are per field rather than per
// state, for the same reason the panel's are: five rounds of review rejected screens
// that said something the read had not established, and a screen written beside its
// own expectations is how that happens.
//
// Three renderings every field must answer for, in the words the coordinator ruled:
// the file declares a value, the file does not carry the key at all, and the file was
// refused before any field could be drawn. A field that cannot tell those three apart
// either prints a value the file never held or prints silence as a verdict. Two more
// cover what the file holds without holding anything (`blank`) and what the schema
// decides when the key is absent (`default`), which is the round-6 mutation: a lead
// silent about `dispatchSkill` read as a person's `false`.
//
// `dev/check-scenarios.ts` holds this table against the schema itself at build time:
// a field added to `memberSchema` or `leadSchema` with no row here fails
// `npm run build`, and so does a row naming a field the schema no longer declares.
// ---------------------------------------------------------------------------

/**
 * The three entries of the file the editor draws field by field: a member, the lead, and the
 * team block above them. An entry is the unit the build gate compares against a schema, so a
 * block that draws fields is a surface whether or not anyone remembered rows for it.
 */
export const VIEWER_SURFACES = ["profile", "lead", "team"] as const;
export type ViewerSurface = (typeof VIEWER_SURFACES)[number];

/**
 * The sentences a refused page owes. They belong to the page and not to a field, so their rows
 * carry a `#` and take no part in the comparison with the schema. The gate requires them by name
 * from this list: a row that exists to pin a sentence is worth nothing unless losing it fails a
 * build, and three older tests are not that.
 */
export const VIEWER_SCREEN_ROWS = ["#headline", "#problem", "#empty"] as const;

/**
 * How one field can appear in the file. `off` is the other side of a value with two
 * sides - `false`, the second enum token - because a field only ever tested with its
 * first value is a field whose second value was never read.
 */
export const VIEWER_RENDERINGS = ["present", "absent", "blank", "default", "off", "refused"] as const;
export type ViewerRendering = (typeof VIEWER_RENDERINGS)[number];

/** The two sentences a field that holds nothing can print. They are different facts. */
export const NOT_SAID = "the file does not say";
export const FILE_SAYS_BLANK = "the file says it is blank";

/** What a refused file draws: no field at all, so a row's `expect` says never. */
/**
 * What a refused file does draw. A refused page is not an empty page: the frame names the key the
 * strict rules refused, says who can fix it, and says plainly that nothing is shown until the file
 * can be read. Those three sentences are what the refused rows hold, so a frame that drew no
 * members and said nothing would fail its own rows rather than pass on a blank screen.
 */
export const VIEWER_REFUSAL = {
  /** The key the strict rules refused by name (D53), which is all of the file anyone may be told about. */
  key: "team is missing or is not an object",
  /** Why, in the frame's own words: the decoder's sentence, which names that key. */
  reason: "this is not a team file: team is missing or is not an object",
  headline:
    "This file is not shown as a team. Ask your agent to fix the file; it is left exactly as it is.",
  problem: "file: this is not a team file: team is missing or is not an object",
  empty: "Nothing is shown until the file can be read as a team.",
} as const;

/** What a refused file draws for a field: nothing at all, so a row's `expect` says never. */
export const NEVER_DRAWN = "<never drawn>";

/** One field of one surface of the open file, as drawn. */
export type ViewerRow = {
  /** `V-<surface>-<field>-<rendering>`, used as the test name. */
  id: string;
  surface: ViewerSurface;
  /** The key as `memberSchema` or `leadSchema` spells it. The build gate compares these. */
  field: string;
  rendering: ViewerRendering;
  /** The `dt` a person reads beside the value, or `#heading` for the name in the row's title. */
  label: string;
  /** The `dd` exactly as it must read, or `NEVER_DRAWN`. */
  expect: string;
  /** Claim classes this rendering may not make, whatever the value says. */
  forbidden: readonly ClaimClass[];
};

/** Every field may make no claim about the machine, and none about what a run will do. */
const VIEWER_FORBIDDEN: readonly ClaimClass[] = ["absence", "cleanliness", "installation", "count", "write"];

/** One row, written out so the expected sentence is a literal and not a computation. */
function viewerRow(
  surface: ViewerSurface,
  field: string,
  rendering: ViewerRendering,
  label: string,
  expect: string,
): ViewerRow {
  return {
    id: `V-${surface}-${field}-${rendering}`,
    surface,
    field,
    rendering,
    label,
    expect,
    forbidden: VIEWER_FORBIDDEN,
  };
}

/** The text the fixtures below hold, written once so a row and its fixture cannot disagree. */
export const VIEWER_VALUES = {
  profile: {
    name: "Reviewer",
    whenToUse: "Reads the whole diff line by line and reports what it finds.",
    notFor: "Writing the change it is reading.",
    agent: "pi",
    model: "provider/model",
    effort: "high",
    instructions: "Read every line before saying anything about it.",
    folders: ["docs/", "src/"],
    fallback: { agent: "codex", model: "provider/alt", effort: "low", when: "When the first agent is not offered" },
    icon: "magnifier",
    color: "#123456",
  },
  team: {
    name: "Viewer team",
    description: "The team the rows below are drawn from.",
  },
  lead: {
    name: "Lead",
    bot: "lead-bot",
    agent: "pi",
    model: "provider/model",
    instructions: "Plans the work, chooses the members and reports to the owner.",
    icon: "compass",
    color: "#abcdef",
  },
} as const;

/** The fallback as one line: every sub-key the schema declares, each with what the file says. */
function fallbackLine(parts: { agent?: string; model?: string; effort?: string; when?: string }): string {
  // The same three answers the rest of the page gives: a sub-key the object never carried
  // is silence, one that carried nothing is blank, and anything else is the author's text.
  const say = (value: string | undefined): string =>
    value === undefined ? NOT_SAID : value.trim() === "" ? FILE_SAYS_BLANK : value;
  return `agent ${say(parts.agent)}; model ${say(parts.model)}; effort ${say(parts.effort)}; when ${say(parts.when)}`;
}

const PROFILE_FIELDS = {
  name: "#heading",
  whenToUse: "When to use",
  notFor: "Not for",
  agent: "Agent",
  model: "Model",
  effort: "Effort",
  instructions: "Instructions",
  writes: "Writes",
  folders: "Folders",
  selection: "Selectable",
  fallback: "Fallback",
  enabled: "Enabled",
  icon: "Icon",
  color: "Color",
} as const satisfies Record<string, string>;

const LEAD_FIELDS = {
  name: "#heading",
  bot: "Bot",
  agent: "Agent",
  model: "Model (intended)",
  instructions: "Instructions",
  dispatchSkill: "Dispatch skill",
  "defaults.projectMode": "Project mode",
  icon: "Icon",
  color: "Color",
} as const satisfies Record<string, string>;

/** The team block's two declared fields, as the frame labels them above the lead. */
const TEAM_ROW_FIELDS = {
  name: "Name",
  description: "Description",
} as const satisfies Record<string, string>;

const pv = VIEWER_VALUES.profile;
const lv = VIEWER_VALUES.lead;
const tv = VIEWER_VALUES.team;

/**
 * The rows. Written out one per line rather than generated: the expected sentence is
 * the specification, and a table that computed its own expectations from the same
 * rules as the renderer would only ever prove that two files agree with each other.
 */
const viewerRows: ViewerRow[] = [
  // The profile, every field as the file declares it.
  viewerRow("profile", "name", "present", PROFILE_FIELDS.name, pv.name),
  viewerRow("profile", "whenToUse", "present", PROFILE_FIELDS.whenToUse, pv.whenToUse),
  viewerRow("profile", "notFor", "present", PROFILE_FIELDS.notFor, pv.notFor),
  viewerRow("profile", "agent", "present", PROFILE_FIELDS.agent, pv.agent),
  viewerRow("profile", "model", "present", PROFILE_FIELDS.model, pv.model),
  viewerRow("profile", "effort", "present", PROFILE_FIELDS.effort, pv.effort),
  viewerRow("profile", "instructions", "present", PROFILE_FIELDS.instructions, pv.instructions),
  viewerRow("profile", "writes", "present", PROFILE_FIELDS.writes, "true"),
  viewerRow("profile", "folders", "present", PROFILE_FIELDS.folders, "docs/, src/"),
  viewerRow("profile", "selection", "present", PROFILE_FIELDS.selection, "named-only"),
  viewerRow("profile", "fallback", "present", PROFILE_FIELDS.fallback, fallbackLine(pv.fallback)),
  viewerRow("profile", "enabled", "present", PROFILE_FIELDS.enabled, "enabled"),
  viewerRow("profile", "icon", "present", PROFILE_FIELDS.icon, pv.icon),
  viewerRow("profile", "color", "present", PROFILE_FIELDS.color, pv.color),

  // The profile with none of the keys the file is allowed to leave out, and none of the
  // ones it is not: a required key the author forgot is still silence about that key,
  // and the validator's own line beneath the row is what reports it as a problem.
  viewerRow("profile", "name", "absent", PROFILE_FIELDS.name, "(no name)"),
  viewerRow("profile", "whenToUse", "absent", PROFILE_FIELDS.whenToUse, NOT_SAID),
  viewerRow("profile", "notFor", "absent", PROFILE_FIELDS.notFor, NOT_SAID),
  viewerRow("profile", "agent", "absent", PROFILE_FIELDS.agent, NOT_SAID),
  viewerRow("profile", "model", "absent", PROFILE_FIELDS.model, NOT_SAID),
  viewerRow("profile", "effort", "absent", PROFILE_FIELDS.effort, NOT_SAID),
  viewerRow("profile", "instructions", "absent", PROFILE_FIELDS.instructions, NOT_SAID),
  viewerRow("profile", "writes", "absent", PROFILE_FIELDS.writes, NOT_SAID),
  viewerRow("profile", "folders", "absent", PROFILE_FIELDS.folders, NOT_SAID),
  viewerRow("profile", "selection", "absent", PROFILE_FIELDS.selection, `auto (the default: ${NOT_SAID})`),
  viewerRow("profile", "fallback", "absent", PROFILE_FIELDS.fallback, NOT_SAID),
  viewerRow("profile", "enabled", "absent", PROFILE_FIELDS.enabled, `enabled (the default: ${NOT_SAID})`),
  viewerRow("profile", "icon", "absent", PROFILE_FIELDS.icon, NOT_SAID),
  viewerRow("profile", "color", "absent", PROFILE_FIELDS.color, NOT_SAID),

  // The profile whose keys are all there and hold nothing. `agent: ""` is what a starter
  // ships (amendment 5), and reading it as the absence of a key would report a file that
  // never mentioned an agent. `folders: []` and `fallback: {}` hold nothing of their own.
  viewerRow("profile", "name", "blank", PROFILE_FIELDS.name, "(no name)"),
  viewerRow("profile", "whenToUse", "blank", PROFILE_FIELDS.whenToUse, FILE_SAYS_BLANK),
  viewerRow("profile", "notFor", "blank", PROFILE_FIELDS.notFor, FILE_SAYS_BLANK),
  viewerRow("profile", "agent", "blank", PROFILE_FIELDS.agent, FILE_SAYS_BLANK),
  viewerRow("profile", "model", "blank", PROFILE_FIELDS.model, FILE_SAYS_BLANK),
  viewerRow("profile", "effort", "blank", PROFILE_FIELDS.effort, FILE_SAYS_BLANK),
  viewerRow("profile", "instructions", "blank", PROFILE_FIELDS.instructions, FILE_SAYS_BLANK),
  viewerRow("profile", "folders", "blank", PROFILE_FIELDS.folders, FILE_SAYS_BLANK),
  viewerRow("profile", "fallback", "blank", PROFILE_FIELDS.fallback, fallbackLine({ agent: "", when: "" })),
  viewerRow("profile", "icon", "blank", PROFILE_FIELDS.icon, FILE_SAYS_BLANK),
  viewerRow("profile", "color", "blank", PROFILE_FIELDS.color, FILE_SAYS_BLANK),

  // The four fields the schema decides for itself when the file is silent, each from one
  // constant in `src/shared/defaults.ts`, named and labelled instead of inferred.
  viewerRow("profile", "selection", "default", PROFILE_FIELDS.selection, `auto (the default: ${NOT_SAID})`),
  viewerRow("profile", "enabled", "default", PROFILE_FIELDS.enabled, `enabled (the default: ${NOT_SAID})`),

  // The side of a value nothing else tests: `false`, and the second token of an enum.
  viewerRow("profile", "writes", "off", PROFILE_FIELDS.writes, "false"),
  viewerRow("profile", "enabled", "off", PROFILE_FIELDS.enabled, "disabled"),
  viewerRow("profile", "selection", "off", PROFILE_FIELDS.selection, "auto"),

  // The lead, every field as the file declares it.
  viewerRow("lead", "name", "present", LEAD_FIELDS.name, lv.name),
  viewerRow("lead", "bot", "present", LEAD_FIELDS.bot, lv.bot),
  viewerRow("lead", "agent", "present", LEAD_FIELDS.agent, lv.agent),
  viewerRow("lead", "model", "present", LEAD_FIELDS.model, lv.model),
  viewerRow("lead", "instructions", "present", LEAD_FIELDS.instructions, lv.instructions),
  viewerRow("lead", "dispatchSkill", "present", LEAD_FIELDS.dispatchSkill, "enabled"),
  viewerRow("lead", "defaults.projectMode", "present", LEAD_FIELDS["defaults.projectMode"], "local-merge"),
  viewerRow("lead", "icon", "present", LEAD_FIELDS.icon, lv.icon),
  viewerRow("lead", "color", "present", LEAD_FIELDS.color, lv.color),

  // The lead with the keys absent. This is the round-6 mutation: silence about
  // `dispatchSkill` is not a person's `false`, and silence about a mode is not `pr-only`
  // spoken as if the file had said it.
  viewerRow("lead", "name", "absent", LEAD_FIELDS.name, "(no name)"),
  viewerRow("lead", "bot", "absent", LEAD_FIELDS.bot, NOT_SAID),
  viewerRow("lead", "agent", "absent", LEAD_FIELDS.agent, NOT_SAID),
  viewerRow("lead", "model", "absent", LEAD_FIELDS.model, NOT_SAID),
  viewerRow("lead", "instructions", "absent", LEAD_FIELDS.instructions, NOT_SAID),
  viewerRow("lead", "dispatchSkill", "absent", LEAD_FIELDS.dispatchSkill, `enabled (the default: ${NOT_SAID})`),
  viewerRow("lead", "defaults.projectMode", "absent", LEAD_FIELDS["defaults.projectMode"], `pr-only (the default: ${NOT_SAID})`),
  viewerRow("lead", "icon", "absent", LEAD_FIELDS.icon, NOT_SAID),
  viewerRow("lead", "color", "absent", LEAD_FIELDS.color, NOT_SAID),

  viewerRow("lead", "name", "blank", LEAD_FIELDS.name, "(no name)"),
  viewerRow("lead", "bot", "blank", LEAD_FIELDS.bot, FILE_SAYS_BLANK),
  viewerRow("lead", "agent", "blank", LEAD_FIELDS.agent, FILE_SAYS_BLANK),
  viewerRow("lead", "model", "blank", LEAD_FIELDS.model, FILE_SAYS_BLANK),
  viewerRow("lead", "instructions", "blank", LEAD_FIELDS.instructions, FILE_SAYS_BLANK),
  viewerRow("lead", "icon", "blank", LEAD_FIELDS.icon, FILE_SAYS_BLANK),
  viewerRow("lead", "color", "blank", LEAD_FIELDS.color, FILE_SAYS_BLANK),

  // The two lead fields with a schema default, with `defaults` itself left out entirely.
  viewerRow("lead", "dispatchSkill", "default", LEAD_FIELDS.dispatchSkill, `enabled (the default: ${NOT_SAID})`),
  viewerRow("lead", "defaults.projectMode", "default", LEAD_FIELDS["defaults.projectMode"], `pr-only (the default: ${NOT_SAID})`),

  viewerRow("lead", "dispatchSkill", "off", LEAD_FIELDS.dispatchSkill, "disabled"),
  viewerRow("lead", "defaults.projectMode", "off", LEAD_FIELDS["defaults.projectMode"], "read-only"),

  // The team block above the lead. It is drawn by the same renderer on both pages, and the
  // schema declares its keys, so it is a surface of its own: a key added to the team object
  // without a row here is a key nobody ever checked the page for.
  viewerRow("team", "name", "present", TEAM_ROW_FIELDS.name, tv.name),
  viewerRow("team", "description", "present", TEAM_ROW_FIELDS.description, tv.description),
  viewerRow("team", "name", "absent", TEAM_ROW_FIELDS.name, NOT_SAID),
  viewerRow("team", "description", "absent", TEAM_ROW_FIELDS.description, NOT_SAID),
  viewerRow("team", "name", "blank", TEAM_ROW_FIELDS.name, FILE_SAYS_BLANK),
  viewerRow("team", "description", "blank", TEAM_ROW_FIELDS.description, FILE_SAYS_BLANK),
];

// A field is only ever drawn over a file the viewer could read, so every field also
// answers for the refused document: no field of any entry renders, and the page says
// which key stopped it instead. Written per field because the rule is per field: a new
// field that drew its value from somewhere other than the read would show up here first.
for (const [field, label] of Object.entries(PROFILE_FIELDS)) {
  viewerRows.push(viewerRow("profile", field, "refused", label, NEVER_DRAWN));
}
for (const [field, label] of Object.entries(LEAD_FIELDS)) {
  viewerRows.push(viewerRow("lead", field, "refused", label, NEVER_DRAWN));
}
for (const [field, label] of Object.entries(TEAM_ROW_FIELDS)) {
  viewerRows.push(viewerRow("team", field, "refused", label, NEVER_DRAWN));
}

// And what the refused page does draw. A refused file is not an empty page: the frame names the
// key the strict rules refused, says who can fix it, and says plainly that nothing is shown until
// the file can be read. A frame that cleared the page and said nothing would fail these rows for
// each surface, which is the whole difference between a refused screen and a blank one. The names
// come from `VIEWER_SCREEN_ROWS`, which is the same list the build gate requires.
const SCREEN_SENTENCES: Record<(typeof VIEWER_SCREEN_ROWS)[number], string> = {
  "#headline": VIEWER_REFUSAL.headline,
  "#problem": VIEWER_REFUSAL.problem,
  "#empty": VIEWER_REFUSAL.empty,
};
for (const surface of VIEWER_SURFACES) {
  for (const screen of VIEWER_SCREEN_ROWS) {
    viewerRows.push(viewerRow(surface, screen, "refused", screen, SCREEN_SENTENCES[screen]));
  }
}

/** The contract, frozen: one row per declared field per rendering it can answer for. */
export const VIEWER_ROWS: readonly ViewerRow[] = viewerRows;

/** The rows of one group: one file on disk, one mount, one set of field assertions. */
export function viewerRowsFor(surface: ViewerSurface, rendering: ViewerRendering): ViewerRow[] {
  return VIEWER_ROWS.filter((row) => row.surface === surface && row.rendering === rendering);
}

/** The groups the suite mounts: every surface and rendering that has rows. */
export function viewerGroups(): { surface: ViewerSurface; rendering: ViewerRendering; rows: ViewerRow[] }[] {
  const groups: { surface: ViewerSurface; rendering: ViewerRendering; rows: ViewerRow[] }[] = [];
  for (const surface of VIEWER_SURFACES) {
    for (const rendering of VIEWER_RENDERINGS) {
      const rows = viewerRowsFor(surface, rendering);
      if (rows.length > 0) groups.push({ surface, rendering, rows });
    }
  }
  return groups;
}

/**
 * The file one group mounts, as the author left it. Plain objects rather than
 * `TeamFile`: the viewer prints what the file holds, and a fixture typed as `TeamFile`
 * could not leave a required key out without a cast.
 */
export function viewerFixture(surface: ViewerSurface, rendering: ViewerRendering): Record<string, unknown> {
  // The team block carries its two declared keys on every page. On the team surface it is the
  // entry under test, so the rendering varies it the way the renderings vary a member or the
  // lead; elsewhere it stays the well-formed block the rows above the lead were written against.
  const teamBlock: Record<string, unknown> =
    surface === "team" && rendering === "absent"
      ? {}
      : surface === "team" && rendering === "blank"
        ? { name: "", description: "" }
        : { name: tv.name, description: tv.description };
  const profile: Record<string, unknown> = {
    name: pv.name,
    whenToUse: pv.whenToUse,
    notFor: pv.notFor,
    agent: pv.agent,
    model: pv.model,
    effort: pv.effort,
    instructions: pv.instructions,
    writes: true,
    folders: [...pv.folders],
    selection: "named-only",
    fallback: { ...pv.fallback },
    enabled: true,
    icon: pv.icon,
    color: pv.color,
  };
  const lead: Record<string, unknown> = {
    name: lv.name,
    bot: lv.bot,
    agent: lv.agent,
    model: lv.model,
    instructions: lv.instructions,
    dispatchSkill: true,
    defaults: { projectMode: "local-merge" },
    icon: lv.icon,
    color: lv.color,
  };
  if (rendering === "present" || rendering === "refused") {
    // `refused` mounts the same well-formed file and then has the document broken below,
    // so the only thing the two groups differ in is whether the bytes decode.
    return { schemaVersion: 1, team: teamBlock, lead, members: [profile] };
  }
  if (rendering === "off") {
    profile.writes = false;
    profile.enabled = false;
    profile.selection = "auto";
    lead.dispatchSkill = false;
    lead.defaults = { projectMode: "read-only" };
    return { schemaVersion: 1, team: teamBlock, lead, members: [profile] };
  }
  if (rendering === "default") {
    delete profile.selection;
    delete profile.enabled;
    delete lead.dispatchSkill;
    delete lead.defaults;
    return { schemaVersion: 1, team: teamBlock, lead, members: [profile] };
  }
  if (rendering === "blank") {
    for (const key of ["name", "whenToUse", "notFor", "agent", "model", "effort", "instructions", "icon", "color"]) {
      profile[key] = "";
    }
    profile.folders = [];
    profile.fallback = { agent: "", when: "" };
    for (const key of ["name", "bot", "agent", "model", "instructions", "icon", "color"]) {
      lead[key] = "";
    }
    return { schemaVersion: 1, team: teamBlock, lead, members: [profile] };
  }
  // `absent`: the member and the lead carry nothing at all. `decodeTeam` only insists the
  // entries are objects, so the viewer holds this and prints the file's silence field by
  // field while the validator reports the missing required keys by path.
  return { schemaVersion: 1, team: teamBlock, lead: {}, members: [{}] };
}

/** The document bytes one group hands the frame. */
export function viewerText(surface: ViewerSurface, rendering: ViewerRendering): string {
  if (rendering === "refused") {
    // The same full file the `present` group mounts, with the one key the strict rules refuse by
    // name (D53) turned into a string. Every value the refused rows forbid is in these bytes, so a
    // field that drew itself out of a partially-parsed file is caught by its own row.
    const file = viewerFixture(surface, "present");
    return `${JSON.stringify({ ...file, team: "not an object" }, null, 2)}\n`;
  }
  return `${JSON.stringify(viewerFixture(surface, rendering), null, 2)}\n`;
}

/**
 * The fields each surface's rows speak to. The build gate compares this with what the
 * schema declares, in both directions.
 */
export function viewerFields(surface: ViewerSurface): string[] {
  // Screen rows (`#headline`, `#problem`, `#empty`) are sentences the page owes, not fields of the
  // file, so they take no part in the comparison with the schema.
  return [
    ...new Set(
      VIEWER_ROWS.filter((row) => row.surface === surface && !row.field.startsWith("#")).map((row) => row.field),
    ),
  ];
}
