// The worker: the status bar item, the check behind it, and the guard that keeps
// `orca-ide plugin check` from touching anything.
//
// The worker is Orca's background half, with no UI of its own. It starts when the plugin is
// enabled and is kept running while it stays enabled, which is what lets it own the status
// bar item and the MCP health check with no panel open.
//
// The status line is S6's whole user-visible surface, and it is deliberately small:
// `Profiles: checking` until the first check finishes, then a line that names which state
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
// guard reads the environment variables Orca and the dev harness set; the same refusal is
// asserted again inside the write path, so "the worker skipped it" and "the writer would
// have refused it" are two independent facts.

import { hostname, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { OrcaWorkerApi, PanelRequestContext } from "orca/worker";

import { runCliAsync, type CliResult, type Env, type RunOptions } from "../shared/cli.ts";
import { MEMBER_ENABLED_DEFAULT } from "../shared/defaults.ts";
import { TEAM_FILE_SUFFIX } from "../shared/paths.ts";
import { defaultRoots, resolveStableServerPath, type PathRoots } from "../shared/paths-node.ts";
import { gateIssues, type HostFactsAnswer } from "../shared/schema.ts";
import { gatherHostFacts } from "../shared/model-sources.ts";
import { isReadCause, isTeamFileName, type AimedPathRefusal } from "../shared/team-target.ts";
import {
  FILE_LEFT_AS_IT_IS,
  PROPOSAL_PREVIEW_REQUEST,
  PROPOSAL_SAVE_REQUEST,
  READINESS_REQUEST,
  RECHECK_REQUEST,
  SCRUB_REQUEST,
  SET_MEMBER_REQUEST,
  STATUS_REQUEST,
  TEAM_CHANGED_EVENT,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  WORKER_REQUESTS,
  barTextFor,
  heldCount,
  reportedCount,
  type ProposalRequest,
  statusTone,
  UNVERIFIED_WORD,
  type Readiness,
  type ReadinessInput,
  type ScrubAnswer,
  type SetMemberInput,
  type SetMemberResult,
  type TeamAnswer,
  type TeamList,
  type TargetedRequest,
  type WorkerStatus,
  type WriteAnswer,
} from "../shared/protocol.ts";
import { scrubFields, scrubFieldsOf, unresolved, type ScrubAcceptance } from "../shared/scrubber.ts";
import { bundledServerBytes, installStableCopy, probeStableServer, type Ownership, type ProbeResult } from "./mcp-copy.ts";
import { bundledSkillBytes, bundledTeamCliBytes, installSkillSet, installTeamCli } from "./skill-copy.ts";
import { nodeWriteFs, type WriteFs } from "./fs-writer.ts";
import { buildProposal, newTokenKey, saveTeamWrite, previewTeamWrite, writeProposal, type SaveContractDeps } from "./save-contract.ts";
import {
  loadTeamFile,
  listTeamFiles,
  nodeReadFs,
  resolveTeamTarget,
  type ReadableTeamFile,
  type ReadFs,
  type TeamTarget,
  type TeamTargetOrigin,
} from "./teams.ts";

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
  READINESS_REQUEST,
  RECHECK_REQUEST,
  SCRUB_REQUEST,
  SET_MEMBER_REQUEST,
  STATUS_REQUEST,
  TEAM_CHANGED_EVENT,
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

/** The host facts the identity rules are built from, with any that could not be read named. */
export type ScrubHostFacts = {
  home: string;
  hostName: string | undefined;
  userName: string | undefined;
  /** The classes that could not be read, in the words the status tooltip shows. */
  unavailable: string[];
};

/**
 * Read the host facts the scrubber's identity rules are built from.
 *
 * All four identity classes are always offered: the home directory, the bot folder derived
 * from it, the host name and the user name. `hostFactRules` treats a missing `hostName` or
 * `userName` as "no such rule", so a caller that quietly omitted them would lose two
 * definite identity classes with nothing in the report to say so. Nothing here may omit one
 * quietly: a value that cannot be read is named in `unavailable`, and the status tooltip
 * says which host facts were unavailable when it is not empty.
 */
export function readHostFacts(env: Env = process.env): ScrubHostFacts {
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
export type { Readiness, ScrubAnswer, SetMemberResult, TeamAnswer, TeamList, TeamStatusIssue, TeamStatusLead, TeamStatusMember, WorkerStatus } from "../shared/protocol.ts";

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
 * sentences are the state table's, row by row, and `tests/worker.test.ts` holds the worker to them.
 */
function barSays(answer: TeamAnswer, count: number, named: string): string {
  switch (answer.state) {
    case "unchecked":
      return "the first check is still running";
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
  /** The bundled editing skill's text, read once and cached. */
  skillBytes(): Uint8Array;
  /** The built team CLI's bytes, read once and cached. */
  teamCliBytes(): Uint8Array;
  /** The `initialize` probe. */
  probe(path: string, env: Env): Promise<ProbeResult>;
  /** The host facts, gathered once per check. */
  hostFacts(env: Env): ScrubHostFacts;
  /**
   * The host facts a proposal's host rules are checked against, gathered inside this
   * worker through the supported `orca-ide agent installed --json` command and the
   * agent CLIs, never handed in by a caller. The three answers stay three: verified
   * facts, a failed gather carrying its reason, and no facts supplied at all.
   */
  teamHostFacts(): HostFactsAnswer;
  runHostChecked?<T>(action: (facts: () => HostFactsAnswer) => T): Promise<T>;
  /**
   * The signing key for the save contract's read tokens. Left out in production,
   * where the worker draws one for the process; supplied by a test that wants a
   * preview and a save to be issued by the same instance.
   */
  tokenKey?: Uint8Array;
};

class PendingHostCommand extends Error {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: RunOptions;

  constructor(command: string, args: readonly string[], options: RunOptions) {
    super("host command is not yet available");
    this.command = command;
    this.args = args;
    this.options = options;
  }
}

/**
 * The existing validator asks for host facts lazily and synchronously. Suspend the
 * proposal before it writes whenever a command is needed, run that command
 * asynchronously, then rebuild from disk with its answer. The cache belongs to
 * this request, not the worker, so a later save checks the host again.
 */
export async function runHostChecked<T>(
  env: Env,
  action: (facts: () => HostFactsAnswer) => T,
  runner: (command: string, args: readonly string[], options: RunOptions) => Promise<CliResult> = runCliAsync,
  timeoutMs?: number,
): Promise<T> {
  const answers = new Map<string, CliResult>();
  const facts = () => gatherHostFacts({}, {
    env,
    timeoutMs,
    runner(command, args, options) {
      const key = JSON.stringify([command, args]);
      const answer = answers.get(key);
      if (answer !== undefined) return answer;
      throw new PendingHostCommand(command, args, options);
    },
  });
  for (;;) {
    try {
      return action(facts);
    } catch (error) {
      if (!(error instanceof PendingHostCommand)) throw error;
      const answer = await runner(error.command, error.args, error.options);
      answers.set(JSON.stringify([error.command, error.args]), answer);
    }
  }
}

function withHostChecked<T>(deps: WorkerDeps, action: (deps: WorkerDeps) => T, signal?: AbortSignal): T | Promise<T> {
  const run = (facts: () => HostFactsAnswer) => {
    if (signal?.aborted) throw new Error("the panel request was cancelled before the change was written");
    return action({ ...deps, teamHostFacts: facts });
  };
  return deps.runHostChecked === undefined ? run(deps.teamHostFacts) : deps.runHostChecked(run);
}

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

function requestedTarget(input: TargetedRequest | undefined): ReadTarget {
  const typed = typeof input?.target?.path === "string" ? input.target.path.trim() : "";
  return typed === "" ? undefined : typed;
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
      `no team file: type the path of a .team.json file into the Team file box in the ` +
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
 * Run the check: the team file's structure issues plus the stable copy's health.
 *
 * The guard is consulted once, here, and it stops both the write and the child process. A
 * refused install is a problem carrying the reason the refusal gave, because "someone
 * else's file is in the way" is exactly the answer the owner needs. So is an install whose bytes
 * could not be read back after the rename: it is reported by what the path gave back, never as a
 * success, and it stops the probe as well, because starting the file is not how an unverifiable
 * file gets checked.
 */
export async function runCheck(deps: WorkerDeps, target?: ReadTarget): Promise<CheckResult> {
  const problems: string[] = [];
  const host = deps.hostFacts(deps.env);

  // The one answer about the team file, built once here and handed to both surfaces. Nothing
  // below re-derives a fact from it: the bar renders it through `statusFrom`, the panel switches
  // on `answer.state`, and the state's tag is what decides what either may say.
  const { answer, loaded: team } = readTeamAnswer(deps, target);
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

    // The editing skill is the other half of this install and the reason the CLI is worth
    // building: it is what an owner's agent session reads to learn the command exists. It goes to
    // the shared skills root, where a `SKILL.md` this plugin did not write is refused rather than
    // replaced. Its own failures are named as the skill's, so a missing artifact is never read as
    // a failure of the stable copy above it.
    try {
      const skill = installSkillSet({ skill: deps.skillBytes(), ownership: PLUGIN_OWNERSHIP, roots: deps.roots, fs: deps.writeFs });
      for (const problem of skill.problems) problems.push(problem);
      // The command the guidance names is the other half of the same install: a skill that tells
      // an agent to run a path nothing wrote is an instruction nobody can follow.
      const cli = installTeamCli({ teamCli: deps.teamCliBytes(), ownership: PLUGIN_OWNERSHIP, roots: deps.roots, fs: deps.writeFs });
      if (cli.status === "refused" || cli.status === "unverified" || cli.status === "blocked") problems.push(`${cli.path}: ${cli.reason ?? "the team CLI could not be installed"}`);
    } catch (error) {
      problems.push(`the editing skill could not be installed: ${error instanceof Error ? error.message : String(error)}`);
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
export function readTeamAnswer(deps: WorkerTargetDeps, target?: ReadTarget): { answer: TeamAnswer; loaded: ReadableTeamFile | undefined } {
  const resolved = targetFor(deps, target);
  if ("path" in resolved) return readOne(resolved.path, resolved.origin, deps);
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

function readOne(path: string, origin: TeamTargetOrigin, deps: Pick<WorkerDeps, "readFs">): { answer: TeamAnswer; loaded: ReadableTeamFile | undefined } {
  const loaded = loadTeamFile(path, deps.readFs);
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
export function teamAnswer(deps: WorkerTargetDeps, target?: ReadTarget): TeamAnswer {
  return readTeamAnswer(deps, target).answer;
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
    lead: team.lead.name,
    leadProfile: {
      name: team.lead.name,
      bot: team.lead.bot,
      agent: team.lead.agent,
      ...(team.lead.model === undefined ? {} : { model: team.lead.model }),
      // The file's silence travels as silence. Its default belongs to the schema and the surface
      // that reads it; rewriting it here would put a fact about the owner's machine in the
      // worker's mouth, which is how a field nobody installs came to be drawn as "not installed".
      ...(team.lead.dispatchSkill === undefined ? {} : { dispatchSkill: team.lead.dispatchSkill }),
      ...(team.lead.defaults?.projectMode === undefined ? {} : { projectMode: team.lead.defaults.projectMode }),
    },
    members: team.members.map((member) => ({
      name: member.name,
      // `enabled` is settled here because the roster's toggle needs a boolean to draw. `selection`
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

/** The routes on which a person, rather than the plugin, named the file. */
const NAMED_ORIGINS: readonly TeamTargetOrigin[] = ["argument", "panel", "environment"];

/**
 * Show one member to the lead, or hide it: the only change a panel may make.
 *
 * Four things, and together they are the whole of what a save confirms. The value written is the
 * one that was asked for, edited into the file as its own text rather than as the validator's
 * normalised team, so the keys the person wrote and the order they wrote them in come back out and
 * no default the validator invented is written in. The write landed: the change goes through the
 * save contract's write stage (`writeProposal`), which validates the whole document and hands the
 * bytes to `src/worker/fs-writer.ts`, and reports `unchanged` when the file already held exactly
 * those bytes, so a repeated press is a no-op rather than a rewrite. The file still parses: the
 * team this returns is the file re-read and re-validated from disk, so a write whose bytes did not
 * a roster. And what each surface may claim stops there: the panel may show the roster that came
 * back and the switch its value, and nothing about what the lead will now see or whether a bot
 * folder exists, which is `WORDING.writeSays` in `tests/state-table.ts` and `CLAIMS.write` in
 * `tests/panel.test.ts`.
 *
 * The schema being strict is what makes a refusal cost nothing: every object is `.strict()`, the
 * way Orca refuses an unknown manifest key, so a file carrying a key this version does not know is
 * refused here - `loadTeamFile` returns not-ok, the panel shows the line naming the key, and this
 * function never rewrites such a file (D53). Under the plugin-check guard nothing is written at
 * all, which is what keeps `plugin check` free of side effects.
 */
export function setMemberEnabled(deps: WorkerDeps, input: SetMemberInput): SetMemberResult {
  const target = requestedTarget(input);
  /**
   * A refusal is the plugin declining to touch a file, and whoever read it has just been told
   * their team file is unusable. Whether anything was done to it is their next question, and only
   * the worker can answer it: the write path is this module's, and every return below runs before
   * it. The sentence is therefore the worker's, not a screen's reassurance.
   */
  const refused = (reason: string): SetMemberResult => ({ status: "refused", reason: `${reason}. ${FILE_LEFT_AS_IT_IS}`, team: teamAnswer(deps, target) });
  /** The refusals that resolved to no file at all, which have no file to say anything about. */
  const noFile = (reason: string): SetMemberResult => ({ status: "refused", reason, team: teamAnswer(deps, target) });
  const located = resolveTeamFile(deps, target);
  if (located === undefined) return noFile(refusalFor(teamAnswer(deps, target)));
  // A path a person named is written to only if its name is a team file's name, the rule the
  // owner-side team CLI applies to `--file` as well. Reading such a path stays allowed: a person
  // who typed it is entitled to see what is in it, and refusing to look would hide it. Writing to
  // a name no team tool will open would leave them holding a file nothing can check, so the
  // refusal names the rule that refused it rather than just refusing. The plugin's own two routes
  // - the file beside the running file, and the `*.team.json` the search reaches - are exempt:
  // one is the plugin's own name for its own file and the other is filtered by this rule already.
  if (NAMED_ORIGINS.includes(located.origin) && !isTeamFileName(located.path)) {
    return refused(`${located.path} is not a team file name: a change is written only to a file whose name ends in ${TEAM_FILE_SUFFIX}`);
  }
  // The switch and the roster have to describe one file. A request that named a path is
  // answered against that path by every other surface, so a write that landed anywhere else
  // would be editing a file the person on screen is not looking at, and the refusal is the
  // only thing standing between the two.
  if (target !== undefined && resolve(deps.cwd, target) !== located.path) {
    return refused(`the change named ${target}, which is not the file the plugin reads (${located.path})`);
  }
  const loaded = loadTeamFile(located.path, deps.readFs);
  // A path `stat` answered nothing about has no file to leave alone, so that refusal is the plain
  // one; every other failure is about bytes that are there and were not touched.
  if (!loaded.ok) return loaded.cause === "no file at this path" ? noFile(loaded.failure) : refused(loaded.failure);
  const index = loaded.team.members.findIndex((member) => member.name === input.name);
  if (index === -1) return refused(`${input.name} is not a member of ${loaded.path}`);
  // The switch and the command line read the one `enabled` rule through
  // `shared/proposal.ts`, where absent means enabled. Anything else, and the two surfaces
  // could drift into disagreeing about what the key means.
  if ((loaded.team.members[index]?.enabled !== false) === input.enabled) return { status: "unchanged", team: teamAnswer(deps, target) };

  // The write itself is the save contract's, and so is every check that precedes it: the
  // change is applied to the file's own document, the whole proposed file is validated at
  // the save gate, and the bytes are read back after the rename. This used to mutate the
  // document and save it without ever asking whether the result was a team, which let the
  // switch switch off the last member the lead can send work to and call it a save.
  const built = buildProposal(saveDeps(deps), { path: loaded.path, origin: located.origin, current: loaded.text, creating: false }, {
    change: [{ kind: "member enabled", member: { index }, enabled: input.enabled }],
  });
  if (!built.ok) {
    // Which refusal it was decides whose sentence is shown. A member the file does not hold
    // is the worker's own words about this file; anything else the contract refused on is
    // reported in the contract's words, because that is the check that fired.
    const named = built.answer.refusal === "no member of that name" || built.answer.refusal === "member index out of range";
    return refused(named ? `${input.name} is not a member of ${loaded.path}` : contractReason(built.answer));
  }

  const answer = writeProposal(saveDeps(deps), built.proposal);
  if (answer.outcome === "saved" || answer.outcome === "unchanged") {
    return { status: answer.outcome, team: teamAnswer(deps, target) };
  }
  // A write that landed and could not be read back is not a refusal, and saying it left the
  // file as it is would be false; it is reported under its own name, which is the one thing
  // a surface must not smooth over into `saved`.
  if (answer.outcome === "written-but-readback-failed") {
    return { status: answer.outcome, ...(answer.reason === undefined ? {} : { reason: answer.reason }), team: teamAnswer(deps, target) };
  }
  return refused(contractReason(answer));
}

/**
 * A save contract refusal in the switch's words, with the rule that fired.
 *
 * The contract's own reason already carries the closing clause the worker owes a person
 * who has just been told their file is unusable, so it is taken back off before `refused`
 * adds it; saying it twice reads as a bug in the screen. The validator's lines come along
 * because "would not be a valid team" names no rule, and a person cannot act on that.
 */
function contractReason(answer: WriteAnswer): string {
  const head = (answer.reason ?? "the change was refused").replace(`. ${FILE_LEFT_AS_IT_IS}`, "");
  const lines = (answer.issues ?? []).map((issue) => `${issue.path}: ${issue.message}`);
  return lines.length === 0 ? head : `${head}: ${lines.join("; ")}`;
}

/**
 * The read-token key for this worker process. Drawn once, at module load: a restart
 * draws another, which retires every token issued before it rather than honouring
 * them again, and a caller cannot derive one from anything it can send.
 */
const workerTokenKey = newTokenKey();

/**
 * The request names this worker answers, enforced where a name is registered.
 *
 * `WORKER_REQUESTS` is the whole vocabulary: the panel reads and the two team writes.
 * A name outside it gets no handler, so it cannot be asked, which is what keeps the
 * list from becoming a description of the worker that drifts from the worker. A new
 * request is added to the list first and given a handler second; the reverse order
 * throws here rather than shipping a reachable write the contract never named.
 *
 * Exported so a test can strike it rather than only observe that it passes.
 */
export function assertAnswerable(name: string): void {
  if (!(WORKER_REQUESTS as readonly string[]).includes(name)) {
    throw new Error(`${name} is not a request the worker answers`);
  }
}

/** The worker's deps as the save contract asks for them, guard included. */
function saveDeps(deps: WorkerDeps): SaveContractDeps {
  return { ...deps, tokenKey: deps.tokenKey ?? workerTokenKey, writesForbidden: underPluginCheck };
}

/**
 * What an export of the current team would carry that looks private.
 *
 * The scan runs where the host facts are, and answers in classes: a panel that held the
 * matched text would put on screen the very thing the export is not allowed to carry.
 */
export function scrubTeam(deps: WorkerDeps, target?: ReadTarget): ScrubAnswer {
  const none: ScrubAnswer = { fields: 0, clean: true, counts: {}, findings: [], lines: [], unavailable: [] };
  const located = resolveTeamFile(deps, target);
  if (located === undefined) return none;
  const loaded = loadTeamFile(located.path, deps.readFs);
  if (!loaded.ok) return { ...none, path: loaded.path };
  const host = deps.hostFacts(deps.env);
  const fields = scrubFieldsOf(loaded.team);
  const report = scrubFields(fields, host);
  return {
    path: loaded.path,
    fields: fields.length,
    clean: report.clean,
    counts: report.counts,
    findings: report.findings,
    lines: report.summary(),
    unavailable: [...host.unavailable],
  };
}

/**
 * The acceptances as they arrived from a panel. Nothing here decides whether they are true:
 * the shape is checked by `unresolved` and each digest is matched against the file on disk,
 * so a list from anywhere resolves only the findings it was made against (amendment 74).
 */
function acceptances(input: { accepted?: unknown } | undefined): ScrubAcceptance[] {
  return Array.isArray(input?.accepted) ? (input.accepted as ScrubAcceptance[]) : [];
}

/**
 * What still blocks an export once the owner's acceptances are counted in.
 *
 * The acceptances arrive from a panel, which cannot prove who sent them, so they are data and
 * nothing more: the report is recomputed from the file on disk, and the scrubber resolves an
 * acceptance only against the finding whose path, class and digest it names exactly. Whether
 * an export may go ahead is answered here and nowhere else.
 */
export function teamReadiness(deps: WorkerDeps, accepted: readonly ScrubAcceptance[], target?: ReadTarget): Readiness {
  const answer = scrubTeam(deps, target);
  const report = { findings: answer.findings, counts: answer.counts, clean: answer.clean, summary: () => answer.lines };
  const left = unresolved(report, accepted);
  return { allowed: left.length === 0, unresolved: left, fields: answer.fields };
}

/** What `activateWorker` produced, so a test can look at it without Orca. */
export type WorkerHandle = {
  status(): WorkerStatus;
  check(): Promise<CheckResult>;
  /** The item's command: open the team file, or say where the panel is. */
  openTeam(): Promise<string | undefined>;
  /** Run the check and return its status. Aimed at a file a person named when `target` is given. */
  refresh(target?: ReadTarget): Promise<WorkerStatus>;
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
  const answerForPanels = (): TeamAnswer => (deadCheck === undefined ? teamAnswer(deps) : { state: "checkFailed", failure: deadCheck });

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
   * line it had, which for a check that died on its first run means `Profiles: checking` forever
   * - and nobody can tell a crashed check apart from a pending one, which is the one thing the
   * pending state is allowed to look like.
   *
   * The crashed check is remembered only for the unaided one. It is a fact about the plugin's
   * own check of its own file; a panel asking about a file it named gets its own answer, and a
   * crash in one is not evidence about the other.
   */
  const checked = async (target: ReadTarget): Promise<WorkerStatus> => {
    try {
      const result = await runCheck(deps, target);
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
    check: () => runCheck(deps),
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
    refresh: async (target?: ReadTarget) => {
      const next = await checked(target);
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
  // activation error rather than a screen that silently never gets an answer. Both
  // write requests are in the list, so a save is reachable by name and then refused
  // `assertAnswerable` is the check, exported so a test can strike it: a name the
  // protocol does not list is refused here, at the moment someone tries to reach it,
  // rather than being quietly answerable because a handler happens to exist.
  // unless it carries a read token this worker issued for those bytes.
  const answered: string[] = [];
  const registerRequest = (name: string, handler: (input: never, context?: PanelRequestContext) => unknown): void => {
    assertAnswerable(name);
    answered.push(name);
    // SAFETY: each handler reads one field set of the request named above, and the
    // host hands a handler exactly the input sent with that name. `WORKER_REQUESTS`
    // is what pairs the two, and the pairing is checked here rather than assumed.
    orca.panels.handle(name, handler as (input: unknown) => unknown);
  };

  registerRequest(STATUS_REQUEST, (input: TargetedRequest | undefined) => {
    const target = requestedTarget(input);
    return target === undefined ? handle.refresh() : checked(target);
  });
  registerRequest(TEAM_LIST_REQUEST, (input: TargetedRequest | undefined) => teamList(deps, requestedTarget(input)));
  registerRequest(TEAM_STATUS_REQUEST, (input: TargetedRequest | undefined) => {
    const target = requestedTarget(input);
    return target === undefined ? answerForPanels() : teamAnswer(deps, target);
  });
  registerRequest(SCRUB_REQUEST, (input: TargetedRequest | undefined) => scrubTeam(deps, requestedTarget(input)));
  registerRequest(RECHECK_REQUEST, (input: TargetedRequest | undefined) => handle.refresh(requestedTarget(input)));
  registerRequest(READINESS_REQUEST, (input: ReadinessInput | undefined) => teamReadiness(deps, acceptances(input), requestedTarget(input)));
  registerRequest(SET_MEMBER_REQUEST, (input: SetMemberInput | undefined, context) => {
    const name = typeof input?.name === "string" ? input.name : "";
    if (name === "" || typeof input?.enabled !== "boolean") {
      // The answer that travels with a refusal is drawn on the same screen as the refusal, so it
      // is about the file that screen is showing and not about whatever the search reaches.
      return {
        status: "refused",
        reason: "the request names no member to change",
        team: teamAnswer(deps, requestedTarget(input)),
      } satisfies SetMemberResult;
    }
    // The aim has to be handed over, not rediscovered. `setMemberEnabled` answers a request that
    // names a path against that path, and every other surface on this screen does the same; a
    // handler that rebuilt the input without the target would send the one write the panel can
    // make to whatever the worker's own search reached, and then draw that other file's roster.
    const firstTarget = resolveTeamFile(deps, requestedTarget(input));
    const firstRead = firstTarget === undefined ? undefined : loadTeamFile(firstTarget.path, deps.readFs);
    return withHostChecked(deps, (checkedDeps) => {
      if (firstTarget !== undefined && resolveTeamFile(checkedDeps, requestedTarget(input))?.path !== firstTarget.path) {
        return {
          status: "refused",
          reason: `the selected team file changed while checking the host. ${FILE_LEFT_AS_IT_IS}`,
          team: teamAnswer(checkedDeps, requestedTarget(input)),
        } satisfies SetMemberResult;
      }
      if (firstTarget !== undefined && firstRead?.ok) {
        const current = loadTeamFile(firstTarget.path, checkedDeps.readFs);
        if (!current.ok || current.text !== firstRead.text) {
          return {
            status: "refused",
            reason: `the team file changed while checking the host. ${FILE_LEFT_AS_IT_IS}`,
            team: teamAnswer(checkedDeps, requestedTarget(input)),
          } satisfies SetMemberResult;
        }
      }
      const result = setMemberEnabled(checkedDeps, { name, enabled: input.enabled, target: input.target });
      if (result.status !== "refused" && result.team.state === "team") {
        orca.panels.post(TEAM_CHANGED_EVENT, { path: result.team.path, reason: result.status });
      }
      return result;
    }, context?.signal);
  });
  // The two write requests of the save contract. They sit beside the switch rather than
  // under it because a surface that edits more than one member's field sends a change the
  // switch cannot express, and both go through the same preview-then-save pair so no
  // surface grows a write path of its own.
  registerRequest(PROPOSAL_PREVIEW_REQUEST, (input: ProposalRequest | undefined, context) =>
    withHostChecked(deps, (checkedDeps) => previewTeamWrite(saveDeps(checkedDeps), input ?? {}), context?.signal));
  registerRequest(PROPOSAL_SAVE_REQUEST, (input: ProposalRequest | undefined, context) => {
    return withHostChecked(deps, (checkedDeps) => {
      const answer = saveTeamWrite(saveDeps(checkedDeps), input ?? {});
      if (answer.wrote && answer.path !== undefined) {
        orca.panels.post(TEAM_CHANGED_EVENT, { path: answer.path, reason: answer.outcome });
      }
      return answer;
    }, context?.signal);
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
  // Activation must not leave a rejection behind: `orca-ide plugin check` collects stray
  // unhandled rejections and reports them as issues against the plugin. `refresh` now reports a
  // thrown check on the item instead, so there is nothing left to reject.
  void handle.refresh();
  return handle;
}


/** The production deps: the real filesystem, the real environment, the real roots. */
export function productionDeps(moduleUrl: string = import.meta.url): WorkerDeps {
  let cached: Uint8Array | undefined;
  let skillCached: Uint8Array | undefined;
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
    skillBytes() {
      if (skillCached === undefined) skillCached = bundledSkillBytes(moduleUrl);
      return skillCached;
    },
    teamCliBytes() {
      if (cliCached === undefined) cliCached = bundledTeamCliBytes(moduleUrl);
      return cliCached;
    },
    probe: (path, env) => probeStableServer(path, { env, cwd: process.cwd() }),
    teamHostFacts: () => undefined,
    runHostChecked: (action) => underPluginCheck(process.env)
      ? Promise.resolve(action(() => undefined))
      : runHostChecked(process.env, action),
    hostFacts: readHostFacts,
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
