// Starting a team from a preset the plugin ships: the preview a screen shows before any file exists.
//
// Presets are worker code. A screen's bundle is held to the plugin's own byte budget, so the panel
// cannot import the preset module to draw this list: the presets on offer, and the document a
// create would put down, travel over the protocol instead. These two requests are therefore the
// only place the shipped presets reach a surface, which is why the list is certified here rather
// than on the screen that prints it.
//
// A preview is a read and nothing else. Every case is measured three ways: the answer itself, the
// operations the injected writer was asked to perform, and what open panels were told to re-read.
// "Wrote nothing" is read off `recordingWriteFs` and off the disk, never inferred from a status
// (amendment 50), because a preview that put a file down would have started a team the person on
// screen only asked to look at. A preview that posted a team-changed event would send a panel to
// re-read a file that did not change.
//
// The request is delivered the way Orca delivers it: to the handler `activateWorker` registered
// under the protocol's name. A test that called a preview function directly would certify a
// function no screen travels, and would miss whatever the handler does to the input on the way
// through it.

import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { TEAM_FILE_SUFFIX } from "../src/shared/paths.ts";
import { NEW_TEAM_PREVIEW_REQUEST, TEAM_CHANGED_EVENT, type NewTeamPreview, type NewTeamPreviewInput } from "../src/shared/protocol.ts";
import { PRESETS, copyPreset, presetById } from "../src/shared/presets.ts";
import { activateWorker, type WorkerDeps } from "../src/worker/main.ts";
import { mockOrca } from "./worker-host.ts";
import { realReadFs, recordingWriteFs, type RecordingWriteFs, type WriteRecord } from "./team-fixtures.ts";

function depsFor(tree: TempTree, overrides: Partial<WorkerDeps> = {}): WorkerDeps {
  return {
    // An empty env, not the process's: the plugin-check guard reads this object, and the test
    // process itself runs under `APS_TESTING`.
    env: {},
    cwd: tree.dir,
    // A directory of the plugin's own that no test writes into, so the `team.json` beside the
    // running file stays inert and every case answers from the aim or the search it set.
    selfDir: join(tree.dir, "plugin-self"),
    roots: { home: tree.dir, orcaRoot: join(tree.dir, ".orca") },
    readFs: realReadFs,
    writeFs: recordingWriteFs(),
    serverBytes: () => new TextEncoder().encode("the server bytes\n"),
    skillBytes: () => new TextEncoder().encode("---\nname: agent-profiles-team\ndescription: How to edit a team.\n---\n\nthe skill text\n"),
    teamCliBytes: () => new TextEncoder().encode("#!/usr/bin/env node\nconsole.log(\"the team cli\");\n"),
    probe: async () => ({ ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" }),
    hostFacts: () => ({ home: tree.dir, hostName: "testbox", userName: "tester", unavailable: [] }),
    ...overrides,
  };
}

/**
 * Press "New team": deliver `input` to the registered preview handler and return its answer with
 * what the worker posted to panels. The posts come back because `mockOrca` keeps them, which is
 * the one thing `askWorker` cannot hand over, and the handler is in the path either way.
 */
async function pressPreview(
  deps: WorkerDeps,
  input: unknown,
): Promise<{ answer: NewTeamPreview; posts: { event: string; payload?: unknown }[] }> {
  const orca = mockOrca();
  const handle = activateWorker(orca.api, deps);
  await handle.refresh();
  const handler = orca.requests.get(NEW_TEAM_PREVIEW_REQUEST);
  assert.ok(handler !== undefined, "the worker registers no handler for the new-team preview request");
  // The preset list is read through an asynchronous source, so the answer arrives as a promise
  // whether this handler awaits or not, and `await` answers both shapes the same way.
  return { answer: (await handler(input)) as NewTeamPreview, posts: orca.posts };
}

/** Every byte operation the writer was asked to perform on a team-file name. */
function teamFileWrites(writer: RecordingWriteFs): WriteRecord[] {
  return writer.writes().filter((record) => record.path.endsWith(TEAM_FILE_SUFFIX));
}

/** Every `*.team.json` standing anywhere in the tree, which is what a preview leaves at zero. */
function teamFilesIn(tree: TempTree): string[] {
  return readdirSync(tree.dir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(TEAM_FILE_SUFFIX));
}

/** What "this preview wrote nothing" means: no team file asked for, and none on the disk. */
function assertWroteNothing(writer: RecordingWriteFs, tree: TempTree): void {
  assert.deepEqual(teamFileWrites(writer), [], "the preview asked the writer to put a team file down");
  assert.deepEqual(teamFilesIn(tree), [], "a preview left a team file on the disk");
}

// The listing is the panel's preset picker. It is the shipped list, in the shipped order, with the
// one description each preset carries, because the screen has nothing else to draw.
test("a preview with no preset named offers every preset the plugin ships", async () => {
  const tree = tempTree("agent-profiles-new-team-preview-");
  try {
    const writer = recordingWriteFs();
    const input: NewTeamPreviewInput = {};
    const { answer, posts } = await pressPreview(depsFor(tree, { writeFs: writer }), input);
    assert.deepEqual(
      answer.presets,
      PRESETS.map((preset) => ({ id: preset.id, name: preset.name, description: preset.team.team.description ?? "" })),
      "the preview did not offer the presets the plugin ships, each under its own id, name and description",
    );
    assert.equal(answer.team, undefined, "a preview of no preset at all has no document to show");
    assert.equal(answer.refusal, undefined, `a preview that produced the list refused anyway: ${answer.refusal ?? "no reason given"}`);
    assertWroteNothing(writer, tree);
    assert.deepEqual(posts, [], "a preview tells no panel to re-read a file that did not change");
  } finally {
    tree.remove();
  }
});

// The document is what the owner reads before agreeing to create it, so it is the preset's own
// team and not a rendering of it: the roster, the lead and every field no field shows, with the
// preset recorded as its origin. And it is a copy, because a screen edits what it is handed.
test("a preview of a preset the plugin ships answers with the document a create would write", async () => {
  const tree = tempTree("agent-profiles-new-team-preview-");
  try {
    const preset = PRESETS[0]!;
    const writer = recordingWriteFs();
    const input: NewTeamPreviewInput = { presetId: preset.id };
    const { answer, posts } = await pressPreview(depsFor(tree, { writeFs: writer }), input);
    assert.equal(answer.refusal, undefined, `the shipped preset "${preset.id}" was refused: ${answer.refusal ?? "no reason given"}`);
    assert.ok(answer.presets.length > 0, "a preview of one preset still lists what is on offer, so the screen can switch without asking again");
    const document = answer.team as Record<string, unknown> | undefined;
    assert.ok(document !== undefined, `a known preset came back with no document: ${JSON.stringify(answer)}`);
    assert.deepEqual(document, copyPreset(preset), "the document is that preset's own team, every field of it, carrying the preset it came from");
    assert.deepEqual(document["members"], preset.team.members, "the roster the screen shows is the preset's roster, not a shortened one");
    assert.deepEqual(document["preset"], { id: preset.id, name: preset.name }, "the document records the preset it was copied from");
    (document["team"] as Record<string, unknown>)["name"] = "Renamed on the screen";
    assert.equal(presetById(preset.id)!.team.team.name, preset.team.team.name, "editing the previewed document changed the preset the plugin ships");
    assertWroteNothing(writer, tree);
    assert.deepEqual(posts, [], "a preview tells no panel to re-read a file that did not change");
  } finally {
    tree.remove();
  }
});

// An id nothing holds is the one case a preview answers with a sentence instead of a document. The
// reason is what the screen shows, so it has to arrive, and no document may arrive beside it.
test("a preview of a preset the plugin does not ship gives no document and says why", async () => {
  const tree = tempTree("agent-profiles-new-team-preview-");
  try {
    const writer = recordingWriteFs();
    const input: NewTeamPreviewInput = { presetId: "no-such-team" };
    const { answer, posts } = await pressPreview(depsFor(tree, { writeFs: writer }), input);
    assert.equal(answer.team, undefined, "a preset nobody ships was answered with a document to create");
    assert.ok(
      typeof answer.refusal === "string" && answer.refusal.trim() !== "",
      `an unknown preset was refused with nothing for the screen to show: ${JSON.stringify(answer)}`,
    );
    assertWroteNothing(writer, tree);
    assert.deepEqual(posts, [], "a refusal tells no panel to re-read a file that did not change");
  } finally {
    tree.remove();
  }
});

// `orca-ide plugin check` loads the worker to look at the plugin, and panels run under the check
// too. A preview puts nothing down, so the check is no reason to withhold the list; the write side
// is where the check has to bite, and that is `new-team-create.test.ts`.
test("a preview asked while Orca checks the plugin still lists the presets and touches no file", async () => {
  const tree = tempTree("agent-profiles-new-team-preview-");
  try {
    const writer = recordingWriteFs();
    const input: NewTeamPreviewInput = {};
    const { answer, posts } = await pressPreview(depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" }, writeFs: writer }), input);
    assert.deepEqual(
      answer.presets.map((preset) => preset.id),
      PRESETS.map((preset) => preset.id),
      "a plugin check left the screen with no presets to offer",
    );
    assertWroteNothing(writer, tree);
    assert.deepEqual(posts, [], "a preview tells no panel to re-read a file that did not change");
  } finally {
    tree.remove();
  }
});
