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
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { mockEditorHost } from "orca/testing";

import { BROWSER_FILE_LIMIT_BYTES, editorBrowserOptions, sharedCommon } from "../dev/browser-targets.ts";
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

/** A controller over an in-memory file, with the debounce held so only `flush` posts. */
async function openTeam(text: string, host?: HostFacts) {
  const editorHost = mockEditorHost({ text });
  const controller = createTeamController({ frame: editorHost.orca, debounceMs: 60_000, ...(host ? { host } : {}) });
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

  readonly tag: string;

  constructor(tag: string) {
    this.tag = tag;
  }

  get textContent(): string {
    return this.children.length > 0 ? this.children.map((child) => child.textContent).join("") : this.own;
  }

  set textContent(next: string) {
    this.own = next;
    this.children.length = 0;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  append(...nodes: FakeElement[]): void {
    this.children.push(...nodes);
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
  const fake = {
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: (id: string) => (id === "root" ? root : null),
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

test("the enabled toggle is the only checkbox in the row head and writes the member", async () => {
  const editorHost = mockEditorHost({ text: textOf(teamOf(["Engineer", "Reviewer"])) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamEditor(editorFrame(editorHost, stored), { mount: root as never, debounceMs: 60_000 });
      await editor.controller.ready();
      await settle();

      const rows = root.every("section").filter((node) => node.className.startsWith("member "));
      const head = rows[0]?.every("header")[0];
      const enabled = head?.every("input").find((input) => input.type === "checkbox");
      assert.ok(enabled !== undefined, "the row head carries the enabled switch");
      assert.equal(enabled?.checked, true, "a member with no `enabled` key reads as enabled");
      if (enabled === undefined) return;
      enabled.checked = false;
      enabled.dispatch("change");
      await editor.controller.flush();

      assert.equal(find(parse(editorHost.text ?? ""), "Engineer").enabled, false);
      assert.equal(stored.size, 0, "an edit to the team is not display state");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

// ---------------------------------------------------------------------------
// The bundle the frame loads.
// ---------------------------------------------------------------------------

test("the editor frame bundles for the browser and stays inside the per-file limit (amendment 53)", () => {
  const source = readFileSync(`${repoRoot}/src/editor/team-editor.ts`, "utf8");
  let bundle: string;
  try {
    const result = buildSync({
      ...sharedCommon,
      ...editorBrowserOptions,
      logLevel: "silent",
      write: false,
      stdin: { contents: source, resolveDir: `${repoRoot}/src/editor`, sourcefile: "src/editor/team-editor.ts", loader: "ts" },
    });
    bundle = result.outputFiles?.[0]?.text ?? "";
  } catch (error) {
    const detail =
      error !== null && typeof error === "object" && "errors" in error
        ? JSON.stringify((error as { errors: { text: string }[] }).errors)
        : String(error);
    assert.fail(`the custom editor cannot bundle for the browser: ${detail}`);
  }
  const bytes = Buffer.byteLength(bundle, "utf8");
  assert.ok(bytes > 100_000, `the bundle carries the schema and zod, not a stub (${bytes} bytes)`);
  // The script is inlined into an HTML frame, so the wrapper's bytes count against the ceiling too.
  const frameOverhead = Buffer.byteLength(
    `<!doctype html><html><head><meta charset="utf-8"><title>Team</title><style></style></head><body><div id="root"></div><script></script></body></html>`,
    "utf8",
  );
  assert.ok(
    bytes + frameOverhead <= BROWSER_FILE_LIMIT_BYTES,
    `the editor frame is ${bytes + frameOverhead} bytes, over the ${BROWSER_FILE_LIMIT_BYTES}-byte ceiling (amendment 53)`,
  );
  assert.doesNotMatch(bundle, /\beval\s*\(/, "the frame must not compile a string (the static editor pass refuses it)");
  assert.doesNotMatch(bundle, /\bnew\s+Function\b/, "the frame must not compile a string (the static editor pass refuses it)");
});
