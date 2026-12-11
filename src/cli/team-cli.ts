#!/usr/bin/env node
// The owner-side team CLI: the commands a person or their agent uses to make and edit a team.
//
// The panel is the editor for a person at a keyboard, and the worker owns the running team's
// fields. Neither is usable from a shell, and an owner who wants a team written down before
// Orca is open - or who wants twenty teams made by a script - has no surface at all. This is
// that surface. It is a Node program, built to `team-cli.mjs` and installed in the stable copy
// directory beside `mcp-server.mjs`, so the command a skill tells a person to run is one path.
//
// What it must never do is write a file the plugin's own validator would refuse. Everything
// therefore runs through the shared layers rather than a second implementation of them:
// `loadTeamFile` reads and validates, `validateTeam` with the save gate judges the proposal,
// `gateIssues` decides what blocks a write, and `saveTeamFile` performs the only write. This
// module imports no fs write API of its own; every byte it puts on a disk goes through `WriteFs`.
//
// Three rules are the reason it exists in this shape:
//
//   - Nothing is written without `--yes`. Without it the run is a dry run: it prints the diff it
//     would apply and writes nothing, so a person reads the change before it exists.
//   - The stale read is the last moment at which this command can refuse a write. The bytes read at
//     the start of the run are compared with the bytes on disk immediately before the write, so a
//     save from the panel that landed in between stops this run rather than being lost under it.
//     Past that check the write is a rename, so a write by another process between the check and the
//     rename is overwritten without detection. The worker's `saveTeam` in
//     `src/worker/save-team.ts` carries the same limit.
//   - A directory holding two team files is a refusal, not a pick. Resolution comes from
//     `resolveTeamTarget`, which the MCP server and the worker resolve with the same five steps.
//     One walk means one folder cannot be answered differently by two surfaces.
//
// Exit codes: 0 nothing refused the file, 1 the file or the proposal fails the validator, 2 a
// refusal (a missing target, an ambiguous one, a stale read, or a usage error).
// Report lines go to stdout; the one-line reason for a refusal goes to stderr.
// 0 is not a claim that the team can run. A well-formed file that nothing refuses exits 0
// whether or not anyone can be dispatched from it; the runnability verdict is the sentence
// `validate` prints, and the field `dispatch.runnable` in its JSON. A member whose agent,
// model and effort are all blank dispatches on the host's own defaults, so its blanks hold
// nothing back; a lead with no agent, and a team with no switched-on member, leave the lead
// with nobody to send, and both hold the verdict back. A caller that needs "usable" reads those.
//
// Usage:
//   team-cli validate [--file <path>] [--json]
//   team-cli show [--file <path>] [--json]
//   team-cli create (--preset <id> | --from <path>) --file <path> [--team-name <name>] [--yes]
//   team-cli member add <name> --agent <id> --whenToUse <text> --writes <true|false> [fields] [--file <path>] [--yes]
//   team-cli member set <name> [fields] [--file <path>] [--yes]
//   team-cli member remove <name> [--index <n>] [--file <path>] [--yes]
//   team-cli member enable|disable <name> [--index <n>] [--file <path>] [--yes]
//   team-cli lead set [--name <n>] [--bot <bot id>] [--agent <id>] [--instructions <t>] [--file <path>] [--yes]
//   team-cli log add --dispatch <id> --member <name> --task <line> --reason <why> [--file <path>]
//   team-cli summary [--local <model> ...] [--file <path>]
//
// Fields a member verb accepts: --whenToUse, --notFor, --agent, --model, --effort,
// --instructions, --writes, --folders, --selection, --enabled, --icon, --color. Naming an
// optional one with an empty value clears it. `--folders` takes a comma-separated list.
//
// Editing keeps the file's own key order: the proposal is built from the file's own JSON with
// only the named fields touched, then handed to the validator. Rewriting the whole object the
// schema declares would make a one-field change show up as a change to every line of a file that
// is reviewed and shared through git.

import { createHash } from "node:crypto";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runCli, runOrcaJson, type CliResult, type RunOptions } from "../shared/cli.ts";
import { SELECTIONS } from "../shared/defaults.ts";
import { copyPreset } from "../shared/presets.ts";
import { codePresetProvider, listPresets, selectPreset, type PresetProvider } from "../shared/preset-provider.ts";
import { reportEntries, reportLayers } from "../shared/report.ts";
import { gateIssues, validateTeam, type TeamFile, type ValidationResult } from "../shared/schema.ts";
import { nameKey, slotValue } from "../shared/slots.ts";
import {
  MEMBER_KEY_ORDER,
  REQUIRED_LEAD_FIELDS,
  REQUIRED_MEMBER_FIELDS,
  locateMember as findSharedMember,
  setField as setSharedField,
} from "../shared/proposal.ts";
import {
  isTeamFileName,
  nodeReadFs,
  notATeamFileName,
  resolveTeamTarget,
  teamLocationAdvice,
  teamLocationSteps,
  type LoadedTeamFile,
  type ReadFs,
} from "../shared/team-target.ts";
import { describeCreateReadBack, describeCreateWrite, equalBytes, isExistsError, nodeWriteFs, readBack, readBackBytes, type ByteReadBack, type ReadBack, type WriteFs } from "../worker/fs-writer.ts";
import { createTeamFile, loadTeamFile, saveTeamFile, teamFileText, type CreateOutcome } from "../worker/teams.ts";

/** Nothing refused the file. Not a claim that the team can run: see the exit-code rule above. */
export const EXIT_OK = 0;
/** The file, or the proposal, fails the validator. */
export const EXIT_INVALID = 1;
/** A refusal: a missing or ambiguous target, a stale read, or a usage error. */
export const EXIT_REFUSED = 2;

/** Every line that is not a report line or a diff carries this, so the output stays grep-able. */
export const MESSAGE_PREFIX = "agent-profiles:";


/** How one flag's value is read. */
type FlagKind = "text" | "list" | "choice" | "boolean-text" | "integer";

type FlagSpec = { kind: FlagKind; choices?: readonly string[] };

/** A value one of the CLI's flags carries. */
export type FlagValue = string | boolean | string[] | number;

/** What a member verb can do to the member list. */
/** The verbs the command takes, in the order help and every refusal lists them. */
export const VERBS = ["validate", "show", "create", "member", "lead", "log", "summary"] as const;


export const MEMBER_ACTIONS = ["add", "set", "remove", "enable", "disable"] as const;

/** One member action, or nothing when the argument named something else. */
export function memberAction(value: string | undefined): (typeof MEMBER_ACTIONS)[number] | undefined {
  return MEMBER_ACTIONS.find((action) => action === value);
}

/** The member fields the CLI sets, with how each value is read. */
const MEMBER_FLAGS: Record<string, FlagSpec> = {
  name: { kind: "text" },
  whenToUse: { kind: "text" },
  notFor: { kind: "text" },
  agent: { kind: "text" },
  model: { kind: "text" },
  effort: { kind: "text" },
  instructions: { kind: "text" },
  writes: { kind: "boolean-text" },
  folders: { kind: "list" },
  // The values `--selection` accepts; the schema owns the meaning, this only reads the flag.
  selection: { kind: "choice", choices: SELECTIONS },
  enabled: { kind: "boolean-text" },
  pinned: { kind: "boolean-text" },
  icon: { kind: "text" },
  color: { kind: "text" },
};

/** The lead fields the CLI sets. The rest of a lead is the panel's or the worker's. */
const LEAD_FLAGS: Record<string, FlagSpec> = {
  name: { kind: "text" },
  bot: { kind: "text" },
  agent: { kind: "text" },
  instructions: { kind: "text" },
};

/** The dispatch details `log add` records from the caller. */
const LOG_FLAGS: Record<string, FlagSpec> = {
  dispatch: { kind: "text" },
  member: { kind: "text" },
  task: { kind: "text" },
  reason: { kind: "text" },
};

/** Repeated `--local` values identify which model counts toward the local share. */
const SUMMARY_FLAGS: Record<string, FlagSpec> = {
  local: { kind: "text" },
};

/** Flags every verb accepts, none of which is a team field. */
const CONTROL_FLAGS: Record<string, FlagSpec> = {
  file: { kind: "text" },
  yes: { kind: "boolean-text" },
  json: { kind: "boolean-text" },
  index: { kind: "integer" },
  preset: { kind: "text" },
  from: { kind: "text" },
  teamName: { kind: "text" },
  list: { kind: "boolean-text" },
};
/** The member fields a `member` or `lead` verb sets, in the order help lists them. */
const FIELD_FLAG_NAMES = Object.keys(MEMBER_FLAGS);

/**
 * The command's own usage text, which `--help` prints.
 *
 * Every name in it is read from the table that actually parses the arguments (`VERBS`,
 * `MEMBER_ACTIONS`, `CONTROL_FLAGS`, `FIELD_FLAG_NAMES`) rather than being written out again,
 * because a second list of the same vocabulary is a list that goes on saying `--enabled` after
 * the flag has been renamed. `tests/team-cli.test.ts` pins that each verb and each flag the
 * parser accepts appears here, so the drift fails a test instead of misleading a person.
 */
export function usageText(cwd: string): string[] {
  const bin = "team-cli";
  return [
    `${bin} reads and edits one team file, the JSON document that names a lead and the members it dispatches.`,
    "",
    "Usage:",
    `  ${bin} validate [--file <path>] [--json]`,
    `  ${bin} show [--file <path>] [--json]`,
    `  ${bin} create --list`,
    `  ${bin} create (--preset <id> | --from <path>) --file <path> [--team-name <name>] [--yes]`,
    `  ${bin} member add <name> --agent <id> --whenToUse <text> --writes <true|false> [fields] [--file <path>] [--yes]`,
    `  ${bin} member set <name> [fields] [--file <path>] [--yes]`,
    `  ${bin} member remove <name> [--index <n>] [--file <path>] [--yes]`,
    `  ${bin} member ${MEMBER_ACTIONS.filter((a) => a === "enable" || a === "disable").join("|")} <name> [--index <n>] [--file <path>] [--yes]`,
    `  ${bin} lead set [--name <n>] [--bot <bot id>] [--agent <id>] [--instructions <t>] [--file <path>] [--yes]`,
    `  ${bin} log add --dispatch <id> --member <name> --task <line> --reason <why> [--file <path>]`,
    `  ${bin} summary [--local <model> ...] [--file <path>]`,
    `  ${bin} help`,
    "",
    "Where the team file is, in the order it is looked for:",
    ...teamLocationSteps(cwd).map((step, index) => `  ${index + 1}. ${step}`),
    "",
    "Every verb but `create --list` and `help` names its file with --file, or is answered from the",
    "location above. `create` and the editing verbs show their change and write nothing until the",
    "same command is re-run with --yes; a file they do write is backed up beside itself first.",
    "",
    "Fields a member verb takes:",
    `  ${FIELD_FLAG_NAMES.map((f) => `--${f}`).join(", ")}.`,
    "  Naming an optional one with an empty value clears it; --folders takes a comma-separated list.",
    "  `log add` reads the worker's effective launch from `orchestration worker-show --dispatch <id> --json --full`.",
    "  `summary` counts recorded runs by agent and model; repeat `--local <model>` to calculate the local share.",
    "  An agent id comes from the Orca executable's `agent installed --json`, which lists the",
    "  agent CLIs on this host: `sh dev/orca-cli.sh agent installed --json` runs it the way",
    "  this repository does, since a bare `orca` is the screen reader on Linux.",
    "",
    "What the lines mean, and what the command returns:",
    "  a plain line    a failure of the file's own shape: it fails the run.",
    "  ! a line        a value the team leaves unchosen, such as a blank agent: reported, never failed.",
    "  ? a line        a host rule this command cannot ask: reported, never failed.",
    "  exit 0          nothing refused the file. The verdict line says what that is worth:",
    "                  `is not clean: ...` when the lead or every switched-on member has no",
    "                  agent, and `is not verified: ...` while host rules stay unasked, which",
    "                  is where they all sit because this command asks no host.",
    "  exit 1          the file or the proposal fails the validator.",
    "  exit 2          a refusal: no file found, two candidates, a stale read, or a usage error.",
  ];
}

/** A command the argument list named. */
export type Command =
  | { verb: "validate"; file?: string; json: boolean }
  | { verb: "show"; file?: string; json: boolean }
  | { verb: "create"; list: true }
  | { verb: "create"; preset?: string; from?: string; file?: string; teamName?: string; yes: boolean }
  | {
      verb: "member";
      action: (typeof MEMBER_ACTIONS)[number];
      name?: string;
      index?: number;
      fields: Record<string, FlagValue>;
      file?: string;
      yes: boolean;
    }
  | { verb: "lead"; action: "set"; fields: Record<string, FlagValue>; file?: string; yes: boolean }
  | { verb: "log"; action: "add"; dispatch: string; member: string; task: string; reason: string; file?: string }
  | { verb: "summary"; file?: string; local: string[] }
  | { verb: "help" };

/** `create --list`: name the shipped presets, reading and writing nothing. */
export type CreatePresets = { verb: "create"; list: true };

/** The verb that builds a team file, and the only `create` that can put bytes on disk. */
export type WriteTeam = { verb: "create"; preset?: string; from?: string; file?: string; teamName?: string; yes: boolean };
/** What the argument list said instead of a command. */
export type UsageFailure = { usage: string };

function fieldFlagsFor(verb: string): Record<string, FlagSpec> {
  if (verb === "member") return MEMBER_FLAGS;
  if (verb === "lead") return LEAD_FLAGS;
  if (verb === "log") return LOG_FLAGS;
  if (verb === "summary") return SUMMARY_FLAGS;
  return {};
}

/**
 * What a flag is called, ignoring the two ways a person may type it.
 *
 * Team fields are camelCase in the file (`whenToUse`) and command-line flags are usually
 * kebab-case (`--when-to-use`), and an owner should not have to remember which of the two a
 * given field is. Both spellings reach the same field name, which is what the team file is
 * written with.
 */
function flagKeyOf(name: string): string {
  return name.replace(/-/g, "").toLowerCase();
}

/** The field or control a typed flag names, in the spelling the tables and the file use. */
function canonicalFlag(specs: Record<string, FlagSpec>, typed: string): string | undefined {
  const key = flagKeyOf(typed);
  return Object.keys(specs).find((name) => flagKeyOf(name) === key);
}

function invalidFlagValue(flag: string, value: string, spec: FlagSpec): string | undefined {
  if (spec.kind === "choice") {
    const choices = spec.choices ?? [];
    if (!choices.includes(value)) return `--${flag} must be one of ${choices.join(", ")}`;
  }
  if (spec.kind === "integer" && !/^-?\d+$/.test(value)) return `--${flag} needs a whole number`;
  return undefined;
}

function readFlagValue(raw: string, spec: FlagSpec): FlagValue {
  if (spec.kind === "boolean-text") {
    if (raw === "true") return true;
    if (raw === "false") return false;
    return raw;
  }
  if (spec.kind === "list") {
    // A comma-separated list with blanks dropped, so `--folders ""` clears the field, which is
    // what naming an optional field with nothing means here.
    return raw
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "");
  }
  if (spec.kind === "integer") return Number.parseInt(raw, 10);
  return raw;
}

/**
 * Read one verb's argument list.
 *
 * A `--flag` followed by another `--flag` is a boolean, and a value that starts with `--` is
 * read as the next flag rather than swallowed as a value: `--agent --writes true` is a typo to
 * refuse, not an agent named `--writes`.
 */
export function parseCommand(argv: readonly string[]): Command | UsageFailure {
  const verb = argv[0];
  if (verb === undefined) return { usage: `name a verb: ${VERBS.join(", ")} or help` };
  // `--help`, `-h` and `help` all reach the same usage text. A person with no idea what the
  // command takes types the first two; `help` is what they type when they have given up on flags.
  if (verb === "--help" || verb === "-h" || verb === "help") return { verb: "help" };
  if (!(VERBS as readonly string[]).includes(verb)) {
    return { usage: `unknown verb "${verb}"; try ${VERBS.join(", ")} or help` };
  }

  const fieldFlags = fieldFlagsFor(verb);
  const fields: Record<string, FlagValue> = {};
  const control: Record<string, unknown> = {};
  const positionals: string[] = [];
  let rawAction: string | undefined;

  // `argv[0]` is the verb, so the arguments start after it; for `member` and `lead` the first
  // bare word after the verb is the action.
  for (let at = 1; at < argv.length; at += 1) {
    const token = argv[at] ?? "";
    if (token === "--") {
      positionals.push(...argv.slice(at + 1));
      break;
    }
    if (!token.startsWith("--")) {
      if (verb === "member" || verb === "lead" || verb === "log") {
        if (rawAction === undefined) rawAction = token;
        else positionals.push(token);
        continue;
      }
      return { usage: `${verb} takes no argument; did you mean --file ${token}?` };
    }
    const equals = token.indexOf("=");
    const typed = equals === -1 ? token.slice(2) : token.slice(2, equals);
    const field = canonicalFlag(fieldFlags, typed);
    const controlName = field === undefined ? canonicalFlag(CONTROL_FLAGS, typed) : undefined;
    const spec = field !== undefined ? fieldFlags[field] : controlName !== undefined ? CONTROL_FLAGS[controlName] : undefined;
    if (spec === undefined || (field === undefined && controlName === undefined)) {
      return { usage: `${verb} has no --${typed} flag` };
    }
    let raw: string;
    if (equals !== -1) raw = token.slice(equals + 1);
    else {
      const next = argv[at + 1];
      if (next === undefined || next.startsWith("--")) raw = "true";
      else {
        raw = next;
        at += 1;
      }
    }
    const invalid = invalidFlagValue(typed, raw, spec);
    if (invalid !== undefined) return { usage: invalid };
    if (field === "local") {
      const previous = fields["local"];
      fields["local"] = [...(Array.isArray(previous) ? previous : []), raw];
    } else if (field !== undefined) fields[field] = readFlagValue(raw, spec);
    else if (controlName !== undefined) control[controlName] = readFlagValue(raw, spec);
  }

  const text = (key: string): string | undefined => {
    const value = control[key];
    return typeof value === "string" ? value : undefined;
  };
  const bool = (key: string): boolean => control[key] === true;
  const file = text("file");
  const yes = bool("yes");
  const fileField = file === undefined ? {} : { file };

  if (verb === "validate") return { verb, ...fileField, json: bool("json") };
  if (verb === "show") return { verb, ...fileField, json: bool("json") };
  if (verb === "create") {
    if (positionals.length > 0) return { usage: "create takes no argument; its source is --preset or --from" };
    // `--list` answers on its own, before the source is asked for: a person choosing a preset
    // cannot name one yet, which is the whole reason they are asking. It reads nothing and writes
    // nothing, so it needs no `--file` and no `--yes`.
    if (bool("list")) return { verb, list: true };
    const preset = text("preset");
    const from = text("from");
    if ((preset === undefined) === (from === undefined)) {
      return { usage: "create names exactly one source: --preset <id> or --from <path>" };
    }
    const teamName = text("teamName");
    return {
      verb,
      ...(preset === undefined ? {} : { preset }),
      ...(from === undefined ? {} : { from }),
      ...fileField,
      ...(teamName === undefined ? {} : { teamName }),
      yes,
    };
  }

  if (verb === "summary") {
    if (positionals.length > 0) return { usage: "summary takes no argument; use --local to name a model" };
    const local = fields["local"];
    return {
      verb,
      ...fileField,
      local: Array.isArray(local) ? local.filter((value): value is string => typeof value === "string") : [],
    };
  }

  if (verb === "log") {
    if (rawAction !== "add") return { usage: `log has no "${rawAction ?? ""}" action; try add` };
    if (positionals.length > 0) return { usage: "log add takes no positional arguments; name its values with flags" };
    const required = (key: string): string | undefined => {
      const value = fields[key];
      return typeof value === "string" && value.trim() !== "" ? value : undefined;
    };
    const dispatch = required("dispatch");
    const member = required("member");
    const task = required("task");
    const reason = required("reason");
    if (dispatch === undefined) return { usage: "log add needs --dispatch <id>" };
    if (member === undefined) return { usage: "log add needs --member <name>" };
    if (task === undefined) return { usage: "log add needs --task <line>" };
    if (reason === undefined) return { usage: "log add needs --reason <why>" };
    return { verb, action: "add", dispatch, member, task, reason, ...fileField };
  }

  if (verb === "member") {
    const action = memberAction(rawAction);
    if (action === undefined) {
      return { usage: `member has no "${rawAction ?? ""}" action; try add, set, remove, enable or disable` };
    }
    const name = positionals[0];
    if (action !== "set" && (name === undefined || name.trim() === "")) return { usage: `member ${action} names its member` };
    if (positionals.length > 1) return { usage: `member ${action} takes one member name` };
    const index = control["index"];
    return {
      verb,
      action,
      ...(name === undefined ? {} : { name }),
      ...(typeof index === "number" ? { index } : {}),
      fields,
      ...fileField,
      yes,
    };
  }

  if (rawAction !== "set") return { usage: `lead has no "${rawAction ?? ""}" action; try set` };
  if (positionals.length > 0) return { usage: "lead set takes no argument" };
  return { verb: "lead", action: "set", fields, ...fileField, yes };
}

/** What a diff runner answered: a patch, or why there is none. */
export type DiffResult = { kind: "diff"; text: string } | { kind: "unavailable"; reason: string };

/** The outside world, all of it injectable, so a test drives the CLI with no disk and no git. */
export type CliDeps = {
  env: Record<string, string | undefined>;
  cwd: string;
  /** The CLI file's own directory: `team.json` beside it is one step of the resolution. */
  selfDir: string;
  readFs: ReadFs;
  writeFs: WriteFs;
  /** A line of report or diff output. */
  out(line: string): void;
  /** A status or refusal line. */
  err(line: string): void;
  /**
   * A reviewable diff between the file's current bytes and the proposed text. The proposal is
   * handed over as text, not as a path: a scratch file beside the team file would be a name this
   * run could only clear by pathname, which is how somebody else's file gets deleted.
   */
  diff(current: string, proposed: string): DiffResult;
  /** The clock a backup's name is taken from. */
  now(): Date;
  /**
   * The teams that ship with the plugin. Every preset this command reads comes from here: a
   * run with no provider injected is a type error, which is what keeps the CLI and the panel
   * reading one list (`src/shared/preset-provider.ts`).
   */
  presets: PresetProvider;
};


/**
 * The git diff between a file and a proposed text, through the shared command runner.
 *
 * The proposal reaches `git` on standard input as `-`, so no copy of it is ever put on the disk.
 * A scratch file beside the team file would be a name this run could only clear by pathname,
 * which can land on a file another process made, or leave it there; neither is asked of this run.
 * `git diff --no-index` exits 1 when the two sides differ and 0 when they do not, so an exit of 1
 * is the answer rather than a failure - but only beside a patch. A git that could not read one
 * side also exits 1, with nothing on stdout and its complaint on stderr, and that, like an exit
 * above 1 or a process that never started, means there is no diff to show, which the caller
 * answers by printing the proposal whole.
 */
export function gitDiffRunner(
  run: (command: string, args: readonly string[], opts?: RunOptions) => CliResult = (command, args, opts) => runCli(command, args, opts),
): (current: string, proposedText: string) => DiffResult {
  return (current, proposedText) => {
    let result: CliResult;
    try {
      result = run("git", ["diff", "--no-index", "--", current, "-"], { input: proposedText });
    } catch (error) {
      // A refused or missing program answers the same as one that never started: no diff.
      return { kind: "unavailable", reason: error instanceof Error ? error.message : String(error) };
    }
    if (result.exit === null) {
      return { kind: "unavailable", reason: result.spawnError === undefined ? "git did not answer" : `git did not run (${result.spawnError})` };
    }
    if (result.exit > 1) return { kind: "unavailable", reason: result.stderr.trim() === "" ? `git exited ${result.exit}` : result.stderr.trim() };
    // Exit 1 is the answer when a patch came with it. The same exit arrives from a git that could
    // not read one side - a current file that went away after the run read it - with stdout empty
    // and the reason on stderr, and calling that an empty diff would show the owner a preview of
    // nothing to approve. So the pair of them decides, and a silent exit 1 is no diff either.
    if (result.exit === 1) {
      const complaint = result.stderr.trim();
      if (complaint !== "") return { kind: "unavailable", reason: complaint };
      if (result.stdout.trim() === "") return { kind: "unavailable", reason: "git exited 1 without a patch" };
    }
    return { kind: "diff", text: result.stdout };
  };
}

/** The dependencies the installed CLI runs with. */
export function productionDeps(overrides: Partial<CliDeps> = {}): CliDeps {
  const env = process.env;
  // Every override is taken as given, `presets` included: the one place that decides what a handover
  // that is not a source means is `usablePresetProvider`, which `listPresets` and `selectPreset` apply
  // to whatever they are asked to read. A field left out of the overrides keeps the shipped default
  // below, and a field named and handed nothing is refused by the provider module the moment a command
  // reaches for it, so no second opinion about the same bad input exists to drift from the first.
  return {
    env,
    cwd: process.cwd(),
    selfDir: dirname(fileURLToPath(import.meta.url)),
    readFs: nodeReadFs,
    writeFs: nodeWriteFs,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    diff: gitDiffRunner(),
    now: () => new Date(),
    presets: codePresetProvider(),
    ...overrides,
  };
}


/** A refusal, in the one voice: prefixed, on stderr, and explicit that nothing was written. */
function refuse(deps: CliDeps, reason: string): number {
  deps.err(`${MESSAGE_PREFIX} ${reason}`);
  return EXIT_REFUSED;
}

function printReport(deps: CliDeps, answer: Pick<ValidationResult, "issues" | "unverified">): void {
  for (const entry of reportEntries(reportLayers(answer))) {
    deps.out(entry.marker === "" ? `${entry.path}: ${entry.message}` : `${entry.marker} ${entry.path}: ${entry.message}`);
  }
}

/** The stamp a backup's name carries: sortable, and the same through one run. */
function stamp(deps: CliDeps): string {
  return deps.now().toISOString().replace(/[-:.]/g, "").replace(/Z$/, "Z");
}

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function asRecord(value: unknown): Record<string, unknown> {
  return (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
}

/** The proposal a verb produced, or the reason the verb stopped before one existed. */
type Edit = { ok: true; proposed: Record<string, unknown>; summary: string } | { ok: false; reason: string };

/**
 * The member the command means: by index when one was given, by name otherwise.
 *
 * Names are compared trimmed and case-folded (`nameKey`), because that is how the validator
 * compares them and a difference in case is not a different member. Two members holding the name
 * is refused rather than guessed at: the validator already treats a duplicate name as a broken
 * file, and picking one of two indistinguishable members by position would be a coin toss on
 * which one the lead loses.
 */
function locateMember(team: TeamFile, name: string | undefined, index: number | undefined): { at: number } | { refusal: string } {
  // Which member a name or a position means is decided once, in `src/shared/proposal.ts`,
  // for the panel, the roster and this command alike. What this function adds is the
  // sentence: a person reads it to decide what to type next, so it names the members the
  // team holds and the position to fall back on.
  const found = findSharedMember(team.members, {
    ...(name === undefined ? {} : { name }),
    ...(index === undefined ? {} : { index }),
  });
  if ("at" in found) return found;
  const detail = found.detail;
  const listed = detail.names.length === 0 ? "(none)" : detail.names.join(", ");
  switch (found.refusal) {
    case "member index out of range":
      return { refusal: `there is no member at index ${String(detail.index)}; the team holds ${String(detail.count)}. Nothing was written.` };
    case "no member name given":
      return { refusal: "no member name was given" };
    case "no member of that name":
      return { refusal: `no member is named ${detail.name}; the team holds: ${listed}. Nothing was written.` };
    case "several members hold that name":
      return {
        refusal: `${detail.name} is held by ${String(detail.indexes?.length ?? 0)} members (indexes ${(detail.indexes ?? []).join(", ")}). Name the member with --index; nothing was written.`,
      };
    default:
      return { refusal: `${found.reason}. Nothing was written.` };
  }
}

/**
 * Set one field of one object, in place.
 *
 * Naming an optional field with an empty value removes the key rather than writing `""`: an
 * absent `model` means "the agent's own default", where an empty one is a model called nothing.
 * `enabled` has one rule that both `--enabled` and `member enable|disable` go through, because
 * two implementations of "enabled" could drift into disagreeing about it.
 */
function setField(target: Record<string, unknown>, name: string, value: FlagValue, required: readonly string[]): void {
  // A whole number is what `--index` parses and no team-file field holds one, so a field is
  // never set from a number; the shared rule takes the values a team file can carry.
  if (typeof value === "number") return;
  setSharedField(target, name, value, required);
}


/** Apply one verb's edit to the file's own parsed object. */
function applyEdit(command: Command, team: TeamFile, source: Record<string, unknown>): Edit {
  if (command.verb === "member") {
    const rawMembers = source["members"];
    if (!Array.isArray(rawMembers)) return { ok: false, reason: "the team holds no members to edit; nothing was written" };

    if (command.action === "add") {
      for (const required of ["agent", "whenToUse", "writes"] as const) {
        if (command.fields[required] === undefined) {
          return { ok: false, reason: `member add needs --${required}; nothing was written` };
        }
      }
      const name = command.name ?? "";
      if (nameKey(name) === undefined) return { ok: false, reason: "member add names its member; nothing was written" };
      const member: Record<string, unknown> = {};
      for (const key of MEMBER_KEY_ORDER) {
        if (key === "name") member["name"] = name;
        else if (command.fields[key] !== undefined) member[key] = command.fields[key];
      }
      rawMembers.push(member);
      return { ok: true, proposed: source, summary: `added member ${name} to a team of ${team.members.length}` };
    }

    const found = locateMember(team, command.name, command.index);
    if ("refusal" in found) return { ok: false, reason: found.refusal };

    if (command.action === "remove") {
      const removed = rawMembers.splice(found.at, 1);
      const label = String(asRecord(removed[0])["name"] ?? found.at);
      return { ok: true, proposed: source, summary: `removed member ${label}` };
    }
    if (command.action === "enable" || command.action === "disable") {
      setField(asRecord(rawMembers[found.at]), "enabled", command.action === "enable", REQUIRED_MEMBER_FIELDS);
      return { ok: true, proposed: source, summary: `${command.action}d member ${command.name ?? found.at}` };
    }

    const member = asRecord(rawMembers[found.at]);
    const touched: string[] = [];
    for (const [name, value] of Object.entries(command.fields)) {
      setField(member, name, value, REQUIRED_MEMBER_FIELDS);
      touched.push(name);
    }
    if (touched.length === 0) return { ok: false, reason: "member set names no field to change; nothing was written" };
    return { ok: true, proposed: source, summary: `set ${touched.join(", ")} on member ${command.name ?? found.at}` };
  }

  if (command.verb === "lead") {
    const lead = asRecord(source["lead"]);
    const touched: string[] = [];
    for (const [name, value] of Object.entries(command.fields)) {
      setField(lead, name, value, REQUIRED_LEAD_FIELDS);
      touched.push(name);
    }
    if (touched.length === 0) return { ok: false, reason: "lead set names no field to change; nothing was written" };
    source["lead"] = lead;
    return { ok: true, proposed: source, summary: `set ${touched.join(", ")} on the lead` };
  }

  return { ok: false, reason: "this verb writes nothing" };
}

function resolveAgainst(cwd: string, path: string): string {
  return path.startsWith("/") ? path : join(cwd, path);
}

function parseSource(text: string, path: string): { value: Record<string, unknown> } | { reason: string } {
  try {
    return { value: asRecord(JSON.parse(text) as unknown) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { reason: `${path} is not valid JSON: ${reason}` };
  }
}

/** The proposal `create` builds, from a preset or a copy of another team. */
async function buildCreation(command: WriteTeam, deps: CliDeps): Promise<Edit> {
  if (command.preset !== undefined) {
    const chosen = await selectPreset(deps.presets, command.preset);
    if (!chosen.ok) return { ok: false, reason: `${chosen.refusal}. Nothing was written` };
    const team = asRecord(copyPreset(chosen.preset) as unknown);
    if (command.teamName !== undefined) team["team"] = { ...asRecord(team["team"]), "name": command.teamName };
    return { ok: true, proposed: team, summary: `the ${chosen.preset.id} preset (${chosen.preset.name})` };
  }

  const from = resolveAgainst(deps.cwd, command.from ?? "");
  const loaded = loadTeamFile(from, deps.readFs);
  if (!loaded.ok) return { ok: false, reason: readRefusal(loaded) };
  const source = parseSource(loaded.text, loaded.path);
  if (!("value" in source)) return { ok: false, reason: source.reason };
  if (command.teamName !== undefined) source.value["team"] = { ...asRecord(source.value["team"]), "name": command.teamName };
  return { ok: true, proposed: source.value, summary: `a copy of ${loaded.path}` };
}

/** The file a verb will edit, in the one resolution order, or the refusal that stopped it. */
function targetOf(command: Command, deps: CliDeps): { path: string; origin: string } | { refusal: string } {
  const file = "file" in command ? command.file : undefined;
  const argv: string[] = file === undefined ? [] : ["--file", file];
  const target = resolveTeamTarget({ argv, env: deps.env, besideDir: deps.selfDir, cwd: deps.cwd });
  if ("path" in target) return { path: target.path, origin: target.origin };
  if ("ambiguity" in target) {
    return {
      refusal: `${target.ambiguity.dir} holds more than one team file: ${target.ambiguity.names.join(", ")}. Name the file with --file; nothing was guessed and nothing was written.`,
    };
  }
  // An unlistable directory is its own refusal: saying "no team file" here would claim the
  // owner has none when the walk never got to read the folder.
  if ("unlistable" in target) {
    return {
      refusal: `the search for a team file could not list ${target.unlistable.dir}, and none was found above it. Name the file with --file; nothing was guessed and nothing was written.`,
    };
  }
  if ("notFound" in target) return { refusal: `${target.notFound.advice}; nothing was written` };
  return { refusal: `${target.error}; nothing was written` };
}

/**
 * The read refusal's exact words, chosen by the failure's `kind`.
 *
 * The branch is on the discriminator and never on the wording: `loadTeamFile` owns these
 * sentences, and a CLI that recognised them by their prose would change behaviour silently
 * whenever one was rephrased.
 *
 * `unreadable` and `invalid` already name the path, so they pass through. A `refused` file
 * says `path.field: message`, which reads as a bare field path unless it is introduced as
 * what it is.
 */
export function readRefusal(loaded: Extract<LoadedTeamFile, { ok: false }>): string {
  switch (loaded.kind) {
    case "unreadable":
    case "invalid":
      return loaded.failure;
    case "refused":
      return `${loaded.path} is not readable as a team: ${loaded.failure}`;
  }
}


/** The proposal's diff against the file it would replace, printed for whoever is watching. */
function printDiff(deps: CliDeps, path: string, text: string, isNew: boolean): void {
  if (isNew) {
    deps.out("--- /dev/null");
    deps.out(`+++ b/${path}`);
    for (const line of text.split("\n")) {
      if (line !== "") deps.out(`+${line}`);
    }
    return;
  }
  const result = deps.diff(path, text);
  if (result.kind === "diff") {
    deps.out(result.text);
    return;
  }
  deps.err(`${MESSAGE_PREFIX} no diff available (${result.reason}); the whole proposal follows instead`);
  deps.out(text);
}

function dryRunStop(deps: CliDeps, path: string): number {
  deps.out(`${MESSAGE_PREFIX} nothing was written; re-run with --yes to apply the change to ${path}`);
  return EXIT_OK;
}

/** Read the file back through the one reader and report what the validator now says. */
function confirmWrite(deps: CliDeps, path: string): number {
  const after = loadTeamFile(path, deps.readFs);
  if (!after.ok) {
    deps.err(`${MESSAGE_PREFIX} ${path} was written but does not read back as a team: ${after.failure}`);
    return EXIT_INVALID;
  }
  printReport(deps, after.validation);
  return gateIssues(after.validation, "save").length > 0 ? EXIT_INVALID : EXIT_OK;
}

/**
 * Whether a lead could dispatch a single worker from this team, and what stops it.
 *
 * A member whose `agent`, `model` and `effort` are all blank dispatches on the host's own
 * defaults, so its blanks are not a gap. Structure cannot answer this: a file can satisfy
 * every shape rule, be refused by no gate, and still leave the lead with nobody to send.
 * `reportParts` counts the unchosen values; this says who they are, because the verdict of
 * clean has to be withholdable on the fact and the sentence that withholds it has to name a
 * number rather than gesture.
 *
 * Two separate failures are kept apart: a lead with no agent cannot start, and a lead with
 * no switched-on member has nobody to start. A member with `enabled: false` is not counted
 * as available, since the lead cannot reach it either way.
 */
export type Dispatchability = {
  /** True when verified runnable, false when known blocked, and null while host checks are unverified. */
  runnable: boolean | null;
  /** True when the lead's own `agent` is blank. */
  leadBlank: boolean;
  /** The members switched on: the pool the lead may choose from. */
  enabledMembers: number;
  /** How many of that pool leave `agent` blank. Blank members dispatch on the host's own
   *  defaults, so the count informs a person and blocks nothing. */
  enabledMembersBlank: number;
};

/** Read a team's dispatchability from its settings and the validator's host findings. */
export function dispatchability(team: TeamFile, validation: ValidationResult): Dispatchability {
  const enabled = team.members.filter((member) => member.enabled !== false);
  const leadBlank = slotValue("agent", team.lead.agent) === undefined;
  const enabledMembersBlank = enabled.filter((member) => slotValue("agent", member.agent) === undefined).length;
  const configured = !leadBlank && enabled.length > 0;
  const blocked = gateIssues(validation, "save").length > 0 || validation.issues.some((issue) => issue.layer === "host");
  const runnable = !configured || blocked
    ? false
    : validation.unverified.length > 0
      ? null
      : true;
  return {
    runnable,
    leadBlank,
    enabledMembers: enabled.length,
    enabledMembersBlank,
  };
}

/**
 * The sentence `validate` prints where a runnable team would have heard "is clean".
 *
 * It names what is missing in plain words, and it says in plain words that the lead can
 * dispatch nothing, so the absence of a failure is never read as permission to hand the
 * file to a lead.
 */
export function unrunnableVerdict(answer: Dispatchability): string {
  const parts: string[] = [];
  if (answer.leadBlank) parts.push("the lead has no agent");
  if (answer.enabledMembers === 0) parts.push("the team has no member switched on");
  const what = parts.length === 0 ? "no profile is ready to run" : parts.join(", and ");
  return `is not clean: ${what}, so the lead can dispatch nothing from it`;
}

function unverifiedVerdict(count: number): string {
  const checks = count === 1 ? "host check" : "host checks";
  return `is not verified: ${String(count)} ${checks} were not checked; no runnability claim is available`;
}

function runValidate(command: Extract<Command, { verb: "validate" }>, deps: CliDeps): number {
  const target = targetOf(command, deps);
  if ("refusal" in target) return refuse(deps, target.refusal);
  const loaded = loadTeamFile(target.path, deps.readFs);
  if (!loaded.ok) return refuse(deps, readRefusal(loaded));

  // Which findings block is the validator's answer, not this command's opinion: the save gate
  // decides structure. A host rule the command cannot ask stays unverified, which is amendment
  // 2's rule for a read-only consumer: an unanswered host rule is never a failure.
  const answer = loaded.validation;
  const blocking = gateIssues(answer, "save");
  const ready = dispatchability(loaded.team, answer);
  const clean = blocking.length === 0 && ready.runnable === true;
  if (command.json) {
    deps.out(
      JSON.stringify(
        {
          path: target.path,
          origin: target.origin,
          gate: "save",
          // The same verdict the text branch prints, so a machine reading `clean` is not handed
          // the structure-only answer a person is no longer given. `dispatch` carries the counts
          // behind it and the reason, so a caller can tell a dead team from an unasked check.
          clean,
          dispatch: ready,
          issues: answer.issues,
          unverified: answer.unverified,
        },
        null,
        2,
      ),
    );
  } else {
    deps.out(`${MESSAGE_PREFIX} ${target.path} (${target.origin})`);
    printReport(deps, answer);
    // "is clean" is a verdict, not the absence of a failure, so it is withheld from a team that
    // cannot dispatch anyone: `blocking.length === 0` is equally true when every profile checked
    // out and when there was no profile to check. Exit code answers a separate question and is
    // decided at the end of this function, beside the rule that states what 0 means.
    if (blocking.length === 0) {
      const verdict = ready.runnable === true
        ? "is clean"
        : ready.runnable === false
          ? unrunnableVerdict(ready)
          : unverifiedVerdict(answer.unverified.length);
      deps.out(`${MESSAGE_PREFIX} ${target.path} ${verdict}`);
    }
  }
  // The exit-code rule, as implemented here: `validate` exits 1 when something refuses the file
  // and 0 when nothing does. A team whose profiles have no agent is well-formed and unchosen, and
  // the save gate refuses unchosen values never (amendment 5), so it stays exit 0 with the
  // non-clean verdict above, and `npm run teams` keeps passing on the shipped preset,
  // which ships blanks on purpose. Exit 0 therefore means "nothing refused this file" and never
  // "this team can run": the two are deliberately different answers, and the only claim of
  // runnability a caller may read is `is clean` or `dispatch.runnable`, both of which withhold
  // it. Nothing in the plugin treats this 0 as usable; the caller that reads 0 as a verdict is
  // `confirmWrite` after its own write, and it checks the same save gate, not this line.
  return blocking.length > 0 ? EXIT_INVALID : EXIT_OK;
}

function runShow(command: Extract<Command, { verb: "show" }>, deps: CliDeps): number {
  const target = targetOf(command, deps);
  if ("refusal" in target) return refuse(deps, target.refusal);
  const loaded = loadTeamFile(target.path, deps.readFs);
  if (!loaded.ok) return refuse(deps, readRefusal(loaded));
  // Which file was read is a status line, so it goes to stderr and stdout stays a clean file a
  // person can redirect.
  deps.err(`${MESSAGE_PREFIX} ${target.path} (${target.origin})`);
  deps.out(command.json ? `${JSON.stringify(loaded.team, null, 2)}\n` : loaded.text);
  return EXIT_OK;
}

type LaunchValues = { agent: string; model: string; readError?: string };

function hashKey(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** A log folder is private to this plugin and keyed by the canonical team-file path. */
function routingLogDir(home: string, teamPath: string): string {
  return join(home, ".orca", "scripts", "agent-profiles", "dispatch-log", hashKey(resolvePath(teamPath)));
}

/**
 * One launch field, read across every place the launch record can sit.
 *
 * The values the run actually used are the `effective` ones, so every effective value beats every
 * requested one, and a requested value answers only where no place carries an effective value.
 * A blank, a null and an absent value are all the same answer: nothing was recorded.
 */
function launchField(records: readonly Record<string, unknown>[], field: "agent" | "model"): string | undefined {
  for (const set of ["effective", "requested"] as const) {
    for (const record of records) {
      const value = asRecord(record[set])[field];
      if (typeof value === "string" && value.trim() !== "") return value;
    }
  }
  return undefined;
}

/**
 * The agent and model a dispatch ran with, for the routing log.
 *
 * `worker-show --json --full` answers the launch as a pair of sets, `requested` and `effective`,
 * and it keeps that record in more than one place: beside the worker's own data, and inside the
 * start options the worker was created with, at `result.worker.startOptions.launch`. Every place
 * is read so a launch recorded in either one is a confirmed launch. A member dispatched with no
 * model has nothing recorded for it, which stays unconfirmed rather than naming a model nobody
 * ran.
 */
function workerLaunchValues(dispatch: string, deps: CliDeps): LaunchValues {
  try {
    const answer = runOrcaJson(
      ["orchestration", "worker-show", "--dispatch", dispatch, "--json", "--full"],
      { env: deps.env },
    );
    if (!answer.ok) return { agent: "unconfirmed", model: "unconfirmed", readError: answer.reason };
    const result = asRecord(answer.result);
    const worker = asRecord(result["worker"]);
    const startOptions = asRecord(worker["startOptions"]);
    const records = [asRecord(result["launch"]), asRecord(worker["launch"]), asRecord(startOptions["launch"])];
    const agent = launchField(records, "agent");
    const model = launchField(records, "model");
    if (agent === undefined || model === undefined) {
      return {
        agent: "unconfirmed",
        model: "unconfirmed",
        readError: "worker-show did not report the agent and model that ran",
      };
    }
    return { agent, model };
  } catch (error) {
    return { agent: "unconfirmed", model: "unconfirmed", readError: error instanceof Error ? error.message : String(error) };
  }
}

function runLogAdd(command: Extract<Command, { verb: "log" }>, deps: CliDeps): number {
  const target = targetOf(command, deps);
  if ("refusal" in target) return refuse(deps, target.refusal);
  const loaded = loadTeamFile(target.path, deps.readFs);
  if (!loaded.ok) return refuse(deps, readRefusal(loaded));
  if (!loaded.team.members.some((member) => nameKey(member.name) === nameKey(command.member))) {
    return refuse(deps, `${target.path} has no member named ${command.member}; no routing entry was written`);
  }

  const home = deps.env["HOME"];
  if (home === undefined || home.trim() === "") return refuse(deps, "HOME is unset; no routing entry was written");

  const launch = workerLaunchValues(command.dispatch, deps);
  const entry = {
    recordedAt: deps.now().toISOString(),
    dispatch: command.dispatch,
    member: command.member,
    task: command.task,
    reason: command.reason,
    agent: launch.agent,
    model: launch.model,
    launchRead: launch.readError === undefined ? "confirmed" : "unconfirmed",
    ...(launch.readError === undefined ? {} : { readError: launch.readError }),
  };
  const directory = routingLogDir(home, target.path);
  const path = join(directory, `${hashKey(command.dispatch)}.json`);
  try {
    deps.writeFs.mkdir(directory);
    deps.writeFs.createExclusive(path, bytesOf(`${JSON.stringify(entry)}\n`), 0o600);
  } catch (error) {
    if (isExistsError(error)) return refuse(deps, `${command.dispatch} already has a routing entry; nothing was overwritten`);
    const reason = error instanceof Error ? error.message : String(error);
    return refuse(deps, `${path} could not be written (${reason})`);
  }

  deps.out(`${MESSAGE_PREFIX} logged dispatch ${command.dispatch} for ${command.member}`);
  if (launch.readError !== undefined) {
    deps.err(`${MESSAGE_PREFIX} launch values are unconfirmed: ${launch.readError}`);
  }
  return EXIT_OK;
}

type RoutingEntry = { agent: string; model: string };

function isRoutingEntry(value: unknown): value is RoutingEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry["agent"] === "string" && typeof entry["model"] === "string";
}

function runSummary(command: Extract<Command, { verb: "summary" }>, deps: CliDeps): number {
  const target = targetOf(command, deps);
  if ("refusal" in target) return refuse(deps, target.refusal);
  const loaded = loadTeamFile(target.path, deps.readFs);
  if (!loaded.ok) return refuse(deps, readRefusal(loaded));
  const home = deps.env["HOME"];
  if (home === undefined || home.trim() === "") return refuse(deps, "HOME is unset; no routing summary is available");

  const directory = routingLogDir(home, target.path);
  const listed = deps.readFs.list(directory);
  const cause = listed === undefined ? deps.readFs.cause?.(directory) : undefined;
  if (listed === undefined && cause !== "no file at this path") {
    return refuse(deps, `${directory} could not be listed (${cause ?? "the filesystem did not answer"})`);
  }
  const files = listed ?? [];

  const entries: RoutingEntry[] = [];
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    const path = join(directory, file);
    if (deps.writeFs.entry(path).kind !== "file") {
      return refuse(deps, `${path} is not a regular routing entry; no partial summary was printed`);
    }
    const bytes = deps.writeFs.readNoFollow(path);
    if (bytes === undefined) return refuse(deps, `${path} could not be read as a regular routing entry`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return refuse(deps, `${path} is not valid JSON; no partial summary was printed`);
    }
    if (!isRoutingEntry(parsed)) return refuse(deps, `${path} has no agent and model fields; no partial summary was printed`);
    entries.push(parsed);
  }

  const counts = (key: keyof RoutingEntry): [string, number][] => {
    const totals = new Map<string, number>();
    for (const entry of entries) totals.set(entry[key], (totals.get(entry[key]) ?? 0) + 1);
    return [...totals.entries()].sort(([left], [right]) => left.localeCompare(right));
  };
  const localModels = new Set(command.local);
  const localRuns = entries.filter((entry) => localModels.has(entry.model)).length;
  const localPercent = entries.length === 0 ? 0 : Math.round((localRuns / entries.length) * 100);

  const dispatchWord = entries.length === 1 ? "logged dispatch" : "logged dispatches";
  deps.out(`${MESSAGE_PREFIX} ${loaded.team.team.name}: ${entries.length} ${dispatchWord}`);
  for (const [agent, count] of counts("agent")) deps.out(`agent ${agent}: ${count}`);
  for (const [model, count] of counts("model")) deps.out(`model ${model}: ${count}`);
  deps.out(`local share: ${localRuns}/${entries.length} (${String(localPercent)}%)`);
  return EXIT_OK;
}

/**
 * The write verbs' guard on a file name a person gave with `--file`.
 *
 * A team saved under a name that does not end `.team.json` is a file no team tool will open: the
 * search will never reach it, the bar will never name it, and the person holding it has nothing
 * that can check it. The rule is `isTeamFileName` and the sentence is `notATeamFileName`, both in
 * `src/shared/team-target.ts`, so the command line and the panel refuse one name in one way. The
 * read verbs are not guarded, and neither is a file the resolution found on its own, which is a
 * name the plugin chose rather than one it was handed.
 */
function writeNameRefusal(command: Command, path: string): string | undefined {
  return "file" in command && command.file !== undefined && !isTeamFileName(path) ? notATeamFileName(path) : undefined;
}

/**
 * What a create that did not reach `created` says, or nothing when it did.
 *
 * Each outcome gets its own sentence because the disk states differ. The name taken at open and
 * nothing created at all are this command's to word. Anything else means bytes reached the path,
 * and those are the writer's words - which file is there, whether this command made it, and what
 * to do next - the same ones the worker answers with. Calling a create that put bytes on the disk
 * "nothing was written" would be a lie about a person's team file, and a create has no earlier
 * file to have left as it was.
 */
function createFailure(path: string, created: CreateOutcome): string | undefined {
  switch (created.status) {
    case "created":
      return undefined;
    case "exists":
      return `${path} already exists; create never overwrites. Choose another file name or edit the existing team.`;
    case "not-created":
      return `${path} was not created (${created.reason}). Nothing stands at the path; nothing was written`;
    default:
      // Which file stands at the path, whether this command made it, and what the person can do
      // next belong to the writer, in the words the worker answers with too. One failed create
      // cannot be allowed two stories, and a refusal that names only the problem leaves the
      // person to work the fix out from the source.
      return describeCreateWrite(path, created, { actor: "this command" });
  }
}

/**
 * What an edit says when the write went in and the read-back did not agree with it.
 *
 * Same fact as the create's failure, one different remedy: an edit had an earlier file, and this
 * command copied it aside before writing, so the person is pointed at that copy rather than at a
 * new file name. The bytes compared are the ones this call wrote, never the ones the stale check
 * read before the write.
 */
function describeEditReadBack(path: string, back: Exclude<ReadBack, "holds-these-bytes">, backup: string): string {
  const restore = `The bytes it replaced are at ${backup}: copy that file back to ${path} to have the team as it was, then run the edit again`;
  // The bytes arrived and the bits did not, which is its own fact and not a byte failure wearing a
  // disguise: the person needs to know the file is readable and their bytes are in it, and that the mode
  // is the one thing this command will not vouch for.
  if (back === "holds-other-bits" || back === "bits-unknown") {
    const said = back === "holds-other-bits"
      ? "does not carry the permission bits this command decided on"
      : "would not say what permission bits it carries";
    return `${path} was written and holds the bytes this command wrote, but it ${said}, so this command cannot call the file's mode its own. Check the mode yourself before trusting the file. ${restore}`;
  }
  if (back === "cannot-read") {
    return `${path} was written and nothing readable stands at it now, so this command cannot say what is there. ${restore}`;
  }
  return `${path} was written and does not hold the bytes this command wrote. This command does not delete a file by name, so whatever stands at the path is still there. ${restore}`;
}

async function runCreate(command: WriteTeam, deps: CliDeps): Promise<number> {
  if (command.file === undefined || command.file.trim() === "") {
    return refuse(deps, "create names its target with --file; nothing was written");
  }
  const path = resolveAgainst(deps.cwd, command.file);
  // The name a person gave is judged before the file is looked at or built: a team created under a
  // name no team tool will open is a file nothing can check, and `create` is how such a file gets
  // made. The rule is the shared one, so the command line and the panel refuse the same name in the
  // same words.
  const name = writeNameRefusal(command, path);
  if (name !== undefined) return refuse(deps, `${name}; nothing was written`);
  if (deps.writeFs.exists(path)) {
    return refuse(deps, `${path} already exists; create never overwrites. Choose another file name or edit the existing team.`);
  }

  const built = await buildCreation(command, deps);
  if (!built.ok) return refuse(deps, built.reason);

  const answer = validateTeam(built.proposed);
  if (gateIssues(answer, "save").length > 0) {
    deps.out(`${MESSAGE_PREFIX} ${path} would not be a valid team:`);
    printReport(deps, answer);
    deps.out(`${MESSAGE_PREFIX} nothing was written`);
    return EXIT_INVALID;
  }

  const text = teamFileText(built.proposed);
  deps.out(`${MESSAGE_PREFIX} would create ${path} from ${built.summary}`);
  printDiff(deps, path, text, true);
  if (!command.yes) return dryRunStop(deps, path);

  // The create is exclusive, so the absence that matters is established by the write itself
  // rather than by the look above: a file that appeared in between is refused here instead of
  // renamed over. The earlier check stays because it is the sentence a person needs before the
  // command builds a document at all, but it is not what protects the file.
  let created: CreateOutcome;
  try {
    created = createTeamFile(path, text, deps.writeFs);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return refuse(deps, `${path} was not created (${reason}). Nothing stands at the path; nothing was written`);
  }
  const failed = createFailure(path, created);
  if (failed !== undefined) return refuse(deps, failed);
  // The same look the worker takes before it answers `saved`. That the name went in is a fact
  // about the exclusive open; what the path gives back is a second question, and a person who
  // reads "created" is entitled to believe a team file is standing there. A create has no earlier
  // file to fall back on, so the sentence that says it did not read back carries the two ways out.
  const back = readBackBytes(path, bytesOf(text), deps.writeFs);
  if (back !== "holds-these-bytes") return refuse(deps, describeCreateReadBack(path, back, { actor: "this command" }));
  deps.out(`${MESSAGE_PREFIX} created ${path}, and it reads back with the bytes that were written to it`);
  // Where the file went, said at the one moment a first-time person is asking it: the file is
  // written at the path they named, and the next command finds it there only because of the
  // resolution order, which is the thing they cannot be expected to have read.
  for (const line of teamLocationAdvice(deps.cwd)) deps.out(`${MESSAGE_PREFIX} ${line}`);
  return confirmWrite(deps, path);
}

/**
 * What a recovery copy says when it cannot be trusted.
 *
 * An edit is only reversible while the copy it left behind holds the bytes it promised, so the
 * backup is read back like every other file this command writes, and before the team file is
 * touched: `O_EXCL` proves the name was free at the open and nothing more.
 *
 * The failure kinds are kept apart because the person's next step differs. A name already taken is
 * answered where it is caught, because it is the one failure that proves the disk was untouched.
 * Everything else carries the filesystem's own words and adds what the name holds now, so a backup
 * whose bytes landed before the mode step failed is not reported as a name that already existed.
 */
function backupRefusal(path: string, backup: string, back: ByteReadBack, words: string | undefined): string {
  let observed: string;
  if (back === "holds-these-bytes") {
    observed = `Its bytes read back as the copy of ${path} this command tried to leave, so the bytes landed and the step after them failed`;
  } else if (back === "holds-other-bytes") {
    observed = `It holds bytes that are not the copy this command promised, and this command has not touched that file`;
  } else {
    observed = `It holds an entry this command could not read, and this command has not touched it`;
  }
  const opening = words === undefined
    ? `${backup} does not read back as the copy of ${path} this command left`
    : `${backup} could not be taken (${words})`;
  return `${opening}. ${observed}. Nothing was written to ${path}. This command removes nothing, so whatever stands at ${backup} is still there. Remove ${backup}, and run the edit again`;
}

function runEdit(command: Extract<Command, { verb: "member" | "lead" }>, deps: CliDeps): number {
  const target = targetOf(command, deps);
  if ("refusal" in target) return refuse(deps, target.refusal);
  const path = target.path;
  // Only a name the person gave is judged, and only here, where the verb writes. `validate` and
  // `show` read the same path freely - looking at a file to see what is wrong with it is not the
  // dangerous half - and a file the plugin resolved for itself is a file the plugin chose.
  const name = writeNameRefusal(command, path);
  if (name !== undefined) return refuse(deps, `${name}; nothing was written`);

  const loaded = loadTeamFile(path, deps.readFs);
  if (!loaded.ok) return refuse(deps, readRefusal(loaded));

  const source = parseSource(loaded.text, path);
  if (!("value" in source)) return refuse(deps, source.reason);

  const edit = applyEdit(command, loaded.team, source.value);
  if (!edit.ok) return refuse(deps, edit.reason);

  const answer = validateTeam(edit.proposed);
  if (gateIssues(answer, "save").length > 0) {
    // Refused with or without `--yes`: the save gate is not a confirmation prompt, and an
    // invalid file is never produced by this CLI.
    deps.out(`${MESSAGE_PREFIX} ${path} would not be a valid team:`);
    printReport(deps, answer);
    deps.out(`${MESSAGE_PREFIX} nothing was written`);
    return EXIT_INVALID;
  }


  const text = teamFileText(edit.proposed);
  if (text === loaded.text) {
    deps.out(`${MESSAGE_PREFIX} ${path} already holds exactly these bytes; nothing was written`);
    return EXIT_OK;
  }

  deps.out(`${MESSAGE_PREFIX} would write ${path} (${target.origin}): ${edit.summary}`);
  printDiff(deps, path, text, false);
  if (!command.yes) return dryRunStop(deps, path);

  // The re-read is what lets a dry run's promise be trusted: the bytes read at the start of this
  // run are compared with the bytes on disk now, so a save that landed from the panel while this
  // command was deciding is a refusal rather than a lost edit.
  const current = deps.writeFs.read(path);
  if (current === undefined) {
    return refuse(deps, `${path} is gone. Nothing was overwritten; run again to edit the current file.`);
  }
  if (!equalBytes(current, bytesOf(loaded.text))) {
    return refuse(deps, `${path} changed since it was read. Nothing was overwritten; run again to edit the current file.`);
  }

  const backup = `${path}.bak-${stamp(deps)}`;
  try {
    // The backup holds the person's own bytes and is private by default; the mode is set on the
    // file this call opened, not on the name afterwards.
    deps.writeFs.createExclusive(backup, current, 0o600);
  } catch (error) {
    // Only a name the filesystem refused at the open is a name that already existed. Every other
    // failure carries what the filesystem actually said, because a backup that died after its
    // bytes landed is a different fact from one that never started, and a person told the wrong
    // kind ends up removing the wrong file.
    if (isExistsError(error)) return refuse(deps, `${backup} already exists, so no backup could be taken. Nothing was written.`);
    const words = error instanceof Error ? error.message : String(error);
    return refuse(deps, backupRefusal(path, backup, readBackBytes(backup, current, deps.writeFs), words));
  }
  // The copy is read back before the file it protects is touched. An edit the person cannot undo is
  // not an edit, and nothing above this line has changed the team file, so a copy that fails here
  // is still refused rather than promised.
  const copied = readBackBytes(backup, current, deps.writeFs);
  if (copied !== "holds-these-bytes") return refuse(deps, backupRefusal(path, backup, copied, undefined));

  const outcome = saveTeamFile(path, text, deps.writeFs);
  if (outcome.status !== "saved") {
    return refuse(deps, `${path} was not written (${outcome.reason ?? "the bytes already matched"})`);
  }
  // The read-back. It asks a different question from the re-read above: that one asked what stood
  // at the name before this call wrote, this one asks what stands there now. They are two reads,
  // and the bytes compared here are this call's own `text`, never the `current` the stale check
  // held. A file swapped in after the write that happens to be valid JSON would otherwise pass the
  // re-parse below and be reported as a saved edit.
  // Bytes and bits, one question from one look: the writer says what bits it decided the file should
  // carry, and this asks the file it opened whether it carries them. An edit that renamed the file and
  // left other bits behind is refused here rather than reported as a saved edit.
  const back = readBack(path, bytesOf(text), deps.writeFs, outcome.mode);
  if (back !== "holds-these-bytes") return refuse(deps, describeEditReadBack(path, back, backup));
  deps.out(`${MESSAGE_PREFIX} wrote ${path}; the file it replaced is at ${backup}, and it reads back with the bytes that were written to it`);
  return confirmWrite(deps, path);
}

/** One verb's whole run. */
export async function run(command: Command, deps: CliDeps): Promise<number> {
  if (command.verb === "validate") return runValidate(command, deps);
  if (command.verb === "show") return runShow(command, deps);
  if (command.verb === "create") return "list" in command ? runListPresets(deps) : runCreate(command, deps);
  if (command.verb === "help") return runHelp(deps);
  if (command.verb === "log") return runLogAdd(command, deps);
  if (command.verb === "summary") return runSummary(command, deps);
  return runEdit(command, deps);
}

/**
 * The usage text, on stdout, exiting 0.
 *
 * Help is an answer rather than a refusal, so it goes to stdout with the thing a person asked for
 * and not to stderr with the errors: `team-cli --help` in a script should produce text a pager or
 * a pipe can read, and exiting nonzero would read as a failed command to anything that ran it.
 */
function runHelp(deps: CliDeps): number {
  for (const line of usageText(deps.cwd)) deps.out(line);
  return EXIT_OK;
}

/**
 * The shipped presets, named and described, with nothing written.
 *
 * A person choosing a preset cannot name one yet, so this cannot be an error to recover from; the
 * ids and their one-line descriptions have to be reachable on their own. They come from the same
 * provider `--preset` resolves against, so the list a person is shown and the id that command
 * accepts cannot disagree.
 */
async function runListPresets(deps: CliDeps): Promise<number> {
  const listed = await listPresets(deps.presets);
  if (!listed.ok) return refuse(deps, listed.refusal);
  for (const preset of listed.presets) deps.out(`  ${preset.id}  ${preset.name}: ${preset.team.team.description ?? "no description"}`);
  deps.out(`${MESSAGE_PREFIX} create one of these with create --preset <id> --file <path>; nothing was written`);
  return EXIT_OK;
}

/** Parse and run one command, answering with the process exit code once the provider has answered. */
export async function main(argv: readonly string[], deps: CliDeps = productionDeps()): Promise<number> {
  const command = parseCommand(argv);
  if ("usage" in command) {
    deps.err(`${MESSAGE_PREFIX} ${command.usage}`);
    return EXIT_REFUSED;
  }
  return await run(command, deps);
}

// Only run when this file is the program: importing it must stay free of side effects, which is
// how a test drives it the way `tools/check-teams.ts` is driven.
if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exit(await main(process.argv.slice(2)));
}
