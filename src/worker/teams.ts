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

import { validateTeam, type HostFactsAnswer } from "../shared/schema.ts";
import { nodeReadFs, readCause, type LoadedTeamFile, type ReadCause, type ReadFs } from "../shared/team-target.ts";
import { createFileIfAbsent, nodeWriteFs, writeFileIfChanged, type CreateOutcome, type WriteFs } from "./fs-writer.ts";

// The read side of the filesystem, the team-file walk and the states a read ends on live in
// `src/shared/team-target.ts` so the read-only MCP server can bundle them without reaching this
// module's write APIs. They are re-exported below, which keeps `teams.ts` the one module a
// caller imports for team files.
export {
  BESIDE_TEAM_FILE,
  listTeamFiles,
  nearestTeamFile,
  nodeReadFs,
  resolveTeamTarget,
  TEAM_FILE_ENVIRONMENT_VARIABLE,
  type LoadedTeamFile,
  type NearestTeamFile,
  type ReadFs,
  type ReadableTeamFile,
  type TeamTarget,
  type TeamTargetOrigin,
} from "../shared/team-target.ts";



/**
 * The sentence for a read that got no bytes, in the filesystem's own terms. Each cause is a
 * different fact about the owner's disk, so each gets its own sentence and only one of them - the
 * one `stat` answered - speaks of anything being absent.
 */
function unreadableFailure(path: string, cause: ReadCause | undefined): string {
  switch (cause) {
    case "no file at this path":
      return `there is no readable file at ${path}`;
    case "a directory":
      return `${path} is a directory, not a file`;
    case "not a file":
      return `${path} is not a file, and a team file has to be a file`;
    case "not readable":
      return `${path} is there and could not be read: the filesystem refused to open it`;
    case undefined:
      return `${path} could not be read, and nothing would say why`;
  }
}

/**
 * Read and validate one team file.
 *
 * Validation is never skipped and never re-derived. A file that is missing, is not JSON, or
 * whose shape does not parse comes back `ok: false` with a one-line reason, which is what
 * the status bar and the MCP server show rather than throwing.
 *
 * A read that got no bytes is not yet a fact about the file, so the filesystem is asked which of
 * its four answers this is and the answer travels on the result as `cause`: what a surface may
 * then say about the path is limited to what was measured. Nothing here throws.
 */
export function loadTeamFile(path: string, fs: ReadFs = nodeReadFs, host?: HostFactsAnswer): LoadedTeamFile {
  const text = fs.read(path);
  if (text === undefined) {
    const cause = readCause(path, fs);
    return { ok: false, path, kind: "unreadable", failure: unreadableFailure(path, cause), cause };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, path, kind: "invalid", failure: `${path} is not valid JSON: ${reason}` };
  }
  const validation = validateTeam(parsed, host);
  if (validation.data === undefined) {
    // The shape did not parse, so there is no team to hand out. Every entry the rules raised is
    // kept: one line is what a surface that prints one line shows, and the count a person sees is
    // the count of what is wrong with their file, not of the first thing noticed. Nothing here
    // guesses a team from the text.
    const issues = validation.issues.filter((issue) => issue.layer === "structure");
    const first = issues[0];
    const failure = first === undefined ? "the team file's shape did not parse" : `${first.path}: ${first.message}`;
    return { ok: false, path, kind: "refused", failure, issues };
  }
  return { ok: true, path, text, team: validation.data, validation };
}


/** What saving a team file did. */
export type SaveOutcome = {
  path: string;
  /** `saved` replaced the file, `unchanged` is the byte-equal no-op. */
  status: "saved" | "unchanged";
  reason?: string;
  /** The permission bits the write's decision settled on, as the writer's record saw them. A surface
   * that reads the file back attests these along with the bytes, which is what makes `saved` mean both. */
  mode?: number;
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
  // The bits the writer's decision settled on travel with the answer, so the surface that reads the
  // file back afterwards attests bytes and bits from one look rather than asking a second question and
  // calling the file confirmed on the strength of the first.
  const mode = outcome.mode === undefined ? {} : { mode: outcome.mode };
  return outcome.wrote
    ? { path, status: "saved", ...mode }
    : { path, status: "unchanged", reason: outcome.reason, ...mode };
}

/**
 * What creating a team file did, in the writer's own names: `created`, the `exists` refusal,
 * and the named ways a create failed after bytes were on their way. One vocabulary, so the
 * panel's answer, the worker's answer and the command line's sentence cannot describe the same
 * failed create differently.
 */
export type { CreateOutcome };

/**
 * Create `path` with `text`, and refuse when something stands there.
 *
 * Absence is proved by the write rather than by a look before it: the create goes through
 * `O_EXCL`, so a file that appeared after an earlier check is refused instead of replaced.
 * `saveTeamFile` cannot serve a create for exactly that reason. Its rename is atomic against
 * the target, and it renames over whatever stands there, which is what replacing a file
 * means and what creating one must never do.
 */
export function createTeamFile(path: string, text: string, fs: WriteFs = nodeWriteFs): CreateOutcome {
  return createFileIfAbsent(path, text, fs);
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
