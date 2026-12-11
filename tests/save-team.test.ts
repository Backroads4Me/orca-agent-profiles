// Saving a team file through the worker's save path.
//
// The editor's save and the create are `saveTeam`'s only callers; the owner-side team CLI writes
// through `saveTeamFile` and `createTeamFile` in `src/worker/teams.ts`. These tests measure the
// properties a person feels: a save that races another writer is refused rather than won, a
// document the validator refuses never reaches the disk, and a file is replaced in one step so a
// crash leaves the old team whole. Every refusal is checked against the bytes still standing at
// the path, and "wrote nothing" is measured on the injected `WriteFs` rather than inferred
// (amendment 50).

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import type { ValidationIssue } from "../src/shared/schema.ts";
import { fileHash, saveTeam } from "../src/worker/save-team.ts";
import { teamFileText } from "../src/worker/teams.ts";
import { realReadFs, recordingWriteFs, validTeam, validTeamText, type RecordingWriteFs } from "./team-fixtures.ts";

/** The digest the contract promises, worked out here so no test borrows the code under test. */
function sha256(text: string): string {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

/** The bytes standing at `path`, decoded, or `undefined` when nothing is there. */
function bytesAt(fs: RecordingWriteFs, path: string): string | undefined {
  const bytes = fs.read(path);
  return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
}

/** The text standing at `path`, asked of the real reader, so a writer that refuses to read cannot hide it. */
function textOnDisk(path: string): string | undefined {
  return realReadFs.read(path);
}

/**
 * Where a save's write goes wrong, in the terms a disk fails in.
 *
 * Each fault breaks one step of the injected `WriteFs` at one path, so a failed write is
 * a state the adapter answers rather than a permission a test has to win against the
 * host. `rename` is the step that carries the bytes onto the target, `createExclusive`
 * is the one that puts a new file down, `mkdir` runs in the window between the save's
 * check and its create, and `read` is how a file that is there can still refuse its
 * bytes back.
 */
type WriteFault =
  | { at: "rename"; then: "silently-drop" | "throw" }
  | { at: "createExclusive"; then: "silently-drop" }
  | { at: "mkdir"; then: "rival-writes-file"; rival: string }
  | { at: "read"; then: "refuse" };

/**
 * The real writer with one step made to fail on `target`, still recording every call it
 * was asked to make. Everything the fault does not name stays the real filesystem.
 */
function faultyWriteFs(target: string, fault: WriteFault): RecordingWriteFs {
  const inner = recordingWriteFs();
  if (fault.at === "rename") {
    return {
      ...inner,
      rename(from, to) {
        if (to !== target) return inner.rename(from, to);
        if (fault.then === "throw") {
          throw Object.assign(new Error(`${to}: rename is not permitted`), { code: "EACCES" });
        }
        // The bytes stay in the temp file: the one step the filesystem makes atomic
        // does not happen, and nothing reports it.
        inner.records.push({ op: "rename", path: to });
      },
    };
  }
  if (fault.at === "createExclusive") {
    return {
      ...inner,
      createExclusive(path, bytes, mode) {
        if (path !== target) return inner.createExclusive(path, bytes, mode);
        // The create comes back having put nothing down.
        inner.records.push({ op: "createExclusive", path, bytes: bytes.length });
      },
    };
  }
  if (fault.at === "mkdir") {
    return {
      ...inner,
      mkdir(dir) {
        inner.mkdir(dir);
        // The save has already asked what stood at the path and found nothing, which is
        // the moment a second writer takes.
        if (dir === dirname(target)) {
          inner.createExclusive(target, new TextEncoder().encode(fault.rival), 0o644);
        }
      },
    };
  }
  return {
    ...inner,
    // `entry` still answers that a file stands at the name: the name opens and its bytes
    // do not come back. `observeFile` asks this adapter's own `readNoFollow`, so both
    // byte doors are shut together.
    read: () => undefined,
    readNoFollow: () => undefined,
  };
}

test("a new team file is created with the document's own text", () => {
  const tree = tempTree("agent-profiles-save-new-");
  try {
    const path = join(tree.dir, "crew.team.json");
    const fs = recordingWriteFs();
    const doc = validTeam();
    const result = saveTeam(path, null, doc, fs);
    assert.equal(result.ok, true, "a path with no file and a caller expecting none saves");
    if (!result.ok) return;
    assert.equal(result.hash, sha256(teamFileText(doc)), "the hash is of the bytes the file now holds");
    assert.equal(bytesAt(fs, path), teamFileText(doc), "the file holds the document as the writer renders it");
  } finally {
    tree.remove();
  }
});

test("a save keeps the lead's own name and bot, and a lead with neither saves as it stands", () => {
  // The two keys are optional so the shipped preset can ship neither. A file that already named
  // its lead still writes that name and that bot back: a save moves the document, not the
  // plugin's idea of what a lead should hold.
  const tree = tempTree("agent-profiles-save-lead-");
  try {
    const named = join(tree.dir, "named-lead.team.json");
    const namedFs = recordingWriteFs();
    const namedResult = saveTeam(named, null, validTeam(), namedFs);
    assert.equal(namedResult.ok, true, `the file with a named lead saves: ${JSON.stringify(namedResult)}`);
    const namedLead = (JSON.parse(bytesAt(namedFs, named) ?? "{}") as { lead: Record<string, unknown> }).lead;
    assert.equal(namedLead["name"], "Lead", "the name the document carried is the name the file holds");
    assert.equal(namedLead["bot"], "lead-bot", "and so is the bot it names");

    const silent = join(tree.dir, "unnamed-lead.team.json");
    const silentFs = recordingWriteFs();
    const doc = validTeam();
    const lead = doc["lead"] as Record<string, unknown>;
    delete lead["name"];
    delete lead["bot"];
    const silentResult = saveTeam(silent, null, doc, silentFs);
    assert.equal(silentResult.ok, true, `a lead with nothing chosen saves: ${JSON.stringify(silentResult)}`);
    assert.deepEqual(
      (JSON.parse(bytesAt(silentFs, silent) ?? "{}") as { lead: Record<string, unknown> }).lead,
      { agent: "" },
      "the file holds the lead's agent and neither of the two keys the document left out",
    );
  } finally {
    tree.remove();
  }
});

test("an edit carrying the hash it read replaces the file", () => {
  const tree = tempTree("agent-profiles-save-edit-");
  try {
    const fs = recordingWriteFs();
    const path = tree.write("crew.team.json", validTeamText());
    const edited = validTeam({ team: { name: "Renamed team" } });
    const result = saveTeam(path, sha256(validTeamText()), edited, fs);
    assert.equal(result.ok, true, "the hash the caller read is the hash of what is standing there");
    if (!result.ok) return;
    assert.equal(result.hash, sha256(teamFileText(edited)), "the hash is of the new bytes, not the ones replaced");
    assert.equal(bytesAt(fs, path), teamFileText(edited), "the file holds the new document");
  } finally {
    tree.remove();
  }
});

test("a hash that does not match the file is refused and nothing is written", () => {
  // One rule, three shapes: a hash of other bytes, `null` where a file stands, and a
  // hash of bytes that are no longer there.
  const tree = tempTree("agent-profiles-save-stale-");
  try {
    const fs = recordingWriteFs();
    const before = validTeamText();
    const path = tree.write("crew.team.json", before);
    const edited = validTeam({ team: { name: "Renamed team" } });

    const mismatched = saveTeam(path, sha256("text the caller never read"), edited, fs);
    assert.equal(mismatched.ok, false, "a save whose hash did not come from this file does not write");
    if (mismatched.ok) return;
    assert.equal(mismatched.reason, "stale");
    assert.equal(mismatched.hash, sha256(before), "the refusal hands back the hash of the file as it stands");

    const unexpected = saveTeam(path, null, edited, fs);
    assert.equal(unexpected.ok, false, "a file the caller never read is not its file to replace");
    if (unexpected.ok) return;
    assert.equal(unexpected.reason, "stale");
    assert.equal(unexpected.hash, sha256(before), "the refusal still names the bytes that are there");

    const vanished = saveTeam(join(tree.dir, "never.team.json"), sha256(before), edited, fs);
    assert.equal(vanished.ok, false, "a file the caller read cannot have gone missing quietly");
    if (vanished.ok) return;
    assert.equal(vanished.reason, "stale");
    assert.equal(vanished.hash, null, "an absent file has no hash to hand back");

    assert.equal(bytesAt(fs, path), before, "the bytes another writer left are untouched");
    assert.deepEqual(fs.writes(), [], "no refusal puts bytes anywhere");
  } finally {
    tree.remove();
  }
});

test("a document the validator refuses never reaches the disk", () => {
  const tree = tempTree("agent-profiles-save-invalid-");
  try {
    const fs = recordingWriteFs();
    const before = validTeamText();
    const path = tree.write("crew.team.json", before);
    const memberless = validTeam();
    delete memberless.members;
    const result = saveTeam(path, sha256(before), memberless, fs);
    assert.equal(result.ok, false, "a team with no members is not a team");
    if (result.ok) return;
    assert.equal(result.reason, "invalid");
    assert.ok(
      result.issues.some((issue: ValidationIssue) => issue.path === "members"),
      `the caller gets the validator's own line, got ${JSON.stringify(result.issues)}`,
    );
    assert.equal(bytesAt(fs, path), before);
    assert.deepEqual(fs.writes(), [], "the refusal comes before any write");
  } finally {
    tree.remove();
  }
});


test("an edit lands through a temp file and a rename, never on the target path", () => {
  const tree = tempTree("agent-profiles-save-temp-");
  try {
    const fs = recordingWriteFs();
    const path = tree.write("crew.team.json", validTeamText());
    const edited = validTeam({ team: { name: "Renamed team" } });
    const result = saveTeam(path, sha256(validTeamText()), edited, fs);
    assert.equal(result.ok, true, "the save itself is not the subject of this test");
    if (!result.ok) return;

    const creates = fs.records.filter((record) => record.op === "createExclusive");
    const renames = fs.records.filter((record) => record.op === "rename");
    assert.ok(
      creates.length > 0 && creates.every((record) => record.path !== path),
      "the bytes are put down at a name that is not the target, so no reader ever sees the file half written",
    );
    assert.deepEqual(renames.map((record) => record.path), [path], "the temp file is renamed over the target, once");
    const firstCreate = fs.records.findIndex((record) => record.op === "createExclusive");
    const firstRename = fs.records.findIndex((record) => record.op === "rename");
    assert.ok(firstCreate >= 0 && firstRename > firstCreate, "the temp file is complete before anything is renamed");
    assert.equal(dirname(creates[0]!.path), dirname(path), "the temp file sits beside the target, which is what makes the rename atomic");
    assert.equal(bytesAt(fs, path), teamFileText(edited));
  } finally {
    tree.remove();
  }
});

test("a save that would not change the file returns ok and writes nothing", () => {
  const tree = tempTree("agent-profiles-save-equal-");
  try {
    const fs = recordingWriteFs();
    const path = join(tree.dir, "crew.team.json");
    const doc = validTeam();
    const created = saveTeam(path, null, doc, fs);
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const writesSoFar = fs.writes().length;
    // The hash a save hands back is the hash the next save reads with, which is how the
    // panel's autosave keeps saving the same file without tripping the staleness check.
    const again = saveTeam(path, created.hash, doc, fs);
    assert.equal(again.ok, true, "saving the same document again is not an error");
    if (!again.ok) return;
    assert.equal(again.hash, created.hash);
    assert.equal(fs.writes().length, writesSoFar, "a save that changes nothing leaves no bytes and no temp file behind");
    assert.equal(bytesAt(fs, path), teamFileText(doc));
  } finally {
    tree.remove();
  }
});

test("an edit whose bytes never reach the file answers write-failed", () => {
  const tree = tempTree("agent-profiles-save-lost-rename-");
  try {
    const before = validTeamText();
    const path = tree.write("crew.team.json", before);
    const fs = faultyWriteFs(path, { at: "rename", then: "silently-drop" });
    const edited = validTeam({ team: { name: "Renamed team" } });
    const result = saveTeam(path, sha256(before), edited, fs);
    if (result.ok || result.reason !== "write-failed") {
      assert.fail(`a save whose bytes never landed answers write-failed, got ${JSON.stringify(result)}`);
    }
    assert.ok(result.message.length > 0, "the caller gets the filesystem's own words for the failure");
    assert.equal(textOnDisk(path), before, "the bytes that stood there before the save still stand there");
  } finally {
    tree.remove();
  }
});

test("a new file whose bytes never land answers write-failed", () => {
  const tree = tempTree("agent-profiles-save-lost-create-");
  try {
    const path = join(tree.dir, "crew.team.json");
    const fs = faultyWriteFs(path, { at: "createExclusive", then: "silently-drop" });
    const result = saveTeam(path, null, validTeam(), fs);
    if (result.ok || result.reason !== "write-failed") {
      assert.fail(`a create that left no file behind answers write-failed, got ${JSON.stringify(result)}`);
    }
    assert.ok(result.message.length > 0, "the caller gets the filesystem's own words for the failure");
    assert.equal(textOnDisk(path), undefined, "nothing stands at the path the save reported on");
  } finally {
    tree.remove();
  }
});

test("a write that throws on an edit answers write-failed and keeps the old bytes", () => {
  const tree = tempTree("agent-profiles-save-thrown-write-");
  try {
    const before = validTeamText();
    const path = tree.write("crew.team.json", before);
    const fs = faultyWriteFs(path, { at: "rename", then: "throw" });
    const edited = validTeam({ team: { name: "Renamed team" } });
    const result = saveTeam(path, sha256(before), edited, fs);
    if (result.ok || result.reason !== "write-failed") {
      assert.fail(`a write the disk refused answers write-failed, got ${JSON.stringify(result)}`);
    }
    assert.equal(textOnDisk(path), before, "a refused write leaves the team the person had before it");
    assert.ok(
      fs.writes().every((record) => record.path !== path),
      "no bytes were put at the target name, only at the temp file beside it",
    );
  } finally {
    tree.remove();
  }
});

test("a file that appears between the check and the create answers write-failed", () => {
  const tree = tempTree("agent-profiles-save-late-file-");
  try {
    const path = join(tree.dir, "crew.team.json");
    const rival = validTeamText({ team: { name: "Another writer's team" } });
    const fs = faultyWriteFs(path, { at: "mkdir", then: "rival-writes-file", rival });
    const result = saveTeam(path, null, validTeam({ team: { name: "My team" } }), fs);
    if (result.ok || result.reason !== "write-failed") {
      assert.fail(`a create that arrived at a taken name answers write-failed, got ${JSON.stringify(result)}`);
    }
    assert.equal(textOnDisk(path), rival, "the file that arrived late keeps its own bytes");
    assert.ok(
      fs.writes().every((record) => record.op !== "rename" || record.path !== path),
      "a create never renames over the file that arrived late, which is what kept its bytes",
    );
  } finally {
    tree.remove();
  }
});

test("a file that is there and cannot be read is not treated as absent", () => {
  const tree = tempTree("agent-profiles-save-unreadable-");
  try {
    const before = validTeamText();
    const path = tree.write("crew.team.json", before);
    const fs = faultyWriteFs(path, { at: "read", then: "refuse" });
    const edited = validTeam({ team: { name: "Renamed team" } });
    const result = saveTeam(path, sha256(before), edited, fs);
    if (result.ok || result.reason !== "write-failed") {
      assert.fail(`a file nobody could read is judged, not called absent, got ${JSON.stringify(result)}`);
    }
    assert.equal(textOnDisk(path), before, "the unreadable file keeps its own bytes");
    assert.deepEqual(fs.writes(), [], "nothing is written over a file this save could not read");
  } finally {
    tree.remove();
  }
});

test("fileHash is sha256: over the lowercase hex of the bytes", () => {
  const text = '{ "team": { "name": "A team" } }\n';
  assert.equal(fileHash(text), `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`);
  assert.match(fileHash(new Uint8Array([1, 2, 3])), /^sha256:[0-9a-f]{64}$/);
  assert.equal(fileHash("café"), fileHash(new TextEncoder().encode("café")), "a string is hashed as the UTF-8 bytes it encodes to");
});
