// The worker: the status bar item, the check behind it, and the guard that keeps
// `orca-ide plugin check` from touching anything.
//
// The worker is Orca's background half, with no UI of its own. It starts when the plugin is
// enabled and is kept running while it stays enabled, which is what lets it own the status
// bar item and the MCP health check with no panel open.
//
// The status line is S6's whole user-visible surface, and it is deliberately small:
// `Profiles: not checked` until a check finishes, then a line that names which state
// the team file is in. The number in it is the count of problems, and four things count:
//
//   - a structure issue in the resolved team file, which is the layer save refuses on;
//   - one problem for a file the plugin resolved and could not read - unreadable, not
//     JSON, or refused by the shape rules - whether the owner named it or the search
//     found it. Whether a person pointed at the file changes nothing about whether the
//     plugin could read it, so provenance never decides whether a fault counts;
//   - a directory on the search that could not be listed, because "nothing is wrong" is
//     not claimable about a search that could not look;
//   - a stable copy of the MCP server that could not be installed, or that does not
//     answer `initialize`.
//
// An unverified host rule, an `incomplete` entry and `hostFactsUnavailable` are named on
// both surfaces and are **not** counted here. The status bar is a read-only surface, and
// amendment 2 keeps unverified facts from blocking read-only surfaces: an owner on a
// machine that is not the one a team was written on would otherwise be told their team is
// broken when nothing about it is. The panel shows those entries under `held`, which is
// where a non-blocking fact belongs.
//
// The count and the tone are two quantities, not one. Success tone means exactly: the
// check finished, the team answer is `team`, and the count is zero. Everything else names
// its state instead of borrowing a digit - `Profiles: no team file`, `Profiles: choose a
// team file`, `Profiles: could not read <dir>`, `Profiles: the check failed`. An ambiguous
// resolution counts zero problems, because nothing is known wrong with either candidate,
// and still forbids the success tone: the bar's number is the problem count, and one digit
// cannot carry two meanings.
//
// Under `plugin check` nothing is written and no child is started (D29). Orca loads the
// worker into a mock host to check the plugin, and a worker that installed its MCP server or
// ran a probe at that moment would be changing the host during a check - and a check has to
// be runnable anywhere, including a CI box with no Orca data and no `~/.orca` at all. The
// guard reads the environment variables Orca and the dev harness set, and every write route
// checks it before touching disk or running a bot command: the stable install, team save/create
// and the owner's explicit bot install.

import { hostname, userInfo } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { OrcaWorkerApi, PanelRequestContext } from "orca/worker";

import { type Env } from "../shared/cli.ts";
import { LEAD_NAME_FALLBACK, MEMBER_ENABLED_DEFAULT } from "../shared/defaults.ts";
import { DISPATCH_SKILL_NAME, HOME_SKILL_NAMES, TEAM_FILE_SUFFIX, emptyNameRefusal, fullPathRefusal, teamFileSuffixRefusal, teamsDir, typedTeamFile } from "../shared/paths.ts";
import { defaultRoots, resolveStableServerPath, type PathRoots } from "../shared/paths-node.ts";
import {
  codePresetProvider,
  copyPreset,
  listPresets,
  selectPreset,
  type Preset,
  type PresetProvider,
} from "../shared/preset-provider.ts";
import { gateIssues, validateTeam, type HostFactsAnswer, type ValidationIssue } from "../shared/schema.ts";
import { isReadCause, isTeamFileName, type AimedPathRefusal, type ReadCause } from "../shared/team-target.ts";
import {
  CREATE_TEAM_REQUEST,
  AGENT_CHOICES_REQUEST,
  BIND_COMMAND_REQUEST,
  BOT_INSTALL_REQUEST,
  BOT_CHOICES_REQUEST,
  FILE_LEFT_AS_IT_IS,
  NEW_TEAM_PREVIEW_REQUEST,
  RECHECK_REQUEST,
  SAVE_DOCUMENT_REQUEST,
  STATUS_REQUEST,
  TEAM_CHANGED_EVENT,
  TEAM_DOCUMENT_REQUEST,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  WORKER_REQUESTS,
  barTextFor,
  heldCount,
  reportedCount,
  statusTone,
  UNVERIFIED_WORD,
  type BindCommandAnswer,
  type BotInstallInput,
  type BotChoices,
  type BotInstallAnswer,
  type AgentChoices,
  type CreateTeamInput,
  type NewTeamPreview,
  type NewTeamPreviewInput,
  type SaveDocumentInput,
  type SetMemberResult,
  type TeamAnswer,
  type TeamDocumentAnswer,
  type TeamList,
  type TeamListRequest,
  type TargetedRequest,
  type WorkerStatus,
} from "../shared/protocol.ts";
import { botToolLines, bundledServerBytes, installStableCopy, judgeOwnership, probeStableServer, stableCopyPath, type Ownership, type ProbeResult } from "./mcp-copy.ts";
import { confirmBotInstall, installToBot, listBots } from "./bot-install.ts";
import { bundledSkillBytes, bundledTeamCliBytes, installSkillSet, installTeamCli } from "./skill-copy.ts";
import { nodeWriteFs, type WriteFs } from "./fs-writer.ts";
import { fileHash, saveGateIssues, saveTeam } from "./save-team.ts";
import {
  loadTeamFile,
  listTeamFiles,
  nodeReadFs,
  resolveTeamTarget,
  teamFileText,
  type ReadableTeamFile,
  type ReadFs,
  type TeamTarget,
  type TeamTargetOrigin,
} from "./teams.ts";
import { createAgentFactsStore, type AsyncCommandRunner } from "./agent-facts.ts";

/** The item `contributes.statusBarItems` declares, and the only one this worker updates. */
export const STATUS_BAR_ID = "status";
/** The command `contributes.commands` declares, wired to the item's `command` field. */
export const OPEN_TEAM_COMMAND = "agent-profiles.openTeam";
/**
 * What pressing the item says, and the only thing it says.
 *
 * The command reaches no host method at all, so this is the whole of what the owner gets from the
 * bar: where the panel is, and which box on it takes the file they are after. The count lives on the
 * item's text and on the card, which is where it can be checked against the list under it.
 */
export const OPEN_TEAM_SENTENCE = "Agent Profiles: open the Agent Profiles panel in the right sidebar; its Team file box names the file.";
// The panel request and event names are the shared contract in `src/shared/protocol.ts`;
// they are re-exported here because the worker is the side that registers them.
export {
  AGENT_CHOICES_REQUEST,
  BIND_COMMAND_REQUEST,
  BOT_CHOICES_REQUEST,
  BOT_INSTALL_REQUEST,
  CREATE_TEAM_REQUEST,
  NEW_TEAM_PREVIEW_REQUEST,
  RECHECK_REQUEST,
  SAVE_DOCUMENT_REQUEST,
  STATUS_REQUEST,
  TEAM_CHANGED_EVENT,
  TEAM_DOCUMENT_REQUEST,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
} from "../shared/protocol.ts";

/**
 * The name and version the stable copy is stamped with.
 *
 * `tests/worker.test.ts` pins every field to `orca-plugin.json`, because the header is what
 * the ownership rule reads and a header that drifts from the manifest refuses or overwrites
 * on the wrong evidence.
 */
export const PLUGIN_OWNERSHIP: Ownership = {
  plugin: "agent-profiles",
  pluginName: "Agent Profiles",
  version: "0.1.0",
};

/** Whether a variable is set to something other than a refusal. */
function truthy(value: string | undefined): boolean {
  return value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";
}

/**
 * Whether this process is Orca checking the plugin rather than a person using it.
 *
 * `ORCA_PLUGIN_CHECK` and `ORCA_PLUGIN_CHECK_PANELS` are what `orca-ide plugin check` sets
 * in the child it launches; `APS_TESTING` is what the dev harness sets and what the
 * tripwire in `src/shared/paths-node.ts` keys on. Under any of them the worker reads, never
 * writes, and starts no child process.
 */
export function underPluginCheck(env: Env = process.env): boolean {
  return truthy(env["ORCA_PLUGIN_CHECK"]) || truthy(env["ORCA_PLUGIN_CHECK_PANELS"]) || truthy(env["APS_TESTING"]);
}

/** The identity classes the status line reports on, with any that could not be read named. */
export type IdentityHostFacts = {
  home: string;
  hostName: string | undefined;
  userName: string | undefined;
  /** The classes that could not be read, in the words the status tooltip shows. */
  unavailable: string[];
};

/**
 * Read the identity facts the status line names when it says what it could not establish.
 *
 * The home directory, the host name and the user name are all offered. A value that cannot be
 * read is named in `unavailable` rather than left out, because a line that quietly omitted one
 * would read as a full report about a machine this run could only partly see.
 */
export function readHostFacts(env: Env = process.env): IdentityHostFacts {
  const unavailable: string[] = [];

  const home = env["HOME"] ?? "";
  if (home === "") unavailable.push("home directory");

  const hostName = firstText(tryRead(() => hostname()), env["HOSTNAME"], env["COMPUTERNAME"]);
  if (hostName === undefined) unavailable.push("host name");

  const userName = firstText(tryRead(() => userInfo().username), env["USER"], env["USERNAME"]);
  if (userName === undefined) unavailable.push("user name");

  return { home, hostName, userName, unavailable };
}

function tryRead<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

function firstText(...values: (string | undefined)[]): string | undefined {
  for (const value of values) {
    if (value !== undefined && value !== "") return value;
  }
  return undefined;
}

// The status line's shape, and every shape a panel request answers with, is the shared
// contract in `src/shared/protocol.ts`; the worker is the side that builds them.
export type { SetMemberResult, TeamAnswer, TeamList, TeamStatusIssue, TeamStatusLead, TeamStatusMember, WorkerStatus } from "../shared/protocol.ts";

/** The status before any check has run. */
export function checkingStatus(): WorkerStatus {
  // Derived from the bar's own renderer rather than a second copy of the sentence, so the
  // pending line and the finished one cannot drift apart. It says nothing about the team file
  // beyond "not looked at yet": a check that has not run has established nothing.
  return statusFrom({ state: "unchecked" }, [], []);
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? "" : "s"}`;
}

/**
 * The status bar's own rendering of the answer - its text, its tone, its tooltip. This is the
 * only place those three sentences are written, and the panel never reads them: the panel builds
 * its own line from the answer, the counted lines and the unavailable classes. What is shared
 * between the two surfaces is the facts (`team`, `problems`, `hostFactsUnavailable`, `checked`),
 * never the wording, because a sentence that names a place only one surface has cannot be shared.
 *
 * The digit in `text` is the problem count and nothing else, which is why a state that is not a
 * read team names itself instead: an ambiguous directory counts zero problems and must not read
 * as `Profiles: OK`, and a file nobody could read is a problem whoever pointed at it.
 */
export function statusFrom(answer: TeamAnswer, problems: readonly string[], hostFactsUnavailable: readonly string[]): WorkerStatus {
  const named = hostFactsUnavailable.length === 0 ? "" : ` (host facts unavailable: ${hostFactsUnavailable.join(", ")})`;
  const count = problems.length;
  const said = barSays(answer, count, named);
  // The D27 sentence is addressed to the bar, where a person is looking at a light and not at a
  // page. It is the bar's to write, and the panel's tests forbid it.
  const open = count === 0 ? "" : " Open the Agent Profiles panel in the right sidebar.";
  return {
    checked: answer.state !== "unchecked" && answer.state !== "checkFailed",
    team: answer,
    problems: [...problems],
    hostFactsUnavailable: [...hostFactsUnavailable],
    bar: {
      text: barTextFor(answer, problems),
      tone: statusTone(answer, problems),
      tooltip: `Agent Profiles: ${said}.${open} Team file: ${barOrigin(answer)}${barNames(answer)}`,
    },
  };
}

/**
 * The tooltip's clause about the check itself, chosen by the state and by nothing else.
 *
 * `barText` names the state where a digit would claim more than the answer did, and this is the same
 * rule one clause further along. `no problems` is a verdict about the owner's profiles rather than a
 * report of what the check did, so it sits under `team` alone, where a team the worker read with
 * nothing left to count against it is the only way to reach it. `none` and `ambiguous` used to reach
 * it through an empty problem list, which put `Profiles: no team file` and "nothing is wrong" in the
 * same tooltip, and `Profiles: choose a team file` above a tooltip that said so while the next
 * clause named the two files sitting unchosen. Each state says what its own answer established; the
 * sentences are chosen by the answer's state and nothing else, and `tests/worker.test.ts` holds it.
 */
function barSays(answer: TeamAnswer, count: number, named: string): string {
  switch (answer.state) {
    case "unchecked":
      return "no check has run yet";
    case "checkFailed":
      return `the check did not finish${named}`;
    case "none":
      return `the check ran, the search listed every directory it could, and it found no team file${named}`;
    case "ambiguous":
      return `the check ran and the search found more than one team file in one directory${named}`;
    case "unlistable":
    case "unreadable":
    case "invalid":
    case "refused":
      // One problem each, which is what each of the four is: the search, or the file it found.
      return `${plural(count, "problem")}${named}`;
    case "team": {
      if (count !== 0) return `${plural(count, "problem")}${named}`;
      // Nothing is counted, and entries the rules raised are still on the page under the line.
      // `no problems` above them is the same lie a green badge would be, so the clause reports
      // what the check did and leaves the entries their own number.
      const reported = reportedCount(answer);
      if (reported !== 0) return `the check ran and reported ${plural(reported, "entry")} it does not refuse${named}`;
      // The counted list being empty is what "refused nothing" states, and it is not a verdict on
      // the slots nobody could answer for: those entries are named as unverified, which is the
      // validator's own layer name, so the bar's short string and the card's sentence use one term.
      const held = heldCount(answer);
      if (held !== 0) return `the check ran and refused nothing; ${String(held)} ${held === 1 ? "entry is" : "entries are"} ${UNVERIFIED_WORD}, for a host that could not be asked${named}`;
      return `no problems${named}`;
    }
  }
}


/**
 * How the bar came to be reading this file, as a prefix to the `Team file:` clause.
 *
 * Empty for a search, for a file beside the plugin, and for a file a panel named. The bar's own
 * sentence already says a search ran, so repeating it there would be padding, and a hand-typed
 * path never reaches this clause at all: an aimed check answers its panel and does not repaint
 * the item, so the line only ever speaks for the unaided answer and the card on the screen that
 * was aimed says `the path you typed in the Team file box` instead. What is said here is the one
 * origin nobody reading the line could guess at or have set - a value the environment carried
 * into this process - and it is named without naming the variable, because on this surface that
 * variable is a fact about how the worker was started.
 */
function barOrigin(answer: TeamAnswer): string {
  if (!("origin" in answer)) return "";
  switch (answer.origin) {
    case "environment":
      return "the environment named it: ";
    case "argument":
    case "beside":
    case "panel":
    case "working directory":
      return "";
  }
}

/** The tooltip's `Team file:` clause: the state, in the bar's words, and never a verdict on it. */
function barNames(answer: TeamAnswer): string {
  switch (answer.state) {
    case "unchecked":
      return "not looked at yet";
    case "none":
      return "no team file was found";
    case "unlistable":
      return `a directory on the search, ${answer.dir}, could not be read`;
    case "unreadable":
      return `${answer.path}, which could not be read`;
    case "invalid":
      return `${answer.path}, which is not valid JSON`;
    case "refused":
      return `${answer.path}, which this version could not read as a team`;
    case "ambiguous":
      return `${answer.dir} holds ${plural(answer.names.length, "team file")}, and the plugin will not choose between them`;
    case "checkFailed":
      return "unknown, because the check did not finish";
    case "team":
      return answer.path;
  }
}

/** Everything the worker reaches outside its own process, injectable so a test sees all of it. */
export type WorkerDeps = {
  env: Env;
  cwd: string;
  /** The running file's own directory, for the `team.json` beside it: step 4 of the order. */
  selfDir: string;
  roots: PathRoots;
  readFs: ReadFs;
  writeFs: WriteFs;
  /** The bundled server bytes, read once and cached. */
  serverBytes(): Uint8Array;
  /** The shipped text of one skill folder, read once and cached per name. */
  skillBytes(name: string): Uint8Array;
  /** The built team CLI's bytes, read once and cached. */
  teamCliBytes(): Uint8Array;
  /** The `initialize` probe. */
  probe(path: string, env: Env): Promise<ProbeResult>;
  /** The host facts, gathered once per check. */
  hostFacts(env: Env): IdentityHostFacts;
  /**
   * Runs one host command for agent facts or bot installation; `runCliAsync` under a
   * per-command timeout when absent. Tests hand the fakes' runner here, so no
   * suite reaches this machine's `pi`, `agy` or `claude`.
   */
  runAgentCommand?: AsyncCommandRunner;
  /**
   * The source the new-team requests read their presets from.
   *
   * A preset is shipped code, so a surface never reaches `src/shared/presets.ts` itself: it asks
   * the provider it was handed, which is what lets a future host store replace the shipped list
   * without a second route to it. The shipped provider is the default, so a run that names none
   * still answers with what the plugin ships.
   */
  presets?: PresetProvider;
};

/**
 * The three knobs a team-file read needs, named once. Every read-side function takes exactly
 * these, and the name says so: a caller that has to be handed the whole `WorkerDeps` cannot
 * say which part of the world the answer actually depends on.
 */
export type WorkerTargetDeps = Pick<WorkerDeps, "env" | "cwd" | "selfDir" | "readFs">;

/** What one check found. */
export type CheckResult = {
  status: WorkerStatus;
  team: ReadableTeamFile | undefined;
  /** The stable copy's path, whether or not anything was written to it. */
  stablePath?: string;
  /** What installing the stable copy did, or `skipped: plugin check` under the guard. */
  install: { status: string; reason?: string };
};

/**
 * Why a write could not name a file, in the answer's own terms. Three states leave nothing to
 * write to and they are three different facts - nobody found one, the owner has two, and the
 * search could not look - and the owner's next step differs for each: name one, choose between
 * them, or fix the directory. One sentence for all three would leave them guessing.
 */
function refusalFor(answer: TeamAnswer): string {
  switch (answer.state) {
    case "none":
      return "no team file was found";
    case "ambiguous":
      return `${answer.dir} holds ${String(answer.names.length)} team files and the plugin will not choose between them`;
    case "unlistable":
      return `${answer.dir} could not be read while looking for the team file`;
    case "unchecked":
      return "the first check has not finished";
    case "checkFailed":
      return "the check did not finish";
    case "unreadable":
    case "invalid":
    case "refused":
      return answer.failure;
    case "team":
      return "the team file needs no repair";
  }
}
/**
 * What a request asked to have read: the path a person typed on the surface that asked, or
 * nothing, which means the search the worker can run without help.
 *
 * Blank text is no aim. A field the person cleared is them asking for the plugin's own search,
 * not a request to read a file whose name is spaces.
 */
export type ReadTarget = string | undefined;

/** The text a request carries in its box, trimmed. */
function typedText(input: TargetedRequest | undefined): string {
  return typeof input?.target?.path === "string" ? input.target.path.trim() : "";
}

/**
 * The file this request asks for, in the one way a box's text is read.
 *
 * A team name becomes the file it stands for in `src/shared/paths.ts` before anything else is
 * asked of it, so the checks a write makes about an absolute team file path are asked of the file
 * the person meant. A name with nothing usable in it aims at no file here: the write paths refuse
 * it in their own answer shapes, and a read with no usable aim falls back to the worker's search.
 */
function requestedTarget(deps: WorkerDeps, input: TargetedRequest | undefined): ReadTarget {
  const aim = typedTeamFile(deps.roots, typedText(input));
  return aim.kind === "file" ? aim.path : undefined;
}

/**
 * The team file this request is about, in the one resolution order the CLI and the MCP server
 * use as well. The worker no longer keeps a shorter version of the walk to itself: a private
 * two-step is how the surfaces the person looks at came to disagree with the ones that name a
 * file, and it left the panel pointing at a lever it could not pull.
 */
function targetFor(deps: WorkerTargetDeps, target: ReadTarget): TeamTarget {
  return resolveTeamTarget({
    argv: [],
    env: deps.env,
    besideDir: deps.selfDir,
    cwd: deps.cwd,
    readFs: deps.readFs,
    ...(target === undefined ? {} : { panelPath: target }),
    // The worker's surfaces have no file flag and no environment the person can set: Orca
    // forks the worker with a fixed allowlist that does not include `AGENT_PROFILES_TEAM`, so
    // naming that variable here would be an instruction that cannot be followed. What these
    // two surfaces can pull is the panel's Team file box, and the one directory they really
    // did search.
    advice:
      `no team file: type a team name or the path of a .team.json file into the Team file box in the ` +
      `Agent Profiles panel and press Open, or keep a ${TEAM_FILE_SUFFIX} file at or above ${deps.cwd}`,
  });
}

/** The team file the status line is about: the one this request named, else the searched one. */
export function resolveTeamFile(
  deps: WorkerTargetDeps,
  target?: ReadTarget,
): { path: string; origin: TeamTargetOrigin } | undefined {
  const resolved = targetFor(deps, target);
  return "path" in resolved ? { path: resolved.path, origin: resolved.origin } : undefined;
}

/**
 * What the check calls one shipped skill in a problem line.
 *
 * The folder name is the artifact's own, and the line is read by a person, so it names the skill
 * by the work it carries: an owner's agent edits a team with the editing guidance, and a lead
 * chooses and launches a member with the dispatch guidance. Only the skills installed here can be
 * the subject of one of these lines, so the team loop skill, which the bot install puts in the
 * lead bot's own folder, is not named by this function.
 */
function skillPhrase(name: string): string {
  if (name === DISPATCH_SKILL_NAME) return "the dispatch skill";
  return "the editing skill";
}

/**
 * Run the check: the team file's structure issues plus the stable copy's health.
 *
 * The guard is consulted once, here, and it stops both the write and the child process. A
 * refused install is a problem carrying the reason the refusal gave, because "someone
 * else's file is in the way" is exactly the answer the owner needs. So is an install whose bytes
 * could not be read back after the rename: it is reported by what the path gave back, never as a
 * success, and it stops the probe as well, because starting the file is not how an unverifiable
 * file gets checked.
 */
export async function runCheck(deps: WorkerDeps, target?: ReadTarget, agentFacts?: HostFactsAnswer): Promise<CheckResult> {
  const problems: string[] = [];
  const host = deps.hostFacts(deps.env);

  // The one answer about the team file, built once here and handed to both surfaces. Nothing
  // below re-derives a fact from it: the bar renders it through `statusFrom`, the panel switches
  // on `answer.state`, and the state's tag is what decides what either may say.
  const { answer, loaded: team } = readTeamAnswer(deps, target, agentFacts);
  if (answer.state === "team" && team !== undefined) {
    for (const issue of gateIssues(team.validation, "save")) {
      problems.push(`${issue.path}: ${issue.message}`);
    }
  }
  for (const line of readFailureLines(answer)) problems.push(line);
  if (underPluginCheck(deps.env)) {
    return { status: statusFrom(answer, problems, host.unavailable), team, install: { status: "skipped: plugin check" } };
  }

  let stablePath: string;
  try {
    stablePath = resolveStableServerPath(deps.roots);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    problems.push(`the stable copy could not be located: ${reason}`);
    return { status: statusFrom(answer, problems, host.unavailable), team, install: { status: "failed", reason } };
  }

  try {
    const install = installStableCopy({ server: deps.serverBytes(), ownership: PLUGIN_OWNERSHIP, path: stablePath, fs: deps.writeFs });
    // Three endings stop here, and none of them is a server this check may go on to start: the
    // probe below spawns `node` on this very path. A `refused` copy wrote nothing because the file
    // there carries a header that is not this plugin's. A `blocked` copy wrote nothing because the
    // filesystem would not say what stands at the path, so whose file it is was never established.
    // An `unverified` copy is one whose bytes this run cannot confirm. Each line carries the cause
    // it actually has, and none borrows another's words.
    //
    // What the line says about the server is what this check knows, which is only what it did: it
    // started nothing and verified nothing. A server started before this check, by the host or by
    // any other process, may well be running on that path, and no branch here knows or controls it.
    if (install.status === "refused" || install.status === "unverified" || install.status === "blocked") {
      const cause =
        install.status === "refused"
          ? "an ownership conflict at that path bars this plugin's copy"
          : install.status === "blocked"
            ? "the plugin cannot say whose file stands at that path"
            : "this run could not confirm the bytes at that path";
      const claim = install.status === "unverified" ? "did not start or verify" : "did not start";
      problems.push(`${stablePath}: ${install.reason ?? "the stable copy could not be installed"}; this check ${claim} the stable MCP server, because ${cause}`);
      return { status: statusFrom(answer, problems, host.unavailable), team, stablePath, install: { status: install.status, reason: install.reason } };
    }

    // The shipped skills are the other half of this install and the reason the CLI is worth
    // building: the editing guidance is what an owner's agent session reads to learn the command
    // exists, and the dispatch guidance is what a lead follows to choose a member and launch it.
    // Each goes to the shared skills root in its own folder, where a `SKILL.md` this plugin did not
    // write is refused rather than replaced, and the dispatch skill goes again to claude's own
    // skills root, the only folder a lead running on claude loads a skill from. The team loop skill
    // is not installed here at all: its reader is the lead bot, and the bot install writes it into
    // that bot's own folder, where Orca loads a bot's skills from. Each file is installed on its
    // own, so one copy's refusal never holds back another, and each failure is named as that
    // skill's, so a missing artifact is never read as a failure of the stable copy above it.
    for (const name of HOME_SKILL_NAMES) {
      try {
        const skill = installSkillSet({ name, skill: deps.skillBytes(name), ownership: PLUGIN_OWNERSHIP, roots: deps.roots, fs: deps.writeFs });
        for (const problem of skill.problems) problems.push(problem);
      } catch (error) {
        problems.push(`${skillPhrase(name)} could not be installed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    try {
      // The command the guidance names is the other half of the same install: a skill that tells
      // an agent to run a path nothing wrote is an instruction nobody can follow.
      const cli = installTeamCli({ teamCli: deps.teamCliBytes(), ownership: PLUGIN_OWNERSHIP, roots: deps.roots, fs: deps.writeFs });
      if (cli.status === "refused" || cli.status === "unverified" || cli.status === "blocked") problems.push(`${cli.path}: ${cli.reason ?? "the team CLI could not be installed"}`);
    } catch (error) {
      problems.push(`the team CLI could not be installed: ${error instanceof Error ? error.message : String(error)}`);
    }
    // The path is opened a second time here, after any read-back above. What this proves is that a
    // file answered at this moment, not that the bytes about to be executed are the bytes that were
    // read, and the folder names above the path can be repointed between the two moments as well.
    // Both are accepted limits rather than conditions to chase; D75 keeps them in the record.
    const probe = await deps.probe(stablePath, deps.env);
    if (!probe.ok) problems.push(`${stablePath}: ${probe.reason}`);
    return { status: statusFrom(answer, problems, host.unavailable), team, stablePath, install: { status: install.status, reason: install.reason } };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    problems.push(`${stablePath}: the stable copy could not be installed: ${reason}`);
    return { status: statusFrom(answer, problems, host.unavailable), team, stablePath, install: { status: "failed", reason } };
  }
}


/**
 * Resolve the team file and read it: the one answer every surface speaks from.
 *
 * This is the only place that decides which file is current (D15) and the only place that turns a
 * resolution into a state, so no surface composes a state of its own. Every route - the path a
 * person typed, the environment variable, the file beside the running one, and the nearest one
 * above the cwd - produces the same states from the same evidence, because provenance is a fact
 * about how the plugin got there and not about the file: it decides no count and no claim. It is
 * carried on the answer all the same, because a surface that cannot say how it reached a file
 * can only imply it, and implying is where the bar came to describe a hand-named file as the
 * fruit of a search. `loadTeamFile` says which of its three failures occurred, and that tag
 * becomes the state's tag, so "the bytes are not JSON" and "the shape rules refused" can never
 * again be drawn as each other, or as a file nobody found.
 */
export function readTeamAnswer(deps: WorkerTargetDeps, target?: ReadTarget, host?: HostFactsAnswer): { answer: TeamAnswer; loaded: ReadableTeamFile | undefined } {
  const resolved = targetFor(deps, target);
  if ("path" in resolved) return readOne(resolved.path, resolved.origin, deps, host);
  if ("unlistable" in resolved) return { answer: { state: "unlistable", dir: resolved.unlistable.dir }, loaded: undefined };
  // Two or more candidates is its own state, and the worst error here is picking one: a plugin
  // that installed the team whose name sorted first would be acting on a choice nobody made.
  if ("ambiguity" in resolved) return { answer: { state: "ambiguous", dir: resolved.ambiguity.dir, names: [...resolved.ambiguity.names] }, loaded: undefined };
  // Nothing resolved. Only the search can end this way - a path a person typed is a path, and
  // a path that is not there is `unreadable` and names itself - which is what keeps the bar's
  // "the search listed every directory it could" sentence the exclusive property of a search
  // that actually ran. `searchedFrom` is the directory it ran up from, so the advice can name
  // the one place it looked instead of a directory nobody chose.
  if ("notFound" in resolved) return { answer: { state: "none", searchedFrom: resolved.notFound.searchedDir }, loaded: undefined };
  // Unreachable, and deliberately not turned into a file state. This resolver answers `error`
  // only for a file flag given no path, and the worker passes no argv and never a blank path,
  // so a resolution that gets here is a bug in this plugin rather than a fact about the
  // owner's disk. Inventing a state for it would let a broken resolver wear a real one, so the
  // throw goes on to become `checkFailed`, which is what a check that did not finish is.
  throw new Error(resolved.error);
}

function readOne(path: string, origin: TeamTargetOrigin, deps: Pick<WorkerDeps, "readFs">, host?: HostFactsAnswer): { answer: TeamAnswer; loaded: ReadableTeamFile | undefined } {
  const loaded = loadTeamFile(path, deps.readFs, host);
  if (loaded.ok) return { answer: teamAnswerOf(loaded, origin), loaded };
  if (loaded.kind === "unreadable") {
    // The cause travels with the answer because the answer is what every surface renders: a
    // surface that had to go and ask the disk again would be settling the question itself.
    return {
      answer: {
        state: "unreadable",
        path: loaded.path,
        origin,
        failure: loaded.failure,
        ...(loaded.cause === undefined ? {} : { cause: loaded.cause }),
      },
      loaded: undefined,
    };
  }
  return {
    answer: {
      state: loaded.kind,
      path: loaded.path,
      origin,
      failure: loaded.failure,
      // The lines are carried, not paraphrased: the count on the bar, the list on the panel and the
      // viewer's own count have to be the same entries the validator raised.
      ...(loaded.kind === "refused" && loaded.issues !== undefined ? { issues: loaded.issues } : {}),
    },
    loaded: undefined,
  };
}


/**
 * The one line a failed read contributes: the path, then what was found, once each.
 *
 * `loadTeamFile` writes its sentences with the path inside them (`<path> is not valid JSON: ...`)
 * because the CLI and the MCP server print those sentences alone, and the CLI's tests pin that
 * shape. Prefixing the path again drew it twice, with the decoder's words trailing behind a second
 * copy of it.
 */
function failureLine(path: string, failure: string): string {
  return failure.includes(path) ? failure : `${path}: ${failure}`;
}

/**
 * The lines a team-file state contributes to the count - and to the panel's problem list, which
 * renders exactly these, so the bar's number and the panel's lines are the same lines.
 *
 * A file the plugin resolved and could not read is one problem whoever pointed at it: whether the
 * owner named it changes nothing about whether the plugin read it, which is why the old
 * named/unnamed split, the one that showed `Profiles: OK` over a file the tooltip admitted it
 * could not read, is gone. An ambiguous directory contributes nothing, because nothing is known
 * wrong with either candidate; what it forbids is the success tone, not the count. A directory the
 * search could not list contributes one, because "nothing is wrong" is not claimable about a
 * search that could not look.
 */
export function readFailureLines(answer: TeamAnswer): string[] {
  switch (answer.state) {
    case "unreadable":
      // A read that never established what is at the path has not earned a line: what it found is
      // unknown, and an unknown is not a defect to count. Every answer this plugin produces
      // carries a cause, because `loadTeamFile` asks the filesystem before it reports one.
      if (answer.cause === undefined) return [];
      return [failureLine(answer.path, answer.failure)];
    case "invalid":
      return [failureLine(answer.path, answer.failure)];
    case "refused":
      // The rules raised every one of these over the same bytes, and a person with three things
      // wrong sees three: the bar's digit, the panel's list and the viewer's count are the entries
      // the validator produced, not the first of them.
      return answer.issues?.map((issue) => `${issue.path}: ${issue.message}`) ?? [failureLine(answer.path, answer.failure)];
    case "unlistable":
      return [`could not read ${answer.dir} while looking for the team file`];
    case "unchecked":
    case "none":
    case "ambiguous":
    case "checkFailed":
    case "team":
      return [];
  }
}

/**
 * The team as one panel draws it: the resolved file's fields, its members, and the validator's
 * whole answer with the layer of every entry. Any other state comes back as itself.
 *
 * The panel gets the entries themselves, addressed by the dotted paths the validator uses, rather
 * than a panel-shaped summary, so the badges and the problem list cannot invent rules the
 * validator does not have. The counted lines are deliberately not duplicated onto this answer:
 * they are `WorkerStatus.problems`, which the bar counts and the panel lists, and a second copy
 * here would be a second place for the two surfaces to disagree.
 */
export function teamAnswer(deps: WorkerTargetDeps, target?: ReadTarget, host?: HostFactsAnswer): TeamAnswer {
  return readTeamAnswer(deps, target, host).answer;
}

/**
 * The answer for a typed name that holds nothing a file can be named from: a refusal, because no
 * file stands for it. The path it names is the folder a named team lives in, which is where such a
 * file would have to stand, and nothing is read or written on the way to it.
 */
function namelessTeamAnswer(deps: WorkerDeps): TeamAnswer {
  return {
    state: "refused",
    path: teamsDir(deps.roots),
    origin: "panel",
    failure: emptyNameRefusal(deps.roots),
  };
}

function teamAnswerOf(loaded: ReadableTeamFile, origin: TeamTargetOrigin): TeamAnswer {
  const team = loaded.team;
  const validation = loaded.validation;
  return {
    state: "team",
    path: loaded.path,
    origin,
    team: team.team.name,
    ...(team.team.description === undefined ? {} : { description: team.team.description }),
    // A team made from the shipped preset names its lead nothing, so the label falls back to the
    // role; the profile below still carries the file's silence field by field.
    lead: team.lead.name ?? LEAD_NAME_FALLBACK,
    leadProfile: {
      ...(team.lead.name === undefined ? {} : { name: team.lead.name }),
      ...(team.lead.bot === undefined ? {} : { bot: team.lead.bot }),
      ...(team.lead.agent === undefined ? {} : { agent: team.lead.agent }),
      // The file's silence travels as silence. Its default belongs to the schema and the surface
      // that reads it; rewriting it here would put a fact about the owner's machine in the
      // worker's mouth, which is how a field nobody installs came to be drawn as "not installed".
      ...(team.lead.dispatchSkill === undefined ? {} : { dispatchSkill: team.lead.dispatchSkill }),
      ...(team.lead.defaults?.projectMode === undefined ? {} : { projectMode: team.lead.defaults.projectMode }),
    },
    members: team.members.map((member) => ({
      name: member.name,
      // `enabled` is settled here because the roster shows a boolean for every member. `selection`
      // is not: the file's silence is the fact the panel has to print, and a token filled in here
      // would be a choice the author never made arriving as one they did (D64).
      enabled: member.enabled ?? MEMBER_ENABLED_DEFAULT,
      ...(member.selection === undefined ? {} : { selection: member.selection }),
      whenToUse: member.whenToUse ?? "",
      notFor: member.notFor ?? "",
      writes: member.writes === true,
    })),
    issues: [
      ...validation.issues.map((issue) => ({ path: issue.path, message: issue.message, layer: issue.layer })),
      ...validation.unverified.map((entry) => ({ path: entry.path, message: entry.message, layer: "unverified" as const })),
    ],
  };
}

/**
 * The team file as a document for the editor: the owner's own bytes, or the reason there are none.
 *
 * The status answer decides the shape question, and nothing here re-reads the file to form a
 * second opinion about it. The byte question is asked here because only the bytes can answer
 * it: text decoded from bytes that are not valid UTF-8 carries replacement characters the
 * owner never wrote, and handing it out would let the next save write them back over the
 * file. Where the bytes are text, the same path is read for its text and hashed with
 * `fileHash`, the digest the save path compares a save against, so the editor's buffer and
 * the save's stale check speak of one set of bytes. Where the status answer names anything
 * other than a team, that refusal travels with the answer unchanged, which is what keeps the
 * two requests from ever giving two readings of one file.
 *
 * Nothing here writes, so the panel can open a file under `plugin check` too (D29).
 */
export function teamDocument(deps: Pick<WorkerDeps, "readFs" | "writeFs">, team: TeamAnswer, host?: HostFactsAnswer): TeamDocumentAnswer {
  if (team.state !== "team") return { state: "unavailable", reason: documentRefusal(team), team };
  const bytes = deps.writeFs.read(team.path);
  if (bytes !== undefined && !isUtf8Text(bytes)) {
    return { state: "unavailable", reason: `${team.path} holds bytes that are not valid UTF-8, so no text of it is the file a save would write back`, team };
  }
  const loaded = loadTeamFile(team.path, deps.readFs, host);
  if (!loaded.ok) return { state: "unavailable", reason: loaded.failure, team };
  return { state: "document", path: loaded.path, text: loaded.text, hash: fileHash(loaded.text) };
}

/**
 * The command that binds the lead's bot to the team file a screen is showing.
 *
 * Three questions, in the order the owner would ask them: is the file on this screen a team file
 * the plugin read from disk, does the stable path hold the server this plugin installed, and will
 * a shell hand `orca-ide` the arguments the line reads. Any "no" answers with its reason and no
 * command at all, because a pasted half-line is worse than none: a command naming a file the
 * owner never chose starts their lead on the wrong team, and one naming a file nobody installed
 * registers a tool that dies on the first dispatch.
 *
 * Nothing here writes, so the request is answered under `plugin check` as well (D29). The guard
 * stops the install that puts the server at the stable path; this request only reads what such an
 * install left there, asking that install's own ownership question of it, and it runs nothing of
 * what it hands over.
 */
export function bindCommand(deps: WorkerDeps, team: TeamAnswer): BindCommandAnswer {
  if (team.state !== "team") {
    return { state: "noTeamFile", reason: `there is no saved team file to bind: ${refusalFor(team)}` };
  }
  // The path the check's own install writes to. The tripwire that refuses a live host folder is
  // asked there, before any byte is put down, so the path named here is one such a run made.
  const serverPath = stableCopyPath(deps.roots);
  const bytes = deps.readFs.read(serverPath);
  if (bytes === undefined) {
    return {
      state: "noServer",
      serverPath,
      reason: `no MCP server this plugin installed stands at ${serverPath}, so a bot tool would have nothing to start. Open the Agent Profiles panel and press Refresh to install it.`,
    };
  }
  // The same question the install asks before it may replace this path, asked the same way, so a
  // line is never handed over for a file the plugin's own refresh refuses to write.
  const owned = judgeOwnership(bytes, PLUGIN_OWNERSHIP);
  if (owned.kind !== "ours") {
    const found = owned.kind === "unowned"
      ? "carries no ownership header"
      : `carries an ownership header naming plugin "${owned.owner.plugin}"`;
    return {
      state: "noServer",
      serverPath,
      reason: `${serverPath} holds a file that ${found}, so it is not a server this plugin installed and a bot tool would be pointed at somebody else's program.`,
    };
  }
  const bot = team.leadProfile.bot;
  // A team made from the shipped preset names no bot, so there is no bot to register a tool on.
  // The answer is the reason with no command at all, the same rule every other "no" here follows.
  if (bot === undefined || bot.trim() === "") {
    return {
      state: "refused",
      reason: "the saved team file names no lead bot, so there is no bot to register the tool on. Choose the bot the lead runs as on the panel's Team tab, then press Install to bot, which saves the file and registers the tool.",
    };
  }
  try {
    const lines = botToolLines({ serverPath, teamFile: team.path, toolName: PLUGIN_OWNERSHIP.plugin, bot });
    return {
      state: "ready",
      path: team.path,
      bot,
      serverPath,
      addCommand: lines.addCommand,
      removeCommand: lines.removeCommand,
    };
  } catch (error) {
    // `botToolCommand` refuses a path a shell could act on, and its own words are the answer: the
    // owner has to know which path to change, and a refusal written here would be a second,
    // vaguer sentence about the same fact.
    return { state: "refused", reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Whether `bytes` are the UTF-8 encoding of some text, asked strictly: a decoder that repairs
 * what it cannot read returns replacement characters, which are text the owner never wrote.
 */
function isUtf8Text(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * Why a team answer that is not a team cannot be opened as a document, in that state's own terms.
 * The three states that reached the file quote what the read established; the others say what the
 * search could not settle. No state borrows another's sentence, because each is a different fact
 * about the owner's disk and a different next step for the person reading it.
 */
function documentRefusal(answer: Exclude<TeamAnswer, { state: "team" }>): string {
  switch (answer.state) {
    case "unchecked":
      return "no team file is open, because the first check has not answered yet";
    case "none":
      return `the search found no team file at or above ${answer.searchedFrom}`;
    case "unlistable":
      return `the search could not read ${answer.dir}, so no team file was chosen`;
    case "unreadable":
    case "invalid":
    case "refused":
      return answer.failure;
    case "ambiguous":
      return `${answer.dir} holds more than one team file (${answer.names.join(", ")}), and none is chosen`;
    case "checkFailed":
      return `the check did not finish: ${answer.failure}`;
  }
}

/** Sorted, de-duplicated paths, so a named file listed once does not appear twice. */
function sortedPaths(paths: readonly string[]): string[] {
  return [...new Set(paths)].sort((left, right) => left.localeCompare(right));
}

/**
 * Why the path a person aimed at is not a team file among those listed, or `undefined` when it is
 * one.
 *
 * The filesystem's own answer comes first: a directory, a barred file and an absent path are three
 * different facts and the person's next step differs for each. The naming rule is asked last, so a
 * mistyped name is reported as the path that is not there rather than as a complaint about a name
 * nobody meant to get wrong.
 *
 * Only what the filesystem itself says counts here. An fs that will not say gets no cause and the
 * listing is left with the naming rule alone, because guessing a cause from `exists` is how a
 * screen came to state a fact about the owner's disk that nothing had checked.
 */
function aimedRefusal(path: string, fs: ReadFs): AimedPathRefusal | undefined {
  const said = fs.cause?.(path);
  if (said !== undefined && isReadCause(said)) return said;
  return isTeamFileName(path) ? undefined : "not a team file name";
}

/**
 * The team files the plugin knows of, and the one its surfaces show.
 *
 * The list is the directory the one resolution rule reached (D15), filtered the way
 * `listTeamFiles` filters it. It is a listing and not a switcher: a panel that could point
 * the worker at any path would read files no surface had chosen, and would show problems
 * the status line is not counting.
 */
export function teamList(deps: WorkerTargetDeps, target?: ReadTarget): TeamList {
  const resolved = targetFor(deps, target);
  if ("path" in resolved) {
    const dir = dirname(resolved.path);
    // The list is the directory's own team files, filtered the way every surface filters them.
    // What a person typed is not put in front of that list whatever it points at: a mistype, a
    // directory and a file whose name ends the wrong way all used to arrive as selectable team
    // files, and the aimed path is reported by `aimed` instead, with what was measured about it.
    const files = listTeamFiles(dir, deps.readFs).map((name) => join(dir, name));
    const refusal = aimedRefusal(resolved.path, deps.readFs);
    // A path that is not a readable file at all refuses the listing with it: what the directory
    // above holds is not an answer about the path somebody named, and drawing those files beside
    // it reads as though the aim itself had been read.
    if (refusal !== undefined && refusal !== "not a team file name") {
      return { current: resolved.path, dir, files: [], origin: resolved.origin, aimed: { path: resolved.path, listed: false, reason: refusal } };
    }
    // A readable file whose name is not a team file's name is still a file in this directory, so
    // the directory's own team files stay listed and the card says why the aimed one is not among
    // them.
    return {
      current: resolved.path,
      dir,
      files: sortedPaths(refusal === undefined ? [...files, resolved.path] : files),
      origin: resolved.origin,
      aimed: { path: resolved.path, listed: refusal === undefined, ...(refusal === undefined ? {} : { reason: refusal }) },
    };
  }
  if ("unlistable" in resolved) return { dir: resolved.unlistable.dir, files: [], unreadableDir: resolved.unlistable.dir };
  if ("ambiguity" in resolved) return { dir: resolved.ambiguity.dir, files: resolved.ambiguity.names.map((name) => join(resolved.ambiguity.dir, name)) };
  // Nothing resolved, so there is nothing to list and one thing to say: which directory the
  // search walked up from. Without it the card can only point at "the plugin's own resolution",
  // which names no directory and so tells a person nowhere to put a file.
  if ("notFound" in resolved) return { files: [], searchedFrom: resolved.notFound.searchedDir };
  // See `readTeamAnswer`: a resolution this surface cannot produce is a bug, not a listing.
  throw new Error(resolved.error);
}

function defaultTeamList(deps: Pick<WorkerDeps, "roots" | "readFs">): TeamList {
  const dir = teamsDir(deps.roots);
  const entries = deps.readFs.list(dir);
  if (entries === undefined) {
    return deps.readFs.cause?.(dir) === "no file at this path"
      ? { dir, files: [] }
      : { dir, files: [], unreadableDir: dir };
  }
  const files = entries
    .filter(isTeamFileName)
    .filter((name) => deps.readFs.cause?.(join(dir, name)) !== "a directory")
    .sort()
    .map((name) => join(dir, name));
  return { dir, files };
}

/** The routes on which a person, rather than the plugin, named the file. */
const NAMED_ORIGINS: readonly TeamTargetOrigin[] = ["argument", "panel", "environment"];

/**
 * The three refusals a write may answer with, each built over the aim the request carried.
 *
 * The team that travels with a refusal is drawn on the same screen as the refusal, so it is the
 * answer for the file that screen is showing and not for whatever the worker's own search reaches.
 * Which of the three a caller takes depends on what the worker knows about the disk:
 *
 * - `refused` is a refusal about a file the plugin left alone. Every such refusal returns before a
 *   byte is asked for, so the worker may say so, and it should: whoever read the refusal has just
 *   been told their team file is unusable, and whether anything was done to it is their next
 *   question. Only the worker can answer it, so the sentence is the worker's and not a screen's
 *   reassurance.
 * - `noFile` is a refusal that resolved to no file at all, which has no file to say anything about.
 * - `unconfirmed` is a refusal about a write that may or may not have reached the disk. It promises
 *   nothing about what stands at the path, because a failed write may have left bytes there.
 */
function writeRefusals(deps: WorkerDeps, target: ReadTarget, host?: HostFactsAnswer): {
  refused: (reason: string) => SetMemberResult;
  noFile: (reason: string) => SetMemberResult;
  unconfirmed: (reason: string) => SetMemberResult;
} {
  const team = (): TeamAnswer => teamAnswer(deps, target, host);
  return {
    refused: (reason: string) => ({ status: "refused", reason: `${reason}. ${FILE_LEFT_AS_IT_IS}`, team: team() }),
    noFile: (reason: string) => ({ status: "refused", reason, team: team() }),
    unconfirmed: (reason: string) => ({ status: "refused", reason, team: team() }),
  };
}

/** What both write paths say when the file moved under the screen that had read it. */
function staleSave(path: string): string {
  return `${path} changed after this screen read it, so the change was not written; reload the file and make the change again`;
}

/** What both write paths say when the save gate refuses a document, in the validator's own paths. */
function invalidSave(path: string, issues: readonly ValidationIssue[]): string {
  return `${path} would not be a valid team: ${issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`;
}

/**
 * The file a write is aimed at, with its bytes, or the reason it is refused before a byte is asked.
 *
 * The editor's save is asked four questions about one file here, before a byte is written: which
 * file the request is about, whether a person may have that name written to, whether the aim of the
 * request and the file the plugin resolved are one file, and whether the file can be read and
 * parsed at all.
 */
function writeTarget(deps: WorkerDeps, target: ReadTarget, host?: HostFactsAnswer): { ok: true; loaded: ReadableTeamFile } | { ok: false; namesFile: boolean; reason: string } {
  const located = resolveTeamFile(deps, target);
  if (located === undefined) return { ok: false, namesFile: false, reason: refusalFor(teamAnswer(deps, target)) };
  // A path a person named is written to only if its name is a team file's name, the rule the
  // owner-side team CLI applies to `--file` as well. Reading such a path stays allowed: a person
  // who typed it is entitled to see what is in it, and refusing to look would hide it. Writing to
  // a name no team tool will open would leave them holding a file nothing can check, so the
  // refusal names the rule that refused it rather than just refusing. The plugin's own two routes
  // - the file beside the running file, and the `*.team.json` the search reaches - are exempt:
  // one is the plugin's own name for its own file and the other is filtered by this rule already.
  if (NAMED_ORIGINS.includes(located.origin) && !isTeamFileName(located.path)) {
    return { ok: false, namesFile: true, reason: `${located.path} is not a team file name: a change is written only to a file whose name ends in ${TEAM_FILE_SUFFIX}` };
  }
  // The lever and the document have to describe one file. A request that named a path is answered
  // against that path by every other surface, so a write that landed anywhere else would be
  // editing a file the person on screen is not looking at, and the refusal is the only thing
  // standing between the two.
  if (target !== undefined && resolve(deps.cwd, target) !== located.path) {
    return { ok: false, namesFile: true, reason: `the change named ${target}, which is not the file the plugin reads (${located.path})` };
  }
  const loaded = loadTeamFile(located.path, deps.readFs, host);
  if (!loaded.ok) {
    // A path `stat` answered nothing about has no file to leave alone, so that refusal is the plain
    // one; every other failure is about bytes that are there and were not touched.
    return { ok: false, namesFile: loaded.cause !== "no file at this path", reason: loaded.failure };
  }
  return { ok: true, loaded };
}

/**
 * Put the editor's document on disk: what its Confirm press asks for, before any install is asked.
 *
 * Four things make the write safe, and each is asked before a byte is written. The request carries
 * the hash of the bytes the screen read, and the file standing at the path has to answer to it, so
 * a document built from text somebody else has since replaced is refused rather than won. The
 * whole document is judged at the save gate, so a team the validator refuses never reaches the
 * disk, and the refusal names the validator's own path for every entry, which is all the owner has
 * to find the field. The document goes to disk as it was handed over, keys no screen shows a field
 * for included, because the file is the owner's and not the editor's. And the bytes are confirmed
 * by being read back, which is what earns `ok` from `saveTeam`.
 *
 * Whether the answer is `saved` or `unchanged` comes from the bytes rather than from the save,
 * because `saveTeam` answers `ok` for a write and for a file that already held those bytes alike:
 * the file's own hash is compared with the hash the request carried, and the document's bytes with
 * the file's. Those two answers are also the only two moments a panel is told to re-read the file.
 * A refusal writes nothing and tells no panel anything. The one refusal that may not speak about
 * the file is a save that could not be confirmed: its bytes may have arrived, or may not have, and
 * only the disk knows which.
 */
export function saveDocument(deps: WorkerDeps, input: SaveDocumentInput | undefined, host?: HostFactsAnswer): SetMemberResult {
  const aim = typedTeamFile(deps.roots, typedText(input));
  const target = aim.kind === "file" ? aim.path : undefined;
  const { refused, noFile, unconfirmed } = writeRefusals(deps, target, host);
  if (aim.kind === "empty") return noFile(emptyNameRefusal(deps.roots));
  // The hash is the whole safety of the write, so a request missing either half of what it asks
  // for is refused outright rather than answered with a weaker save: an absent hash is not "the
  // file holds nothing", and an absent document is not an empty team.
  if (input === undefined || input.doc === undefined || input.doc === null) {
    return noFile("the request carries no team document to save");
  }
  if (typeof input.baseHash !== "string" || input.baseHash === "") {
    return noFile("the request carries no baseHash, so the file has nothing to be compared against before it is written");
  }
  // Under `orca-ide plugin check` the worker writes nothing at all (D29), and the answer is the
  // same whatever the file holds, so the guard is asked before the disk is. This is the only guard
  // a team-file write gets, because `saveTeam` carries none: a check that saved the editor's
  // document would be changing the machine it was only asked to look at.
  if (underPluginCheck(deps.env)) return refused("a plugin check writes no files");
  const aimed = writeTarget(deps, target, host);
  if (!aimed.ok) return aimed.namesFile ? refused(aimed.reason) : noFile(aimed.reason);
  const { loaded } = aimed;
  // The document is judged on its own before the file is asked anything, so a screen holding a
  // team the rules refuse is told what is wrong with it rather than that its hash went stale.
  const issues = saveGateIssues(input.doc, host);
  if (issues.length > 0) return refused(invalidSave(loaded.path, issues));
  const standing = fileHash(loaded.text);
  if (standing !== input.baseHash) return refused(staleSave(loaded.path));
  // The bytes this save would put down, rendered the only way the save path renders them. When the
  // document renders to the bytes already standing at the path, the file holds what the editor is
  // showing and there is nothing to write: that is `unchanged`, and it is decided here because a
  // save that was never needed must leave no temp file and no rename beside the target.
  if (fileHash(teamFileText(input.doc)) === standing) return { status: "unchanged", team: teamAnswer(deps, target, host) };
  const saved = saveTeam(loaded.path, input.baseHash, input.doc, deps.writeFs, host);
  if (saved.ok) return { status: "saved", team: teamAnswer(deps, target, host) };
  if (saved.reason === "stale") return refused(staleSave(loaded.path));
  if (saved.reason === "invalid") return refused(invalidSave(loaded.path, saved.issues));
  // A save that could not be confirmed says nothing about what the disk holds now: the bytes may
  // never have arrived, or arrived and come back different. So this refusal carries the save's own
  // words and no promise that the file still stands as the person left it.
  return unconfirmed(`the document could not be confirmed as saved to ${loaded.path}: ${saved.message}`);
}

/**
 * The preset source this run reaches.
 *
 * Presets ship as code, and `src/shared/preset-provider.ts` is the only route to them, so the
 * worker asks a provider rather than reading a list: a run that was handed none gets the shipped
 * one, and a run that was handed another source answers from that source.
 */
function presetSource(deps: WorkerDeps): PresetProvider {
  return deps.presets ?? codePresetProvider();
}
/** The id a new-team request names, or the empty string when it names none. */
function requestedPresetId(input: { presetId?: unknown } | undefined): string {
  return typeof input?.presetId === "string" ? input.presetId.trim() : "";
}
/** The three fields a preset picker has to draw, read off the preset the provider handed over. */
function presetOffer(preset: Preset): { id: string; name: string; description: string } {
  return { id: preset.id, name: preset.name, description: preset.team.team.description ?? "" };
}
/**
 * What stands where a create is aimed, in the filesystem's own words, or `undefined` when the name
 * is free.
 *
 * A create is asked of a path that holds nothing, and three different things can be standing there
 * instead - a file whose bytes are barred, a directory, something that is neither - each a fact the
 * person can act on and each its own sentence. Only the filesystem's own answer counts: an fs that
 * will not say is answered by letting the write path ask its own questions of the path.
 */
function standingAt(path: string, fs: ReadFs): ReadCause | undefined {
  const said = fs.cause?.(path);
  if (said === undefined || !isReadCause(said) || said === "no file at this path") return undefined;
  return said;
}
/**
 * Show the "New team" screen what it can offer: every preset the plugin ships, and for the one the
 * request names, the document a create would put down.
 *
 * A preview is a read and nothing else. It asks the writer for no bytes and posts nothing to a
 * panel, because a person who asked to look at a team has not asked to start one. The document is
 * `copyPreset`'s copy rather than the shipped preset, so what a screen edits is never the data the
 * plugin ships. The presets arrive here rather than on the screen because the preset data is worker
 * code and a screen's bundle is held to the plugin's own byte budget: this request and
 * `CREATE_TEAM_REQUEST` are the only place a shipped preset reaches a surface.
 */
export async function newTeamPreview(deps: WorkerDeps, input: NewTeamPreviewInput | undefined): Promise<NewTeamPreview> {
  const source = presetSource(deps);
  const listed = await listPresets(source);
  if (!listed.ok) return { presets: [], refusal: listed.refusal };
  const presets = listed.presets.map(presetOffer);
  // An empty box is nobody's preset, so it is the listing alone - the same reading a cleared Team
  // file box gets from `requestedTarget`.
  const presetId = requestedPresetId(input);
  if (presetId === "") return { presets };
  const picked = await selectPreset(source, presetId);
  // An id the source has no answer for carries the sentence and no document: a screen offered a
  // team beside that refusal would offer to create a roster nobody chose.
  if (!picked.ok) return { presets, refusal: picked.refusal };
  return { presets, team: copyPreset(picked.preset) };
}
/**
 * Put a copy of a shipped preset at the file the request names: the screen's Create button, and the
 * one place a preset becomes a file of the owner's.
 *
 * The request names that file one of two ways. A team name becomes the file it stands for under the
 * home directory's teams folder - the folder and the `.team.json` ending are the plugin's part of
 * the job - and the trimmed name the person typed goes into `team.name`, because that name is what
 * they will call the team by. A path is the file it spells and keeps the name the preset carries,
 * because nothing in a path of that shape asks for a name of its own.
 *
 * It creates and never replaces. `saveTeam` is asked with a `null` base hash, which is the hash only
 * an absent path answers to, so whatever stands at the name - a team someone wrote, a file of any
 * other kind, a folder - is left standing. Every question is asked before a byte is. The plugin-check
 * guard comes first, because `saveTeam` carries none and a create that reached the disk during a
 * check would be changing the machine the check only asked to look at (D29). Then the aim: a path
 * has to be absolute and end in the team file suffix, because a team created under a name no team
 * tool will ever open is a team the owner is left holding, and a path the worker would have to guess
 * a directory for is a write into wherever the worker happens to be standing. Then what stands there.
 *
 * The answer is the new file re-read from disk, the same reading every other surface takes, so a
 * create that put no team down is never reported as a roster. The one refusal that may not speak
 * about the file is a write that failed or could not be confirmed: those bytes may have arrived, or
 * arrived and come back different, so that answer says the create went unconfirmed and promises
 * nothing about the path.
 */
export async function createTeamFromPreset(deps: WorkerDeps, input: CreateTeamInput | undefined, host?: HostFactsAnswer): Promise<SetMemberResult> {
  const aim = typedTeamFile(deps.roots, typedText(input));
  const target = aim.kind === "file" ? aim.path : undefined;
  const typedName = aim.kind === "file" ? aim.name : undefined;
  const { refused, noFile, unconfirmed } = writeRefusals(deps, target, host);
  const presetId = requestedPresetId(input);
  if (presetId === "") return noFile("the request names no preset to create a team from");
  if (aim.kind === "empty") return noFile(emptyNameRefusal(deps.roots));
  if (target === undefined) return noFile("the request names no file to create the team at");
  // Whether a text names a file from the root of the file system belongs to the host these bytes
  // land on, so the create asks the same authority its `resolve` below writes by: a text that host
  // does not read as absolute is anchored at `cwd`, and the team would come to stand in whichever
  // folder this worker happens to be in. The panel has no host to ask and asks the rule's
  // host-blind half, which is the half every host accepts.
  const pathRefusal = fullPathRefusal(target, isAbsolute);
  if (pathRefusal !== undefined) return noFile(pathRefusal);
  if (underPluginCheck(deps.env)) return refused("a plugin check writes no files");
  // A team written under a name no team tool will ever open is a team the owner is left holding, so
  // the suffix is a write gate here, and the line under the screen's box asks the same sentence.
  const suffixRefusal = teamFileSuffixRefusal(target);
  if (suffixRefusal !== undefined) return refused(suffixRefusal);
  // The one resolution every other surface uses, so the file this write aims at and the file the
  // answer re-reads cannot come to be two files.
  const path = resolve(deps.cwd, target);
  const standing = standingAt(path, deps.readFs);
  if (standing !== undefined) {
    return refused(`${path} is there already (${standing}), and creating a team from a preset never replaces what stands at its name`);
  }
  const picked = await selectPreset(presetSource(deps), presetId);
  if (!picked.ok) return refused(picked.refusal);
  // The document is the preview's own copy, judged at the save gate before the disk is asked
  // anything, so a team the rules refuse never causes a write.
  const doc = copyPreset(picked.preset);
  // The name the person typed is the team's own: it is what they will call it by and what every
  // surface lists. A create aimed at a path was handed no name, so the preset keeps its own.
  if (typedName !== undefined) doc.team = { ...doc.team, name: typedName };
  const issues = saveGateIssues(doc, host);
  if (issues.length > 0) return refused(invalidSave(path, issues));
  // `null` is the hash of no file at all, which is what makes this a create: `saveTeam` compares it
  // with the bytes standing at the path now, so a file that arrived since the question above was
  // asked wins the name and this create is refused.
  const saved = saveTeam(path, null, doc, deps.writeFs, host);
  if (saved.ok) return { status: "saved", team: teamAnswer(deps, target, host) };
  if (saved.reason === "stale") return refused(`${path} holds a file, and creating a team from a preset never replaces what is there`);
  if (saved.reason === "invalid") return refused(invalidSave(path, saved.issues));
  return unconfirmed(`the team could not be confirmed as created at ${path}: ${saved.message}`);
}

/**
 * The request names this worker answers, enforced where a name is registered.
 *
 * `WORKER_REQUESTS` is the whole vocabulary: the panel reads, and nothing else.
 * A name outside it gets no handler, so it cannot be asked, which is what keeps the
 * list from becoming a description of the worker that drifts from the worker. A new
 * request is added to the list first and given a handler second; the reverse order
 * throws here rather than shipping a reachable write the contract never named.
 */
export function assertAnswerable(name: string): void {
  if (!(WORKER_REQUESTS as readonly string[]).includes(name)) {
    throw new Error(`${name} is not a request the worker answers`);
  }
}

/** What `activateWorker` produced, so a test can look at it without Orca. */
export type WorkerHandle = {
  status(): WorkerStatus;
  check(host?: HostFactsAnswer): Promise<CheckResult>;
  /** The item's command: open the team file, or say where the panel is. */
  openTeam(): Promise<string | undefined>;
  /** Run the check and return its status. Aimed at a file a person named when `target` is given. */
  refresh(target?: ReadTarget, host?: HostFactsAnswer): Promise<WorkerStatus>;
  /** Every host method the worker called, in order. */
  calls(): { method: string; params: unknown }[];
};

/**
 * Wire the worker to Orca.
 *
 * Separate from the default export so a test can hand it a mock `orca` and its own deps;
 * the default export is this call with production deps, which is what Orca and `mountWorker`
 * reach.
 */
export function activateWorker(orca: OrcaWorkerApi, deps: WorkerDeps): WorkerHandle {
  const calls: { method: string; params: unknown }[] = [];
  let status = checkingStatus();
  // What the last check left behind. A check that threw is a fact about the plugin until one
  // finishes, and every surface has to say so: the crashed check is not the pending one, and a
  // panel that re-reads the file behind a dead check must not go on drawing it as healthy.
  let deadCheck: string | undefined;

  // The host facts, gathered into one plain snapshot by one runner. The worker asks
  // when it loads and when the owner presses Check again; every other request reads
  // the cache, and a request that arrives mid-gather waits for the gather to settle.
  // Under a plugin check the host is never asked at all.
  const agentFacts = createAgentFactsStore({
    env: deps.env,
    run: deps.runAgentCommand,
    underGuard: underPluginCheck(deps.env),
  });
  const answerForPanels = (host?: HostFactsAnswer): TeamAnswer => (deadCheck === undefined ? teamAnswer(deps, undefined, host) : { state: "checkFailed", failure: deadCheck });

  const updateItem = (next: WorkerStatus): void => {
    status = next;
    // The bar's own rendering: text, tone and tooltip are the bar's sentences and live only here.
    const params = { id: STATUS_BAR_ID, text: next.bar.text, tone: next.bar.tone, tooltip: next.bar.tooltip };
    calls.push({ method: "statusBar.update", params });
    // The host's reply is awaited nowhere: the item is fire-and-forget, and a host that
    // refuses it must not leave a rejection behind, because `orca-ide plugin check` reports
    // stray unhandled rejections as issues against the plugin.
    void Promise.resolve(orca.host.call("statusBar.update", params)).catch((error: unknown) => {
      orca.log(`the item could not be updated: ${error instanceof Error ? error.message : String(error)}`);
    });
  };

  /**
   * One check, aimed or not. A check that threw has to say so: left alone, the item keeps the
   * line it had, which for a check that died on its first run means `Profiles: not checked` forever
   * - and nobody can tell a crashed check apart from a pending one, which is the one thing the
   * pending state is allowed to look like.
   *
   * The crashed check is remembered only for the unaided one. It is a fact about the plugin's
   * own check of its own file; a panel asking about a file it named gets its own answer, and a
   * crash in one is not evidence about the other.
   */
  const checked = async (target: ReadTarget, host?: HostFactsAnswer): Promise<WorkerStatus> => {
    try {
      const result = await runCheck(deps, target, host);
      if (target === undefined) deadCheck = undefined;
      return result.status;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (target === undefined) {
        deadCheck = reason;
        orca.log(`the check failed: ${reason}`);
      }
      return statusFrom({ state: "checkFailed", failure: reason }, [], []);
    }
  };

  const handle: WorkerHandle = {
    status: () => status,
    check: (host?: HostFactsAnswer) => runCheck(deps, undefined, host),
    openTeam: async () => {
      // The item opens nothing, because a worker has nowhere to open to. `commands.run` accepts the
      // renderer's own fifteen alias actions and nothing else, `editor.open` takes a workspace and a
      // path but no view, so the owner lands in plain text, and no `panel.` or `view.` method exists
      // on the host surface. What pressing the item can honestly do is say where the panel is, and
      // which box on it takes the file a person is after.
      //
      // The sentence is one constant, with no count and no state clause in it: the bar and the card
      // carry the count, and a navigation hint that repeats it can be wrong in two places at once.
      return OPEN_TEAM_SENTENCE;
    },
    refresh: async (target?: ReadTarget, host?: HostFactsAnswer) => {
      const next = await checked(target, host ?? (await agentFacts.facts()));
      // Only a check that ran unaided repaints the item. A panel aiming at a file of its own is
      // asking its own question, and an answer to it must not move the line every other window
      // and the person's own status bar are reading. Clearing the box and pressing Check again
      // is the deliberate act that brings the bar to the search, which is what the bar answers.
      if (target === undefined) updateItem(next);
      return next;
    },
    calls: () => [...calls],
  };

  orca.commands.register(OPEN_TEAM_COMMAND, () => handle.openTeam());
  // The panel's side of the contract. Every answer is rebuilt from the file on disk when it
  // is asked for, so a panel that has been open since before the last save still shows what
  // the file holds; nothing here caches a team.
  // Every read-side handler takes the same optional target and resolves it afresh. None of them
  // reads a target kept on the worker, because there is none to keep: two panels open on two
  // files answer for the file each of them named, and a request that names none gets the search
  // the worker can run without help.
  //
  // `status` runs the check rather than returning the last result. The team body beneath it
  // always re-read the disk, and a status line that did not was how one screen came to hold two
  // answers about one file - the bar still saying `no team file` over a roster it had just
  // drawn. Asking the screen's question now, on the screen that asks it, is what makes the two
  // agree; `answerForPanels` reports the crashed check for the unaided request only, since a
  // crash in the plugin's own check is not evidence about a file somebody else named.
  // What this worker answers is decided by the protocol's list, here, at runtime -
  // not by a test that compares a list nobody consults. A name outside the list gets
  // no handler, so it cannot be asked; a name inside the list with no handler is an
  // activation error rather than a screen that silently never gets an answer.
  // `assertAnswerable` is the check: a name the protocol does not list is refused here, at
  // the moment someone tries to reach it, rather than being quietly answerable because a
  // handler happens to exist.
  const answered: string[] = [];
  const registerRequest = (name: string, handler: (input: never, context?: PanelRequestContext) => unknown): void => {
    assertAnswerable(name);
    answered.push(name);
    // SAFETY: each handler reads one field set of the request named above, and the
    // host hands a handler exactly the input sent with that name. `WORKER_REQUESTS`
    // is what pairs the two, and the pairing is checked here rather than assumed.
    orca.panels.handle(name, handler as (input: unknown) => unknown);
  };

  /**
   * Tell the panels open on a file to re-read it, which only a write that settled may do. `saved`
   * and `unchanged` are the two answers that came from bytes standing on disk; a refusal is the
   * worker declining to touch a file, and a panel told to re-read then would be told that a file
   * changed when it did not.
   */
  const postTeamChanged = (result: SetMemberResult): void => {
    if (result.status !== "refused" && result.team.state === "team") {
      orca.panels.post(TEAM_CHANGED_EVENT, { path: result.team.path, reason: result.status });
    }
  };

  registerRequest(STATUS_REQUEST, async (input: TargetedRequest | undefined) => {
    const target = requestedTarget(deps, input);
    const host = await agentFacts.facts();
    return target === undefined ? handle.refresh(undefined, host) : checked(target, host);
  });
  registerRequest(TEAM_LIST_REQUEST, (input: TeamListRequest | undefined) =>
    input?.scope === "default-teams" ? defaultTeamList(deps) : teamList(deps, requestedTarget(deps, input)));
  // The reading both requests about the current file take. `teamStatus` answers with it, and the
  // document request carries that very value whenever a file is not a document, so a screen
  // turned away from a file is shown what the status request established about it rather than a
  // second reading the document side formed for itself.
  const teamAnswerForRequest = async (input: TargetedRequest | undefined, host?: HostFactsAnswer): Promise<TeamAnswer> => {
    const aim = typedTeamFile(deps.roots, typedText(input));
    if (aim.kind === "empty") return namelessTeamAnswer(deps);
    return aim.kind === "file" ? teamAnswer(deps, aim.path, host) : answerForPanels(host);
  };
  registerRequest(TEAM_STATUS_REQUEST, async (input: TargetedRequest | undefined) =>
    teamAnswerForRequest(input, await agentFacts.facts()),
  );
  registerRequest(TEAM_DOCUMENT_REQUEST, async (input: TargetedRequest | undefined) => {
    const host = await agentFacts.facts();
    return teamDocument(deps, await teamAnswerForRequest(input, host), host);
  });
  // The bind command is built from the very reading of the file the status request gives this
  // screen, so the line names the file the owner is looking at and the lead bot that file holds.
  // The request reads and writes nothing: handing the two lines over is the whole of what it does,
  // and nothing here runs what it hands over.
  registerRequest(BIND_COMMAND_REQUEST, async (input: TargetedRequest | undefined) =>
    bindCommand(deps, await teamAnswerForRequest(input, await agentFacts.facts())),
  );
  registerRequest(BOT_INSTALL_REQUEST, async (input: BotInstallInput) => {
    if (underPluginCheck(deps.env)) {
      return { state: "refused", reason: "a plugin check writes no files and does not run bot commands" } satisfies BotInstallAnswer;
    }
    if (input === undefined || input === null || typeof input !== "object" || (input.action !== "confirm" && input.action !== "install")) {
      return { state: "refused", reason: "the bot install request did not name a supported action" } satisfies BotInstallAnswer;
    }
    if (input.action === "install" && typeof input.confirmHash !== "string") {
      return { state: "refused", reason: "the bot install request did not carry the confirm it is answering" } satisfies BotInstallAnswer;
    }
    if (input.botFolder !== undefined && typeof input.botFolder !== "string") {
      return { state: "refused", reason: "the bot folder must be a folder name" } satisfies BotInstallAnswer;
    }
    const host = await agentFacts.facts();
    const { answer, loaded } = readTeamAnswer(deps, requestedTarget(deps, input), host);
    if (answer.state !== "team" || loaded === undefined) {
      return { state: "refused", reason: `there is no saved team file to install: ${refusalFor(answer)}` } satisfies BotInstallAnswer;
    }
    // A screen holding edits is confirmed about what it holds: the document is judged the way the
    // save judges it, its rendered bytes are the bytes the bot's copy would carry, and its lead
    // prompt is the prompt that would reach SOUL.md. A screen with nothing held is answered from the
    // file, so the confirm and the install read one set of bytes and digest the same plan.
    let planned = loaded;
    let teamFile = { path: loaded.path, changed: false };
    if (input.action === "confirm" && input.doc !== undefined && input.doc !== null) {
      if (typeof input.baseHash !== "string" || input.baseHash === "") {
        return {
          state: "refused",
          reason: `the install request carries no baseHash, so ${loaded.path} has nothing to be compared against before anything is promised about it`,
        } satisfies BotInstallAnswer;
      }
      const validation = validateTeam(input.doc, host);
      const issues = gateIssues(validation, "save");
      if (validation.data === undefined || issues.length > 0) {
        return { state: "refused", reason: invalidSave(loaded.path, issues.length > 0 ? issues : validation.issues) } satisfies BotInstallAnswer;
      }
      if (fileHash(loaded.text) !== input.baseHash) {
        return { state: "refused", reason: staleSave(loaded.path) } satisfies BotInstallAnswer;
      }
      const text = teamFileText(input.doc);
      planned = { ...loaded, text, team: validation.data, validation };
      teamFile = { path: loaded.path, changed: text !== loaded.text };
    }
    // The binding is asked of the team the install would put down, so edits that name a different
    // lead bot are read as the file that is about to hold them.
    const binding = bindCommand(deps, planned === loaded ? answer : teamAnswerOf(planned, answer.origin));
    if (binding.state !== "ready") {
      return { state: "refused", reason: binding.reason } satisfies BotInstallAnswer;
    }
    const installDeps = {
      env: deps.env,
      roots: deps.roots,
      writeFs: deps.writeFs,
      readFs: deps.readFs,
      skillBytes: deps.skillBytes,
      ...(deps.runAgentCommand === undefined ? {} : { run: deps.runAgentCommand }),
    };
    return input.action === "confirm"
      ? confirmBotInstall(installDeps, planned, teamFile, binding.serverPath, input.botFolder)
      : installToBot(installDeps, planned, teamFile, binding.serverPath, input.confirmHash, input.botFolder);
  });
  // Check again is the owner's act of re-asking the host: the snapshot is gathered
  // afresh before the status is rebuilt, so the answer carries what the binaries say now.
  registerRequest(RECHECK_REQUEST, async (input: TargetedRequest | undefined) => {
    await agentFacts.refresh();
    return handle.refresh(requestedTarget(deps, input));
  });
  // The panel's Confirm press, which hands over the whole document the screen is showing. The
  // input arrives as one JSON value and `saveDocument` asks for both halves of it rather than
  // trusting them, because the hash is the whole safety of the write. The aim travels with the
  // request as every aimed request does: a save that dropped it would write to whatever the
  // worker's own search reached and then draw that other file's roster.
  registerRequest(SAVE_DOCUMENT_REQUEST, async (input: SaveDocumentInput | undefined) => {
    const host = await agentFacts.facts();
    const result = saveDocument(deps, input, host);
    postTeamChanged(result);
    return result;
  });

  // The "New team" screen's preset picker. A preview is a read and nothing else: it asks the writer
  // for no bytes and posts nothing to a panel, because a person who asked what a preset would look
  // like has not asked to start a team. The presets come from the worker because the screen's
  // bundle is held to the plugin's own byte budget and cannot carry the preset data.
  registerRequest(NEW_TEAM_PREVIEW_REQUEST, (input: NewTeamPreviewInput | undefined) => newTeamPreview(deps, input));

  // The screen's Create button. The preset id and the aim travel with the request exactly as a
  // save's do: a create that dropped the id would invent a roster nobody chose, and one that dropped
  // the aim would put a team wherever the worker happens to be standing. `saved` is the only answer
  // that put a file down, so it is the only one that sends a panel to re-read one; the refusals,
  // including a create whose bytes could not be confirmed, tell no panel anything.
  registerRequest(CREATE_TEAM_REQUEST, async (input: CreateTeamInput | undefined) => {
    const host = await agentFacts.facts();
    const result = await createTeamFromPreset(deps, input, host);
    if (result.status === "saved") postTeamChanged(result);
    return result;
  });

  // The profile picker's choices: the installed agents, their models and their efforts,
  // read from the worker's cached host gather. Nothing here runs a command; the gather
  // behind this answer is the one the worker starts when it loads and on Check again.
  registerRequest(AGENT_CHOICES_REQUEST, () => agentFacts.choices());

  // The lead's Bot picker: the owner's bots, read the way the install reads them, so the names on
  // the screen and the folder the install writes come from one listing. The listing is asked when
  // a panel asks, which is what makes Reload ask it again. A plugin check starts no commands, so
  // under the guard the host is never asked and the answer carries that reason.
  registerRequest(BOT_CHOICES_REQUEST, async () => {
    if (underPluginCheck(deps.env)) {
      return {
        state: "failed",
        reason: "a plugin check starts no commands, so Orca was never asked for its bots",
      } satisfies BotChoices;
    }
    return listBots({
      env: deps.env,
      ...(deps.runAgentCommand === undefined ? {} : { run: deps.runAgentCommand }),
    });
  });

  // The other half of the boundary: the list is not allowed to drift from what is
  // registered in either direction. A request the protocol names and the worker does
  // not answer is a screen waiting forever; one the worker answers and the protocol
  // does not name is a write path with no entry in the contract.
  const unanswered = WORKER_REQUESTS.filter((name) => !answered.includes(name));
  if (unanswered.length > 0) {
    throw new Error(`the worker registers no handler for ${unanswered.join(", ")}`);
  }

  orca.log(
    underPluginCheck(deps.env)
      ? "worker started under plugin check: nothing will be written and no server will be started"
      : "worker started",
  );
  updateItem(status);
  // Gather host choices without resolving a team file before somebody chooses one.
  void agentFacts.refresh();
  return handle;
}


/** The production deps: the real filesystem, the real environment, the real roots. */
export function productionDeps(moduleUrl: string = import.meta.url): WorkerDeps {
  let cached: Uint8Array | undefined;
  const skillsCached = new Map<string, Uint8Array>();
  let cliCached: Uint8Array | undefined;
  return {
    env: process.env,
    cwd: process.cwd(),
    // Step 4 of the order asks for a `team.json` beside the running file, and for the worker
    // the running file is this bundle, so the answer is its own directory and not the cwd
    // Orca left it in.
    selfDir: dirname(fileURLToPath(moduleUrl)),
    roots: defaultRoots(),
    readFs: nodeReadFs,
    writeFs: nodeWriteFs,
    serverBytes() {
      if (cached === undefined) cached = bundledServerBytes(moduleUrl);
      return cached;
    },
    skillBytes(name) {
      // One read per skill folder, so a check that installs two guidance files opens each of
      // them once however many checks the host runs.
      const stored = skillsCached.get(name);
      if (stored !== undefined) return stored;
      const bytes = bundledSkillBytes(moduleUrl, name);
      skillsCached.set(name, bytes);
      return bytes;
    },
    teamCliBytes() {
      if (cliCached === undefined) cliCached = bundledTeamCliBytes(moduleUrl);
      return cliCached;
    },
    probe: (path, env) => probeStableServer(path, { env, cwd: process.cwd() }),
    hostFacts: readHostFacts,
    presets: codePresetProvider(),
  };
}

/** What `activate` wired up, kept so `deactivate` and the logs can reach the last status. */
let running: WorkerHandle | undefined;

export default function activate(orca: OrcaWorkerApi): void {
  running = activateWorker(orca, productionDeps());
}

/** The running worker's last status, or `undefined` before activation. */
export function currentStatus(): WorkerStatus | undefined {
  return running?.status();
}

export function deactivate(): void {
  running = undefined;
}

/** Typed so a reader sees which paths the worker is allowed to reach. */
export type { PathRoots, ReadFs, WriteFs };
