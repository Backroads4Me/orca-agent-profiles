// The per-agent launch flag table (brief 290-296, D22).
//
// One row per agent says how a launch passes that agent a model and an effort: the
// flag names, and any prefix their values carry. Tokens are always two words, the
// flag and the value as separate argv entries: `pi` refuses `--model=value`, and a
// plugin that joined them would launch with the flag silently ignored. Nothing here
// builds a command string; callers hand the emitted array to the CLI layer, which
// runs it with `execFile` and `shell: false`.
//
// Every agent keeps model and effort as separate fields, antigravity included:
// `worker-start` accepts `--effort` for it, and Orca resolves an effort-suffixed
// antigravity id to the same model and effort as the bare id with `--effort`
// (brief section 11 item 3, D22).
//
// An agent with no row is a hard error, never an empty launch: an empty argv would
// start the agent with none of the team's choices applied.

/** How one agent's own CLI receives the team's model and effort choices. */
export type AgentLaunchFlags = {
  /** The Orca agent id, as `orca-ide agent installed --json` reports it. */
  agent: string;
  /** The executable that agent's CLI answers to. */
  command: string;
  /** The flag that carries the model, e.g. `--model`. */
  modelFlag: string;
  /** The flag that carries the effort, e.g. pi's `--thinking`. */
  effortFlag: string;
  /** A prefix glued to the model value, when that CLI needs one. */
  modelPrefix?: string;
  /** A prefix glued to the effort value, when that CLI needs one. */
  effortPrefix?: string;
};

/**
 * The table. The ids are Orca's, the commands are the executables on `PATH`; the
 * effort flag differs per agent because pi calls it `--thinking` and the others
 * `--effort`.
 */
export const AGENT_LAUNCH_FLAGS: readonly AgentLaunchFlags[] = [
  { agent: "pi", command: "pi", modelFlag: "--model", effortFlag: "--thinking" },
  { agent: "antigravity", command: "agy", modelFlag: "--model", effortFlag: "--effort" },
  { agent: "claude", command: "claude", modelFlag: "--model", effortFlag: "--effort" },
] as const;

/** Raised for an agent the table has no row for. */
export class UnknownAgentError extends Error {
  constructor(agent: string) {
    const known = AGENT_LAUNCH_FLAGS.map((row) => row.agent).join(", ");
    super(`agent-profiles: no launch flags for agent "${agent}"; the table knows ${known}`);
    this.name = "UnknownAgentError";
  }
}

/**
 * The row for `agent`. The comparison trims and case-folds because team-file strings
 * reach callers untrimmed (amendment 58): an author's stray space or capital must not
 * turn a known agent into an unknown one, and Orca's agent ids are lower case.
 */
export function launchFlags(agent: string): AgentLaunchFlags {
  const wanted = agent.trim().toLowerCase();
  const row = AGENT_LAUNCH_FLAGS.find((each) => each.agent === wanted);
  if (row === undefined) throw new UnknownAgentError(agent);
  return row;
}

/** One `--flag value` pair as two argv entries; never a joined `--flag=value`. */
export function flagValue(flag: string, prefix: string | undefined, value: string): string[] {
  return [flag, `${prefix ?? ""}${value}`];
}

/**
 * The argv that passes `model` and `effort` to that agent's own CLI, two-word tokens
 * only. A value that is absent or only whitespace contributes no pair at all, so an
 * unset choice never launches as `--model ""` (brief 344: an empty model means the
 * agent default). `effort` without a `model` is refused the same way the schema
 * refuses it: an effort alone is not a launch anyone chose.
 */
export function launchArgv(
  agent: string,
  choices: { model?: string; effort?: string },
): string[] {
  const row = launchFlags(agent);
  const model = choices.model?.trim();
  const effort = choices.effort?.trim();
  if (effort !== undefined && effort !== "" && (model === undefined || model === "")) {
    throw new Error(`agent-profiles: an effort is only meaningful together with a model (agent "${agent}")`);
  }
  const argv: string[] = [];
  if (model !== undefined && model !== "") argv.push(...flagValue(row.modelFlag, row.modelPrefix, model));
  if (effort !== undefined && effort !== "") argv.push(...flagValue(row.effortFlag, row.effortPrefix, effort));
  return argv;
}

/**
 * The `orchestration worker-start` argv for a launch (brief 7 step 3):
 * `worker-start --agent <agent> [--model <model> [--effort <effort>]]` plus any
 * extra trailing pairs the caller supplies, such as `--worktree` and `--spec-file`.
 * The agent's own flags decide nothing here, but the table still gates it: launching
 * an agent no row covers is the hard error that keeps a typo from starting a worker
 * with none of the team's choices.
 */
export function workerStartArgv(
  agent: string,
  choices: { model?: string; effort?: string },
  extra: readonly string[] = [],
): string[] {
  const row = launchFlags(agent);
  const argv = ["orchestration", "worker-start", "--agent", row.agent];
  const model = choices.model?.trim();
  const effort = choices.effort?.trim();
  if (effort !== undefined && effort !== "" && (model === undefined || model === "")) {
    throw new Error(`agent-profiles: an effort is only meaningful together with a model (agent "${agent}")`);
  }
  if (model !== undefined && model !== "") argv.push("--model", model);
  if (effort !== undefined && effort !== "") argv.push("--effort", effort);
  argv.push(...extra);
  return argv;
}
