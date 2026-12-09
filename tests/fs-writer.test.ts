import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import { nodeWriteFs, observedBytes, preWriteState, writeObservedFile, WriteBlocked, WriteFailure, writeFileIfChanged, WriteModeUnknown, WriteStalePairing, type PreWriteState, type WriteFs } from "../src/worker/fs-writer.ts";
import { createFileIfAbsent, readBack, WriteForbidden, type PathProbe } from "../src/worker/fs-writer.ts";
import { installOwnedFile, ownedBytesWithHeader, readOwnership, type Ownership } from "../src/worker/mcp-copy.ts";

/**
 * The writer, at its own door.
 *
 * Every file this plugin installs reaches the writer through `installOwnedFile`, which asks the
 * pre-write question and hands the answer down. These tests stand where the writer is called directly,
 * because the rule that decides whether a file is replaced is the writer's own: an answer counts only
 * if `preWriteState` issued it for the very path being written. A caller that invents one finds the
 * writer asking its own question, and finding nothing safe, writing nothing.
 * One test stands on both sides of the line between those two layers, because where the writer's duty
 * ends and the installer's begins is itself a rule, and D75 records what each half guarantees.
 */

/** A stranger's file, and the bytes this plugin would have written over it. */
const SEALED = "somebody else's bytes, sealed against this plugin\n";
const WANTED = "the bytes this plugin would have written\n";

/** The real filesystem, with every byte-moving call noted, so "nothing was written" is a measurement. */
function recordingRealFs(): { fs: WriteFs; ops: string[] } {
  const ops: string[] = [];
  return {
    ops,
    fs: {
      ...nodeWriteFs,
      mkdir: (dir) => {
        ops.push(`mkdir ${dir}`);
        nodeWriteFs.mkdir(dir);
      },
      createExclusive: (path, bytes, mode) => {
        ops.push(`createExclusive ${path}`);
        nodeWriteFs.createExclusive(path, bytes, mode);
      },
      rename: (from, to) => {
        ops.push(`rename ${from} -> ${to}`);
        nodeWriteFs.rename(from, to);
      },
      chmod: (path, mode) => {
        ops.push(`chmod ${path}`);
        nodeWriteFs.chmod(path, mode);
      },
      remove: (path) => {
        ops.push(`remove ${path}`);
        nodeWriteFs.remove(path);
      },
      symlink: (target, path) => {
        ops.push(`symlink ${path}`);
        nodeWriteFs.symlink(target, path);
      },
    },
  };
}

/**
 * A real filesystem whose answer for `path` carries bytes and no bits.
 *
 * The name is turned into a link at `wide` between the byte question and the bits question, which is
 * the one way a real disk makes those bits unreachable without following them. The caller restores
 * the name once the answer is in hand, so every bits question counted after that belongs to the run
 * itself: a write that asks the path what bits to apply is answering from the moment it is writing,
 * not from the record it was given, and a record that answered nothing then becomes whatever a rival
 * left standing there.
 */
function silentBitsFs(path: string, wide: string): { fs: WriteFs; bitsAsked: string[]; ops: string[]; flipped: () => boolean } {
  const inner = recordingRealFs();
  const bitsAsked: string[] = [];
  let turned = false;
  return {
    ops: inner.ops,
    bitsAsked,
    flipped: () => turned,
    fs: {
      ...inner.fs,
      read: (at) => {
        const bytes = nodeWriteFs.read(at);
        if (at === path && !turned) {
          turned = true;
          unlinkSync(path);
          symlinkSync(wide, path);
        }
        return bytes;
      },
      mode: (at) => {
        bitsAsked.push(at);
        return nodeWriteFs.mode(at);
      },
    },
  };
}

/** The bytes as their owner can measure them, which needs the file open to read. */
function digestWhileReadable(path: string, mode: number): string {
  chmodSync(path, 0o600);
  const hash = createHash("sha256").update(readFileSync(path)).digest("hex");
  chmodSync(path, mode);
  return hash;
}

test("a fabricated absence is no answer: it cannot replace a foreign file the plugin cannot read", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "sealed", "work.mjs");
  // A file this plugin may replace and cannot read, which is the pair of facts the ownership question
  // exists to settle. The fabricated state claims the writer already asked and found nothing there.
  tree.write(join("sealed", "work.mjs"), SEALED, 0o000);
  const before = digestWhileReadable(path, 0o000);
  const { fs, ops } = recordingRealFs();
  try {
    assert.throws(
      () => writeFileIfChanged(path, WANTED, fs, undefined, { kind: "absent" } as PreWriteState),
      (error: unknown) =>
        error instanceof WriteBlocked && error.target === path && error.causeText === "the file gave no bytes",
      "the writer asked its own question, was given no bytes, and stopped there",
    );
    assert.deepEqual(ops, [], `no folder made, no temp file, no rename, no chmod: ${JSON.stringify(ops)}`);
    assert.equal(digestWhileReadable(path, 0o000), before, "the bytes the plugin could not read are the bytes still there");
    chmodSync(path, 0o600);
    assert.equal(readFileSync(path, "utf8"), SEALED, "and not the bytes the caller wished were there");
  } finally {
    chmodSync(path, 0o600);
    tree.remove();
  }
});

test("a fabricated read is no evidence either: it cannot make a changed file look unchanged", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "work.mjs");
  tree.write("work.mjs", SEALED);
  const { fs, ops } = recordingRealFs();
  try {
    // The claim is bytes in hand, which is all a caller can now assert: the type has no place left to
    // put bytes, so a value with this shape cannot carry an answer, only imitate one. A writer that
    // believed it would answer "the file already holds these bytes" and leave the stranger's bytes
    // standing, so the file itself is what settles this: the writer reads it, and finds other bytes.
    const outcome = writeFileIfChanged(path, WANTED, fs, undefined, { kind: "read", path } as PreWriteState);
    assert.equal(outcome.wrote, true, "the writer read the file for itself and found other bytes there");
    assert.equal(readFileSync(path, "utf8"), WANTED, "and the file now holds what the caller asked for");
    assert.equal(ops.filter((op) => op.startsWith("createExclusive")).length, 1, "the bytes went to one temp file");
    assert.equal(ops.filter((op) => op.startsWith("rename")).length, 1, "and arrived by rename");
  } finally {
    tree.remove();
  }
});

test("an issued state is the writer's answer, and a copy of that state is not", () => {
  const tree = tempTree("agent-profiles-writer-");
  const { fs } = recordingRealFs();
  try {
    // A sealed file's answer is `blocked`. Handed back as the object `preWriteState` issued, it stops
    // the write; written out and read back in, the same content stops nothing, because the writer's
    // own question is what the guarantee rests on.
    for (const name of ["sealed-a.mjs", "sealed-b.mjs"]) {
      const path = join(tree.dir, name);
      tree.write(name, SEALED, 0o000);
      const before = digestWhileReadable(path, 0o000);
      const issued = preWriteState(path, fs);
      assert.equal(issued.kind, "blocked", `the sealed file answers blocked: ${JSON.stringify(issued)}`);
      assert.throws(() => writeFileIfChanged(path, WANTED, fs, undefined, issued), WriteBlocked, "the issued answer is honoured");
      assert.equal(digestWhileReadable(path, 0o000), before, "and the sealed file is the file that stays");
      // The file opens to the plugin, so the writer's own question now answers differently. A copy of
      // the old answer must not be allowed to keep a write stopped on a question nobody re-asked.
      chmodSync(path, 0o600);
      const copies: Array<[string, PreWriteState]> = [
        ["spread", { ...issued } as PreWriteState],
        ["json round trip", JSON.parse(JSON.stringify(issued)) as PreWriteState],
      ];
      for (const [which, copy] of copies) {
        const bytes = `${WANTED}${which}\n`;
        assert.equal(copy.kind, "blocked", `the ${which} carries the same content`);
        const outcome = writeFileIfChanged(path, bytes, fs, undefined, copy);
        assert.equal(outcome.wrote, true, `the ${which} is a shape, so the writer asked again and found readable bytes`);
        assert.equal(readFileSync(path, "utf8"), bytes, `and the ${which} did not keep the file sealed shut`);
      }
    }
  } finally {
    tree.remove();
  }
});

test("an issued state still decides the byte-equal no-op, without a second read", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "work.mjs");
  tree.write("work.mjs", WANTED);
  const seen: string[] = [];
  const inner = recordingRealFs();
  const fs: WriteFs = {
    ...inner.fs,
    read: (at) => {
      seen.push(at);
      return inner.fs.read(at);
    },
  };
  try {
    const issued = preWriteState(path, fs);
    assert.equal(issued.kind, "read", "the file holds the wanted bytes, so the answer is bytes in hand");
    // An independent writer changes the file behind the plugin's back. D75 keeps this window as an
    // accepted limit: the run acts on the one answer it observed, which is why the answer is worth
    // passing down at all.
    tree.write("work.mjs", "bytes another process put here\n");
    const outcome = writeFileIfChanged(path, WANTED, fs, undefined, issued);
    assert.equal(outcome.wrote, false, "the issued answer said the bytes already matched, so nothing was written");
    assert.equal(outcome.reason, "the file already holds these bytes", "and says so in the writer's own words");
    assert.deepEqual(seen, [path], `the writer trusted the answer it issued, not a second reading: ${JSON.stringify(seen)}`);
  } finally {
    tree.remove();
  }
});

test("an answer about one path is not spent at another", () => {
  const tree = tempTree("agent-profiles-writer-");
  const known = join(tree.dir, "known.mjs");
  const sealed = join(tree.dir, "sealed.mjs");
  tree.write("known.mjs", WANTED);
  tree.write("sealed.mjs", SEALED, 0o000);
  const { fs, ops } = recordingRealFs();
  try {
    const issued = preWriteState(known, fs);
    assert.equal(issued.kind, "read", "the first path answers bytes in hand");
    const before = digestWhileReadable(sealed, 0o000);
    assert.throws(
      () => writeFileIfChanged(sealed, WANTED, fs, undefined, issued),
      WriteBlocked,
      "the second path was never answered for, so the writer asks and is itself blocked",
    );
    assert.deepEqual(ops, [], `nothing was made and nothing renamed: ${JSON.stringify(ops)}`);
    assert.equal(digestWhileReadable(sealed, 0o000), before, "the sealed file is the file that stays");
  } finally {
    chmodSync(sealed, 0o600);
    tree.remove();
  }
});

test("the writer's own three endings still work: create, replace, and do nothing", () => {
  const tree = tempTree("agent-profiles-writer-");
  const { fs, ops } = recordingRealFs();
  try {
    const fresh = join(tree.dir, "out", "fresh.mjs");
    const created = writeFileIfChanged(fresh, WANTED, fs, 0o600);
    assert.equal(created.wrote, true, "proven absence creates, folder included");
    assert.equal(readFileSync(fresh, "utf8"), WANTED);
    assert.equal(nodeWriteFs.mode(fresh), 0o600, "and it carries the mode the caller asked for");

    const replaced = writeFileIfChanged(fresh, `${WANTED}A line the owner needs.\n`, fs, 0o600);
    assert.equal(replaced.wrote, true, "different bytes are a replacement");
    assert.match(readFileSync(fresh, "utf8"), /A line the owner needs/, "and the file holds the newer text");

    const before = ops.length;
    const again = writeFileIfChanged(fresh, `${WANTED}A line the owner needs.\n`, fs, 0o600);
    assert.equal(again.wrote, false, "identical bytes are no work at all");
    assert.deepEqual(
      ops.slice(before).filter((op) => !op.startsWith("mkdir")),
      [],
      `the no-op wrote no bytes anywhere, folder call aside: ${JSON.stringify(ops.slice(before))}`,
    );
  } finally {
    tree.remove();
  }
});

test("an issued answer's bytes belong to the writer, and scribbling on them changes nothing", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "work.mjs");
  const OLD = "the bytes standing on disk\n";
  // The same width as OLD, so rewriting one into the other with `.set` is a substitution and not a
  // resize, which is what the review's probe did.
  const NEW = "the bytes the caller wants\n";
  assert.equal(NEW.length, OLD.length, "the two texts stand the same width on purpose");
  tree.write("work.mjs", OLD);
  // One array behind every read, the way a cache would serve them, so anything that can see that
  // array can edit what a reader believes it read. The writer keeps its own copy from the first answer.
  const shared = new TextEncoder().encode(OLD);
  const inner = recordingRealFs();
  const fs: WriteFs = { ...inner.fs, read: (at) => (at === path ? shared : inner.fs.read(at)) };
  try {
    const issued = preWriteState(path, fs);
    assert.equal(issued.kind, "read", "the file answered, so the answer is bytes in hand");
    assert.equal("bytes" in issued, false, "and the handle the caller holds carries none of them");
    assert.ok(Object.isFrozen(issued), "the handle itself cannot be edited either");

    const first = observedBytes(issued);
    const second = observedBytes(issued);
    assert.ok(first !== undefined && second !== undefined, "an issued read answer has bytes to hand out");
    assert.notEqual(first, second, "each call mints a fresh copy, so no two holders share one array");
    assert.deepEqual(Array.from(first ?? []), Array.from(new TextEncoder().encode(OLD)), "and the copy is what the writer read");

    // The attack the review ran, in every shape a caller can reach: rewrite the bytes behind a
    // genuinely issued answer with `.set` and with indexed assignment, rewrite the copies it hands
    // out, rewrite the array the filesystem is serving, and hand the same answer back. The wanted
    // bytes are the rewritten ones, so a writer comparing against anything but its own snapshot
    // answers that the file already holds them.
    const forged = new TextEncoder().encode(NEW);
    const handle = issued as unknown as { bytes?: Uint8Array };
    handle.bytes?.set(forged);
    if (handle.bytes !== undefined) handle.bytes[0] = forged[0] ?? 0;
    if (first !== undefined) first.set(forged);
    if (second !== undefined) second[0] = forged[0] ?? 0;
    shared.set(forged);

    const outcome = writeFileIfChanged(path, NEW, fs, undefined, issued);
    assert.equal(outcome.wrote, true, "the writer compared against the bytes it read, which were the old ones");
    assert.notEqual(outcome.reason, "the file already holds these bytes", "a file the writer never saw is not reported as current");
    assert.equal(readFileSync(path, "utf8"), NEW, "and the wanted bytes are the bytes on disk");
    assert.equal(inner.ops.filter((op) => op.startsWith("createExclusive")).length, 1, "the bytes went to one temp file");
    assert.equal(inner.ops.filter((op) => op.startsWith("rename")).length, 1, "and arrived by rename");
    assert.equal(observedBytes(issued), undefined, "and once this run has decided on the answer it is retired, so it hands no bytes to a later judgement");
  } finally {
    tree.remove();
  }
});

const OWNERSHIP: Ownership = { plugin: "agent-profiles", pluginName: "Agent Profiles", version: "0.1.0" };

test("a readable foreign file is the writer's to replace and the installer's to refuse", () => {
  const tree = tempTree("agent-profiles-writer-");
  const FOREIGN = "another vendor's server, with no agent-profiles header in it\n";
  const wanted = ownedBytesWithHeader("export function main() {\n  return 1;\n}\n", OWNERSHIP);
  const direct = join(tree.dir, "direct", "mcp-server.mjs");
  const installed = join(tree.dir, "installed", "mcp-server.mjs");
  tree.write(join("direct", "mcp-server.mjs"), FOREIGN);
  tree.write(join("installed", "mcp-server.mjs"), FOREIGN);
  try {
    // The writer's half. It looked at the file, the file answered with bytes, and the writer has no
    // policy about whose bytes they are: a file it can read is the caller's to replace.
    const written = writeFileIfChanged(direct, wanted, nodeWriteFs);
    assert.equal(written.wrote, true, "the writer replaced a readable file whose owner it never asked about");
    assert.deepEqual(Array.from(nodeWriteFs.read(direct) ?? []), Array.from(wanted), "and the path now holds the plugin's bytes");

    // The installer's half, over the same bytes. The header is asked before anything is written, and a
    // stranger's file is left exactly where it stood. That the two answers differ is the boundary D75
    // records, and neither half can be traded for the other: the writer cannot tell whose file this is,
    // and the installer cannot be reached by a caller who only wants bytes at a path.
    const refused = installOwnedFile({ path: installed, wanted, ownership: OWNERSHIP, fs: nodeWriteFs, readHeader: readOwnership });
    assert.equal(refused.status, "refused", "the layer that asks whose file it is says no to the same bytes");
    assert.match(refused.reason ?? "", /carries no agent-profiles ownership header/, "and it names the ownership conflict as the cause");
    assert.equal(readFileSync(installed, "utf8"), FOREIGN, "so the stranger's file stands exactly as it was");
  } finally {
    tree.remove();
  }
});

test("a handle settles one decision, and the call after it asks again", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "work.mjs");
  const OLD = "the bytes standing on disk first\n";
  const NEW = "the bytes the first call wrote\n";
  tree.write("work.mjs", OLD);
  const inner = recordingRealFs();
  let reads = 0;
  const fs: WriteFs = { ...inner.fs, read: (at) => { reads += 1; return inner.fs.read(at); } };
  try {
    const issued = preWriteState(path, fs);
    assert.equal(reads, 1, "asking the question costs one read");

    const first = writeFileIfChanged(path, NEW, fs, undefined, issued);
    assert.equal(first.wrote, true, "the first call acts on the answer it was given");
    assert.equal(reads, 1, "and rests on that answer instead of reading the file a second time");
    assert.equal(readFileSync(path, "utf8"), NEW, "so the new bytes are on disk");

    // The reviewer's sequence: one handle, two calls. The snapshot behind it still says OLD, so a
    // writer that honoured a spent handle would answer that the file already holds those bytes while
    // it holds NEW, and would keep answering that however often it was asked.
    const second = writeFileIfChanged(path, OLD, fs, undefined, issued);
    assert.equal(second.wrote, true, "the answer that justified the first write is stale, so the writer asked again");
    assert.notEqual(second.reason, "the file already holds these bytes", "and the file did not hold them");
    assert.ok(reads >= 2, `the spent handle bought a fresh observation, reads=${String(reads)}`);
    assert.equal(readFileSync(path, "utf8"), OLD, "and the older bytes are the bytes on disk now");

    // The run is not left owing either: the newest bytes are not on disk, and a writer still leaning
    // on its first snapshot would call putting them there unnecessary.
    const third = writeFileIfChanged(path, NEW, fs, undefined, issued);
    assert.equal(third.wrote, true, "an answer nobody may lean on twice never reports a stale file as current");
    assert.equal(readFileSync(path, "utf8"), NEW, "and the wanted bytes are there in the end");
  } finally {
    tree.remove();
  }
});

test("an answer from one adapter is no answer for the adapter a write goes through", () => {
  const tree = tempTree("agent-profiles-writer-");
  const DISK = "what the real file holds\n";
  const MIRROR = "what the mirror says is there\n";
  // A second adapter with its own view of one name: it answers MIRROR where the disk answers DISK.
  const mirrorBytes = new TextEncoder().encode(MIRROR);
  const viewOf = (at: string, bytes: Uint8Array): WriteFs => ({
    ...nodeWriteFs,
    read: (path) => (path === at ? new Uint8Array(bytes) : nodeWriteFs.read(path)),
  });
  try {
    const path = join(tree.dir, "work.mjs");
    tree.write("work.mjs", DISK);
    const fromMirror = preWriteState(path, viewOf(path, mirrorBytes));
    assert.equal(fromMirror.kind, "read", "the mirror says bytes stand at the name");
    const toDisk = writeFileIfChanged(path, MIRROR, nodeWriteFs, undefined, fromMirror);
    assert.equal(toDisk.wrote, true, "the real file was never observed, so the writer observed it");
    assert.notEqual(toDisk.reason, "the file already holds these bytes", "another adapter's bytes are not this file's bytes");
    assert.equal(readFileSync(path, "utf8"), MIRROR, "and the write happened because the disk held something else");

    // The other direction settles a different way: asked through the mirror, the answer is that its
    // bytes already stand there, so the real file is left alone. A writer that took the disk's answer
    // for the mirror's question would have renamed straight over it.
    const quiet = join(tree.dir, "quiet.mjs");
    tree.write("quiet.mjs", DISK);
    const fromDisk = preWriteState(quiet, nodeWriteFs);
    assert.equal(fromDisk.kind, "read", "the disk says bytes stand at that name");
    const toMirror = writeFileIfChanged(quiet, MIRROR, viewOf(quiet, mirrorBytes), undefined, fromDisk);
    assert.equal(toMirror.wrote, false, "asked of the mirror, the wanted bytes are already what it reports");
    assert.equal(readFileSync(quiet, "utf8"), DISK, "and nothing reached the real file, which the mirror does not write");
  } finally {
    tree.remove();
  }
});

/**
 * The pairing refusal, with the two things that make it a refusal rather than a read that failed: it
 * names the path it left alone and says which way the answer stopped being current, and it never blames
 * a read, because the refusal happens before anything was read, written or made.
 */
function expectStale(thunk: () => unknown, path: string, cause: string): void {
  assert.throws(
    thunk,
    (error: unknown) => {
      assert.ok(error instanceof WriteStalePairing, `a refused pairing is its own outcome, not ${String(error)}`);
      assert.equal(error.target, path, "it names the path this call left as it found it");
      assert.equal(error.causeText, cause, "and says which way the answer stopped being current");
      assert.doesNotMatch(error.message, /read back|could not be read|cannot confirm|unverified/i, "a pairing refusal never blames a read, because no read was attempted");
      return true;
    },
  );
}

test("a policy write refuses an answer an earlier write already settled, before it touches the filesystem", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "work.mjs");
  tree.write("work.mjs", "the bytes the plugin owns\n");
  const { fs, ops } = recordingRealFs();
  try {
    const issued = preWriteState(path, fs);
    const first = writeObservedFile({ path, bytes: "the bytes the plugin wants now\n", fs, observed: issued });
    assert.equal(first.wrote, true, "the current answer carries the first write");
    assert.equal(first.reobserved, false, "and the outcome says the decision came from that answer");

    const mark = ops.length;
    expectStale(() => writeObservedFile({ path, bytes: "the bytes a second call wants\n", fs, observed: issued }), path, "an earlier write already settled that answer");
    assert.deepEqual(ops.slice(mark), [], "the refusal made no folder, no temp file and no rename");
    assert.equal(readFileSync(path, "utf8"), "the bytes the plugin wants now\n", "and the file is what the first write left behind");
  } finally {
    tree.remove();
  }
});

test("a policy write refuses an answer from another path, another adapter, or nobody, before it touches the filesystem", () => {
  const tree = tempTree("agent-profiles-writer-");
  const ours = join(tree.dir, "ours.mjs");
  const other = join(tree.dir, "other.mjs");
  tree.write("ours.mjs", "what the plugin's file holds\n");
  tree.write("other.mjs", "what a second file holds\n");
  const { fs, ops } = recordingRealFs();
  try {
    const forOurs = preWriteState(ours, fs);
    const markPath = ops.length;
    expectStale(() => writeObservedFile({ path: other, bytes: "wanted there\n", fs, observed: forOurs }), other, "that answer was asked at a different path");
    assert.deepEqual(ops.slice(markPath), [], "the refusal at the second path touched nothing");
    assert.equal(readFileSync(other, "utf8"), "what a second file holds\n", "and its bytes are untouched");

    // A second adapter's view of one name answers a different question, so its answer is refused too.
    const mirror: WriteFs = { ...fs, read: (at) => (at === ours ? new TextEncoder().encode("what the mirror says\n") : fs.read(at)) };
    const fromMirror = preWriteState(ours, mirror);
    assert.equal(fromMirror.kind, "read", "the mirror says bytes stand at the name");
    const markAdapter = ops.length;
    expectStale(() => writeObservedFile({ path: ours, bytes: "wanted here\n", fs, observed: fromMirror }), ours, "that answer was asked of a different filesystem");
    assert.deepEqual(ops.slice(markAdapter), [], "and this refusal touched nothing either");

    // A value that was never issued is not an answer at all, and the policy door says so rather than
    // quietly asking its own question, which is what the writer's own door does with it.
    const markForgery = ops.length;
    expectStale(() => writeObservedFile({ path: ours, bytes: "wanted here\n", fs, observed: { kind: "read", path: ours } as unknown as PreWriteState }), ours, "this module never issued that answer");
    assert.deepEqual(ops.slice(markForgery), [], "nothing was written on a made-up answer");
    assert.equal(readFileSync(ours, "utf8"), "what the plugin's file holds\n", "and the owned file is as it was");
  } finally {
    tree.remove();
  }
});

test("a policy write that keeps its answer decides from it, asks nothing more, and says which look it used", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "work.mjs");
  tree.write("work.mjs", "the bytes on disk\n");
  const inner = recordingRealFs();
  let reads = 0;
  const fs: WriteFs = { ...inner.fs, read: (at) => { reads += 1; return inner.fs.read(at); } };
  try {
    const issued = preWriteState(path, fs);
    assert.equal(reads, 1, "the question itself costs one read");
    const wrote = writeObservedFile({ path, bytes: "the bytes wanted now\n", fs, observed: issued });
    assert.equal(wrote.wrote, true, "the current answer carries the write");
    assert.equal(wrote.reobserved, false, "and the outcome says so, rather than leaving the caller to guess");
    assert.equal(reads, 1, "the write asked the filesystem nothing beyond the answer it was handed");

    // The no-op says the file already holds these bytes, and the field says whose look that claim is.
    const stillCurrent = preWriteState(path, fs);
    const mark = inner.ops.length;
    const noop = writeObservedFile({ path, bytes: "the bytes wanted now\n", fs, observed: stillCurrent });
    assert.equal(noop.wrote, false, "identical bytes are no work");
    assert.equal(noop.reason, "the file already holds these bytes", "in the writer's accepted words");
    assert.equal(noop.reobserved, false, "and the claim is about the answer it was handed");
    assert.deepEqual(inner.ops.slice(mark), [], "a no-op makes nothing at all, the parent folder included");

    // A caller with no answer of its own gets its own look, and the outcome says that too.
    const fresh = writeFileIfChanged(path, "the bytes wanted now\n", fs);
    assert.equal(fresh.wrote, false, "still identical, still nothing to do");
    assert.equal(fresh.reobserved, true, "and this time the claim rests on the writer's own look at the path");
  } finally {
    tree.remove();
  }
});

test("a write that fails partway spends its answer, and the next call asks the question again", () => {
  for (const where of ["createExclusive", "rename"] as const) {
    const tree = tempTree("agent-profiles-writer-");
    const path = join(tree.dir, "work.mjs");
    tree.write("work.mjs", "what the file holds\n");
    const inner = recordingRealFs();
    const wanted = `wanted after ${where}\n`;
    // The failure is one-shot: the attempt under test breaks, and the call made after it is an
    // ordinary write, so what is under test is the answer's state and not a permanently broken disk.
    let armed = true;
    const breakOnce = <A extends unknown[]>(why: string, then: (...args: A) => void) => (...args: A): void => {
      if (!armed) {
        then(...args);
        return;
      }
      armed = false;
      throw new Error(why);
    };
    const fs: WriteFs = {
      ...inner.fs,
      createExclusive: where === "createExclusive" ? breakOnce("the folder refused the temp file", inner.fs.createExclusive) : inner.fs.createExclusive,
      rename: where === "rename" ? breakOnce("the rename did not land", inner.fs.rename) : inner.fs.rename,
    };
    try {
      const issued = preWriteState(path, fs);
      assert.throws(
        () => writeObservedFile({ path, bytes: wanted, fs, observed: issued }),
        (error: unknown) => error instanceof WriteFailure,
        `the failure at ${where} is still reported as a failed write`,
      );
      // The answer was the one this decision acted on, so a second decision may not lean on a look
      // taken before the attempt, whether or not the attempt reached the disk.
      expectStale(() => writeObservedFile({ path, bytes: "wanted twice\n", fs, observed: issued }), path, "an earlier write already settled that answer");
      const second = writeFileIfChanged(path, wanted, fs, undefined, issued);
      assert.equal(second.wrote, true, `the call after a ${where} failure asked again and wrote`);
      assert.equal(second.reobserved, true, "and it says it looked for itself");
      assert.equal(readFileSync(path, "utf8"), wanted, "so the wanted bytes are the ones on disk");
    } finally {
      tree.remove();
    }
  }
});

test("a blocked answer is spent as well: when the block clears, the same answer buys a fresh look", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "sealed.mjs");
  tree.write("sealed.mjs", SEALED, 0o000);
  const { fs, ops } = recordingRealFs();
  try {
    const issued = preWriteState(path, fs);
    assert.equal(issued.kind, "blocked", "nobody may read the file, so the answer is blocked");
    assert.throws(
      () => writeObservedFile({ path, bytes: "wanted while sealed\n", fs, observed: issued }),
      (error: unknown) => error instanceof WriteBlocked && error.causeText === "the file gave no bytes",
      "the policy door stops on a blocked answer too",
    );
    assert.deepEqual(ops, [], "and it stops before the folder, the temp file and the rename, so the record is empty");
    chmodSync(path, 0o600);
    const retry = writeFileIfChanged(path, "wanted once readable\n", fs, undefined, issued);
    assert.equal(retry.wrote, true, "a settled blocked answer cannot keep the path blocked for later calls");
    assert.equal(retry.reobserved, true, "and the retry rests on a look the writer took itself");
    assert.equal(readFileSync(path, "utf8"), "wanted once readable\n", "so the wanted bytes are on disk");
  } finally {
    chmodSync(path, 0o600);
    tree.remove();
  }
});

test("a settled answer hands no bytes to a new ownership judgement, and a live one still does", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "work.mjs");
  const HELD = "the bytes the file holds\n";
  tree.write("work.mjs", HELD);
  const { fs } = recordingRealFs();
  try {
    const live = preWriteState(path, fs);
    assert.deepEqual(Array.from(observedBytes(live) ?? []), Array.from(new TextEncoder().encode(HELD)), "a live answer supplies its bytes, which is how a header gets judged");
    const wrote = writeObservedFile({ path, bytes: "the bytes that judgement bought\n", fs, observed: live });
    assert.equal(wrote.wrote, true, "and the write it bought landed");
    assert.equal(observedBytes(live), undefined, "once settled, the same answer is not evidence for a second judgement");
    assert.equal(observedBytes({ kind: "read", path } as unknown as PreWriteState), undefined, "and a value that was never issued never was");
  } finally {
    tree.remove();
  }
});

test("every answer that says bytes are in hand carries them, so the no-bytes branch stays a tripwire", () => {
  const tree = tempTree("agent-profiles-writer-");
  const { fs } = recordingRealFs();
  const cases: readonly [string, string][] = [["empty-file", ""], ["one-byte", "x"], ["whole-file", "the bytes an owned file carries\n"]];
  try {
    for (const [name, content] of cases) {
      tree.write(`${name}.mjs`, content);
      const state = preWriteState(join(tree.dir, `${name}.mjs`), fs);
      assert.equal(state.kind, "read", `${name}: the file is readable, so the answer is bytes in hand`);
      const bytes = observedBytes(state);
      assert.ok(bytes !== undefined, `${name}: an answer that says bytes are in hand has them`);
      assert.equal(new TextDecoder().decode(bytes), content, `${name}: and they are the file's own bytes, no bytes included`);
    }
  } finally {
    tree.remove();
  }
});

/**
 * The permission bits, at the writer's own door.
 *
 * A write leaves two things at a path: the bytes it was handed and the bits it decided to leave. Both
 * come out of the one answer the record holds, because a bits question asked of the *name* follows a
 * final-component link, and a rival that can write the directory can point the name at a world-readable
 * file between the answer and the write. The guarantee is that the bits applied came from the same look
 * the rest of the decision came from, and that the bits left on disk are ones the read-back can attest on
 * the file that was actually written.
 */

test("a name pointed at a 0o666 file at the moment of the write leaves the bits the record knew", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "work.mjs");
  const wide = join(tree.dir, "world-readable.txt");
  tree.write("work.mjs", "the bytes as their owner keeps them\n", 0o600);
  tree.write("world-readable.txt", "a file anybody on this machine may read\n", 0o666);
  const { fs, ops } = recordingRealFs();
  try {
    const issued = preWriteState(path, fs);
    assert.equal(issued.kind, "read", "the answer is bytes in hand, taken while the name was still a file");
    // The rival acts after the answer was paid for: the name is turned into a link at the wide file.
    // A mode read at write time would be the wide file's, and the rename would leave a private
    // document world-readable while the answer said `installed`.
    unlinkSync(path);
    symlinkSync(wide, path);
    const mark = ops.length;
    const outcome = writeObservedFile({ path, bytes: WANTED, fs, observed: issued });
    assert.equal(outcome.wrote, true, "the answer this run holds is the current one, so the write goes ahead");
    assert.equal(outcome.mode, 0o600, "the bits applied are the ones the record brought, not the ones down the link");
    assert.equal(nodeWriteFs.mode(path), 0o600, "and the file standing at the name really carries them");
    assert.equal(readFileSync(wide, "utf8"), "a file anybody on this machine may read\n", "the file the link pointed at is untouched");
    assert.equal(nodeWriteFs.mode(wide), 0o666, "and nobody widened its bits either");
    assert.deepEqual(ops.slice(mark).filter((op) => op.startsWith("chmod")), [], "no permission was ever set by pathname");
  } finally {
    tree.remove();
  }
});
test("a name turned into a link between the entry question and the bits question is refused, not answered from the link", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "work.mjs");
  const wide = join(tree.dir, "world-readable.txt");
  tree.write("work.mjs", "the bytes as their owner keeps them\n", 0o600);
  tree.write("world-readable.txt", "a file anybody on this machine may read\n", 0o666);
  const inner = recordingRealFs();
  let turned = false;
  // The rival writes the directory between the two looks that make up one answer: the entry said a file,
  // and by the time the bits are asked the name is a link at a world-readable file. A bits question
  // answered of the *name* would return the link's own permission bits, which on this system are 0o777,
  // and the run would install a private file at them and call that `installed`.
  const fs: WriteFs = {
    ...inner.fs,
    read: (at) => {
      const bytes = nodeWriteFs.read(at);
      if (at === path && !turned) {
        turned = true;
        unlinkSync(path);
        symlinkSync(wide, path);
      }
      return bytes;
    },
  };
  try {
    assert.throws(
      () => writeFileIfChanged(path, WANTED, fs),
      (error: unknown) => error instanceof WriteModeUnknown,
      "the run said the bits could not be learned rather than learning them down somebody else's link",
    );
    assert.ok(turned, "the name was never turned into a link, so this test measured an ordinary write");
    assert.deepEqual(inner.ops, [], "no folder, no temp file and no rename: the refusal happened before any of them");
    assert.ok(lstatSync(path).isSymbolicLink(), "the rival's link still stands at the name");
    assert.equal(nodeWriteFs.mode(wide), 0o666, "and the world-readable file was not widened further, nor used for anything");
  } finally {
    tree.remove();
  }
});

test("a file widened between the answer and the write is left at the bits the answer knew", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "work.mjs");
  tree.write("work.mjs", "the bytes as their owner keeps them\n", 0o600);
  const { fs, ops } = recordingRealFs();
  try {
    const issued = preWriteState(path, fs);
    // No link involved: the rival simply widens the file itself after the answer was paid for. A write
    // that resolved the bits by looking at the path now would take the widened ones, and the read-back
    // would agree with them, because the file it opened really does carry them.
    chmodSync(path, 0o666);
    const mark = ops.length;
    const outcome = writeObservedFile({ path, bytes: WANTED, fs, observed: issued });
    assert.equal(outcome.wrote, true, "the answer is current, so the write goes ahead");
    assert.equal(outcome.mode, 0o600, "the bits decided are the ones this run brought with it, not the rival's");
    assert.equal(nodeWriteFs.mode(path), 0o600, "and that is what the renamed file actually carries");
    assert.equal(readFileSync(path, "utf8"), WANTED, "the bytes are the ones this run was asked to leave");
    assert.deepEqual(ops.slice(mark).filter((op) => op.startsWith("chmod")), [], "no permission was set by pathname");
  } finally {
    tree.remove();
  }
});

test("a name that is a link when its bits would be learned is refused before anything is made", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "work.mjs");
  const held = join(tree.dir, "elsewhere.mjs");
  tree.write("elsewhere.mjs", "the bytes the link leads to\n", 0o600);
  symlinkSync(held, join(tree.dir, "work.mjs"));
  const { fs, ops } = recordingRealFs();
  try {
    assert.throws(
      () => writeFileIfChanged(path, WANTED, fs),
      (error: unknown) =>
        error instanceof WriteModeUnknown &&
        /link/.test(error.causeText) &&
        !/read back|could not be read|cannot confirm|unverified/.test(error.message),
      "the run says the bits could not be learned without following the link, and never a read that failed",
    );
    assert.deepEqual(ops, [], "nothing was made: no folder, no temp file, no rename, not even a question of its own");
    assert.ok(lstatSync(path).isSymbolicLink(), "the owner's own link stands exactly where it stood");
    assert.equal(readFileSync(held, "utf8"), "the bytes the link leads to\n", "and the file under it is untouched");
  } finally {
    tree.remove();
  }
});

test("rewriting an executable file preserves its observed mode", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "work.mjs");
  tree.write("work.mjs", "old bytes\n", 0o755);
  try {
    const outcome = writeFileIfChanged(path, WANTED, nodeWriteFs);
    assert.equal(outcome.wrote, true);
    assert.equal(outcome.mode, 0o755);
    assert.equal(nodeWriteFs.mode(path), 0o755);
    assert.equal(readFileSync(path, "utf8"), WANTED);
  } finally {
    tree.remove();
  }
});

test("a caller-chosen mode needs no bits question at write time, and the answer says so", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "team-cli.mjs");
  tree.write("team-cli.mjs", "#!/usr/bin/env node\n// the old build\n", 0o600);
  const inner = recordingRealFs();
  const bitsAsked: string[] = [];
  const fs: WriteFs = { ...inner.fs, mode: (at) => { bitsAsked.push(at); return nodeWriteFs.mode(at); } };
  try {
    const issued = preWriteState(path, fs);
    bitsAsked.length = 0;
    const outcome = writeObservedFile({ path, bytes: "#!/usr/bin/env node\n// the new build\n", fs, desiredMode: 0o755, observed: issued });
    assert.equal(outcome.wrote, true, "the file was replaced");
    assert.equal(outcome.reobserved, false, "the whole decision, bits included, came from the answer it was handed");
    assert.deepEqual(bitsAsked, [], `no bits question was asked of the path once the answer was in hand: ${JSON.stringify(bitsAsked)}`);
    assert.equal(outcome.mode, 0o755, "and the bits it says it left are the caller's, not the file's");
    assert.equal(nodeWriteFs.mode(path), 0o755, "which is what the file on disk carries");
  } finally {
    tree.remove();
  }
});

test("a record that learned no bits answers the write on its own, and the path is asked no second bits question", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "work.mjs");
  const wide = join(tree.dir, "world-readable.txt");
  tree.write("work.mjs", "the bytes as their owner keeps them\n", 0o600);
  tree.write("world-readable.txt", "a file anybody on this machine may read\n", 0o666);
  const probe = silentBitsFs(path, wide);
  try {
    const issued = preWriteState(path, probe.fs);
    assert.ok(probe.flipped(), "the name was never turned into a link, so this measured an ordinary answer");
    assert.equal(issued.kind, "read", "bytes are in hand, taken while the name was still a file");
    assert.deepEqual(probe.bitsAsked, [path], "the answer asks the bits question once, and it comes back nothing");
    // The rival puts a regular file back at the wide bits. A bits question asked from here on would
    // answer 0o666, which is the one answer a write must never come to own by looking at the name.
    unlinkSync(path);
    tree.write("work.mjs", "the bytes as their owner keeps them\n", 0o666);
    probe.bitsAsked.length = 0;
    const mark = probe.ops.length;
    assert.throws(
      () => writeObservedFile({ path, bytes: WANTED, fs: probe.fs, observed: issued }),
      (error: unknown) => error instanceof WriteModeUnknown,
      "a run with no bits of its own to leave behind refuses, rather than asking the name whose bits to apply",
    );
    assert.deepEqual(probe.bitsAsked, [], `the write asked the path no bits question of its own: ${JSON.stringify(probe.bitsAsked)}`);
    assert.deepEqual(probe.ops.slice(mark), [], "no folder, no temp file and no rename followed the refusal");
    assert.equal(nodeWriteFs.mode(path), 0o666, "and the file the rival left stands at the bits the rival chose");
  } finally {
    tree.remove();
  }
});

test("a byte-equal file under a record that learned no bits is the no-op, and the no-op asks the path no bits question", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "work.mjs");
  const wide = join(tree.dir, "world-readable.txt");
  tree.write("work.mjs", WANTED, 0o600);
  tree.write("world-readable.txt", "a file anybody on this machine may read\n", 0o666);
  const probe = silentBitsFs(path, wide);
  try {
    const issued = preWriteState(path, probe.fs);
    assert.ok(probe.flipped(), "the name was never turned into a link, so this measured an ordinary answer");
    assert.deepEqual(probe.bitsAsked, [path], "the answer asks the bits question once, and it comes back nothing");
    // The same widened file stands at the name now, and the record's bytes still match it. The decision
    // is the record's either way, and a bits question asked here would be answered by the rival's file.
    unlinkSync(path);
    tree.write("work.mjs", WANTED, 0o666);
    probe.bitsAsked.length = 0;
    const outcome = writeObservedFile({ path, bytes: WANTED, fs: probe.fs, observed: issued });
    assert.equal(outcome.wrote, false, "the bytes in the record match, so nothing is renamed");
    assert.equal(outcome.reason, "the file already holds these bytes", "in the writer's accepted words for the no-op");
    assert.equal(outcome.mode, undefined, "and the answer carries no bits, because this run settled on none");
    assert.deepEqual(probe.bitsAsked, [], `the no-op asked the path no bits question of its own: ${JSON.stringify(probe.bitsAsked)}`);
    assert.deepEqual(probe.ops, [], "a run that left the file alone made no folder and no temp file");
    assert.equal(nodeWriteFs.mode(path), 0o666, "and the file stands at the bits it was left with, untouched by this run");
  } finally {
    tree.remove();
  }
});

test("a write onto proven absence asks the path no second question, even when a file appeared", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "mcp-server.mjs");
  const inner = recordingRealFs();
  const reads: string[] = [];
  const fs: WriteFs = { ...inner.fs, read: (at) => { reads.push(at); return nodeWriteFs.read(at); } };
  try {
    const issued = preWriteState(path, fs);
    assert.equal(issued.kind, "absent", "the filesystem itself answered that the name is not there");
    reads.length = 0;
    // A file appears in the window carrying exactly the bytes this call was asked to leave. Going back
    // to the name for them would let a reading the record never took turn this into a no-op.
    writeFileSync(path, WANTED);
    const outcome = writeObservedFile({ path, bytes: WANTED, fs, observed: issued });
    assert.equal(outcome.reobserved, false, "the decision is the answer's, so the answer says whose it was");
    assert.equal(outcome.wrote, true, "and the run that renamed its own bytes says it renamed them");
    assert.deepEqual(reads, [], `absence was answered once: the write did not ask the name for bytes again: ${JSON.stringify(reads)}`);
  } finally {
    tree.remove();
  }
});

test("the bits a write decided on travel with its answer, whichever ending it took", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "work.mjs");
  tree.write("work.mjs", "the first bytes\n", 0o640);
  const { fs } = recordingRealFs();
  try {
    const replaced = writeFileIfChanged(path, "the second bytes\n", fs);
    assert.equal(replaced.wrote, true, "the file was replaced");
    assert.equal(replaced.mode, 0o640, "and the answer carries the group-readable bits it inherited from the record");
    assert.equal(nodeWriteFs.mode(path), 0o640, "which is what the file on disk carries");
    const same = writeFileIfChanged(path, "the second bytes\n", fs);
    assert.equal(same.wrote, false, "the byte-equal run is the no-op");
    assert.equal(same.mode, 0o640, "and it says which bits it compared when it decided to leave the file alone");
  } finally {
    tree.remove();
  }
});

test("a temp name the open refused is a name taken, and a temp file this call wrote is its own", () => {
  const tree = tempTree("agent-profiles-writer-");
  const path = join(tree.dir, "work.mjs");
  tree.write("work.mjs", "the bytes on disk\n", 0o600);
  const taken = (): WriteFs => ({
    ...nodeWriteFs,
    createExclusive: () => {
      throw Object.assign(new Error("EEXIST: file already exists, open"), { code: "EEXIST" });
    },
  });
  const renameFailed = (): WriteFs => ({
    ...nodeWriteFs,
    rename: () => {
      throw new Error("the rename did not land");
    },
  });
  try {
    assert.throws(
      () => writeFileIfChanged(path, WANTED, taken()),
      (error: unknown) =>
        error instanceof WriteFailure &&
        /The temp name \S+ was already taken and this call wrote nothing to it/.test(error.message) &&
        !/This call's temp file was/.test(error.message),
      "a name this call never wrote a byte to is not called this call's temp file",
    );
    assert.throws(
      () => writeFileIfChanged(path, WANTED, renameFailed()),
      (error: unknown) =>
        error instanceof WriteFailure &&
        /This call's temp file was \S+; nothing was removed/.test(error.message) &&
        !/was already taken/.test(error.message),
      "a name this call did write to is named as its own residue",
    );
  } finally {
    tree.remove();
  }
});

test("a read-back that has bits to attest asks one question of the file, and asks the byte question not at all", () => {
  const asked: string[] = [];
  const wanted = new TextEncoder().encode(WANTED);
  const probe: PathProbe = {
    entry: (at) => { asked.push(`entry ${at}`); return { kind: "file" }; },
    readNoFollow: (at) => { asked.push(`readNoFollow ${at}`); return wanted; },
    observeFile: (at) => { asked.push(`observeFile ${at}`); return { bytes: wanted, mode: 0o600 }; },
  };

  assert.equal(readBack("/tree/work.mjs", wanted, probe, 0o600), "holds-these-bytes", "both halves came back, so the pair is attested");
  assert.deepEqual(
    asked,
    ["entry /tree/work.mjs", "observeFile /tree/work.mjs"],
    `a look that attests bits asks the entry question and then the one question that answers both halves: ${JSON.stringify(asked)}`,
  );

  // A look with no bits to attest has no business pairing anything, so it asks the byte question alone.
  asked.length = 0;
  assert.equal(readBack("/tree/work.mjs", wanted, probe), "holds-these-bytes");
  assert.deepEqual(asked, ["entry /tree/work.mjs", "readNoFollow /tree/work.mjs"], `the byte question is asked by name and the pair question is not asked at all: ${JSON.stringify(asked)}`);
});

test("bytes from one file and bits from another cannot be reported as one attested pair", () => {
  const wanted = new TextEncoder().encode(WANTED);
  const other = new TextEncoder().encode(SEALED);
  const asked: string[] = [];
  // A rival has pointed the name at its own file since the writer looked. Answered as two separate
  // questions, this adapter gives the bytes of the file this call wrote and the bits of the file the name
  // reaches now, which is a pair that describes no file at all. Answered as one question, it answers with
  // the one file its descriptor reached: the rival's bytes under the rival's bits.
  const fs: WriteFs = {
    ...nodeWriteFs,
    entry: () => ({ kind: "file" }),
    readNoFollow: () => { asked.push("readNoFollow"); return wanted; },
    mode: () => { asked.push("mode"); return 0o644; },
    observeFile: () => { asked.push("observeFile"); return { bytes: other, mode: 0o644 }; },
  };

  assert.equal(
    readBack("/tree/work.mjs", wanted, fs, 0o644),
    "holds-other-bytes",
    "this file's bytes under that file's bits is the success this question exists to refuse",
  );
  assert.deepEqual(
    asked,
    ["observeFile"],
    `the two single questions are never asked, because between them the name can be pointed anywhere: ${JSON.stringify(asked)}`,
  );
});

test("the real filesystem takes both halves of the answer off one descriptor, so no one can swap the name between them", () => {
  const tree = tempTree("agent-profiles-one-open-");
  try {
    const path = tree.write("work.mjs", WANTED, 0o600);
    const seen = nodeWriteFs.observeFile(path);
    assert.ok(seen !== undefined, "a regular file answers both halves");
    assert.equal(new TextDecoder().decode(seen.bytes), WANTED, "the bytes it held");
    assert.equal(seen.mode, 0o600, "and the bits of that same opened file, taken off that same open");
    assert.deepEqual(
      nodeWriteFs.readNoFollow(path),
      seen.bytes,
      "the byte question is the bytes half of the same look, so the two questions cannot disagree about which file they reached",
    );

    // A name turned into a link answers neither half, rather than answering for the file below it.
    const wide = tree.write("wide.mjs", WANTED, 0o666);
    unlinkSync(path);
    symlinkSync(wide, path);
    assert.equal(nodeWriteFs.observeFile(path), undefined, "the link refuses the open outright, so no half of the answer is given");

    // And the look is one open, not two questions asked in a row, because the second could see another file.
    const source = readFileSync(new URL("../src/worker/fs-writer.ts", import.meta.url), "utf8");
    const from = source.indexOf("function lookNoFollow(");
    assert.notEqual(from, -1, "the one-descriptor look has gone by that name, so the claim has no body left to check");
    const body = source.slice(from, source.indexOf("\n}", from));
    assert.equal(body.split("openSync(").length - 1, 1, `the look opens the name ${body.split("openSync(").length - 1} times, and a second open is a second chance for the name to point elsewhere`);
    assert.equal(body.split("fstatSync(").length - 1, 1, "the bits come off the one descriptor, once");
    assert.doesNotMatch(body, /readNoFollow|\.mode\(/, "the look answers from its own descriptor rather than by asking the name twice");

    // The one look is also the only way the real adapter answers either question, or the pair question
    // quietly becomes two questions again: an `observeFile` that reached for `readNoFollow` and `mode`
    // would open the name twice and hand back the halves of two files.
    const adapterStart = source.indexOf("export const nodeWriteFs");
    const adapter = source.slice(adapterStart, source.indexOf("\n};", adapterStart));
    for (const member of ["observeFile", "readNoFollow"]) {
      const start = adapter.indexOf(`${member}(path) {`);
      assert.notEqual(start, -1, `\`nodeWriteFs.${member}\` has gone, and it is how the real filesystem is looked at`);
      const text = adapter.slice(start, adapter.indexOf("\n  }", start));
      assert.match(text, /lookNoFollow\(path\)/, `\`nodeWriteFs.${member}\` no longer answers out of the one look`);
      assert.doesNotMatch(text, /openSync\(|this\.mode\(|this\.readNoFollow\(/, `\`nodeWriteFs.${member}\` asks the name something the one look does not answer, which is where a pair from two different files comes from`);
    }
  } finally {
    tree.remove();
  }
});

test("a caller that forbids writing is heard after the writer decides, and before the folder, the temp file or the rename", () => {
  const tree = tempTree("agent-profiles-veto-");
  try {
    const { fs, ops } = recordingRealFs();
    const other = tree.write("other.mjs", SEALED, 0o600);
    let heard = 0;
    const veto = (): boolean => {
      heard += 1;
      return true;
    };

    // The file holds other bytes, so the writer decides it must write, and the caller's rule is what stops it.
    assert.throws(
      () => writeFileIfChanged(other, WANTED, fs, undefined, undefined, veto),
      (error: unknown) => error instanceof WriteForbidden && error.target === other && error.found === "other-bytes",
      "the writer looked, decided it had to write, and was stopped by the caller's rule",
    );
    assert.equal(heard, 1, "the rule was asked once, after the look that decided the write");
    assert.deepEqual(ops, [], `no folder made, no temp file, no rename: ${JSON.stringify(ops)}`);
    assert.equal(readFileSync(other, "utf8"), SEALED, "and the file standing there is the one that was there");

    // A name with nothing at it would have been created: the folder, then the temp file, then the rename.
    const absent = join(tree.dir, "made", "made.mjs");
    assert.throws(
      () => writeFileIfChanged(absent, WANTED, fs, undefined, undefined, veto),
      (error: unknown) => error instanceof WriteForbidden && error.found === "absent",
      "proven absence means a write, and the rule stops that one too",
    );
    assert.deepEqual(ops, [], `a refused write makes no folder on the way to a temp file: ${JSON.stringify(ops)}`);
    assert.equal(existsSync(absent), false, "and no file was made");
    assert.equal(existsSync(join(tree.dir, "made")), false, "and no directory was made beside it");

    // The no-op never reaches the rule, because it never needs a write.
    const same = tree.write("same.mjs", WANTED, 0o644);
    heard = 0;
    const outcome = writeFileIfChanged(same, WANTED, fs, undefined, undefined, veto);
    assert.equal(outcome.wrote, false, "the writer's own look found the bytes already there");
    assert.equal(heard, 0, "a run that needs no write has nothing for the rule to refuse");
    assert.deepEqual(ops, [], "and it made no folder either");

    // The stop is the rule's doing: the same call through the same adapter writes when nothing forbids it.
    const wrote = writeFileIfChanged(same, SEALED, fs);
    assert.equal(wrote.wrote, true, "nothing else about the call changed");
    assert.equal(readFileSync(same, "utf8"), SEALED, "and the bytes landed");
  } finally {
    tree.remove();
  }
});

test("a create the caller forbids makes no folder and claims no file, and one it allows reports the bits it settled on", () => {
  const tree = tempTree("agent-profiles-create-veto-");
  try {
    const { fs, ops } = recordingRealFs();
    const path = join(tree.dir, "new-team.team.json");

    assert.throws(
      () => createFileIfAbsent(path, WANTED, fs, () => true),
      (error: unknown) => error instanceof WriteForbidden && error.target === path && error.found === "absent",
      "the rule is heard before the folder, not after the file",
    );
    assert.deepEqual(ops, [], `a create a check forbids leaves no folder and no file behind: ${JSON.stringify(ops)}`);
    assert.equal(existsSync(path), false, "nothing stands at the name");

    const created = createFileIfAbsent(path, WANTED, fs);
    assert.equal(created.status, "created", JSON.stringify(created));
    if (created.status !== "created") throw new Error("the create answered something else");
    assert.equal(created.mode, 0o644, "the create reports the bits it set with `fchmod` on the descriptor its exclusive open made");
    assert.equal(nodeWriteFs.mode(path), created.mode, "and the file on disk carries what the create says it settled on");
  } finally {
    tree.remove();
  }
});
