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
import { barDir, statusFrom } from "../src/worker/main.ts";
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
  absence: {
    phrases: ["No team file", "no team file was found", "No team file was found", "no team file could be resolved", "no *.team.json"],
  },
  // Cleanliness needs a file that was read *and* a count of zero; a check that never ran, or a
  // file nobody could read, earns neither.
  cleanliness: {
    phrases: ["Profiles: OK", "no problems", "No problems", "nothing the validator reported", "The structure rules found nothing"],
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
  return {
    phrases: [...new Set(row.forbidden.flatMap((kind) => [...CLAIMS[kind].phrases]))],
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
 */
export const BAR_ONLY: readonly string[] = [
  "Open the Agent Profiles panel in the right sidebar",
  "open the Agent Profiles panel in the right sidebar",
];

/**
 * Sentences the panel owns, forbidden in every bar tooltip for the same reason the other direction
 * is: they address someone reading this page. Matched as whole sentences, which is what keeps the
 * section title `Held back from Import and Install` from tripping an installation probe.
 */
export const PANEL_ONLY: readonly string[] = [
  "Point the plugin at a .team.json file and the team, its lead and its members appear here.",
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
   * The bar's own rendering; for a worker row the worker has to agree with it.
   *
   * `says` is the tooltip's clause about the check itself - the sentence between `Agent Profiles: `
   * and the `Team file:` clause, and the one in brackets when `openTeam` has nowhere to open. It
   * belongs to the row rather than to the worker's count because it is a claim: `no problems` is a
   * verdict about the owner's profiles, and only a team the worker read and found nothing to count
   * against earns it. A state that forbids `cleanliness` therefore has to bring its own sentence,
   * which is what keeps `none` and `ambiguous` from borrowing the clean team's.
   *
   * It carries no `(host facts unavailable: ...)` suffix and no leading `Agent Profiles: `; the
   * worker adds the suffix from the classes it could not test, and the row keeps the claim.
   */
  bar?: { text: string; tone: StatusTone; says: string };
  /** The answer the worker must produce. */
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
  if (answer.state !== "team") return { files: [] };
  return { current: answer.path, dir: answer.path.slice(0, answer.path.lastIndexOf("/")), files: [answer.path] };
}

/** The answer of a team that carries no entry at all, which this branch's loader cannot produce. */
export const CLEAN_ANSWER: TeamAnswer = {
  state: "team",
  path: "/tmp/agent-profiles-clean.team.json",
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
 * The status a mock row pairs with an answer, produced by the worker's own renderer rather than
 * typed beside it. A mock that wrote its own tooltip could say "no problems" about a check that
 * never finished, which is the sentence this whole table exists to keep off a screen.
 */
export function mockStatus(team: TeamAnswer, problems: readonly string[] = [], hostFactsUnavailable: readonly string[] = []): WorkerStatus {
  return statusFrom(team, [...problems], [...hostFactsUnavailable]);
}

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
  failure: 'members.0.futureField: unrecognized key "futureField"',
};

/**
 * The bar text a row expects, from the ruling's table.
 *
 * Hand-written on purpose - it is the specification the worker is held to - but it is the only
 * hand-written fact in a worker row, and `tests/worker.test.ts` fails when the worker's own
 * rendering disagrees with it. That is what makes a row able to fix claims without fixing facts.
 */
export function barTextFor(team: TeamAnswer, problems: readonly string[]): string {
  const count = String(problems.length);
  switch (team.state) {
    case "unchecked":
      return "Profiles: checking";
    case "none":
      return "Profiles: no team file";
    case "unlistable":
      return barDir(team.dir);
    case "unreadable":
    case "invalid":
    case "refused":
      return `Profiles: ${count}`;
    case "ambiguous":
      return "Profiles: choose a team file";
    case "checkFailed":
      return "Profiles: the check failed";
    case "team":
      return problems.length === 0 ? "Profiles: OK" : `Profiles: ${count}`;
  }
}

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
    mock: { detail: { state: "unchecked" }, status: mockStatus({ state: "unchecked" }) },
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
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "team",
    allowed: ["members.0.whenToUse"],
    forbidden: ["absence", "cleanliness", "installation", "write"],
  },
  {
    id: "S7-team-clean",
    state: "team",
    drive: "worker",
    note: "A file read as a team with nothing counted against it: the only state that earns the success tone.",
    files: { "team.team.json": validTeamText() },
    cwd: "root",
    bar: { text: "Profiles: OK", tone: "success", says: "no problems" },
    answer: "team",
    allowed: ["no problems"],
    forbidden: ["absence", "installation", "write"],
  },
  {
    id: "S7-team-spotless",
    state: "team",
    drive: "mock",
    note: "A team with no entry at all, which this branch's loader cannot answer: it validates without host facts, so host rules stay unverified.",
    bar: { text: "Profiles: OK", tone: "success", says: "no problems" },
    allowed: ["no problems", "Nothing is waiting on a fact this host cannot supply."],
    forbidden: ["absence", "installation", "write"],
    mock: { detail: CLEAN_ANSWER, status: mockStatus(CLEAN_ANSWER), listing: listingFor(CLEAN_ANSWER) },
  },
  {
    id: "S7-team-held",
    state: "team",
    drive: "mock",
    note: "A slot this host could not check: named, never counted, and never called missing.",
    bar: { text: "Profiles: OK", tone: "success", says: "no problems" },
    allowed: ["members.0.effort", WORDING.unchecked],
    forbidden: ["absence", "installation", "write"],
    mock: {
      detail: { ...CLEAN_ANSWER, issues: [UNVERIFIED_ISSUE] },
      status: mockStatus({ ...CLEAN_ANSWER, issues: [UNVERIFIED_ISSUE] }),
      listing: listingFor({ ...CLEAN_ANSWER, issues: [UNVERIFIED_ISSUE] }),
    },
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
    mock: { detail: DEAD_CHECK, status: mockStatus(DEAD_CHECK) },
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
    files: { "team.team.json": validTeamText() },
    cwd: "root",
    bar: { text: "Profiles: OK", tone: "success", says: "no problems" },
    answer: "team",
    allowed: ["Reviewer"],
    forbidden: ["absence", "installation", "write"],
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
    files: { "team.team.json": validTeamText() },
    cwd: "root",
    bar: { text: "Profiles: OK", tone: "success", says: "no problems" },
    answer: "team",
    allowed: ["Reviewer"],
    forbidden: ["absence", "installation", "write"],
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
    bar: { text: "Profiles: 1", tone: "warning", says: "1 problem" },
    answer: "refused",
    allowed: ["futureField", WORDING.refusedChange.title],
    forbidden: ["absence", "cleanliness", "installation", "write"],
    // A refused file draws no roster, so the switch a person pressed was drawn while the file still
    // read as a team: the panel is holding the roster it was given, and the worker, asked now,
    // refuses. The roster is the stale one; the refusal is this minute's, and it is the worker's own
    // line rather than one this table typed.
    mock: { detail: CLEAN_ANSWER, listing: listingFor(CLEAN_ANSWER), status: mockStatus(REFUSED_ANSWER, [`${REFUSED_ANSWER.path}: ${REFUSED_ANSWER.failure}`]) },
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
