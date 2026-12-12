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
// a person is standing, and this one did. The suites under `tests/` hold them to it.
import type { ProjectMode, Selection, ValidationLayer } from "./schema.ts";
// `TeamTargetOrigin` is a type-only import: the panel bundles this module, and the resolver it
// names reads the disk through `node:fs`, which has no business in a renderer's bundle.
import type { TeamTargetOrigin } from "./team-target.ts";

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
export const TEAM_DOCUMENT_REQUEST = "agent-profiles.teamDocument" as const;
export const SAVE_DOCUMENT_REQUEST = "agent-profiles.saveDocument" as const;
export const RECHECK_REQUEST = "agent-profiles.recheck" as const;
/** Ask what a "New team" screen should show: the presets on offer, and a copy of one of them. */
export const NEW_TEAM_PREVIEW_REQUEST = "agent-profiles.newTeamPreview" as const;
/** Put a copy of a shipped preset at the path the request names, where none stands. */
export const CREATE_TEAM_REQUEST = "agent-profiles.createTeam" as const;
/** Ask for the command that puts this plugin's tool on the lead's bot, for the file on screen. */
export const BIND_COMMAND_REQUEST = "agent-profiles.bindCommand" as const;
/** Ask what an install would change, or make it: the lead profile and the team file, on the bot the saved team names. */
export const BOT_INSTALL_REQUEST = "agent-profiles.botInstall" as const;
/** Ask which agents, models and efforts this host can offer a profile, from the last gather. */
export const AGENT_CHOICES_REQUEST = "agent-profiles.agentChoices" as const;
/** Ask which bots this Orca install has, for the field that chooses the lead's bot. */
export const BOT_CHOICES_REQUEST = "agent-profiles.botChoices" as const;

/** The worker posts this after it has written a team file, so open panels re-read (D18). */
export const TEAM_CHANGED_EVENT = "agent-profiles.teamChanged" as const;

export type PanelRequestName =
  | typeof STATUS_REQUEST
  | typeof TEAM_LIST_REQUEST
  | typeof TEAM_STATUS_REQUEST
  | typeof TEAM_DOCUMENT_REQUEST
  | typeof SAVE_DOCUMENT_REQUEST
  | typeof RECHECK_REQUEST
  | typeof NEW_TEAM_PREVIEW_REQUEST
  | typeof CREATE_TEAM_REQUEST
  | typeof BIND_COMMAND_REQUEST
  | typeof BOT_INSTALL_REQUEST
  | typeof AGENT_CHOICES_REQUEST
  | typeof BOT_CHOICES_REQUEST;

/** Every panel request name, so a test can assert the check fixture answers all of them. */
export const PANEL_REQUESTS: readonly PanelRequestName[] = [
  STATUS_REQUEST,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  TEAM_DOCUMENT_REQUEST,
  SAVE_DOCUMENT_REQUEST,
  RECHECK_REQUEST,
  NEW_TEAM_PREVIEW_REQUEST,
  CREATE_TEAM_REQUEST,
  BIND_COMMAND_REQUEST,
  BOT_INSTALL_REQUEST,
  AGENT_CHOICES_REQUEST,
  BOT_CHOICES_REQUEST,
];

/** The tones Orca's status bar item and badges accept; the worker may not invent others. */
export type StatusTone = "neutral" | "success" | "warning";

/** The status bar item's own rendering. Only the bar prints it; the panel never reads it. */
export type StatusBarButton = { text: string; tone: StatusTone; tooltip: string };

/**
 * What one validation report said about one path, in the validator's own terms.
 *
 * A surface may style, sort and label an entry, and may say "this blocks Install"
 * because the validator's own gate answers that; it may not coin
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
 * The entries the Install press refuses: the slot the file left for somebody to choose. Save takes
 * them, because a team is written on one machine and run on another, and the bar does not number
 * them, because they are no defect in the file. An install is different: the lead launches every
 * profile it holds, and a profile with no agent cannot be launched, so `makePlan` in the worker
 * refuses a team carrying any of them and names each one. An unverified entry is not among them -
 * nobody having been able to ask a host is not a defect in the file - and neither is a host rule
 * this machine turned down, which is a fact about the machine the file was written for.
 *
 * The panel reads the same entries off the answer it was given, so the lines it lists under "Fix
 * before installing", the press it disables, and the refusal the worker gives on its own are one
 * list read three ways rather than three lists that may drift.
 */
export const INSTALL_BLOCKED_LAYERS: readonly ValidationLayer[] = ["incomplete"];

/** The entries this Install refuses, in the order the validator raised them. */
export function installBlockers(issues: readonly TeamStatusIssue[]): TeamStatusIssue[] {
  return issues.filter((issue) => issue.layer !== "unverified" && INSTALL_BLOCKED_LAYERS.includes(issue.layer));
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
 * and nothing else prints it, so a second copy of the rule could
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
      return "Profiles: not checked";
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

/** A member row, as the roster shows it. `enabled` is settled here: a file that omits it means enabled. */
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

/**
 * The lead as the team file describes it, including the preset the plugin would write.
 *
 * `name` and `bot` are absent when the file names neither, which is how a team made from the
 * shipped preset arrives: a preset cannot name anyone's bot or call anyone's lead by a name. A
 * surface that shows one of them falls back to `LEAD_NAME_FALLBACK` rather than inventing a value.
 * `agent` is the file's leftover key: the lead has no agent of its own, because Orca runs a bot
 * on the agent in the bot's own `bot.json`, and no surface asks the team file that question.
 */
export type TeamStatusLead = {
  name?: string;
  bot?: string;
  /** The key the file carries, kept as the file holds it; absent when the file holds none. */
  agent?: string;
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
 * `Profiles: not checked` on screen forever.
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
 * The team file as the editor's document: the owner's own bytes, or the reason there are none.
 *
 * The editor edits what the owner wrote, so `text` is the file exactly as it stands, key order
 * and spacing included, and `hash` is the digest of those bytes - the same one the save path
 * compares against when it decides a save is stale. A worker that handed the editor a rendering
 * of the team it had read would be handing it a file nobody wrote, and the first save would
 * rewrite every line the owner never touched.
 *
 * Everything that is not a document carries the status answer for the same input, so a screen
 * refusing to open a file says what that answer established rather than re-reading the file and
 * deciding twice.
 */
export type TeamDocumentAnswer =
  | { state: "document"; path: string; text: string; hash: string }
  | { state: "unavailable"; reason: string; team: TeamAnswer };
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
  /** Identity classes this machine could not supply. Named on both surfaces, never counted. */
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

/** A start screen lists the default teams folder without resolving a team. */
export type TeamListRequest = TargetedRequest & { scope?: "default-teams" };

/**
 * What the panel writes to a team file: the document on screen, and the hash of the
 * bytes that document was read from.
 *
 * `baseHash` is the digest the document request gave the screen for those bytes, so the save is
 * checked against the file standing at the path now rather than against whatever the worker's own
 * search happens to reach. It is required: a save with no hash to check is a write that could not
 * say whose work it was replacing. `doc` is the editor's document as the person left it, and the
 * worker writes those bytes, keys no screen shows a field for included.
 */
export type SaveDocumentInput = { baseHash: string; doc: unknown } & TargetedRequest;

/**
 * What the "New team" screen asks to see: nothing, which is the listing, or one preset's id,
 * which is the listing plus the document a create would put down for that preset.
 *
 * The presets come over the wire because the preset data is worker code: a screen's bundle is held
 * to the plugin's own byte budget, so this request and `CREATE_TEAM_REQUEST` are the only places
 * the shipped presets reach a surface.
 */
export type NewTeamPreviewInput = { presetId?: string };
/**
 * What the "New team" screen draws: every preset on offer, the document for the one it names, and
 * the reason there is no document when there is none.
 *
 * `presets` carries the three fields a picker has to draw: the id a create is asked with, the name
 * it offers, and the one description that preset carries. `team` is the document a create would
 * write - a copy the screen may edit, never the shipped preset itself. `refusal` is what the screen
 * says when the preset it named has no answer, and a refusal carries no `team`.
 */
export type NewTeamPreview = {
  presets: { id: string; name: string; description: string }[];
  team?: unknown;
  refusal?: string;
};
/**
 * What the screen's Create button hands the worker: the preset to copy, and the file to put the
 * copy at.
 *
 * Both halves are required. A create with no preset would invent a roster nobody chose, and one
 * with no path, or with a name the plugin could resolve somewhere other than where the person
 * meant, would write into whatever directory the worker happens to be standing in; both are
 * refused outright rather than answered with a weaker write.
 */
export type CreateTeamInput = { presetId: string } & TargetedRequest;

/**
 * The answer to each of the panel's writes: the save that hands over a whole
 * team document, and the create that puts a preset's copy at a new path. It is the only thing that
 * establishes the `write` claim class.
 *
 * `saved` and `unchanged` mean the worker put the document through `saveTeam` and re-read the file
 * from disk, so the `team` answer is what the file holds now - not what the click or the editor
 * implied, and not a promise about what the lead will see, which is bot wiring this branch does
 * not have. `unchanged` is the case where the file already held exactly those bytes, so no write
 * was asked for at all. `refused` is the worker answering and declining, with its own reason, and
 * the team answer is the file as it stands. A create answers `saved` or `refused` and never
 * `unchanged`: it writes where nothing stands, and where something does it is refused before a
 * byte is asked for.
 */
export type SetMemberResult = {
  status: "saved" | "unchanged" | "refused";
  reason?: string;
  /** The team file re-read from disk, so the panel draws what the worker found after the write. */
  team: TeamAnswer;
};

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

/**
 * The command the owner pastes to put this plugin's tool on the lead's bot.
 *
 * The worker owns the whole line, the quoting included. The paths, the bot and the server the
 * line starts are facts about the owner's disk that only the worker reads, so a screen that
 * rebuilt the line would be free to name a file the worker never confirmed; it draws what it is
 * given. `path`, `bot` and `serverPath` are the facts the line was built from, so the screen can
 * say which file it binds without repeating a path it did not read.
 *
 * A state that hands over no command carries no `addCommand` or `removeCommand` at all. A half
 * line is worse than none: pasting a command for a file the owner never chose starts their lead on
 * the wrong team, and one for a server nobody installed registers a tool that dies on the first
 * dispatch. So `noTeamFile` says the screen holds no saved team file, `noServer` names the stable
 * path it checked and what was missing there, and `refused` carries the reason the command builder
 * gave for a path a shell could act on.
 */
export type BindCommandAnswer =
  | {
      state: "ready";
      /** The team file the command binds, as the disk holds it. */
      path: string;
      /** The lead bot the saved file names. */
      bot: string;
      /** The stable copy of the MCP server the command starts. */
      serverPath: string;
      /** The one line to paste: `orca-ide bot tools add '<server command>' --name ... --bot '<bot>'`. */
      addCommand: string;
      /** The line to paste first when the bot already carries the tool. */
      removeCommand: string;
    }
  | { state: "noTeamFile"; reason: string }
  | { state: "noServer"; serverPath: string; reason: string }
  | { state: "refused"; reason: string };

/**
 * What the panel's one Install button hands the worker.
 *
 * A confirm is asked about the document on screen, before a byte is written, so the short list it
 * returns describes what the person's own typing would put down rather than what an earlier save
 * left behind. The document travels with `baseHash` for the same reason a save carries it: text the
 * file no longer holds cannot be confirmed, because no install of it has been read. A screen with
 * nothing held sends neither, and is answered from the file itself, which is the reading the
 * install below will take.
 *
 * The install names no document. The Confirm press puts the draft on disk through
 * `SAVE_DOCUMENT_REQUEST` first, and what reaches the bot after that is the file as the disk holds
 * it - the same bytes the lead's own tool will read. `confirmHash` is the digest this answer handed
 * back, so an install whose bot or files moved since the confirm is refused rather than run.
 */
export type BotInstallInput =
  | ({ action: "confirm"; doc?: unknown; baseHash?: string; botFolder?: string } & TargetedRequest)
  | ({ action: "install"; confirmHash: string; botFolder?: string } & TargetedRequest);

/** One file an install would put down, named shortly enough to be confirmed by reading. */
export type BotInstallFile = {
  /** Where the bytes would land. */
  path: string;
  /** True when other bytes stand there now, so the install replaces a file the owner can open. */
  overwrite: boolean;
};

export type BotInstallAnswer =
  | { state: "chooseFolder"; bot: string; botName: string; folders: string[]; reason: string }
  | {
      state: "confirm";
      bot: string;
      /** The name `orca-ide bot list` gives that id, which is the word the owner chose for it. */
      botName: string;
      /** How many members the team being installed holds. */
      memberCount: number;
      /** What the install press carries back, to prove nothing moved since this answer. */
      confirmHash: string;
      /** Only the files whose bytes would change. A file that already matches is not listed. */
      files: BotInstallFile[];
      /** True while the profiles MCP tool still has to be registered on the bot. */
      registerTool: boolean;
      /** The install replaces the team copy used by an existing profiles tool. */
      replaceTeam?: boolean;
    }
  | { state: "installed"; bot: string; files: Array<{ path: string; wrote: boolean }>; registeredTool: boolean }
  | { state: "missingBot"; bot: string; reason: string }
  | { state: "stale"; reason: string }
  | { state: "partial"; reason: string; files: Array<{ path: string; wrote: boolean }> }
  | { state: "refused"; reason: string };

/**
 * What one installed agent can offer a profile, from the last host gather.
 *
 * `models` is the agent's own list, `"unlistable"` when the agent lists none (its
 * `--model` is free-form), or the reason a listing that should exist could not be
 * read - which is never reported as the silence. `efforts` is the effort levels the
 * agent's `--help` printed, or `null` when nothing said; a `null` is a question left
 * open, not a claim that no level exists. `modelEfforts` narrows that list for each
 * listed model the host describes, and `[]` there means the model takes no level.
 */
export type AgentChoice = {
  agent: string;
  models: string[] | "unlistable" | { failure: string };
  efforts: string[] | null;
  modelEfforts?: Record<string, string[]>;
};

/** What this host can offer a profile, or why the host was never asked. */
export type AgentChoices =
  | { state: "ready"; agents: AgentChoice[] }
  | { state: "failed"; reason: string };

/**
 * One of the owner's bots, as `orca-ide bot list --json` reports it.
 *
 * The id is what a team file holds in `lead.bot` and what every bot command names the bot
 * by; the name is the owner's own words for it, which is what a screen shows beside it.
 */
export type BotChoice = {
  id: string;
  name: string;
};

/** The bots this Orca install has, or the reason its listing could not be read. */
export type BotChoices =
  | { state: "ready"; bots: BotChoice[] }
  | { state: "failed"; reason: string };
/**
 * Every request name the worker answers, and the only names it answers. Handler
 * registration is driven from this list, so a name outside it reaches no handler
 * at runtime: the list is the boundary, not a description of one.
 */
export const WORKER_REQUESTS: readonly PanelRequestName[] = [
  ...PANEL_REQUESTS,
];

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
    [TEAM_LIST_REQUEST]: { input: TeamListRequest | undefined; output: TeamList };
    [TEAM_STATUS_REQUEST]: { input: TargetedRequest | undefined; output: TeamAnswer };
    [TEAM_DOCUMENT_REQUEST]: { input: TargetedRequest | undefined; output: TeamDocumentAnswer };
    [SAVE_DOCUMENT_REQUEST]: { input: SaveDocumentInput; output: SetMemberResult };
    [RECHECK_REQUEST]: { input: TargetedRequest | undefined; output: WorkerStatus };
    [NEW_TEAM_PREVIEW_REQUEST]: { input: NewTeamPreviewInput | undefined; output: NewTeamPreview };
    [CREATE_TEAM_REQUEST]: { input: CreateTeamInput; output: SetMemberResult };
    // The bind command is a read of the file on screen and of the stable copy's path: the panel
    // draws the lines the worker composed and runs nothing.
    [BIND_COMMAND_REQUEST]: { input: TargetedRequest | undefined; output: BindCommandAnswer };
    [BOT_INSTALL_REQUEST]: { input: BotInstallInput; output: BotInstallAnswer };
    // The agent choices read the worker's cached host gather and run nothing themselves.
    [AGENT_CHOICES_REQUEST]: { input: undefined; output: AgentChoices };
    // The bot choices read the owner's bot listing, which the worker asks Orca for and never writes.
    [BOT_CHOICES_REQUEST]: { input: undefined; output: BotChoices };
  }

  interface PluginPanelEvents {
    [TEAM_CHANGED_EVENT]: { path: string; reason: string };
  }
}
