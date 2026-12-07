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
import { dirname, join } from "node:path";

import type { OrcaWorkerApi } from "orca/worker";

import type { Env } from "../shared/cli.ts";
import { MEMBER_ENABLED_DEFAULT, SELECTION_DEFAULT } from "../shared/defaults.ts";
import { defaultRoots, resolveStableServerPath, type PathRoots } from "../shared/paths-node.ts";
import { gateIssues } from "../shared/schema.ts";
import {
  READINESS_REQUEST,
  RECHECK_REQUEST,
  SCRUB_REQUEST,
  SET_MEMBER_REQUEST,
  STATUS_REQUEST,
  TEAM_CHANGED_EVENT,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  statusTone,
  type Readiness,
  type ReadinessInput,
  type ScrubAnswer,
  type SetMemberInput,
  type SetMemberResult,
  type TeamAnswer,
  type TeamList,
  type WorkerStatus,
} from "../shared/protocol.ts";
import { scrubFields, scrubFieldsOf, unresolved, type ScrubAcceptance } from "../shared/scrubber.ts";
import { bundledServerBytes, installStableCopy, probeStableServer, type Ownership, type ProbeResult } from "./mcp-copy.ts";
import { bundledSkillBytes, bundledTeamCliBytes, installSkillSet, installTeamCli } from "./skill-copy.ts";
import { nodeWriteFs, type WriteFs } from "./fs-writer.ts";
import {
  loadTeamFile,
  listTeamFiles,
  nearestTeamFile,
  nodeReadFs,
  saveTeamFile,
  teamFileText,

  type ReadableTeamFile,
  type ReadFs,
} from "./teams.ts";

/** The item `contributes.statusBarItems` declares, and the only one this worker updates. */
export const STATUS_BAR_ID = "status";
/** The command `contributes.commands` declares, wired to the item's `command` field. */
export const OPEN_TEAM_COMMAND = "agent-profiles.openTeam";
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
      text: barText(answer, count),
      tone: statusTone(answer, problems),
      tooltip: `Agent Profiles: ${said}.${open} Team file: ${barNames(answer)}`,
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
    case "team":
      return count === 0 ? `no problems${named}` : `${plural(count, "problem")}${named}`;
  }
}

/**
 * The longest string Orca takes for the item's text. The host refuses a longer one outright with
 * `invalid_params`, which is what the state table's `unlistable` row caught: the sentence the
 * ruling gives that state names the directory, and a directory path is not bounded by anything
 * this plugin controls.
 */
export const BAR_TEXT_LIMIT = 64;

/**
 * `Profiles: could not read <dir>`, shortened only as far as the item's own limit forces.
 *
 * The ruling's sentence for an unlistable directory names the directory, and a temp or mounted
 * path can outgrow the 64 characters the item accepts. The tail survives rather than the head
 * because the tail is the part that distinguishes one directory from another; the whole path stays
 * in the tooltip, where a person reading the line goes to find out which directory it meant.
 */
export function barDir(dir: string): string {
  const whole = `Profiles: could not read ${dir}`;
  if (whole.length <= BAR_TEXT_LIMIT) return whole;
  const marker = "Profiles: could not read …/";
  return `${marker}${dir.slice(-(BAR_TEXT_LIMIT - marker.length))}`;
}

/** The bar's number, or the state's own name where a digit would claim more than the answer did. */
function barText(answer: TeamAnswer, count: number): string {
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
      return `Profiles: ${String(count)}`;
    case "ambiguous":
      return "Profiles: choose a team file";
    case "checkFailed":
      return "Profiles: the check failed";
    case "team":
      return count === 0 ? "Profiles: OK" : `Profiles: ${String(count)}`;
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
};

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
/** The team file the status line is about: the named one, else the nearest above the cwd. */
export function resolveTeamFile(deps: Pick<WorkerDeps, "env" | "cwd" | "readFs">): { path: string } | undefined {
  const named = envText(deps.env, "AGENT_PROFILES_TEAM");
  if (named !== undefined) return { path: named };
  const nearest = nearestTeamFile(deps.cwd, deps.readFs);
  if (nearest === undefined || !("path" in nearest)) return undefined;
  return nearest;
}

function envText(env: Env, name: string): string | undefined {
  const value = env[name];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * Run the check: the team file's structure issues plus the stable copy's health.
 *
 * The guard is consulted once, here, and it stops both the write and the child process. A
 * refused install is a problem carrying the reason the refusal gave, because "someone
 * else's file is in the way" is exactly the answer the owner needs.
 */
export async function runCheck(deps: WorkerDeps): Promise<CheckResult> {
  const problems: string[] = [];
  const host = deps.hostFacts(deps.env);

  // The one answer about the team file, built once here and handed to both surfaces. Nothing
  // below re-derives a fact from it: the bar renders it through `statusFrom`, the panel switches
  // on `answer.state`, and the state's tag is what decides what either may say.
  const { answer, loaded: team } = readTeamAnswer(deps);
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
    if (install.status === "refused") {
      problems.push(`${stablePath}: ${install.reason ?? "the stable copy could not be installed"}`);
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
      if (cli.status === "refused") problems.push(`${cli.path}: ${cli.reason ?? "the team CLI could not be installed"}`);
    } catch (error) {
      problems.push(`the editing skill could not be installed: ${error instanceof Error ? error.message : String(error)}`);
    }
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
 * resolution into a state, so no surface composes a state of its own. The two routes - the file
 * `AGENT_PROFILES_TEAM` names and the nearest one above the cwd - produce the same states from the
 * same evidence, because provenance is a fact about how the plugin got there and not about the
 * file: it decides no count and no claim. `loadTeamFile` says which of its three failures
 * occurred, and that tag becomes the state's tag, so "the bytes are not JSON" and "the shape rules
 * refused" can never again be drawn as each other, or as a file nobody found.
 */
export function readTeamAnswer(deps: Pick<WorkerDeps, "env" | "cwd" | "readFs">): { answer: TeamAnswer; loaded: ReadableTeamFile | undefined } {
  const named = envText(deps.env, "AGENT_PROFILES_TEAM");
  if (named !== undefined) return readOne(named, deps);
  const nearest = nearestTeamFile(deps.cwd, deps.readFs);
  if (nearest === undefined) return { answer: { state: "none" }, loaded: undefined };
  if ("unlistableDir" in nearest) return { answer: { state: "unlistable", dir: nearest.unlistableDir }, loaded: undefined };
  // Two or more candidates is its own state, and the worst error here is picking one: a plugin
  // that installed the team whose name sorted first would be acting on a choice nobody made.
  if (!("path" in nearest)) return { answer: { state: "ambiguous", dir: nearest.dir, names: [...nearest.names] }, loaded: undefined };
  return readOne(nearest.path, deps);
}

function readOne(path: string, deps: Pick<WorkerDeps, "readFs">): { answer: TeamAnswer; loaded: ReadableTeamFile | undefined } {
  const loaded = loadTeamFile(path, deps.readFs);
  if (loaded.ok) return { answer: teamAnswerOf(loaded), loaded };
  return { answer: { state: loaded.kind, path: loaded.path, failure: loaded.failure }, loaded: undefined };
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
function readFailureLines(answer: TeamAnswer): string[] {
  switch (answer.state) {
    case "unreadable":
    case "invalid":
    case "refused":
      return [`${answer.path}: ${answer.failure}`];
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
export function teamAnswer(deps: Pick<WorkerDeps, "env" | "cwd" | "readFs">): TeamAnswer {
  return readTeamAnswer(deps).answer;
}

function teamAnswerOf(loaded: ReadableTeamFile): TeamAnswer {
  const team = loaded.team;
  const validation = loaded.validation;
  return {
    state: "team",
    path: loaded.path,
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
      // The two fields the schema decides for a silent file, settled here from the same constants
      // the schema's enum and the frame's default sentences read.
      enabled: member.enabled ?? MEMBER_ENABLED_DEFAULT,
      selection: member.selection ?? SELECTION_DEFAULT,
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
 * The team files the plugin knows of, and the one its surfaces show.
 *
 * The list is the directory the one resolution rule reached (D15), filtered the way
 * `listTeamFiles` filters it. It is a listing and not a switcher: a panel that could point
 * the worker at any path would read files no surface had chosen, and would show problems
 * the status line is not counting.
 */
export function teamList(deps: Pick<WorkerDeps, "env" | "cwd" | "readFs">): TeamList {
  const named = envText(deps.env, "AGENT_PROFILES_TEAM");
  if (named !== undefined) {
    const dir = dirname(named);
    return { current: named, dir, files: sortedPaths([named, ...listTeamFiles(dir, deps.readFs).map((name) => join(dir, name))]) };
  }
  const nearest = nearestTeamFile(deps.cwd, deps.readFs);
  if (nearest === undefined) return { files: [] };
  if ("path" in nearest) {
    const dir = dirname(nearest.path);
    return {
      current: nearest.path,
      dir,
      files: sortedPaths([nearest.path, ...listTeamFiles(dir, deps.readFs).map((name) => join(dir, name))]),
    };
  }
  // A directory the search could not open is listed as itself, with no files: an empty `files`
  // beside a directory means "looked, found none", and that is a claim this listing cannot make.
  if ("unlistableDir" in nearest) return { dir: nearest.unlistableDir, files: [], unreadableDir: nearest.unlistableDir };
  return { dir: nearest.dir, files: nearest.names.map((name) => join(nearest.dir, name)) };
}

/**
 * Show one member to the lead, or hide it: the only change a panel may make.
 *
 * Four things, and together they are the whole of what a save confirms. The value written is the
 * one that was asked for, edited into the file as its own text rather than as the validator's
 * normalised team, so the keys the person wrote and the order they wrote them in come back out and
 * no default the validator invented is written in. The write landed: `saveTeamFile` writes
 * atomically and reports `unchanged` when the file already held exactly those bytes, so a repeated
 * press is a no-op rather than a rewrite. The file still parses: the team this returns is the file
 * re-read and re-validated from disk, so a write whose bytes did not land cannot come back wearing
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
  const refused = (reason: string): SetMemberResult => ({ status: "refused", reason, team: teamAnswer(deps) });
  const located = resolveTeamFile(deps);
  if (located === undefined) return refused(refusalFor(teamAnswer(deps)));
  const loaded = loadTeamFile(located.path, deps.readFs);
  if (!loaded.ok) return refused(loaded.failure);
  const index = loaded.team.members.findIndex((member) => member.name === input.name);
  if (index === -1) return refused(`${input.name} is not a member of ${loaded.path}`);
  if ((loaded.team.members[index]?.enabled !== false) === input.enabled) return { status: "unchanged", team: teamAnswer(deps) };
  if (underPluginCheck(deps.env)) return refused("a plugin check writes no files");

  const document = JSON.parse(loaded.text) as { members?: Record<string, unknown>[] };
  const member = document.members?.[index];
  if (member === undefined) return refused(`${loaded.path} does not hold a member at position ${String(index)}`);
  if (input.enabled) delete member["enabled"];
  else member["enabled"] = false;
  const outcome = saveTeamFile(loaded.path, teamFileText(document), deps.writeFs);
  return {
    status: outcome.status,
    ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
    team: teamAnswer(deps),
  };
}

/**
 * What an export of the current team would carry that looks private.
 *
 * The scan runs where the host facts are, and answers in classes: a panel that held the
 * matched text would put on screen the very thing the export is not allowed to carry.
 */
export function scrubTeam(deps: WorkerDeps): ScrubAnswer {
  const none: ScrubAnswer = { fields: 0, clean: true, counts: {}, findings: [], lines: [], unavailable: [] };
  const located = resolveTeamFile(deps);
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
export function teamReadiness(deps: WorkerDeps, accepted: readonly ScrubAcceptance[]): Readiness {
  const answer = scrubTeam(deps);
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
  refresh(): Promise<WorkerStatus>;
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

  const handle: WorkerHandle = {
    status: () => status,
    check: () => runCheck(deps),
    openTeam: async () => {
      const located = resolveTeamFile(deps);
      if (located !== undefined && deps.readFs.exists(located.path)) {
        const opened = await openInWorkspace(orca, located.path);
        if (opened) return undefined;
      }
      // The tooltip's own clause, from the same switch, and not a second sentence chosen by the
      // count: a state with an empty problem list has not thereby earned the clean team's verdict
      // here either, and this line is what the person sees when there is no file to open.
      const said = barSays(status.team, status.problems.length, "");
      return `Agent Profiles: open the Agent Profiles panel in the right sidebar (${said})`;
    },
    refresh: async () => {
      try {
        const result = await runCheck(deps);
        deadCheck = undefined;
        updateItem(result.status);
        return result.status;
      } catch (error) {
        // A check that threw has to say so. Left alone, the item keeps the line it had, which for
        // a check that died on its first run means `Profiles: checking` forever - and nobody can
        // tell a crashed check apart from a pending one, which is the one thing the pending state
        // is allowed to look like.
        const reason = error instanceof Error ? error.message : String(error);
        deadCheck = reason;
        const failed = statusFrom({ state: "checkFailed", failure: reason }, [], []);
        updateItem(failed);
        orca.log(`the check failed: ${reason}`);
        return failed;
      }
    },
    calls: () => [...calls],
  };

  orca.commands.register(OPEN_TEAM_COMMAND, () => handle.openTeam());
  // The panel's side of the contract. Every answer is rebuilt from the file on disk when it
  // is asked for, so a panel that has been open since before the last save still shows what
  // the file holds; nothing here caches a team.
  orca.panels.handle(STATUS_REQUEST, () => status);
  orca.panels.handle(TEAM_LIST_REQUEST, () => teamList(deps));
  orca.panels.handle(TEAM_STATUS_REQUEST, () => answerForPanels());
  orca.panels.handle(SCRUB_REQUEST, () => scrubTeam(deps));
  orca.panels.handle(RECHECK_REQUEST, () => handle.refresh());
  orca.panels.handle(READINESS_REQUEST, (input: ReadinessInput | undefined) => teamReadiness(deps, acceptances(input)));
  orca.panels.handle(SET_MEMBER_REQUEST, (input: SetMemberInput | undefined) => {
    const name = typeof input?.name === "string" ? input.name : "";
    if (name === "" || typeof input?.enabled !== "boolean") {
      return { status: "refused", reason: "the request names no member to change", team: teamAnswer(deps) } satisfies SetMemberResult;
    }
    const result = setMemberEnabled(deps, { name, enabled: input.enabled });
    // Only a write that landed on a readable file is a change to announce: the answer carries the
    // path precisely in that state, so the event can never name a file the worker did not read.
    if (result.status !== "refused" && result.team.state === "team") {
      // Open panels re-read rather than keeping the answer they were given.
      orca.panels.post(TEAM_CHANGED_EVENT, { path: result.team.path, reason: result.status });
    }
    return result;
  });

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

/**
 * Open `path` in whichever Orca workspace contains it.
 *
 * `editor.open` needs a workspace id, and `workspace.list` is the only way a worker has of
 * finding one (amendment 17). The longest matching workspace wins, because a folder inside
 * another folder's workspace belongs to the nearer one. A file no workspace contains comes
 * back `false`, and the caller falls back to naming the panel.
 */
async function openInWorkspace(orca: OrcaWorkerApi, path: string): Promise<boolean> {
  const directory = path.slice(0, path.lastIndexOf("/") + 1).replace(/\/$/, "");
  try {
    const listed = await orca.host.call("workspace.list", undefined);
    const match = listed.workspaces
      .filter((row) => row.kind === "folder" || row.kind === "worktree")
      .filter((row) => directory === row.path.replace(/\/$/, "") || directory.startsWith(`${row.path.replace(/\/$/, "")}/`))
      .sort((a, b) => b.path.length - a.path.length)[0];
    if (match === undefined) return false;
    await orca.host.call("editor.open", { workspaceId: match.id, path: path.slice(match.path.replace(/\/$/, "").length + 1) });
    return true;
  } catch (error) {
    orca.log(`could not open the team file in a workspace: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** The production deps: the real filesystem, the real environment, the real roots. */
export function productionDeps(moduleUrl: string = import.meta.url): WorkerDeps {
  let cached: Uint8Array | undefined;
  let skillCached: Uint8Array | undefined;
  let cliCached: Uint8Array | undefined;
  return {
    env: process.env,
    cwd: process.cwd(),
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
