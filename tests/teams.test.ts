// Reading, listing and saving team files.
//
// Three things here have to be true rather than merely look true. A team file the validator
// rejects must come back with the validator's own answer and nothing invented in its place
// (amendment 54). A save that would not change the file must write nothing at all, because
// the same save runs on every autosave and a team file is watched by git. And the write that
// does happen must be temp-plus-rename, so a crash leaves the old file whole.

import assert from "node:assert/strict";
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import { loadTeamFile, listTeamFiles, nearestTeamFile, saveTeamFile, teamFileText } from "../src/worker/teams.ts";
import { WriteBlocked } from "../src/worker/fs-writer.ts";
import { realReadFs, recordingWriteFs, type RecordingWriteFs, validTeam, validTeamText } from "./team-fixtures.ts";

test("a readable team file comes back with the validator's parsed team", () => {
  const tree = tempTree("agent-profiles-teams-");
  try {
    const path = tree.write("work.team.json", validTeamText());
    const loaded = loadTeamFile(path);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    assert.equal(loaded.path, path);
    assert.equal(loaded.team.team.name, "Test team");
    assert.deepEqual(loaded.team.members.map((member) => member.name), ["Engineer", "Reviewer"]);
  } finally {
    tree.remove();
  }
});

test("a missing file is a reason, not a throw", () => {
  const tree = tempTree("agent-profiles-teams-");
  try {
    const loaded = loadTeamFile(join(tree.dir, "absent.team.json"));
    assert.equal(loaded.ok, false);
    if (loaded.ok) return;
    assert.match(loaded.failure, /no readable file/);
    assert.match(loaded.failure, /absent\.team\.json/);
  } finally {
    tree.remove();
  }
});

test("a file that is not JSON says so and names the path", () => {
  const tree = tempTree("agent-profiles-teams-");
  try {
    const path = tree.write("broken.team.json", "{ not json");
    const loaded = loadTeamFile(path);
    assert.equal(loaded.ok, false);
    if (loaded.ok) return;
    assert.match(loaded.failure, /not valid JSON/);
    assert.match(loaded.failure, /broken\.team\.json/);
  } finally {
    tree.remove();
  }
});

test("a file whose shape does not parse yields no team, and the structure issue says why", () => {
  const tree = tempTree("agent-profiles-teams-");
  try {
    const broken = validTeam();
    delete broken.lead;
    const path = tree.write("nolead.team.json", `${JSON.stringify(broken)}\n`);
    const loaded = loadTeamFile(path);
    assert.equal(loaded.ok, false, "a team with no lead has no lead to hand out");
    if (loaded.ok) return;
    assert.match(loaded.failure, /^lead: /, "the failure is the validator's own issue, at its own path");
  } finally {
    tree.remove();
  }
});

test("structure issues that still parse are carried, not dropped and not judged", () => {
  const tree = tempTree("agent-profiles-teams-");
  try {
    // Two members whose names collide is a structure issue the shape accepts, so the file
    // loads and the gate is what refuses. A reader that checked `result.data` instead of
    // asking the gate would call this team fine.
    const duplicated = validTeam();
    const members = duplicated["members"] as Record<string, unknown>[];
    members[1] = { ...members[1] ?? {}, name: " engineer " };
    const path = tree.write("clash.team.json", `${JSON.stringify({ ...duplicated, members })}\n`);

    const loaded = loadTeamFile(path);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    const structure = loaded.validation.issues.filter((issue) => issue.layer === "structure");
    assert.ok(
      structure.some((issue) => issue.path === "members.1.name" && /unique/i.test(issue.message)),
      `the validator's duplicate-name issue must survive to the gate: ${JSON.stringify(structure)}`,
    );
  } finally {
    tree.remove();
  }
});

test("only .team.json files are listed, and in a stable order", () => {
  const tree = tempTree("agent-profiles-teams-");
  try {
    tree.write("teams/zeta.team.json", validTeamText());
    tree.write("teams/alpha.team.json", validTeamText());
    tree.write("teams/notes.md", "not a team\n");
    tree.write("teams/team.json", validTeamText(), 0o644);
    assert.deepEqual(listTeamFiles(join(tree.dir, "teams")), ["alpha.team.json", "zeta.team.json"]);
    assert.deepEqual(listTeamFiles(join(tree.dir, "nowhere")), [], "a directory that is not there holds no teams");
  } finally {
    tree.remove();
  }
});

test("the nearest team file is found a directory at a time, upward", () => {
  const tree = tempTree("agent-profiles-teams-");
  try {
    const deep = join(tree.dir, "project", "package", "src");
    const path = tree.write("project/only.team.json", validTeamText());
    const found = nearestTeamFile(deep, realReadFs, tree.dir);
    assert.deepEqual(found, { path });
  } finally {
    tree.remove();
  }
});


test("a directory holding two team files is reported, not guessed at", () => {
  const tree = tempTree("agent-profiles-teams-");
  try {
    tree.write("project/alpha.team.json", validTeamText());
    tree.write("project/beta.team.json", validTeamText());
    const found = nearestTeamFile(join(tree.dir, "project", "sub"), undefined, tree.dir);
    assert.ok(found !== undefined && "dir" in found, `two candidates must come back as a choice, not a pick: ${JSON.stringify(found)}`);
    if (found === undefined || !("dir" in found)) return;
    assert.equal(found.dir, join(tree.dir, "project"));
    assert.deepEqual(found.names, ["alpha.team.json", "beta.team.json"]);
  } finally {
    tree.remove();
  }
});

test("a save writes once, and an identical re-save writes nothing", () => {
  const tree = tempTree("agent-profiles-teams-");
  const fs = recordingWriteFs();
  try {
    const path = join(tree.dir, "out", "work.team.json");
    const text = teamFileText(validTeam());

    const first = saveTeamFile(path, text, fs);
    assert.equal(first.status, "saved");
    assert.equal(readFileSync(path, "utf8"), text);
    const firstWrites = fs.writes().length;
    assert.ok(firstWrites > 0, "the first save must write");

    const before = [...fs.records];
    const again = saveTeamFile(path, text, fs);
    assert.equal(again.status, "unchanged", "an identical save is a no-op");
    // The no-op still asks for the directory and reads the file; what it must not do is put
    // any bytes anywhere, which is what `writes()` counts.
    assert.deepEqual(fs.writes().map((record) => record.op), before.filter((record) => record.op === "createExclusive" || record.op === "rename").map((record) => record.op), "the second save wrote no bytes, only the first one did");
    assert.equal(fs.writes().length, firstWrites, "no new bytes were written");
  } finally {
    tree.remove();
  }
});

test("the write is a temp file in the target directory, renamed into place", () => {
  const tree = tempTree("agent-profiles-teams-");
  const fs = recordingWriteFs();
  try {
    const path = join(tree.dir, "work.team.json");
    saveTeamFile(path, teamFileText(validTeam()), fs);

    const created = fs.records.find((record) => record.op === "createExclusive");
    const renamed = fs.records.find((record) => record.op === "rename");
    assert.ok(created !== undefined, "the bytes were written to a file");
    assert.ok(renamed !== undefined, "the file arrived by rename");
    assert.equal(renamed?.path, path, "the rename landed on the target");
    assert.notEqual(created?.path, path, "the bytes were written somewhere other than the target");
    assert.equal(created?.path.slice(0, tree.dir.length), tree.dir, "the temp file sat beside the target, so the rename cannot cross a device");
    assert.ok(!existsSync(created?.path ?? ""), "no temp file is left behind");
    assert.ok(renamed !== undefined, "and the rename happened after the write");
    assert.ok(
      fs.records.findIndex((record) => record.op === "createExclusive") < fs.records.findIndex((record) => record.op === "rename"),
      "the bytes were on disk before the rename made them the file",
    );
  } finally {
    tree.remove();
  }
});


/**
 * The shared writer refuses a target nobody could read.
 *
 * Each installer asks the pre-write question of its own; this is the floor under a caller that does
 * not. `writeFileIfChanged` asks the same question, and a state the filesystem would not answer for
 * stops it before the folder is made. It throws rather than returning `wrote: false`, because the
 * meaning a save already gives to "did not write" is "nothing needed writing", and a file the plugin
 * never opened is not that.
 */

test("a save over a file the plugin cannot read throws, and leaves the file as it was", () => {
  const tree = tempTree("agent-profiles-teams-");
  const path = join(tree.dir, "work.team.json");
  writeFileSync(path, "somebody else's bytes, sealed against this plugin\n");
  chmodSync(path, 0o000);
  const fs = recordingWriteFs();
  try {
    assert.throws(
      () => saveTeamFile(path, teamFileText(validTeam()), fs),
      (error: unknown) => error instanceof WriteBlocked && error.target === path,
      "the refusal names the path it left alone, so the save answer can say so",
    );
    assert.deepEqual(fs.records, [], `no folder, no temp file and no rename: ${JSON.stringify(fs.records)}`);
  } finally {
    chmodSync(path, 0o600);
  }
  assert.equal(readFileSync(path, "utf8"), "somebody else's bytes, sealed against this plugin\n", "the file nobody could read is the file still there");
  tree.remove();
});

test("a save whose target gives no bytes is refused by the writer, with no temp file left beside it", () => {
  const tree = tempTree("agent-profiles-teams-");
  const path = join(tree.dir, "work.team.json");
  writeFileSync(path, "somebody else's bytes\n");
  const inner = recordingWriteFs();
  // One filesystem, two answers: an entry that says a file stands here, and a read that will not
  // say what it holds. The writer has to stop on the answer that refused.
  const fs: RecordingWriteFs = { ...inner, read: (at) => (at === path ? undefined : inner.read(at)) };
  try {
    assert.throws(() => saveTeamFile(path, teamFileText(validTeam()), fs), WriteBlocked);
    assert.deepEqual(inner.records, [], `nothing was created and nothing renamed: ${JSON.stringify(inner.records)}`);
    assert.deepEqual(readdirSync(tree.dir), ["work.team.json"], "no dot-prefixed temp name appeared beside the file");
    assert.equal(readFileSync(path, "utf8"), "somebody else's bytes\n");
  } finally {
    tree.remove();
  }
});
test("team text is two-space JSON with a final newline", () => {
  const text = teamFileText(validTeam());
  assert.ok(text.endsWith("}\n"), "a file with no final newline shows as modified in every diff");
  assert.ok(!text.endsWith("\n\n"), "and one trailing newline is the whole of it");
  assert.ok(text.includes('\n  "team": {'), "indented two spaces");
  assert.deepEqual(JSON.parse(text), validTeam(), "and it reads back as the team that went in");
});
