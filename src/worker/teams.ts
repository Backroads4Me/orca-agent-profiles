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

import { validateTeam, type TeamFile, type ValidationResult } from "../shared/schema.ts";
import { nodeReadFs, type ReadFs } from "../shared/team-target.ts";
import { nodeWriteFs, writeFileIfChanged, type WriteFs } from "./fs-writer.ts";

// The read side of the filesystem and the team-file walk live in `src/shared/team-target.ts`
// so the read-only MCP server can bundle them without reaching this module's write APIs. They
// are re-exported below, which keeps `teams.ts` the one module a caller imports for team files.
export {
  BESIDE_TEAM_FILE,
  listTeamFiles,
  nearestTeamFile,
  nodeReadFs,
  resolveTeamTarget,
  TEAM_FILE_ENVIRONMENT_VARIABLE,
  type NearestTeamFile,
  type ReadFs,
  type TeamTarget,
  type TeamTargetOrigin,
} from "../shared/team-target.ts";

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
  | { ok: false; path: string; failure: string };

/**
 * Read and validate one team file.
 *
 * Validation is never skipped and never re-derived. A file that is missing, is not JSON, or
 * whose shape does not parse comes back `ok: false` with a one-line reason, which is what
 * the status bar and the MCP server show rather than throwing.
 */
export function loadTeamFile(path: string, fs: ReadFs = nodeReadFs): LoadedTeamFile {
  const text = fs.read(path);
  if (text === undefined) return { ok: false, path, failure: `there is no readable file at ${path}` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, path, failure: `${path} is not valid JSON: ${reason}` };
  }
  const validation = validateTeam(parsed);
  if (validation.data === undefined) {
    // The shape did not parse, so there is no team to hand out. The structure issues say
    // what is wrong; nothing here guesses a team from the text.
    const first = validation.issues.find((issue) => issue.layer === "structure");
    const failure = first === undefined ? "the team file's shape did not parse" : `${first.path}: ${first.message}`;
    return { ok: false, path, failure };
  }
  return { ok: true, path, text, team: validation.data, validation };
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
