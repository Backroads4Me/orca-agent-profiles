// The worker's team-file save: the gate, the stale check and the confirmed write in `saveTeam`.

// Two callers reach it, the panel's Confirm press and the "New team" Create button: a person presses
// one of them, the worker hands a team document to `saveTeam`, and the
// promises a person can feel about saving are answered in this one function. A document the
// validator refuses never reaches the
// disk, a file that changed since the caller read it is refused rather than won, a
// replacement arrives in one step so a crash leaves the old team whole and a stray temp
// file behind, and `ok` is reported only once the file has given back the bytes this save
// wrote.
//
// The bytes themselves are somebody else's business. `fs-writer.ts` is the only module
// under `src/**` allowed the fs write APIs (amendment 50), so this module asks that module
// for a create or a replacement and imports nothing from `node:fs` of its own. Keeping
// this file small is the point of it: the rules a save through here must honour sit in one place,
// where its callers cannot reach for a weaker door. The owner-side team CLI is not a caller of
// this module: it writes through `saveTeamFile` and `createTeamFile` in `teams.ts`, the two that
// answer for a whole file written by name and for a create that never replaces what arrived late.

import { createHash } from "node:crypto";

import { gateIssues, validateTeam, type HostFactsAnswer, type ValidationIssue } from "../shared/schema.ts";
import { createFileIfAbsent, nodeWriteFs, writeFileIfChanged, type CreateOutcome, type LeftContents, type WriteFs } from "./fs-writer.ts";
import { teamFileText } from "./teams.ts";

/**
 * `"sha256:"` followed by the lowercase hex SHA-256 of the bytes.
 *
 * The prefix is part of the value, not decoration: a hash travels through the panel's
 * state and the worker's requests as a string, and a bare hex digest cannot be told apart
 * from any other 64 characters. A string is hashed as the UTF-8 bytes it encodes to, so a
 * caller holding text and a caller holding bytes get the same answer for the same file.
 */
export function fileHash(bytes: Uint8Array | string): string {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  return `sha256:${createHash("sha256").update(data).digest("hex")}`;
}

/**
 * The issues the save gate raises against a document, in the validator's own paths.
 *
 * The gate is a function of the document alone, so a caller may ask it before it reads or writes
 * anything: `saveTeam` asks it first, and the worker's Save handler asks it of the editor's
 * document before it compares a single hash. It is the validator's `save` gate, which refuses the
 * structure entries and nothing else, because team files travel between hosts through git and a
 * save that refused an agent this machine does not offer would make a shared team uneditable there.
 */
export function saveGateIssues(doc: unknown, host?: HostFactsAnswer): ValidationIssue[] {
  return gateIssues(validateTeam(doc, host), "save");
}

/** What asking a path for its hash came back with. */
type CurrentFile = { hash: string | null } | { failure: string };

/**
 * What saving a team file did.
 *
 * Every refusal writes nothing, and each says what stands at the path instead: the
 * validator's own lines, the hash of the bytes that won the race, or the filesystem's own
 * words for the failure.
 */
export type SaveTeamResult =
  /** The file holds `doc` and `hash` is the hash of the file as it now stands. */
  | { ok: true; hash: string }
  /** Not the file the caller read. `hash` names the bytes standing there, `null` when nothing is. */
  | { ok: false; reason: "stale"; hash: string | null }
  /** The document failed the "save" gate, so the disk was never touched. */
  | { ok: false; reason: "invalid"; issues: ValidationIssue[] }
  /** The filesystem refused or failed the write, or the file could not be read to be compared. */
  | { ok: false; reason: "write-failed"; message: string };

/**
 * The hash of the bytes at `path`, or `null` when no file is there.
 *
 * Absence and unreadability are asked as two questions because `read` cannot tell them
 * apart: it answers `undefined` both for a name that is not there and for one the disk
 * would not open. Only the first is a file the caller may create, so treating a refusal to
 * open as absence is how a team file gets renamed over by a save that believed it was
 * writing the first one.
 */
function currentFile(path: string, fs: WriteFs): CurrentFile {
  if (fs.entry(path).kind === "absent") return { hash: null };
  const bytes = fs.read(path);
  if (bytes === undefined) return { failure: `${path} is there and could not be read, so nothing standing there can be judged or replaced` };
  return { hash: fileHash(bytes) };
}

/** How the bytes a failed create left behind are named, in the one claim a path supports. */
const LEFT_BEHIND: Record<LeftContents, string> = {
  "holds-intended-bytes": "these bytes",
  "holds-other-bytes": "bytes that are not these",
  "cannot-read": "bytes this save could not read",
};

/** The filesystem's own words for a create that did not create. */
function createFailure(outcome: Exclude<CreateOutcome, { status: "created" }>): string {
  switch (outcome.status) {
    case "exists":
      return `${outcome.path} appeared while this save was running, and a new team file never replaces a file that is there`;
    case "not-created":
      return `${outcome.path} was not created: ${outcome.reason}`;
    case "written-and-left":
      return `${outcome.path} keeps ${LEFT_BEHIND[outcome.contents]} after the write failed: ${outcome.reason}`;
  }
}

/**
 * Ask the path for its hash once the bytes are meant to be standing there.
 *
 * The write and this question are two steps, so the answer is the file's own and not the
 * write's: bytes can be replaced in between, and a rename that never happened or a create
 * that put nothing down comes back looking like a success. `undefined` is the confirmation
 * the caller needs for `ok`; any other answer is a `write-failed` message. Every message
 * says the save could not be confirmed rather than what became of the file, because a write
 * that failed may still have left something at the path. Nothing here removes or rewrites
 * anything.
 */
function confirmSave(path: string, wanted: string, fs: WriteFs): string | undefined {
  const standing = currentFile(path, fs);
  if ("failure" in standing) {
    return `${path} would not give its bytes back after the write, so the save could not be confirmed`;
  }
  if (standing.hash === wanted) return undefined;
  return standing.hash === null
    ? `nothing stands at ${path} after the write, so the save could not be confirmed`
    : `${path} holds bytes other than the ones this save wrote, so the save could not be confirmed`;
}

/**
 * Write `doc` to `path`, or refuse and leave the disk alone.
 *
 * `baseHash` is the hash of the file the caller read, or `null` when the caller expects no
 * file there. It is checked against the bytes standing at the path now, which is what makes
 * two people editing one team safe from each other: whoever read first is the only one whose
 * save lands, and the other is told the file moved under them and keeps their work on screen.
 * The check and the rename are two steps, so a write by someone else after the hash
 * check and before the rename is overwritten without notice.
 *
 * The order is the order of what a person needs to hear. The document is judged first, so a
 * team the validator refuses never causes a read of a file it could have gone to; then the
 * file is asked what it is now; then the bytes are compared, so a save of a document that is
 * already saved reports success and leaves no bytes and no temp file behind.
 *
 * `ok` is earned after the write and not at it: the file is read back and its hash compared
 * with the hash this save meant to put down, so a rename that never carried the bytes and a
 * create that left nothing behind answer `write-failed`. There is no retry and nothing is
 * undone, because what stands at the path afterwards is the owner's to decide about.
 *
 * Nothing here throws. A save cannot be half done: a new file is created with `O_EXCL` so it
 * never replaces one that arrived late, and an edit goes to a temp file beside the target and
 * is renamed over it, the one step the filesystem makes atomic.
 */
export function saveTeam(
  path: string,
  baseHash: string | null,
  doc: unknown,
  fs: WriteFs = nodeWriteFs,
  host?: HostFactsAnswer,
): SaveTeamResult {
  const issues = saveGateIssues(doc, host);
  if (issues.length > 0) return { ok: false, reason: "invalid", issues };

  const text = teamFileText(doc);
  const wanted = fileHash(text);

  const standing = currentFile(path, fs);
  if ("failure" in standing) return { ok: false, reason: "write-failed", message: standing.failure };
  if (standing.hash !== baseHash) return { ok: false, reason: "stale", hash: standing.hash };
  if (standing.hash === wanted) return { ok: true, hash: wanted };

  try {
    if (standing.hash === null) {
      const created = createFileIfAbsent(path, text, fs);
      if (created.status !== "created") return { ok: false, reason: "write-failed", message: createFailure(created) };
      const unconfirmed = confirmSave(path, wanted, fs);
      if (unconfirmed !== undefined) return { ok: false, reason: "write-failed", message: unconfirmed };
      return { ok: true, hash: wanted };
    }
    // `wrote: false` here means the writer found the bytes it was handed already standing
    // there, which is the success this call came for, so both answers are the same claim.
    writeFileIfChanged(path, text, fs);
    const unconfirmed = confirmSave(path, wanted, fs);
    if (unconfirmed !== undefined) return { ok: false, reason: "write-failed", message: unconfirmed };
    return { ok: true, hash: wanted };
  } catch (error) {
    return { ok: false, reason: "write-failed", message: error instanceof Error ? error.message : String(error) };
  }
}
