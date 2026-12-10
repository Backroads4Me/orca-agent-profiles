// How the plugin learns what each agent offers, behind the `HostFacts` interface
// the schema defines (brief 297-303, amendments 3 and 57).
//
// Three agents have sources: `pi` lists models with `pi --list-models`, effort
// names come from the `--thinking` line of `pi --help`, and the table's `thinking`
// column is a yes/no capability flag only. `antigravity` lists with `agy models`,
// which prints a progress notice (on stderr when piped, on stdout at a terminal) and
// entries of `id<TAB>label` on stdout, with the effort sometimes folded into the id
// as a `-low`, `-medium`, `-high` or `-xhigh` suffix. Its efforts are the suffixes
// its listed ids carry and nothing else: a base id with no suffixed entry answers
// `"unknown"`; when no listed id carries a suffix at all, the `--effort` levels
// `agy --help` prints answer instead, or `"unknown"` when it prints none. `claude` is
// the one genuinely unlistable source: its `--model` is free-form, so no model is
// ever refused for being unlisted and an empty model means the agent default; its
// efforts are the `--effort` levels `claude --help` prints. No effort vocabulary is a
// constant here: every list is what a binary said when asked (amendment 60).
//
// `failed` and `unlistable` are never interchangeable. `unlistable` answers the
// question with "this agent lists nothing"; `failed` means the question could not
// be asked, which keeps profiles `unverified` instead of silently allowing them.
// Likewise `effortsFor` answers `"unknown"` when nothing says, never `[]`: `[]`
// asserts that the model accepts no effort levels at all (amendment 57, D39).
//
// Every command runs through the CLI layer: argv arrays, `shell: false`, the D18
// child env, and a timeout. The CLI uses synchronous commands; worker proposal
// handlers run those commands asynchronously. A
// failed answer carries the command's own stderr, because "not signed in" is the line
// an owner can act on and an exit code is not. A test that reached a real `pi`, `agy`
// or `claude` would be a defect; the commands are injected so tests run the fakes.

import type { HostFacts, ModelListing } from "./schema.ts";
import { launchFlags } from "./flags.ts";
import { slotValue } from "./slots.ts";
import {
  noExitText,
  OrcaCliNotFoundError,
  readEnvelope,
  resolveOrcaCli,
  runCli,
  stderrText,
  type CliResult,
  type Env,
  type Envelope,
  type RunOptions,
} from "./cli.ts";

/** Runs one agent command and reports what came back. */
export type CommandRunner = (command: string, args: readonly string[]) => CliResult;

/** Runs one `--json` Orca CLI command and reports its envelope. */
export type OrcaJsonRunner = (args: readonly string[]) => Envelope;

/** What the sources need from the outside world; the CLI layer supplies both. */
export type HostFactSources = {
  run: CommandRunner;
  orcaJson: OrcaJsonRunner;
};

/** How long one host command may take before it is killed and reported as timed out. */
export const HOST_COMMAND_TIMEOUT_MS = 15_000;

/** What a gather runs with when the caller does not inject its own sources. */
export type GatherOptions = {
  /** The env the default sources run under; `process.env` when absent. */
  env?: Env;
  /** The per-command timeout of the default sources; `HOST_COMMAND_TIMEOUT_MS` when absent. */
  timeoutMs?: number;
  /** What spawns each command; `runCli` when absent. A test passes a recorder here to
   *  see the options every command really runs with. */
  runner?: (command: string, args: readonly string[], opts: RunOptions) => CliResult;
};

/**
 * The sources the CLI layer supplies: every command, the Orca CLI included, through one
 * runner with the child env and a timeout.
 */
export function hostFactSources(options: GatherOptions = {}): HostFactSources {
  const runner = options.runner ?? runCli;
  const runOptions: RunOptions = { env: options.env, timeoutMs: options.timeoutMs ?? HOST_COMMAND_TIMEOUT_MS };
  return {
    run: (command, args) => runner(command, args, runOptions),
    orcaJson: (args) => readEnvelope(args, runner(resolveOrcaCli(options.env ?? process.env), args, runOptions)),
  };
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

/**
 * The progress line `agy models` prints: observed on stderr when stdout is not a
 * TTY, and on stdout when it is. The parser skips the line wherever it appears in
 * stdout (D46); stderr is never parsed at all.
 */
const AGY_PROGRESS = /^Fetching available models\.{3}$/;

/** The effort suffixes `agy models` folds into listed ids. */
const AGY_EFFORT_SUFFIXES = ["-low", "-medium", "-high", "-xhigh"] as const;

/**
 * The `--effort` level names from a CLI's `--help` text, or null when it names none.
 * Only an option definition counts: a line that starts, after indentation and an
 * optional short flag (`-e, `), with `--effort`. A sentence elsewhere that mentions
 * `--effort (optional)` is prose, not the option. The list sits in parentheses on
 * that line or on a continuation line under it, separated by pipes or commas, and
 * holds at least two names: `agy --help` prints
 * `--effort  Reasoning effort for the current CLI session (low|medium|high|xhigh|max)`
 * and `claude --help` prints `--effort <level>  Effort level for the current session`
 * with `(low, medium, high, xhigh, max)` on the next line (spike 3b). Null answers
 * `"unknown"`, never an empty set (amendment 57).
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

/** Ask a binary's `--help` for its effort levels once; `"unknown"` when it does not say. */
function helpEfforts(run: CommandRunner, command: string): () => string[] | "unknown" {
  let answer: string[] | "unknown" | undefined;
  return () => {
    if (answer === undefined) {
      const result = run(command, ["--help"]);
      answer = result.exit === 0 ? parseEffortNames(result.stdout) ?? "unknown" : "unknown";
    }
    return answer;
  };
}

/** The model table `pi --list-models` answers with, parsed. */
export type PiTable = {
  /** Model ids as `provider/model`, in listed order, deduplicated. */
  models: string[];
  /** The `thinking` column per id; absent when the table carried no column. */
  thinking: Map<string, boolean>;
};

/**
 * Parse `pi --list-models` output: a whitespace-separated table whose header names
 * the columns. `provider` and `model` join into the id; `thinking` is read as a
 * yes/no capability flag and nothing else - its cell text is never an effort name.
 * Returns null when the text is not such a table, which the caller reports as
 * `failed`, not as an empty listing.
 */
export function parsePiModels(stdout: string): PiTable | null {
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length < 2) return null;
  const header = lines[0]!.trim().split(/\s+/).map((cell) => cell.toLowerCase());
  const providerAt = header.indexOf("provider");
  const modelAt = header.indexOf("model");
  const thinkingAt = header.indexOf("thinking");
  if (providerAt < 0 || modelAt < 0) return null;

  const models: string[] = [];
  const thinking = new Map<string, boolean>();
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
        thinking.set(id, cell === "yes");
      }
    }
  }
  if (models.length === 0) return null;
  return { models, thinking };
}

/**
 * The `--thinking` effort names from `pi --help` output: the level list follows the
 * colon on that line (observed: `off, minimal, low, medium, high, xhigh, max`).
 * Returns null when no line carries the list; callers answer `"unknown"` then,
 * never an empty set (amendment 57).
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

/** The model table `agy models` answers with, parsed. */
export type AgyTable = {
  /** Base ids with any effort suffix folded out, in listed order, deduplicated. */
  models: string[];
  /** The efforts each base id's suffixed entries carried. */
  efforts: Map<string, string[]>;
};

/**
 * Parse `agy models` output. The leading `Fetching available models...` progress
 * line is skipped wherever it appears: the real binary sends it to stderr when
 * stdout is not a TTY and to stdout when it is (D46), and stdout is the only
 * channel parsed. Entries are `id<TAB>label` (the label column is a single
 * observation, so it may be absent, U8), and an id ending in `-low`, `-medium`,
 * `-high` or `-xhigh` folds into the base id plus that accepted effort rather than
 * becoming a separate model id (spike 3a). Returns null when the text holds no
 * entries or an entry the shape does not explain, which the caller reports as
 * `failed`.
 */
export function parseAgyModels(stdout: string): AgyTable | null {
  const models: string[] = [];
  const efforts = new Map<string, string[]>();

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
      const seen = efforts.get(base) ?? [];
      if (!seen.includes(suffix)) seen.push(suffix);
      efforts.set(base, seen);
    }
  }

  if (models.length === 0) return null;
  return { models, efforts };
}

/** One agent's model source: how it lists, and what it says about efforts. */
export type AgentModelSource = {
  agent: string;
  modelListing(): ModelListing;
  effortsFor(model: string): string[] | "unknown";
};

type ListingCache = { listing: ModelListing; table: unknown };

/** The outcome of running one listing command, with the parse kept beside it. */
function listingCache(listing: ModelListing, table: unknown): ListingCache {
  return { listing, table };
}

/** A source over `pi --list-models` and the `--thinking` line of `pi --help`. */
function piSource(run: CommandRunner): AgentModelSource {
  const command = launchFlags("pi").command;
  let table: ListingCache | undefined;
  let efforts: string[] | "unknown" | undefined;

  const readTable = (): { listing: ModelListing; table: PiTable | null } => {
    if (table === undefined) {
      const result = run(command, ["--list-models"]);
      if (result.exit !== 0) {
        table = listingCache({ state: "failed", reason: commandFailure(`${command} --list-models`, result) }, null);
      } else {
        const parsed = parsePiModels(result.stdout);
        table =
          parsed === null
            ? listingCache({ state: "failed", reason: `${command} --list-models produced no parseable table` }, null)
            : listingCache({ state: "listed", models: parsed.models }, parsed);
      }
    }
    return table as { listing: ModelListing; table: PiTable | null };
  };

  const readEfforts = (): string[] | "unknown" => {
    if (efforts === undefined) {
      const result = run(command, ["--help"]);
      efforts = result.exit === 0 ? parsePiEffortNames(result.stdout) ?? "unknown" : "unknown";
    }
    return efforts;
  };

  return {
    agent: "pi",
    modelListing: () => readTable().listing,
    effortsFor: (model) => {
      const current = readTable();
      if (current.table === null) return "unknown";
      const thinking = current.table.thinking.get(model);
      if (thinking === undefined) return "unknown";
      if (!thinking) return []; // the table says this model takes no effort levels (D39)
      return readEfforts();
    },
  };
}

/** A source over `agy models`, folding effort suffixes into base ids. */
function antigravitySource(run: CommandRunner): AgentModelSource {
  const command = launchFlags("antigravity").command;
  let table: ListingCache | undefined;
  const documented = helpEfforts(run, command);

  const readTable = (): { listing: ModelListing; table: AgyTable | null } => {
    if (table === undefined) {
      const result = run(command, ["models"]);
      if (result.exit !== 0) {
        table = listingCache({ state: "failed", reason: commandFailure(`${command} models`, result) }, null);
      } else {
        const parsed = parseAgyModels(result.stdout);
        table =
          parsed === null
            ? listingCache({ state: "failed", reason: `${command} models produced no parseable entries` }, null)
            : listingCache({ state: "listed", models: parsed.models }, parsed);
      }
    }
    return table as { listing: ModelListing; table: AgyTable | null };
  };

  return {
    agent: "antigravity",
    modelListing: () => readTable().listing,
    effortsFor: (model) => {
      const current = readTable();
      if (current.table === null) return "unknown";
      if (!current.table.models.includes(model)) return "unknown";
      const folded = current.table.efforts.get(model);
      if (folded !== undefined) return folded;
      // A bare id among suffixed ones: the listing encodes efforts as suffixes and
      // gave this id none, so nothing has been said about it (amendment 57).
      if (current.table.efforts.size > 0) return "unknown";
      // No listed id carries a suffix at all: the `--effort` levels `agy --help`
      // prints, asked at run time, or the silence when it prints none (amendment 60).
      return documented();
    },
  };
}

/**
 * Claude: the one genuinely unlistable source. Listing never runs the binary; efforts
 * are the `--effort` levels `claude --help` prints, asked once.
 */
function claudeSource(run: CommandRunner): AgentModelSource {
  const documented = helpEfforts(run, launchFlags("claude").command);
  return {
    agent: "claude",
    modelListing: () => ({ state: "unlistable" }),
    effortsFor: () => documented(),
  };
}

/**
 * Build the `HostFacts` the validator consumes from this host's answers. The
 * installed-agent list comes from `orca-ide agent installed --json`; per-agent
 * listings are read lazily and cached, so a team checked twice asks once.
 *
 * A failed installed-agent list is a failure of the whole gather: `installedAgents`
 * has no third state, and an empty list would read as "nothing is installed", a
 * broken CLI turned into refusals. Callers pass no host facts then, which leaves
 * every host rule `unverified` instead.
 */
export function gatherHostFacts(
  sources: Partial<HostFactSources> = {},
  options: GatherOptions = {},
): HostFacts | { reason: string } {
  const deps: HostFactSources = { ...hostFactSources(options), ...sources };

  let envelope: Envelope;
  try {
    envelope = deps.orcaJson(["agent", "installed", "--json"]);
  } catch (error) {
    // No Orca CLI at all is a failed gather, not a thrown surprise: callers pass
    // no host facts and every host rule stays unverified, rather than S6 or S10
    // meeting an exception from a shared layer.
    if (error instanceof OrcaCliNotFoundError) return { reason: error.message };
    throw error;
  }
  if (envelope.ok === false) return { reason: envelope.reason };
  const installed = parseInstalledAgents(envelope.result);
  if (installed === null) return { reason: "orca-ide agent installed --json answered without an agents list" };

  const byAgent = new Map<string, AgentModelSource>();
  const sourceFor = (agent: string): AgentModelSource | undefined => {
    const wanted = slotValue("agent", agent) ?? ""; // team-file strings arrive untrimmed (amendment 58)
    const existing = byAgent.get(wanted);
    if (existing) return existing;
    const created =
      wanted === "pi"
        ? piSource(deps.run)
        : wanted === "antigravity"
          ? antigravitySource(deps.run)
          : wanted === "claude"
            ? claudeSource(deps.run)
            : undefined;
    if (created !== undefined) byAgent.set(wanted, created);
    return created;
  };

  const facts: HostFacts = {
    installedAgents: installed,
    modelListing(agent) {
      const source = sourceFor(agent);
      if (source === undefined) {
        return { state: "failed", reason: `no model source for agent "${agent.trim()}"` };
      }
      return source.modelListing();
    },
    effortsFor(agent, model) {
      const source = sourceFor(agent);
      if (source === undefined) return "unknown";
      // The model is compared the way the validator compares it (amendment 75): an
      // untrimmed model would miss its row in a table that was parsed clean.
      return source.effortsFor(slotValue("model", model) ?? "");
    },
  };
  return facts;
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
