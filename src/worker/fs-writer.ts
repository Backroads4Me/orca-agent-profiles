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
  /** Create `path` with `bytes`, failing when it already exists (`O_EXCL`). */
  createExclusive(path: string, bytes: Uint8Array): void;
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
  createExclusive(path, bytes) {
    // `wx` is O_CREAT | O_EXCL: a temp name another process already took is an error here
    // rather than an overwrite of someone else's file.
    const handle = openSync(path, "wx", 0o600);
    try {
      writeFileSync(handle, bytes);
      // Durability before the rename: a rename is atomic only against a file whose bytes
      // are already on the disk.
      fsyncSync(handle);
    } finally {
      closeSync(handle);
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
 */
export type CreateOutcome =
  /** The path holds the caller's bytes and the mode an ordinary write gives a new file. */
  | { status: "created"; path: string }
  /** `O_EXCL` refused the name at open: something already stood there and this call touched nothing. */
  | { status: "exists"; path: string }
  /** Nothing stands at the path: the create never got a file in place. */
  | { status: "not-created"; path: string; reason: string }
  /**
   * Bytes reached the path and the create then failed. The path held exactly what this call was
   * asked to write, so the file was this call's own and this call removed it.
   */
  | { status: "written-then-removed"; path: string; reason: string }
  /**
   * Bytes reached the path, the create failed, and something is still standing there that this
   * call cannot prove it made. It stays. Deleting a file the command did not create is the one
   * error a create must never commit, so the caller is told what remains instead.
   */
  | { status: "written-and-left"; path: string; reason: string; holdsIntendedBytes: boolean }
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
 * A file standing there afterwards came from this call or from someone who arrived after an
 * open that failed for another reason, and only the first of those is knowable from outside.
 * Bytes equal to what this call was handed can only have been written by this call, so that one
 * file is removed; any other bytes stay, and the outcome says what is there.
 */
export function createFileIfAbsent(path: string, bytes: Uint8Array | string, fs: WriteFs = nodeWriteFs): CreateOutcome {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  fs.mkdir(dirname(path));
  try {
    fs.createExclusive(path, data);
  } catch (error) {
    // The name being taken at open is the only create failure that proves the disk is untouched,
    // so it is the only one reported as a refusal to create.
    if (isExists(error)) return { status: "exists", path };
    const reason = describeError(error);
    const now = fs.read(path);
    if (now === undefined) return { status: "not-created", path, reason };
    if (equalBytes(now, data)) {
      try {
        fs.remove(path);
        return { status: "written-then-removed", path, reason };
      } catch {
        return { status: "written-and-left", path, reason, holdsIntendedBytes: true };
      }
    }
    return { status: "written-and-left", path, reason, holdsIntendedBytes: false };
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
