// The custom editor for `*.team.json`.
//
// What this pins is the one promise the editor makes: an outside write can never corrupt an
// in-progress edit. Every case below is a race between a person typing and something else
// writing the same file, decided by `orca.document.session` and the merge in
// `merge-team.ts`. `mockEditorHost` is Orca's own stand-in for the custom editor host, so the
// session, the debounce, the conflict and the merge are the real ones over an in-memory file.
//
// The five things that must stay true:
//   - a team decodes and re-encodes to the same bytes, and a document the editor cannot
//     represent is refused with its reason rather than emptied (brief 5);
//   - an outside write mid-edit merges by member **name**, never by array position
//     (amendment 44: members have no `id`);
//   - a rename on disk wins, and the edit that had nowhere to land is reported, not moved;
//   - a conflict and a disk write under unsaved edits go through the merge;
//   - an unverified profile is shown and stays non-blocking inside the editor (amendment 2).

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { mockEditorHost } from "orca/testing";

import { BROWSER_FILE_LIMIT_BYTES, EDITOR_ENTRY, EDITOR_OUT, EDITOR_STYLES } from "../dev/browser-targets.ts";
import { createTeamController } from "../src/editor/team-controller.ts";
import { decodeTeam, encodeTeam, teamText } from "../src/editor/team-document.ts";
import { mergeTeam, mergeTeamWithAudit, sameMemberValue, type MergeAudit, type MergeConflict } from "../src/editor/merge-team.ts";
import { teamStatus } from "../src/editor/team-status.ts";
import { createDisplayStateStore, DISPLAY_STATE_KEY, startTeamEditor, type FrameStorage } from "../src/editor/team-editor.ts";
import { nameKey } from "../src/shared/slots.ts";
import type { HostFacts, Member, TeamFile } from "../src/shared/schema.ts";
import type { OrcaFrameApi } from "orca/frame";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** Long enough to clear the placeholder floor (D11) and not one of the placeholder words. */
const WHEN = "Handles the part of the work that fits its role and reports what it did.";

function member(name: string, extra: Partial<Member> = {}): Member {
  return { name, whenToUse: WHEN, agent: "pi", writes: false, ...extra };
}

/** A team the structure rules accept, with one writer so the "at least one writer" rule holds. */
function teamOf(names: readonly string[], extra: Partial<TeamFile> = {}): TeamFile {
  return {
    schemaVersion: 1,
    team: { name: "Test team" },
    lead: { name: "Lead", bot: "lead-bot", agent: "" },
    members: names.map((name, index) => member(name, index === 0 ? { writes: true } : {})),
    ...extra,
  };
}

function textOf(team: TeamFile): string {
  return teamText(team);
}

function parse(text: string): TeamFile {
  return JSON.parse(text) as TeamFile;
}

function find(team: TeamFile, name: string): Member {
  const found = team.members.find((each) => each.name === name);
  if (found === undefined) throw new Error(`no member named ${name} in ${JSON.stringify(team.members.map((m) => m.name))}`);
  return found;
}

/** The frame's debounce and its microtask handoffs both need to pass before an edit posts. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
  await Promise.resolve();
}

/** A controller over an in-memory file; the debounce is held so only an explicit `flush` posts. */
async function openTeam(text: string, host?: HostFacts, debounceMs = 60_000) {
  const editorHost = mockEditorHost({ text });
  const controller = createTeamController({ frame: editorHost.orca, debounceMs, ...(host ? { host } : {}) });
  await controller.ready();
  return { editorHost, controller };
}

// ---------------------------------------------------------------------------
// The document: decode, encode, and the refusal that keeps a file intact.
// ---------------------------------------------------------------------------

test("a team decodes and re-encodes to the same bytes", () => {
  const text = textOf(teamOf(["Engineer", "Reviewer", "Verifier"]));
  const team = decodeTeam({ kind: "text", text });
  assert.equal(encodeTeam(team).text, text, "the round trip must not move a byte, including the trailing newline");
  assert.deepEqual(decodeTeam(encodeTeam(team)), team);
  assert.deepEqual(team.members.map((each) => each.name), ["Engineer", "Reviewer", "Verifier"]);
});

test("opening a team posts no edit at all, so opening a file never changes it", async () => {
  const text = textOf(teamOf(["Engineer", "Reviewer"]));
  const { editorHost, controller } = await openTeam(text);
  try {
    assert.equal(controller.refusal(), undefined);
    assert.equal(controller.value().team.name, "Test team");
    await controller.flush();
    assert.deepEqual(editorHost.edits, [], "a team that was not edited must not be posted back");
    assert.equal(editorHost.text, text);
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("a document the editor cannot represent is refused with its reason and written nowhere", async () => {
  const refusals: readonly { text: string; reason: RegExp }[] = [
    { text: "{ not json", reason: /not valid JSON/ },
    { text: "[1,2,3]", reason: /top level is not an object/ },
    { text: '{"team":{"name":"T"},"lead":{}}', reason: /members is missing or is not an array/ },
    { text: '{"team":{},"lead":{},"members":[null]}', reason: /members\.0 is not an object/ },
    { text: '{"team":[],"lead":{},"members":[]}', reason: /team is missing or is not an object/ },
  ];
  for (const scenario of refusals) {
    const editorHost = mockEditorHost({ text: scenario.text });
    const controller = createTeamController({ frame: editorHost.orca, debounceMs: 60_000 });
    try {
      await controller.ready();
      assert.match(controller.refusal() ?? "", scenario.reason, `text ${JSON.stringify(scenario.text)}`);
      const status = controller.status();
      assert.equal(status.saveBlocked, true, "a refused document is never saveable");
      assert.match(status.headline, /cannot be opened as a team/, "the frame says why instead of drawing an empty team");
      assert.equal(editorHost.text, scenario.text, "the file the editor refused to read is still the file");
      assert.deepEqual(editorHost.edits, [], "a refused document must never post an empty team over the file");
    } finally {
      controller.dispose();
      editorHost.dispose();
    }
  }
});

// ---------------------------------------------------------------------------
// An outside write landing mid-edit: the merge, by name.
// ---------------------------------------------------------------------------

test("an outside write that reorders the members mid-edit keeps the edit on the member it was typed into", async () => {
  const names = ["Alpha", "Beta", "Gamma"];
  const typed = "Writes the change, runs the tests and pushes the branch itself.";
  const { editorHost, controller } = await openTeam(textOf(teamOf(names)));
  try {
    controller.editMember("Beta", { whenToUse: typed });
    // Rotated, not reversed: a reversal would leave index 1 holding Beta and a positional
    // merge would still pass. Here index 1 is Alpha, which is where a positional merge lands.
    editorHost.replace(textOf(teamOf(["Gamma", "Alpha", "Beta"])));
    await settle();
    await controller.flush();

    const onDisk = parse(editorHost.text ?? "");
    assert.deepEqual(onDisk.members.map((each) => each.name), ["Gamma", "Alpha", "Beta"], "the disk's order survives");
    assert.equal(find(onDisk, "Beta").whenToUse, typed, "the in-progress edit stays on Beta");
    assert.equal(find(onDisk, "Alpha").whenToUse, WHEN, "the member that moved into Beta's old slot keeps its own text");
    assert.equal(find(onDisk, "Gamma").whenToUse, WHEN);
    assert.deepEqual(controller.droppedEdits(), [], "nothing was lost, so nothing is reported");
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("an outside write to another member mid-edit keeps both changes", async () => {
  const typed = "Runs the build and reports the failing test by name.";
  const onDiskNote = "Reads the whole diff and reports the line each finding points at.";
  const { editorHost, controller } = await openTeam(textOf(teamOf(["Engineer", "Reviewer", "Verifier"])));
  try {
    controller.editMember("Engineer", { whenToUse: typed });
    const disk = teamOf(["Engineer", "Reviewer", "Verifier"]);
    find(disk, "Reviewer").whenToUse = onDiskNote;
    editorHost.replace(textOf(disk));
    await settle();
    await controller.flush();

    const written = parse(editorHost.text ?? "");
    assert.equal(find(written, "Engineer").whenToUse, typed, "the tab's unfinished edit survives");
    assert.equal(find(written, "Reviewer").whenToUse, onDiskNote, "the agent's edit survives too");
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("a field both sides changed keeps the edit being typed, which is what the merge exists for", async () => {
  const typed = "Types it while the file is being rewritten underneath.";
  const diskValue = "The value another writer put there in the same moment.";
  const { editorHost, controller } = await openTeam(textOf(teamOf(["Engineer", "Reviewer"])));
  try {
    controller.editMember("Engineer", { whenToUse: typed });
    const disk = teamOf(["Engineer", "Reviewer"]);
    find(disk, "Engineer").whenToUse = diskValue;
    editorHost.replace(textOf(disk));
    await settle();
    await controller.flush();
    assert.equal(find(parse(editorHost.text ?? ""), "Engineer").whenToUse, typed);
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

// ---------------------------------------------------------------------------
// Amendment 44: a rename, in both directions.
// ---------------------------------------------------------------------------

test("a member renamed on disk mid-edit wins, and the edit that had nowhere to land is reported", async () => {
  const typed = "An edit half written when the agent renamed the member under it.";
  const { editorHost, controller } = await openTeam(textOf(teamOf(["Engineer", "Reviewer"])));
  try {
    controller.editMember("Engineer", { whenToUse: typed });
    editorHost.replace(textOf(teamOf(["Implementation Engineer", "Reviewer"])));
    await settle();
    await controller.flush();

    const onDisk = parse(editorHost.text ?? "");
    assert.deepEqual(onDisk.members.map((each) => each.name), ["Implementation Engineer", "Reviewer"]);
    assert.equal(
      find(onDisk, "Implementation Engineer").whenToUse,
      WHEN,
      "the unfinished edit is not moved onto whoever occupies the slot the renamed member left",
    );
    assert.deepEqual(controller.droppedEdits(), ["Engineer"], "the lost edit is named, not lost in silence");
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("a member deleted on disk mid-edit is reported rather than resurrected", async () => {
  const typed = "Typed into a member the other writer decided to delete.";
  const { editorHost, controller } = await openTeam(textOf(teamOf(["Engineer", "Reviewer", "Verifier"])));
  try {
    controller.editMember("Verifier", { whenToUse: typed });
    editorHost.replace(textOf(teamOf(["Engineer", "Reviewer"])));
    await settle();
    await controller.flush();
    const onDisk = parse(editorHost.text ?? "");
    assert.deepEqual(onDisk.members.map((each) => each.name), ["Engineer", "Reviewer"]);
    assert.deepEqual(controller.droppedEdits(), ["Verifier"]);
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("a member renamed in the editor survives an unrelated disk change and produces one member", async () => {
  const { editorHost, controller } = await openTeam(textOf(teamOf(["Engineer", "Reviewer"])));
  try {
    controller.renameMember("Engineer", "Implementer");
    const disk = teamOf(["Engineer", "Reviewer"], { team: { name: "Test team", description: "renamed while this was typed" } });
    editorHost.replace(textOf(disk));
    await settle();
    await controller.flush();

    const onDisk = parse(editorHost.text ?? "");
    assert.deepEqual(onDisk.members.map((each) => each.name), ["Implementer", "Reviewer"], "one rename makes one member");
    assert.equal(onDisk.team.description, "renamed while this was typed", "the disk's own change is kept");
    assert.deepEqual(controller.droppedEdits(), []);
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("a member the editor added and one the editor deleted both survive an outside write", async () => {
  const withThree = teamOf(["Engineer", "Reviewer", "Verifier"]);
  const { editorHost, controller } = await openTeam(textOf(withThree));
  try {
    controller.editMember("Engineer", { agent: "antigravity" });
    // The deletion and the addition go through the same session the person's typing uses.
    const patched = structuredClone(controller.value());
    patched.members = patched.members.filter((each) => each.name !== "Verifier");
    patched.members.push(member("Researcher", { whenToUse: "Reads the documentation and reports the API a change would rely on." }));
    controller.applyValue(patched);
    // Rotated from the same member objects, so the file really only reordered them: a fresh
    // `teamOf` would also hand `writes` to whoever landed first, and then the file would have
    // changed the very member the tab was deleting, which is a different case (19b).
    const disk = structuredClone(withThree);
    disk.members = [find(withThree, "Verifier"), find(withThree, "Engineer"), find(withThree, "Reviewer")].map((each) => structuredClone(each));
    editorHost.replace(textOf(disk));
    await settle();
    await controller.flush();

    const onDisk = parse(editorHost.text ?? "");
    assert.deepEqual(
      onDisk.members.map((each) => each.name).sort(),
      ["Engineer", "Researcher", "Reviewer"],
      "the editor's deletion and addition both survive; the disk's order does not resurrect Verifier",
    );
    assert.equal(find(onDisk, "Engineer").agent, "antigravity");
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

// ---------------------------------------------------------------------------
// `conflictNext`, and a disk write under unsaved edits.
// ---------------------------------------------------------------------------

test("conflictNext refuses the in-flight edit and the merge still lands the field being typed", async () => {
  const typed = "The model chosen in the tab a moment before the host refused.";
  const { editorHost, controller } = await openTeam(textOf(teamOf(["Engineer", "Reviewer"])));
  try {
    controller.editMember("Engineer", { model: typed });
    const disk = teamOf(["Engineer", "Reviewer"]);
    find(disk, "Engineer").model = "the-model-the-host-wrote";
    editorHost.conflictNext(textOf(disk));
    await controller.flush();

    assert.ok(
      editorHost.edits.some((edit) => edit.refused === "conflict"),
      "the refused edit is recorded, as Orca records it",
    );
    const last = editorHost.edits.at(-1);
    assert.equal(last?.refused, undefined, "the merged edit went through after the conflict");
    assert.equal(find(parse(editorHost.text ?? ""), "Engineer").model, typed);
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("a conflict with nothing new on disk rejects the flush and keeps the draft", async () => {
  const typed = "Still here after the host said someone else got there first.";
  const { editorHost, controller } = await openTeam(textOf(teamOf(["Engineer", "Reviewer"])));
  try {
    controller.editMember("Engineer", { model: typed });
    editorHost.conflictNext();
    await assert.rejects(() => controller.flush(), "a conflict the merge cannot resolve is reported, not swallowed");
    assert.equal(find(controller.value(), "Engineer").model, typed, "the draft the person typed is kept");
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("a disk write under unsaved edits reaches the merge rather than Orca's banner", async () => {
  const { editorHost, controller } = await openTeam(textOf(teamOf(["Engineer", "Reviewer"])));
  try {
    controller.editMember("Engineer", { effort: "high", model: "a model chosen in the tab" });
    const disk = teamOf(["Engineer", "Reviewer"], { team: { name: "Renamed by an agent" } });
    editorHost.replace(textOf(disk));
    await settle();
    await controller.flush();
    const onDisk = parse(editorHost.text ?? "");
    assert.equal(find(onDisk, "Engineer").effort, "high");
    assert.equal(find(onDisk, "Engineer").model, "a model chosen in the tab");
    assert.equal(onDisk.team.name, "Renamed by an agent", "a field the editor never touched comes from the disk");
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("a document the editor cannot read mid-session blocks Save and is never written back", async () => {
  const typed = "A draft held while the file under it became unreadable.";
  const { editorHost, controller } = await openTeam(textOf(teamOf(["Engineer", "Reviewer"])));
  try {
    assert.equal(controller.status().saveBlocked, false, "the team opened cleanly");
    controller.editMember("Engineer", { model: typed });
    editorHost.conflictNext("{ this is not JSON either");
    await assert.rejects(() => controller.flush(), "the flush fails: the merge cannot decode what the host wrote");

    assert.match(controller.refusal() ?? "", /not valid JSON/);
    const status = controller.status();
    assert.equal(status.saveBlocked, true, "the tab's bytes no longer correspond to the file's, so nothing may post");
    assert.match(status.headline, /cannot be opened as a team/);
    assert.ok(
      status.saveIssues.some((issue) => /not valid JSON/.test(issue.message)),
      "Save's own refusal list carries the reason, not just the headline",
    );
    assert.equal(find(controller.value(), "Engineer").model, typed, "the draft the person typed is kept, not discarded");

    await assert.rejects(() => controller.flush());
    assert.equal(
      editorHost.text,
      "{ this is not JSON either",
      "the editor never overwrites a file it cannot read with the team it still holds",
    );
    assert.ok(editorHost.edits.every((edit) => edit.refused === "conflict"), "no edit was ever accepted");
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

// ---------------------------------------------------------------------------
// Amendment 2: live status. Unverified is shown and never blocks.
// ---------------------------------------------------------------------------

test("an unverified profile is shown and stays non-blocking inside the editor", async () => {
  const { editorHost, controller } = await openTeam(textOf(teamOf(["Engineer", "Reviewer"])));
  try {
    const status = controller.status();
    assert.ok(status.unverified.length > 0, "with no host facts the host rules are unverified, not wrong");
    assert.equal(status.saveBlocked, false, "an unverified profile never blocks the live editor (amendment 2)");
    assert.match(status.headline, /unverified on this host/);
    assert.match(status.headline, /Import and Install wait/);
    assert.deepEqual(
      status.members.map((each) => each.tone),
      ["unverified", "unverified"],
    );
    assert.ok(
      status.members[0]?.lines.some((line) => /^members\.0\.agent: could not check on this host/.test(line)),
      "the member row names the rule and says the host could not answer it",
    );

    // Non-blocking means the edit still posts.
    const typed = "Typed into a member whose model this host cannot confirm.";
    assert.equal(controller.editMember("Engineer", { whenToUse: typed }), true);
    await controller.flush();
    assert.equal(find(parse(editorHost.text ?? ""), "Engineer").whenToUse, typed);
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("the same unverified value does block the destructive paths the editor is not on", () => {
  const status = teamStatus(teamOf(["Engineer", "Reviewer"]));
  assert.equal(status.saveIssues.length, 0, "Save refuses structure only (amendment 6)");
  assert.ok(status.destructiveIssues.length > 0, "Import and Install refuse what this host could not check");
});

test("a host answer turns an unverified slot into a problem the editor names by path", () => {
  const host: HostFacts = {
    installedAgents: ["pi"],
    modelListing: (agent) => (agent === "pi" ? { state: "listed", models: ["local-model"] } : { state: "failed", reason: "the listing command failed" }),
    effortsFor: () => "unknown",
  };
  const team = teamOf(["Engineer", "Reviewer"], {
    members: [member("Engineer", { writes: true, agent: "pi", model: "absent-model" }), member("Reviewer", { agent: "nope" })],
  });
  const status = teamStatus(team, host);
  const engineer = status.members[0];
  const reviewer = status.members[1];
  assert.equal(engineer?.tone, "problem");
  assert.ok(engineer?.lines.some((line) => line.startsWith("members.0.model")), "the field is named by its dotted path");
  assert.equal(reviewer?.tone, "problem");
  assert.ok(reviewer?.lines.some((line) => line.startsWith("members.1.agent")));
});

test("a slot is compared by the shared helper, so spacing and case are not a missing value", () => {
  const team = teamOf(["Engineer", "Reviewer"], {
    members: [member("Engineer", { writes: true, agent: " Pi ", model: "  local-model " }), member("Reviewer", { agent: "   " })],
  });
  const status = teamStatus(team);
  assert.equal(
    status.members[0]?.lines.some((line) => /no agent chosen yet/.test(line)),
    false,
    "`\" Pi \"` is a choice; only `slotValue` says so, a hand-written trim would have to be written twice to agree",
  );
  assert.equal(
    status.members[1]?.lines.some((line) => /no agent chosen yet/.test(line)),
    true,
    "a run of spaces is no choice at all, which is `slotValue`'s answer and not an empty-string comparison",
  );
});

test("a structure problem blocks Save and names the field by its path", async () => {
  const broken = teamOf(["Engineer", "Reviewer"]);
  find(broken, "Reviewer").whenToUse = "tbd";
  const { editorHost, controller } = await openTeam(textOf(broken));
  try {
    const status = controller.status();
    assert.equal(status.saveBlocked, true);
    assert.ok(status.saveIssues.some((issue) => issue.path === "members.1.whenToUse"), "the path names the field (brief 330-345)");
    assert.match(status.headline, /Save is refused/);
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

// ---------------------------------------------------------------------------
// The merge on its own, so a break names the rule it broke.
// ---------------------------------------------------------------------------

test("the merge aligns members by name and ignores array position", () => {
  const base = teamOf(["One", "Two", "Three"]);
  const outside = teamOf(["Three", "One", "Two"]);
  const mine = structuredClone(base);
  find(mine, "Two").whenToUse = "edited by the tab";
  const merged = mergeTeam(base, outside, mine);
  assert.deepEqual(merged.team.members.map((each) => each.name), ["Three", "One", "Two"]);
  assert.equal(find(merged.team, "Two").whenToUse, "edited by the tab");
  assert.deepEqual(merged.dropped, []);
});

test("the merge matches a name the way the schema matches it: trimmed and case-folded", () => {
  const base = teamOf(["Engineer"]);
  const outside = teamOf(["engineer"]);
  const mine = structuredClone(base);
  find(mine, "Engineer").model = "chosen-in-the-tab";
  const merged = mergeTeam(base, outside, mine);
  assert.equal(merged.team.members.length, 1, "one member, matched across a change of case");
  assert.equal(merged.team.members[0]?.model, "chosen-in-the-tab");
});

test("the merge keeps the disk's field wherever the editor never touched one", () => {
  const base = teamOf(["Engineer"]);
  const outside = teamOf(["Engineer"], { team: { name: "Renamed on disk", description: "and described there" } });
  const mine = structuredClone(base);
  find(mine, "Engineer").effort = "low";
  const merged = mergeTeam(base, outside, mine);
  assert.equal(merged.team.team.name, "Renamed on disk");
  assert.equal(merged.team.team.description, "and described there");
  assert.equal(find(merged.team, "Engineer").effort, "low");
});

test("an addition that could be a rename of either of two alike members is not guessed at", () => {
  // Beta and Gamma carry identical fields, so Delta could be a rename of either. Claiming one
  // would seat it at that member's position and report the other as lost on a guess.
  const base = teamOf(["Alpha", "Beta", "Gamma"]);
  const outside = teamOf(["Beta", "Gamma", "Alpha"]);
  const mine: TeamFile = { ...base, members: [member("Alpha", { writes: true }), member("Delta")] };
  const merged = mergeTeam(base, outside, mine);
  assert.deepEqual(
    merged.team.members.map((each) => each.name),
    ["Alpha", "Delta"],
    "Delta is an addition, not a rename of whichever twin the merge happened to look at first",
  );
  assert.deepEqual(merged.dropped, [], "the two members the editor removed are deletions, not lost edits");
});

// ---------------------------------------------------------------------------
// Display state: plugin storage, never the team file (brief 304-306).
// ---------------------------------------------------------------------------

test("collapsed sections round-trip through the plugin's own storage", async () => {
  const stored = new Map<string, unknown>();
  const store = createDisplayStateStore(storageFrame(stored));
  assert.deepEqual(await store.load(), { collapsedMembers: [] });
  await store.save({ collapsedMembers: ["Engineer", "Reviewer"] });
  assert.deepEqual(stored.get(DISPLAY_STATE_KEY), { collapsedMembers: ["Engineer", "Reviewer"] });
  assert.deepEqual(await store.load(), { collapsedMembers: ["Engineer", "Reviewer"] });
});

test("a value from storage that is not a list of names is no state at all", async () => {
  const junk: readonly unknown[] = [undefined, null, 7, "Engineer", [], {}, { collapsedMembers: "Engineer" }, { collapsedMembers: [1, null] }];
  for (const value of junk) {
    const stored = new Map<string, unknown>([[DISPLAY_STATE_KEY, value]]);
    assert.deepEqual(await createDisplayStateStore(storageFrame(stored)).load(), { collapsedMembers: [] }, `storage held ${JSON.stringify(value)}`);
  }
  const partly = new Map<string, unknown>([[DISPLAY_STATE_KEY, { collapsedMembers: [1, "ok", null] }]]);
  assert.deepEqual(await createDisplayStateStore(storageFrame(partly)).load(), { collapsedMembers: ["ok"] });
});

test("a frame whose storage the host refuses still edits the team", async () => {
  const stored = new Map<string, unknown>();
  const store = createDisplayStateStore({
    storage: {
      get: async () => {
        throw new Error("refused");
      },
      set: async () => {
        throw new Error("refused");
      },
    },
  });
  assert.deepEqual(await store.load(), { collapsedMembers: [] });
  await store.save({ collapsedMembers: ["Engineer"] });
  assert.equal(stored.size, 0);
});

/** A frame carrying only storage, backed by a map, for the display-state tests. */
function storageFrame(stored: Map<string, unknown>): { storage: FrameStorage } {
  return {
    storage: {
      get: async (key: string) => (stored.has(key) ? (stored.get(key) as never) : null),
      set: async (key: string, value: unknown) => {
        stored.set(key, value);
      },
    },
  };
}

// ---------------------------------------------------------------------------
// The view: what the frame draws, and what it must never draw into the file.
// ---------------------------------------------------------------------------

/** The element holding the keyboard, which the frame's view reads through `document.activeElement`. */
let activeElement: FakeElement | null = null;

/** The element surface the view uses, stood in for so the view can be inspected in Node. */
class FakeElement {
  readonly children: FakeElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, (() => void)[]>();
  className = "";
  value = "";
  checked = false;
  type = "";
  private own = "";
  parentNode: FakeElement | null = null;

  readonly tag: string;

  /** The DOM property the view reads; the tag is recorded lower-case. */
  get tagName(): string {
    return this.tag;
  }

  constructor(tag: string) {
    this.tag = tag;
  }

  get textContent(): string {
    return this.children.length > 0 ? this.children.map((child) => child.textContent).join("") : this.own;
  }

  set textContent(next: string) {
    this.own = next;
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
  }

  get parentElement(): FakeElement | null {
    return this.parentNode;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parentNode?.removeChild(node);
      node.parentNode = this;
    }
    this.children.push(...nodes);
  }

  insertBefore(node: FakeElement, reference: FakeElement | null): FakeElement {
    // A move within the same parent keeps the keyboard where it is, as a DOM move does; only a
    // node leaving this container altogether gives up its place in `children`.
    const from = this.children.indexOf(node);
    if (from >= 0) this.children.splice(from, 1);
    else node.parentNode?.removeChild(node);
    const at = reference === null ? this.children.length : this.children.indexOf(reference);
    this.children.splice(at < 0 ? this.children.length : at, 0, node);
    node.parentNode = this;
    return node;
  }

  removeChild(node: FakeElement): FakeElement {
    const at = this.children.indexOf(node);
    if (at >= 0) this.children.splice(at, 1);
    if (node.parentNode === this) node.parentNode = null;
    if (activeElement !== null && node.contains(activeElement)) activeElement = null;
    return node;
  }

  contains(node: FakeElement | null): boolean {
    if (node === null) return false;
    if (node === this) return true;
    return this.children.some((child) => child.contains(node));
  }

  /** The keyboard entering a node, which is what makes its uncommitted value the person's. */
  focus(): void {
    activeElement = this;
  }

  addEventListener(type: string, handler: () => void): void {
    const existing = this.listeners.get(type) ?? [];
    existing.push(handler);
    this.listeners.set(type, existing);
  }

  dispatch(type: string): void {
    for (const handler of this.listeners.get(type) ?? []) handler();
  }

  every(tag: string): FakeElement[] {
    const found: FakeElement[] = [];
    if (this.tag === tag) found.push(this);
    for (const child of this.children) found.push(...child.every(tag));
    return found;
  }
}

/** Install a stand-in `document`, run `run`, and take it back down again. */
async function withDom<Out>(run: (root: FakeElement) => Promise<Out> | Out): Promise<Out> {
  const root = new FakeElement("div");
  activeElement = null;
  const fake = {
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: (id: string) => (id === "root" ? root : null),
    get activeElement(): FakeElement | null {
      return activeElement;
    },
  };
  Object.defineProperty(globalThis, "document", { value: fake, configurable: true });
  try {
    return await run(root);
  } finally {
    Reflect.deleteProperty(globalThis, "document");
  }
}

/** The frame Orca gives the editor, with the plugin's storage backed by a map. */
function editorFrame(host: { orca: OrcaFrameApi }, stored: Map<string, unknown>): OrcaFrameApi {
  return {
    ...host.orca,
    storage: {
      get: async (key: string) => (stored.has(key) ? (stored.get(key) as never) : null),
      set: async (key: string, value: unknown) => {
        stored.set(key, value);
      },
      delete: async (key: string) => {
        stored.delete(key);
      },
      keys: async () => [...stored.keys()],
      onDidChange: () => ({ dispose: () => undefined }),
    },
  };
}

test("the editor draws the team, one row per member, and each member's status beside it", async () => {
  const editorHost = mockEditorHost({ text: textOf(teamOf(["Engineer", "Reviewer"])) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamEditor(editorFrame(editorHost, stored), { mount: root as never, debounceMs: 60_000 });
      await editor.controller.ready();
      await settle();

      const headline = root.every("p").find((node) => node.className === "headline");
      assert.ok(headline !== undefined, "the header carries the status line");
      assert.match(headline?.textContent ?? "", /unverified on this host/);
      assert.equal(headline?.attributes.get("data-tone"), "unverified");

      const rows = root.every("section").filter((node) => node.className.startsWith("member "));
      assert.equal(rows.length, 2, "one row per member");
      assert.deepEqual(
        rows.map((row) => row.every("input").find((input) => input.className === "member-name")?.value),
        ["Engineer", "Reviewer"],
      );
      assert.ok(
        rows[0]?.every("li").some((line) => /members\.0\.agent/.test(line.textContent)),
        "the member's own status lines sit under it",
      );
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("folding a member stores display state and posts nothing to the file", async () => {
  const text = textOf(teamOf(["Engineer", "Reviewer"]));
  const editorHost = mockEditorHost({ text });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamEditor(editorFrame(editorHost, stored), { mount: root as never, debounceMs: 60_000 });
      await editor.controller.ready();
      await settle();

      const toggle = root.every("button")[0];
      assert.ok(toggle !== undefined, "each member row can be folded");
      toggle?.dispatch("click");

      assert.deepEqual(stored.get(DISPLAY_STATE_KEY), { collapsedMembers: ["Engineer"] });
      const folded = root.every("section").filter((node) => node.className.startsWith("member "));
      assert.equal(folded[0]?.every("textarea").length, 0, "a folded member shows its name and status and nothing else");
      assert.ok(folded[1] !== undefined && folded[1].every("textarea").length > 0, "the member left open keeps its fields");
      assert.equal(editorHost.text, text, "display state never reaches the team file (brief 304-306)");
      assert.deepEqual(editorHost.edits, [], "folding a section posts no edit");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});


test("folding a member folds it when the click leaves the keyboard on the toggle", async () => {
  // A real click focuses the button it lands on. If the redraw that follows mistakes that
  // keyboard for work in progress it keeps the row, and a kept row never collapses: the fold
  // looks broken until some unrelated redraw happens to fix it.
  const editorHost = mockEditorHost({ text: textOf(teamOf(["Engineer", "Reviewer"])) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamEditor(editorFrame(editorHost, stored), { mount: root as never, debounceMs: 60_000 });
      await editor.controller.ready();
      await settle();

      const memberRows = () => root.every("section").filter((node) => node.className.startsWith("member "));
      const toggle = memberRows()[0]?.every("button")[0];
      assert.ok(toggle !== undefined, "each member row can be folded");
      if (toggle === undefined) return;
      toggle.focus(); // what a click does to the button it lands on
      toggle.dispatch("click");
      await settle();

      const folded = memberRows().find((node) => node.getAttribute("data-member") === "Engineer");
      assert.equal(folded?.every("button")[0]?.textContent, "Show", "the toggle flips to say the row is folded");
      assert.equal(
        folded?.every("div").find((node) => node.className === "member-body"),
        undefined,
        "the folded row's fields leave the page",
      );
      assert.deepEqual(stored.get(DISPLAY_STATE_KEY), { collapsedMembers: ["Engineer"] }, "and the fold is display state");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("two members with the same name still draw two rows while one is being typed in", async () => {
  // Names identify rows and the schema keeps them apart, but the frame can be holding a
  // duplicate while the person fixes it. The kept row is matched by name, so a second member
  // with that name would otherwise be served the same element and vanish from the page.
  const twins = teamOf(["Twin", "Twin"]);
  const editorHost = mockEditorHost({ text: textOf(twins) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamEditor(editorFrame(editorHost, stored), { mount: root as never, debounceMs: 60_000 });
      await editor.controller.ready();
      await settle();

      const memberRows = () => root.every("section").filter((node) => node.className.startsWith("member "));
      assert.equal(memberRows().length, 2, "both members are drawn before anything happens");
      const box = memberRows()[0]?.every("textarea")[0];
      assert.ok(box !== undefined, "each row offers its fields");
      if (box === undefined) return;
      box.focus();
      box.value = "typing into the first of two members that share a name";

      const renamed = structuredClone(twins);
      renamed.team.name = "Renamed on disk";
      editorHost.replace(textOf(renamed));
      await settle();

      assert.equal(memberRows().length, 2, "the redraw draws both twins, not one row standing in for two");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("a redraw while the team name is being typed leaves the box alone", async () => {
  const disk = teamOf(["Engineer", "Reviewer"]);
  const editorHost = mockEditorHost({ text: textOf(disk) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamEditor(editorFrame(editorHost, stored), { mount: root as never, debounceMs: 60_000 });
      await editor.controller.ready();
      await settle();

      const nameBox = root.every("input")[0];
      assert.ok(nameBox !== undefined && nameBox.className === "", "the first text box is the team's own name");
      nameBox.focus();
      const typed = "Typing the team name while the file is written under the frame";
      nameBox.value = typed;

      const onDisk = teamOf(["Engineer", "Reviewer"]);
      find(onDisk, "Reviewer").whenToUse = "Rewritten by another writer at the same moment.";
      editorHost.replace(textOf(onDisk));
      await settle();

      assert.equal(nameBox.value, typed, "the uncommitted name survives the redraw");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("a redraw while the team description is being typed leaves the box alone", async () => {
  const disk = teamOf(["Engineer", "Reviewer"], { team: { name: "Test team", description: "On disk." } });
  const editorHost = mockEditorHost({ text: textOf(disk) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamEditor(editorFrame(editorHost, stored), { mount: root as never, debounceMs: 60_000 });
      await editor.controller.ready();
      await settle();

      const box = root.every("textarea")[0];
      assert.ok(box !== undefined, "the team's description box is drawn before any member");
      box.focus();
      const typed = "Typing the description while the file is written under the frame";
      box.value = typed;

      const onDisk = structuredClone(disk);
      onDisk.team.description = "Replaced on disk.";
      editorHost.replace(textOf(onDisk));
      await settle();

      assert.equal(box.value, typed, "the uncommitted description survives the redraw");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});
test("the enabled toggle is the only checkbox in the row head and writes the member", async () => {
  const editorHost = mockEditorHost({ text: textOf(teamOf(["Engineer", "Reviewer"])) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamEditor(editorFrame(editorHost, stored), { mount: root as never, debounceMs: 60_000 });
      await editor.controller.ready();
      await settle();

      const rows = root.every("section").filter((node) => node.className.startsWith("member "));
      const head = rows[1]?.every("header")[0];
      const enabled = head?.every("input").find((input) => input.type === "checkbox");
      assert.ok(enabled !== undefined, "the row head carries the enabled switch");
      assert.equal(enabled?.checked, true, "a member with no `enabled` key reads as enabled");
      if (enabled === undefined) return;
      enabled.checked = false;
      enabled.dispatch("change");
      await editor.controller.flush();

      // The Reviewer, not the Engineer: the Engineer is the only member that writes, and
      // disabling it would leave the team with no writer, which Save rightly refuses.
      assert.equal(find(parse(editorHost.text ?? ""), "Reviewer").enabled, false);
      assert.equal(stored.size, 0, "an edit to the team is not display state");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

// ---------------------------------------------------------------------------
// A patch reaches only the fields it names, and a team the schema refuses never
// reaches the file.
// ---------------------------------------------------------------------------

test("editing the team name leaves the description; emptying the box is the only way to clear it", async () => {
  const team = teamOf(["Engineer", "Reviewer"], { team: { name: "Test team", description: "Why this team exists." } });
  const { editorHost, controller } = await openTeam(textOf(team));
  try {
    controller.editTeam({ name: "Renamed later" });
    await controller.flush();
    const renamed = parse(editorHost.text ?? "");
    assert.equal(renamed.team.name, "Renamed later", "the name the person typed is on disk");
    assert.equal(
      renamed.team.description,
      "Why this team exists.",
      "a patch that never mentions the description must leave it in the file",
    );

    controller.editTeam({ description: "   " });
    await controller.flush();
    assert.equal("description" in parse(editorHost.text ?? "").team, false, "an emptied box is what drops the key");
  } finally {
    editorHost.dispose();
  }
});

test("a structure problem is refused at the file, held in the tab, and released by fixing it", async () => {
  // A real debounce, so a value that reached the session would really reach the file: an edit
  // merely parked in the tab proves nothing about Save being refused.
  const { editorHost, controller } = await openTeam(textOf(teamOf(["Engineer", "Reviewer"])), undefined, 10);
  try {
    const before = editorHost.text;
    assert.ok(controller.editMember("Engineer", { whenToUse: "" }), "the tab takes the edit");
    await new Promise((resolve) => setTimeout(resolve, 60)); // long past the debounce, if a post were pending

    assert.equal(controller.status().saveBlocked, true, "the team is now unsavable");
    assert.match(controller.status().headline, /Save is refused/, "and the headline says so");
    assert.equal(editorHost.text, before, "the file did not move");
    assert.deepEqual(editorHost.edits, [], "and no edit was ever posted to the document");
    await assert.rejects(() => controller.flush(), /block Save.*nothing was written/, "an explicit Save is refused too");
    assert.equal(find(controller.value(), "Engineer").whenToUse, "", "the work is held in the tab, not thrown away");

    controller.editMember("Engineer", { whenToUse: WHEN });
    await controller.flush();
    assert.equal(find(parse(editorHost.text ?? ""), "Engineer").whenToUse, WHEN, "fixing the field releases it");
  } finally {
    editorHost.dispose();
  }
});

test("a rename that duplicates another member is refused rather than written as two members", async () => {
  const { editorHost, controller } = await openTeam(textOf(teamOf(["Engineer", "Reviewer"])), undefined, 10);
  try {
    const before = editorHost.text;
    assert.ok(controller.renameMember("Reviewer", "engineer"), "the tab takes the rename");
    await new Promise((resolve) => setTimeout(resolve, 60)); // long past the debounce, if a post were pending
    assert.equal(controller.status().saveBlocked, true, "names are unique ignoring case, so the team is unsavable");
    await assert.rejects(() => controller.flush(), /block Save/);
    assert.equal(editorHost.text, before, "the file still holds two distinct members, not `Engineer` twice");

    // The gate releases as soon as the team is saveable again. Names are the only identity a
    // member has, and this draft holds two that fold together, so the whole-team edit is the
    // one that can say which member to keep.
    controller.applyValue(teamOf(["Engineer", "Reviewer"]));
    await controller.flush();
    assert.deepEqual(
      parse(editorHost.text ?? "").members.map((each) => each.name),
      ["Engineer", "Reviewer"],
      "a saveable team is written again",
    );
  } finally {
    editorHost.dispose();
  }
});

// ---------------------------------------------------------------------------
// An outside write landing while the tab is mid-edit.
// ---------------------------------------------------------------------------

test("a member the editor renamed keeps the disk's edit to a field the editor never touched", () => {
  const base = teamOf(["Engineer", "Reviewer"]);
  const onDisk = structuredClone(base);
  find(onDisk, "Reviewer").whenToUse = "Rewritten on disk while its name was being changed.";
  const inTab = structuredClone(base);
  find(inTab, "Reviewer").name = "Audit";

  const merged = mergeTeam(base, onDisk, inTab);
  assert.deepEqual(merged.team.members.map((each) => each.name), ["Engineer", "Audit"]);
  assert.equal(
    find(merged.team, "Audit").whenToUse,
    "Rewritten on disk while its name was being changed.",
    "the rename is the tab's edit and the note is the disk's; both survive",
  );
  assert.deepEqual(merged.dropped, [], "nothing had to be given up");
});

test("a rename typed together with an edit of the same member refuses against a file edit", () => {
  // The tab renamed the member and edited another field of it in the same breath, so the merge
  // cannot tell whether the member the file rewrote is the one the tab renamed or the one the
  // tab deleted. It refuses; it does not guess and call the loss `dropped: []`.
  const base = teamOf(["Engineer", "Reviewer"]);
  const onDisk = structuredClone(base);
  find(onDisk, "Reviewer").whenToUse = "Rewritten on disk while the name box was emptied.";
  const inTab = structuredClone(base);
  const renamed = find(inTab, "Reviewer");
  renamed.name = "   ";
  renamed.whenToUse = "Typed while the name was being emptied.";

  const merged = mergeTeam(base, onDisk, inTab);
  assert.deepEqual(
    merged.conflicts.map((each) => [each.kind, each.key]),
    [["delete-modify", "reviewer"]],
    "the merge says it cannot tell which member the file rewrote",
  );
  assert.equal(merged.team, inTab, "the tab keeps both edits unmerged rather than losing one");
  assert.deepEqual(merged.dropped, [], "a refusal merges nothing, so it claims no loss");

  // Letting go of the field the file owns - a rename and nothing else - is what makes it merge.
  const nameOnly = structuredClone(base);
  find(nameOnly, "Reviewer").name = "   ";
  const reconciled = mergeTeam(base, onDisk, nameOnly);
  assert.deepEqual(reconciled.conflicts, []);
  assert.deepEqual(reconciled.team.members.map((each) => each.name), ["Engineer", "   "]);
  assert.equal(
    find(reconciled.team, "   ").whenToUse,
    "Rewritten on disk while the name box was emptied.",
    "the file's edit to that member is what stands",
  );
  assert.deepEqual(reconciled.dropped, [], "nothing was silently given up");
});

test("a blank rename that touches nothing but the name keeps the disk's edit to that member", () => {
  // The tab changed the name and nothing else, so every other field of that member is the
  // disk's to keep. Once the name is blank there is no key to align on, which is exactly when
  // the merge is tempted to carry the tab's stale copy across and report that nothing was lost.
  const base = teamOf(["Engineer", "Reviewer"]);
  find(base, "Reviewer").whenToUse = "base note";
  const onDisk = structuredClone(base);
  find(onDisk, "Reviewer").whenToUse = "note written on disk";
  const inTab = structuredClone(base);
  find(inTab, "Reviewer").name = "   ";

  const merged = mergeTeam(base, onDisk, inTab);
  assert.deepEqual(
    merged.team.members.map((each) => [each.name, each.whenToUse]),
    [
      ["Engineer", base.members[0]?.whenToUse],
      ["   ", "note written on disk"],
    ],
    "the name is the tab's edit and every other field stays the disk's",
  );
  assert.deepEqual(merged.dropped, [], "and nothing was given up to report");
});

test("a member renamed to a blank name mid-write survives with everything typed into it", async () => {
  const typed = "Typed into the member while its name box was being emptied.";
  const { editorHost, controller } = await openTeam(textOf(teamOf(["Engineer", "Reviewer"])));
  try {
    controller.editMember("Reviewer", { whenToUse: typed });
    controller.renameMember("Reviewer", "   ");

    const onDisk = teamOf(["Engineer", "Reviewer"]);
    find(onDisk, "Engineer").whenToUse = "Changed on disk at the same moment.";
    editorHost.replace(textOf(onDisk));
    await settle();

    const held = controller.value();
    assert.equal(held.members.length, 2, "neither member vanished for want of a name to file it under");
    const blank = held.members.find((each) => each.name.trim() === "");
    assert.ok(blank !== undefined, "the member is still held under the blank name the tab gave it");
    assert.equal(blank?.whenToUse, typed, "the work typed into it is still there");
    // The tab's view of the member it is holding stays its own; the disk's edit to the other
    // member is what the save-time merge has to reconcile, asserted on the file below.
    assert.equal(controller.status().saveBlocked, true, "a blank name is a structure problem, so nothing is written");
    await assert.rejects(() => controller.flush(), /block Save/);

    assert.ok(controller.renameMember("   ", "Auditor"), "the blank name can be fixed in the row that holds it");
    await controller.flush();
    const onFile = parse(editorHost.text ?? "");
    assert.deepEqual(onFile.members.map((each) => each.name), ["Engineer", "Auditor"]);
    assert.equal(find(onFile, "Auditor").whenToUse, typed, "fixing the name keeps the member's own work");
    assert.equal(
      find(onFile, "Engineer").whenToUse,
      "Changed on disk at the same moment.",
      "the write that landed while the tab was blocked is merged in, not overwritten",
    );
  } finally {
    editorHost.dispose();
  }
});

test("a write that lands mid-keystroke keeps the characters being typed", async () => {
  const editorHost = mockEditorHost({ text: textOf(teamOf(["Engineer", "Reviewer"])) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamEditor(editorFrame(editorHost, stored), { mount: root as never, debounceMs: 60_000 });
      await editor.controller.ready();
      await settle();

      const memberRows = () => root.every("section").filter((node) => node.className.startsWith("member "));
      const box = memberRows()[0]?.every("textarea")[0];
      assert.ok(box !== undefined, "the member row offers its When to use box");
      if (box === undefined) return;
      box.focus();
      const typed = "Half-written while the file is rewritten under the frame";
      box.value = typed; // no change event: these characters exist only on screen

      const onDisk = teamOf(["Engineer", "Reviewer"]);
      find(onDisk, "Reviewer").whenToUse = "Rewritten by another writer at the same moment.";
      editorHost.replace(textOf(onDisk));
      await settle();

      const row = memberRows().find((node) => node.getAttribute("data-member") === "Engineer");
      // Load-bearing and first: a rebuilt row leaves the old element detached but holding its
      // `.value`, so only identity can tell "kept" from "thrown away and read back".
      assert.equal(row?.every("textarea")[0], box, "the row still holds the very element being typed into");
      assert.equal(box.value, typed, "the uncommitted characters survive the redraw");

      box.dispatch("change");
      await editor.controller.flush();
      const onFile = parse(editorHost.text ?? "");
      assert.equal(find(onFile, "Engineer").whenToUse, typed, "and committing them lands them beside the disk's change");
      assert.equal(find(onFile, "Reviewer").whenToUse, "Rewritten by another writer at the same moment.");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("an outside write while a draft is held merges with the draft instead of replacing it", async () => {
  // `post` parks a value the file cannot take and never touches the session, so the session is
  // clean and an outside document does reach `onReplace`. That branch is the only thing between
  // an agent's write and the loss of everything typed into the tab.
  const { editorHost, controller } = await openTeam(textOf(teamOf(["Engineer", "Reviewer"])));
  try {
    assert.ok(controller.editMember("Engineer", { whenToUse: "" }), "the tab takes the edit that blocks Save");
    assert.equal(controller.status().saveBlocked, true, "the team is unsavable, so a draft is held");
    assert.deepEqual(editorHost.edits, [], "the session was never handed a value, so it is clean");

    const onDisk = teamOf(["Engineer", "Reviewer"]);
    find(onDisk, "Reviewer").whenToUse = "Written by an agent while the tab was blocked.";
    editorHost.replace(textOf(onDisk));
    await settle();

    const held = controller.value();
    assert.equal(
      find(held, "Reviewer").whenToUse,
      "Written by an agent while the tab was blocked.",
      "the write that landed outside is now in the tab",
    );
    assert.equal(find(held, "Engineer").whenToUse, "", "and the edit the tab was holding is still there");
    assert.deepEqual(controller.droppedEdits(), [], "nothing was given up");
  } finally {
    editorHost.dispose();
  }
});

test("the manifest names the frame the build emits", () => {
  // `EDITOR_OUT` and the manifest's entry are the same name written twice. Left unchecked, one
  // of them could be renamed and pass the build and every test here, because only the host's
  // own editor check ever compares them.
  const manifest = JSON.parse(readFileSync(`${repoRoot}/orca-plugin.json`, "utf8")) as {
    contributes: { customEditors: { id: string; entry: string }[] };
  };
  const editor = manifest.contributes.customEditors.find((each) => each.id === "team");
  assert.ok(editor !== undefined, "the manifest contributes the team editor");
  assert.equal(editor?.entry, EDITOR_OUT, "the entry Orca is told to load is the file the build writes");
});

// ---------------------------------------------------------------------------
// The case table (D54).
//
// Three review rounds each found a new way for the merge to lose a member quietly, so the
// model is specified as a table of named cases rather than as prose, and every case below
// also carries the conservation invariants. A case that passes because a member went missing
// quietly fails here: each base member must take exactly one role, and each member of the
// result must come from somewhere the merge can account for.
// ---------------------------------------------------------------------------

/** A team for the case table: the merge reads the member array and the team fields. */
function caseTeam(members: readonly Member[]): TeamFile {
  return {
    schemaVersion: 1,
    team: { name: "Case team" },
    lead: { name: "Lead", bot: "lead-bot", agent: "" },
    members: members.map((each) => structuredClone(each)),
  };
}

/** A member whose note says which copy it is, so two members cannot be mistaken for each other. */
function slot(name: string, whenToUse = "n0", agent = "pi"): Member {
  return { name, whenToUse, agent, writes: false } as Member;
}

const memberNames = (team: TeamFile): string[] => team.members.map((each) => each.name);
const memberField = (team: TeamFile, name: string, field: string): unknown =>
  (team.members.find((each) => each.name === name) as Record<string, unknown> | undefined)?.[field];

/**
 * Which base members the merge owed a report about, computed from the pairing it published and
 * the values themselves rather than from the branch that counted them.
 *
 * Equation 2 on its own cannot see a misclassification: the count of a clean file deletion and
 * the naming of a lost edit come out of the same `if/else`, so a loss quietly filed as a clean
 * deletion leaves that equation balanced. This asks the pairing and the values instead, which is
 * the only outside vantage on how the merge *classified* a loss rather than how many it tallied.
 */
function mustBeNamed(base: TeamFile, tab: TeamFile, audit: MergeAudit): string[] {
  const owned = new Set(audit.ownedBucketKeys);
  const heldByFile = new Set(audit.baseToOutside.map(([bi]) => bi));
  const tabPair = new Map(audit.baseToMine.map(([bi, mi]) => [bi, mi]));
  const named: string[] = [];
  for (const [bi, member] of base.members.entries()) {
    if (owned.has(nameKey(member.name) ?? "")) continue;
    if (heldByFile.has(bi)) continue;
    const mi = tabPair.get(bi);
    if (mi === undefined) continue;
    if (sameMemberValue(member, tab.members[mi])) continue;
    named.push(typeof member.name === "string" && member.name.trim() !== "" ? member.name : "(unnamed member)");
  }
  return named;
}

/**
 * Merge one case and hold it to the conservation invariants. A refused case is asserted to be
 * the tab's own team unchanged, which is the other half of the promise: nothing is merged, so
 * nothing can be lost.
 */
function mergeCase(base: TeamFile, disk: TeamFile, tab: TeamFile, label = "case"): {
  team: TeamFile;
  dropped: string[];
  conflicts: MergeConflict[];
} {
  const { merge, audit } = mergeTeamWithAudit(base, disk, tab);
  const where = `${label}: ${JSON.stringify(audit)}`;
  if (merge.conflicts.length > 0) {
    assert.equal(merge.team, tab, `${label}: a refused merge hands back the tab's own team, not a guess`);
    assert.deepEqual(merge.dropped, [], `${label}: a refusal merges nothing, so it has nothing to report as lost`);
    return merge;
  }
  assert.equal(
    audit.merged + audit.tabDeleted + audit.mutualDeleted + audit.diskDeletedUnchanged + merge.dropped.length,
    base.members.length - audit.bucketBaseMembers,
    `every member of the base takes exactly one role (${where})`,
  );
  assert.equal(
    merge.dropped.length + audit.diskDeletedUnchanged + audit.mutualDeleted,
    audit.diskDeleted,
    `dropped names exactly the members the file removed from under an edit (${where})`,
  );
  // Equation 2 reads the same branch that filled `dropped`, so it cannot see a loss refiled as a
  // clean deletion. This checks the classification against the pairing and the values instead.
  assert.deepEqual(
    merge.dropped,
    mustBeNamed(base, tab, audit),
    `dropped names exactly the members the tab was still working on (${where})`,
  );
  assert.equal(
    merge.team.members.length,
    audit.merged +
      audit.diskAdditions +
      audit.tabAdditions -
      audit.identicalAdditions +
      audit.diskBucketMembers +
      audit.tabBucketMembers,
    `every member of the result came from somewhere accounted for (${where})`,
  );
  return merge;
}

test("case 1: the file reorders the members while the tab edits one keeps the edit and the file's order", () => {
  const base = caseTeam([slot("A"), slot("B"), slot("C")]);
  const merged = mergeCase(base, caseTeam([slot("C"), slot("A"), slot("B")]), caseTeam([slot("A"), slot("B", "edited"), slot("C")]), "1");
  assert.deepEqual(memberNames(merged.team), ["C", "A", "B"], "the file's order wins");
  assert.equal(memberField(merged.team, "B", "whenToUse"), "edited", "and the member keeps the edit typed into it");
  assert.deepEqual(merged.dropped, []);
  assert.deepEqual(merged.conflicts, []);
});

test("case 2: both sides editing different fields of one member keeps both edits", () => {
  const base = caseTeam([slot("A"), slot("B")]);
  const merged = mergeCase(base, caseTeam([slot("A", "n0", "codex"), slot("B")]), caseTeam([slot("A", "typed"), slot("B")]), "2");
  assert.equal(memberField(merged.team, "A", "agent"), "codex", "the file's field stands");
  assert.equal(memberField(merged.team, "A", "whenToUse"), "typed", "and so does the tab's");
  assert.deepEqual(merged.conflicts, []);
});

test("case 3: both sides editing the same field of one member takes the tab's value", () => {
  const base = caseTeam([slot("A"), slot("B")]);
  const merged = mergeCase(base, caseTeam([slot("A", "on disk"), slot("B")]), caseTeam([slot("A", "typed"), slot("B")]), "3");
  assert.equal(memberField(merged.team, "A", "whenToUse"), "typed");
  assert.deepEqual(merged.conflicts, []);
});

test("case 4: a rename that touches nothing but the name keeps the file's edit to that member", () => {
  const base = caseTeam([slot("A"), slot("B")]);
  const merged = mergeCase(base, caseTeam([slot("A", "on disk"), slot("B")]), caseTeam([slot("X"), slot("B")]), "4");
  assert.deepEqual(memberNames(merged.team), ["X", "B"], "the renamed member sits where the file has it");
  assert.equal(memberField(merged.team, "X", "whenToUse"), "on disk", "the name is the tab's edit, the note the file's");
  assert.deepEqual(merged.dropped, []);
  assert.deepEqual(merged.conflicts, []);
});

test("case 5: a rename onto another member's name keeps both members", () => {
  const base = caseTeam([slot("Engineer"), slot("Reviewer")]);
  const merged = mergeCase(
    base,
    caseTeam([slot("Engineer", "on disk"), slot("Reviewer")]),
    caseTeam([slot("Engineer"), slot("engineer")]),
    "5",
  );
  assert.deepEqual(memberNames(merged.team), ["Engineer", "engineer"], "both survive: a rename never overwrites a member");
  assert.equal(memberField(merged.team, "Engineer", "whenToUse"), "on disk");
  assert.deepEqual(merged.dropped, []);
  assert.deepEqual(merged.conflicts, []);
  // The row's other clause, which the merge itself cannot state. Producing two members whose
  // names collide is legal for the merge; it is the editor that has to say so, and say so by
  // refusing to write.
  const status = teamStatus(merged.team, undefined);
  assert.equal(status.saveBlocked, true, "and Save stays blocked on the collision the merge left behind");
  assert.ok(
    status.saveIssues.some((issue) => issue.path.startsWith("members")),
    "and the blocker points at the member list, where the person can fix it",
  );
});

test("case 6: a rename onto the name of the member listed before it keeps both and follows the person", () => {
  const base = caseTeam([slot("Engineer"), slot("Reviewer")]);
  const merged = mergeCase(
    base,
    caseTeam([slot("Engineer", "eng disk"), slot("Reviewer", "rev disk")]),
    caseTeam([slot("reviewer"), slot("Reviewer")]),
    "6",
  );
  assert.deepEqual(memberNames(merged.team), ["reviewer", "Reviewer"]);
  assert.equal(memberField(merged.team, "reviewer", "whenToUse"), "eng disk", "the file's edit followed the renamed person");
  assert.equal(memberField(merged.team, "Reviewer", "whenToUse"), "rev disk");
  assert.deepEqual(merged.conflicts, []);
});

test("case 7: a colliding rename beside an edit of the member it collides with merges both", () => {
  const base = caseTeam([slot("Engineer"), slot("Reviewer")]);
  const merged = mergeCase(
    base,
    caseTeam([slot("Engineer", "eng disk", "codex"), slot("Reviewer", "rev disk")]),
    caseTeam([slot("Engineer", "n0", "pi"), slot("engineer")]),
    "7",
  );
  assert.deepEqual(memberNames(merged.team), ["Engineer", "engineer"]);
  assert.equal(memberField(merged.team, "Engineer", "agent"), "codex", "the file's edit to the member left alone stands");
  assert.equal(memberField(merged.team, "engineer", "whenToUse"), "rev disk", "and the renamed member keeps the file's edit to it");
  assert.deepEqual(merged.conflicts, []);
});

test("case 8: two members that swap names keep their own profiles, and the file's edit follows the person", () => {
  const base = caseTeam([slot("Alpha", "w1"), slot("Beta", "w2")]);
  const merged = mergeCase(
    base,
    caseTeam([slot("Alpha", "w1", "codex"), slot("Beta", "w2")]),
    caseTeam([slot("Beta", "w1"), slot("Alpha", "w2")]),
    "8",
  );
  assert.deepEqual(memberNames(merged.team), ["Beta", "Alpha"], "the members sit in the file's places under the names the tab gave them");
  assert.equal(memberField(merged.team, "Beta", "whenToUse"), "w1", "the profile went with the person, not the name");
  assert.equal(memberField(merged.team, "Beta", "agent"), "codex", "and the file's edit to that person followed them");
  assert.equal(memberField(merged.team, "Alpha", "whenToUse"), "w2");
  assert.deepEqual(merged.conflicts, []);
});

test("case 9: two members that swap names while sharing one profile stay under their own names", () => {
  const base = caseTeam([slot("Alpha", "same"), slot("Beta", "same")]);
  const merged = mergeCase(base, caseTeam([slot("Alpha", "same"), slot("Beta", "same")]), caseTeam([slot("Beta", "same"), slot("Alpha", "same")]), "9");
  assert.deepEqual(memberNames(merged.team), ["Alpha", "Beta"], "identical profiles are matched by name, in the file's order");
  assert.deepEqual(merged.conflicts, []);
});

test("case 10: a rename to a blank name that touches nothing else keeps the file's edit to that member", () => {
  const base = caseTeam([slot("Engineer"), slot("Reviewer")]);
  const merged = mergeCase(base, caseTeam([slot("Engineer"), slot("Reviewer", "on disk")]), caseTeam([slot("Engineer"), slot("   ")]), "10");
  assert.deepEqual(memberNames(merged.team), ["Engineer", "   "]);
  assert.equal(memberField(merged.team, "   ", "whenToUse"), "on disk", "a name that yields no key still merges with its own member");
  assert.deepEqual(merged.dropped, []);
  assert.deepEqual(merged.conflicts, []);
});

test("case 11: a member already blank in the base merges, renames, and deletes without duplicating", () => {
  const base = caseTeam([slot("Engineer"), slot("   ", "n1")]);

  const edited = mergeCase(base, caseTeam([slot("Engineer"), slot("   ", "n1", "codex")]), caseTeam([slot("Engineer"), slot("   ", "typed")]), "11a");
  assert.deepEqual(memberNames(edited.team), ["Engineer", "   "], "one member, not two");
  assert.equal(memberField(edited.team, "   ", "whenToUse"), "typed");
  assert.equal(memberField(edited.team, "   ", "agent"), "codex");

  const renamed = mergeCase(base, caseTeam([slot("Engineer"), slot("   ", "n1", "codex")]), caseTeam([slot("Engineer"), slot("Helper", "n1")]), "11b");
  assert.deepEqual(memberNames(renamed.team), ["Engineer", "Helper"]);
  assert.equal(memberField(renamed.team, "Helper", "agent"), "codex");

  const deleted = mergeCase(base, structuredClone(base), caseTeam([slot("Engineer")]), "11c");
  assert.deepEqual(memberNames(deleted.team), ["Engineer"]);
  assert.deepEqual(deleted.dropped, [], "the tab deleted it and the file agreed");

  const gone = mergeCase(base, caseTeam([slot("Engineer")]), caseTeam([slot("Engineer"), slot("   ", "typed")]), "11d");
  assert.deepEqual(memberNames(gone.team), ["Engineer"], "the file's deletion stands");
  assert.deepEqual(gone.dropped, ["(unnamed member)"], "and the work typed into it is said out loud");
});

test("case 12: a duplicate name the tab never touches keeps whatever the file did inside it", () => {
  const base = caseTeam([slot("Twin", "a"), slot("Twin", "b"), slot("Other")]);
  const merged = mergeCase(
    base,
    caseTeam([slot("Twin", "a rewritten"), slot("Twin", "b rewritten"), slot("Other", "n0", "codex")]),
    caseTeam([slot("Twin", "a"), slot("Twin", "b"), slot("Other", "n0", "codex")]),
    "12",
  );
  assert.deepEqual(
    merged.team.members.slice(0, 2).map((each) => each.whenToUse),
    ["a rewritten", "b rewritten"],
    "the file's copies stand as written",
  );
  assert.equal(merged.team.members.length, 3, "and no copy of the tab's is added beside them");
  assert.deepEqual(merged.dropped, []);
  assert.deepEqual(merged.conflicts, []);
});

test("case 13: a duplicate name with one copy unchanged on both sides pairs cleanly instead of refusing", () => {
  const base = caseTeam([slot("Twin", "a"), slot("Twin", "b")]);
  const merged = mergeCase(base, caseTeam([slot("Twin", "a"), slot("Twin", "b disk")]), caseTeam([slot("Twin", "a"), slot("Twin", "b", "codex")]), "13");
  assert.equal(merged.team.members.length, 2, "both twins are still there");
  assert.deepEqual(merged.team.members.map((each) => each.whenToUse), ["a", "b disk"], "the file's edit stands");
  assert.deepEqual(merged.team.members.map((each) => each.agent), ["pi", "codex"], "the tab's edit stands");
  assert.deepEqual(merged.conflicts, []);
});

test("case 14: a duplicate name both sides rewrote refuses rather than guessing which is which", () => {
  const base = caseTeam([slot("Twin", "a"), slot("Twin", "b")]);
  const tab = caseTeam([slot("Twin", "a tab"), slot("Twin", "b tab")]);
  const merged = mergeCase(base, caseTeam([slot("Twin", "a disk"), slot("Twin", "b disk")]), tab, "14");
  assert.deepEqual(merged.conflicts.map((each) => [each.kind, each.key]), [["ambiguous-identity", "twin"]]);
  assert.match(merged.conflicts[0]?.message ?? "", /share a name/, "the refusal says what cannot be told apart");
});

test("case 15: the tab and the file adding the same name keep one member, and adding it differently keep both", () => {
  const base = caseTeam([slot("A")]);
  const same = mergeCase(base, caseTeam([slot("A"), slot("New", "the same")]), caseTeam([slot("A"), slot("New", "the same")]), "15a");
  assert.deepEqual(memberNames(same.team), ["A", "New"], "one member, at the file's place");

  const apart = mergeCase(base, caseTeam([slot("A"), slot("New", "the file's")]), caseTeam([slot("A"), slot("New", "the tab's")]), "15b");
  assert.deepEqual(memberNames(apart.team), ["A", "New", "New"], "both are kept: the tab never overwrites a member the file added");
  assert.deepEqual(apart.team.members.map((each) => each.whenToUse), ["n0", "the file's", "the tab's"]);
  assert.deepEqual(apart.conflicts, []);
});

test("case 16: the file deleting a member the tab was editing or renaming reports it and does not resurrect it", () => {
  const base = caseTeam([slot("A"), slot("Reviewer")]);
  const edited = mergeCase(base, caseTeam([slot("A")]), caseTeam([slot("A"), slot("Reviewer", "typed")]), "16a");
  assert.deepEqual(memberNames(edited.team), ["A"]);
  assert.deepEqual(edited.dropped, ["Reviewer"], "the edit had nowhere to land, and that is said");

  const renamed = mergeCase(base, caseTeam([slot("A")]), caseTeam([slot("A"), slot("Audit")]), "16b");
  assert.deepEqual(memberNames(renamed.team), ["A"], "a rename of a member the file deleted is not written back as an addition");
  assert.deepEqual(renamed.dropped, ["Reviewer"]);
});

test("case 17: the file deleting a member the tab left alone just deletes it", () => {
  const base = caseTeam([slot("A"), slot("Reviewer")]);
  const merged = mergeCase(base, caseTeam([slot("A")]), structuredClone(base), "17");
  assert.deepEqual(memberNames(merged.team), ["A"]);
  assert.deepEqual(merged.dropped, [], "nothing was in progress, so there is nothing to report");
});

test("case 18: the file renaming a member wins, and the tab's edit to the old name is reported, not moved", () => {
  const base = caseTeam([slot("Engineer"), slot("Other")]);
  const onDisk = caseTeam([slot("Impl"), slot("Other")]);
  const edited = mergeCase(base, onDisk, caseTeam([slot("Engineer", "typed"), slot("Other")]), "18a");
  assert.deepEqual(memberNames(edited.team), ["Impl", "Other"], "the file's name stands and the old one is not resurrected");
  assert.deepEqual(edited.dropped, ["Engineer"], "and the edit that cannot follow is named");

  const untouched = mergeCase(base, onDisk, structuredClone(base), "18b");
  assert.deepEqual(memberNames(untouched.team), ["Impl", "Other"]);
  assert.deepEqual(untouched.dropped, []);
});

test("case 19: the tab deleting a member the file also changed refuses instead of deleting the change", () => {
  const base = caseTeam([slot("A"), slot("Reviewer")]);
  const untouched = mergeCase(base, structuredClone(base), caseTeam([slot("A")]), "19a");
  assert.deepEqual(memberNames(untouched.team), ["A"], "with the file silent, the tab's deletion wins");
  assert.deepEqual(untouched.conflicts, []);

  const modified = caseTeam([slot("A"), slot("Reviewer", "written on disk")]);
  const refused = mergeCase(base, modified, caseTeam([slot("A")]), "19b");
  assert.deepEqual(refused.conflicts.map((each) => [each.kind, each.key]), [["delete-modify", "reviewer"]]);
  assert.match(refused.conflicts[0]?.message ?? "", /"Reviewer" is in dispute/, "it names the name in dispute");
  assert.match(refused.conflicts[0]?.message ?? "", /The file has /, "and what the file's copy says, so restoring it is readable");
  assert.match(refused.conflicts[0]?.message ?? "", /written on disk/, "down to the value the file wrote");
  assert.match(refused.conflicts[0]?.message ?? "", /discard the tab's changes and load the file/, "and the one action that always works");
  assert.doesNotMatch(refused.conflicts[0]?.message ?? "", /removing/, "the tab deleted this one, so no other word goes on it");
});

test("case 19c: the tab deleting every member under a shared name the file only rearranged is a clean deletion", () => {
  const base = caseTeam([slot("Twin", "a"), slot("Twin", "b"), slot("Other")]);
  const merged = mergeCase(base, caseTeam([slot("Twin", "b"), slot("Twin", "a"), slot("Other")]), caseTeam([slot("Other")]), "19c");
  assert.deepEqual(memberNames(merged.team), ["Other"], "both are gone, which is what the tab and the file both say");
  assert.deepEqual(merged.dropped, [], "nothing was in progress, so nothing is reported lost");
  assert.deepEqual(merged.conflicts, []);
});

test("case 19d: the tab deleting every member under a shared name the file rewrote refuses as a disagreement", () => {
  const base = caseTeam([slot("Twin", "a"), slot("Twin", "b"), slot("Other")]);
  const refused = mergeCase(
    base,
    caseTeam([slot("Twin", "a rewritten"), slot("Twin", "b rewritten"), slot("Other")]),
    caseTeam([slot("Other")]),
    "19d",
  );
  assert.deepEqual(
    refused.conflicts.map((each) => [each.kind, each.key]),
    [["delete-modify", "twin"]],
    "the merge names the disagreement once, rather than calling it a question of identity, or one refusal per member",
  );
});

test("case 20: an addition that could be a rename of either of two alike members is an addition, unless the file changed one", () => {
  const base = caseTeam([slot("Alpha"), slot("Beta", "same"), slot("Gamma", "same")]);
  const inTab = caseTeam([slot("Alpha"), slot("Delta", "new")]);
  const added = mergeCase(base, structuredClone(base), inTab, "20a");
  assert.deepEqual(memberNames(added.team), ["Alpha", "Delta"], "the tab deleted both alike members and added one");
  assert.deepEqual(added.conflicts, []);

  const changed = mergeCase(base, caseTeam([slot("Alpha"), slot("Beta", "written on disk"), slot("Gamma", "same")]), inTab, "20b");
  assert.deepEqual(changed.conflicts.map((each) => each.kind), ["delete-modify"], "the file changed one of them, so which one is not the merge's to guess");
});

test("case 21: a rename typed together with an edit of the same member refuses against a file edit", () => {
  const base = caseTeam([slot("Engineer"), slot("Reviewer")]);
  const inTab = caseTeam([slot("Engineer"), slot("Audit", "typed")]);
  const refused = mergeCase(base, caseTeam([slot("Engineer"), slot("Reviewer", "n0", "codex")]), inTab, "21");
  assert.deepEqual(refused.conflicts.map((each) => [each.kind, each.key]), [["delete-modify", "reviewer"]]);
  assert.equal(refused.team, inTab, "the tab keeps both edits, unmerged, until the person resolves it");
});

/** Pick one element of `list` from the stream `next`. */
function pick<T>(next: () => number, list: readonly T[]): T {
  return list[Math.floor(next() * list.length)] as T;
}

/** A reproducible stream, so a failure names a seed a later run can replay. */
function random(seed: number): () => number {
  let state = (seed * 2654435761) >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** The same members in a new order, which is what an agent sorting the file does to it. */
function shuffle<T>(next: () => number, list: readonly T[]): T[] {
  const out = [...list];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(next() * (index + 1));
    const held = out[index] as T;
    out[index] = out[swap] as T;
    out[swap] = held;
  }
  return out;
}

/** One side's version of the base: reordered, edited, renamed, deleted, added or duplicated. */
function derive(next: () => number, base: TeamFile, names: readonly string[], notes: readonly string[]): TeamFile {
  let members = shuffle(next, structuredClone(base.members));
  const operations = Math.floor(next() * 4);
  for (let step = 0; step < operations; step += 1) {
    const roll = next();
    const target = members.length === 0 ? undefined : pick(next, members);
    if (roll < 0.2 && members.length > 1) {
      members.splice(Math.floor(next() * members.length), 1);
    } else if (roll < 0.4 && target !== undefined) {
      target.whenToUse = pick(next, notes);
    } else if (roll < 0.55 && target !== undefined) {
      target.name = pick(next, names);
    } else if (roll < 0.7) {
      members.push(slot(pick(next, names), pick(next, notes), pick(next, ["pi", "codex"])));
    } else if (target !== undefined) {
      members.push(structuredClone(target));
    }
  }
  return { ...base, members };
}

test("no combination of reorder, rename, duplicate, blank, add and delete loses a member quietly", () => {
  // Three rounds found a silent loss one review at a time, each in a shape no named case had
  // reached. This generates the shapes instead, and holds every one of them to the same
  // conservation equations the named cases carry, so the next one has to be derived.
  const names = ["Alpha", "alpha", "Beta", "Twin", "twin ", "Solo", "", "   "];
  const notes = ["n1", "n2", "n3"];
  let refused = 0;
  let merged = 0;

  for (let seed = 1; seed <= 500; seed += 1) {
    const next = random(seed);
    const count = 1 + Math.floor(next() * 4);
    const base = caseTeam(Array.from({ length: count }, () => slot(pick(next, names), pick(next, notes), pick(next, ["pi", "codex"]))));
    const disk = derive(next, base, names, notes);
    const tab = derive(next, base, names, notes);
    const { merge, audit } = mergeTeamWithAudit(base, disk, tab);
    const where = `seed ${seed}\n base ${JSON.stringify(base.members.map((each) => [each.name, each.whenToUse, each.agent]))}\n disk ${JSON.stringify(disk.members.map((each) => [each.name, each.whenToUse, each.agent]))}\n tab  ${JSON.stringify(tab.members.map((each) => [each.name, each.whenToUse, each.agent]))}`;

    if (merge.conflicts.length > 0) {
      refused += 1;
      assert.equal(merge.team, tab, `a refused merge hands back the tab's own team (${where})`);
      assert.deepEqual(merge.dropped, [], `a refusal merges nothing (${where})`);
      continue;
    }
    merged += 1;
    assert.equal(
      audit.merged + audit.tabDeleted + audit.mutualDeleted + audit.diskDeletedUnchanged + merge.dropped.length,
      base.members.length - audit.bucketBaseMembers,
      `every member of the base takes exactly one role (${where}) ${JSON.stringify(audit)}`,
    );
    assert.equal(
      merge.dropped.length + audit.diskDeletedUnchanged + audit.mutualDeleted,
      audit.diskDeleted,
      `dropped names exactly the members lost from under an edit (${where}) ${JSON.stringify(audit)}`,
    );
    // The classification, not just the tally: a loss filed as a clean file deletion leaves the
    // three equations above balanced and fails here.
    assert.deepEqual(
      merge.dropped,
      mustBeNamed(base, tab, audit),
      `dropped names exactly the members the tab was still working on (${where}) ${JSON.stringify(audit)}`,
    );
    assert.equal(
      merge.team.members.length,
      audit.merged +
        audit.diskAdditions +
        audit.tabAdditions -
        audit.identicalAdditions +
        audit.diskBucketMembers +
        audit.tabBucketMembers,
      `every member of the result is accounted for (${where}) ${JSON.stringify(audit)}`,
    );
  }

  assert.ok(merged > 100, `the generated cases must mostly merge (${merged} merged, ${refused} refused)`);
  assert.ok(refused > 0, `the generated cases must reach some genuine ambiguity (${refused} refused)`);
});

// ---------------------------------------------------------------------------
// A merge that refuses, and what the tab does about it.
// ---------------------------------------------------------------------------

test("a duplicate-name draft and a write from outside refuse instead of deleting a member", async () => {
  // The case three review rounds kept finding: a team whose two members share a name, the
  // person editing one of them, and another writer reaching for the file at the same moment.
  // The merge used to answer that by dropping a member and reporting nothing lost.
  const base = teamOf(["Twin", "Twin", "Engineer"]);
  const { editorHost, controller } = await openTeam(textOf(base));
  try {
    const inTab = structuredClone(controller.value());
    inTab.members[0] = { ...inTab.members[0], whenToUse: "Rewritten in the tab, first twin." };
    inTab.members[1] = { ...inTab.members[1], whenToUse: "Rewritten in the tab, second twin." };
    controller.applyValue(inTab);
    assert.equal(controller.status().saveBlocked, true, "the team is held: two members share a name");

    const onDisk = structuredClone(base);
    onDisk.members[0] = { ...onDisk.members[0], whenToUse: "Rewritten on disk, first twin." };
    onDisk.members[1] = { ...onDisk.members[1], whenToUse: "Rewritten on disk, second twin." };
    editorHost.replace(textOf(onDisk));
    await settle();

    assert.deepEqual(
      controller.conflicts().map((each) => each.kind),
      ["ambiguous-identity"],
      "the merge refuses rather than choosing which twin is which",
    );
    assert.equal(controller.value().members.length, 3, "no member is quietly deleted");
    assert.deepEqual(controller.droppedEdits(), [], "a refusal that merges nothing does not report an empty loss");
    assert.equal(find(controller.value(), "Twin").whenToUse, "Rewritten in the tab, first twin.", "the tab keeps what the person typed");
    assert.equal(editorHost.text, textOf(onDisk), "the file is left exactly as the other writer wrote it");
    assert.equal(controller.status().saveBlocked, true, "and Save stays refused while the merge cannot tell them apart");
    await assert.rejects(() => controller.flush(), /refused to guess/);
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("naming the two members apart resolves the refusal, and every side lands in the file", async () => {
  // There is no "keep mine / load theirs" button. The way out of a refusal is to say which
  // member is which, because posting re-runs the merge against what the file holds now.
  const base = teamOf(["Twin", "Twin", "Engineer"]);
  const { editorHost, controller } = await openTeam(textOf(base));
  try {
    const inTab = structuredClone(controller.value());
    inTab.members[0] = { ...inTab.members[0], whenToUse: "The tab's note on the first twin." };
    inTab.members[1] = { ...inTab.members[1], whenToUse: "The tab's note on the second twin." };
    controller.applyValue(inTab);

    // The file only rearranged the two members that share a name, which is enough to make the
    // merge refuse while the tab is rewriting both of them.
    const onDisk = structuredClone(base);
    onDisk.members = [structuredClone(base.members[1]), structuredClone(base.members[0]), structuredClone(base.members[2])];
    editorHost.replace(textOf(onDisk));
    await settle();
    assert.deepEqual(controller.conflicts().map((each) => each.kind), ["ambiguous-identity"]);

    // A second writer reaches the same file while the tab is still refused. The refusal has to
    // track that, or resolving it would write straight over the second writer.
    const later = structuredClone(onDisk);
    find(later, "Engineer").whenToUse = "Written by a third hand while the tab was refused.";
    editorHost.replace(textOf(later));
    await settle();
    assert.deepEqual(controller.conflicts().map((each) => each.kind), ["ambiguous-identity"], "still refused, and still holding");

    const written = structuredClone(controller.value());
    written.members = [
      { ...written.members[0], name: "Alpha" },
      { ...written.members[1], name: "Beta" },
      structuredClone(written.members[2] as Member),
    ];
    controller.applyValue(written);

    assert.equal(controller.conflicts().length, 0, "distinct names give the merge something to line up on");
    assert.equal(controller.status().saveBlocked, false);
    await controller.flush();

    const onFile = parse(editorHost.text ?? "");
    assert.deepEqual(onFile.members.map((each) => each.name), ["Engineer", "Alpha", "Beta"]);
    assert.equal(find(onFile, "Alpha").whenToUse, "The tab's note on the first twin.", "the tab's work is written");
    assert.equal(find(onFile, "Beta").whenToUse, "The tab's note on the second twin.", "both of it");
    assert.equal(
      find(onFile, "Engineer").whenToUse,
      "Written by a third hand while the tab was refused.",
      "and so is the write that landed while the merge was refused",
    );
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("a tab delete against a member the file changed refuses instead of deleting the change", async () => {
  const base = teamOf(["Engineer", "Reviewer"]);
  const { editorHost, controller } = await openTeam(textOf(base));
  try {
    const without = structuredClone(controller.value());
    without.members = without.members.filter((each) => each.name !== "Reviewer");
    controller.applyValue(without);

    const onDisk = structuredClone(base);
    find(onDisk, "Reviewer").whenToUse = "Written on disk while the tab was deleting it.";
    editorHost.replace(textOf(onDisk));
    await settle();

    await assert.rejects(
      () => controller.flush(),
      /"Reviewer" is in dispute.*The file has .*Written on disk while the tab was deleting it\..*discard the tab's changes and load the file/s,
      "the refusal names the member, shows the file's copy, and offers the one action",
    );
    assert.doesNotMatch(controller.conflicts()[0]?.message ?? "", /removing/, "a deletion is called a deletion");
    assert.deepEqual(controller.conflicts().map((each) => [each.kind, each.key]), [["delete-modify", "reviewer"]]);
    assert.equal(controller.status().saveBlocked, true);
    assert.equal(editorHost.text, textOf(onDisk), "the file keeps the change the tab was about to delete");

    // Letting go of the removal is the way out, and it merges the member back in with the file's change.
    const restored = structuredClone(controller.value());
    restored.members.push(structuredClone(find(base, "Reviewer")));
    controller.applyValue(restored);
    await controller.flush();
    const onFile = parse(editorHost.text ?? "");
    assert.deepEqual(onFile.members.map((each) => each.name), ["Engineer", "Reviewer"]);
    assert.equal(
      find(onFile, "Reviewer").whenToUse,
      "Written on disk while the tab was deleting it.",
      "the file's edit is what stands, because the tab never had one",
    );
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("a held draft the file can now take is written, not refused, and both sides land", async () => {
  // The invariant this pins: a draft is held exactly while saving is blocked. An outside writer
  // fixing the blocking field must end with the tab's edit and the file's fix both written,
  // under a headline that says so.
  const base = teamOf(["Engineer", "Reviewer"]);
  find(base, "Reviewer").whenToUse = "tbd"; // a placeholder, so the team cannot be saved as it stands
  const { editorHost, controller } = await openTeam(textOf(base));
  try {
    assert.equal(controller.status().saveBlocked, true, "the file as opened is unsavable");
    assert.ok(controller.editMember("Engineer", { agent: "codex" }), "the tab takes an edit while Save is blocked");
    assert.equal(controller.status().saveBlocked, true, "and it stays blocked, because the draft inherits it");

    const repaired = structuredClone(base);
    find(repaired, "Reviewer").whenToUse = "Repaired on disk by another writer.";
    editorHost.replace(textOf(repaired));
    await settle();

    assert.equal(controller.status().saveBlocked, false, "the tab is saveable again the moment the file fixes the blocker");
    assert.match(controller.status().headline, /^Team OK/, "and the headline says so rather than hiding an unsaved draft");

    await controller.flush();
    const onFile = parse(editorHost.text ?? "");
    assert.equal(find(onFile, "Engineer").agent, "codex", "the tab's edit is written");
    assert.equal(find(onFile, "Reviewer").whenToUse, "Repaired on disk by another writer.", "and so is the file's fix");
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("two writes from outside while a draft is blocked still report what they took away", async () => {
  // A held draft is merged against what the tab last had accepted, not against what the tab
  // hopes to write. Advance that too eagerly and the second write's deletion looks like a change
  // the tab never cared about, and goes unreported.
  const base = teamOf(["Engineer", "Reviewer", "Triage"]);
  find(base, "Triage").whenToUse = "tbd"; // the blocker, on a member the tab never touches
  const { editorHost, controller } = await openTeam(textOf(base));
  try {
    assert.ok(controller.editMember("Reviewer", { whenToUse: "Typed in the tab." }), "the tab takes an edit while Save is blocked");

    const first = structuredClone(base);
    find(first, "Engineer").whenToUse = "Edited on disk by one hand.";
    editorHost.replace(textOf(first));
    await settle();
    assert.equal(controller.status().saveBlocked, true, "the first write did not fix the blocker, so the draft stays held");

    const second = structuredClone(first);
    second.members = second.members.filter((each) => each.name !== "Reviewer");
    editorHost.replace(textOf(second));
    await settle();

    assert.deepEqual(
      controller.droppedEdits(),
      ["Reviewer"],
      "the work typed into the member the second write removed is said out loud",
    );
    assert.equal(editorHost.text, textOf(second), "and the file is still what the other writer wrote");
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

// ---------------------------------------------------------------------------
// Round 4: the row that holds the keyboard, the tab that cannot save, and the
// refusal that outlives its cause.
// ---------------------------------------------------------------------------

/** The rows the frame drew, in the order it drew them. */
function memberRows(root: FakeElement): FakeElement[] {
  return root.every("section").filter((node) => node.className.startsWith("member "));
}

test("text typed into a member's row reaches that member when the file reorders the list", async () => {
  // The row holds the keyboard, so it survives the redraw as the same element - which is also
  // the only thing that can make it address a member it was not drawn for. Driven through the
  // frame on purpose: driving the controller by name cannot see this.
  const base = teamOf(["Alpha", "Beta", "Gamma"]);
  const editorHost = mockEditorHost({ text: textOf(base) });
  const stored = new Map<string, unknown>();
  const typed = "Typed into Beta while the file reordered itself.";
  try {
    await withDom(async (root) => {
      const editor = startTeamEditor(editorFrame(editorHost, stored), { mount: root as never, debounceMs: 60_000 });
      await editor.controller.ready();
      await settle();

      const box = memberRows(root).find((node) => node.getAttribute("data-member") === "Beta")?.every("textarea")[0];
      assert.ok(box !== undefined, "Beta's row offers its When to use box");
      if (box === undefined) return;
      box.focus();
      box.value = typed;

      const rotated = structuredClone(base);
      rotated.members = ["Gamma", "Alpha", "Beta"].map((name) => structuredClone(find(base, name)));
      editorHost.replace(textOf(rotated));
      await settle();

      box.dispatch("change");
      await settle();
      await editor.controller.flush();

      const onFile = parse(editorHost.text ?? "");
      assert.equal(find(onFile, "Beta").whenToUse, typed, "the text reached the member it was typed into");
      assert.equal(find(onFile, "Alpha").whenToUse, find(base, "Alpha").whenToUse, "the member nobody typed into keeps its own text");
      assert.equal(find(onFile, "Gamma").whenToUse, find(base, "Gamma").whenToUse, "and so does the third");
      assert.deepEqual(editor.controller.droppedEdits(), [], "nothing was given up on the way");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("a name typed into a member's row renames that member when the file reorders the list", async () => {
  const base = teamOf(["Alpha", "Beta", "Gamma"]);
  const editorHost = mockEditorHost({ text: textOf(base) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamEditor(editorFrame(editorHost, stored), { mount: root as never, debounceMs: 60_000 });
      await editor.controller.ready();
      await settle();

      const nameBox = memberRows(root)
        .find((node) => node.getAttribute("data-member") === "Beta")
        ?.every("input")
        .find((node) => node.value === "Beta");
      assert.ok(nameBox !== undefined, "Beta's row offers its name box");
      if (nameBox === undefined) return;
      nameBox.focus();
      nameBox.value = "Delta";

      const rotated = structuredClone(base);
      rotated.members = ["Gamma", "Alpha", "Beta"].map((name) => structuredClone(find(base, name)));
      editorHost.replace(textOf(rotated));
      await settle();

      nameBox.dispatch("change");
      await settle();
      await editor.controller.flush();

      const onFile = parse(editorHost.text ?? "");
      assert.deepEqual(
        onFile.members.map((each) => each.name),
        ["Gamma", "Alpha", "Delta"],
        "the member the person was renaming changed its name, and no other member did",
      );
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("a member added at the front of the file does not shift a row's text onto another member", async () => {
  const base = teamOf(["Alpha", "Beta"]);
  const editorHost = mockEditorHost({ text: textOf(base) });
  const stored = new Map<string, unknown>();
  const typed = "Typed into Alpha while another member was added above it.";
  try {
    await withDom(async (root) => {
      const editor = startTeamEditor(editorFrame(editorHost, stored), { mount: root as never, debounceMs: 60_000 });
      await editor.controller.ready();
      await settle();

      const box = memberRows(root).find((node) => node.getAttribute("data-member") === "Alpha")?.every("textarea")[0];
      assert.ok(box !== undefined, "Alpha's row offers its When to use box");
      if (box === undefined) return;
      box.focus();
      box.value = typed;

      const grown = structuredClone(base);
      grown.members = [member("Newcomer", { whenToUse: "Added at the front by another writer." }), ...structuredClone(base.members).map((each, index) => ({ ...each, writes: index === 1 ? true : false }))];
      grown.members[0] = { ...grown.members[0] as Member, writes: true };
      grown.members[1] = { ...grown.members[1] as Member, writes: false };
      editorHost.replace(textOf(grown));
      await settle();

      box.dispatch("change");
      await settle();
      await editor.controller.flush();

      const onFile = parse(editorHost.text ?? "");
      assert.equal(find(onFile, "Alpha").whenToUse, typed, "the text stayed with the member it was typed into");
      assert.equal(find(onFile, "Newcomer").whenToUse, "Added at the front by another writer.", "the new member keeps its own text");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("a row whose member has left the file commits nothing and says so", async () => {
  const base = teamOf(["Alpha", "Beta"]);
  const { editorHost, controller } = await openTeam(textOf(base));
  try {
    controller.editMemberAt(1, { whenToUse: "first edit" }, { key: "beta", slot: 0 });
    const without = structuredClone(base);
    without.members = without.members.filter((each) => each.name !== "Beta");
    controller.applyValue(without);

    assert.equal(
      controller.editMemberAt(1, { whenToUse: "typed into the gone member" }, { key: "beta", slot: 0 }),
      false,
      "the row cannot address anything, so the controller refuses it",
    );
    assert.equal(controller.value().members.length, 1, "nothing was written under another member");
    assert.match(controller.notice() ?? "", /no longer in the file/, "and the person is told, not left wondering");
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("the refusal names the member in dispute, shows the file's copy, and does not call a rename a removal", async () => {
  // Probe P3: the person rewrites two rows that share a name, then gives them names of their
  // own, and the file has rewritten the same two members. The merge cannot tell which is which,
  // so it refuses - and what it says has to be something the person can act on.
  const base = teamOf(["Twin", "Twin"]);
  const { editorHost, controller } = await openTeam(textOf(base));
  try {
    controller.editMemberAt(0, { whenToUse: "The tab's note on the first twin." }, { key: "twin", slot: 0 });
    controller.editMemberAt(1, { whenToUse: "The tab's note on the second twin." }, { key: "twin", slot: 1 });

    const onDisk = structuredClone(base);
    onDisk.members[0] = { ...onDisk.members[0] as Member, whenToUse: "The file's note on the first twin." };
    onDisk.members[1] = { ...onDisk.members[1] as Member, whenToUse: "The file's note on the second twin." };
    editorHost.replace(textOf(onDisk));
    await settle();
    assert.deepEqual(controller.conflicts().map((each) => each.kind), ["ambiguous-identity"], "the first refusal is the names");

    controller.renameMemberAt(0, "Alpha", { key: "twin", slot: 0 });
    controller.renameMemberAt(1, "Beta", { key: "twin", slot: 1 });

    const conflicts = controller.conflicts();
    assert.deepEqual(conflicts.map((each) => each.kind), ["delete-modify"], "renaming both away is read as a disagreement with the file");
    const message = conflicts[0]?.message ?? "";
    assert.match(message, /"Twin"/, "it names the name that is in dispute");
    assert.match(message, /The file has/, "it shows what the file's copy says, so restoring it is something the person can see");
    assert.match(message, /The file's note on the first twin\./, "down to the value");
    assert.match(message, /[Dd]iscard/, "and it offers the way out that always works");
    assert.doesNotMatch(message, /removing/, "the person never removed anything, so that is not what they read");
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("a tab that cannot save is freed by one action, and that action takes two presses", async () => {
  const base = teamOf(["Twin", "Twin"]);
  const editorHost = mockEditorHost({ text: textOf(base) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamEditor(editorFrame(editorHost, stored), { mount: root as never, debounceMs: 60_000 });
      await editor.controller.ready();
      await settle();
      const controller = editor.controller;

      controller.editMemberAt(0, { whenToUse: "The tab's note on the first twin." }, { key: "twin", slot: 0 });
      controller.editMemberAt(1, { whenToUse: "The tab's note on the second twin." }, { key: "twin", slot: 1 });
      const onDisk = structuredClone(base);
      onDisk.members[0] = { ...onDisk.members[0] as Member, whenToUse: "The file's note on the first twin." };
      onDisk.members[1] = { ...onDisk.members[1] as Member, whenToUse: "The file's note on the second twin." };
      editorHost.replace(textOf(onDisk));
      await settle();
      controller.renameMemberAt(0, "Alpha", { key: "twin", slot: 0 });
      controller.renameMemberAt(1, "Beta", { key: "twin", slot: 1 });
      assert.equal(controller.status().saveBlocked, true, "the tab cannot save, which is the whole problem");

      // Re-read the button each time: a redraw replaces it, and a person reads the label that is
      // actually on screen, not the one they first saw.
      const button = () => root.every("button").find((node) => node.className === "discard-changes");
      assert.ok(button() !== undefined, "the refusal offers one action");
      assert.match(button()?.textContent ?? "", /[Dd]iscard/, "and says what it does");

      button()?.dispatch("click");
      await settle();
      assert.equal(controller.conflicts().length, 1, "the first press only asks");
      assert.equal(editorHost.text, textOf(onDisk), "and writes nothing");
      assert.match(button()?.textContent ?? "", /2 members/, "the second press names what is about to be thrown away");
      assert.match(button()?.textContent ?? "", /typed/, "and says the text being typed is lost");

      button()?.dispatch("click");
      await settle();
      assert.deepEqual(controller.conflicts(), [], "the second press acts");
      // The file's members, the file's values: a discard that left the tab holding what it had
      // opened with would look identical by name and differ by everything the person can see.
      assert.deepEqual(
        controller.value().members.map((each) => [each.name, each.whenToUse]),
        onDisk.members.map((each) => [each.name, each.whenToUse]),
        "the tab now holds the file's members and the file's values",
      );
      assert.equal(editorHost.text, textOf(onDisk), "the file is what the other writer left, byte for byte");
      // The file's team has two members sharing a name, so the tab that holds it is blocked by
      // the structure rules, not by the merge - and a save attempt writes nothing at all.
      await assert.rejects(() => controller.flush(), /block Save/);
      assert.equal(editorHost.text, textOf(onDisk), "and a save attempt writes nothing over the file");
      assert.equal(
        controller.status().saveIssues.some((issue) => /in dispute/.test(issue.message)),
        false,
        "the merge has nothing left to refuse, which is what had been stranding the tab",
      );
      // The tab is alive: the person can go on from what the file holds, and Save works from here.
      controller.renameMember("Twin", "Alpha");
      controller.renameMember("Twin", "Beta");
      assert.deepEqual(controller.conflicts(), [], "and nothing refuses as they do");
      await controller.flush();
      assert.deepEqual(memberNames(parse(editorHost.text ?? "")), ["Alpha", "Beta"], "the tab can save again");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("a discard takes the tab's text out of the session, so no later save can write it", async () => {
  // The state that matters is the one the other discard test does not reach: the tab has already
  // posted its value, so the session holds it as unaccepted work when the merge refuses. A discard
  // that only clears the controller's own state leaves that value sitting in the session, and the
  // next save - Orca's, not the person's - writes work they just told the editor to throw away.
  const base = teamOf(["Alpha", "Beta"]);
  const { editorHost, controller } = await openTeam(textOf(base));
  try {
    // The tab deletes a member, which is a clean team, so the value really does reach the
    // session and sits there as unaccepted work.
    const without = structuredClone(base);
    without.members = [find(base, "Alpha")];
    controller.applyValue(without);
    assert.equal(controller.status().saveBlocked, false, "the tab's team is savable, so it was posted");

    const onDisk = structuredClone(base);
    find(onDisk, "Beta").whenToUse = "Rewritten in the file while the tab was deleting it.";
    editorHost.conflictNext(textOf(onDisk));
    await assert.rejects(() => controller.flush(), /is in dispute/);
    assert.deepEqual(controller.conflicts().map((each) => each.kind), ["delete-modify"], "the merge refuses between the two");

    controller.armDiscard();
    assert.equal(controller.discardToDisk(), true);
    assert.deepEqual(controller.conflicts(), [], "the refusal is gone");
    assert.deepEqual(memberNames(controller.value()), ["Alpha", "Beta"], "the tab holds the file's members");
    assert.equal(
      find(controller.value(), "Beta").whenToUse,
      "Rewritten in the file while the tab was deleting it.",
      "including the value the other writer put there",
    );

    await controller.flush();
    const onFile = parse(editorHost.text ?? "");
    assert.deepEqual(memberNames(onFile), ["Alpha", "Beta"], "a save after the discard cannot resurrect the thrown-away deletion");
    assert.equal(
      find(onFile, "Beta").whenToUse,
      "Rewritten in the file while the tab was deleting it.",
      "and it cannot overwrite the other writer's text either",
    );
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("a refusal clears itself when the file becomes readable again", async () => {
  const base = teamOf(["Engineer", "Reviewer"]);
  const { editorHost, controller } = await openTeam(textOf(base));
  try {
    controller.editMember("Engineer", { model: "gpt-test" });
    editorHost.conflictNext("{ this is not JSON");
    await assert.rejects(() => controller.flush(), /not valid JSON|block Save/i);
    assert.match(controller.refusal() ?? "", /not valid JSON/, "while the file is unreadable the tab says why");

    editorHost.replace(textOf(teamOf(["Engineer", "Reviewer"])));
    await settle();

    assert.equal(controller.refusal(), undefined, "the file is readable again, so that reason is gone");
    assert.equal(controller.status().saveBlocked, false, "and nothing else was blocking the tab");
    await controller.flush();
    const onFile = parse(editorHost.text ?? "");
    assert.equal(find(onFile, "Engineer").model, "gpt-test", "the tab's own edit is written");
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("every blocking problem is named, so no Save error reads as an empty list", async () => {
  const base = teamOf(["Engineer", "Reviewer"]);
  const { editorHost, controller } = await openTeam(textOf(base));
  try {
    controller.editMember("Engineer", { model: "gpt-test" });
    editorHost.conflictNext("{ this is not JSON");
    // The first flush is where the file turns out to be unreadable; the second is where the
    // controller's own blockers are printed, which is the message that used to read
    // "1 problem block Save: ; nothing was written" with nothing named after the colon.
    await assert.rejects(() => controller.flush());
    assert.match(controller.refusal() ?? "", /not valid JSON/, "the tab says why it cannot write");
    await assert.rejects(
      () => controller.flush(),
      (error: Error) => {
        assert.match(error.message, /block Save/, `Save says it is blocked: ${error.message}`);
        assert.doesNotMatch(error.message, /:\s*;/, `and names something to look at: ${error.message}`);
        assert.match(error.message, /file/i, `naming the file as the thing at fault: ${error.message}`);
        return true;
      },
    );
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("case 22: a duplicate name the file rewrote and the tab swapped refuses rather than dropping the swap", () => {
  // Stage 2's own refusal. Stage 3 pairs both twins by exact value and never sees a problem, so
  // this is the only input that reaches the guard - a person who moved a field's text from one
  // twin row to the other by copy and paste. Without it the merge completes and the swap is gone.
  const base = caseTeam([slot("Twin", "note a"), slot("Twin", "note b")]);
  const disk = caseTeam([slot("Twin", "note a disk"), slot("Twin", "note b disk")]);
  const tab = caseTeam([slot("Twin", "note b"), slot("Twin", "note a")]);
  const merged = mergeCase(base, disk, tab, "22");
  assert.deepEqual(merged.conflicts.map((each) => [each.kind, each.key]), [["ambiguous-identity", "twin"]]);
});


test("editing the second of two members that share a name changes that member and not the first", async () => {
  // Duplicate names are illegal in the file and stay so; the frame still has to be able to open
  // one and repair the row the person is pointing at.
  const base = teamOf(["Twin", "Twin"]);
  const { editorHost, controller } = await openTeam(textOf(base));
  try {
    assert.ok(controller.editMemberAt(1, { agent: "codex" }), "the row addresses its own member");
    const held = controller.value();
    assert.equal(held.members[0]?.agent, "pi", "the member nobody touched keeps its agent");
    assert.equal(held.members[1]?.agent, "codex", "the member the row belongs to changed");

    assert.ok(controller.renameMemberAt(1, "Solo"), "and the same row can rename its own member");
    await controller.flush();
    const onFile = parse(editorHost.text ?? "");
    assert.deepEqual(onFile.members.map((each) => each.name), ["Twin", "Solo"], "which is what reaches the file");
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("renaming a member retargets the fallback references that named it, and says so", async () => {
  const base = teamOf(["Researcher", "Reviewer"]);
  base.fallbacks = [{ for: ["Researcher"], agent: "pi", when: "when the first choice cannot take the work" }];
  const { editorHost, controller } = await openTeam(textOf(base));
  try {
    assert.ok(controller.renameMember("Researcher", "Investigator"));
    assert.equal(controller.notice(), '1 fallback reference retargeted from "Researcher" to "Investigator"');
    assert.deepEqual(
      controller.status().saveIssues.map((each) => each.path),
      [],
      "the rename leaves no dangling reference for the person to find",
    );
    await controller.flush();
    const onFile = parse(editorHost.text ?? "");
    assert.deepEqual((onFile.fallbacks as { for: string[] }[])[0]?.for, ["Investigator"]);
    assert.deepEqual(onFile.members.map((each) => each.name), ["Investigator", "Reviewer"]);
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

test("a fallback reference is retargeted in the author's own spelling, and one that names nobody blocks Save", async () => {
  // Engineer leads the list so it is the team's writer: the member being deleted below is not
  // the only one the lead could send work to, which would be a second reason to block Save.
  const base = teamOf(["Engineer", "Researcher", "Reviewer"]);
  base.fallbacks = [{ for: ["  Researcher  "], agent: "pi", when: "when the first choice cannot take the work" }];
  const { editorHost, controller } = await openTeam(textOf(base));
  try {
    assert.ok(controller.renameMember("Researcher", "  Lead Researcher  "));
    await controller.flush();
    const onFile = parse(editorHost.text ?? "");
    assert.deepEqual(
      (onFile.fallbacks as { for: string[] }[])[0]?.for,
      ["  Lead Researcher  "],
      "the author's spacing and case are kept, as everywhere else a name is written (amendment 58)",
    );

    const dropped = structuredClone(onFile);
    dropped.members = dropped.members.filter((each) => each.name !== "  Lead Researcher  ");
    controller.applyValue(dropped);
    const status = controller.status();
    assert.deepEqual(status.saveIssues.map((each) => each.path), ["fallbacks.0.for.0"], "deleting says which reference is left dangling");
    assert.match(status.saveIssues[0]?.message ?? "", /names no member/);
  } finally {
    controller.dispose();
    editorHost.dispose();
  }
});

// ---------------------------------------------------------------------------
// The bundle the frame loads.
// ---------------------------------------------------------------------------

test("the editor frame the host loads stays inside the plugin's own size budget", () => {
  // What Orca loads is `dist/team-editor.html`: the bundled script and the stylesheet both
  // inlined into one file. Rebuilding the script in memory and adding a hand-written wrapper
  // measured a number the shipped file never had, and left the stylesheet out of it, so the
  // stylesheet could grow past the budget without the gate moving. This measures the file.
  const frame = `${repoRoot}/${EDITOR_OUT}`;
  assert.ok(existsSync(frame), `build before testing: ${EDITOR_OUT} is missing; run \`npm run build\``);
  for (const source of frameSources()) {
    assert.ok(
      statSync(frame).mtimeMs >= statSync(source).mtimeMs,
      `${EDITOR_OUT} is older than ${source.slice(repoRoot.length)}: run \`npm run build\` before \`npm run test\``,
    );
  }

  const html = readFileSync(frame, "utf8");
  const bytes = Buffer.byteLength(html, "utf8");
  assert.ok(bytes > 100_000, `the frame carries the schema and zod, not a stub (${bytes} bytes)`);
  // Orca's artifact validation gives a panel or custom editor entry 10 MiB. The plugin holds
  // this frame to 1 MiB of its own so the zod payload is noticed the day it grows.
  assert.ok(
    bytes <= BROWSER_FILE_LIMIT_BYTES,
    `the frame Orca loads is ${bytes} bytes, over the ${BROWSER_FILE_LIMIT_BYTES}-byte budget the plugin sets itself`,
  );
  // A frame that lost its stylesheet would still load, look unstyled in Orca and measure
  // smaller, which is exactly what a size gate must refuse.
  assert.match(html, /\.member\s*\{/, "the frame inlines its stylesheet");
  assert.doesNotMatch(html, /\beval\s*\(/, "the frame must not compile a string (the static editor pass refuses it)");
  assert.doesNotMatch(html, /\bnew\s+Function\b/, "the frame must not compile a string (the static editor pass refuses it)");
});

/** Everything the frame's bytes depend on: its entry, its stylesheet, and what sits between. */
function frameSources(): string[] {
  const under = (dir: string): string[] =>
    readdirSync(`${repoRoot}/${dir}`, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? under(`${dir}/${entry.name}`) : [`${repoRoot}/${dir}/${entry.name}`],
    );
  return [`${repoRoot}/${EDITOR_ENTRY}`, `${repoRoot}/${EDITOR_STYLES}`, ...under("src/editor"), ...under("src/shared")];
}
