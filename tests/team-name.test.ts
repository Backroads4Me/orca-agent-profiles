// Naming a team instead of typing a path: the panel asks for a name, and the plugin finds the file.
//
// The owner's ask is one line: the panel should only require the team name, and the extension and
// the location should be derived and added. Slice S4 of `dev-docs/plan.md` carries it. The contract
// is fixed, and this file is what an implementation is written against:
//
//   - A value a person types into the panel's Team file box that holds no "/" and does not end in
//     ".team.json" is a team name. Every other value is a path and keeps the rule it has today.
//   - A name stands for `<home>/.agents/teams/<slug>.team.json`, where the slug is the trimmed name
//     in lower case, with each run of characters outside a-z and 0-9 turned into one "-", and no
//     "-" at either end. A name whose slug is empty is refused.
//   - `createTeam` with a name puts the preset's copy at that file, making the folder on the way,
//     and writes the trimmed name into `team.name`. With a path it keeps the preset's own name.
//   - `teamStatus`, `teamDocument` and `saveDocument` given a name act on that same file.
//   - Every answer carries the full path of the file.
//
// The slug rule is spelled out again in `slugOf` rather than imported from the plugin's own helper,
// so the rule is measured against the contract rather than against the code that implements it.
//
// Every case runs against a home of its own: `roots.home` is a directory this file makes, so
// nothing reaches the `.agents` folder of the machine running the test. A refusal that claims to
// have written nothing is read off the injected `WriteFs` and off the disk, never inferred from the
// status, and an answer that claims a file is read off the path it names.
//
// Each request is delivered the way Orca delivers it: to the handler `activateWorker` registered
// under the protocol's name, so whatever the handler does with the typed text on its way to the
// disk is part of what is under test here.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";

import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { TEAM_FILE_SUFFIX } from "../src/shared/paths.ts";
import {
  CREATE_TEAM_REQUEST,
  SAVE_DOCUMENT_REQUEST,
  TEAM_CHANGED_EVENT,
  TEAM_DOCUMENT_REQUEST,
  TEAM_STATUS_REQUEST,
  type CreateTeamInput,
  type SaveDocumentInput,
  type SetMemberResult,
  type TeamAnswer,
  type TeamDocumentAnswer,
} from "../src/shared/protocol.ts";
import { PRESETS, copyPreset } from "../src/shared/presets.ts";
import { activateWorker, type WorkerDeps } from "../src/worker/main.ts";
import { fileHash } from "../src/worker/save-team.ts";
import { teamFileText } from "../src/worker/teams.ts";
import { mockOrca } from "./worker-host.ts";
import { realReadFs, recordingWriteFs, validTeam, validTeamText, type RecordingWriteFs } from "./team-fixtures.ts";

/** The folder a name stands in, under the home the worker was handed. */
function teamsDir(home: string): string {
  return join(home, ".agents", "teams");
}

/**
 * The contract's slug rule, written out here: the trimmed name in lower case, each run of characters
 * outside a-z and 0-9 becoming one "-", and no "-" at either end.
 */
function slugOf(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "");
}

/** The one file a name stands for. */
function derivedPath(home: string, name: string): string {
  return join(teamsDir(home), `${slugOf(name)}${TEAM_FILE_SUFFIX}`);
}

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

type Posted = { event: string; payload?: unknown };

/**
 * Press a panel's button: deliver `input` to the handler the worker registered under `request`, and
 * hand back its answer with what the worker posted to panels. The answer is awaited because the
 * create reads its preset through an asynchronous source and the other three answer at once;
 * `await` takes both shapes the same way.
 */
async function press<Answer>(
  deps: WorkerDeps,
  request: string,
  input: unknown,
): Promise<{ answer: Answer; posts: Posted[] }> {
  const orca = mockOrca();
  const handle = activateWorker(orca.api, deps);
  await handle.refresh();
  const handler = orca.requests.get(request);
  assert.ok(handler !== undefined, `the worker registers no handler for ${request}`);
  return { answer: (await handler(input)) as Answer, posts: orca.posts };
}

/** Put a team file at the path a name stands for, making the folder, and say where it is. */
function seedTeamFile(home: string, name: string, text: string): string {
  const path = derivedPath(home, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

/** The files standing in one directory, or none where no directory stands. */
function filesIn(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
}

/** Every `*.team.json` standing anywhere in the tree, by path relative to the tree. */
function teamFilesIn(tree: TempTree): string[] {
  return readdirSync(tree.dir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(TEAM_FILE_SUFFIX))
    .sort();
}

/** Every byte operation the writer was asked to perform on a team file, wherever it aimed. */
function teamFileWrites(writer: RecordingWriteFs): { op: string; path: string }[] {
  return writer.writes().filter((record) => record.path.endsWith(TEAM_FILE_SUFFIX));
}

/** The path a status answer is about, or `undefined` when it is about no file. */
function pathOfTeam(answer: TeamAnswer): string | undefined {
  return "path" in answer ? answer.path : undefined;
}

/** The path a write answer is about, which is the path of the team it hands back. */
function pathOfResult(answer: SetMemberResult): string | undefined {
  return pathOfTeam(answer.team);
}

/** The team name a status answer carries, or `undefined` when it carries no team. */
function nameIn(answer: TeamAnswer): string | undefined {
  return answer.state === "team" ? answer.team : undefined;
}

// The name is the whole of what the person has to type: the folder, the slug and the extension are
// the plugin's. The file it makes is the preset's own team, every field of it, carrying the preset
// it came from, with one thing changed: `team.name` says what the person typed, trimmed.
test("a team name creates the file the plugin derives under the home directory", async () => {
  const tree = tempTree("agent-profiles-team-name-");
  try {
    const preset = PRESETS[0]!;
    const name = "  Review Crew  ";
    const file = derivedPath(tree.dir, name);
    const writer = recordingWriteFs();
    assert.equal(existsSync(teamsDir(tree.dir)), false, "no teams folder stands before the create is asked for one");

    const { answer, posts } = await press<SetMemberResult>(depsFor(tree, { writeFs: writer }), CREATE_TEAM_REQUEST, {
      presetId: preset.id,
      target: { path: name },
    } satisfies CreateTeamInput);

    assert.equal(answer.status, "saved", `a name did not create a team: ${JSON.stringify(answer)}`);
    assert.equal(existsSync(teamsDir(tree.dir)), true, "the create made the folder its file lives in");
    assert.equal(statSync(teamsDir(tree.dir)).isDirectory(), true, "what the create made at the teams path is a folder");
    assert.equal(existsSync(file), true, `the name reached a file at ${file}`);

    const written = { ...copyPreset(preset), team: { ...copyPreset(preset).team, name: name.trim() } };
    const onDisk = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    assert.deepEqual(onDisk, written, "the file is the preset's own team, every field of it, with the trimmed name the person typed");
    assert.equal(readFileSync(file, "utf8"), teamFileText(written), "the file is that document written the way a team file is written");
    assert.equal(answer.team.state, "team", `the new file was not answered as the team it is: ${JSON.stringify(answer.team)}`);
    assert.equal(nameIn(answer.team), name.trim(), "the roster handed back is the new file's, carrying the name that was typed");
    assert.equal(pathOfResult(answer), file, "the answer carries the full path of the file it created");
    assert.deepEqual(
      posts,
      [{ event: TEAM_CHANGED_EVENT, payload: { path: file, reason: "saved" } }],
      "a saved create tells an open panel to re-read the file it made, by its full path",
    );
    assert.deepEqual(teamFilesIn(tree), [relative(tree.dir, file)], "the create left one team file in the tree, at the derived path and nowhere else");
  } finally {
    tree.remove();
  }
});

// The name says nothing about where the file lives, so the answer can only come from the home the
// worker was handed. A create that slugged the name and then resolved it against the working
// directory would put the owner's team wherever Orca happened to fork the worker.
test("a name is resolved under the home directory the worker was handed, not the working directory", async () => {
  const tree = tempTree("agent-profiles-team-name-");
  try {
    const preset = PRESETS[0]!;
    const home = join(tree.dir, "owner-home");
    const name = "Review Crew";
    const file = derivedPath(home, name);
    const writer = recordingWriteFs();
    const deps = depsFor(tree, { writeFs: writer, roots: { home, orcaRoot: join(home, ".orca") } });

    const { answer } = await press<SetMemberResult>(deps, CREATE_TEAM_REQUEST, {
      presetId: preset.id,
      target: { path: name },
    } satisfies CreateTeamInput);

    assert.equal(answer.status, "saved", `a name did not create a team: ${JSON.stringify(answer)}`);
    assert.equal(existsSync(file), true, "the name became a file under the home directory the worker was handed");
    assert.equal(pathOfResult(answer), file, "the answer names that file by its full path");
    assert.deepEqual(teamFilesIn(tree), [relative(tree.dir, file)], "no team file was put anywhere else in the tree");
  } finally {
    tree.remove();
  }
});

// The other half of the rule: a path is still a path. A file named by its whole path keeps the name
// the preset carries, because nothing in a path of that shape asks for a name of its own, and the
// plugin derives nothing behind it.
test("a create aimed at a path keeps the preset's own team name and derives no file", async () => {
  const tree = tempTree("agent-profiles-team-name-");
  try {
    const preset = PRESETS[0]!;
    const file = join(tree.dir, "reference-team.team.json");
    const writer = recordingWriteFs();

    const { answer } = await press<SetMemberResult>(depsFor(tree, { writeFs: writer }), CREATE_TEAM_REQUEST, {
      presetId: preset.id,
      target: { path: file },
    } satisfies CreateTeamInput);

    assert.equal(answer.status, "saved", `a create aimed at a path did not write it: ${JSON.stringify(answer)}`);
    const onDisk = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const team = onDisk["team"] as Record<string, unknown>;
    assert.equal(team["name"], copyPreset(preset).team.name, "the file holds the name the preset carries, not one drawn from the file's own name");
    assert.equal(pathOfResult(answer), file, "the answer carries the full path of the file the request named");
    assert.equal(existsSync(teamsDir(tree.dir)), false, "a create aimed at a path made no teams folder");
    assert.deepEqual(teamFilesIn(tree), ["reference-team.team.json"], "the only team file in the tree is the one the request aimed at");
  } finally {
    tree.remove();
  }
});

// What is not a name is a path, and the two spellings that decide it are the slash and the suffix.
// A value with neither is a name whatever it says; a value with the suffix names a file even when it
// carries no slash, and is read and refused exactly as a path is today.
test("a value that ends in the team file suffix is the path it spells, not a name", async () => {
  const tree = tempTree("agent-profiles-team-name-");
  try {
    const preset = PRESETS[0]!;
    const typed = "crew.team.json";
    const file = tree.write(typed, validTeamText({ team: { name: "The file beside the working directory" } }));

    const status = await press<TeamAnswer>(depsFor(tree), TEAM_STATUS_REQUEST, { target: { path: typed } });
    assert.equal(status.answer.state, "team", `a file named by its own name was not read: ${JSON.stringify(status.answer)}`);
    assert.equal(pathOfTeam(status.answer), file, "the file the value spells was read, and no folder was derived behind it");
    assert.equal(nameIn(status.answer), "The file beside the working directory", "the roster shown is the one that file holds");

    // The same spelling on the write side is still a path: relative, so it names no one file, and a
    // create that had read it as a name would have derived a folder for it.
    const writer = recordingWriteFs();
    const created = await press<SetMemberResult>(depsFor(tree, { writeFs: writer }), CREATE_TEAM_REQUEST, {
      presetId: preset.id,
      target: { path: typed },
    } satisfies CreateTeamInput);
    assert.equal(created.answer.status, "refused", `a value spelling a file name was treated as a name and answered as a create: ${JSON.stringify(created.answer)}`);
    assert.deepEqual(teamFileWrites(writer), [], "the refused create asked for a team file anywhere");
    assert.equal(existsSync(teamsDir(tree.dir)), false, "a value ending in the team file suffix derived no teams folder");
    assert.deepEqual(teamFilesIn(tree), [typed], "the only team file in the tree is the one that was already there");
    assert.deepEqual(created.posts, [], "a refusal tells no panel to re-read a file that did not appear");
  } finally {
    tree.remove();
  }
});

// A slash makes a path whatever follows it, and the rule a path is held to stays in place: a name
// outside the team file's own ending is not written to, because no team tool would ever open it.
test("a value with a slash is a path, and a path that is not a team file's name is still refused", async () => {
  const tree = tempTree("agent-profiles-team-name-");
  try {
    const preset = PRESETS[0]!;
    const file = join(tree.dir, "notes.json");
    const writer = recordingWriteFs();

    const { answer, posts } = await press<SetMemberResult>(depsFor(tree, { writeFs: writer }), CREATE_TEAM_REQUEST, {
      presetId: preset.id,
      target: { path: file },
    } satisfies CreateTeamInput);

    assert.equal(answer.status, "refused", `a path that is not a team file's name was written to: ${JSON.stringify(answer)}`);
    assert.equal(existsSync(file), false, "no file stands at the path the refused create named");
    assert.deepEqual(teamFileWrites(writer), [], "the refused create asked for a team file anywhere");
    assert.deepEqual(teamFilesIn(tree), [], "the refused create left no team file behind");
    assert.deepEqual(posts, [], "a refusal tells no panel to re-read a file that did not appear");
  } finally {
    tree.remove();
  }
});

// The three requests that read and save a file take the same name the create did, and all three act
// on the one file: the status answer, the editor's document, and the save's bytes.
test("team status given a name answers for the derived file", async () => {
  const tree = tempTree("agent-profiles-team-name-");
  try {
    const name = "Review Crew";
    const file = seedTeamFile(tree.dir, name, validTeamText({ team: { name: "What the file says it is" } }));

    const { answer } = await press<TeamAnswer>(depsFor(tree), TEAM_STATUS_REQUEST, { target: { path: name } });

    assert.equal(answer.state, "team", `a name did not reach the file it stands for: ${JSON.stringify(answer)}`);
    assert.equal(pathOfTeam(answer), file, "the answer carries the full path of the derived file");
    assert.equal(nameIn(answer), "What the file says it is", "the roster shown is the one the file holds, not one drawn from the name");
  } finally {
    tree.remove();
  }
});

// The editor edits the owner's bytes, so the document behind a name is those bytes as they stand and
// the hash of them, which is the hash the save is checked against afterwards.
test("the editor's document for a name is the derived file's own bytes", async () => {
  const tree = tempTree("agent-profiles-team-name-");
  try {
    const name = "Review Crew";
    // Spaced four ways rather than the two the save path renders with, so a document rendered from
    // the team the plugin read is caught rather than passed off as the file's text.
    const text = `${JSON.stringify(validTeam(), null, 4)}\n`;
    const file = seedTeamFile(tree.dir, name, text);

    const { answer } = await press<TeamDocumentAnswer>(depsFor(tree), TEAM_DOCUMENT_REQUEST, { target: { path: name } });

    assert.equal(answer.state, "document", `a name did not hand over the file's document: ${JSON.stringify(answer)}`);
    assert.equal(answer.state === "document" ? answer.path : undefined, file, "the document carries the full path of the derived file");
    assert.equal(answer.state === "document" ? answer.text : undefined, text, "the text is the file exactly as it stands, spacing included");
    assert.equal(answer.state === "document" ? answer.hash : undefined, fileHash(text), "the hash is the digest of those very bytes");
  } finally {
    tree.remove();
  }
});

// The save takes the same name and writes the same file, and it is the file the panels are then told
// to re-read: a save that wrote the derived file while naming another would leave every open panel
// drawing a file nobody wrote.
test("a save given a name writes the derived file and names it to the panels", async () => {
  const tree = tempTree("agent-profiles-team-name-");
  try {
    const name = "Review Crew";
    const standing = validTeamText();
    const file = seedTeamFile(tree.dir, name, standing);
    const doc = validTeam({ team: { name: "Renamed crew" } });
    const writer = recordingWriteFs();

    const { answer, posts } = await press<SetMemberResult>(depsFor(tree, { writeFs: writer }), SAVE_DOCUMENT_REQUEST, {
      baseHash: fileHash(standing),
      doc,
      target: { path: name },
    } satisfies SaveDocumentInput);

    assert.equal(answer.status, "saved", `a save aimed at a name did not write the file it stands for: ${JSON.stringify(answer)}`);
    assert.equal(readFileSync(file, "utf8"), teamFileText(doc), "the derived file holds the document the request carried");
    assert.equal(answer.team.state, "team", `the saved file was not answered as the team it is: ${JSON.stringify(answer.team)}`);
    assert.equal(pathOfResult(answer), file, "the answer carries the full path of the file it wrote");
    assert.deepEqual(teamFileWrites(writer).map((record) => record.path), [file], "the only team file the writer was asked for is the derived one");
    assert.deepEqual(teamFilesIn(tree), [relative(tree.dir, file)], "the save left one team file in the tree, at the derived path");
    assert.deepEqual(
      posts,
      [{ event: TEAM_CHANGED_EVENT, payload: { path: file, reason: "saved" } }],
      "open panels are told to re-read the file that changed, by its full path",
    );
  } finally {
    tree.remove();
  }
});

// A create creates. The file a name stands for may already hold a team someone wrote, and the
// preset is no licence to replace it: the bytes stay, nothing new appears beside them, and the
// refusal is about that file, which is the file the panel is showing.
test("a create whose derived file already stands is refused and those bytes stay", async () => {
  const tree = tempTree("agent-profiles-team-name-");
  try {
    const preset = PRESETS[0]!;
    const name = "Review Crew";
    const standing = validTeamText({ team: { name: "Written by the owner" } });
    const file = seedTeamFile(tree.dir, name, standing);
    const filesBefore = filesIn(teamsDir(tree.dir));
    const writer = recordingWriteFs();

    const { answer, posts } = await press<SetMemberResult>(depsFor(tree, { writeFs: writer }), CREATE_TEAM_REQUEST, {
      presetId: preset.id,
      target: { path: name },
    } satisfies CreateTeamInput);

    assert.equal(answer.status, "refused", `something already stood at the derived path and the create replaced it: ${JSON.stringify(answer)}`);
    assert.equal(readFileSync(file, "utf8"), standing, "the bytes that were there before the create are the bytes there after it");
    assert.deepEqual(filesIn(teamsDir(tree.dir)), filesBefore, "nothing new was put down beside the file it declined");
    assert.deepEqual(teamFileWrites(writer), [], "the refused create asked for a team file anywhere");
    assert.equal(answer.team.state, "team", `the refusal is shown beside the file it declined: ${JSON.stringify(answer.team)}`);
    assert.equal(pathOfResult(answer), file, "the refusal names the derived file by its full path");
    assert.equal(nameIn(answer.team), "Written by the owner", "the team handed back is the one already there, not the preset's");
    assert.deepEqual(posts, [], "a refusal tells no panel to re-read a file that did not change");
  } finally {
    tree.remove();
  }
});

// One name, however it is spelled, is one file: case, spacing and the characters between the words
// carry no meaning, so the person who types the crew's name twice gets told the team is there
// already rather than being handed a second file beside it.
test("names that differ only in case and spacing reach one file", async () => {
  const tree = tempTree("agent-profiles-team-name-");
  try {
    const preset = PRESETS[0]!;
    const spellings = ["Review Crew", "  review   crew  ", "REVIEW-CREW", "review.crew"];
    const first = spellings[0]!;
    const file = derivedPath(tree.dir, first);

    const opened = await press<SetMemberResult>(depsFor(tree, { writeFs: recordingWriteFs() }), CREATE_TEAM_REQUEST, {
      presetId: preset.id,
      target: { path: first },
    } satisfies CreateTeamInput);
    assert.equal(opened.answer.status, "saved", `the first spelling did not create the team: ${JSON.stringify(opened.answer)}`);
    assert.equal(existsSync(file), true, "the first spelling put its file at the derived path");
    const bytes = readFileSync(file, "utf8");

    const writer = recordingWriteFs();
    for (const spelling of spellings.slice(1)) {
      const again = await press<SetMemberResult>(depsFor(tree, { writeFs: writer }), CREATE_TEAM_REQUEST, {
        presetId: preset.id,
        target: { path: spelling },
      } satisfies CreateTeamInput);
      assert.equal(again.answer.status, "refused", `${spelling} reached another file than ${first} and created a second team`);
      assert.equal(pathOfResult(again.answer), file, `${spelling} is refused as a file that stands at the first spelling's path`);

      const status = (await press<TeamAnswer>(depsFor(tree), TEAM_STATUS_REQUEST, { target: { path: spelling } })).answer;
      assert.equal(pathOfTeam(status), file, `${spelling} reads the file the first spelling created`);
    }

    assert.equal(readFileSync(file, "utf8"), bytes, "the bytes the first create put down are the bytes there after every later spelling");
    assert.deepEqual(teamFileWrites(writer), [], "no later spelling asked the writer for a team file");
    assert.deepEqual(teamFilesIn(tree), [relative(tree.dir, file)], "the four spellings are one file");
  } finally {
    tree.remove();
  }
});

// A name that carries nothing usable has no file to stand for. `*.team.json` is how every team tool
// finds a team, so a slug of nothing is refused outright rather than answered with a hidden file
// nobody will ever be able to open.
test("a name whose slug is empty is refused and puts nothing down", async () => {
  const preset = PRESETS[0]!;
  for (const name of ["!!!", "---", "..", ".. ..", "."]) {
    const tree = tempTree("agent-profiles-team-name-");
    try {
      const writer = recordingWriteFs();
      const { answer, posts } = await press<SetMemberResult>(depsFor(tree, { writeFs: writer }), CREATE_TEAM_REQUEST, {
        presetId: preset.id,
        target: { path: name },
      } satisfies CreateTeamInput);

      assert.equal(answer.status, "refused", `the name "${name}" was answered as a create: ${JSON.stringify(answer)}`);
      assert.equal(existsSync(join(teamsDir(tree.dir), TEAM_FILE_SUFFIX)), false, `"${name}" became a file named ${TEAM_FILE_SUFFIX}`);
      assert.deepEqual(teamFileWrites(writer), [], `"${name}": the refused create asked for a team file anywhere`);
      assert.deepEqual(teamFilesIn(tree), [], `"${name}": the refused create left a team file on the disk`);
      assert.deepEqual(posts, [], `"${name}": a refusal tells no panel to re-read a file that did not appear`);
    } finally {
      tree.remove();
    }
  }
});

// A name is typed text, so it can be made of the characters a path is made of. Whatever it says, the
// only place it can put a file is the teams folder under the home the test made: a name is never
// read as a direction to somewhere else, and a name with nothing left in it writes nothing at all.
test("a name never puts a file outside the teams folder", async () => {
  const tree = tempTree("agent-profiles-team-name-");
  try {
    const preset = PRESETS[0]!;
    const writer = recordingWriteFs();

    for (const name of ["..", "...", ".. ..", "."]) {
      const { answer } = await press<SetMemberResult>(depsFor(tree, { writeFs: writer }), CREATE_TEAM_REQUEST, {
        presetId: preset.id,
        target: { path: name },
      } satisfies CreateTeamInput);
      assert.equal(answer.status, "refused", `the name "${name}" was answered as a create: ${JSON.stringify(answer)}`);
    }

    // A name made of dots around usable letters keeps those letters and loses the dots, and the file
    // it stands for is a file of the teams folder like any other.
    const hidden = await press<SetMemberResult>(depsFor(tree, { writeFs: writer }), CREATE_TEAM_REQUEST, {
      presetId: preset.id,
      target: { path: ".hidden." },
    } satisfies CreateTeamInput);
    assert.equal(hidden.answer.status, "saved", `the name ".hidden." did not create its team: ${JSON.stringify(hidden.answer)}`);
    assert.equal(pathOfResult(hidden.answer), join(teamsDir(tree.dir), `hidden${TEAM_FILE_SUFFIX}`), "the file lands inside the teams folder");

    const outside = writer.writes().filter((record) => record.path !== tree.dir && !record.path.startsWith(`${tree.dir}/`));
    assert.deepEqual(outside, [], "every write the worker asked for stayed inside the tree the test made");
    assert.deepEqual(
      teamFilesIn(tree),
      [join(".agents", "teams", `hidden${TEAM_FILE_SUFFIX}`)],
      "the only team file anywhere under the temporary home is the one inside the teams folder",
    );
  } finally {
    tree.remove();
  }
});

// `orca-ide plugin check` loads the worker to look at the plugin, and a run that named files by
// name rather than by path would otherwise be the one route that changed the machine it was only
// asked to inspect (D29). The guard lives in each write path, so both of the plugin's writes are
// asked here with a name in the box.
test("a plugin check writes nothing for a name, on either side of the panel", async () => {
  const preset = PRESETS[0]!;
  const name = "Review Crew";

  const created = tempTree("agent-profiles-team-name-");
  try {
    const writer = recordingWriteFs();
    const { answer, posts } = await press<SetMemberResult>(
      depsFor(created, { env: { ORCA_PLUGIN_CHECK: "1" }, writeFs: writer }),
      CREATE_TEAM_REQUEST,
      { presetId: preset.id, target: { path: name } } satisfies CreateTeamInput,
    );
    assert.equal(answer.status, "refused", `a plugin check created a team: ${JSON.stringify(answer)}`);
    assert.equal(existsSync(teamsDir(created.dir)), false, "a plugin check made no teams folder");
    assert.deepEqual(teamFileWrites(writer), [], "a plugin check asked the writer for a team file");
    assert.deepEqual(teamFilesIn(created), [], "a plugin check left a team file on the disk");
    assert.deepEqual(posts, [], "a refusal tells no panel to re-read a file that did not appear");
  } finally {
    created.remove();
  }

  const saved = tempTree("agent-profiles-team-name-");
  try {
    const standing = validTeamText();
    const file = seedTeamFile(saved.dir, name, standing);
    const writer = recordingWriteFs();
    const { answer, posts } = await press<SetMemberResult>(
      depsFor(saved, { env: { ORCA_PLUGIN_CHECK: "1" }, writeFs: writer }),
      SAVE_DOCUMENT_REQUEST,
      { baseHash: fileHash(standing), doc: validTeam({ team: { name: "Renamed crew" } }), target: { path: name } } satisfies SaveDocumentInput,
    );
    assert.equal(answer.status, "refused", `a plugin check saved a team document: ${JSON.stringify(answer)}`);
    assert.equal(readFileSync(file, "utf8"), standing, "the file the check refused to save holds the bytes it held before it ran");
    assert.deepEqual(teamFileWrites(writer), [], "a plugin check asked the writer for a team file");
    assert.deepEqual(posts, [], "a refusal tells no panel to re-read a file that did not change");
  } finally {
    saved.remove();
  }
});
