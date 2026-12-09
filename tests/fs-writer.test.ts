import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import { nodeWriteFs, preWriteState, WriteBlocked, writeFileIfChanged, type PreWriteState, type WriteFs } from "../src/worker/fs-writer.ts";

/**
 * The writer, at its own door.
 *
 * Every file this plugin installs reaches the writer through `installOwnedFile`, which asks the
 * pre-write question and hands the answer down. These tests stand where the writer is called directly,
 * because the rule that decides whether a file is replaced is the writer's own: an answer counts only
 * if `preWriteState` issued it for the very path being written. A caller that invents one finds the
 * writer asking its own question, and finding nothing safe, writing nothing.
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
    // The claim is that the file already holds `WANTED`. A writer that believed it would answer "the
    // file already holds these bytes" and leave the stranger's bytes standing, so the file itself is
    // what settles this: the writer reads it and finds different bytes.
    const outcome = writeFileIfChanged(path, WANTED, fs, undefined, {
      kind: "read",
      bytes: new TextEncoder().encode(WANTED),
    } as PreWriteState);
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
