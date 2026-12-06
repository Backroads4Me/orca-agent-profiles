// The fake-CLI harness every slice's tests build on.
//
// It writes `#!/bin/sh` stand-ins for the executables the plugin shells out to into
// one fresh `mkdtempSync(tmpdir())` directory and returns the directory, the child
// env that points at it, and the argv each stand-in was called with. Nothing else is
// written: the harness takes no path under a home directory, never reads a bot
// folder, and never reaches the Orca install, so a test cannot touch a live host.
//
// The harness is the only dev or test module that imports the fs write APIs. Keep it
// that way: the install slice asserts exactly one module writes to disk, and an
// injected fs spy cannot prove that if a second module imports `node:fs` directly.

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The executables the plugin shells out to. */
export const FAKE_COMMANDS = ["orca-ide", "pi", "agy", "claude"] as const;
export type FakeCommand = (typeof FAKE_COMMANDS)[number];

/** What a stand-in prints and exits for one exact argument string. */
export type FakeAnswer = { stdout?: string; stderr?: string; exit?: number };

/** Answers keyed by the argument string the stand-in is called with, e.g. `"agent installed --json"`. */
export type FakeAnswers = Partial<Record<string, FakeAnswer>>;

export type FakeCall = { command: FakeCommand; args: string[] };

export type FakeCli = {
  /** The temp directory holding the stand-ins and their fake HOME. */
  dir: string;
  /** The fake HOME every stand-in runs under, so nothing resolves to a real home. */
  home: string;
  /** The allowlisted child env: `PATH` with `dir` first, `HOME`, `LANG`, `LC_*`. */
  env: NodeJS.ProcessEnv;
  /** Every call a stand-in received, in order. */
  calls(): FakeCall[];
  /** Forget the recorded calls. */
  reset(): void;
  /** Delete the temp directory. */
  dispose(): void;
};

/** Keys the harness never copies into a child env. Orca's own session variables must
 *  not reach a stand-in: the child would then be able to talk to the running host. */
const DROPPED_PREFIXES = ["ORCA_", "APS_", "FAKE_"];
const KEPT_PREFIXES = ["LANG", "LC_"];

function inheritedAllowlist(): NodeJS.ProcessEnv {
  const kept: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (DROPPED_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    if (KEPT_PREFIXES.some((prefix) => key.startsWith(prefix))) kept[key] = value;
  }
  return kept;
}

/** One call per line, arguments separated by a NUL so an argument may hold a space. */
function shellStandIn(command: FakeCommand, answers: FakeAnswers): string {
  const body = Object.entries(answers)
    .filter((entry): entry is [string, FakeAnswer] => entry[1] !== undefined)
    .map(([args, answer]) => {
      const out = answer.stdout === undefined ? "" : shellQuote(answer.stdout);
      const err = answer.stderr === undefined ? "" : shellQuote(answer.stderr);
      const exit = answer.exit ?? 0;
      return [
        `  ${shellQuote(args)})`,
        err === "" ? "" : `    printf '%s' ${err} >&2`,
        out === "" ? "" : `    printf '%s' ${out}`,
        `    exit ${exit} ;;`,
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");

  return [
    "#!/bin/sh",
    `printf '%s\\0' ${shellQuote(command)} "$@" >> "$FAKE_CLI_CALLS"; printf '\\0' >> "$FAKE_CLI_CALLS"`,
    'case "$*" in',
    body,
    "  *) printf 'unexpected arguments\\n' >&2; exit 127 ;;",
    "esac",
    "",
  ].join("\n");
}


/** POSIX single-quoting: a quote inside the text ends the run and reopens as a literal. */
function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/**
 * Create the stand-ins and their env. `answers[command]` is the argument-string table
 * for that command; a call no entry matches exits 127 with `unexpected arguments`.
 */
export function fakeCli(answers: Partial<Record<FakeCommand, FakeAnswers>> = {}): FakeCli {
  const dir = mkdtempSync(join(tmpdir(), "agent-profiles-cli-"));
  const home = join(dir, "home");
  const callsPath = join(dir, "calls.log");
  mkdirSync(home, { recursive: true });
  writeFileSync(callsPath, "");

  for (const command of FAKE_COMMANDS) {
    const path = join(dir, command);
    writeFileSync(path, shellStandIn(command, answers[command] ?? {}));
    chmodSync(path, 0o755);
  }

  const env: NodeJS.ProcessEnv = {
    ...inheritedAllowlist(),
    PATH: `${dir}:${process.env["PATH"] ?? ""}`,
    HOME: home,
    FAKE_CLI_CALLS: callsPath,
  };

  return {
    dir,
    home,
    env,
    calls() {
      const raw = readFileSync(callsPath, "utf8");
      const records: FakeCall[] = [];
      for (const record of raw.split("\0\0").filter((entry) => entry.length > 0)) {
        const [command, ...args] = record.split("\0");
        if (command === undefined || command === "") continue;
        records.push({ command: command as FakeCommand, args: args.filter((arg) => arg !== "") });
      }
      return records;
    },
    reset() {
      writeFileSync(callsPath, "");
    },
    dispose() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Every path under `dir`, so a test can assert the harness wrote nothing elsewhere. */
export function listFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...listFiles(path));
    else found.push(path);
  }
  return found;
}
