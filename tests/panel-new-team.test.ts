// Starting a team from a shipped preset, in the panel's "New team" section.
//
// The presets are the worker's to hold. A screen's bundle is kept inside the plugin's own byte
// budget, so the picker is filled from what `newTeamPreview` answers and nothing here imports the
// preset data: these two requests are the only place a shipped preset reaches a surface.
//
// The section starts closed, and Orca's finders see only what is drawn, so its controls are
// missing from the tree until a person opens it. Open, it offers a "Preset" picker, a "New team
// file" box, and the "Create team" button. Choosing a preset is a request rather than a lookup,
// and the answer decides what the screen may show: the team's name and its member names when the
// worker has a copy to hand over, and the worker's own reason when it has none.
//
// "Create team" waits for both halves of the order, and one press sends one request. A second
// press while one is out sends nothing, which is one act done twice with two answers to show for
// it. `saved` means the worker put the preset's copy at that name and read it back, so the panel
// opens it exactly as an Open would: the fields show the new file and the next panel of this
// plugin opens on it. `refused` is the worker answering and declining: the chosen preset and the
// typed path stay where they are, and the worker's own reason is what a person reads.
//
// `mount` runs the real panel runtime, so a control the panel does not draw is missing here the
// way it would be missing in the sidebar, and a thrown render lands in `view.errors`. The kit
// refuses to act on a disabled control, so whether Create team may be pressed is read off the
// element's own props.
import assert from "node:assert/strict";
import { chooseInitialTeam } from "./panel-start.ts";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mockHost, mount, type MockRequests, type TestElement, type TestPanel } from "orca/testing";
// The harness arms test mode, which this file needs because it loads the worker for its status.
import "../dev/fixtures.ts";
import * as panel from "../src/panel/panel.tsx";
import { fullPathRefusal, teamFileSuffixRefusal } from "../src/shared/paths.ts";
import {
  BIND_COMMAND_REQUEST,
  CREATE_TEAM_REQUEST,
  NEW_TEAM_PREVIEW_REQUEST,
  RECHECK_REQUEST,
  SAVE_DOCUMENT_REQUEST,
  STATUS_REQUEST,
  TEAM_DOCUMENT_REQUEST,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  type CreateTeamInput,
  type NewTeamPreview,
  type NewTeamPreviewInput,
  type SetMemberResult,
  type TargetedRequest,
  type TeamAnswer,
  type TeamDocumentAnswer,
  type TeamList,
  type WorkerStatus,
  AGENT_CHOICES_REQUEST,
  BOT_CHOICES_REQUEST,
} from "../src/shared/protocol.ts";
import * as worker from "../src/worker/main.ts";
import { installedAgentChoices, ownerBots, validTeam } from "./team-fixtures.ts";

/** Where the worker's own search runs, which is the directory a `none` answer names. */
const SEARCHED_FROM = "/project/work";
/** The file this screen is asked to put down, which stands nowhere until a create is answered. */
const NEW_PATH = "/project/work/new-team.team.json";
const NEW_HASH = "c".repeat(64);

/**
 * The two presets the worker offers. These are the worker's answers, not the shipped ones: a
 * picker that carried the plugin's own preset data would fill itself with names that are not here.
 */
const PRESET_A = { id: "alpha-crew", name: "Alpha crew", description: "A crew that ships one repository." };
const PRESET_B = { id: "beta-crew", name: "Beta crew", description: "A crew that reviews one repository." };
const OFFERED: readonly { id: string; name: string; description: string }[] = [PRESET_A, PRESET_B];
/** What the worker says about the preset it lists but has no copy of. */
const PRESET_B_REFUSAL = `the plugin has no preset copy for ${PRESET_B.id}`;

/** The team name and members of `PRESET_A`'s copy. None of these is on screen before it is chosen. */
const PREVIEW_TEAM = "Alpha delivery";
const PREVIEW_MEMBERS = ["Planner", "Builder", "Checker"];

/**
 * The document a create would put down for `PRESET_A`: `copyPreset`'s shape, a team file with the
 * preset it came from recorded on it, handed over as data rather than as the shipped preset.
 */
function previewDocument(): Record<string, unknown> {
  return validTeam({
    preset: { id: PRESET_A.id, name: PRESET_A.name },
    team: { name: PREVIEW_TEAM, description: PRESET_A.description },
    members: PREVIEW_MEMBERS.map((name, index) => ({
      name,
      whenToUse: "Chosen by the lead for the one kind of work this member is meant for.",
      agent: "pi",
      writes: index === 1,
    })),
  });
}

const NEW_TEXT = `${JSON.stringify(previewDocument(), null, 2)}\n`;

type FileOnDisk = { text: string; hash: string };
type Doc = Record<string, unknown>;

const isRecord = (value: unknown): value is Doc => typeof value === "object" && value !== null && !Array.isArray(value);
const asRecord = (value: unknown): Doc => (isRecord(value) ? value : {});
const textOf = (holder: Doc, key: string): string => {
  const value = holder[key];
  return typeof value === "string" ? value : "";
};

/** The answer for a file the worker read: its own bytes, read as a team. */
function teamAnswerFor(doc: unknown, path: string): TeamAnswer {
  const parsed = asRecord(doc);
  const team = asRecord(parsed["team"]);
  const lead = asRecord(parsed["lead"]);
  const members = Array.isArray(parsed["members"]) ? (parsed["members"] as unknown[]).map(asRecord) : [];
  return {
    state: "team",
    path,
    origin: "working directory",
    team: textOf(team, "name"),
    description: textOf(team, "description"),
    lead: textOf(lead, "name"),
    leadProfile: { name: textOf(lead, "name"), bot: textOf(lead, "bot"), agent: textOf(lead, "agent"), dispatchSkill: true, projectMode: "pr-only" },
    members: members.map((member, index) => ({
      name: textOf(member, "name"),
      enabled: member["enabled"] !== false,
      selection: index === 0 ? "auto" : "named-only",
      whenToUse: textOf(member, "whenToUse"),
      notFor: textOf(member, "notFor"),
      writes: member["writes"] === true,
    })),
    issues: [],
  };
}

/** A panel nobody has aimed: the worker's own search found no team file anywhere above the cwd. */
const NO_TEAM: TeamAnswer = { state: "none", searchedFrom: SEARCHED_FROM };

const statusOf = (answer: TeamAnswer): WorkerStatus => worker.statusFrom(answer, [], []);

/** What the worker answers a preview with, decided from the input the screen sent. */
type PreviewAnswer = (input: NewTeamPreviewInput | undefined) => NewTeamPreview;
/** What the worker answers a create with. A test that says nothing is refused. */
type CreateAnswer = (input: CreateTeamInput) => SetMemberResult | Promise<SetMemberResult>;

/**
 * The listing, and the copy of whichever preset the request names.
 *
 * `PRESET_B` is on offer and has no copy, which is the answer the screen must not fill in itself:
 * a picker beside a preview of a roster nobody chose would offer to create a team the worker never
 * handed over.
 */
const listedFor: PreviewAnswer = (input) => {
  const presetId = typeof input?.presetId === "string" ? input.presetId.trim() : "";
  if (presetId === "") return { presets: [...OFFERED] };
  if (presetId === PRESET_A.id) return { presets: [...OFFERED], team: previewDocument() };
  return { presets: [...OFFERED], refusal: PRESET_B_REFUSAL };
};

/**
 * Every request this screen makes, answered, with the team files behind it.
 *
 * `files` is what the worker reads from, so the create that puts a file down is the only thing
 * that fills it, and a create nobody meant to allow is refused rather than quietly answered. The
 * status, the listing and the document all come out of the same bytes, so no two parts of the
 * screen can describe two different files.
 */
function panelRequests(
  options: { preview?: PreviewAnswer; create?: CreateAnswer } = {},
): {
  requests: MockRequests;
  files: Map<string, FileOnDisk>;
  created: CreateTeamInput[];
  previewed: (NewTeamPreviewInput | undefined)[];
  documentReads: string[];
} {
  const files = new Map<string, FileOnDisk>();
  const created: CreateTeamInput[] = [];
  const previewed: (NewTeamPreviewInput | undefined)[] = [];
  const documentReads: string[] = [];
  const pathOf = (input: TargetedRequest | undefined): string | undefined => input?.target?.path;
  const answerFor = (input: TargetedRequest | undefined): TeamAnswer => {
    const path = pathOf(input);
    if (path === undefined) return NO_TEAM;
    const file = files.get(path);
    return file === undefined ? NO_TEAM : teamAnswerFor(JSON.parse(file.text) as Doc, path);
  };
  const create: CreateAnswer =
    options.create ?? (() => ({ status: "refused", reason: "this step creates no file", team: NO_TEAM }));
  const requests: MockRequests = {
    [STATUS_REQUEST]: (input: TargetedRequest | undefined) => statusOf(answerFor(input)),
    [TEAM_LIST_REQUEST]: (input: TargetedRequest | undefined): TeamList => {
      const path = pathOf(input);
      return path === undefined
        ? { dir: SEARCHED_FROM, files: [...files.keys()], searchedFrom: SEARCHED_FROM }
        : { current: path, dir: SEARCHED_FROM, files: [...files.keys()] };
    },
    [TEAM_STATUS_REQUEST]: (input: TargetedRequest | undefined) => answerFor(input),
    [TEAM_DOCUMENT_REQUEST]: (input: TargetedRequest | undefined): TeamDocumentAnswer => {
      const path = pathOf(input);
      if (path === undefined) {
        return { state: "unavailable", reason: "no file is aimed at, so no bytes were asked for", team: NO_TEAM };
      }
      documentReads.push(path);
      const file = files.get(path);
      if (file === undefined) return { state: "unavailable", reason: `nothing is filed at ${path}`, team: NO_TEAM };
      return { state: "document", path, text: file.text, hash: file.hash };
    },
    [RECHECK_REQUEST]: (input: TargetedRequest | undefined) => statusOf(answerFor(input)),
    [AGENT_CHOICES_REQUEST]: installedAgentChoices(),
    [BOT_CHOICES_REQUEST]: ownerBots(),
    // This screen creates a new file and edits none, so a save that reached the worker here is a
    // bug on the screen and is refused rather than left to answer a file nobody is editing.
    [SAVE_DOCUMENT_REQUEST]: { status: "refused", reason: "this screen edits no existing file", team: NO_TEAM },
    [NEW_TEAM_PREVIEW_REQUEST]: (input: NewTeamPreviewInput | undefined): NewTeamPreview => {
      previewed.push(structuredClone(input));
      return (options.preview ?? listedFor)(input);
    },
    [CREATE_TEAM_REQUEST]: (input: CreateTeamInput): SetMemberResult | Promise<SetMemberResult> => {
      created.push(structuredClone(input));
      return create(input);
    },
  };
  return { requests, files, created, previewed, documentReads };
}

/** The panel with nobody's file open, which is where a person is before a team exists. */
async function openPanel(requests: MockRequests): Promise<TestPanel> {
  const view = await mount(panel, { host: mockHost({ requests }) });
  await view.settled();
  return view;
}

/** The three tabs, in the order the strip draws them. */
const TABS = ["team", "members", "file"] as const;

/** Move the screen to one of the three tabs and wait for it to draw. A tab the panel disabled is
 *  refused by Orca, so a test asks first: a field of a file that is not a team cannot be reached,
 *  and reaching for it is the panel's business, not the test's. */
async function showTab(view: TestPanel, tab: "team" | "members" | "file"): Promise<boolean> {
  const drawn = view.findAll({ type: "Tab" }).at(TABS.indexOf(tab));
  if (drawn === undefined || drawn.disabled === true) return false;
  await view.select({ type: "Tabs" }, tab);
  await view.settled();
  return true;
}

/** The member picker's choices, in the order the file holds the roster. */
function memberChoices(view: TestPanel): { value: string; label: string }[] {
  const picker = view.find({ type: "Select", label: "Member" });
  return (picker?.props["options"] ?? []) as { value: string; label: string }[];
}

/**
 * Pick a member out of the roster the way a person does: stand on the Members tab and choose it from
 * the picker.
 *
 * The panel edits one member at a time, so a member's fields are on screen only after the picker has
 * been stood on it, and the picker is what a person uses to say which member they mean.
 */
async function chooseMember(view: TestPanel, name: string): Promise<void> {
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
 * The control that edits one field, reached as a person reaches it.
 *
 * `owner` is whose field it is - "team", "lead", or one member's own name - and `label` is the short
 * words on the control: "Name", "Bot", "When to use". The screen needs both, because a control's
 * label names only the field and the heading over it says whose it is, and a test naming a field has
 * to read the same two things. A member's fields are drawn for one member at a time, so naming a
 * member presses its row in the roster first.
 */
async function field(view: TestPanel, owner: string, label: string): Promise<TestElement> {
  if (owner === "team" || owner === "lead") {
    assert.equal(await showTab(view, "team"), true, "a team's Team tab is reachable");
    if (label.toLowerCase() !== "name") return controlFor(view, label);
    // The Team tab draws one box labelled "Name": the team's own. The lead's group carries no
    // Name control, so there is no second box to tell this one apart from, and no lead Name box
    // for a test to reach by mistake.
    assert.equal(owner, "team", "the lead's group draws no Name box");
    const boxes = view.findAll({ type: "Input", label: "Name" });
    assert.equal(
      boxes.length,
      1,
      `the Team tab draws one Name box, the team's own; it drew ${String(boxes.length)}`,
    );
    return boxes[0]!;
  }
  await chooseMember(view, owner);
  return controlFor(view, label);
}

/** The box that aims the screen at a file, on the tab that draws it. */
async function fileBox(view: TestPanel): Promise<TestElement> {
  assert.equal(await showTab(view, "file"), true, "File & setup is reachable in every state");
  return controlFor(view, "Team file");
}

/** Name a file the way a person does: open File & setup, type the path into the box, press Open. */
async function openFile(view: TestPanel, path: string): Promise<void> {
  if (view.find({ type: "Tabs" }) === null) {
    await chooseInitialTeam(view, path);
    return;
  }
  await view.type(await fileBox(view), path, { replace: true });
  await view.press({ type: "Button", text: "Open" });
  await view.settled();
}

/** The control carrying this label, whatever case the words are written on the screen in. A test
 *  names a field the way it reads - "When to use" - and may write it in lower case, because the
 *  words are the claim and their capitalisation is not. */
function controlFor(view: TestPanel, label: string): TestElement {
  const wanted = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
  const found = view.find({ label: wanted });
  if (found === null) {
    assert.fail(`the panel draws no control labelled "${label}"; the controls are ${view.findAll({}).map((element) => element.label ?? element.type).join(", ")}`);
  }
  return found;
}

async function valueOf(view: TestPanel, owner: string, label: string): Promise<unknown> {
  return view.valueOf(await field(view, owner, label));
}

/** Every string the panel drew, so a claim about the screen is a claim about the tree. */
function drawn(view: TestPanel): string[] {
  const strings: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === "string") strings.push(node);
    else if (Array.isArray(node)) node.forEach(walk);
    else if (node !== null && typeof node === "object") Object.entries(node).forEach(([name, value]) => {
      if (name !== "key") walk(value);
    });
  };
  walk(view.tree());
  return strings;
}

/**
 * The section's own title, so a claim about it is a claim about a control Orca draws.
 *
 * The section sits at the top of the Team tab, and Orca draws only the tab stood on, so reaching it
 * begins by standing there, the way a person reaches it. A closed Collapsible keeps its contents out
 * of the tree entirely, so the section is found by its title and its controls are findable only
 * once a person has opened it.
 */
async function newTeamSection(view: TestPanel): Promise<TestElement> {
  const found = view.find({ type: "Collapsible", label: "New team" });
  assert.ok(
    found !== null,
    `the Team tab draws no collapsible section titled "New team"; the sections are ${view.findAll({ type: "Collapsible" }).map((element) => element.label ?? element.text).join(" | ") || "none"}`,
  );
  return found;
}
async function openNewTeam(view: TestPanel): Promise<void> {
  await newTeamSection(view);
  await view.settled();
}

/** What the picker offers, as the worker's answer filled it. */
function presetOptions(view: TestPanel): { value: string; label: string }[] {
  const select = view.find({ type: "Select", label: "Preset" });
  if (select === null) return [];
  const options = select.props["options"];
  return Array.isArray(options) ? (options as { value: string; label: string }[]) : [];
}

function createButton(view: TestPanel): TestElement | null {
  return view.find({ type: "Button", text: "Create team" });
}

async function typeNewPath(view: TestPanel, path: string = NEW_PATH): Promise<void> {
  await view.type(await { type: "Input", label: "New team name" }, path, { replace: true });
}

/** Choose a preset and wait for the worker to be asked about it, as a slow preview would. */
async function choosePreset(view: TestPanel, previewed: (NewTeamPreviewInput | undefined)[], presetId: string): Promise<void> {
  const before = previewed.length;
  await view.select({ type: "Select", label: "Preset" }, presetId);
  await until(() => previewed.slice(before).some((input) => input?.presetId === presetId), `the worker to be asked to preview "${presetId}"`);
  await view.settled();
}

/** Wait until `ready()` says so, and say what never arrived when it does not. */
async function until(ready: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
}

test("the start screen hides team fields until a team is opened", async () => {
  const { requests, files, previewed } = panelRequests();
  files.set(NEW_PATH, { text: NEW_TEXT, hash: NEW_HASH });
  const view = await openPanel(requests);
  try {
    assert.ok(view.find({ type: "Select", label: "Preset" }));
    assert.equal(view.find({ type: "Tabs" }), null);
    assert.equal(view.find({ type: "Input", label: "Name" }), null);
    await view.select({ type: "Select", label: "Open a team file" }, NEW_PATH);
    await view.settled();
    assert.equal(view.find({ type: "Tabs" }), null, "selecting alone does not open a team");
    await view.press({ type: "Button", text: "Open" });
    await view.settled();
    assert.equal(await valueOf(view, "team", "Name"), PREVIEW_TEAM);
    await view.press({ type: "Button", text: "New team" });
    await view.settled();
    assert.equal(view.find({ type: "Tabs" }), null);
    assert.equal(view.find({ type: "Input", label: "Name" }), null);
    await choosePreset(view, previewed, PRESET_A.id);
    for (const name of [PREVIEW_TEAM, ...PREVIEW_MEMBERS]) {
      assert.ok(!drawn(view).includes(name));
    }
  } finally {
    await view.unmount();
  }
  const missing = "/project/work/missing.team.json";
  const list = requests[TEAM_LIST_REQUEST];
  requests[TEAM_LIST_REQUEST] = (input: TargetedRequest | undefined): TeamList =>
    input?.target?.path === missing
      ? { files: [], aimed: { path: missing, listed: false, reason: "no file at this path" } }
      : typeof list === "function" ? list(input) as TeamList : list as TeamList;
  const reopened = await mount(panel, {
    host: mockHost({ requests }),
    persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: missing } },
  });
  try {
    await reopened.settled();
    assert.ok(reopened.find({ type: "Select", label: "Preset" }));
    assert.equal(reopened.find({ type: "Tabs" }), null);
    assert.ok(reopened.find({ type: "Select", label: "Open a team file" }));
  } finally {
    await reopened.unmount();
  }
});

test("startup ignores saved paths and opens a team only when chosen", async () => {
  const { requests, files, documentReads } = panelRequests();
  const remembered = "/project/elsewhere/remembered.team.json";
  const recent = "/project/elsewhere/recent.team.json";
  files.set(NEW_PATH, { text: NEW_TEXT, hash: NEW_HASH });
  const listed: unknown[] = [];
  const originalList = requests[TEAM_LIST_REQUEST];
  requests[TEAM_LIST_REQUEST] = (input: TargetedRequest | undefined): TeamList => {
    listed.push(input);
    return typeof originalList === "function" ? originalList(input) as TeamList : originalList as TeamList;
  };
  let statuses = 0;
  const originalStatus = requests[STATUS_REQUEST];
  if (originalStatus === undefined) throw new Error("the fixture answers status");
  requests[STATUS_REQUEST] = (input: TargetedRequest | undefined) => {
    statuses += 1;
    return typeof originalStatus === "function" ? originalStatus(input) : originalStatus;
  };
  const view = await mount(panel, {
    host: mockHost({ requests }),
    persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: remembered, [panel.RECENT_TEAM_FILES_KEY]: [recent] } },
  });
  try {
    await view.settled();
    assert.deepEqual(listed, [{ scope: "default-teams" }]);
    assert.deepEqual(documentReads, []);
    assert.equal(statuses, 0);
    assert.equal(view.find({ type: "Input", label: "Name" }), null);
    await view.type({ type: "Input", label: "Team file" }, "!!!", { replace: true });
    await view.press({ type: "Button", text: "Open" });
    await view.settled();
    assert.equal(statuses, 0, "an unusable name cannot trigger the worker's unaimed search");
    assert.deepEqual(documentReads, []);
    const choices = view.find({ type: "Select", label: "Open a team file" })?.props["options"] as { value: string }[];
    assert.deepEqual(choices.map((choice) => choice.value), [NEW_PATH]);
    assert.equal(view.persisted.plugin[panel.OPENED_TEAM_FILE_KEY], "");
    assert.deepEqual(view.persisted.plugin[panel.RECENT_TEAM_FILES_KEY], []);
    await view.select({ type: "Select", label: "Open a team file" }, NEW_PATH);
    await view.settled();
    assert.deepEqual(documentReads, [], "selecting does not read the file before Open");
    assert.equal(view.valueOf({ type: "Input", label: "Team file" }), "", "the choice clears a previously typed path");
    await view.press({ type: "Button", text: "Open" });
    await view.settled();
    assert.deepEqual(documentReads, [NEW_PATH]);
    assert.equal(await valueOf(view, "team", "Name"), PREVIEW_TEAM);
    files.delete(NEW_PATH);
    await view.press({ type: "Button", text: "New team" });
    await view.settled();
    assert.equal(view.find({ type: "Select", label: "Open a team file" }), null);
    assert.equal(view.find({ type: "Input", label: "Name" }), null);
    files.set(NEW_PATH, { text: NEW_TEXT, hash: NEW_HASH });
    await view.type({ type: "Input", label: "Team file" }, NEW_PATH, { replace: true });
    assert.equal(documentReads.length, 1, "typing does not read the file before Open");
    await view.press({ type: "Button", text: "Open" });
    await view.settled();
    assert.deepEqual(documentReads, [NEW_PATH, NEW_PATH], "Open also opens an explicitly typed path");
  } finally {
    await view.unmount();
  }
});

test("open, it offers a Preset picker filled from newTeamPreview, a New team file box, and Create team", async () => {
  const { requests } = panelRequests();
  const view = await openPanel(requests);
  try {
    await openNewTeam(view);
    await until(() => presetOptions(view).length === OFFERED.length, "the picker to hold the presets the worker offered");
    assert.deepEqual(
      presetOptions(view).map((option) => [option.value, option.label]),
      OFFERED.map((preset) => [preset.id, preset.name]),
      "the picker offers each preset the worker listed, asked by id and read by name; it holds " + JSON.stringify(presetOptions(view)),
    );
    assert.ok(view.find({ type: "Input", label: "New team name" }) !== null, "the new file's path is something a person types");
    const button = createButton(view);
    assert.ok(button !== null, "and the section carries the button that asks for the create");
    assert.equal(button.disabled, true, "and it is drawn before either half of the order exists, so it is the button itself, not a missing one");
  } finally {
    await view.unmount();
  }
});

test("one preset on offer still draws the picker and lets the create press", async () => {
  // The plugin ships a single preset, so every real create starts from a one-item offer:
  // the picker must still draw it and reach the worker with the press.
  const oneOffered: PreviewAnswer = (input) => {
    const presetId = typeof input?.presetId === "string" ? input.presetId.trim() : "";
    return presetId === PRESET_A.id
      ? { presets: [PRESET_A], team: previewDocument() }
      : { presets: [PRESET_A] };
  };
  const { requests, previewed } = panelRequests({ preview: oneOffered });
  const view = await openPanel(requests);
  try {
    await openNewTeam(view);
    await until(() => presetOptions(view).length === 1, "the picker to hold the one preset the worker offered");
    assert.deepEqual(
      presetOptions(view).map((option) => [option.value, option.label]),
      [[PRESET_A.id, PRESET_A.name]],
      "the picker offers the one preset the worker listed, asked by id and read by name",
    );
    await choosePreset(view, previewed, PRESET_A.id);
    assert.ok(!drawn(view).includes(PREVIEW_TEAM));
    await typeNewPath(view);
    assert.equal(createButton(view)?.disabled, false, "a one-item offer still reaches the state where both halves of an order let the button press");
  } finally {
    await view.unmount();
  }
});

test("choosing a preset asks the worker for that preset without showing its team", async () => {
  const { requests, previewed } = panelRequests();
  const view = await openPanel(requests);
  try {
    await openNewTeam(view);
    for (const name of [PREVIEW_TEAM, ...PREVIEW_MEMBERS]) {
      assert.ok(!drawn(view).includes(name), `nothing names "${name}" before anyone chooses the preset that holds it`);
    }
    await choosePreset(view, previewed, PRESET_A.id);
    const choice = previewed.filter((input) => input?.presetId === PRESET_A.id).at(-1);
    assert.deepEqual(choice, { presetId: PRESET_A.id }, "the choice is a request for that one preset and for nothing else");
    const onScreen = drawn(view);
    assert.equal(view.find({ type: "List", label: "Members" }), null);
    for (const name of [PREVIEW_TEAM, ...PREVIEW_MEMBERS]) {
      assert.ok(!onScreen.includes(name));
    }
  } finally {
    await view.unmount();
  }
});

test("a preset the worker has no copy for shows the worker's reason and previews no team", async () => {
  const { requests, previewed } = panelRequests();
  const view = await openPanel(requests);
  try {
    await openNewTeam(view);
    await choosePreset(view, previewed, PRESET_B.id);
    const onScreen = drawn(view);
    assert.ok(
      onScreen.includes(PRESET_B_REFUSAL),
      `the worker's own reason is what stands where the preview would; the screen says ${onScreen.join(" | ")}`,
    );
    for (const name of [PREVIEW_TEAM, ...PREVIEW_MEMBERS]) {
      assert.ok(!onScreen.includes(name), `a refusal carries no team, so nothing on screen names "${name}"`);
    }
    assert.equal(createButton(view)?.disabled, true, "and with no preset shown the button still cannot be pressed");
  } finally {
    await view.unmount();
  }
});

// A person starting a team names it themselves. The box arrives empty, and choosing a preset
// asks for that preset without writing any of its names into the box, so the file the
// create puts down is named by the person and not by the plugin.
test("the New team name box starts empty, and a chosen preset writes nothing into it", async () => {
  const { requests, previewed } = panelRequests();
  const view = await openPanel(requests);
  try {
    await openNewTeam(view);
    await until(() => presetOptions(view).length === OFFERED.length, "the picker to hold the presets the worker offered");
    assert.equal(await view.valueOf({ type: "Input", label: "New team name" }), "", "the box a person names their team in starts empty");
    assert.ok(!view.find({ type: "Input", label: "New team name" })?.props["placeholder"], "the empty name box has no placeholder");
    assert.equal(createButton(view)?.disabled, true, "and with nothing typed there is nothing to create");
    await choosePreset(view, previewed, PRESET_A.id);
    assert.equal(
      await view.valueOf({ type: "Input", label: "New team name" }),
      "",
      `a chosen preset does not write its team's name into the box`,
    );
    assert.ok(
      presetOptions(view).some((option) => option.label === PRESET_A.name),
      "the preset keeps its own label in the picker while the box stays empty",
    );
  } finally {
    await view.unmount();
  }
});

test("Create team cannot be pressed until a preset is shown and a path is typed", async () => {
  const empty = panelRequests();
  const untouched = await openPanel(empty.requests);
  try {
    await openNewTeam(untouched);
    const resting = createButton(untouched);
    assert.ok(resting !== null, "the button is drawn as soon as the section is");
    assert.equal(resting.disabled, true, "with nothing chosen and nothing typed it cannot be pressed");
    await typeNewPath(untouched);
    assert.equal(createButton(untouched)?.disabled, true, "a typed path alone is still half an order");
  } finally {
    await untouched.unmount();
  }

  const half = panelRequests();
  const presetOnly = await openPanel(half.requests);
  try {
    await openNewTeam(presetOnly);
    await choosePreset(presetOnly, half.previewed, PRESET_A.id);
    assert.equal(createButton(presetOnly)?.disabled, true, "a shown preset alone is the other half");
    await typeNewPath(presetOnly);
    assert.equal(createButton(presetOnly)?.disabled, false, "and with both halves the button can be pressed");
  } finally {
    await presetOnly.unmount();
  }
});

test("one press sends createTeam with the chosen preset and the typed path", async () => {
  const { requests, created, previewed } = panelRequests();
  const view = await openPanel(requests);
  try {
    await openNewTeam(view);
    await choosePreset(view, previewed, PRESET_A.id);
    await typeNewPath(view);
    await view.press({ type: "Button", text: "Create team" });
    await until(() => created.length === 1, "the create to reach the worker");
    // One request for one press: the preset the person chose, and the file they named for it.
    // Sent unaimed it would write wherever the worker's own search lands, which is a file this
    // person never named, and sent without the preset it would invent a roster nobody picked.
    assert.deepEqual(
      created,
      [{ presetId: PRESET_A.id, target: { path: NEW_PATH } }],
      "one create went out, naming the chosen preset and the typed path",
    );
  } finally {
    await view.unmount();
  }
});

test("a second press while a create is out sends nothing more", async () => {
  let release: ((value: SetMemberResult) => void) | undefined;
  const inFlight = new Promise<SetMemberResult>((resolve) => {
    release = resolve;
  });
  const { requests, created, previewed } = panelRequests({ create: () => inFlight });
  const view = await openPanel(requests);
  try {
    await openNewTeam(view);
    await choosePreset(view, previewed, PRESET_A.id);
    await typeNewPath(view);
    const first = view.press({ type: "Button", text: "Create team" }).then(() => undefined, () => undefined);
    await until(() => created.length === 1, "the first create to reach the worker");
    const second = await Promise.race([
      view.press({ type: "Button", text: "Create team" }).then(() => "sent" as const, () => "refused by the screen" as const),
      new Promise<string>((resolve) => setTimeout(() => resolve("still waiting"), 250)),
    ]);
    assert.equal(created.length, 1, `pressing Create team again while a create is out sends nothing more; the second press ${second}`);
    release?.({ status: "saved", team: teamAnswerFor(previewDocument(), NEW_PATH) });
    await first;
  } finally {
    release?.({ status: "saved", team: teamAnswerFor(previewDocument(), NEW_PATH) });
    await view.unmount();
  }
});

test("a create the worker answers saved opens the new file as an Open would", async () => {
  const { requests, files, created, previewed, documentReads } = panelRequests({
    // The worker put these bytes at that name and read the file back from disk, so the answer is
    // what the file holds now, and the file stands there for the panel to ask about.
    create: () => {
      files.set(NEW_PATH, { text: NEW_TEXT, hash: NEW_HASH });
      return { status: "saved", team: teamAnswerFor(JSON.parse(NEW_TEXT) as Doc, NEW_PATH) };
    },
  });
  const view = await openPanel(requests);
  try {
    await openNewTeam(view);
    await choosePreset(view, previewed, PRESET_A.id);
    await typeNewPath(view);
    await view.press({ type: "Button", text: "Create team" });
    await until(() => documentReads.includes(NEW_PATH), "the panel to ask the worker for the new file's document");
    await view.settled();
    assert.equal(created.length, 1, "one create went out");
    assert.equal(await view.valueOf(await fileBox(view)), NEW_PATH, "the Team file box shows the new file, as though it had been typed there");
    assert.equal(await valueOf(view, "team", "Name"), PREVIEW_TEAM, "and the fields show the file the worker read back");
    assert.ok(!Object.values(view.persisted.plugin).includes(NEW_PATH), "the new file is not saved as a startup target");
  } finally {
    await view.unmount();
  }
});

test("a team the create made with no bot chosen opens with Install waiting, and nothing on it reports a failure", async () => {
  // The shipped preset names no bot, so the file a create puts down has nothing to install into.
  // The screen draws that team like any other: the press waits, the line beside it says what is
  // missing, and no line claims a failure the worker never reported.
  const noBot = previewDocument();
  noBot["lead"] = { name: "Lead", agent: "" };
  const { requests, files, created, previewed, documentReads } = panelRequests({
    create: () => {
      files.set(NEW_PATH, { text: `${JSON.stringify(noBot, null, 2)}\n`, hash: NEW_HASH });
      return { status: "saved", team: teamAnswerFor(noBot, NEW_PATH) };
    },
  });
  // The bind line for a team with no bot is the worker's reason with no command at all, which is an
  // answer; left unhandled here it would be the failed request these tests are not about.
  requests[BIND_COMMAND_REQUEST] = { state: "refused", reason: "the saved team file names no lead bot" };
  const view = await openPanel(requests);
  try {
    await openNewTeam(view);
    await choosePreset(view, previewed, PRESET_A.id);
    await typeNewPath(view);
    await view.press({ type: "Button", text: "Create team" });
    await until(() => documentReads.includes(NEW_PATH), "the panel to ask the worker for the new file's document");
    await view.settled();
    assert.equal(created.length, 1, "one create went out");
    assert.deepEqual(view.errors, [], "the new team drew without throwing");
    assert.deepEqual(
      view
        .findAll({ type: "Callout" })
        .filter((callout) => callout.props["tone"] === "danger")
        .map((callout) => String(callout.props["title"] ?? "")),
      [],
      `nothing on the new team's screen reports a failure; the screen says ${drawn(view).join(" | ")}`,
    );
    const install = view.find({ type: "Button", text: /^Install/ });
    assert.ok(install !== null && install.disabled === true, "Install waits for the bot this new team has not chosen");
    assert.ok(drawn(view).includes("Choose a bot to install"), "and the line beside it says what is missing");
  } finally {
    await view.unmount();
  }
});

test("a refusal keeps the chosen preset and the typed path and says the worker's own reason", async () => {
  const reason = "a team file stands at that name already, and a create never replaces what is there";
  const { requests, created, previewed } = panelRequests({ create: () => ({ status: "refused", reason, team: NO_TEAM }) });
  const view = await openPanel(requests);
  try {
    await openNewTeam(view);
    await choosePreset(view, previewed, PRESET_A.id);
    await typeNewPath(view);
    await view.press({ type: "Button", text: "Create team" });
    await until(() => created.length === 1, "the create to reach the worker");
    await view.settled();
    assert.equal(created.length, 1, "the press reached the worker once");
    const onScreen = drawn(view);
    assert.ok(onScreen.includes(reason), `the worker's reason is what a person reads; the screen says ${onScreen.join(" | ")}`);
    assert.equal(await view.valueOf({ type: "Input", label: "New team name" }), NEW_PATH, "the path stays where it was typed");
    assert.equal(await view.valueOf({ type: "Select", label: "Preset" }), PRESET_A.id);
    assert.equal(createButton(view)?.disabled, false, "and the button is there to press again once the path is fixed");
  } finally {
    await view.unmount();
  }
});

// ---------------------------------------------------------------- the path the hint promises
//
// The muted line under the box tells a person where `Create team` puts the file, so it has to name
// the file the write really reaches. A name is slugged on the way to the disk, so the line carries
// the slug rather than the typed text, a name with nothing to slug from promises nothing at all,
// and a full path is promised only while the create would really write at it. The folder, the slug
// and the suffix are the save's own: the hint asks `typedTeamFile` and `fullPathRefusal`, the
// rules `createTeam` writes and refuses by, so a screen cannot promise one file while the worker
// puts down another, nor promise any file the press would refuse to put down.
// `~` is how a person spells their own home directory, and it is what the line spells.

/** The screen's plain lines, which is where the hint under the box is drawn. */
function drawnLines(view: TestPanel): string[] {
  return view.findAll({ type: "Text" }).map((element) => element.text);
}

/** A concrete team file under the teams folder: a promise, unlike the `<name>` template. */
const PROMISED_TEAM_FILE = /\/teams\/(?!<name>)[^\s]*\.team\.json/;

test("the hint names the file a typed name is saved to, slug and all", async () => {
  const { requests } = panelRequests();
  const view = await openPanel(requests);
  try {
    await openNewTeam(view);
    await typeNewPath(view, "My Team");
    const lines = drawnLines(view);
    assert.ok(
      lines.some((line) => line.includes("~/.agents/teams/my-team.team.json")),
      `"My Team" is promised the slugged file the create writes; the screen says ${lines.join(" | ")}`,
    );
    assert.ok(
      !lines.some((line) => line.includes("~/.agents/teams/<name>")),
      `and the template makes way for the file the typed name stands for; the screen says ${lines.join(" | ")}`,
    );
  } finally {
    await view.unmount();
  }
});

test("the hint follows the box: the promised path is the one the text now typed stands for", async () => {
  const { requests } = panelRequests();
  const view = await openPanel(requests);
  try {
    await openNewTeam(view);
    await typeNewPath(view, "My Team");
    assert.ok(
      drawnLines(view).some((line) => line.includes("my-team.team.json")),
      "the first name is promised its own file",
    );
    await typeNewPath(view, "Other crew");
    const lines = drawnLines(view);
    assert.ok(
      lines.some((line) => line.includes("~/.agents/teams/other-crew.team.json")),
      `the re-typed name is promised its own file instead; the screen says ${lines.join(" | ")}`,
    );
    assert.ok(
      !lines.some((line) => line.includes("my-team.team.json")),
      `and the file the earlier name stood for stops being promised; the screen says ${lines.join(" | ")}`,
    );
  } finally {
    await view.unmount();
  }
});

test("a name with nothing a file can be named from promises no path", async () => {
  // Both hold characters outside the slug's alphabet and nothing else, so neither becomes a file
  // name, and a line that promised one would point at a file no create ever writes.
  for (const typed of ["!!!", "チーム名"]) {
    const { requests } = panelRequests();
    const view = await openPanel(requests);
    try {
      await openNewTeam(view);
      await typeNewPath(view, typed);
      const promised = drawnLines(view).filter((line) => PROMISED_TEAM_FILE.test(line));
      assert.deepEqual(promised, [], `"${typed}" names no file, so the screen promises none`);
    } finally {
      await view.unmount();
    }
  }
});

test("a full path typed instead of a name is shown as the file that will be used", async () => {
  const typed = "/data/crews/alpha.team.json";
  const { requests } = panelRequests();
  const view = await openPanel(requests);
  try {
    await openNewTeam(view);
    await typeNewPath(view, typed);
    // Read from the drawn lines and not from the whole tree, because the box itself carries the
    // same text as a prop and would answer for a hint the screen never drew.
    assert.ok(
      drawnLines(view).some((line) => line.includes(typed)),
      `a path is used as it stands, and the line says so; the screen says ${drawnLines(view).join(" | ")}`,
    );
  } finally {
    await view.unmount();
  }
});

// A path the create would refuse is no promise the line may make either: relative text names a
// different file per working directory, and `~` is a home no shell has expanded for the plugin.
// The line says the create's own reason instead of claiming the text would be used as it stands,
// asked of `fullPathRefusal` - the very rule the create refuses by, so screen and press alike.
test("a typed path the create would refuse is answered with its reason instead of a promise", async () => {
  for (const typed of ["crews/alpha.team.json", "./x", "~/teams/alpha.team.json"]) {
    const { requests } = panelRequests();
    const view = await openPanel(requests);
    try {
      await openNewTeam(view);
      await typeNewPath(view, typed);
      const lines = drawnLines(view);
      const refusal = fullPathRefusal(typed);
      assert.ok(refusal !== undefined, `the shared rule turns "${typed}" down, so the hint must not promise it`);
      assert.ok(
        lines.some((line) => line.includes(refusal)),
        `the hint under the box says the create's own reason for "${typed}"; the screen says ${lines.join(" | ")}`,
      );
      assert.ok(
        !lines.some((line) => line.includes("used as it stands")),
        `"${typed}" earns no promise of a file the press would refuse; the screen says ${lines.join(" | ")}`,
      );
    } finally {
      await view.unmount();
    }
  }
});

// The suffix is the create's rule as much as the absolute-path rule is: it puts a team down only at
// a name ending in `.team.json`, and an absolute path that carries no suffix earns that refusal.
// The line asks the create's own sentence for it too, so nothing on the screen promises a file the
// press would turn down for its name.
test("a typed path the create would refuse for its suffix is answered with its reason", async () => {
  // Both are absolute, so the absolute-path rule takes them, and neither is a team file's name.
  for (const typed of ["/data/crews/no-suffix", "/data/crews/"]) {
    const { requests } = panelRequests();
    const view = await openPanel(requests);
    try {
      await openNewTeam(view);
      await typeNewPath(view, typed);
      const lines = drawnLines(view);
      const refusal = teamFileSuffixRefusal(typed);
      assert.ok(refusal !== undefined, `the create writes nothing at "${typed}", so the hint must not promise it`);
      assert.ok(
        lines.some((line) => line.includes(refusal)),
        `the hint under the box says the create's own reason for "${typed}"; the screen says ${lines.join(" | ")}`,
      );
      assert.ok(
        !lines.some((line) => line.includes("used as it stands")),
        `"${typed}" earns no promise of a file the press would refuse; the screen says ${lines.join(" | ")}`,
      );
    } finally {
      await view.unmount();
    }
  }
});

test("the hint asks the save for the folder and the slug rule rather than spelling them again", () => {
  // The hint is only worth reading while it is the save's own answer. A folder spelled out here is
  // a second rule that can drift from the one `createTeam` writes by, so the screen names none.
  const source = readFileSync(new URL("../src/panel/new-team.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(
    source,
    /\.agents/,
    "the panel holds no teams folder of its own: the hint takes the path from `typedTeamFile`",
  );
});
