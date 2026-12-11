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
//
// Under `APS_TESTING` this module refuses the live host: resolution refuses the real
// home directory before it probes anything there, and neither resolution nor a run
// will hand back or execute a program outside the system temp directory, where every
// test stand-in lives. A run resolves a bare name through the given env's `PATH` only
// and executes the path it resolved, so omitting `PATH` refuses the run instead of
// falling through to the platform's default search. A test that forgot to point the
// env at its stand-ins stops at the mistake instead of running the real `orca-ide`,
// `pi`, `agy` or `claude`.

import { execFile, execFileSync } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";

import { isTestMode, TESTING_ENVIRONMENT_VARIABLE } from "./paths-node.ts";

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

/** Raised under `APS_TESTING` when a resolution or a run would reach the live host. */
export class LiveHostRefusedError extends Error {
  constructor(what: string) {
    super(`agent-profiles: ${TESTING_ENVIRONMENT_VARIABLE} is set and ${what}`);
    this.name = "LiveHostRefusedError";
  }
}

/** The real path of `path`, or its resolved form when it does not exist. */
function realOrResolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** Whether `path`, symlinks followed, sits inside the system temp directory. */
function insideTemp(path: string): boolean {
  const inside = relative(realOrResolved(tmpdir()), realOrResolved(path));
  return inside !== "" && inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
}

/** Under `APS_TESTING`, refuse a program outside the temp directory the stand-ins live in. */
function refuseLiveProgram(path: string, verb: string): void {
  if (!isTestMode() || insideTemp(path)) return;
  throw new LiveHostRefusedError(`${verb} ${realOrResolved(path)}, which is outside the temp directory every test stand-in lives in`);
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
  const home = homeValue(env);
  if (isTestMode() && home !== undefined && realOrResolved(home) === realOrResolved(homedir())) {
    throw new LiveHostRefusedError(`resolution was handed the real home directory; a test must pass its own HOME`);
  }
  const chosen = chooseCandidate(cliCandidates(env), env);
  refuseLiveProgram(chosen, "resolution chose");
  return chosen;
}

/** The three steps, each requiring an executable regular file. */
function chooseCandidate(candidates: CliCandidates, env: Env): string {
  if (candidates.envCommand !== undefined) {
    // A named command is a path. A bare name would be looked up differently here (a
    // file in the working directory) and by `exec` in `dev/orca-cli.sh` (PATH), so
    // both refuse it rather than disagree; neither ever searches for it.
    if (candidates.envCommand.includes("/") && isExecutable(candidates.envCommand)) return candidates.envCommand;
    throw new OrcaCliNotFoundError(candidates);
  }

  if (candidates.homeBinary !== undefined && isExecutable(candidates.homeBinary)) return candidates.homeBinary;

  // The PATH step asks each entry in turn, so the error can say the variable it
  // searched when nothing answers.
  const found = findOnPath(candidates.pathBinary, env);
  if (found !== undefined) return found;
  throw new OrcaCliNotFoundError(candidates);
}

/** The first executable regular file named `name` in the env's `PATH`, as exec would find it. */
function findOnPath(name: string, env: Env): string | undefined {
  const pathDirectories = (env["PATH"] ?? "").split(delimiter).filter((entry) => entry !== "");
  for (const directory of pathDirectories) {
    const candidate = join(directory, name);
    if (isExecutable(candidate)) return candidate;
  }
  return undefined;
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

/**
 * What a command answered. `exit` is null when there is no exit code: the process
 * never started (`spawnError`), the timeout killed it (`spawnError: "ETIMEDOUT"`), or
 * something else killed it with a signal (`signal`).
 */
export type CliResult = {
  exit: number | null;
  stdout: string;
  stderr: string;
  /** Why the process never started, e.g. `ENOENT`, or `ETIMEDOUT` when the timeout killed it. */
  spawnError?: string;
  /** The signal that killed a running child, when it was not the timeout's. */
  signal?: string;
};

/**
 * One phrase for a result with no exit code, for a reason line: `timed out`, `was
 * killed by SIGKILL`, or `did not run (ENOENT)`.
 */
export function noExitText(result: CliResult): string {
  if (result.spawnError === "ETIMEDOUT") return "timed out";
  if (result.signal !== undefined) return `was killed by ${result.signal}`;
  return `did not run (${result.spawnError ?? "unknown error"})`;
}

/** The stderr a failure carries, trimmed and bounded, for a reason line; empty when none. */
export function stderrText(result: CliResult, limit = 400): string {
  const trimmed = result.stderr.trim().replace(/\s+/g, " ");
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}...` : trimmed;
}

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
 * Under `APS_TESTING`, the program a run may execute, resolved and vetted (amendment
 * 67): a path as given, a bare name through the given env's `PATH` and nowhere else.
 * A missing or empty `PATH` resolves nothing, and a name nothing resolves is refused
 * rather than handed to the platform's default search, which would find the live
 * `/usr/bin` copy. The resolved path is what runs, so the vetted program and the
 * executed one are the same file.
 */
function vettedProgram(command: string, env: Env): string {
  const program = command.includes("/") ? command : findOnPath(command, env);
  if (program === undefined) {
    throw new LiveHostRefusedError(`a run was handed the bare name ${command}, which the env's PATH does not resolve to a stand-in`);
  }
  refuseLiveProgram(program, "a run would execute");
  return program;
}

/** The output cap per stream, made explicit: Node's implicit 1 MiB default, named so a
 * chatty CLI is a measured limit rather than an assumption. Overflow arrives as
 * `spawnError: "ENOBUFS"` - a failed run the gather reports as failed, never a crash. */
export const CLI_MAX_BUFFER_BYTES = 1024 * 1024;

/**
 * Run `command` with `args` through `execFile`, `shell: false`, argv arrays only, and
 * the D18 child env. A non-zero exit is a result, not an exception, so the caller
 * can tell `exited 1` from `never started`; a spawn failure and a timeout are the
 * two ways to get `exit: null`, each with its own reason.
 */
export function runCli(command: string, args: readonly string[], opts: RunOptions = {}): CliResult {
  const program = isTestMode() ? vettedProgram(command, opts.env ?? process.env) : command;
  try {
    const stdout = execFileSync(program, [...args], {
      env: childEnv(opts.env ?? process.env) as NodeJS.ProcessEnv,
      encoding: "utf8",
      maxBuffer: CLI_MAX_BUFFER_BYTES,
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
    // The timeout is the one kill this module makes, and Node names it ETIMEDOUT. Any
    // other signal came from elsewhere, and a timeout it is not. A spawn failure never
    // started, and says so with its errno.
    // A flooded output buffer arrives as a kill too, so it is named first: an overflow
    // is the run's own failure, not a signal from elsewhere.
    if (failure.code === "ENOBUFS") {
      return { exit: null, stdout: text(failure.stdout), stderr: text(failure.stderr), spawnError: "ENOBUFS" };
    }
    if (failure.code !== "ETIMEDOUT" && typeof failure.signal === "string") {
      return { exit: null, stdout: text(failure.stdout), stderr: text(failure.stderr), signal: failure.signal };
    }
    const reason = typeof failure.code === "string" ? failure.code : String(failure.code ?? error);
    return {
      exit: null,
      stdout: text(failure.stdout),
      stderr: text(failure.stderr),
      spawnError: reason,
    };
  }
}

/** Run a host command without blocking the worker's event loop. */
export function runCliAsync(command: string, args: readonly string[], opts: RunOptions = {}): Promise<CliResult> {
  const program = isTestMode() ? vettedProgram(command, opts.env ?? process.env) : command;
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const child = execFile(program, [...args], {
      env: childEnv(opts.env ?? process.env) as NodeJS.ProcessEnv,
      encoding: "utf8",
      maxBuffer: CLI_MAX_BUFFER_BYTES,
      shell: false,
      killSignal: "SIGKILL",
    }, (error, stdout, stderr) => {
      if (timer !== undefined) clearTimeout(timer);
      if (error === null) {
        resolve({ exit: 0, stdout, stderr });
      } else if (typeof error.code === "number") {
        resolve({ exit: error.code, stdout, stderr });
      } else if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
        resolve({ exit: null, stdout, stderr, spawnError: "ENOBUFS" });
      } else if (error.killed) {
        resolve({ exit: null, stdout, stderr, spawnError: "ETIMEDOUT" });
      } else if (error.signal !== null && error.signal !== undefined) {
        resolve({ exit: null, stdout, stderr, signal: error.signal });
      } else {
        resolve({ exit: null, stdout, stderr, spawnError: String(error.code ?? error.message) });
      }
    });
    // A child may exit without reading its stdin; the EPIPE that follows says nothing the
    // exit status does not, so it is not raised as an uncaught error.
    child.stdin?.on("error", () => {});
    child.stdin?.end(opts.input);
    if (opts.timeoutMs !== undefined && opts.timeoutMs > 0) {
      timer = setTimeout(() => {
        child.kill("SIGKILL");
        child.stdout?.destroy();
        child.stderr?.destroy();
        resolve({ exit: null, stdout: "", stderr: "", spawnError: "ETIMEDOUT" });
      }, opts.timeoutMs);
    }
  });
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
  return readEnvelope(args, runOrca(args, opts));
}

/** Read the result of running `orca-ide <args> --json` under `runOrcaJson`'s rules. */
export function readEnvelope(args: readonly string[], result: CliResult): Envelope {
  const where = `orca-ide ${args.join(" ")}`;
  if (result.exit === null) return { ok: false, reason: `${where} ${noExitText(result)}` };

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    parsed = undefined;
  }

  if (parsed === undefined) {
    const said = stderrText(result);
    return result.exit === 0
      ? { ok: false, reason: `${where} did not answer with JSON` }
      : { ok: false, reason: `${where} exited ${result.exit} without a JSON answer${said === "" ? "" : `: ${said}`}` };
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

