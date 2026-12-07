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
import { mergeTeam } from "../src/editor/merge-team.ts";
import { teamStatus } from "../src/editor/team-status.ts";
import { createDisplayStateStore, DISPLAY_STATE_KEY, startTeamEditor, type FrameStorage } from "../src/editor/team-editor.ts";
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
    const disk = teamOf(["Verifier", "Engineer", "Reviewer"]);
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

test("a member renamed to a blank name keeps its place and its work through a merge", () => {
  const base = teamOf(["Engineer", "Reviewer"]);
  const onDisk = structuredClone(base);
  find(onDisk, "Reviewer").whenToUse = "Rewritten on disk while the name box was emptied.";
  const inTab = structuredClone(base);
  const renamed = find(inTab, "Reviewer");
  renamed.name = "   ";
  renamed.whenToUse = "Typed while the name was being emptied.";

  const merged = mergeTeam(base, onDisk, inTab);
  // A blank name yields no key, so this is the case where the member used to be filed under
  // `deleted` and then never found again by the pass that reports what was given up.
  assert.deepEqual(
    merged.team.members.map((each) => each.name),
    ["Engineer", "   "],
    "the member is not lost for want of a name to file it under",
  );
  assert.equal(find(merged.team, "   ").whenToUse, "Typed while the name was being emptied.", "what the tab typed survives");
  assert.equal(find(merged.team, "Engineer").whenToUse, base.members[0]?.whenToUse, "the tab never touched this member");
  assert.deepEqual(merged.dropped, [], "nothing was silently given up");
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
