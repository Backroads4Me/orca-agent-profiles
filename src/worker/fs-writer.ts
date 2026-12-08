// The one module under `src/**` that writes to disk.
//
// Amendment 42 and ruling 50 make this a rule rather than a style choice: exactly one
// module in the code Orca loads into the plugin host may import the fs write APIs. The
// `ORCA_PLUGIN_CHECK` test proves "zero writes outside plugin storage" by injecting a spy
// into the writer below, and that spy only means something while nothing else can write.
// `tests/worker.test.ts` fails if a second module under `src/**` starts importing them.
//
// Reads are not covered: `readFileSync` and friends cannot change the host, and the CLI
// layer and the MCP server already need them. The guarded set is the write APIs named
// below, and `tests/worker.test.ts` greps `src/**` for exactly that set.
//
// Every write here is a temp file plus a rename, which is the only way a partial write is
// impossible: a crash between the two leaves the old file whole and a stray temp file
// behind, never a half-written server beside the path Orca launches.

import {
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

/** The APIs this module alone may import from `node:fs`. */
export const GUARDED_WRITE_APIS = [
  "appendFile",
  "appendFileSync",
  "chmodSync",
  "copyFile",
  "copyFileSync",
  "createWriteStream",
  "mkdirSync",
  "openSync",
  "renameSync",
  "rmSync",
  "rmdirSync",
  "symlinkSync",
  "unlinkSync",
  "writeFile",
  "writeFileSync",
] as const;

/**
 * What stands at a path, without following a link.
 *
 * The skills folders are populated by owners and installers other than this plugin, and the
 * difference between "absent", "a link into the shared root" and "a directory holding its own
 * copy" is the difference between creating, leaving alone, and refusing. Following a link would
 * answer all three with "directory", so this states which one it is and where a link goes.
 */
export type FsEntry = {
  kind: "absent" | "symlink" | "directory" | "file" | "other";
  /** A link's own target text, unresolved; absent for every other kind. */
  target?: string;
};

/**
 * What makes one file itself: the device holding it and its inode there.
 *
 * What makes one file itself: the device holding it, its inode there, and how many names it has.
 *
 * A pathname names whichever file hangs off the directory entry right now, so it cannot tell the
 * caller's own file from a second file written under the same name, or from a hard link to
 * something else. The triple narrows that a long way, and it is what makes an answer able to say
 * whether the file at the path is the one this call opened. It is not proof: a name can be
 * unlinked and the inode handed to a new file, which is why nothing here is ever deleted on the
 * strength of it.
 */
export type FileIdentity = {
  readonly device: number;
  readonly inode: number;
  readonly links: number;
};

/** What the writer can do. Everything above is a method of this interface. */
export type WriteFs = {
  /** Whether `path` exists. */
  exists(path: string): boolean;
  /** The file's bytes, or `undefined` when it is absent. */
  read(path: string): Uint8Array | undefined;
  /** The file's permission bits, or `undefined` when it is absent. */
  mode(path: string): number | undefined;
  /** Create `dir` and any missing parent. */
  mkdir(dir: string): void;
  /**
   * Create `path` with `bytes`, failing when it already exists (`O_EXCL`).
   *
   * `onOpened` is called with the identity of the file as soon as the exclusive open has made
   * it, before the bytes go out, so a caller still holds it when the write itself is what fails.
   * The return repeats that identity on success and is nothing when the implementation cannot
   * name the file it made. A caller that never got an identity has no way to tell its own file
   * from one that arrived at the same name afterwards, so it must not remove anything.
   */
  createExclusive(path: string, bytes: Uint8Array, onOpened?: (made: FileIdentity) => void): FileIdentity | undefined;
  /**
   * The identity of the file standing at `path`, read without following a link, or nothing when
   * the path holds no file or this writer cannot say. Matched against the identity
   * `createExclusive` reported, this is what separates the file a call made from a different file
   * holding the same bytes, or from a link to one.
   */
  identityOf?(path: string): FileIdentity | undefined;
  /** Replace `to` with `from` in one step. */
  rename(from: string, to: string): void;
  /** Set `path`'s permission bits. */
  chmod(path: string, mode: number): void;
  /** Delete `path`, ignoring its absence. */
  remove(path: string): void;
  /** What stands at `path`, without following a symlink. */
  entry(path: string): FsEntry;
  /**
   * Create a symlink at `path` pointing at `target`, refusing an entry that is already there.
   *
   * The installer never replaces or removes an entry it did not create: a harness root that
   * already holds something under this skill's name holds someone's copy, and deciding what
   * happens to it is not this call's to make.
   */
  symlink(target: string, path: string): void;
};

/** The real filesystem. The only place `node:fs` write APIs are called. */
export const nodeWriteFs: WriteFs = {
  exists: (path) => existsSync(path),
  read(path) {
    try {
      return readFileSync(path);
    } catch {
      return undefined;
    }
  },
  mode(path) {
    try {
      return statSync(path).mode & 0o777;
    } catch {
      return undefined;
    }
  },
  mkdir: (dir) => mkdirSync(dir, { recursive: true }),
  createExclusive(path, bytes, onOpened) {
    // `wx` is O_CREAT | O_EXCL: a temp name another process already took is an error here
    // rather than an overwrite of someone else's file.
    const handle = openSync(path, "wx", 0o600);
    try {
      // Read off the descriptor this call opened, and handed over before the bytes go out: a
      // create that fails halfway is the case the identity is needed for, and a descriptor is
      // the only thing that names the file this call made rather than the name it made it under.
      const opened = fstatSync(handle);
      const made = { device: opened.dev, inode: opened.ino, links: opened.nlink };
      onOpened?.(made);
      writeFileSync(handle, bytes);
      // Durability before the rename: a rename is atomic only against a file whose bytes
      // are already on the disk.
      fsyncSync(handle);
      return made;
    } finally {
      closeSync(handle);
    }
  },
  identityOf(path) {
    try {
      // lstat, not stat: a link is not the file that was opened, and answering with what a link
      // points at would hand back someone else's file as if it were ours.
      const stats = lstatSync(path);
      return stats.isFile() ? { device: stats.dev, inode: stats.ino, links: stats.nlink } : undefined;
    } catch {
      return undefined;
    }
  },
  rename: (from, to) => renameSync(from, to),
  chmod(path, mode) {
    chmodSync(path, mode);
  },
  remove(path) {
    rmSync(path, { force: true });
  },
  entry(path) {
    try {
      // lstat, not stat: following a link would report the shared folder as the directory a
      // harness root already has, and the installer would leave the link unmade.
      const stats = lstatSync(path);
      if (stats.isSymbolicLink()) {
        // A dangling link reads as absent to most callers, and treating it as ours to replace
        // would let a stale entry of the same name stand forever.
        let target: string | undefined;
        try {
          target = readlinkSync(path);
        } catch {
          target = undefined;
        }
        return { kind: "symlink", ...(target === undefined ? {} : { target }) };
      }
      return { kind: stats.isDirectory() ? "directory" : stats.isFile() ? "file" : "other" };
    } catch {
      return { kind: "absent" };
    }
  },
  symlink(target, path) {
    // No force and no pre-delete: the filesystem refusing an existing entry is the whole point.
    symlinkSync(target, path);
  },
};

/** What one write attempt did. */
export type WriteOutcome = {
  path: string;
  /** Whether the file was replaced. `false` is the byte-equal no-op. */
  wrote: boolean;
  /** The temp file that was created and renamed, for the test that pins temp+rename. */
  temp?: string;
  /** Why nothing was written, when `wrote` is false. */
  reason?: string;
};

let tempCounter = 0;

/**
 * Replace `path` with `bytes`, or do nothing when the bytes already match.
 *
 * The write is temp-plus-`rename` inside the target's own directory, so a rename cannot
 * cross a device boundary and a crash cannot leave the target half written. The existing
 * file's mode is carried onto the temp file before the rename, so a file someone made
 * group-readable stays group-readable instead of resetting on every install.
 */
export function writeFileIfChanged(path: string, bytes: Uint8Array | string, fs: WriteFs = nodeWriteFs): WriteOutcome {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  const dir = dirname(path);
  fs.mkdir(dir);

  const current = fs.read(path);
  if (current !== undefined && equalBytes(current, data)) {
    return { path, wrote: false, reason: "the file already holds these bytes" };
  }

  // One dot-prefixed name per call, in the target's directory, so the rename is atomic and
  // a leftover is visible beside the file it was meant to become.
  tempCounter += 1;
  const temp = join(dir, `.${basename(path)}.${process.pid}.${tempCounter}.tmp`);
  const mode = fs.mode(path) ?? NEW_FILE_MODE;
  try {
    fs.createExclusive(temp, data);
    fs.chmod(temp, mode);
    fs.rename(temp, path);
  } catch (error) {
    // The temp file is this call's own, so removing it on the way out is always safe.
    fs.remove(temp);
    throw error;
  }
  return { path, wrote: true, temp };
}

/**
 * What one create attempt did.
 *
 * The names separate the two failures a create can have. An `O_EXCL` that was refused at open
 * is a refusal, and nothing of ours is on the disk. Anything else happened after bytes were
 * already on their way, so it is reported by what the path holds now rather than by the
 * intention that failed: a create that got in and then failed is not the same fact as a create
 * that never started, and an answer that calls them both "nothing was written" is false about
 * one of them.
 *
 * A create never removes the file at the path. Removing a name requires knowing the file behind
 * it is this call's, and a name can be unlinked and re-made under the same inode by anyone who
 * can write the directory, so no observation available here proves it. Leaving a file and saying
 * so plainly costs a person one `rm`; deleting the wrong one costs them the file.
 */

/**
 * What the identity comparison can say about the file standing at the path.
 *
 * These are observations, not proofs. `cannot-tell` is what a writer with no identity to report
 * leaves the caller with, and it carries the same consequence as `another-file`: nothing is
 * touched. The words are deliberately about what was observed at the path rather than about who
 * owns the file, because a create that guessed wrong about ownership deletes somebody's work.
 */
export type FileStanding = "the-file-this-call-made" | "another-file" | "cannot-tell";
export type CreateOutcome =
  /** The path holds the caller's bytes and the mode an ordinary write gives a new file. */
  | { status: "created"; path: string }
  /** `O_EXCL` refused the name at open: something already stood there and this call touched nothing. */
  | { status: "exists"; path: string }
  /** Nothing stands at the path: the create never got a file in place. */
  | { status: "not-created"; path: string; reason: string }
  /**
   * Bytes reached the path, the create failed, and the file is still standing there because this
   * call removes nothing. `standing` is what the identity comparison says about it and
   * `holdsIntendedBytes` is what the bytes say, which together let the answer tell a person
   * whether the thing in their way is their own half-written team or somebody else's file.
   */
  | { status: "written-and-left"; path: string; reason: string; holdsIntendedBytes: boolean; standing: FileStanding }
  /** The bytes are on the path; the permission step failed, so the file stays with bits nobody set. */
  | { status: "written-but-unfinished"; path: string; reason: string };

/** The permission bits a created file gets when there is no existing file to carry them from. */
const NEW_FILE_MODE = 0o644;

/** The filesystem's own words for a failure, whatever it threw. */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Create `path` with `bytes`, and refuse when something already stands there.
 *
 * The create is `O_EXCL`, so absence is established by the write itself rather than by a look
 * beforehand: a file another process put down in between makes this fail instead of being
 * replaced. That is the whole difference from `writeFileIfChanged`, whose rename is atomic
 * against the target and renames over whatever stands there, which is exactly what a
 * replacement wants and exactly what a create must never do.
 *
 * After the exclusive open, `O_EXCL` has proved one thing: the name was free at that instant.
 * What stands there now is a second question that a name cannot answer. Bytes equal to what this
 * call was handed do not prove this call wrote them, and neither does the device and inode, harsh
 * as that is to say: a rival that can write the directory can unlink the name and let the
 * filesystem hand the same inode to a new file, which is what a test of this code watched happen
 * twelve times out of twelve. So the identity read from the descriptor is used to describe what
 * is there - whether the file in the way is the one this call opened, a different one, or one
 * nobody can attribute - and nothing at the path is ever removed. The person holding the answer
 * decides, with the path in front of them and a sentence saying what to do.
 */
export function createFileIfAbsent(path: string, bytes: Uint8Array | string, fs: WriteFs = nodeWriteFs): CreateOutcome {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  fs.mkdir(dirname(path));
  // Held from the moment the open succeeds, not from the moment the call returns: the failures
  // this function reports are the ones that happen after the file exists.
  let made: FileIdentity | undefined;
  try {
    made = fs.createExclusive(path, data, (opened) => {
      made = opened;
    });
  } catch (error) {
    // The name being taken at open is the only create failure that proves the disk is untouched,
    // so it is the only one reported as a refusal to create.
    if (isExists(error)) return { status: "exists", path };
    return explainFailedCreate(path, data, describeError(error), made, fs);
  }
  // `createExclusive` asks for 0o600 because it is also how the temp file is made, where nobody
  // else needs to read it. A file a person shares through git gets the mode an ordinary write
  // would have given it.
  try {
    fs.chmod(path, NEW_FILE_MODE);
  } catch (error) {
    // The team's bytes are on the disk and complete. A mode is not worth destroying them for,
    // so the file stays and the answer names what was left undone.
    return { status: "written-but-unfinished", path, reason: describeError(error) };
  }
  return { status: "created", path };
}

/**
 * What a create that failed after its open left on the disk, in the terms the disk can support.
 *
 * The file is read and its identity compared with the one the caller's open produced, and the
 * outcome records both observations separately: what the identity says about the file, and what
 * the bytes say. Nothing is removed here. The two observations are what let the answer say
 * "that is your half-written team, remove it" and "that is not the file I opened, leave it alone"
 * instead of guessing, which is the difference the Reviewer's two replacements drew out.
 */
function explainFailedCreate(path: string, data: Uint8Array, reason: string, made: FileIdentity | undefined, fs: WriteFs): CreateOutcome {
  const now = fs.read(path);
  if (now === undefined) return { status: "not-created", path, reason };
  return {
    status: "written-and-left",
    path,
    reason,
    holdsIntendedBytes: equalBytes(now, data),
    standing: standingOf(made, fs, path),
  };
}

/**
 * What the identity comparison can say about the file at `path`, against the identity the
 * caller's open reported.
 *
 * A link count above one means the file has another name besides this one, so it is not this
 * call's file to act on even when the device and inode agree. A caller holding no identity, or a
 * writer with nothing to compare it against, gets `cannot-tell`.
 */
function standingOf(made: FileIdentity | undefined, fs: WriteFs, path: string): FileStanding {
  if (made === undefined || fs.identityOf === undefined) return "cannot-tell";
  const now = fs.identityOf(path);
  if (now === undefined) return "cannot-tell";
  if (now.device !== made.device || now.inode !== made.inode) return "another-file";
  return now.links === made.links ? "the-file-this-call-made" : "another-file";
}


/** Who is reporting the create, so the worker and the command line state the same facts. */
export type CreateVoice = { readonly actor: "this command" | "this worker" };

/** The create outcomes where bytes reached the disk, which are the ones needing a sentence. */
export type WrittenCreate = Extract<CreateOutcome, { status: "written-and-left" | "written-but-unfinished" }>;

/**
 * What a create that put bytes on the disk and then failed says about them, or nothing for the
 * statuses each surface words for itself.
 *
 * Three rules hold these sentences to the disk. A file this call did not make is never called an
 * incomplete version of this call's file: bytes that are not the ones this call promised are
 * reported as exactly that. No sentence says the file was left as it was, because a create has no
 * earlier file to leave. And every sentence that leaves a file standing names what the person can
 * do next, because a refusal that only names the problem sends them to work the fix out from the
 * source, which is how a failed create came to block both `create` and `member set` at the same
 * path with nothing to read but the path.
 */
export function describeCreateWrite(path: string, created: WrittenCreate, voice: CreateVoice): string {
  const who = voice.actor;
  const Capital = `${who.charAt(0).toUpperCase()}${who.slice(1)}`;
  switch (created.status) {
    case "written-and-left": {
      const holding = created.holdsIntendedBytes
        ? `exactly the bytes ${who} was going to write`
        : `bytes that are not the ones ${who} promised`;
      const remedy = `Remove ${path}, or create the team under another name, and run create again`;
      if (created.standing === "the-file-this-call-made") {
        // Everything the writer can see says this is the file it opened, and it still does not
        // delete it: identity is the best observation available, not a proof of provenance.
        const bits = created.holdsIntendedBytes ? " Its permission bits were never set either, so it is readable only by its owner." : "";
        return `${path} holds ${holding}: by device, inode and link count it is still the file ${who} opened. ${Capital} does not delete a file by name, so it is still there.${bits} ${remedy}`;
      }
      if (created.standing === "another-file") {
        return `${path} holds a file other than the one ${who} opened, holding ${holding}. ${Capital} wrote some bytes and then failed (${created.reason}), and has not touched that file. ${remedy}`;
      }
      return `${path} holds ${holding} where the create failed (${created.reason}). ${Capital} cannot tell whether that file is the one it opened, and has not touched it. ${remedy}`;
    }
    case "written-but-unfinished":
      return `${path} holds the bytes ${who} wrote, but the create did not finish (${created.reason}), so its permission bits were not set and the file is readable only by its owner. Set the mode you want on it, or remove it and create again`;
  }
}

/** Whether an error is the filesystem refusing because the name is taken. */
function isExists(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "EEXIST";
}

/** Whether two byte strings are the same length and the same bytes. */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let at = 0; at < a.length; at += 1) {
    if (a[at] !== b[at]) return false;
  }
  return true;
}
