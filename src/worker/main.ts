// The worker: the status bar item, the check behind it, and the guard that keeps
// `orca-ide plugin check` from touching anything.
//
// The worker is Orca's background half, with no UI of its own. It starts when the plugin is
// enabled and is kept running while it stays enabled, which is what lets it own the status
// bar item and the MCP health check with no panel open.
//
// The status line is S6's whole user-visible surface, and it is deliberately small:
// `Profiles: checking` until the first check finishes, then `Profiles: OK` or
// `Profiles: N` where N is the count of problems. Three things count as problems, and only
// three:
//
//   - a structure issue in the resolved team file, which is the layer save refuses on;
//   - a stable copy of the MCP server that could not be installed;
//   - a stable copy that does not answer `initialize`.
//
// An unverified host rule and an `incomplete` entry are **not** problems here. The status
// bar is a read-only surface, and amendment 2 keeps unverified facts from blocking
// read-only surfaces: an owner on a machine that is not the one a team was written on would
// otherwise be told their team is broken when nothing about it is. The panel shows those
// entries under `held`, which is where a non-blocking fact belongs.
//
// Under `plugin check` nothing is written and no child is started (D29). Orca loads the
// worker into a mock host to check the plugin, and a worker that installed its MCP server or
// ran a probe at that moment would be changing the host during a check - and a check has to
// be runnable anywhere, including a CI box with no Orca data and no `~/.orca` at all. The
// guard reads the environment variables Orca and the dev harness set; the same refusal is
// asserted again inside the write path, so "the worker skipped it" and "the writer would
// have refused it" are two independent facts.

import { hostname, userInfo } from "node:os";

import type { OrcaWorkerApi } from "orca/worker";

import type { Env } from "../shared/cli.ts";
import { defaultRoots, resolveStableServerPath, type PathRoots } from "../shared/paths-node.ts";
import { gateIssues } from "../shared/schema.ts";
import { bundledServerBytes, installStableCopy, probeStableServer, type Ownership, type ProbeResult } from "./mcp-copy.ts";
import { bundledSkillBytes, bundledTeamCliBytes, installSkillSet, installTeamCli } from "./skill-copy.ts";
import { nodeWriteFs, type WriteFs } from "./fs-writer.ts";
import { loadTeamFile, nearestTeamFile, nodeReadFs, type LoadedTeamFile, type ReadFs } from "./teams.ts";

/** The item `contributes.statusBarItems` declares, and the only one this worker updates. */
export const STATUS_BAR_ID = "status";
/** The command `contributes.commands` declares, wired to the item's `command` field. */
export const OPEN_TEAM_COMMAND = "agent-profiles.openTeam";
/** The panel request that reads the status line's data. S8 moves it into `shared/protocol.ts`. */
export const STATUS_REQUEST = "agent-profiles.status";
/** The panel request that reads the resolved team file and what the validator said of it. */
export const TEAM_STATUS_REQUEST = "agent-profiles.teamStatus";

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

/** What the status line shows. */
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

/** The status before any check has run. */
export function checkingStatus(): WorkerStatus {
  return {
    text: "Profiles: checking",
    tone: "neutral",
    tooltip: "Agent Profiles is checking the team file and the MCP server copy",
    problems: [],
    checked: false,
    hostFactsUnavailable: [],
  };
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? "" : "s"}`;
}

/** The status a finished check produces. The count *is* the number of problems. */
export function statusFrom(problems: readonly string[], teamFile: string | undefined, hostFactsUnavailable: readonly string[]): WorkerStatus {
  const named = hostFactsUnavailable.length === 0 ? "" : ` (host facts unavailable: ${hostFactsUnavailable.join(", ")})`;
  const where = teamFile ?? "no team file";
  const said = problems.length === 0 ? `no problems${named}` : `${plural(problems.length, "problem")}${named}`;
  const open = problems.length === 0 ? "" : " Open the Agent Profiles panel in the right sidebar.";
  return {
    text: problems.length === 0 ? "Profiles: OK" : `Profiles: ${String(problems.length)}`,
    tone: problems.length === 0 ? "success" : "warning",
    tooltip: `Agent Profiles: ${said}.${open} Team file: ${where}`,
    problems: [...problems],
    checked: true,
    ...(teamFile === undefined ? {} : { teamFile }),
    hostFactsUnavailable: [...hostFactsUnavailable],
  };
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
  team: LoadedTeamFile | undefined;
  /** The stable copy's path, whether or not anything was written to it. */
  stablePath?: string;
  /** What installing the stable copy did, or `skipped: plugin check` under the guard. */
  install: { status: string; reason?: string };
};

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

  const located = resolveTeamFile(deps);
  let team: LoadedTeamFile | undefined;
  if (located !== undefined) {
    const loaded = loadTeamFile(located.path, deps.readFs);
    if (loaded.ok) {
      team = loaded;
      for (const issue of gateIssues(loaded.validation, "save")) {
        problems.push(`${issue.path}: ${issue.message}`);
      }
    } else if (envText(deps.env, "AGENT_PROFILES_TEAM") !== undefined) {
      // A team file the owner pointed at by name and that cannot be read is a problem. One
      // that was never named is an empty state, not a fault: a plugin with no team yet has
      // nothing broken about it.
      problems.push(`${loaded.path}: ${loaded.failure}`);
    }
  }

  // Under the guard the stable copy's path is never even resolved. A check runs wherever it
  // is run, including a machine with no Orca data, and a worker that resolved - let alone
  // wrote - a path under the real `~/.orca` during a check would make `plugin check` a
  // state-changing command.
  if (underPluginCheck(deps.env)) {
    return { status: statusFrom(problems, team?.path, host.unavailable), team, install: { status: "skipped: plugin check" } };
  }

  let stablePath: string;
  try {
    stablePath = resolveStableServerPath(deps.roots);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    problems.push(`the stable copy could not be located: ${reason}`);
    return { status: statusFrom(problems, team?.path, host.unavailable), team, install: { status: "failed", reason } };
  }

  try {
    const install = installStableCopy({ server: deps.serverBytes(), ownership: PLUGIN_OWNERSHIP, path: stablePath, fs: deps.writeFs });
    if (install.status === "refused") {
      problems.push(`${stablePath}: ${install.reason ?? "the stable copy could not be installed"}`);
      return { status: statusFrom(problems, team?.path, host.unavailable), team, stablePath, install: { status: install.status, reason: install.reason } };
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
    return { status: statusFrom(problems, team?.path, host.unavailable), team, stablePath, install: { status: install.status, reason: install.reason } };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    problems.push(`${stablePath}: the stable copy could not be installed: ${reason}`);
    return { status: statusFrom(problems, team?.path, host.unavailable), team, stablePath, install: { status: "failed", reason } };
  }
}

/** One member as the panel reads it. */
export type TeamStatusMember = {
  name: string;
  enabled: boolean;
  selection: string;
  whenToUse: string;
  notFor: string;
  writes: boolean;
};

/** The team a panel shows: the resolved file's members and what the validator said. */
export type TeamStatus = {
  path?: string;
  failure?: string;
  team?: string;
  lead?: string;
  members: TeamStatusMember[];
  problems: string[];
  /** Entries held back from the destructive paths, named here and counted nowhere. */
  held: { path: string; message: string }[];
};

export function teamStatus(deps: WorkerDeps): TeamStatus {
  const empty: TeamStatus = { members: [], problems: [], held: [] };
  const located = resolveTeamFile(deps);
  if (located === undefined) return empty;
  const loaded = loadTeamFile(located.path, deps.readFs);
  if (!loaded.ok) return { ...empty, path: loaded.path, failure: loaded.failure, problems: [loaded.failure] };
  const team = loaded.team;
  return {
    path: loaded.path,
    team: team.team.name,
    lead: team.lead.name,
    members: team.members.map((member) => ({
      name: member.name,
      enabled: member.enabled !== false,
      selection: member.selection ?? "auto",
      whenToUse: member.whenToUse ?? "",
      notFor: member.notFor ?? "",
      writes: member.writes === true,
    })),
    problems: gateIssues(loaded.validation, "save").map((issue) => `${issue.path}: ${issue.message}`),
    held: loaded.validation.unverified.map((entry) => ({ path: entry.path, message: entry.message })),
  };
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

  const updateItem = (next: WorkerStatus): void => {
    status = next;
    const params = { id: STATUS_BAR_ID, text: next.text, tone: next.tone, tooltip: next.tooltip };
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
      const said = status.problems.length === 0 ? "no problems" : plural(status.problems.length, "problem");
      return `Agent Profiles: open the Agent Profiles panel in the right sidebar (${said})`;
    },
    refresh: async () => {
      const result = await runCheck(deps);
      updateItem(result.status);
      return result.status;
    },
    calls: () => [...calls],
  };

  orca.commands.register(OPEN_TEAM_COMMAND, () => handle.openTeam());
  orca.panels.handle(STATUS_REQUEST, () => status);
  orca.panels.handle(TEAM_STATUS_REQUEST, () => teamStatus(deps));

  orca.log(
    underPluginCheck(deps.env)
      ? "worker started under plugin check: nothing will be written and no server will be started"
      : "worker started",
  );
  updateItem(status);
  // Activation must not leave a rejection behind: `orca-ide plugin check` collects stray
  // unhandled rejections and reports them as issues against the plugin, so a first check that
  // fails has to surface on the status line, which is where an owner would look for it.
  handle.refresh().catch((error: unknown) => {
    orca.log(`the first check failed: ${error instanceof Error ? error.message : String(error)}`);
  });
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
