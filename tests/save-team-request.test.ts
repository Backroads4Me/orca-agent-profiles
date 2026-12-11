// Saving a whole team document: the request the panel's Confirm press makes before it installs.
//
// The editor hands the worker the document it is showing together with the hash of the bytes
// it read, and the worker answers whether those bytes are on disk now. This request judges the whole
// document at once, so every case below is measured three ways: the status the answer carries,
// the bytes standing at the path afterwards, and whether open panels were told to re-read.
// "Nothing was written" is read off the injected `WriteFs` and off the disk, never inferred
// from a status (amendment 50), and a refusal that speaks about the file is held to the one
// claim a failed write may not make.
//
// The request is delivered the way Orca delivers it: to the handler `activateWorker`
// registered under the protocol's name. The handler is allowed to rebuild the input on the way
// through `saveTeam`, and a test that called the save function directly would certify a path
// no screen travels.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { FILE_LEFT_AS_IT_IS, SAVE_DOCUMENT_REQUEST, TEAM_CHANGED_EVENT, type SaveDocumentInput } from "../src/shared/protocol.ts";
import { nodeWriteFs } from "../src/worker/fs-writer.ts";
import { activateWorker, type SetMemberResult, type WorkerDeps } from "../src/worker/main.ts";
import { fileHash } from "../src/worker/save-team.ts";
import { teamFileText } from "../src/worker/teams.ts";
import { mockOrca } from "./worker-host.ts";
import { realReadFs, recordingWriteFs, validTeam, validTeamText, type RecordingWriteFs } from "./team-fixtures.ts";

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
 * Press the panel's write: deliver `input` to the registered handler and return its answer with what
 * worker posted to panels. The posts come back because `mockOrca` keeps them, which is the one
 * thing `askWorker` cannot hand over, and the handler is in the path either way.
 */
async function pressSave(
  deps: WorkerDeps,
  input: unknown,
): Promise<{ answer: SetMemberResult; posts: { event: string; payload?: unknown }[] }> {
  const orca = mockOrca();
  const handle = activateWorker(orca.api, deps);
  await handle.refresh();
  const handler = orca.requests.get(SAVE_DOCUMENT_REQUEST);
  assert.ok(handler !== undefined, "the worker registers no handler for the editor's Save request");
  return { answer: (await handler(input)) as SetMemberResult, posts: orca.posts };
}

/**
 * The byte operations a save would make: its temp file and the rename over the target both sit
 * beside the target, while the worker's own server, skill and CLI copies install elsewhere under
 * the tree. So this is what "the save wrote nothing" is measured against.
 */
function saveWrites(writer: RecordingWriteFs, path: string): { op: string; path: string }[] {
  return writer.writes().filter((record) => dirname(record.path) === dirname(path));
}

/** The path a team answer is about, or `undefined` when it is about no file. */
function pathOf(answer: SetMemberResult): string | undefined {
  return "path" in answer.team ? answer.team.path : undefined;
}

// The two statuses that speak about the disk: `saved` wrote the document there, `unchanged`
// found it already there and left it alone. Both hand back the team the file holds now, so the
// panel draws what the disk says rather than what the editor sent.
test("a saved document is what the file holds afterwards, and panels are told to re-read", async () => {
  const tree = tempTree("agent-profiles-save-document-");
  try {
    const path = tree.write("crew.team.json", validTeamText());
    const before = readFileSync(path, "utf8");
    const doc = validTeam({ team: { name: "Renamed team" } });
    const input: SaveDocumentInput = { baseHash: fileHash(before), doc };
    const { answer, posts } = await pressSave(depsFor(tree, { writeFs: nodeWriteFs }), input);
    assert.equal(answer.status, "saved", `a document the file did not hold was not saved: ${answer.reason ?? "no reason given"}`);
    assert.equal(readFileSync(path, "utf8"), teamFileText(doc), "the file holds the document the request carried");
    assert.equal(answer.team.state, "team", "the answer is a team, because the file was read back");
    assert.equal(pathOf(answer), path, "and it is the answer for the file the request is about");
    assert.equal(answer.team.state === "team" ? answer.team.team : undefined, "Renamed team", "the roster is the one on disk, not the one the editor held");
    assert.deepEqual(posts, [{ event: TEAM_CHANGED_EVENT, payload: { path, reason: "saved" } }], "open panels are told to re-read the file that changed");
  } finally {
    tree.remove();
  }
});

test("a document the file already holds is answered unchanged with nothing written", async () => {
  const tree = tempTree("agent-profiles-save-document-");
  try {
    const text = validTeamText();
    const path = tree.write("crew.team.json", text);
    const writer = recordingWriteFs();
    const input: SaveDocumentInput = { baseHash: fileHash(text), doc: validTeam() };
    const { answer, posts } = await pressSave(depsFor(tree, { writeFs: writer }), input);
    assert.equal(answer.status, "unchanged", `a document already on disk was treated as a write: ${JSON.stringify(answer)}`);
    assert.deepEqual(saveWrites(writer, path), [], "no temp file and no rename: the bytes the request carried already stood at the path");
    assert.equal(readFileSync(path, "utf8"), text, "and the file is the bytes that went in");
    assert.deepEqual(posts, [{ event: TEAM_CHANGED_EVENT, payload: { path, reason: "unchanged" } }], "a panel still open on the file is told to re-read it");
  } finally {
    tree.remove();
  }
});

// `orca-ide plugin check` loads the worker to look at the plugin, and a save that reached the
// disk during a check would be changing the machine it was only asked to inspect (D29). The
// guard lives in the caller of every save path, so this request has to carry it itself.
test("a save under a plugin check is refused and touches no file", async () => {
  const tree = tempTree("agent-profiles-save-document-");
  try {
    const text = validTeamText();
    const path = tree.write("crew.team.json", text);
    const input: SaveDocumentInput = { baseHash: fileHash(text), doc: validTeam({ team: { name: "Renamed team" } }) };
    const { answer, posts } = await pressSave(depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" }, writeFs: nodeWriteFs }), input);
    assert.equal(answer.status, "refused", `a plugin check was allowed to save: ${JSON.stringify(answer)}`);
    assert.equal(readFileSync(path, "utf8"), text, "the file holds the bytes that went in, editor's change and all");
    assert.deepEqual(posts, [], "a refusal tells no panel to re-read a file that did not change");
  } finally {
    tree.remove();
  }
});

// Reading a file a person named is always allowed; writing one is not. A save into a name no
// team tool will ever open would leave the owner holding a file nothing can check, so the
// refusal is the name rule, and the bytes stay as they were.
test("a file a person named that is not named like a team file is refused and left alone", async () => {
  const tree = tempTree("agent-profiles-save-document-");
  try {
    const text = validTeamText();
    const path = tree.write("notes.json", text);
    const input: SaveDocumentInput = {
      baseHash: fileHash(text),
      doc: validTeam({ team: { name: "Renamed team" } }),
      target: { path },
    };
    const { answer, posts } = await pressSave(depsFor(tree, { writeFs: nodeWriteFs }), input);
    assert.equal(answer.status, "refused", `a save wrote through a name the plugin's own tools would never open: ${JSON.stringify(answer)}`);
    assert.equal(readFileSync(path, "utf8"), text, "the file the person named keeps its bytes");
    assert.deepEqual(posts, [], "a refusal tells no panel to re-read a file that did not change");
  } finally {
    tree.remove();
  }
});

// The switch and the document have to describe one file, so a write that landed anywhere but
// the aimed path would edit a file the person on screen is not looking at. While the resolver
// honours the aim the two cannot disagree, so this case pins the invariant the guard exists for
// rather than forcing one refusal: whatever the plugin resolves, it never writes past the aim.
test("a save aimed at one file never writes another", async () => {
  const tree = tempTree("agent-profiles-save-document-");
  try {
    const searched = tree.write("searched.team.json", validTeamText());
    const aimed = tree.write("elsewhere/other.team.json", validTeamText({ team: { name: "Aimed team" } }));
    const searchedBefore = readFileSync(searched, "utf8");
    const aimedBefore = readFileSync(aimed, "utf8");
    const doc = validTeam({ team: { name: "Aimed team, edited" } });
    const input: SaveDocumentInput = { baseHash: fileHash(aimedBefore), doc, target: { path: aimed } };
    const { answer, posts } = await pressSave(depsFor(tree, { writeFs: nodeWriteFs }), input);
    if (answer.status === "refused") {
      assert.equal(readFileSync(aimed, "utf8"), aimedBefore, "a save that declined the aim left that file alone");
      assert.equal(readFileSync(searched, "utf8"), searchedBefore, "and it did not reach the file nobody aimed at either");
      assert.deepEqual(posts, [], "a refusal tells no panel to re-read a file that did not change");
    } else {
      assert.equal(answer.status, "saved", `the aimed file is the file the switch edits: ${answer.reason ?? "no reason given"}`);
      assert.equal(readFileSync(aimed, "utf8"), teamFileText(doc), "its bytes moved");
      assert.equal(readFileSync(searched, "utf8"), searchedBefore, "while the file the plugin's own search would reach is untouched");
      assert.equal(pathOf(answer), aimed, "and the roster handed back is the aimed file's, not the search's");
    }
  } finally {
    tree.remove();
  }
});

// Whoever read first is the only one whose save lands: the hash the editor carried is compared
// with the bytes standing at the path now, and a document built from text somebody else has
// since replaced is refused rather than won.
test("a baseHash that is not the file's own is refused and the other writer's bytes stand", async () => {
  const tree = tempTree("agent-profiles-save-document-");
  try {
    const read = validTeamText();
    const rival = teamFileText(validTeam({ team: { name: "Written by someone else" } }));
    const path = tree.write("crew.team.json", rival);
    const writer = recordingWriteFs();
    const input: SaveDocumentInput = { baseHash: fileHash(read), doc: validTeam({ team: { name: "My edit" } }) };
    const { answer, posts } = await pressSave(depsFor(tree, { writeFs: writer }), input);
    assert.equal(answer.status, "refused", `a stale document won the file: ${JSON.stringify(answer)}`);
    assert.deepEqual(saveWrites(writer, path), [], "nothing was written over the other writer's work");
    assert.equal(readFileSync(path, "utf8"), rival, "the bytes another writer left are untouched");
    assert.deepEqual(posts, [], "a refusal tells no panel to re-read a file that did not change");
  } finally {
    tree.remove();
  }
});

// A document the save gate refuses never reaches the disk, and the line the panel shows has to
// carry the validator's own paths, because that is all the owner has to find the field.
test("a document the save gate refuses is refused, and the reason names each issue's path", async () => {
  const tree = tempTree("agent-profiles-save-document-");
  try {
    const text = validTeamText();
    const path = tree.write("crew.team.json", text);
    const doc = validTeam();
    const members = doc["members"] as Record<string, unknown>[];
    delete members[0]!["whenToUse"];
    doc["fallbacks"] = [{ for: ["Nobody"], when: "when the local model is busy", agent: "pi" }];
    const { answer, posts } = await pressSave(depsFor(tree, { writeFs: nodeWriteFs }), { baseHash: fileHash(text), doc });
    assert.equal(answer.status, "refused", `a document the save gate refused was written: ${JSON.stringify(answer)}`);
    const reason = answer.reason ?? "";
    assert.ok(reason.includes("members.0.whenToUse"), `the refusal did not name the member field at fault: ${reason}`);
    assert.ok(reason.includes("fallbacks.0.for.0"), `the refusal did not name the fallback entry at fault: ${reason}`);
    assert.equal(readFileSync(path, "utf8"), text, "the file the refused document would have replaced is byte for byte the file that went in");
    assert.deepEqual(posts, [], "a refusal tells no panel to re-read a file that did not change");
  } finally {
    tree.remove();
  }
});

// The hash is the whole safety of the write, so an input that does not carry both halves of the
// request is refused outright rather than answered with a weaker save: an absent hash is not
// "the file holds nothing", and an absent document is not an empty team.
test("a request missing baseHash or doc is refused and writes nothing", async () => {
  const tree = tempTree("agent-profiles-save-document-");
  try {
    const text = validTeamText();
    const path = tree.write("crew.team.json", text);
    const writer = recordingWriteFs();
    const deps = depsFor(tree, { writeFs: writer });
    const doc = validTeam({ team: { name: "Renamed team" } });
    const cases: { what: string; input: unknown }[] = [
      { what: "no document", input: { baseHash: fileHash(text) } },
      { what: "no hash", input: { doc } },
      { what: "neither", input: {} },
      { what: "a hash of no file at all", input: { baseHash: null, doc } },
    ];
    for (const one of cases) {
      const { answer, posts } = await pressSave(deps, one.input);
      assert.equal(answer.status, "refused", `${one.what} was answered as a save: ${JSON.stringify(answer)}`);
      assert.deepEqual(posts, [], `${one.what}: a refusal tells no panel to re-read a file that did not change`);
    }
    const fresh = join(tree.dir, "fresh.team.json");
    const create = await pressSave(deps, { baseHash: fileHash(""), doc, target: { path: fresh } });
    assert.equal(create.answer.status, "refused", "a hash matching no file is not a licence to put a new one down");
    assert.equal(existsSync(fresh), false, "nothing stands at the path the refused save named");
    assert.equal(readFileSync(path, "utf8"), text, "and the file that was there is untouched");
    assert.deepEqual(saveWrites(writer, path), [], "the request wrote nothing beside the team file");
  } finally {
    tree.remove();
  }
});

// The one refusal that may not speak about the file: the bytes may never have arrived, or
// arrived and come back different, so the answer says the save went unconfirmed and promises
// nothing about what stands at the path. The fault goes into the writer's atomic step, because
// a rename that reports success and puts nothing at the name is what a failing disk does.
test("a write that cannot be confirmed is refused without promising the file is untouched", async () => {
  const tree = tempTree("agent-profiles-save-document-");
  try {
    const text = validTeamText();
    const path = tree.write("crew.team.json", text);
    const writer = recordingWriteFs();
    const lostRename: RecordingWriteFs = {
      ...writer,
      rename(from, to) {
        if (to !== path) return writer.rename(from, to);
        // The temp file keeps the bytes and the name is never replaced, which is exactly the
        // state a save must not report as a success or as an untouched file.
        writer.records.push({ op: "rename", path: to });
      },
    };
    const input: SaveDocumentInput = { baseHash: fileHash(text), doc: validTeam({ team: { name: "Renamed team" } }) };
    const { answer, posts } = await pressSave(depsFor(tree, { writeFs: lostRename }), input);
    assert.equal(answer.status, "refused", `a save nobody could confirm was reported as a write: ${JSON.stringify(answer)}`);
    assert.ok(
      !(answer.reason ?? "").includes(FILE_LEFT_AS_IT_IS),
      `a write that may have reached the disk promised the file was untouched: ${answer.reason ?? "no reason given"}`,
    );
    assert.equal(readFileSync(path, "utf8"), text, "the bytes that stood there before the save still stand there");
    assert.deepEqual(posts, [], "a save that never landed tells no panel to re-read a file that did not change");
  } finally {
    tree.remove();
  }
});

// The editor shows a handful of fields; a team file holds more than that, and the file is the
// owner's. The document goes to disk as it was handed over, so a save from a screen that never
// drew a key cannot be how that key went missing.
test("the document is written as given, so the keys the editor does not show survive the save", async () => {
  const tree = tempTree("agent-profiles-save-document-");
  try {
    const text = validTeamText();
    const path = tree.write("crew.team.json", text);
    const doc = validTeam();
    doc["preset"] = { id: "review-crew", name: "Review crew" };
    doc["fallbacks"] = [{ for: ["Reviewer"], when: "when the local model is busy", agent: "pi" }];
    const first = (doc["members"] as Record<string, unknown>[])[0]!;
    first["icon"] = "compass";
    first["color"] = "teal";
    const input: SaveDocumentInput = { baseHash: fileHash(text), doc };
    const { answer } = await pressSave(depsFor(tree, { writeFs: nodeWriteFs }), input);
    assert.equal(answer.status, "saved", `the document was not saved as it was handed over: ${answer.reason ?? "no reason given"}`);
    assert.equal(readFileSync(path, "utf8"), teamFileText(doc), "the file is the document, key order and all");
    const onDisk = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    assert.deepEqual(Object.keys(onDisk), Object.keys(doc), "no key was dropped and none was added beside the ones the editor sent");
    assert.deepEqual(onDisk["preset"], { id: "review-crew", name: "Review crew" }, "the preset the editor never shows is still there");
    assert.deepEqual(onDisk["fallbacks"], [{ for: ["Reviewer"], when: "when the local model is busy", agent: "pi" }], "and so are the team fallbacks");
    const member = (onDisk["members"] as Record<string, unknown>[])[0]!;
    assert.deepEqual(member["folders"], ["src/"], "and the member's own folders, which no editor field shows");
    const expected = (validTeam()["members"] as Record<string, unknown>[])[0]!;
    assert.deepEqual(member["fallback"], expected["fallback"], "and the member's fallback, which the editor does not draw either");
    assert.equal(member["icon"], "compass", "with the icon and the color no screen offers a field for");
    assert.equal(member["color"], "teal");
  } finally {
    tree.remove();
  }
});

// The panel's "Add member" starts a member with a name only, so the first save of one is the
// save gate's to judge: an empty `whenToUse` and a name another member already holds are each
// refused, with the validator's path for the field, and nothing reaches the disk. An empty
// `agent` alone is not refused: the schema reads it as no agent chosen.
for (const [what, added, paths] of [
  ["an empty whenToUse", { name: "New member", whenToUse: "", agent: "", writes: false }, ["members.2.whenToUse"]],
  ["a name another member holds", { name: "Engineer", whenToUse: "Does the second share of the work.", agent: "pi", writes: false }, ["members.2.name"]],
] as const) {
  test(`a save with a new member that has ${what} is refused and writes nothing`, async () => {
    const tree = tempTree("agent-profiles-save-document-");
    try {
      const text = validTeamText();
      const path = tree.write("crew.team.json", text);
      const writer = recordingWriteFs();
      const doc = validTeam();
      (doc["members"] as unknown[]).push({ ...added });
      const input: SaveDocumentInput = { baseHash: fileHash(text), doc };
      const { answer, posts } = await pressSave(depsFor(tree, { writeFs: writer }), input);
      assert.equal(answer.status, "refused", `a member the rules refuse was saved: ${JSON.stringify(answer)}`);
      for (const issuePath of paths) assert.ok((answer.reason ?? "").includes(issuePath), `the reason names ${issuePath}: ${answer.reason ?? "no reason"}`);
      assert.deepEqual(saveWrites(writer, path), [], "nothing was written");
      assert.equal(readFileSync(path, "utf8"), text, "and the file holds the bytes that went in");
      assert.deepEqual(posts, [], "no panel is told to re-read");
    } finally {
      tree.remove();
    }
  });
}

test("a new member with a whenToUse and an empty agent is saved", async () => {
  const tree = tempTree("agent-profiles-save-document-");
  try {
    const text = validTeamText();
    const path = tree.write("crew.team.json", text);
    const doc = validTeam();
    (doc["members"] as unknown[]).push({ name: "New member", whenToUse: "Takes the work nobody else is for.", agent: "", writes: false });
    const { answer } = await pressSave(depsFor(tree, { writeFs: nodeWriteFs }), { baseHash: fileHash(text), doc });
    assert.equal(answer.status, "saved", `the member was refused: ${answer.reason ?? "no reason given"}`);
    assert.equal(readFileSync(path, "utf8"), teamFileText(doc), "the file holds the member with its empty agent");
  } finally {
    tree.remove();
  }
});
