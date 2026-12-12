// The roster and the one member it picks out: how a person reaches a member, and what a press of
// Add member or Remove does to the list and to the values.
//
// The Members tab lists every member and edits one, so a member is reached by pressing its row and
// its fields carry the short labels the block shows them under. Selecting a member is not an edit
// and drops none: what a person typed into one member stays with that member across pressing
// another row, adding a member, and removing one. Add member puts the new member on the end and
// turns the screen to it, because that is the member with nothing filled in. Remove takes the
// picked member out with its own values, and the last member cannot be removed, because the schema
// needs one.
//
// `mount` runs the real panel runtime, so a control the panel does not draw is missing here the way
// it would be missing in the sidebar, and nothing is written by any of this: the worker's save is
// answered with a refusal, so a press that reached it would show up as a request made.
import assert from "node:assert/strict";
import { chooseInitialTeam } from "./panel-start.ts";
import { test } from "node:test";

import { mockHost, mount, type MockRequests, type TestElement, type TestPanel } from "orca/testing";

import "../dev/fixtures.ts";
import * as panel from "../src/panel/panel.tsx";
import {
  SAVE_DOCUMENT_REQUEST,
  STATUS_REQUEST,
  TEAM_DOCUMENT_REQUEST,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  type SaveDocumentInput,
  type SetMemberResult,
  type TeamAnswer,
  type TeamDocumentAnswer,
  type TeamList,
  type WorkerStatus,
  AGENT_CHOICES_REQUEST,
  BOT_CHOICES_REQUEST,
  BOT_INSTALL_REQUEST,
} from "../src/shared/protocol.ts";
import * as worker from "../src/worker/main.ts";
import { installedAgentChoices, ownerBots, validTeam } from "./team-fixtures.ts";
import { installButton, installConfirm, pressInstall } from "./panel-install.ts";

const FILE_A = "/project/work/delivery.team.json";
const HASH_A = "a".repeat(64);

const TEAM_A = { name: "Delivery", description: "The team that ships this repository." };
const LEAD_A = {
  name: "Coordinator",
  bot: "orca/team-delivery",
  agent: "pi",
  model: "local-model",
  instructions: "Dispatch one member at a time and wait for it.",
};
const VERIFIER = {
  name: "Verifier",
  whenToUse: "Reads the whole diff line by line and reports what it finds.",
  notFor: "Writing the change it is reading.",
  agent: "pi",
  model: "local-model",
  effort: "low",
  instructions: "Quote every line a finding points at.",
  writes: false,
};
const BUILDER = {
  name: "Builder",
  whenToUse: "Writes the change, runs the tests and pushes the branch.",
  notFor: "Reviewing its own change.",
  agent: "antigravity",
  model: "hosted-model",
  effort: "high",
  instructions: "Run the tests before pushing the branch.",
  writes: true,
  enabled: false,
};

/** The file's own bytes: what the worker hands over, and what a save would have to match. */
function fileText(members: readonly Record<string, unknown>[]): string {
  return `${JSON.stringify(validTeam({ preset: { id: "reference-nine", name: "Reference team" }, team: TEAM_A, lead: LEAD_A, members }), null, 2)}\n`;
}

type Doc = {
  team: { name: string; description?: string };
  lead: { name: string; bot: string; agent: string };
  members: { name: string; writes: boolean; enabled?: boolean; whenToUse?: string }[];
};

function teamAnswerFor(doc: Doc): TeamAnswer {
  return {
    state: "team",
    path: FILE_A,
    origin: "working directory",
    team: doc.team.name,
    description: doc.team.description ?? "",
    lead: doc.lead.name,
    leadProfile: { name: doc.lead.name, bot: doc.lead.bot, agent: doc.lead.agent, dispatchSkill: true, projectMode: "pr-only" },
    members: doc.members.map((member, index) => ({
      name: member.name,
      enabled: member.enabled ?? true,
      selection: index === 0 ? "auto" : "named-only",
      whenToUse: member.whenToUse ?? "",
      notFor: "",
      writes: member.writes,
    })),
    issues: [],
  };
}

/**
 * Every request the panel makes, answered from the bytes of one file. The save is answered with a
 * refusal, so a press that reached the worker is a request made rather than a file written.
 */
function panelRequests(text: string): { requests: MockRequests; saved: SaveDocumentInput[] } {
  const doc = JSON.parse(text) as Doc;
  const answer = teamAnswerFor(doc);
  const status: WorkerStatus = worker.statusFrom(answer, [], []);
  const saved: SaveDocumentInput[] = [];
  const document: TeamDocumentAnswer = { state: "document", path: FILE_A, text, hash: HASH_A };
  const requests: MockRequests = {
    [STATUS_REQUEST]: () => status,
    [TEAM_LIST_REQUEST]: (): TeamList => ({ current: FILE_A, dir: "/project/work", files: [FILE_A] }),
    [TEAM_STATUS_REQUEST]: () => answer,
    [TEAM_DOCUMENT_REQUEST]: () => document,
    [AGENT_CHOICES_REQUEST]: installedAgentChoices(),
    [BOT_CHOICES_REQUEST]: ownerBots(),
    // A press of Install is answered here because this file is about the member switches: the
    // confirm names the bot the file holds and the roster the file carries, which is all the panel
    // needs before it asks for the save.
    [BOT_INSTALL_REQUEST]: installConfirm({
      bot: (doc["lead"] as { bot?: string } | undefined)?.bot ?? "lead-bot",
      listed: ownerBots(),
      memberCount: doc.members.length,
    }),
    [SAVE_DOCUMENT_REQUEST]: (input: SaveDocumentInput): SetMemberResult => {
      saved.push(structuredClone(input));
      return { status: "refused", reason: "this step saves nothing", team: answer };
    },
  };
  return { requests, saved };
}

async function openPanel(text: string): Promise<{ view: TestPanel; saved: SaveDocumentInput[] }> {
  const { requests, saved } = panelRequests(text);
  const view = await mount(panel, { host: mockHost({ requests }), persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: FILE_A } } });
  await chooseInitialTeam(view, FILE_A);
  return { view, saved };
}

/** The three tabs, in the order the strip draws them. */
const TABS = ["team", "members", "file"] as const;

/** Stand on one of the three tabs. Orca draws only the selected one, so a test that reaches for a
 *  field has to stand on its tab first. */
async function showTab(view: TestPanel, tab: "team" | "members" | "file"): Promise<boolean> {
  const drawn = view.findAll({ type: "Tab" }).at(TABS.indexOf(tab));
  if (drawn === undefined || drawn.disabled === true) return false;
  await view.select({ type: "Tabs" }, tab);
  await view.settled();
  return true;
}

/** The panel's own refresh, which is how a test gets the header back to a state it can read. */
async function refresh(view: TestPanel): Promise<void> {
  await view.press({ type: "Button", text: "Reload" });
  await view.settled();
}

/** The control carrying this label, in whatever case the screen writes it in. */
function controlFor(view: TestPanel, label: string): TestElement {
  const wanted = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
  const found = view.find({ label: wanted });
  if (found === null) {
    assert.fail(`the panel draws no control labelled "${label}"`);
  }
  return found;
}

/** The picker's choices, in the order the file holds the roster. */
function memberChoices(view: TestPanel): { value: string; label: string }[] {
  const picker = view.find({ type: "Select", label: "Member" });
  return (picker?.props["options"] ?? []) as { value: string; label: string }[];
}

/** The label of the member the picker stands on, which is the member the editor below holds. */
function pickedMember(view: TestPanel): string | undefined {
  const at = view.valueOf({ type: "Select", label: "Member" });
  return memberChoices(view).find((option) => option.value === String(at))?.label;
}

/** Say which member the editor should hold, the way a person does: stand on the Members tab and pick
 *  that member out of the picker. */
async function pickMember(view: TestPanel, name: string): Promise<void> {
  assert.equal(await showTab(view, "members"), true, "a team's Members tab is reachable");
  const choices = memberChoices(view);
  const at = choices.findIndex((option) => option.label.startsWith(name));
  if (at < 0) {
    assert.fail(`the member picker holds no choice for "${name}"; it offers ${choices.map((option) => option.label).join(", ")}`);
  }
  await view.select({ type: "Select", label: "Member" }, String(at));
  await view.settled();
}

/**
 * The name the editor holds, read out of the Name box.
 *
 * Nothing inside a member's block says which member it is - the picker above says that, and a
 * heading over the block would say the same words a third time - so the box holding the member's own
 * name is what a test reads to tell which member the editor turned to.
 */
function editorName(view: TestPanel): string {
  return String(view.valueOf(controlFor(view, "Name")) ?? "");
}

/** Press the button whose own word is `word`, and say what the screen drew when there is none. */
async function pressButton(view: TestPanel, word: string): Promise<void> {
  const button = view.findAll({ type: "Button" }).find((element) => element.text?.trim() === word);
  if (button === null || button === undefined) {
    assert.fail(`the panel draws no "${word}" button; it drew ${view.findAll({ type: "Button" }).map((element) => String(element.text)).join(", ")}`);
  }
  await view.press(button);
  await view.settled();
}

/** The button whose own word is `word`, or nothing when the panel draws none. */
function button(view: TestPanel, word: string): TestElement | null {
  return view.findAll({ type: "Button" }).find((element) => element.text?.trim() === word) ?? null;
}

test("a panel that opens edits the first member of the file", async () => {
  const { view } = await openPanel(fileText([VERIFIER, BUILDER]));
  try {
    assert.equal(await showTab(view, "members"), true, "a team's Members tab is reachable");
    assert.deepEqual(
      memberChoices(view).map((option) => option.label),
      ["Verifier", "Builder (off)"],
      "the picker offers the file's two members in the file's order and marks the one it holds off",
    );
    assert.equal(pickedMember(view), "Verifier", "and the member it edits before anybody has touched the picker is the file's first");
    assert.equal(editorName(view), "Verifier", "and the fields on screen are that member's own");
  } finally {
    await view.unmount();
  }
});

test("Pinned starts off when absent and saves only the member whose switch was changed", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER, BUILDER]));
  try {
    await pickMember(view, "Verifier");
    assert.equal(controlFor(view, "Pinned").props["checked"], false, "an absent pinned key means off");
    await view.toggle(controlFor(view, "Pinned"));
    await view.settled();
    assert.equal(controlFor(view, "Pinned").props["checked"], true, "the picked member's switch turns on");

    await pickMember(view, "Builder");
    assert.equal(controlFor(view, "Pinned").props["checked"], false, "the other member keeps its own default");
    await pickMember(view, "Verifier");
    assert.equal(controlFor(view, "Pinned").props["checked"], true, "the first member keeps its edit when selected again");

    assert.ok(installButton(view) !== null, "the panel draws its one Install button");
    await pressInstall(view);
    const doc = saved[0]?.doc as { members: Record<string, unknown>[] } | undefined;
    assert.ok(doc !== undefined, "the press carries the draft document");
    assert.equal(doc?.members[0]?.["pinned"], true, "the selected member's pinned key is written");
    assert.equal("pinned" in (doc?.members[1] ?? {}), false, "the untouched member remains unpinned");
  } finally {
    await view.unmount();
  }
});

test("picking another member moves the editor, and each member keeps what was typed into it", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER, BUILDER]));
  try {
    await pickMember(view, "Builder");
    assert.equal(editorName(view), "Builder", "the member just picked is the one the editor now holds");
    await view.type(controlFor(view, "Role prompt"), "Build it twice and compare.", { replace: true });

    // Selecting another member is not an edit and drops none: the screen turns to the other member,
    // and the words typed into the first one stay with the member they were typed into.
    await pickMember(view, "Verifier");
    assert.equal(editorName(view), "Verifier", "the editor followed the picker");
    assert.equal(view.valueOf(controlFor(view, "Role prompt")), VERIFIER.instructions, "the member nobody typed into still holds the file");
    await pickMember(view, "Builder");
    assert.equal(
      view.valueOf(controlFor(view, "Role prompt")),
      "Build it twice and compare.",
      "and the edit a person typed is where they left it, though the screen went and came back",
    );
    assert.deepEqual(saved, [], "and none of the pressing or typing wrote a file");
  } finally {
    await view.unmount();
  }
});

test("two members holding the same name are still two choices, and an edit lands on the one it was typed for", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER, { ...VERIFIER }]));
  try {
    assert.equal(await showTab(view, "members"), true, "a team's Members tab is reachable");
    const choices = memberChoices(view);
    assert.deepEqual(
      choices.map((option) => option.label),
      [VERIFIER.name, VERIFIER.name],
      "the picker reads both members alike, because the file holds both under one name",
    );
    assert.deepEqual(
      choices.map((option) => option.value),
      ["0", "1"],
      "and each choice carries its member's place in the file, which is what tells the two apart",
    );

    // The words a person types belong to the member the picker stood on, and to no other: two
    // members reading alike cannot pull an edit away from the one it was typed into.
    await view.select({ type: "Select", label: "Member" }, "1");
    await view.settled();
    await view.type(controlFor(view, "Name"), "Second Verifier", { replace: true });
    await view.settled();
    assert.equal(view.valueOf(controlFor(view, "Name")), "Second Verifier", "the box the picker opened is the one that took the words");
    await view.select({ type: "Select", label: "Member" }, "0");
    await view.settled();
    assert.equal(
      view.valueOf(controlFor(view, "Name")),
      VERIFIER.name,
      "the member nobody typed into never moved, and the screen dropped nothing on the way back",
    );
    assert.deepEqual(saved, [], "and none of the picking or typing wrote a file");
  } finally {
    await view.unmount();
  }
});

test("Add member puts the new member on the end of the list and edits it", async () => {
  const { view } = await openPanel(fileText([VERIFIER, BUILDER]));
  try {
    await pickMember(view, "Builder");
    await pressButton(view, "Add member");
    assert.deepEqual(
      memberChoices(view).map((option) => option.label),
      ["Verifier", "Builder (off)", "New member"],
      "the new member is on the list, on the end, and the choices a person picked are still there",
    );
    assert.equal(
      pickedMember(view),
      "New member",
      "the screen turned to the member that has nothing filled in yet",
    );
    assert.equal(view.valueOf(controlFor(view, "Name")), "New member", "and its fields are the ones on screen");

    // The member that was on screen before the press keeps its own values, and the member above it
    // keeps its own: a new member joins the end of the list, not the place beside them.
    await pickMember(view, "Builder");
    assert.equal(view.valueOf(controlFor(view, "Role prompt")), BUILDER.instructions, "the member that was edited before the press holds the file still");
    await pickMember(view, "Verifier");
    assert.equal(view.valueOf(controlFor(view, "Agent")), VERIFIER.agent, "and so does the member that was never touched");
  } finally {
    await view.unmount();
  }
});

test("Remove takes the picked member out with its own values and leaves the others alone", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER, BUILDER]));
  try {
    await pickMember(view, "Verifier");
    await pressButton(view, "Remove");
    assert.deepEqual(memberChoices(view).map((option) => option.label), ["Builder (off)"], "the member that was picked left the list, and the other stayed");
    assert.equal(editorName(view), "Builder", "the editor is on the member that is left");
    assert.equal(view.valueOf(controlFor(view, "Role prompt")), BUILDER.instructions, "which kept its own instructions through the removal");
    assert.equal(
      pickedMember(view),
      "Builder (off)",
      "and one member is picked out, as the editor needs one",
    );

    const listed = view.findAll({ type: "Text" }).map((element) => String(element.text ?? ""));
    assert.ok(
      listed.some((line) => line.includes("Verifier: removed")),
      `the removal is listed as the change it is; the screen says ${listed.join(" | ")}`,
    );
    assert.deepEqual(saved, [], "and a removal is held on the screen until Save is pressed");
  } finally {
    await view.unmount();
  }
});

test("the last member cannot be removed", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER]));
  try {
    assert.equal(await showTab(view, "members"), true, "a team's Members tab is reachable");
    assert.deepEqual(memberChoices(view).map((option) => option.label), ["Verifier"], "the file holds one member");
    const remove = button(view, "Remove");
    assert.ok(remove !== null, "the panel draws the button that removes a member");
    assert.equal(remove?.disabled, true, "and it is shut while one member is left, because the schema needs that one");
    await refresh(view);
    assert.deepEqual(memberChoices(view).map((option) => option.label), ["Verifier"], "so nothing about that member has gone anywhere");
    assert.deepEqual(saved, [], "and no file was written");
  } finally {
    await view.unmount();
  }
});
