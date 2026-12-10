// Which team file a surface reads, decided in one place.
//
// Four surfaces read a team file: the worker's status line and its panel (both through the
// worker), the read-only MCP server, and the owner-side team CLI. They must answer "which team
// am I reading?" identically, because an owner who sets `AGENT_PROFILES_TEAM` or drops a
// `team.json` beside an installed file means all of them at once. Several of them carried
// their own copy of the walk upward, so the same folder could be answered differently by two
// surfaces, and a CLI would have been one more copy. One implementation lives here and they
// all import it.
//
// The read side of the filesystem lives here rather than only in `src/worker/teams.ts`
// because the MCP server bundles this module and its own bundle is checked for the absence
// of every fs write API: importing the worker's team module would drag the writer in.
// `teams.ts` re-exports what is below it so a caller reading team files still has one module.
//
// The order is fixed and each step is reported by name:
//
//   1. the file the command named with its file flag,
//   2. the file a person typed into the panel's Team file box and pressed Open on,
//   3. `AGENT_PROFILES_TEAM`,
//   4. the file beside the running file itself,
//   5. the nearest `*.team.json` at or above the working directory.
//
// Step 4 refuses rather than guesses: a directory holding two team files has no ordering
// between them, and picking one would let an agent act on a team nobody chose. That is the
// same hazard the panel's team list is gated on, so it is refused once here rather than
// re-decided by each caller.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { isTeamFileName, TEAM_FILE_SUFFIX } from "./paths.ts";
import type { TeamFile, ValidationIssue, ValidationResult } from "./schema.ts";
import { isReadCause } from "./protocol.ts";
import type { AimedPathRefusal, ReadCause } from "./protocol.ts";

/** The file an installed surface reads when its own folder holds a team. */
export const BESIDE_TEAM_FILE = "team.json";

/** The environment variable that names the current team file. */
export const TEAM_FILE_ENVIRONMENT_VARIABLE = "AGENT_PROFILES_TEAM";

/**
 * Where a team file is supposed to live, in the order the resolver actually reads.
 *
 * The five steps are the rule this module implements, and until now the only place they reached a
 * person was the refusal printed when none of them found anything. A first-time user therefore
 * learned the suffix and the environment variable from an error message. Stated positively, from
 * the same constants the resolver compares, they are the answer to the question the panel and the
 * CLI both face: which file am I reading, and where do I put the first one.
 */
export function teamLocationSteps(cwd: string): string[] {
  return [
    `--file <path> names it outright, and the name must end ${TEAM_FILE_SUFFIX} or no write verb accepts it`,
    `the file opened from the panel's Team file box`,
    `${TEAM_FILE_ENVIRONMENT_VARIABLE}, the host-wide current team`,
    `${BESIDE_TEAM_FILE} beside the running file itself`,
    `the nearest *${TEAM_FILE_SUFFIX} at or above the working directory, which today is ${cwd}`,
  ];
}

/**
 * Where to put a new team file, said once for `create`'s output and for the usage text.
 *
 * It names a location rather than an option, because the question at that moment is where the
 * first file goes: the working directory's own root, under the name the resolver will find again.
 * Naming a directory the resolver cannot reach would send a person's first file somewhere the
 * next command cannot read it back.
 */
export function teamLocationAdvice(cwd: string): string[] {
  return [
    `A new team file goes at the root of the folder the lead works from, named <team>${TEAM_FILE_SUFFIX}.`,
    `Here that is ${join(cwd, `<team>${TEAM_FILE_SUFFIX}`)}.`,
    `Or point ${TEAM_FILE_ENVIRONMENT_VARIABLE} at one path and every verb reads that one.`,
  ];
}

/** A filesystem surface for reading, injectable so a test needs no disk. */
export type ReadFs = {
  exists(path: string): boolean;
  read(path: string): string | undefined;
  /** Directory entries, or `undefined` when `dir` is not a directory. */
  list(dir: string): string[] | undefined;
  /**
   * What the filesystem says is at `path`, asked after `read` came back undefined. The four
   * things a filesystem can answer are members of `READ_CAUSES`, and they are different facts:
   * a path that holds nothing, a path whose bytes are barred, a directory, and something that is
   * neither file nor directory. An fs that cannot say leaves the method out and the caller is
   * then limited to what it measured itself.
   */
  cause?(path: string): ReadCause | undefined;
};

// The causes and their guard are the wire's vocabulary, so they live in `protocol.ts`: this module
// is the node side, with `node:fs` in it, and a screen that only needs to check a reason must not
// pull a filesystem into the browser bundle.
export { isReadCause, READ_CAUSES, type ReadCause } from "./protocol.ts";


/**
 * Whether the filesystem's answer means nothing stands at the path.
 *
 * `ENOENT` says the name is not there and `ENOTDIR` says a component above it is not a
 * directory, so neither leaves a file to find. Every other refusal - `EACCES` on a parent,
 * `ELOOP`, `EIO`, `ENAMETOOLONG` - is the lookup itself failing, which is a different fact and
 * gets a different sentence: told the file is absent a person stops looking for it, told it is
 * unreadable they go at the permissions. The writer's `entryKindOfLstatError` in
 * `src/worker/fs-writer.ts` asks this same question of an `lstat`, so the two surfaces cannot
 * come to disagree about what a code means.
 */
export function isAbsenceError(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";
  return code === "ENOENT" || code === "ENOTDIR";
}

/** The real filesystem, read-only. Reads are not guarded; only the write APIs are. */
export const nodeReadFs: ReadFs = {
  exists: (path) => existsSync(path),
  read(path) {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  },
  list(dir) {
    try {
      return readdirSync(dir);
    } catch {
      return undefined;
    }
  },
  cause(path) {
    // `stat` first, because it asks nothing of the path itself beyond a traversable parent: a
    // directory nobody can open still says plainly that it is a directory, and a dangling link
    // answers with the truth stat gave. The read is asked only of a file, because a fifo or a
    // socket would answer a read with something other than a reason.
    let status;
    try {
      status = statSync(path);
    } catch (error) {
      // Only the filesystem's own no-such-name answers say a path holds nothing. A parent
      // nobody may open, a link that circles, an I/O error or a name too long are this call
      // being unable to look, and answering them with "no file at this path" tells a person who
      // named a file that the file does not exist. `isAbsenceError` holds the codes, and it is
      // the same question the writer's `entryKindOfLstatError` asks of an `lstat`.
      return isAbsenceError(error) ? "no file at this path" : "not readable";
    }
    if (status.isDirectory()) return "a directory";
    if (!status.isFile()) return "not a file";
    try {
      readFileSync(path, "utf8");
      return undefined;
    } catch {
      return "not readable";
    }
  },
};

function byName(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * What the filesystem says about a path it could not read.
 *
 * `read` alone cannot tell an absent path from a barred one, and reporting the wrong one of those
 * two is the error this answers: a person who named a file was told it did not exist when the
 * truth was that the plugin was not allowed to open it. The filesystem is asked, in order of what
 * it knows best, and only what it answers is claimable.
 */
export function readCause(path: string, fs: ReadFs = nodeReadFs): ReadCause | undefined {
  const said = fs.cause?.(path);
  if (said !== undefined && isReadCause(said)) return said;
  // An fs that will not say can still answer two questions, and the two together separate a path
  // that holds nothing from one that holds something it will not open.
  if (fs.list(path) !== undefined) return "a directory";
  return fs.exists(path) ? "not readable" : "no file at this path";
}

/**
 * Whether a path names a team file the way the plugin names them: `<name>.team.json` (brief 122).
 *
 * The rule is `./paths.ts`'s, because that is the module a screen can load as well: a panel that
 * asks whether a name is a team file's must not pull `node:fs` into its bundle to learn it. It is
 * re-exported here because this is where the surfaces that read team files come to ask their
 * questions about team files.
 */
export { isTeamFileName };

/**
 * The refusal a surface gives when a write was asked for on a path that is not a team file's name.
 *
 * One sentence, because the rule is one rule: a surface that worded it another way would leave a
 * person with two descriptions of one refusal and no way to tell they were the same thing. Each
 * surface adds only its own tail - the worker that the file is left exactly as it is, the command
 * line that nothing was written - and neither one re-decides the rule.
 */
export function notATeamFileName(path: string): string {
  return `${path} is not a team file name: a change is written only to a file whose name ends in ${TEAM_FILE_SUFFIX}`;
}

/**
 * The team files in one directory, by name, sorted, `.team.json` only.
 *
 * Only files: a directory whose name happens to end the way a team file's does is not one, and it
 * used to be offered as a selectable entry beside the real files. An fs that cannot tell the two
 * apart keeps its entries as they are, because guessing which is which is what this rule exists to
 * stop.
 */
export function listTeamFiles(dir: string, fs: ReadFs = nodeReadFs): string[] {
  const entries = fs.list(dir);
  if (entries === undefined) return [];
  return entries
    .filter((name) => isTeamFileName(name))
    .filter((name) => readCause(join(dir, name), fs) !== "a directory")
    .sort(byName);
}

/**
 * Where a nearest-team-file search ended. Three endings, and the third is a fact and not an
 * empty result: a directory the search could not open says nothing about what it holds.
 */
export type NearestTeamFile = { path: string } | { dir: string; names: string[] } | { unlistableDir: string };

/**
 * The nearest team file at or above `start`, or `undefined`.
 *
 * "Nearest" is walked upward a directory at a time, and the first directory holding any
 * `*.team.json` wins. When it holds more than one there is no ordering between them, so the
 * answer names the directory and its candidates rather than picking the first sorted name:
 * installing a team the owner never chose is the worse error.
 *
 * A directory that could not be listed is reported as such rather than passed over as empty.
 * The walk keeps going, because a file above an unreadable directory is still the file, but if
 * the walk finds nothing the answer says which directory it could not look inside: "no team
 * file" over a directory the search never read is a claim about the owner's disk that nobody
 * checked.
 */
export function nearestTeamFile(start: string, fs: ReadFs = nodeReadFs, stopAt?: string): NearestTeamFile | undefined {
  let dir = start;
  let unlistable: string | undefined;
  for (;;) {
    const entries = fs.list(dir);
    if (entries === undefined) {
      unlistable ??= dir;
    } else {
      const names = entries.filter((name) => isTeamFileName(name)).sort(byName);
      if (names.length === 1) return { path: join(dir, names[0] ?? "") };
      if (names.length > 1) return { dir, names };
    }
    if (stopAt !== undefined && dir === stopAt) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return unlistable === undefined ? undefined : { unlistableDir: unlistable };
}

/** A team file that was read and understood: the ok branch, named so a caller can hold one. */
export type ReadableTeamFile = Extract<LoadedTeamFile, { ok: true }>;

/** A team file that could be read and understood, or the reason it could not be used. */
export type LoadedTeamFile =
  | {
      ok: true;
      path: string;
      /** The bytes as text, so a save can compare against what it is about to write. */
      text: string;
      /** The parsed team, read off `result.data` and never re-parsed (amendments 54, 58). */
      team: TeamFile;
      /** The validator's whole answer, which is what a gate is asked of. */
      validation: ValidationResult;
    }
  | {
      ok: false;
      path: string;
      /**
       * Which of the three failures this is, because the three are different facts and a surface
       * may say different things about each: nothing readable at the path, bytes that are not
       * JSON, and bytes that parsed but the shape rules refused. Collapsing them into one string
       * is what let a refused file be drawn beside a roster.
       */
      kind: "unreadable" | "invalid" | "refused";
      failure: string;
      /**
       * What the filesystem said about a path whose read came back empty, for the `unreadable`
       * kind only. It is what turns "I could not get bytes" into one of the four facts a
       * filesystem can be asked about, and a surface may report it as a fact only when it is
       * here: `invalid` and `refused` are reached from bytes that were read, so they carry none.
       */
      cause?: ReadCause;
      /**
       * Every entry the shape rules raised, for the `refused` kind only. The reader keeps them
       * because a file with three things wrong has three of them: `failure` is one line for the
       * surfaces that print one line, and this is the list for the surfaces that count.
       */
      issues?: ValidationIssue[];
    };
// The reasons are wire values, so the union and its guard live in `protocol.ts` beside the field
// that carries them, and `READ_CAUSES` is re-exported above for the same reason: this module holds
// `node:fs`, and a screen that only needs to check a reason must not bundle a filesystem.
export { AIMED_PATH_REFUSALS, isAimedPathRefusal, type AimedPathRefusal } from "./protocol.ts";

/**
 * How a resolved team file was chosen, named so a report can say it.
 *
 * `panel` is the only one a person supplies by hand: the path they typed into the panel's Team
 * file box, carried with the request that reads it. It is its own member and never `argument`,
 * because "the command named this file" and "the person named this file on a screen" are
 * different facts and the surface answering for the file has to be able to tell them apart.
 *
 * The list is written once and the type is read off it, so a way a file can arrive is either
 * named here and answered for by every surface, or the build does not compile.
 */
export const TEAM_TARGET_ORIGINS = ["argument", "panel", "environment", "beside", "working directory"] as const;
/** Every way a file can arrive, as a type. */
export type TeamTargetOrigin = (typeof TEAM_TARGET_ORIGINS)[number];

/** What a resolution produced: one file, a directory holding a choice, or the reason not. */
export type TeamTarget =
  | { path: string; origin: TeamTargetOrigin }
  /** Two or more candidates in the nearest directory: nothing was guessed. */
  | { ambiguity: { dir: string; names: string[] } }
  /**
   * The walk ended on a directory it could not list. A fact and not an empty result: "no team
   * file" here would be a claim about the owner's disk that the walk never checked.
   */
  | { unlistable: { dir: string } }
  /**
   * Every step ran and none produced a file. This is its own ending rather than a flavour of
   * `error`, because the two need different sentences: a surface must be able to say "the
   * search ran and found nothing" without also saying "you passed a flag with no path", and a
   * caller must be able to tell them apart by the tag and not by reading the prose.
   *
   * `searchedDir` is the directory step 5 walked up from, and `advice` names the levers the
   * calling surface can actually pull: the resolver cannot know whether its caller has a file
   * flag, so the surface says what to tell a person to do.
   */
  | { notFound: { searchedDir: string; advice: string } }
  | { error: string };

/** The `<flag> <path>` or `<flag>=<path>` argument, for the flag this surface names. */
function fileArgument(argv: readonly string[], flag: string): { value: string } | undefined {
  for (let at = 0; at < argv.length; at += 1) {
    const token = argv[at] ?? "";
    if (token === flag) return { value: (argv[at + 1] ?? "").trim() };
    if (token.startsWith(`${flag}=`)) return { value: token.slice(`${flag}=`.length).trim() };
  }
  return undefined;
}

/**
 * Whether the file beside the running program is a name this run may look past.
 *
 * `exists` is an `existsSync`, and it answers false for `EACCES` on a parent, for a link that
 * circles and for an I/O error, so a beside file the plugin was merely not allowed to open read
 * exactly like one that was never installed: the walk went on and a lower-priority team could be
 * chosen over the file the install itself named. Only the filesystem's own no-such-name answers
 * let the walk continue. Bytes that came back settle it on the spot, and any other answer is a
 * name this run has to answer for at that path, where the reader reports what it found together
 * with the cause the filesystem gave.
 */
function besideIsAbsent(path: string, fs: ReadFs): boolean {
  if (fs.read(path) !== undefined) return false;
  const said = fs.cause?.(path);
  if (said !== undefined && isReadCause(said)) return said === "no file at this path";
  // An fs that will not say cannot tell a barred name from an empty one, so the weaker rule stays
  // where it always was: a name that answers at all is handed to the reader. The classification is
  // asked of an fs that can answer, which is what `nodeReadFs` is.
  return !fs.exists(path);
}

/**
/**
 * The team file to read, in the one fixed order.
 *
 * `besideDir` is the running file's own directory, so an installed surface and the working
 * directory answer separately: a worker started in a linked worktree has a different working
 * directory from the agent that chose the team, which is why the levers a person pulled by
 * hand outrank steps 4 and 5. A path a command, a person or the environment names is resolved
 * against `cwd`, so a relative name means the same thing to every surface.
 *
 * `panelPath` is the path a person typed into the panel's Team file box. It is a separate
 * input from `argv` because a panel has no command line, and it resolves to the `panel` origin
 * rather than to `argument` so a surface can say which of the two happened.
 *
 * `advice` is what the surface tells a person to do when nothing resolved. Only the caller
 * knows which levers its own surface has: a CLI can name its file flag, a panel must not,
 * because a flag no panel can pass is an instruction nobody can follow. The default is the
 * command-line advice, which is the only sentence true of a surface that has argv.
 */
export function resolveTeamTarget(options: {
  argv: readonly string[];
  env: Record<string, string | undefined>;
  besideDir: string;
  cwd: string;
  readFs?: ReadFs;
  /** The flag that names the file: `--file` for the CLI, `--team` for the MCP server. */
  fileFlag?: string;
  /** The file beside the running file; `team.json` unless a surface says otherwise. */
  besideFile?: string;
  /** The path a person typed on a surface, carried with the request that reads it. */
  panelPath?: string;
  /** What to tell a person to do when nothing resolved, in this surface's own levers. */
  advice?: string;
}): TeamTarget {
  const flag = options.fileFlag ?? "--file";
  const besideFile = options.besideFile ?? BESIDE_TEAM_FILE;
  const fs = options.readFs ?? nodeReadFs;

  const named = fileArgument(options.argv, flag);
  if (named !== undefined) {
    if (named.value === "") return { error: `${flag} was given no path` };
    return { path: resolve(options.cwd, named.value), origin: "argument" };
  }

  const namedBySurface = (options.panelPath ?? "").trim();
  if (namedBySurface !== "") return { path: resolve(options.cwd, namedBySurface), origin: "panel" };

  const fromEnv = (options.env[TEAM_FILE_ENVIRONMENT_VARIABLE] ?? "").trim();
  if (fromEnv !== "") return { path: resolve(options.cwd, fromEnv), origin: "environment" };

  const beside = join(options.besideDir, besideFile);
  // A name the plugin could not look at is still the team file beside the running program, so it
  // is answered at that path with the filesystem's reason rather than walked past in favour of a
  // lower-priority file the owner never named.
  if (!besideIsAbsent(beside, fs)) return { path: beside, origin: "beside" };

  const upward = nearestTeamFile(options.cwd, fs);
  if (upward !== undefined) {
    if ("path" in upward) return { path: upward.path, origin: "working directory" };
    if ("unlistableDir" in upward) return { unlistable: { dir: upward.unlistableDir } };
    return { ambiguity: { dir: upward.dir, names: upward.names } };
  }

  return {
    notFound: {
      searchedDir: options.cwd,
      advice:
        options.advice ??
        `no team file: pass ${flag} <path>, set ${TEAM_FILE_ENVIRONMENT_VARIABLE}, or put a ${TEAM_FILE_SUFFIX} file at or above ${options.cwd}`,
    },
  };
}
