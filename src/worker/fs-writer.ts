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
  constants,
  existsSync,
  fchmodSync,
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
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";

import { isAbsenceError } from "../shared/team-target.ts";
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
  kind: "absent" | "symlink" | "directory" | "file" | "other" | "unreadable";
  /** A link's own target text, unresolved; absent for every other kind. */
  target?: string;
};

/**
 * Both halves of one look at a regular file, taken from one descriptor: the bytes it holds, and the bits
 * it carries when they came off that same descriptor.
 *
 * The two are carried together because they are only meaningful together. A file's bytes and a file's
 * permission bits answer one question, "what stands at this name", and an answer whose halves were taken
 * from two different opens can describe two files, which is no answer at all.
 */
export type FileObservation = {
  /** The bytes the file held when this call opened it. */
  bytes: Uint8Array;
  /** The permission bits of that same opened file, absent when they could not be learned without following a link. */
  mode?: number;
};

/** What the writer can do. Everything above is a method of this interface. */
export type WriteFs = {
  /** Whether `path` exists. */
  exists(path: string): boolean;
  /** The file's bytes, or `undefined` when it is absent. */
  read(path: string): Uint8Array | undefined;
  /** Read a regular file without following a final-component symlink. */
  /** Read a regular file without following a final-component symlink: the byte question, and nothing else. */
  readNoFollow(path: string): Uint8Array | undefined;
  /**
   * Both halves of one look at a regular file, from one descriptor opened without following a
   * final-component symlink: the bytes it holds, and the permission bits it carries if they could be
   * learned from that same descriptor.
   *
   * A caller that has to attest a file asks this one and nothing else. The two halves are asked together
   * because a pair taken from two opens can describe two files: the name can be pointed somewhere else
   * between them, and bytes from the file this call opened paired with bits from the file standing there
   * now would be a claim about nothing. `mode` is left off by an adapter that read the bytes and could
   * not learn the bits from the same open, which the caller reads as bits it cannot attest.
   */
  observeFile(path: string): FileObservation | undefined;
  /**
  /**
   * The permission bits of the file opened at `path` without following a final-component link, or
   * `undefined` when they cannot be learned that way.
   *
   * This is the only bits question the module asks, and it is asked of an opened file, never of a name:
   * `statSync` would follow a final-component link and hand back the bits of a file this call has no
   * claim on, which is exactly how a private file ends up world-readable on the way to an answer that
   * says `installed`. A link, a name that will not open, and a file that is not a regular file all
   * answer nothing, and the caller treats "the bits are not knowable without following the link" as its
   * own outcome rather than following.
   */
  mode(path: string): number | undefined;
  /** Create `dir` and any missing parent. */
  mkdir(dir: string): void;
  /**
  /**
   * Create `path` with `bytes`, failing when it already exists (`O_EXCL`), and give it `mode`.
   *
   * The mode is set on the descriptor this call opened, never on the name: a rival that can write
   * the directory can turn the path into a link to somebody else's file between the open and any
   * later step, and a `chmod` by pathname would follow it and change a file this call never made.
   */
  createExclusive(path: string, bytes: Uint8Array, mode: number): void;
  /**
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
  readNoFollow(path) {
    // The byte question is the bytes half of the one look, so the two questions cannot disagree about
    // which file they reached.
    return lookNoFollow(path)?.bytes;
  },
  observeFile(path) {
    return lookNoFollow(path);
  },
  mode(path) {
    // Opened the way the read-back reads, and measured on the descriptor: these are the bits of the file
    // this call reached, not of whatever the name has been pointed at. A link refuses the open outright,
    // so the bits below it stay unknown rather than becoming this call's business.
    if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK) return undefined;
    try {
      const handle = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stats = fstatSync(handle);
        return stats.isFile() ? stats.mode & 0o777 : undefined;
      } finally {
        closeSync(handle);
      }
    } catch {
      return undefined;
    }
  },
  mkdir: (dir) => mkdirSync(dir, { recursive: true }),
  createExclusive(path, bytes, mode) {
    // `wx` is O_CREAT | O_EXCL: a name another process already took is an error here rather than
    // an overwrite of someone else's file, and an O_EXCL open refuses a symlink outright.
    const handle = openSync(path, "wx", 0o600);
    try {
      writeFileSync(handle, bytes);
      // Durability before anything is claimed about the file: a rename is atomic only against a
      // file whose bytes are already on the disk.
      fsyncSync(handle);
      // On the descriptor, so the name cannot be pointed at someone else's file and have its
      // permission bits changed by this call.
      fchmodSync(handle, mode);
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
    } catch (error) {
      return { kind: entryKindOfLstatError(error) };
    }
  },
  symlink(target, path) {
    // No force and no pre-delete: the filesystem refusing an existing entry is the whole point.
    symlinkSync(target, path);
  },
};

/**
 * Open `path` once and take both halves of the answer off that one descriptor.
 *
 * The single `openSync` is the whole of what a read-back means when it says the bytes and the bits came
 * from one look: they came from the file this call reached, and nothing that happens to the name
 * afterwards can pair this file's bytes with another file's bits. The link refusal happens at the open,
 * so a name turned into a link answers nothing here rather than answering for the file below it, and the
 * bits come from `fstat` on the descriptor rather than from a second look at the name. A file that is
 * not a regular file, a name that will not open, and a link all answer nothing at all.
 */
function lookNoFollow(path: string): FileObservation | undefined {
  if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK) return undefined;
  let handle: number | undefined;
  try {
    handle = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stats = fstatSync(handle);
    if (!stats.isFile()) return undefined;
    return { bytes: readFileSync(handle), mode: stats.mode & 0o777 };
  } catch {
    return undefined;
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
}

/**
 * A write that stopped before it started, because the permission bits to leave could not be known.
 *
 * Thrown rather than returned as `wrote: false` for the reason `WriteBlocked` is thrown: a caller that
 * reads "did not write" as "nothing needed writing" would report a file it never touched. Nothing of
 * this call is on the disk when it is thrown - no directory made, no temp file opened, no rename.
 *
 * The bits a write leaves are decided together with the bytes, out of the record the answer came in on.
 * When the name is a link the only road to the bits under it is to follow it, and this module does not
 * follow a link into a file nobody offered it in order to guess at bits, and does not invent a default
 * that would quietly widen a private file. D75's mode limit is this refusal, and the honest alternative
 * to it is not a heuristic but a mechanism that can attest bits without following.
 */
export class WriteModeUnknown extends Error {
  /** The path this call was asked to write, which it left as it found it. */
  readonly target: string;
  /** Why the bits could not be learned without following a link, in the writer's own words. */
  readonly causeText: string;

  constructor(target: string, causeText: string) {
    super(`${target} was not written: ${causeText}`);
    this.name = "WriteModeUnknown";
    this.target = target;
    this.causeText = causeText;
  }
}

/**
 * What one write attempt did.
 *
 * Every outcome says whose look at the path it rests on: `reobserved` is `false` when the write decided
 * from the answer it was handed and `true` when it asked the filesystem again. The byte-equal no-op says
 * the file already holds these bytes, and that is a claim about a look at the path, so this says whose.
 */
export type WriteOutcome = {
  path: string;
  /** Whether the file was replaced. `false` is the byte-equal no-op. */
  wrote: boolean;
  /** The temp file that was created and renamed, for the test that pins temp+rename. */
  temp?: string;
  /** Why nothing was written, when `wrote` is false. */
  reason?: string;
  /** Whose look at the path every claim in this outcome rests on. `false` means the write decided from
   * the answer it was handed and `true` means it asked the filesystem again. The decision covers the
   * bytes and the permission bits alike, so no part of it is ever settled by a look the record never
   * took. The no-op says the file already holds these bytes, and that is a claim about a look at the
   * path, so this field says whose. */
  reobserved: boolean;
  /** The permission bits this write's decision settled on: the caller's, or the file's own as the
   * record saw them, never bits read off the name at write time. A read-back that was asked to attest
   * the file attests these bits along with the bytes. Absent when the run wrote nothing and the record
   * could not know the bits, which is the one case where an outcome claims nothing about them. */
  mode?: number;
};

/**
 * What the filesystem answers about a path a write is about to land on.
 *
 * Three facts, and a write may act on only two of them. `absent` is proven absence: the
 * filesystem itself answered that the name is not there, or that a component above it is not a
 * directory, which is the classification `isAbsenceError` holds, asked of an `lstat` by
 * `entryKindOfLstatError`. `read` holds bytes, so whoever owns the file can be asked. `blocked` is
 * everything else, and everything else is not absence: `EACCES` on the file or on a parent,
 * `ELOOP`, `EIO`, a name that `lstat` called a file and the read then refused to open. A caller
 * that cannot tell the three apart and reads `undefined` as absence renames over a stranger's file
 * with the ownership check never run, and a read-back after the rename cannot recover what was
 * there. That collapse is the hole this type closes.
 *
 * What it does not claim: this answer and the rename are two operations, not one. Between them a
 * process that can write the directory can put anything at the path, and a final recheck is not
 * atomic against that writer either. D75 records the window as an accepted limit rather than a
 * condition to chase.
 */
export type PreWriteState =
  | { readonly kind: "absent"; readonly path: string }
  | /** Bytes stood at the path. They come from `observedBytes`, never from this object. */
    { readonly kind: "read"; readonly path: string }
  | /** A lookup that did not complete, or an entry whose bytes never came back. */
    { readonly kind: "blocked"; readonly path: string; readonly cause: string };

/** The three-way answer itself, before it becomes an issued handle. */
type PreWriteAnswer = { kind: "absent" } | { kind: "read" } | { kind: "blocked"; cause: string };

/** What the writer keeps behind an issued handle: the adapter and path it was asked about, the bytes and the permission bits it read, and whether the handle has settled a decision yet. */
type Observation = { path: string; fs: WriteFs; bytes?: Uint8Array; mode?: number; modeCause?: string; spent: boolean };

/**
 * Every answer this module handed out, and what it saw.
 *
 * A handle is an observation because `preWriteState` made it, not because it has the right shape. An
 * object literal, a spread clone and a JSON round trip all have the shape, and the first of those is
 * how a caller that never asked would rename over a file it never read. The bytes live here and
 * nowhere else, because a typed array with elements cannot be frozen: an answer whose bytes travelled
 * to the caller is an answer the caller could rewrite before handing it back, and the writer would
 * then compare against the rewrite. The map is module-private and weakly keyed, so a record goes away
 * with the handle it belongs to. `writeFileIfChanged` honours a handle only when this map knows it
 * *and* knows it for the very path and the very adapter being written through: one path's answer is
 * not an answer about another path, and one adapter's view of a path is not another adapter's view of
 * it. The record also says whether the handle has settled a decision, because an answer answers one
 * question; hand the same handle to a second call and it is a second question, which gets asked again.
 */
const observations = new WeakMap<PreWriteState, Observation>();

/** Issue the handle for one answer, and keep the bytes it read on this side of the boundary. */
function issuedFor(
  path: string,
  fs: WriteFs,
  answer: PreWriteAnswer,
  bytes: Uint8Array | undefined,
  bits: { mode?: number; modeCause?: string } = {},
): PreWriteState {
  const handle: PreWriteState =
    answer.kind === "absent"
      ? Object.freeze({ kind: "absent", path })
      : answer.kind === "read"
        ? Object.freeze({ kind: "read", path })
        : Object.freeze({ kind: "blocked", path, cause: answer.cause });
  const record: Observation = {
    path,
    fs,
    spent: false,
    ...(bits.mode === undefined ? {} : { mode: bits.mode }),
    ...(bits.modeCause === undefined ? {} : { modeCause: bits.modeCause }),
  };
  if (bytes !== undefined) record.bytes = new Uint8Array(bytes);
  observations.set(handle, record);
  return handle;
}

/**
 * Why a policy write may not lean on `state`, and `undefined` when it may.
 *
 * The answer has to be this module's own, asked at this very path, of this very adapter, and not
 * settled by an earlier decision. Each fault is named because the caller's next step differs: a
 * never-issued value is a bug in the caller, a wrong path or adapter means the answer belongs to
 * another question, and a settled answer means the world moved on and the decision is made again.
 */
function pairingFault(state: PreWriteState, path: string, fs: WriteFs): string | undefined {
  const held = observations.get(state);
  if (held === undefined) return "this module never issued that answer";
  if (held.path !== path) return "that answer was asked at a different path";
  if (held.fs !== fs) return "that answer was asked of a different filesystem";
  if (held.spent) return "an earlier write already settled that answer";
  return undefined;
}

/** Mark the answer behind `state` as settled, so it decides nothing further. */
function spendAnswer(state: PreWriteState): void {
  const held = observations.get(state);
  if (held !== undefined) held.spent = true;
}

/**
 * Take a lenient caller's answer for one write, and spend it.
 *
 * A caller that hands an answer down without staking a policy on it gets a fresh question when that
 * answer has gone stale rather than a fault: the right bytes still land, and nothing is written on an
 * answer that no longer describes the path.
 */
function takeRecord(state: PreWriteState, path: string, fs: WriteFs): boolean {
  if (pairingFault(state, path, fs) !== undefined) return false;
  spendAnswer(state);
  return true;
}

/**
 * The bytes an issued answer read, as a copy the caller may keep or scribble on.
 *
 * This is the only road to the bytes, and it mints a fresh array each call, so what a caller does to
 * what it gets changes nothing the writer decides. The ownership header is judged from bytes that no
 * longer stand anywhere the caller can reach. `undefined` means the answer was absence or a blocked
 * lookup, that the handle was never issued, or that an earlier write already settled it: an ownership
 * question is put to a live answer or not at all.
 * A settled answer is evidence for nothing further: `observedBytes` withholds its bytes once a write has
 * decided on them, so one answer settles one question at either door.
 */
export function observedBytes(state: PreWriteState): Uint8Array | undefined {
  const held = observations.get(state);
  // A settled answer is not evidence for a new judgement either. The rule that one answer settles one
  // decision has to hold at both doors, or a caller could write on an answer and then judge ownership
  // from the same bytes, which is the mixing seen from the other side.
  if (held === undefined || held.spent || held.bytes === undefined) return undefined;
  return new Uint8Array(held.bytes);
}

/**
 * Ask the filesystem, before anything is written, which of the three states `path` is in.
 *
 * The entry question is asked first because it is the one that can prove absence: `lstat` needs
 * nothing of the file itself beyond a traversable parent, so a folder nobody may list still
 * answers plainly, while a read of an unreadable file answers nothing at all. Only that answer's
 * no-such-name codes make a write safe to create into. What comes back is a handle this module
 * issued for `path`, which is what lets `writeFileIfChanged` tell an answer it was given from a value
 * that merely has the shape, and the bytes it read stay behind the handle, reachable through
 * `observedBytes` alone. The record also names the adapter that answered and whether the handle has
 * settled a decision, so one answer settles one question put through the adapter that was asked.
 */
export function preWriteState(path: string, fs: WriteFs): PreWriteState {
  const seen = observePreWrite(path, fs);
  return issuedFor(path, fs, seen.answer, seen.bytes, seen);
}

/**
 * The three-way question itself, asked of `fs`. Every answer leaves this module through
 * `preWriteState`, and only there is it issued, so an answer built anywhere else has no provenance
 * and no bytes behind it.
 */
function observePreWrite(path: string, fs: WriteFs): { answer: PreWriteAnswer; bytes?: Uint8Array; mode?: number; modeCause?: string } {
  const at = fs.entry(path);
  if (at.kind === "absent") return { answer: { kind: "absent" } };
  if (at.kind === "unreadable") return { answer: { kind: "blocked", cause: "the lookup of the entry did not complete" } };
  if (at.kind === "directory") return { answer: { kind: "blocked", cause: "a directory stands at the path" } };
  if (at.kind === "other") return { answer: { kind: "blocked", cause: "something that is neither file nor directory stands at the path" } };
  const bytes = fs.read(path);
  if (bytes !== undefined) {
    // The bits are asked of the name itself, the way the entry was asked. A link's own bits describe
    // the link, so bytes that arrived through one leave the bits unknown rather than borrowing the
    // bits of a file nobody offered.
    if (at.kind !== "file") return { answer: { kind: "read" }, bytes, modeCause: "the name is a link, and the permission bits below it are only reachable by following it" };
    const bits = fs.mode(path);
    return bits === undefined
      ? { answer: { kind: "read" }, bytes, modeCause: "the permission bits of the file did not come back with it" }
      : { answer: { kind: "read" }, bytes, mode: bits };
  }
  if (at.kind === "symlink" && at.target !== undefined) {
    // A link that leads nowhere has no file behind it to own anything: the name at the end of the
    // chain is proven absent, and the stale link is an entry this plugin may replace. A link into
    // a file the plugin cannot open stays blocked, because whoever holds that file was never asked.
    const end = at.target === "" ? { kind: "other" as const } : fs.entry(isAbsolute(at.target) ? at.target : join(dirname(path), at.target));
    if (end.kind === "absent") return { answer: { kind: "absent" } };
    return end.kind === "symlink"
      ? { answer: { kind: "blocked", cause: "the link does not end at a file the plugin can read" } }
      : { answer: { kind: "blocked", cause: `the link leads to a ${end.kind} whose bytes did not come back` } };
  }
  return { answer: { kind: "blocked", cause: "the file gave no bytes" } };
}

/**
 * A write that stopped before it started, because the path's owner is unknown.
 *
 * Thrown rather than returned as `wrote: false`: a caller that reads "did not write" as "nothing
 * needed writing" would report an unchanged file it never touched. Nothing of this call's is on the
 * disk when this is thrown - no directory made, no temp file, no rename.
 */
export class WriteBlocked extends Error {
  /** The path this call was asked to write, which it left as it found it. */
  readonly target: string;
  /** What the filesystem actually failed to answer, in the writer's own words. */
  readonly causeText: string;

  constructor(target: string, causeText: string) {
    super(`${target} was not written: ${causeText}`);
    this.name = "WriteBlocked";
    this.target = target;
    this.causeText = causeText;
  }
}

/**
 * A policy write's answer is no longer the current one, so the write was refused before it started.
 *
 * `writeObservedFile` throws this and nothing else can. It is thrown before the folder is made, before
 * any temp file is opened and before any rename, so a refused pairing has left nothing on disk: the
 * caller's ownership judgement and the bytes a write would have put down come from two different looks
 * at the path, and a policy write does not get to mix them. What the caller does next is its own:
 * stop, or make the whole decision again from a fresh observation. The wording names the pairing, never
 * a read that failed, because nothing here failed to read anything.
 */
export class WriteStalePairing extends Error {
  /** The path this call was asked to write, which it left as it found it. */
  readonly target: string;
  /** Why the answer handed to this write is not the current one, in the writer's own words. */
  readonly causeText: string;

  constructor(target: string, causeText: string) {
    super(`${target} was not written: the answer this write was handed is not the current one, because ${causeText}`);
    this.name = "WriteStalePairing";
    this.target = target;
    this.causeText = causeText;
  }
}

/**
 * A caller's standing rule that this call put no byte anywhere, asked once the writer has decided it must.
 *
 * It is heard late, not early, and that is the point. A caller that has promised to write nothing cannot
 * keep that promise by looking once, before the decision, at a file that may move afterwards; the rule has
 * to be asked after the writer's own observation settled whether a write is needed, and before the folder,
 * the temp file, the exclusive create or the rename. A file that moved in between then fails closed.
 */
export type WriteVeto = () => boolean;

/**
 * A write the caller's own rule stopped, after this call had decided it must write and before anything was
 * mutated: no folder made, no temp file opened, nothing renamed, no file created.
 *
 * Thrown rather than returned as `wrote: false` for the reason `WriteBlocked` is thrown: a caller that reads
 * "did not write" as "nothing needed writing" would report an unchanged file it never touched. `found` is
 * what this call's own look held, which is why the rule was still in force: the name carried bytes other
 * than the ones this call was handed, or no file stood there at all.
 */
export class WriteForbidden extends Error {
  /** The path this call was asked to write, which it left as it found it. */
  readonly target: string;
  /** What the writer's own answer held, which is the reason the caller's rule still bound. */
  readonly found: "other-bytes" | "absent";

  constructor(target: string, found: "other-bytes" | "absent") {
    super(
      `${target} was not written: ${found === "absent" ? "no file stands at the path" : "the path holds other bytes"}, and this call is not allowed to write one`,
    );
    this.name = "WriteForbidden";
    this.target = target;
    this.found = found;
  }
}

let tempCounter = 0;

/**
 * Replace `path` with `bytes`, or do nothing when the bytes already match.
 *
 * The write is temp-plus-`rename` inside the target's own directory, so a rename cannot
 * cross a device boundary and a crash cannot leave the target half written. The existing
 * file's mode is carried onto the temp file before the rename, so a file someone made
 * group-readable stays group-readable instead of resetting on every install.
 *
 * A target whose state is neither proven absence nor bytes in hand throws `WriteBlocked` before
 * the directory is made, so nothing here renames over a file nobody was able to read. D75 states
 * what this does not buy: the state was observed before the rename, and against a writer
 * independent of this call the two are not one operation. A caller may hand down the handle
 * `preWriteState` issued for this very path and this very adapter, and then the answer it already
 * paid for settles both its own checks and these; that handle is honoured once, by this call, for this
 * path, through this adapter, so a literal, a clone, a round-tripped copy, an answer carried to another
 * path, a different filesystem, and a call that already used it are all shapes and not observations,
 * and the writer asks its own question instead. The writer's asking is the guarantee, not a step a caller
 * can talk it out of taking. The bytes it compares are the bytes it read, held in the private record
 * behind the handle, so what a caller does to a copy of them changes no decision.
 *
 * The writer guarantees an observation: the three-way question is always asked, and no caller can
 * fabricate the answer or edit the bytes behind it. The writer does not decide whose file the path
 * is: called directly, it replaces a file it can read. Ownership is `installOwnedFile`'s policy, and
 * a caller that needs an ownership decision goes through `installOwnedFile` rather than the writer.
 */
export function writeFileIfChanged(
  path: string,
  bytes: Uint8Array | string,
  fs: WriteFs = nodeWriteFs,
  desiredMode?: number,
  /** The handle `preWriteState` issued for this very path, asked of this very `fs`, which no earlier
   * call has used. A value of the same shape is not an observation and buys nothing, a handle carries
   * no bytes of its own to argue from, and a spent handle sends the writer back to the question. */
  observed?: PreWriteState,
  /** A rule this call must honour before it mutates anything, asked after the answer above decided a write is needed. */
  forbid?: WriteVeto,
): WriteOutcome {
  return runWrite(path, bytes, fs, desiredMode, observed === undefined ? { kind: "unpaired" } : { kind: "lenient", state: observed }, forbid);
}

/**
 * Replace the bytes at `path` under the answer the caller is holding, or refuse that answer.
 *
 * This is the door for a write that carries policy. `installOwnedFile` judges whose file the path is
 * from one answer and then writes; the write must rest on that same answer. If it has been settled by
 * an earlier write, was asked at another path, or was asked of another filesystem, the ownership
 * judgement and the bytes belong to two different looks at the path, and quietly asking the question
 * again would let the policy speak for a file the policy never saw. So this throws `WriteStalePairing`
 * before the folder is made, before any temp file and before any rename, and the caller stops or makes
 * the whole decision again from a fresh observation. `writeFileIfChanged` is the door for a caller that
 * claims nothing about ownership: it asks its own question, because a caller with no policy has no
 * policy to be inconsistent about.
 *
 * A policy write goes through `writeObservedFile`, which requires the answer to be this module's own,
 * asked at this path, of this adapter, and settled by no earlier write, and refuses before the folder
 * is made, before any temp file is opened and before any rename.
 */
export function writeObservedFile(options: {
  /** Where the bytes go. */
  path: string;
  /** The bytes the file should hold. */
  bytes: Uint8Array | string;
  /** The filesystem to write through, which has to be the one the answer was asked of. */
  fs: WriteFs;
  /** The mode a finished file needs, when the caller rather than the file decides it. */
  desiredMode?: number;
  /** The answer this write rests on, as `preWriteState` handed it out and unused since. */
  observed: PreWriteState;
  /** A rule this call must honour before it mutates anything, asked after the answer above decided a write is needed. */
  forbid?: WriteVeto;
}): WriteOutcome {
  return runWrite(options.path, options.bytes, options.fs, options.desiredMode, { kind: "policy", state: options.observed }, options.forbid);
}

/** How a write came by its answer: nobody's, a lenient hand-down, or a pairing a policy caller stakes on. */
type Pairing = { kind: "unpaired" } | { kind: "lenient"; state: PreWriteState } | { kind: "policy"; state: PreWriteState };

/** The write itself, once the door it came through has decided which answer it may lean on. */
function runWrite(path: string, bytes: Uint8Array | string, fs: WriteFs, desiredMode: number | undefined, pairing: Pairing, forbid?: WriteVeto): WriteOutcome {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  const dir = dirname(path);
  // Nobody's file is replaced on an unanswered question, and no policy is honoured on a stale one. The
  // three doors differ only here: a policy caller's answer must be the current one or the write throws
  // before anything is touched; a lenient hand-down is honoured while it is current and buys a fresh
  // question once it is not; and a caller that hands nothing down is simply asked the question.
  let state: PreWriteState;
  let reobserved: boolean;
  if (pairing.kind === "policy") {
    const fault = pairingFault(pairing.state, path, fs);
    if (fault !== undefined) throw new WriteStalePairing(path, fault);
    spendAnswer(pairing.state);
    state = pairing.state;
    reobserved = false;
  } else if (pairing.kind === "lenient" && takeRecord(pairing.state, path, fs)) {
    state = pairing.state;
    reobserved = false;
  } else {
    state = preWriteState(path, fs);
    reobserved = true;
  }
  if (state.kind === "blocked") throw new WriteBlocked(path, state.cause);

  // A handle is a receipt, not a container: the bytes behind it are the ones this module read, and
  // they are read out of the private record, so no array the caller holds can decide this question.
  // The bytes and the bits come out of the record the answer came in on, and nothing here asks the path a
  // second question. An answer of proven absence has no bytes to compare, and going back to the name for
  // some would let the decision rest partly on a look the record never took: a file that appeared in the
  // window would then be judged by a reading this call cannot attribute to anyone. Absence means write.
  const current = state.kind === "read" ? observations.get(state)?.bytes : undefined;
  // The permission bits come from the same look the bytes came from, never from a lookup done when the
  // write was already under way: a rival that can write the directory can point the name somewhere
  // else in between, and a mode read at write time would then be the bits of a file this call is not
  // replacing. `fchmod` sets the bits on the descriptor this call opened, so the ones on disk are the
  // ones decided here whatever the name has been turned into.
  const bits = observations.get(state)?.mode;
  if (
    current !== undefined &&
    equalBytes(current, data) &&
    (desiredMode === undefined || bits === desiredMode)
  ) {
    // Nothing is written and nothing is made either: the folder exists on the way to a temp file, and a
    // run that decided to leave the file alone has no business creating a folder beside it.
    return { path, wrote: false, reason: "the file already holds these bytes", reobserved, mode: desiredMode ?? bits };
  }
  // A caller that has promised to write nothing is heard at this line and nowhere earlier: the answer
  // above has just decided a write is needed, and the folder, the temp file and the rename are all
  // still ahead. Asked before the answer was taken, the rule would rest on a look this call never made,
  // and a file that moved since the caller looked would turn a run that promised no writes into a writer.
  // Nothing has been mutated when this throws, so the caller's "wrote nothing" stays true.
  if (forbid !== undefined && forbid()) {
    throw new WriteForbidden(path, state.kind === "absent" ? "absent" : "other-bytes");
  }
  // A write has to leave bits behind. Proven absence takes the mode a new file gets, a file brings its
  // own in the record, and a name whose bits are only reachable by following a link brings neither, so
  // the run stops here - before the folder, before the temp file, before the rename - rather than
  // choosing bits nobody was asked about.
  const mode = desiredMode ?? bits ?? (state.kind === "absent" ? NEW_FILE_MODE : undefined);
  if (mode === undefined) {
    throw new WriteModeUnknown(path, observations.get(state)?.modeCause ?? "the file's permission bits did not come back with it");
  }
  fs.mkdir(dir);

  // One dot-prefixed name per call, in the target's directory, so the rename is atomic and
  // a leftover is visible beside the file it was meant to become.
  tempCounter += 1;
  const temp = join(dir, `.${basename(path)}.${process.pid}.${tempCounter}.tmp`);
  try {
    fs.createExclusive(temp, data, mode);
    fs.rename(temp, path);
  } catch (error) {
    // Nothing here removes `temp`. The name was this call's to choose, but a process that can
    // write the directory can put its own file there at any moment, and no observation available
    // afterwards tells this call's file from one that arrived later: an unlinked name's inode goes
    // to the next file, which measurement shows happens every time on this filesystem. A cleanup
    // that resolved the name could therefore delete someone else's file, the round-4 finding
    // standing one function over from where it was removed. The cost is one stray file beside the
    // person's team file per failed write, and the error says so and names it.
    throw new WriteFailure(temp, path, error);
  }
  return { path, wrote: true, temp, reobserved, mode };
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
 * What can be observed at the path after a create left bytes behind.
 *
 * These are the three things a name can tell anybody, and nothing here claims the file is the one
 * this call opened. The identity that would separate this call's file from one that arrived later
 * is not available: a name can be unlinked and the filesystem hands the same inode to the next
 * file, which measurement shows it does every time on this filesystem. So the answer describes the
 * bytes, or says it could not read them, and leaves the judgement to the person holding the path.
 */
export type LeftContents = "holds-intended-bytes" | "holds-other-bytes" | "cannot-read";
export type CreateOutcome =
  /**
   * This call created the file, wrote these bytes to the descriptor it opened, and set these permission
   * bits there. `mode` is the one `createExclusive` was told to set with `fchmod` on that descriptor, so
   * a caller attesting the file it created has the bits the create decided on and can ask the path
   * whether they came back, which is what turns "created" into the same kind of claim "saved" is.
   */
  | { status: "created"; path: string; mode: number }
  /** `O_EXCL` refused the name at open: something already stood there and this call touched nothing. */
  | { status: "exists"; path: string }
  /** Nothing stands at the path: the create never got a file in place, and no entry is there now. */
  | { status: "not-created"; path: string; reason: string }
  /**
   * Bytes reached the file, the create failed, and something still stands at the path. This call
   * removes nothing, so the answer describes what it found there and says what the person can do.
   * `contents` is the one observation a path supports: whether what can be read from it is the byte
   * string this call was handed, something else, or nothing readable at all.
   */
  | { status: "written-and-left"; path: string; reason: string; contents: LeftContents };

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
 * After the exclusive open, every step goes through the descriptor: the bytes, the sync, and the
 * permission bits. Nothing after the open resolves the name, because a rival that can write the
 * directory can turn that name into a link to somebody else's file at any moment, and a step that
 * looked the name up again would act on a file this call never made. The mode is set with
 * `fchmod` on the open descriptor for exactly that reason, and it is set there rather than by a
 * later `chmod` so that umask cannot quietly clear a bit either.
 *
 * What stands at the path afterwards is a second question, and it is only ever described, never
 * claimed. A create removes nothing: bytes equal to what this call was handed do not prove this
 * call wrote them, and an inode number does not either. Leaving a file and saying so plainly costs
 * a person one `rm`; deleting the wrong one costs them the file.
 */
export function createFileIfAbsent(path: string, bytes: Uint8Array | string, fs: WriteFs = nodeWriteFs, forbid?: WriteVeto): CreateOutcome {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  // The folder is a mutation, so a caller that has promised to write nothing is heard before it, for the
  // same reason the writer hears it before the rename: nothing this call does afterwards can be undone by
  // an answer it took earlier. A create has no observation to wait on, because the exclusive open is what
  // proves the name free, so this is the earliest point that is still later than the caller's own look.
  if (forbid !== undefined && forbid()) throw new WriteForbidden(path, "absent");
  fs.mkdir(dirname(path));
  try {
    // One call, one descriptor. The mode is the one an ordinary write gives a new file, and it
    // goes on the file `O_EXCL` created rather than on whatever the name points at by the time a
    // separate step would have run.
    fs.createExclusive(path, data, NEW_FILE_MODE);
  } catch (error) {
    // The name being taken at open is the only create failure that proves the disk is untouched,
    // so it is the only one reported as a refusal to create.
    if (isExistsError(error)) return { status: "exists", path };
    return explainFailedCreate(path, data, describeError(error), fs);
  }
  // The create decided these bits and set them on the descriptor it opened, so the answer carries them:
  // a caller that goes on to attest the file has the bits to ask the path about, and is not left reading
  // the byte question and calling both halves attested.
  return { status: "created", path, mode: NEW_FILE_MODE };
}

/**
 * What a create that failed after its open left behind, in the terms the disk can support.
 *
 * Absent, unreadable, and holding other bytes are three different facts. Conflating the first two
 * is how a directory that arrived in the path came to be reported as nothing standing there, so
 * the entry is read first without following a link, and the bytes are compared only when the path
 * yields bytes at all. Nothing is removed here.
 */
function explainFailedCreate(path: string, data: Uint8Array, reason: string, fs: WriteFs): CreateOutcome {
  if (fs.entry(path).kind === "absent") return { status: "not-created", path, reason };
  const now = fs.read(path);
  return { status: "written-and-left", path, reason, contents: contentsOf(now, data) };
}

/** The one observation a path supports about its bytes: the promised ones, others, or none. */
function contentsOf(found: Uint8Array | undefined, intended: Uint8Array): LeftContents {
  if (found === undefined) return "cannot-read";
  return equalBytes(found, intended) ? "holds-intended-bytes" : "holds-other-bytes";
}

/** Who is reporting the create, so the worker and the command line state the same facts. */
export type CreateVoice = { readonly actor: "this command" | "this worker" };

/** The create outcome where bytes reached the disk, which is the one needing a sentence. */
export type WrittenAndLeft = Extract<CreateOutcome, { status: "written-and-left" }>;

/**
 * What a create that put bytes on the disk and then failed says about them.
 *
 * Three rules hold these sentences to the disk. Each states only what was read from the path: no
 * answer says the file is the one this call opened, because the identity that would tell this
 * call's file from one that arrived later does not exist. Bytes that are not the ones this call
 * promised are reported as exactly that, never as an incomplete version of its own bytes. And
 * every sentence names the path and says what the person does next, because a refusal that only
 * names the problem sends them to work the fix out from the source.
 */
export function describeCreateWrite(path: string, created: WrittenAndLeft, voice: CreateVoice): string {
  const who = voice.actor;
  const remedy = `Remove ${path}, or create the team under another name, and run create again`;
  switch (created.contents) {
    case "holds-intended-bytes":
      return `${path} holds exactly the bytes ${who} was going to write, and the create failed (${created.reason}). ${who.charAt(0).toUpperCase()}${who.slice(1)} does not delete a file by name, so it is still there. ${remedy}`;
    case "holds-other-bytes":
      return `${path} holds bytes that are not the ones ${who} promised, and the create failed (${created.reason}). ${who.charAt(0).toUpperCase()}${who.slice(1)} wrote some bytes and then failed, and has not touched that file. ${remedy}`;
    case "cannot-read":
      return `${path} holds an entry ${who} could not read, and the create failed (${created.reason}). ${who.charAt(0).toUpperCase()}${who.slice(1)} has not touched it. ${remedy}`;
  }
}

/**
 * What a path reports about what a write has just put there.
 *
 * Two of these end a write and the rest do not, which is the only distinction the caller needs: the
 * bytes are where they were put, they are not, or the path cannot be asked. Where the write settled on
 * permission bits, the same look answers the bits question too, and a name carrying other bits or
 * refusing to say is no more a success than carrying other bytes: an answer that means "installed" or
 * "saved" means bytes and bits, or it means neither.
 */
export type ReadBack =
  | "holds-these-bytes"
  | "holds-other-bytes"
  | "holds-other-bits"
  | "bits-unknown"
  | "cannot-read";

/** The filesystem questions a read-back asks. */
export type PathProbe = {
  /** What stands at the path, the entry itself, with no link followed. */
  entry(path: string): FsEntry;
  /**
   * Both halves of one look at the file, from one descriptor: the bytes and the permission bits. This is
   * the question a read-back that has bits to attest asks, and it asks no other question about the file.
   * An adapter that read the bytes and could not learn the bits leaves `mode` off, and a read-back asked
   * to attest bits reads that as bits it cannot attest.
   */
  observeFile(path: string): FileObservation | undefined;
  /**
   * Bytes only, from a regular file opened without following a final-component symlink. Asked by a
   * read-back that has no bits to attest, which has no business pairing bits with anything.
   */
  readNoFollow(path: string): Uint8Array | undefined;
};

/**
 * Look at `path` after a write and say whether it holds `intended` and, where the write settled on
 * permission bits, whether the file it opened carries them.
 *
 * The entry is asked first without following a link. Then one question is asked of the file, and which
 * one depends on what the answer has to carry. Where bits must be attested, `observeFile` is the only
 * question asked, and both halves of the pair come off the descriptor that open took, because the name
 * can be pointed at another file at any moment and bytes from one file paired with bits from another
 * are a claim about nothing. Where no bits are to be attested, the byte question is all the answer needs
 * and all it asks. A match describes the opened file, not what the path necessarily holds afterwards.
 */
export function readBack(path: string, intended: Uint8Array, probe: PathProbe, expectedMode?: number): ReadBack {
  if (probe.entry(path).kind !== "file") return "cannot-read";
  if (expectedMode === undefined) {
    const found = probe.readNoFollow(path);
    if (found === undefined) return "cannot-read";
    return equalBytes(found, intended) ? "holds-these-bytes" : "holds-other-bytes";
  }
  // One look answers both halves, so what follows can only describe the file this call opened.
  const seen = probe.observeFile(path);
  if (seen === undefined) return "cannot-read";
  if (!equalBytes(seen.bytes, intended)) return "holds-other-bytes";
  // Bytes the caller expected under bits it did not expect are not a success. Reporting them as one is
  // how a person comes to read "installed" over a file whose privacy bits somebody else chose.
  if (seen.mode === undefined) return "bits-unknown";
  return seen.mode === expectedMode ? "holds-these-bytes" : "holds-other-bits";
}

/**
 * A read-back that asked only the byte question.
 *
 * A create asks this one: the exclusive open puts the file down at the mode this module chooses for a
 * new file, and what a person needs afterwards is whether the bytes they were promised are standing
 * there. Naming the two questions apart is what keeps a surface from reading a bits answer as a byte
 * answer, or the other way round.
 */
export type ByteReadBack = Exclude<ReadBack, "holds-other-bits" | "bits-unknown">;

/** Ask `path` the byte question and nothing else. See `ByteReadBack` for what that leaves out. */
export function readBackBytes(path: string, intended: Uint8Array, probe: PathProbe): ByteReadBack {
  // With no `expectedMode` the bits questions are never reached, so neither bits member can come back.
  return readBack(path, intended, probe) as ByteReadBack;
}

/**
 * What a create says when the name was created and only the read-back is left in doubt.
 *
 * The line never reads as a plain success: the name going in is a fact about the open, and this
 * sentence is about what the path gives back. As with a failed write, nothing is deleted and the
 * person is told the two ways out.
 */
export function describeCreateReadBack(path: string, back: Exclude<ReadBack, "holds-these-bytes">, voice: CreateVoice): string {
  const who = voice.actor;
  const Capital = who.charAt(0).toUpperCase() + who.slice(1);
  const remedy = `Remove ${path}, or create the team under another name, and run create again`;
  if (back === "cannot-read") {
    return `${path} was created and nothing readable stands at it now, so ${who} cannot say what is there. ${Capital} removes nothing. Remove ${path} if it is still there, or create the team under another name, and run create again`;
  }
  // The create set permission bits on the descriptor it opened, so a create that cannot show them back is
  // an attestation with a half missing, and it says which half.
  if (back === "bits-unknown") {
    return `${path} was created and holds the bytes ${who} wrote, and its permission bits did not come back with them, so ${who} cannot say what bits the file carries. ${Capital} does not delete a file by name, so it is still there. ${remedy}`;
  }
  if (back === "holds-other-bits") {
    return `${path} was created and holds the bytes ${who} wrote under permission bits that are not the ones ${who} set, so ${who} cannot say the file is as it meant to leave it. ${Capital} does not delete a file by name, so it is still there. ${remedy}`;
  }
  return `${path} was created and does not hold the bytes ${who} wrote. ${Capital} does not delete a file by name, so whatever stands at the path is still there. ${remedy}`;
}

/**
 * The one place that decides what "this call cannot tell" means about a path.
 *
 * Only the filesystem's own no-such-name answers say a name is free. Every other `lstat` refusal -
 * a parent nobody can open, an I/O error, a name too long - is this call being unable to look, and
 * reporting that as an empty path is how a directory that arrived in the path came to be described
 * to a person as nothing standing there. Callers ask `entry` for the kind instead of mapping
 * errors themselves, so the three places that once each read an `lstat` failure their own way now
 * get the same answer.
 */
export function entryKindOfLstatError(error: unknown): FsEntry["kind"] {
  return isAbsenceError(error) ? "absent" : "unreadable";
}

/** What a write says about a temp file it wrote to and then left on the disk. */
export function describeTempLeft(temp: string): string {
  return `This call's temp file was ${temp}; nothing was removed, so whatever stands at that name is still there. Remove it if it is in the way.`;
}

/**
 * What a write says when the temp name it wanted was already taken.
 *
 * The exclusive open refusing the name is the one failure that proves this call never wrote a byte to
 * it, so the sentence says that rather than calling the name this call's own. A person reading the two
 * does different things: one name is this run's residue, the other belongs to somebody who got there
 * first, and this module removes neither.
 */
export function describeTempTaken(temp: string): string {
  return `The temp name ${temp} was already taken and this call wrote nothing to it; nothing was removed, so whatever stands at that name is still there. Remove it only if you know whose file it is.`;
}

/**
 * A write that failed, keeping the temp name it left behind.
 *
 * The filesystem's own words come first, because they are the part a person acts on, and the temp
 * name follows so the residue is never silent. Nothing here deletes that name: the write is
 * temp-plus-rename, and a cleanup that resolves a name this call does not own is how a rival's file
 * gets deleted. Whether the name still holds this call's bytes is a question the caller answers with
 * `readBack`, which looks and describes rather than claims.
 *
 * One `try` covers the exclusive open and the rename, so the failure is sorted by what the filesystem
 * said before the sentence is chosen. A name already taken at the open was never this call's to write,
 * and calling it "this call's temp file" would send a person to remove a stranger's file as though it
 * were the residue of this attempt.
 */
export class WriteFailure extends Error {
  /** The file this call was replacing, which a rename that never landed left untouched. */
  readonly target: string;
  /** The name this call used for its temp file, which it did not remove. */
  readonly temp: string;

  constructor(temp: string, target: string, cause: unknown) {
    super(`${describeError(cause)}. ${isExistsError(cause) ? describeTempTaken(temp) : describeTempLeft(temp)}`, { cause });
    this.name = "WriteFailure";
    this.target = target;
    this.temp = temp;
  }
}

/**
 * Whether an error is the filesystem refusing because the name was already taken at the open.
 *
 * The one place that reads that answer, so a caller sorting a failure into a kind asks here rather
 * than matching the filesystem's words for itself. A refusal at open is the only failure that proves
 * this call never touched the name, which is why the create reports it alone as a refusal to create
 * and the backup reports it alone as "already exists".
 */
export function isExistsError(error: unknown): boolean {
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
