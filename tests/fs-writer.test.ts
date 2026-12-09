import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import { nodeWriteFs, observedBytes, preWriteState, WriteBlocked, writeFileIfChanged, type PreWriteState, type WriteFs } from "../src/worker/fs-writer.ts";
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
    assert.deepEqual(Array.from(observedBytes(issued) ?? []), Array.from(new TextEncoder().encode(OLD)), "and the record behind the handle still says what was there before this run wrote");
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
