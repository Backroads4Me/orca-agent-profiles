// The fake-CLI harness every slice's tests build on.
//
// It writes `#!/bin/sh` stand-ins for the executables the plugin shells out to into
// one fresh `mkdtempSync(tmpdir())` directory and returns the directory, the child
// env that points at it, and the argv each stand-in was called with. Nothing else is
// written: the harness takes no path under a home directory, never reads a bot
// folder, and never reaches the Orca install, so a test cannot touch a live host.
//
// Three properties the slices that use it depend on:
//
//   - The calls log lives at a path baked into each script, not in an environment
//     variable. The CLI layer builds a child env from an allowlist, and a variable the
//     stand-ins needed would be stripped from it along with Orca's own.
//   - Answers are matched against argv element by element, never against one joined
//     string, so `bot tools add --team <a path with spaces>` matches, and an empty
//     argument is still an argument.
//   - A decision can be made between calls: rewrite a command's table, or drop in a
//     responder script that receives the argv and answers for itself.

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Loading the harness puts the process in test mode, the same as loading the fixtures.
import "./fixtures.ts";

/** The executables the plugin shells out to. */
export const FAKE_COMMANDS = ["orca-ide", "pi", "agy", "claude"] as const;
export type FakeCommand = (typeof FAKE_COMMANDS)[number];

/** What a stand-in prints and exits. */
export type FakeAnswer = { stdout?: string; stderr?: string; exit?: number };

/**
 * The answers for one command. A key is one exact argv, written as JSON, so an argument
 * may hold a space and an empty argument is still an argument. A bare answer repeats on
 * every matching call. An array, at any length, answers repeated calls in order, and a
 * call past the end of the queue is an unexpected call and exits 127 like any other, so
 * a plugin that calls twice where one was planned fails loudly instead of quietly
 * reusing the last answer.
 */
export type FakeAnswers = Record<string, FakeAnswer | FakeAnswer[]>;

export type FakeCall = { command: FakeCommand; args: string[] };

export type FakeCli = {
  /** The temp directory holding the stand-ins, their fake HOME, and their log. */
  dir: string;
  /** The fake HOME every stand-in runs under, so nothing resolves to a real home. */
  home: string;
  /** The allowlisted child env: `PATH` with `dir` first, `HOME`, `LANG`, `LC_*`. */
  env: NodeJS.ProcessEnv;
  /** Every call a stand-in received, in order. */
  calls(): FakeCall[];
  /** Forget the recorded calls. */
  reset(): void;
  /** Replace a command's answer table, for a decision taken later in a test. */
  setAnswers(command: FakeCommand, answers: FakeAnswers): void;
  /**
   * Install a shell script that decides the answer at call time. It receives the argv,
   * and its stdout and exit code become the stand-in's. Pass null to take it off.
   */
  responder(command: FakeCommand, script: string | null): void;
  /** Delete the temp directory. */
  dispose(): void;
};

const ARG_SEP = "\x1f"; // unit separator, between arguments of one call
const CALL_SEP = "\x1e"; // record separator, between calls

/** Keys the harness never copies into a child env. Orca's session variables must not
 *  reach a stand-in: the child would then be able to talk to the running host. */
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

/** POSIX single-quoting: a quote inside the text ends the run and reopens as a literal. */
function q(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

function printAnswer(answer: FakeAnswer, indent: string): string {
  const parts: string[] = [];
  if (answer.stderr !== undefined) parts.push(`printf '%s' ${q(answer.stderr)} >&2`);
  if (answer.stdout !== undefined) parts.push(`printf '%s' ${q(answer.stdout)}`);
  parts.push(`exit ${answer.exit ?? 0}`);
  return `${indent}${parts.join("; ")}`;
}

/** One `if` per registered argv, comparing the argument count and then each argument. */
function answerBlock(command: FakeCommand, answers: FakeAnswers, counterDir: string): string {
  const blocks: string[] = [];
  let entry = 0;
  for (const [key, value] of Object.entries(answers)) {
    const argv: unknown = JSON.parse(key);
    if (!Array.isArray(argv) || argv.some((arg) => typeof arg !== "string")) {
      throw new Error(`fakeCli: an answer key must be a JSON array of strings, got ${key}`);
    }
    // Braced, because POSIX sh reads `$10` as `${1}0`: from the tenth argument on, an
    // unbraced reference compares the wrong text and the call never matches.
    const test = [`[ "$#" -eq ${argv.length} ]`, ...argv.map((arg, at) => `[ "\${${at + 1}}" = ${q(arg)} ]`)].join(" && ");
    entry += 1;
    // A bare answer repeats on every matching call. An array is a queue at any length,
    // a one-element array included, so a call past its end exits 127.
    if (!Array.isArray(value)) {
      blocks.push(`if ${test}; then`, printAnswer(value, "  "), "fi");
      continue;
    }
    const queue = value;
    const counter = join(counterDir, `${command}-${entry}.n`);
    blocks.push(
      `if ${test}; then`,
      `  n=$(cat ${q(counter)} 2>/dev/null || echo 0); n=$((n + 1)); printf '%s' "$n" > ${q(counter)}`,
      ...queue.map((answer, at) => `  if [ "$n" -le ${at + 1} ]; then\n${printAnswer(answer, "    ")}\n  fi`),
      "fi",
    );
  }
  return blocks.join("\n");
}

function script(command: FakeCommand, answers: FakeAnswers, paths: { calls: string; counterDir: string; responder: string }): string {
  const log = q(paths.calls);
  return [
    "#!/bin/sh",
    // The call is logged first, so it is on the record whichever way it is answered.
    `printf '%s' ${q(command)} >> ${log}`,
    `for a in "$@"; do printf '%s' ${q(ARG_SEP)} >> ${log}; printf '%s' "$a" >> ${log}; done`,
    `printf '%s' ${q(CALL_SEP)} >> ${log}`,
    // A responder decides at call time and owns the answer entirely.
    `if [ -x ${q(paths.responder)} ]; then exec ${q(paths.responder)} "$@"; fi`,
    answerBlock(command, answers, paths.counterDir),
    `printf 'unexpected arguments\\n' >&2`,
    "exit 127",
    "",
  ].join("\n");
}

/**
 * Create the stand-ins and their env. A call no answer matches exits 127 with
 * `unexpected arguments`, so a test that expects a call cannot pass silently when the
 * plugin stops making it.
 */
export function fakeCli(answers: Partial<Record<FakeCommand, FakeAnswers>> = {}): FakeCli {
  const dir = mkdtempSync(join(tmpdir(), "agent-profiles-cli-"));
  const home = join(dir, "home");
  const counterDir = join(dir, "counters");
  const callsPath = join(dir, "calls.log");
  mkdirSync(home, { recursive: true });
  mkdirSync(counterDir, { recursive: true });
  writeFileSync(callsPath, "");

  const paths = (command: FakeCommand) => ({ calls: callsPath, counterDir, responder: join(dir, `${command}.responder`) });

  const install = (command: FakeCommand): void => {
    const path = join(dir, command);
    writeFileSync(path, script(command, answers[command] ?? {}, paths(command)));
    chmodSync(path, 0o755);
  };
  for (const command of FAKE_COMMANDS) install(command);

  const env: NodeJS.ProcessEnv = {
    ...inheritedAllowlist(),
    PATH: `${dir}:${process.env["PATH"] ?? ""}`,
    HOME: home,
  };

  return {
    dir,
    home,
    env,
    calls() {
      const raw = readFileSync(callsPath, "utf8");
      const records: FakeCall[] = [];
      for (const record of raw.split(CALL_SEP)) {
        if (record === "") continue;
        const [command, ...args] = record.split(ARG_SEP);
        if (command === undefined || command === "") continue;
        records.push({ command: command as FakeCommand, args });
      }
      return records;
    },
    reset() {
      writeFileSync(callsPath, "");
      for (const entry of readdirSync(counterDir)) rmSync(join(counterDir, entry), { force: true });
    },
    setAnswers(command, next) {
      answers[command] = next;
      // A queue counter belongs to the table it was counted against. Left in place, it
      // would start the new table's queue part-way through, as if earlier calls had
      // already spent its first answers.
      const stale = new RegExp(`^${command}-\\d+\\.n$`);
      for (const name of readdirSync(counterDir)) {
        if (stale.test(name)) rmSync(join(counterDir, name), { force: true });
      }
      install(command);
    },
    responder(command, source) {
      const path = join(dir, `${command}.responder`);
      if (source === null) {
        if (statSync(path, { throwIfNoEntry: false })?.isFile()) unlinkSync(path);
        return;
      }
      writeFileSync(path, `#!/bin/sh\n${source}\n`);
      chmodSync(path, 0o755);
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
