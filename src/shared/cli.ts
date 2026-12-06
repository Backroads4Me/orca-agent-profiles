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
import { accessSync, constants, statSync } from "node:fs";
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
  /** Undefined when the env carries no `HOME`: no home step is considered at all. */
  homeBinary: string | undefined;
  pathBinary: string;
};

/** Raised when no candidate is usable. It names every candidate that was tried. */
export class OrcaCliNotFoundError extends Error {
  readonly candidates: CliCandidates;

  constructor(candidates: CliCandidates) {
    const tried = [
      `${ORCA_CLI_COMMAND_VARIABLE}=${candidates.envCommand ?? "(unset)"}`,
      candidates.homeBinary ?? "HOME=(unset): no home step",
      `${candidates.pathBinary} on PATH`,
    ].join(", ");
    super(`agent-profiles: no usable Orca CLI; tried ${tried}; never running a bare orca`);
    this.name = "OrcaCliNotFoundError";
    this.candidates = candidates;
  }
}

/**
 * Whether `path` names a file this process can execute. The `isFile` test matters:
 * `X_OK` succeeds on a directory, and a directory sitting at a candidate path would
 * otherwise "resolve" and die at exec time with an EACCES the caller cannot read as
 * a resolution problem.
 */
function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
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

/**
 * The three candidates, in resolution order, for this environment. No `os.homedir()`
 * fallback: a pure resolution over the env it was handed. Falling back to the live
 * home would let a test-time env with no `HOME` silently reach the real account,
 * which is the mistake the `APS_TESTING` tripwire exists to refuse.
 */
export function cliCandidates(env: Env = process.env): CliCandidates {
  const envCommand = env[ORCA_CLI_COMMAND_VARIABLE];
  const home = homeValue(env);
  return {
    envCommand: envCommand !== undefined && envCommand !== "" ? envCommand : undefined,
    homeBinary: home !== undefined ? join(home, ".local", "bin", "orca-ide") : undefined,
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

  if (candidates.homeBinary !== undefined && isExecutable(candidates.homeBinary)) return candidates.homeBinary;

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

/** How a command runs: whose env, what stdin carries, and when to give up. */
export type RunOptions = {
  env?: Env;
  /** Written to the child's stdin, for `worker-start --spec-file -` (D25). */
  input?: string;
  /** Kill the child and report `exit: null` with `spawnError: "ETIMEDOUT"`. A hung
   *  CLI must not stall the plugin worker forever. */
  timeoutMs?: number;
};

/**
 * Run `command` with `args` through `execFile`, `shell: false`, argv arrays only, and
 * the D18 child env. A non-zero exit is a result, not an exception, so the caller
 * can tell `exited 1` from `never started`; a spawn failure and a timeout are the
 * two ways to get `exit: null`, each with its own reason.
 */
export function runCli(command: string, args: readonly string[], opts: RunOptions = {}): CliResult {
  try {
    const stdout = execFileSync(command, [...args], {
      env: childEnv(opts.env ?? process.env) as NodeJS.ProcessEnv,
      encoding: "utf8",
      shell: false,
      stdio: [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      input: opts.input,
      timeout: opts.timeoutMs,
    });
    return { exit: 0, stdout: text(stdout), stderr: "" };
  } catch (error) {
    const failure = error as {
      code?: unknown;
      status?: unknown;
      signal?: unknown;
      stdout?: unknown;
      stderr?: unknown;
    };
    if (typeof failure.status === "number") {
      return { exit: failure.status, stdout: text(failure.stdout), stderr: text(failure.stderr) };
    }
    // A killed child was running: only a timeout kills. A spawn failure never
    // started, and says so with its errno.
    const reason = typeof failure.signal === "string" ? "ETIMEDOUT" : typeof failure.code === "string" ? failure.code : String(failure.code ?? error);
    return {
      exit: null,
      stdout: text(failure.stdout),
      stderr: text(failure.stderr),
      spawnError: reason,
    };
  }
}

/** Run the resolved Orca CLI with these arguments. */
export function runOrca(args: readonly string[], opts: RunOptions = {}): CliResult {
  return runCli(resolveOrcaCli(opts.env ?? process.env), args, opts);
}

/** The `{ ok, result }` envelope every `--json` Orca CLI command answers with. */
export type Envelope = { ok: true; result: unknown } | { ok: false; reason: string };

/**
 * The host's own words from an `ok: false` envelope. The live CLI answers a bad
 * call with `{ ok: false, error: { code, message } }` on stdout and exit 1, so the
 * object form is read first; a bare string is the older shape. Nothing here may
 * collapse into a bare exit code, which says nothing an owner can act on (D44).
 */
function hostFailureText(error: unknown): string {
  if (typeof error === "string" && error !== "") return error;
  if (typeof error === "object" && error !== null) {
    const fields = error as { code?: unknown; message?: unknown };
    const message = typeof fields.message === "string" && fields.message !== "" ? fields.message : undefined;
    const code = typeof fields.code === "string" && fields.code !== "" ? fields.code : undefined;
    if (message !== undefined) return code !== undefined ? `${code}: ${message}` : message;
    if (code !== undefined) return code;
  }
  return "the host reported a failure";
}

/**
 * Read one `--json` answer. Anything that is not an `ok: true` envelope with a JSON
 * body is a failure with a reason: a command that never ran, text that is not JSON
 * (with or without a non-zero exit), an answer with no `ok` field, and the host's
 * own `ok: false` message are kept apart, because a caller must not collapse "could
 * not ask" into "the host said no" - and the host's reason arrives on stdout with a
 * non-zero exit, so stdout is parsed before any exit code is reported.
 */
export function runOrcaJson(args: readonly string[], opts: RunOptions = {}): Envelope {
  const result = runOrca(args, opts);
  const where = `orca-ide ${args.join(" ")}`;
  if (result.exit === null) return { ok: false, reason: `${where} did not run (${result.spawnError ?? "unknown error"})` };

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    parsed = undefined;
  }

  if (parsed === undefined) {
    return result.exit === 0
      ? { ok: false, reason: `${where} did not answer with JSON` }
      : { ok: false, reason: `${where} exited ${result.exit} without a JSON answer` };
  }
  if (typeof parsed !== "object" || parsed === null || !("ok" in parsed)) {
    return { ok: false, reason: `${where} answered without an ok field` };
  }

  const envelope = parsed as { ok: unknown; result?: unknown; error?: unknown };
  if (envelope.ok !== true) {
    const suffix = result.exit === 0 ? "" : ` (exited ${result.exit})`;
    return { ok: false, reason: `${where}: ${hostFailureText(envelope.error)}${suffix}` };
  }
  if (result.exit !== 0) {
    return { ok: false, reason: `${where} exited ${result.exit} while answering ok` };
  }
  return { ok: true, result: envelope.result };
}

