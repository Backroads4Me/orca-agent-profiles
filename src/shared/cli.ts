// The one place that resolves the Orca CLI and spawns it.
//
// Resolution is the three steps D19 and AGENTS.md name: `$ORCA_CLI_COMMAND`, then
// `~/.local/bin/orca-ide`, then `orca-ide` on `PATH`, and never a bare `orca`, which
// on Linux starts the GNOME screen reader. Nothing here searches for a likely
// executable beyond those three: when none of them is usable, resolution throws and
// names every candidate it tried, so a broken install is a loud failure rather than
// a call that quietly reaches the wrong program.
//
// The child env is the D18 allowlist: `PATH`, `HOME`, `LANG`, `LC_*` and
// `ORCA_USER_DATA_PATH`. `ORCA_USER_DATA_PATH` is kept because the CLI uses it to
// pick which Orca profile and instance to talk to (amendment 39); every other
// inherited variable, Orca's session variables among them, is dropped, so a child
// cannot act as the agent session that started Orca.
//
// Commands run through `execFile` with an argv array and `shell: false`, so no
// argument is ever re-parsed by a shell and a value holding a space arrives whole.
//
// `dev/orca-cli.sh` resolves the same three steps for the npm scripts, and
// `tests/cli.test.ts` runs both implementations over one matrix and asserts they
// agree, which is what keeps this the single truth (D40).

import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/** A caller's environment; `process.env` when one is not supplied. */
export type Env = Record<string, string | undefined>;

/** The variable a caller may name the Orca CLI with directly. */
export const ORCA_CLI_COMMAND_VARIABLE = "ORCA_CLI_COMMAND";

/** The variable the Orca CLI uses to pick the Orca profile and instance (amendment 39). */
export const ORCA_USER_DATA_PATH_VARIABLE = "ORCA_USER_DATA_PATH";

/** Every candidate the resolver considered, in the order it considered them. */
export type CliCandidates = {
  envCommand: string | undefined;
  homeBinary: string;
  pathBinary: string;
};

/** Raised when no candidate is usable. It names every candidate that was tried. */
export class OrcaCliNotFoundError extends Error {
  readonly candidates: CliCandidates;

  constructor(candidates: CliCandidates) {
    const tried = [
      `${ORCA_CLI_COMMAND_VARIABLE}=${candidates.envCommand ?? "(unset)"}`,
      candidates.homeBinary,
      `${candidates.pathBinary} on PATH`,
    ].join(", ");
    super(`agent-profiles: no usable Orca CLI; tried ${tried}; never running a bare orca`);
    this.name = "OrcaCliNotFoundError";
    this.candidates = candidates;
  }
}

/** Whether `path` names a file this process can execute. */
function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function homeValue(env: Env): string | undefined {
  const home = env["HOME"];
  if (home !== undefined && home !== "") return home;
  return undefined;
}

/** The three candidates, in resolution order, for this environment. */
export function cliCandidates(env: Env = process.env): CliCandidates {
  const envCommand = env[ORCA_CLI_COMMAND_VARIABLE];
  const home = homeValue(env) ?? homedir();
  return {
    envCommand: envCommand !== undefined && envCommand !== "" ? envCommand : undefined,
    homeBinary: join(home, ".local", "bin", "orca-ide"),
    pathBinary: "orca-ide",
  };
}

/**
 * The Orca CLI executable: `$ORCA_CLI_COMMAND`, then `~/.local/bin/orca-ide`, then
 * `orca-ide` on `PATH`. A named command is honored only when it runs: a set-but-
 * broken `ORCA_CLI_COMMAND` throws rather than silently falling through to a
 * different executable.
 */
export function resolveOrcaCli(env: Env = process.env): string {
  const candidates = cliCandidates(env);

  if (candidates.envCommand !== undefined) {
    if (isExecutable(candidates.envCommand)) return candidates.envCommand;
    throw new OrcaCliNotFoundError(candidates);
  }

  if (isExecutable(candidates.homeBinary)) return candidates.homeBinary;

  // The PATH step asks each entry in turn, so the error can say the variable it
  // searched when nothing answers.
  const pathDirectories = (env["PATH"] ?? "").split(delimiter).filter((entry) => entry !== "");
  for (const directory of pathDirectories) {
    const candidate = join(directory, candidates.pathBinary);
    if (isExecutable(candidate)) return candidate;
  }
  throw new OrcaCliNotFoundError(candidates);
}

/**
 * The child env (D18, amendment 39): `PATH`, `HOME`, `LANG`, `LC_*` and
 * `ORCA_USER_DATA_PATH` from `base`, nothing else. A dropped name is gone entirely,
 * not emptied, so a child cannot tell whether the parent had one.
 */
export function childEnv(base: Env = process.env): Env {
  const kept: Env = {};
  for (const name of ["PATH", "HOME", ORCA_USER_DATA_PATH_VARIABLE] as const) {
    const value = base[name];
    if (value !== undefined) kept[name] = value;
  }
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (name === "LANG" || name.startsWith("LC_")) kept[name] = value;
  }
  return kept;
}

/** What a command answered. `exit` is null when the process never started. */
export type CliResult = {
  exit: number | null;
  stdout: string;
  stderr: string;
  /** Why the process never started, e.g. `ENOENT` for a missing executable. */
  spawnError?: string;
};

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  return "";
}

/**
 * Run `command` with `args` through `execFile`, `shell: false`, argv arrays only, and
 * the D18 child env. A non-zero exit is a result, not an exception, so the caller
 * can tell `exited 1` from `never started`; only a spawn failure is special, and it
 * reports `exit: null` with the reason.
 */
export function runCli(command: string, args: readonly string[], opts: { env?: Env } = {}): CliResult {
  try {
    const stdout = execFileSync(command, [...args], {
      env: childEnv(opts.env ?? process.env) as NodeJS.ProcessEnv,
      encoding: "utf8",
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { exit: 0, stdout: text(stdout), stderr: "" };
  } catch (error) {
    const failure = error as { code?: unknown; status?: unknown; stdout?: unknown; stderr?: unknown };
    if (typeof failure.status === "number") {
      return { exit: failure.status, stdout: text(failure.stdout), stderr: text(failure.stderr) };
    }
    return {
      exit: null,
      stdout: text(failure.stdout),
      stderr: text(failure.stderr),
      spawnError: typeof failure.code === "string" ? failure.code : String(failure.code ?? error),
    };
  }
}

/** Run the resolved Orca CLI with these arguments. */
export function runOrca(args: readonly string[], opts: { env?: Env } = {}): CliResult {
  return runCli(resolveOrcaCli(opts.env ?? process.env), args, opts);
}

/** The `{ ok, result }` envelope every `--json` Orca CLI command answers with. */
export type Envelope = { ok: true; result: unknown } | { ok: false; reason: string };

/**
 * Read one `--json` answer. Anything that is not an `ok: true` envelope with a JSON
 * body is a failure with a reason: a command that never ran, a non-zero exit, text
 * that is not JSON, and `ok: false` are four different reasons, because a caller
 * must not collapse "could not ask" into "the host said no".
 */
export function runOrcaJson(args: readonly string[], opts: { env?: Env } = {}): Envelope {
  const result = runOrca(args, opts);
  if (result.exit === null) return { ok: false, reason: `orca-ide ${args.join(" ")} did not run (${result.spawnError ?? "unknown error"})` };
  if (result.exit !== 0) return { ok: false, reason: `orca-ide ${args.join(" ")} exited ${result.exit}` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return { ok: false, reason: `orca-ide ${args.join(" ")} did not answer with JSON` };
  }
  if (typeof parsed !== "object" || parsed === null || !("ok" in parsed)) {
    return { ok: false, reason: `orca-ide ${args.join(" ")} answered without an ok field` };
  }
  const envelope = parsed as { ok: unknown; result?: unknown; error?: unknown };
  if (envelope.ok !== true) {
    const detail = typeof envelope.error === "string" ? envelope.error : "the host reported a failure";
    return { ok: false, reason: `orca-ide ${args.join(" ")}: ${detail}` };
  }
  return { ok: true, result: envelope.result };
}
