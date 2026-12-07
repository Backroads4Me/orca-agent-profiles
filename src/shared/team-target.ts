// Which team file a surface reads, decided in one place.
//
// Three surfaces read a team file: the worker's status line, the read-only MCP server, and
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
//   2. the file a person typed into the panel's Team file box and pressed Aim on,
//   3. `AGENT_PROFILES_TEAM`,
//   4. the file beside the running file itself,
//   5. the nearest `*.team.json` at or above the working directory.
//
// Step 4 refuses rather than guesses: a directory holding two team files has no ordering
// between them, and picking one would let an agent act on a team nobody chose. That is the
// same hazard the panel's team list is gated on, so it is refused once here rather than
// re-decided by each caller.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { TEAM_FILE_SUFFIX } from "./paths.ts";
import type { TeamFile, ValidationResult } from "./schema.ts";

/** The file an installed surface reads when its own folder holds a team. */
export const BESIDE_TEAM_FILE = "team.json";

/** The environment variable that names the current team file. */
export const TEAM_FILE_ENVIRONMENT_VARIABLE = "AGENT_PROFILES_TEAM";

/** A filesystem surface for reading, injectable so a test needs no disk. */
export type ReadFs = {
  exists(path: string): boolean;
  read(path: string): string | undefined;
  /** Directory entries, or `undefined` when `dir` is not a directory. */
  list(dir: string): string[] | undefined;
};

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
};

function byName(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** The team files in one directory, by name, sorted, `.team.json` only. */
export function listTeamFiles(dir: string, fs: ReadFs = nodeReadFs): string[] {
  const entries = fs.list(dir);
  if (entries === undefined) return [];
  return entries.filter((name) => name.endsWith(TEAM_FILE_SUFFIX)).sort(byName);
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
      const names = entries.filter((name) => name.endsWith(TEAM_FILE_SUFFIX)).sort(byName);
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
    };

/**
 * How a resolved team file was chosen, named so a report can say it.
 *
 * `panel` is the only one a person supplies by hand: the path they typed into the panel's Team
 * file box, carried with the request that reads it. It is its own member and never `argument`,
 * because "the command named this file" and "the person named this file on a screen" are
 * different facts and the surface answering for the file has to be able to tell them apart.
 *
 * The list is written once and the type is read off it: an origin no state-table row speaks to
 * is an origin no test says what may be claimed about it, and the build gate refuses that.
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
  if (fs.exists(beside)) return { path: beside, origin: "beside" };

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
