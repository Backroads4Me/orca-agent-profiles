// Reading, listing and writing team files.
//
// The plugin touches team files from three places: the status bar and the panel (through
// the worker), the MCP server (read-only, and it reads the file itself so it never needs
// the worker), and the save path. All three go through this module for the parts that must
// agree, and the part that must agree most is *which* team file is current.
//
// Parsing and validation are not duplicated here either (amendment 54). `loadTeamFile`
// calls `validateTeam` once and hands back the parsed team from `result.data`
// (amendment 58) - a module that parsed the file a second way would compare values the
// validator never saw, which is how a slot that fails validation can still reach a launch.
//
// Writes go to `fs-writer.ts`, the one module with the fs write APIs, so a byte-equal
// re-save writes nothing and no write is ever visible half-finished.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { TEAM_FILE_SUFFIX } from "../shared/paths.ts";
import { validateTeam, type TeamFile, type ValidationResult } from "../shared/schema.ts";
import { nodeWriteFs, writeFileIfChanged, type WriteFs } from "./fs-writer.ts";

/** A filesystem surface for reading, injectable so a test needs no disk. */
export type ReadFs = {
  exists(path: string): boolean;
  read(path: string): string | undefined;
  /** Directory entries, or `undefined` when `dir` is not a directory. */
  list(dir: string): string[] | undefined;
};

/** The real filesystem, read-only. */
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

/** A team file that could be read and understood, or the reason it could not be used. */
/** A team file that was read and understood: the ok branch, named so a caller can hold one. */
export type ReadableTeamFile = Extract<LoadedTeamFile, { ok: true }>;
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
 * Read and validate one team file.
 *
 * Validation is never skipped and never re-derived. A file that is missing, is not JSON, or
 * whose shape does not parse comes back `ok: false` with a one-line reason, which is what
 * the status bar and the MCP server show rather than throwing.
 */
export function loadTeamFile(path: string, fs: ReadFs = nodeReadFs): LoadedTeamFile {
  const text = fs.read(path);
  if (text === undefined) return { ok: false, path, kind: "unreadable", failure: `there is no readable file at ${path}` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, path, kind: "invalid", failure: `${path} is not valid JSON: ${reason}` };
  }
  const validation = validateTeam(parsed);
  if (validation.data === undefined) {
    // The shape did not parse, so there is no team to hand out. The structure issues say
    // what is wrong; nothing here guesses a team from the text.
    const first = validation.issues.find((issue) => issue.layer === "structure");
    const failure = first === undefined ? "the team file's shape did not parse" : `${first.path}: ${first.message}`;
    return { ok: false, path, kind: "refused", failure };
  }
  return { ok: true, path, text, team: validation.data, validation };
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

/** What saving a team file did. */
export type SaveOutcome = {
  path: string;
  /** `saved` replaced the file, `unchanged` is the byte-equal no-op. */
  status: "saved" | "unchanged";
  reason?: string;
};

/**
 * Write `text` to `path` atomically, or do nothing when it already holds exactly that.
 *
 * The byte-equal no-op is what makes a save harmless to repeat: rewriting a file that
 * already matches would show as a change to git and to any watcher, and a team file is
 * shared through git.
 */
export function saveTeamFile(path: string, text: string, fs: WriteFs = nodeWriteFs): SaveOutcome {
  const outcome = writeFileIfChanged(path, text, fs);
  return outcome.wrote ? { path, status: "saved" } : { path, status: "unchanged", reason: outcome.reason };
}

/**
 * The text a save writes: two-space JSON and a trailing newline.
 *
 * The newline is not decoration. A file with no final newline shows as modified in every
 * diff and every editor that appends to the last line, and team files are shared through
 * git. Key order follows the object as it was read, so a save that changes nothing visible
 * leaves the diff empty.
 */
export function teamFileText(team: unknown): string {
  return `${JSON.stringify(team, null, 2)}\n`;
}
