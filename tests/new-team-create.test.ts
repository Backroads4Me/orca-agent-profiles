// Creating a team from a preset the plugin ships: the write behind the screen's "New team" button.
//
// The preview says what would be written; this request is the moment bytes reach the disk, so a
// create is held to the same standard as every other write in the plugin. It creates and never
// replaces: it puts a file down where none was, and where anything already stands it declines and
// leaves those bytes alone. Every case is therefore measured three ways - the status the answer
// carries, the operations the injected writer was asked to perform, and what stands at the path
// afterwards. "Nothing was written" is read off `recordingWriteFs` and off the disk, never inferred
// from a status (amendment 50).
//
// The one refusal that may not speak about the file is a create whose write failed or could not be
// confirmed: the bytes may have arrived, or arrived and come back different, so the answer says the
// save went unconfirmed and promises nothing about what stands at the path. And the team-changed
// event follows `saved` alone, because a panel told to re-read a file that never appeared would go
// looking for a team that does not exist.
//
// The request is delivered the way Orca delivers it: to the handler `activateWorker` registered
// under the protocol's name, so whatever the handler does to the input on the way through the write
// is part of what is under test.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { TEAM_FILE_SUFFIX, fullPathRefusal } from "../src/shared/paths.ts";
import { codePresetProvider } from "../src/shared/preset-provider.ts";
import {
  CREATE_TEAM_REQUEST,
  FILE_LEFT_AS_IT_IS,
  TEAM_CHANGED_EVENT,
  type CreateTeamInput,
  type SetMemberResult,
} from "../src/shared/protocol.ts";
import { PRESETS, copyPreset } from "../src/shared/presets.ts";
import { activateWorker, type WorkerDeps } from "../src/worker/main.ts";
import { teamFileText } from "../src/worker/teams.ts";
import { checkAll } from "../tools/check-teams.ts";
import { mockOrca } from "./worker-host.ts";
import { faultedCreateFs, realReadFs, recordingWriteFs, type CreateFault, type RecordingWriteFs, type WriteRecord } from "./team-fixtures.ts";

function depsFor(tree: TempTree, overrides: Partial<WorkerDeps> = {}): WorkerDeps {
  return {
    // An empty env, not the process's: the plugin-check guard reads this object, and the test
    // process itself runs under `APS_TESTING`.
    env: {},
    cwd: tree.dir,
    // A directory of the plugin's own that no test writes into, so the `team.json` beside the
    // running file stays inert and every case answers from the aim it set.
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
 * Press "Create": deliver `input` to the registered create handler and return its answer with what
 * the worker posted to panels. The posts come back because `mockOrca` keeps them, which is the one
 * thing `askWorker` cannot hand over, and the handler is in the path either way.
 */
async function pressCreate(
  deps: WorkerDeps,
  input: unknown,
): Promise<{ answer: SetMemberResult; posts: { event: string; payload?: unknown }[] }> {
  const orca = mockOrca();
  const handle = activateWorker(orca.api, deps);
  await handle.refresh();
  const handler = orca.requests.get(CREATE_TEAM_REQUEST);
  assert.ok(handler !== undefined, "the worker registers no handler for the create-team request");
  // The preset is read through an asynchronous source, so the answer arrives as a promise whether
  // this handler awaits or not, and `await` answers both shapes the same way.
  return { answer: (await handler(input)) as SetMemberResult, posts: orca.posts };
}

/**
 * The files standing in one directory. A create that declined leaves no new file behind: nothing
 * put down, nothing replaced, and nothing left beside the target it turned down. The directories
 * the worker installs its own server, skill and CLI copies into come and go with the worker's own
 * check, so only file entries are compared.
 */
function filesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
}

/** Every byte operation the writer was asked to perform on a team-file name, wherever it aimed. */
function teamFileWrites(writer: RecordingWriteFs): WriteRecord[] {
  return writer.writes().filter((record) => record.path.endsWith(TEAM_FILE_SUFFIX));
}

/** Every `*.team.json` standing anywhere in the tree. */
function teamFilesIn(tree: TempTree): string[] {
  return readdirSync(tree.dir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(TEAM_FILE_SUFFIX));
}

/** The path a team answer is about, or `undefined` when it is about no file. */
function pathOf(answer: SetMemberResult): string | undefined {
  return "path" in answer.team ? answer.team.path : undefined;
}

/** What a refusal that wrote nothing looks like: no team file asked for, none on the disk, no post. */
function assertRefusedWithoutWriting(
  answer: SetMemberResult,
  posts: { event: string; payload?: unknown }[],
  writer: RecordingWriteFs,
  tree: TempTree,
  path: string,
  what: string,
): void {
  assert.equal(answer.status, "refused", `${what} was answered as a create: ${JSON.stringify(answer)}`);
  assert.equal(existsSync(path), false, `${what}: a file stands at the path the refused create named`);
  assert.deepEqual(teamFileWrites(writer), [], `${what}: the refused create asked for a team file anywhere`);
  assert.deepEqual(teamFilesIn(tree), [], `${what}: a refused create left a team file on the disk`);
  assert.deepEqual(posts, [], `${what}: a refusal tells no panel to re-read a file that did not appear`);
}

// The preset travels as data, so the file holds the preset's own team, every field of it, with the
// preset recorded as its origin, written the way a team file is written. The answer is the file
// re-read from disk, and one team-changed post follows it.
test("a create puts a copy of the preset at the path the request named", async () => {
  const tree = tempTree("agent-profiles-new-team-create-");
  try {
    const preset = PRESETS[0]!;
    const path = join(tree.dir, "review-crew.team.json");
    const input: CreateTeamInput = { presetId: preset.id, target: { path } };
    const { answer, posts } = await pressCreate(depsFor(tree, { writeFs: recordingWriteFs() }), input);
    assert.equal(answer.status, "saved", `the preset was not created at the path the request named: ${answer.reason ?? "no reason given"}`);
    const onDisk = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    assert.deepEqual(onDisk, copyPreset(preset), "the file holds the preset's own team, every field of it, carrying the preset it came from");
    assert.equal(readFileSync(path, "utf8"), teamFileText(onDisk), "the file is that document written the way a team file is written: two-space JSON and a trailing newline");
    assert.deepEqual(onDisk["preset"], { id: preset.id, name: preset.name }, "the file records the preset it was created from");
    assert.deepEqual(onDisk["members"], preset.team.members, "the file's roster is the preset's roster, fields no screen shows included");
    assert.equal(answer.team.state, "team", `a created file was not answered as the team it is: ${JSON.stringify(answer.team)}`);
    assert.equal(pathOf(answer), path, "the roster handed back is the new file's, read off the disk");
    assert.equal(posts.length, 1, "a saved create tells an open panel to re-read the new file, once");
    assert.equal(posts[0]?.event, TEAM_CHANGED_EVENT, "what a saved create posts is the team-changed event");
    assert.equal((posts[0]?.payload as { path?: string } | undefined)?.path, path, "the event names the new file, which is the file to re-read");
  } finally {
    tree.remove();
  }
});

// The starting values a new user is handed. The plugin ships no name, no bot and no runtime, so
// the file a create leaves behind carries nothing a person has to clear out before it works, and
// the plugin's own checker - the one `npm run teams` runs - calls it clean as it stands.
test("a team created from the preset has no lead bot, no lead name and every member blank", async () => {
  const tree = tempTree("agent-profiles-new-team-create-");
  try {
    const preset = PRESETS[0]!;
    const path = join(tree.dir, "first-team.team.json");
    const { answer } = await pressCreate(depsFor(tree, { writeFs: recordingWriteFs() }), { presetId: preset.id, target: { path } });
    assert.equal(answer.status, "saved", `the team was never created: ${answer.reason ?? "no reason given"}`);
    const onDisk = JSON.parse(readFileSync(path, "utf8")) as { lead: Record<string, unknown>; members: Record<string, unknown>[] };
    assert.equal("bot" in onDisk.lead, false, "the created file names no bot for the lead");
    assert.equal("name" in onDisk.lead, false, "and no name for the lead");
    assert.equal(onDisk.members.length > 0, true, "the created file has a roster to leave blank");
    for (const member of onDisk.members) {
      const named = String(member["name"]);
      assert.equal(member["agent"], "", `"${named}" names no agent`);
      assert.equal("model" in member, false, `"${named}" carries no model key at all`);
      assert.equal("effort" in member, false, `"${named}" carries no effort key at all`);
    }
    assert.equal(
      await checkAll({ localDir: tree.dir, presets: codePresetProvider() }),
      0,
      "the file a create leaves behind is one the plugin's own team checker refuses",
    );
  } finally {
    tree.remove();
  }
});

// `orca-ide plugin check` loads the worker to look at the plugin, and a create that reached the
// disk during a check would be changing the machine it was only asked to inspect (D29). The guard
// lives in the caller of every write path, so this request has to carry it itself.
test("a create under a plugin check is refused and puts no file down", async () => {
  const tree = tempTree("agent-profiles-new-team-create-");
  try {
    const preset = PRESETS[0]!;
    const path = join(tree.dir, "checked-crew.team.json");
    const writer = recordingWriteFs();
    const input: CreateTeamInput = { presetId: preset.id, target: { path } };
    const { answer, posts } = await pressCreate(depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" }, writeFs: writer }), input);
    assertRefusedWithoutWriting(answer, posts, writer, tree, path, "a plugin check");
  } finally {
    tree.remove();
  }
});

// A create writes one file, at one name the person chose. An input that names no such file, or
// names one the plugin could resolve to somewhere other than where the person meant, is refused
// outright rather than answered with a weaker write into whatever directory the worker happens to
// be standing in.
test("a create whose target is missing or not an absolute path is refused and writes nothing", async () => {
  const tree = tempTree("agent-profiles-new-team-create-");
  try {
    const preset = PRESETS[0]!;
    const writer = recordingWriteFs();
    const deps = depsFor(tree, { writeFs: writer });
    const cases: { what: string; input: unknown }[] = [
      { what: "a request with no target", input: { presetId: preset.id } },
      { what: "a target with no path", input: { presetId: preset.id, target: {} } },
    ];
    for (const one of cases) {
      const { answer, posts } = await pressCreate(deps, one.input);
      assert.equal(answer.status, "refused", `${one.what} was answered as a create: ${JSON.stringify(answer)}`);
      assert.deepEqual(teamFileWrites(writer), [], `${one.what}: the refused create asked for a team file anywhere`);
      assert.deepEqual(posts, [], `${one.what}: a refusal tells no panel to re-read a file that did not appear`);
    }
    assert.deepEqual(teamFilesIn(tree), [], "no case wrote a team file, in the tree or into the working directory");
    assert.equal(existsSync(join(tree.dir, "relative-crew.team.json")), false, "a relative name did not become a file under the working directory");
  } finally {
    tree.remove();
  }
});

// The name is what every other team tool opens, checks and edits. A file created under a name no
// team tool will ever reach is a team the owner is left holding, so the name rule is a write gate
// here as it is on the save path.
test("a create whose name does not end in the team file suffix is refused and writes nothing", async () => {
  const tree = tempTree("agent-profiles-new-team-create-");
  try {
    const preset = PRESETS[0]!;
    const path = join(tree.dir, "notes.json");
    const writer = recordingWriteFs();
    const input: CreateTeamInput = { presetId: preset.id, target: { path } };
    const { answer, posts } = await pressCreate(depsFor(tree, { writeFs: writer }), input);
    assertRefusedWithoutWriting(answer, posts, writer, tree, path, "a name that does not end in the team file suffix");
  } finally {
    tree.remove();
  }
});

// A preset nobody ships has no bytes to write, and guessing one would invent a roster the owner
// never chose. The refusal says which id has no answer; the path stays empty.
test("a create from a preset the plugin does not ship is refused and puts no file down", async () => {
  const tree = tempTree("agent-profiles-new-team-create-");
  try {
    const path = join(tree.dir, "ghost-crew.team.json");
    const writer = recordingWriteFs();
    const input: CreateTeamInput = { presetId: "no-such-team", target: { path } };
    const { answer, posts } = await pressCreate(depsFor(tree, { writeFs: writer }), input);
    assertRefusedWithoutWriting(answer, posts, writer, tree, path, "an unknown preset");
    assert.ok(
      typeof answer.reason === "string" && answer.reason.includes("no-such-team"),
      `the refusal did not name the preset the request asked for: ${answer.reason ?? "no reason given"}`,
    );
  } finally {
    tree.remove();
  }
});

// A create creates. Whatever stands at the path - a team file someone wrote, a file of any other
// kind, or a folder - is left standing, because a preset is never a licence to replace what is
// already there. The exclusive open is what establishes this, so the bytes are the proof.
test("a create where something already stands at the path is refused and those bytes stay", async () => {
  const tree = tempTree("agent-profiles-new-team-create-");
  try {
    const preset = PRESETS[0]!;
    const standing = '{"team": "written by the owner"}\n';
    const file = tree.write("crew.team.json", standing);
    const writer = recordingWriteFs();
    const filesBefore = filesIn(tree.dir);
    const input: CreateTeamInput = { presetId: preset.id, target: { path: file } };
    const { answer, posts } = await pressCreate(depsFor(tree, { writeFs: writer }), input);
    assert.equal(answer.status, "refused", `something already stood at the path and the create replaced it: ${JSON.stringify(answer)}`);
    assert.equal(readFileSync(file, "utf8"), standing, "the bytes that were there before the create are the bytes there after it");
    assert.deepEqual(filesIn(tree.dir), filesBefore, "the folder holds the entries it held before the create: nothing new was put down beside the file it declined");
    assert.deepEqual(posts, [], "a refusal tells no panel to re-read a file that did not change");

    // A folder is not an empty path either, and nothing may be created inside it or over it.
    const folder = join(tree.dir, "subdir.team.json");
    mkdirSync(folder, { recursive: true });
    const folderFiles = filesIn(tree.dir);
    const folderAnswer = (await pressCreate(depsFor(tree, { writeFs: writer }), { presetId: preset.id, target: { path: folder } })).answer;
    assert.equal(folderAnswer.status, "refused", `a folder stood at the path and the create answered it as a team file: ${JSON.stringify(folderAnswer)}`);
    assert.equal(statSync(folder).isDirectory(), true, "the folder still stands where it stood");
    assert.deepEqual(readdirSync(folder), [], "nothing was created inside the folder");
    assert.deepEqual(filesIn(tree.dir), folderFiles, "and nothing was created beside the folder either");
    assert.deepEqual(posts, [], "a refusal tells no panel to re-read a file that did not change");
  } finally {
    tree.remove();
  }
});

// The one refusal that may not speak about the file: the bytes may never have arrived, or arrived
// and come back different, so the answer says the create went unconfirmed and promises nothing
// about what stands at the path. The fault goes into the writer's create step, because a write that
// reports success and puts nothing at the name is what a failing disk does.
test("a create whose write failed or could not be confirmed is refused and promises nothing about the path", async () => {
  const faults: { what: string; fault: CreateFault }[] = [
    { what: "a write that died partway, leaving bytes", fault: { at: "write", keep: "partial", message: "the disk filled up" } },
    { what: "a create whose mode step threw after the bytes landed", fault: { at: "mode", message: "the permission bits could not be set" } },
  ];
  for (const one of faults) {
    const tree = tempTree("agent-profiles-new-team-create-");
    try {
      const preset = PRESETS[0]!;
      const path = join(tree.dir, "crew.team.json");
      const input: CreateTeamInput = { presetId: preset.id, target: { path } };
      const { answer, posts } = await pressCreate(depsFor(tree, { writeFs: faultedCreateFs(path, one.fault) }), input);
      assert.equal(answer.status, "refused", `${one.what} was reported as a create that saved: ${JSON.stringify(answer)}`);
      assert.ok(
        !(answer.reason ?? "").includes(FILE_LEFT_AS_IT_IS),
        `${one.what}: a create whose bytes may be on the disk promised the path was left exactly as it is: ${answer.reason ?? "no reason given"}`,
      );
      assert.deepEqual(posts, [], `${one.what}: a create that never landed tells no panel to re-read a file that may not exist`);
    } finally {
      tree.remove();
    }
  }
});

// The slice's own finish line: `npm run teams` runs `checkAll` over the shipped presets and the
// folder of team files, and a file the create leaves behind has to pass it. A team the plugin's own
// checker refuses is not a team a lead can be dispatched from.
test("the file a create leaves behind passes the plugin's own team checker", async () => {
  const tree = tempTree("agent-profiles-new-team-create-");
  try {
    const preset = PRESETS[0]!;
    const path = join(tree.dir, "crew.team.json");
    const input: CreateTeamInput = { presetId: preset.id, target: { path } };
    const { answer } = await pressCreate(depsFor(tree, { writeFs: recordingWriteFs() }), input);
    assert.equal(answer.status, "saved", `there is no created file to check: ${answer.reason ?? "no reason given"}`);
    assert.equal(existsSync(path), true, "the created file is where the request aimed it");
    assert.equal(await checkAll({ localDir: tree.dir, presets: codePresetProvider() }), 0, "the created file did not pass `npm run teams`");
  } finally {
    tree.remove();
  }
});

// The reason a refused path earns is the shared rule's own sentence, because the hint under the
// screen's box asks that same rule before it promises a file: what a person reads under the box
// is what the press answers back, word for word.
test("a create refuses a path the shared rule turns down, in the rule's own sentence", async () => {
  const tree = tempTree("agent-profiles-new-team-create-");
  try {
    const preset = PRESETS[0]!;
    for (const path of ["crews/relative-crew.team.json", "./x", "~/teams/alpha.team.json"]) {
      const writer = recordingWriteFs();
      const { answer, posts } = await pressCreate(depsFor(tree, { writeFs: writer }), { presetId: preset.id, target: { path } });
      assert.equal(answer.status, "refused", `"${path}" was answered as a create: ${JSON.stringify(answer)}`);
      assert.equal(answer.reason, fullPathRefusal(path), `the create did not answer "${path}" with the sentence the hint quotes`);
      assert.deepEqual(teamFileWrites(writer), [], `"${path}": the refused create asked for a team file anywhere`);
      assert.deepEqual(posts, [], `"${path}": a refusal tells no panel to re-read a file that did not appear`);
    }
    assert.deepEqual(teamFilesIn(tree), [], "no case wrote a team file, in the tree or into the working directory");
  } finally {
    tree.remove();
  }
});

// A path that is absolute only on another host names no file here: the create resolves its target
// with the host's own `node:path`, so on a POSIX box `C:\teams\alpha.team.json` is one file whose
// name is full of backslashes, and the resolution puts it inside `cwd`, the folder the worker
// stands in. What the screen promises therefore has to be a subset of what the worker's host
// accepts, and the worker decides with the same authority it writes by.
test("a create refuses a path that is absolute only on another host and writes nothing", async () => {
  const tree = tempTree("agent-profiles-new-team-create-");
  try {
    const preset = PRESETS[0]!;
    for (const path of ["C:\\teams\\alpha.team.json", "\\\\server\\share\\alpha.team.json"]) {
      const writer = recordingWriteFs();
      const { answer, posts } = await pressCreate(depsFor(tree, { writeFs: writer }), { presetId: preset.id, target: { path } });
      assert.equal(answer.status, "refused", `"${path}" is not an absolute path on this host, yet it was answered as a create: ${JSON.stringify(answer)}`);
      assert.equal(answer.reason, fullPathRefusal(path), `the create did not answer "${path}" with the sentence the hint quotes`);
      assert.deepEqual(teamFileWrites(writer), [], `"${path}": the refused create asked for a team file anywhere`);
      assert.deepEqual(posts, [], `"${path}": a refusal tells no panel to re-read a file that did not appear`);
      assert.equal(existsSync(join(tree.dir, path)), false, `"${path}": no file stands under the working directory by that name`);
    }
    assert.deepEqual(teamFilesIn(tree), [], "no case wrote a team file, in the tree or into the working directory");
  } finally {
    tree.remove();
  }
});
