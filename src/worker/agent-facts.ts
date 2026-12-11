// How the worker learns what this host's agents offer, behind the `HostFacts`
// interface the schema defines.
//
// Three agents have model sources: `pi` lists with `pi --list-models` and names its
// effort levels on the `--thinking` line of `pi --help`; its RPC `get_available_models`
// command adds each model's `reasoning` flag and `thinkingLevelMap`, which narrow those
// levels per model; `antigravity` lists with
// `agy models`, which folds an effort into listed ids as a `-low`, `-medium`, `-high`
// or `-xhigh` suffix; `claude` lists nothing at all, so it is `unlistable` and its
// efforts are the `--effort` levels `claude --help` prints. Any other installed agent
// has no listing either: it is `unlistable`, not `failed`, because nothing failed -
// it simply has no list to read. Its efforts are the levels its own `--help` prints.
// No effort vocabulary is a constant here: every list is what a binary said when
// asked. The one fixed rule is how pi reads a `thinkingLevelMap` (pi's
// `docs/models.md`, "Map thinking levels"): `null` hides a level, a level left out
// keeps its default for `off` through `high`, and `xhigh` and `max` are offered only
// when the map gives them a string.
//
// `failed` and `unlistable` are never interchangeable. `unlistable` answers the
// question with "this agent lists nothing"; `failed` means the question could not be
// asked, which keeps profiles `unverified` instead of silently allowing them. An
// effort answer of `"unknown"` means nothing said, never `[]`: `[]` asserts that the
// model accepts no effort levels at all.
//
// The whole host is asked once into one plain snapshot: every command runs through
// the CLI layer asynchronously with a timeout, so a slow binary stalls nothing - the
// old synchronous gather would have blocked every panel request. The worker caches
// the snapshot, asks it when it loads and when the owner presses Check again, and
// builds its `HostFacts` from it. Commands are named directly here - `pi`, `agy`,
// `claude`, and the resolved Orca CLI - and the runner is injectable, so tests run
// the fakes in `dev/fake-cli.ts` and nothing reaches this machine's agents.

import { userInfo } from "node:os";
import { delimiter } from "node:path";

import {
  noExitText,
  readEnvelope,
  resolveOrcaCli,
  runCliAsync,
  stderrText,
  type CliResult,
  type Env,
} from "../shared/cli.ts";
import { isTestMode } from "../shared/paths-node.ts";
import { slotValue } from "../shared/slots.ts";
import type { HostFacts, HostFactsAnswer, ModelListing } from "../shared/schema.ts";
import type { AgentChoice, AgentChoices } from "../shared/protocol.ts";

/** Runs one agent command and reports what came back. Injectable so tests run the fakes. */
export type AsyncCommandRunner = (command: string, args: readonly string[], input?: string) => Promise<CliResult>;

/** How long one host command may take before it is killed and reported as timed out. */
export const HOST_COMMAND_TIMEOUT_MS = 15_000;

/** What a gather runs with when the caller does not supply its own. */
export type AgentFactsSource = {
  /** The env the commands run under and the Orca CLI resolves from; `process.env` when absent. */
  env?: Env;
  /** What spawns each command; `runCliAsync` with the timeout when absent. */
  run?: AsyncCommandRunner;
  /** The per-command timeout of the default runner; `HOST_COMMAND_TIMEOUT_MS` when absent. */
  timeoutMs?: number;
  /** The `PATH` the owner's interactive shell sets, or undefined when it cannot be read;
   *  `readShellPath` when absent. */
  shellPath?: (env: Env) => Promise<string | undefined>;
};

/** How long the owner's shell may take to print its `PATH`. */
export const SHELL_PATH_TIMEOUT_MS = 5_000;

/** The marker that sets the shell's `PATH` apart from whatever its startup files print. */
const SHELL_PATH_MARKER = "__AGENT_PROFILES_PATH__=";

/**
 * The `PATH` an interactive login shell of the owner's `$SHELL`, else their login shell, sets, or undefined when
 * it cannot be read. Agents install into directories that shell startup files put on
 * `PATH` (pi's installer adds `~/.pi/agent/bin` from `.bashrc`, behind the interactive
 * guard), and a worker started by a service manager inherits none of them. Orca builds
 * the `PATH` of its own agent sessions the same way, so this finds what Orca launches.
 * Under `APS_TESTING` nothing is asked: a test names its stand-ins on the env's `PATH`.
 */
export async function readShellPath(env: Env): Promise<string | undefined> {
  if (isTestMode()) return undefined;
  const shell = env["SHELL"] ?? loginShell();
  if (shell === undefined || !shell.startsWith("/")) return undefined;
  const result = await runCliAsync(shell, ["-ilc", `printf '\\n${SHELL_PATH_MARKER}%s\\n' "$PATH"`], {
    env,
    timeoutMs: SHELL_PATH_TIMEOUT_MS,
  });
  if (result.exit !== 0) return undefined;
  const line = result.stdout.split(/\r?\n/).find((each) => each.startsWith(SHELL_PATH_MARKER));
  const path = line?.slice(SHELL_PATH_MARKER.length).trim();
  return path === undefined || path === "" ? undefined : path;
}

/** The account's login shell from the password database, for a worker whose env carries no `SHELL`. */
function loginShell(): string | undefined {
  try {
    return userInfo().shell ?? undefined;
  } catch {
    return undefined;
  }
}

/** `first`, then every entry of `second` that `first` lacks, in order and without repeats. */
export function mergePath(first: string | undefined, second: string | undefined): string {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const entry of [...(first ?? "").split(delimiter), ...(second ?? "").split(delimiter)]) {
    if (entry === "" || seen.has(entry)) continue;
    seen.add(entry);
    merged.push(entry);
  }
  return merged.join(delimiter);
}

/** The executable an agent id answers to. The id itself, except for `antigravity`. */
export function agentCommand(agent: string): string {
  return agent === "antigravity" ? "agy" : agent;
}

/** An agent id safe to name as a command: a lower-case word, never a path and never a name with spaces. */
function runnableAgentId(agent: string): boolean {
  return /^[a-z][a-z0-9_-]*$/.test(agent);
}

/**
 * The reason a command that did not answer cleanly gives: how it ended, and the
 * trimmed stderr it printed, which carries the cause an owner can act on.
 */
export function commandFailure(where: string, result: CliResult): string {
  const said = stderrText(result);
  const how = result.exit === null ? noExitText(result) : `exited ${result.exit}`;
  return said === "" ? `${where} ${how}` : `${where} ${how}: ${said}`;
}

/** Run one command where a throw is just another way the command failed to answer. */
async function attempt(run: AsyncCommandRunner, command: string, args: readonly string[], input?: string): Promise<CliResult> {
  try {
    return await run(command, args, input);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { exit: null, stdout: "", stderr: reason, spawnError: "ERROR" };
  }
}

/**
 * The progress line `agy models` prints: observed on stderr when stdout is not a
 * TTY, and on stdout when it is. The parser skips the line wherever it appears in
 * stdout; stderr is never parsed at all.
 */
const AGY_PROGRESS = /^Fetching available models\.{3}$/;

/** The effort suffixes `agy models` folds into listed ids. */
const AGY_EFFORT_SUFFIXES = ["-low", "-medium", "-high", "-xhigh"] as const;

/**
 * The `--effort` level names from a CLI's `--help` text, or null when it names none.
 * Only an option definition counts: a line that starts, after indentation and an
 * optional short flag (`-e, `), with `--effort`. The list sits in parentheses on
 * that line or on a continuation line under it, separated by pipes or commas, and
 * holds at least two names. Null answers `"unknown"`, never an empty set.
 */
export function parseEffortNames(helpText: string): string[] | null {
  const lines = helpText.split(/\r?\n/);
  for (const [at, line] of lines.entries()) {
    if (!/^\s*(?:-[A-Za-z],\s*)?--effort\b/.test(line)) continue;
    // This line, then continuation lines until the next option starts.
    const candidates = [line];
    for (const next of lines.slice(at + 1, at + 3)) {
      if (/^\s*-/.test(next) || next.trim() === "") break;
      candidates.push(next);
    }
    for (const candidate of candidates) {
      for (const group of candidate.matchAll(/\(([^()]*)\)/g)) {
        const names = group[1]!.split(/[|,]/).map((name) => name.trim());
        if (names.length >= 2 && names.every((name) => /^[a-z]+$/.test(name))) return names;
      }
    }
  }
  return null;
}

/**
 * The `--thinking` effort names from `pi --help` output: the level list follows the
 * colon on that line. Returns null when no line carries the list; callers answer
 * `"unknown"` then, never an empty set.
 */
export function parsePiEffortNames(helpText: string): string[] | null {
  for (const line of helpText.split(/\r?\n/)) {
    if (!line.includes("--thinking")) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const names = line
      .slice(colon + 1)
      .split(",")
      .map((name) => name.trim())
      .filter((name) => /^[a-z]+$/.test(name));
    if (names.length > 0) return names;
  }
  return null;
}

/**
 * Parse `pi --list-models` output: a whitespace-separated table whose header names
 * the columns. `provider` and `model` join into the id; `thinking` is read as a
 * yes/no capability flag and nothing else - its cell text is never an effort name.
 * Returns the ids and the flag, or null when the text is not such a table, which
 * the caller reports as `failed`, not as an empty listing.
 */
export function parsePiModels(stdout: string): { models: string[]; thinking: Record<string, boolean> } | null {
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length < 2) return null;
  const header = lines[0]!.trim().split(/\s+/).map((cell) => cell.toLowerCase());
  const providerAt = header.indexOf("provider");
  const modelAt = header.indexOf("model");
  const thinkingAt = header.indexOf("thinking");
  if (providerAt < 0 || modelAt < 0) return null;

  const models: string[] = [];
  const thinking: Record<string, boolean> = {};
  for (const line of lines.slice(1)) {
    const cells = line.trim().split(/\s+/);
    if (cells.length <= Math.max(providerAt, modelAt)) continue;
    const provider = cells[providerAt]!;
    const model = cells[modelAt]!;
    if (provider === "" || model === "") continue;
    const id = `${provider}/${model}`;
    if (!models.includes(id)) models.push(id);
    if (thinkingAt >= 0 && cells.length > thinkingAt) {
      const cell = cells[thinkingAt]!.toLowerCase();
      if (cell === "yes" || cell === "no") {
        // Last answer for a repeated id wins; the column is a flag, not a list.
        thinking[id] = cell === "yes";
      }
    }
  }
  if (models.length === 0) return null;
  return { models, thinking };
}

/** How pi starts for one RPC question: no session file is written and no extension loads. */
export const PI_RPC_ARGS = ["--mode", "rpc", "--no-session", "--no-extensions"] as const;

/** The one RPC command sent on stdin; pi answers it and exits when stdin closes. */
export const PI_RPC_MODELS_INPUT = `${JSON.stringify({ id: "agent-profiles", type: "get_available_models" })}\n`;

/** What pi's model record says about thinking: whether it reasons, and its level map. */
export type PiThinking = { reasoning: boolean; levelMap: Record<string, string | null> };

/**
 * Parse pi's RPC answer to `get_available_models`: one JSON object per line, of which
 * the `response` line for that command carries every model record. Returns each
 * `provider/id` with its thinking facts, or null when no such answer is present.
 */
export function parsePiRpcModels(stdout: string): Record<string, PiThinking> | null {
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trimStart().startsWith("{")) continue;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    const answer = message as { type?: unknown; command?: unknown; success?: unknown; data?: { models?: unknown } };
    if (answer.type !== "response" || answer.command !== "get_available_models" || answer.success !== true) continue;
    const models = answer.data?.models;
    if (!Array.isArray(models)) return null;
    const facts: Record<string, PiThinking> = {};
    for (const entry of models) {
      const record = entry as { provider?: unknown; id?: unknown; reasoning?: unknown; thinkingLevelMap?: unknown };
      if (typeof record.provider !== "string" || typeof record.id !== "string") continue;
      const levelMap: Record<string, string | null> = {};
      const map = record.thinkingLevelMap;
      if (typeof map === "object" && map !== null) {
        for (const [level, value] of Object.entries(map)) {
          if (typeof value === "string" || value === null) levelMap[level] = value;
        }
      }
      facts[`${record.provider}/${record.id}`] = { reasoning: record.reasoning === true, levelMap };
    }
    return facts;
  }
  return null;
}

/** The levels pi offers only when a model's map names them with a string (pi's `docs/models.md`). */
const PI_OPT_IN_LEVELS = new Set(["xhigh", "max"]);

/** The `--help` levels one pi model accepts, read through its `reasoning` flag and `thinkingLevelMap`. */
export function piModelEfforts(levels: readonly string[], thinking: PiThinking): string[] {
  if (!thinking.reasoning) return [];
  return levels.filter((level) => {
    const value = thinking.levelMap[level];
    if (value === null) return false;
    return PI_OPT_IN_LEVELS.has(level) ? typeof value === "string" : true;
  });
}

/**
 * Parse `agy models` output. The leading `Fetching available models...` progress
 * line is skipped wherever it appears, and entries are `id<TAB>label`: an id ending
 * in `-low`, `-medium`, `-high` or `-xhigh` folds into the base id plus that
 * accepted effort rather than becoming a separate model id. Returns the base ids
 * and the folded efforts, or null when the text holds no entries or an entry the
 * shape does not explain, which the caller reports as `failed`.
 */
export function parseAgyModels(stdout: string): { models: string[]; efforts: Record<string, string[]> } | null {
  const models: string[] = [];
  const efforts: Record<string, string[]> = {};

  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    if (AGY_PROGRESS.test(line)) continue;
    const [idPart] = line.split("\t");
    const id = (idPart ?? "").trim();
    if (id === "" || !/^[\w][\w.+/:-]*$/.test(id)) return null;

    let base = id;
    let suffix: string | undefined;
    for (const candidate of AGY_EFFORT_SUFFIXES) {
      if (id.length > candidate.length && id.endsWith(candidate)) {
        base = id.slice(0, -candidate.length);
        suffix = candidate.slice(1);
        break;
      }
    }
    if (!models.includes(base)) models.push(base);
    if (suffix !== undefined) {
      const seen = efforts[base] ?? [];
      if (!seen.includes(suffix)) seen.push(suffix);
      efforts[base] = seen;
    }
  }

  if (models.length === 0) return null;
  return { models, efforts };
}

/** The agent ids in an `orca-ide agent installed --json` result, or null. */
export function parseInstalledAgents(result: unknown): string[] | null {
  if (typeof result !== "object" || result === null) return null;
  const agents = (result as { agents?: unknown }).agents;
  if (!Array.isArray(agents)) return null;
  const ids: string[] = [];
  for (const entry of agents) {
    if (typeof entry !== "object" || entry === null) return null;
    const id = (entry as { id?: unknown }).id;
    if (typeof id !== "string" || id.trim() === "") return null;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** What one installed agent answered, kept plain so the snapshot is data. */
export type AgentRecord = {
  /** The model listing, or why it could not be read. Agents with no listing command are `unlistable`. */
  listing: ModelListing;
  /** The pi table's `thinking` column per id; absent when the agent is not pi or the table had no column. */
  thinking?: Record<string, boolean>;
  /** pi's RPC thinking facts per id; absent when the agent is not pi or the RPC question had no answer. */
  piThinking?: Record<string, PiThinking>;
  /** The efforts each antigravity base id's suffixed entries carried. */
  suffixEfforts?: Record<string, string[]>;
  /** The effort names that agent's own `--help` printed, or null when it printed none. */
  helpEfforts: string[] | null;
};

/** One plain snapshot of everything this host was asked. */
export type AgentFactsSnapshot = {
  /** Agent ids `orca-ide agent installed --json` reported. */
  installedAgents: string[];
  /** One record per installed agent, keyed by the id Orca reported. */
  agents: Record<string, AgentRecord>;
};

/** A gather that ran and could not ask the question at all: the command's own reason. */
export type GatherFailure = { reason: string };

/** Read one installed agent's listing and its `--help` efforts, both at once. */
async function readAgent(run: AsyncCommandRunner, agent: string): Promise<AgentRecord> {
  const command = agentCommand(agent);
  const listingArgs = agent === "pi" ? ["--list-models"] : agent === "antigravity" ? ["models"] : undefined;

  const [listingResult, helpResult, rpcResult] = await Promise.all([
    listingArgs === undefined ? undefined : attempt(run, command, listingArgs),
    runnableAgentId(agent) ? attempt(run, command, ["--help"]) : undefined,
    agent === "pi" ? attempt(run, command, PI_RPC_ARGS, PI_RPC_MODELS_INPUT) : undefined,
  ]);

  let listing: ModelListing = { state: "unlistable" };
  let thinking: Record<string, boolean> | undefined;
  let suffixEfforts: Record<string, string[]> | undefined;
  if (listingResult !== undefined && listingArgs !== undefined) {
    const where = `${command} ${listingArgs.join(" ")}`;
    if (listingResult.exit !== 0) {
      listing = { state: "failed", reason: commandFailure(where, listingResult) };
    } else if (agent === "pi") {
      const table = parsePiModels(listingResult.stdout);
      listing =
        table === null
          ? { state: "failed", reason: `${where} produced no parseable table` }
          : { state: "listed", models: table.models };
      thinking = table?.thinking;
    } else {
      const table = parseAgyModels(listingResult.stdout);
      listing =
        table === null
          ? { state: "failed", reason: `${where} produced no parseable entries` }
          : { state: "listed", models: table.models };
      suffixEfforts = table?.efforts;
    }
  }

  let helpEfforts: string[] | null = null;
  if (helpResult !== undefined && helpResult.exit === 0) {
    helpEfforts =
      agent === "pi"
        ? parsePiEffortNames(helpResult.stdout)
        : agent === "antigravity" || agent === "claude"
          ? parseEffortNames(helpResult.stdout)
          : (parseEffortNames(helpResult.stdout) ?? parsePiEffortNames(helpResult.stdout));
  }

  const record: AgentRecord = { listing, helpEfforts };
  if (thinking !== undefined) record.thinking = thinking;
  if (suffixEfforts !== undefined) record.suffixEfforts = suffixEfforts;
  // The RPC answer only narrows efforts: without it pi's models keep the `--help` levels.
  const piThinking = rpcResult !== undefined && rpcResult.exit === 0 ? parsePiRpcModels(rpcResult.stdout) : null;
  if (piThinking !== null) record.piThinking = piThinking;
  return record;
}

/**
 * Ask the host once: the installed-agent list from the Orca CLI, then every
 * installed agent's listing and `--help`, all concurrently and each under a timeout.
 *
 * A failed installed-agent list is a failure of the whole gather: `installedAgents`
 * has no third state, and an empty list would read as "nothing is installed", a
 * broken CLI turned into refusals. A per-agent listing failure is kept in that
 * agent's record as `failed`, because it is an answer about that agent, not about
 * the gather.
 */
export async function gatherAgentFacts(source: AgentFactsSource = {}): Promise<AgentFactsSnapshot | GatherFailure> {
  const given = source.env ?? process.env;
  // The worker's own `PATH` comes first; the shell's adds the directories agents install into.
  const env: Env = { ...given, PATH: mergePath(given["PATH"], await (source.shellPath ?? readShellPath)(given)) };
  const run: AsyncCommandRunner =
    source.run ??
    ((command, args, input) =>
      runCliAsync(command, args, { env, input, timeoutMs: source.timeoutMs ?? HOST_COMMAND_TIMEOUT_MS }));

  let orcaCli: string;
  try {
    orcaCli = resolveOrcaCli(env);
  } catch (error) {
    // No Orca CLI at all is a failed gather, not a thrown surprise: callers pass
    // the failure's reason to `validateTeam`, and every host rule stays unverified.
    if (error instanceof Error) return { reason: error.message };
    throw error;
  }

  const args = ["agent", "installed", "--json"];
  const envelope = readEnvelope(args, await attempt(run, orcaCli, args));
  if (envelope.ok === false) return { reason: envelope.reason };
  const installed = parseInstalledAgents(envelope.result);
  if (installed === null) return { reason: "orca-ide agent installed --json answered without an agents list" };

  const agents: Record<string, AgentRecord> = {};
  await Promise.all(
    installed.map(async (agent) => {
      agents[agent] = await readAgent(run, agent);
    }),
  );
  return { installedAgents: installed, agents };
}

/**
 * The `HostFacts` the validator consumes, built from one snapshot. Every answer is
 * what a command said when the snapshot was taken; nothing here runs a command.
 *
 * An agent the snapshot has no record for lists nothing and says nothing about
 * efforts: it is `unlistable`, never `failed`, because nothing failed - it has no
 * listing to read. Values are compared the way the validator compares them, through
 * `slotValue`, since team-file strings arrive untrimmed.
 */
export function hostFactsFrom(snapshot: AgentFactsSnapshot): HostFacts {
  const recordFor = (agent: string): AgentRecord | undefined => snapshot.agents[slotValue("agent", agent) ?? ""];
  return {
    installedAgents: snapshot.installedAgents,
    modelListing(agent) {
      const record = recordFor(agent);
      return record === undefined ? { state: "unlistable" } : record.listing;
    },
    effortsFor(agent, model) {
      const wanted = slotValue("agent", agent);
      const record = wanted === undefined ? undefined : recordFor(wanted);
      if (record === undefined) return "unknown";
      const name = slotValue("model", model) ?? "";
      if (wanted === "pi") {
        if (record.listing.state !== "listed") return "unknown";
        const thinking = record.thinking?.[name];
        if (thinking === undefined) return "unknown";
        if (!thinking) return []; // the table says this model takes no effort levels
        if (record.helpEfforts === null) return "unknown";
        const facts = record.piThinking?.[name];
        return facts === undefined ? record.helpEfforts : piModelEfforts(record.helpEfforts, facts);
      }
      if (wanted === "antigravity") {
        if (record.listing.state !== "listed") return "unknown";
        if (!record.listing.models.includes(name)) return "unknown";
        const folded = record.suffixEfforts?.[name];
        if (folded !== undefined) return folded;
        // A bare id among suffixed ones: the listing encodes efforts as suffixes and
        // gave this id none, so nothing has been said about it.
        if (record.suffixEfforts !== undefined && Object.keys(record.suffixEfforts).length > 0) return "unknown";
        // No listed id carries a suffix at all: the `--effort` levels `agy --help`
        // printed, or the silence when it printed none.
        return record.helpEfforts ?? "unknown";
      }
      return record.helpEfforts ?? "unknown";
    },
  };
}

/** Why the cached answers are absent rather than merely not yet asked for. */
const NEVER_ASKED = "the agent facts have not been gathered";
const UNDER_CHECK = "a plugin check starts no commands, so the host was never asked";

/**
 * The worker's cache of one snapshot. It gathers when asked to refresh, joins a
 * gather already running rather than starting a second one, and answers every other
 * request from the cache - waiting for the gather a request raced up behind.
 */
export type AgentFactsStore = {
  /** Host facts for a validation: the cached snapshot, or the gather's reason, or
   *  `undefined` when nothing has been asked (which leaves every host rule unverified). */
  facts(): Promise<HostFactsAnswer>;
  /** Start a gather now, or join the one running, and settle with its outcome. */
  refresh(): Promise<AgentFactsSnapshot | GatherFailure>;
  /** The same outcome in the `agentChoices` answer's shape. */
  choices(): Promise<AgentChoices>;
};

export function createAgentFactsStore(source: AgentFactsSource & { underGuard?: boolean } = {}): AgentFactsStore {
  let settled: AgentFactsSnapshot | GatherFailure | undefined;
  let running: Promise<AgentFactsSnapshot | GatherFailure> | undefined;

  const refresh = (): Promise<AgentFactsSnapshot | GatherFailure> => {
    if (source.underGuard === true) return Promise.resolve({ reason: UNDER_CHECK });
    if (running === undefined) {
      running = gatherAgentFacts(source)
        .then((outcome) => {
          settled = outcome;
          return outcome;
        })
        .catch((error: unknown) => {
          // The gather swallows command failures into reasons; a throw here is a bug
          // surfacing, and it is reported as a failed gather rather than left to reject.
          const failure = { reason: error instanceof Error ? error.message : String(error) };
          settled = failure;
          return failure;
        })
        .finally(() => {
          running = undefined;
        });
    }
    return running;
  };

  /** The outcome a request reads now, waiting for a gather it raced up behind. */
  const outcome = async (): Promise<AgentFactsSnapshot | GatherFailure | undefined> => {
    if (source.underGuard === true) return settled;
    if (running !== undefined) return await running;
    return settled;
  };

  return {
    refresh,
    async facts() {
      const last = await outcome();
      if (last === undefined) return undefined;
      return "reason" in last ? last : hostFactsFrom(last);
    },
    async choices() {
      const last = await outcome();
      if (last === undefined) return { state: "failed", reason: source.underGuard === true ? UNDER_CHECK : NEVER_ASKED };
      if ("reason" in last) return { state: "failed", reason: last.reason };
      const facts = hostFactsFrom(last);
      return {
        state: "ready",
        agents: last.installedAgents.map((agent) => {
          const record = last.agents[agent];
          const entry: AgentChoice = {
            agent,
            models:
              record === undefined
                ? "unlistable"
                : record.listing.state === "listed"
                  ? record.listing.models
                  : record.listing.state === "failed"
                    ? { failure: record.listing.reason }
                    : "unlistable",
            efforts: agentEfforts(agent, record),
          };
          const modelEfforts = listedModelEfforts(facts, agent, record);
          if (modelEfforts !== undefined) entry.modelEfforts = modelEfforts;
          return entry;
        }),
      };
    },
  };
}

/**
 * The efforts each listed model accepts, where the host says, so a picker offers what
 * validation accepts. A model whose answer is `"unknown"` is left out.
 */
function listedModelEfforts(facts: HostFacts, agent: string, record: AgentRecord | undefined): Record<string, string[]> | undefined {
  if (record === undefined || record.listing.state !== "listed") return undefined;
  const efforts: Record<string, string[]> = {};
  for (const model of record.listing.models) {
    const answer = facts.effortsFor(agent, model);
    if (answer !== "unknown") efforts[model] = answer;
  }
  return Object.keys(efforts).length > 0 ? efforts : undefined;
}

/** The effort levels to offer for one agent: what its `--help` printed, or what its listing encoded. */
function agentEfforts(agent: string, record: AgentRecord | undefined): string[] | null {
  if (record === undefined) return null;
  if (record.helpEfforts !== null) return record.helpEfforts;
  if (agent === "antigravity" && record.suffixEfforts !== undefined) {
    // No --help levels: the suffixes the listing itself carried are the answer.
    const seen: string[] = [];
    for (const efforts of Object.values(record.suffixEfforts)) {
      for (const effort of efforts) if (!seen.includes(effort)) seen.push(effort);
    }
    return seen.length > 0 ? seen : null;
  }
  return null;
}
