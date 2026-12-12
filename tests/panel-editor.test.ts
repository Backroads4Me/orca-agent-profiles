// The panel's editable fields: what it draws when the worker hands over a team file's own text.
//
// The contract these tests hold is the label on each control, the value read out of the file,
// and the two things the draft owes the person who made it. It survives a refresh of the bytes it
// was read from. When the bytes behind the screen are no longer the ones that were read, either
// because someone else wrote the file or because another file was opened, the draft is gone and
// the panel says so; where the person changed nothing there is nothing to say, and a value the
// panel had to cut short is the file's own, not a change. Nothing here saves: the save request is
// answered only to record that it never came, and the cards the panel already drew stay drawn.
//
// `mount` runs the real panel runtime, so a control the panel does not draw is missing here the
// way it would be missing in the sidebar, and a thrown render lands in `view.errors`.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mockHost,
  mount,
  type MockRequests,
  type TestElement,
  type TestPanel,
  type TreeSnapshot,
} from "orca/testing";
// The harness arms test mode, which this file needs because it loads the worker for its status.
import "../dev/fixtures.ts";
import * as panel from "../src/panel/panel.tsx";
import {
  RECHECK_REQUEST,
  SAVE_DOCUMENT_REQUEST,
  STATUS_REQUEST,
  TEAM_DOCUMENT_REQUEST,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  type SaveDocumentInput,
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

const FILE_A = "/project/work/delivery.team.json";
const FILE_B = "/project/work/nightly.team.json";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
/** One field's value longer than the 1024 characters a control may carry. */
const TOO_LONG = "u".repeat(1200);

const TEAM_A = { name: "Delivery", description: "The team that ships this repository." };
const LEAD_A = {
  name: "Coordinator",
  bot: "orca/team-delivery",
  agent: "pi",
  instructions: "Dispatch one member at a time and wait for it.",
};
/** No `enabled` key: the file is silent about it, and the schema decides it is on. */
const MEMBER_1 = {
  name: "Verifier",
  whenToUse: "Reads the whole diff line by line and reports what it finds.",
  notFor: "Writing the change it is reading.",
  agent: "pi",
  model: "local-model",
  effort: "low",
  instructions: "Quote every line a finding points at.",
  writes: false,
  folders: ["src/"],
  fallback: { agent: "antigravity", model: "hosted-model", effort: "high", when: "when the local model is busy" },
  icon: "search",
  color: "blue",
};
const MEMBER_2 = {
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
const TEAM_B = { name: "Nightly", description: "The team that runs the overnight check." };
const LEAD_B = {
  name: "Overseer",
  bot: "orca/team-nightly",
  agent: "antigravity",
  model: "hosted-model",
  instructions: "Run the checks and report the first failure.",
};
const MEMBER_1_B = { name: "Watcher", whenToUse: "Runs the overnight suite.", notFor: "Fixing what it finds.", agent: "pi", model: "local-model", effort: "low", instructions: "Report only failures.", writes: false };
const MEMBER_2_B = { name: "Sweeper", whenToUse: "Clears the artifacts the suite leaves.", notFor: "Reading the diff.", agent: "antigravity", model: "hosted-model", effort: "medium", instructions: "Delete nothing the suite still needs.", writes: true };

/** The file the panel is handed for `path`, as the file holds it: the owner's own bytes. */
function fileText(
  team: Record<string, unknown>,
  lead: Record<string, unknown>,
  members: readonly Record<string, unknown>[],
  preset: Record<string, unknown> = { id: "reference-nine", name: "Reference team" },
): string {
  return `${JSON.stringify(validTeam({ preset, team, lead, members }), null, 2)}\n`;
}

const TEXT_A = fileText(TEAM_A, LEAD_A, [MEMBER_1, MEMBER_2]);
const TEXT_B = fileText(TEAM_B, LEAD_B, [MEMBER_1_B, MEMBER_2_B]);
/** `TEXT_A` with one member's instructions past what a control may carry. */
const TEXT_LONG = fileText(TEAM_A, LEAD_A, [MEMBER_1, { ...MEMBER_2, instructions: TOO_LONG }]);
/** `TEXT_A` as it stands after someone else wrote the file. */
const TEXT_REWRITTEN = fileText({ ...TEAM_A, name: "Delivery, rewritten" }, LEAD_A, [MEMBER_1, MEMBER_2]);

/** What the panel reads out of a file: whose field, the short words on its control, and the value
 *  the file holds in it. A control's label names the field alone - "Name", "When to use" - because
 *  whatever stands over it says whose it is: the heading of a group, or the roster row a member was
 *  picked out by. A field is named here by both, as it is on the screen. */
const TEXT_FIELDS: readonly (readonly [owner: string, label: string, value: string])[] = [
  ["team", "Name", TEAM_A.name],
  ["team", "Description", TEAM_A.description],
  ["lead", "Bot", LEAD_A.bot],
  ["lead", "Role prompt", LEAD_A.instructions],
  ["Verifier", "Name", MEMBER_1.name],
  ["Verifier", "When to use", MEMBER_1.whenToUse],
  ["Verifier", "Not for", MEMBER_1.notFor],
  ["Verifier", "Agent", MEMBER_1.agent],
  ["Verifier", "Model", MEMBER_1.model],
  ["Verifier", "Effort", MEMBER_1.effort],
  ["Verifier", "Role prompt", MEMBER_1.instructions],
  ["Builder", "Name", MEMBER_2.name],
  ["Builder", "When to use", MEMBER_2.whenToUse],
  ["Builder", "Not for", MEMBER_2.notFor],
  ["Builder", "Agent", MEMBER_2.agent],
  ["Builder", "Model", MEMBER_2.model],
  ["Builder", "Effort", MEMBER_2.effort],
  ["Builder", "Role prompt", MEMBER_2.instructions],
];

/** The member switches. An absent `enabled` shows on, while an absent `pinned` shows off. */
const SWITCH_FIELDS: readonly (readonly [owner: string, label: string, value: boolean])[] = [
  ["Verifier", "Can write files", false],
  ["Verifier", "Enabled", true],
  ["Verifier", "Pinned", false],
  ["Builder", "Can write files", true],
  ["Builder", "Enabled", false],
  ["Builder", "Pinned", false],
];

/** Keys the file carries that no field is offered for, each with the word its label would carry. */
const UNCONTROLLED_KEYS: readonly (readonly [string, RegExp])[] = [
  ["preset", /\bpreset\b/i],
  ["folders", /\bfolders\b/i],
  ["fallback", /\bfallback\b/i],
  ["icon", /\bicon\b/i],
  ["color", /\bcolor\b/i],
];

type Doc = {
  team: { name: string; description?: string };
  lead: { name: string; bot: string; agent: string };
  members: { name: string; writes: boolean; enabled?: boolean; whenToUse?: string; notFor?: string }[];
};

/** The team answer for the file at `path`, read from the bytes the worker is answering with. */
function teamAnswerFor(doc: Doc, path: string): TeamAnswer {
  return {
    state: "team",
    path,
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
      notFor: member.notFor ?? "",
      writes: member.writes,
    })),
    issues: [],
  };
}

function statusFor(answer: TeamAnswer): WorkerStatus {
  return worker.statusFrom(answer, [], []);
}

type FileOnDisk = { text: string; hash: string };

/**
 * Every request the panel makes, answered, with the team files behind them.
 *
 * `files` is what the worker reads from, so a test moves a file under the panel by writing this
 * map. The document and the team answer for one path are both read out of the same bytes, so the
 * fields and the two lists beside them can never describe two different files.
 */
function editorRequests(
  files: Map<string, FileOnDisk>,
  options: { unavailable?: boolean } = {},
): { requests: MockRequests; saved: SaveDocumentInput[]; asked: string[] } {
  const saved: SaveDocumentInput[] = [];
  const asked: string[] = [];
  const pathOf = (input: TargetedRequest | undefined): string => input?.target?.path ?? FILE_A;
  const docAt = (path: string): Doc => JSON.parse(files.get(path)?.text ?? files.get(FILE_A)?.text ?? "{}") as Doc;
  const requests: MockRequests = {
    [STATUS_REQUEST]: (input: TargetedRequest | undefined) => statusFor(teamAnswerFor(docAt(pathOf(input)), pathOf(input))),
    [TEAM_LIST_REQUEST]: (input: TargetedRequest | undefined): TeamList => ({
      current: pathOf(input),
      dir: "/project/work",
      files: [...files.keys()],
    }),
    [TEAM_STATUS_REQUEST]: (input: TargetedRequest | undefined) => teamAnswerFor(docAt(pathOf(input)), pathOf(input)),
    [TEAM_DOCUMENT_REQUEST]: (input: TargetedRequest | undefined): TeamDocumentAnswer => {
      const path = pathOf(input);
      asked.push(path);
      const team = teamAnswerFor(docAt(path), path);
      const file = files.get(path);
      if (options.unavailable === true) {
        return { state: "unavailable", reason: "the file could not be read", team };
      }
      if (file === undefined) {
        return { state: "unavailable", reason: `nothing is filed at ${path}`, team };
      }
      return { state: "document", path, text: file.text, hash: file.hash };
    },
    // Answered only so a save that did happen is a failed assertion rather than a rejected request.
    [SAVE_DOCUMENT_REQUEST]: (input: SaveDocumentInput): SetMemberResult => {
      saved.push(structuredClone(input));
      return { status: "refused", reason: "this step saves nothing", team: teamAnswerFor(docAt(pathOf(input)), pathOf(input)) };
    },
    [RECHECK_REQUEST]: (input: TargetedRequest | undefined) => statusFor(teamAnswerFor(docAt(pathOf(input)), pathOf(input))),
    [AGENT_CHOICES_REQUEST]: installedAgentChoices(),
    [BOT_CHOICES_REQUEST]: ownerBots(),
  };
  return { requests, saved, asked };
}

function filesAsMounted(): Map<string, FileOnDisk> {
  return new Map([
    [FILE_A, { text: TEXT_A, hash: HASH_A }],
    [FILE_B, { text: TEXT_B, hash: HASH_A }],
  ]);
}

/** Open the panel, over the values an earlier panel of this plugin persisted. */
async function openPanel(
  requests: MockRequests,
  persisted?: { plugin?: Record<string, unknown> },
): Promise<TestPanel> {
  const view = await mount(panel, {
    host: mockHost({ requests }),
    ...(persisted === undefined ? {} : { persisted }),
  });
  await view.settled();
  return view;
}

/** The panel's own refresh: the same request again against the same file. */
async function refresh(view: TestPanel): Promise<void> {
  await view.press({ type: "Button", text: "Reload" });
  await view.settled();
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

/** The control carrying this label, whatever case the words are written on the screen in. A test
 *  names a field the way it reads - "When to use" - and a test may write it in lower case; the words
 *  are the claim, their capitalisation is not. */
function controlOrNull(view: TestPanel, label: string): TestElement | null {
  const wanted = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
  return view.find({ label: wanted });
}

function controlFor(view: TestPanel, label: string): TestElement {
  const found = controlOrNull(view, label);
  if (found === null) {
    assert.fail(`the panel draws no control labelled "${label}"; the labels on screen are ${labelsOnScreen(view).join(", ")}`);
  }
  return found;
}

/** The member picker's choices, in the order the file holds the roster. */
function memberChoices(view: TestPanel): { value: string; label: string }[] {
  const picker = view.find({ type: "Select", label: "Member" });
  return (picker?.props["options"] ?? []) as { value: string; label: string }[];
}

/** The label of the member the picker stands on, which is the member the editor below holds. */
function pickedMember(view: TestPanel): string | undefined {
  const at = view.valueOf({ type: "Select", label: "Member" });
  return memberChoices(view).find((option) => option.value === String(at))?.label;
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
 * label names only the field and whatever stands over it says whose it is - a group's heading, or
 * the member the picker stands on - and a test naming a field has to read the same two things. A
 * member's fields are drawn for one member at a time, so naming a member stands the picker on it.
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

/** What one control holds: the same reach, and then the value the screen shows. */
async function valueOf(view: TestPanel, owner: string, label: string): Promise<unknown> {
  return view.valueOf(await field(view, owner, label));
}

/** The box that aims the screen at a file, on the tab that draws it. */
async function fileBox(view: TestPanel): Promise<TestElement> {
  assert.equal(await showTab(view, "file"), true, "File & setup is reachable in every state");
  return controlFor(view, "Team file");
}

/** Name a file the way a person does: open File & setup, type the path into the box, press Open. */
async function openFile(view: TestPanel, path: string): Promise<void> {
  await view.type(await fileBox(view), path, { replace: true });
  await view.press({ type: "Button", text: "Open" });
  await view.settled();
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

/** Every control label on screen, read out of the tree rather than guessed at by querying one. */
function labelsOnScreen(view: TestPanel): string[] {
  const labels: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node !== null && typeof node === "object") {
      const record = node as Record<string, unknown>;
      const props = record["props"];
      if (props !== null && typeof props === "object") {
        const label = (props as Record<string, unknown>)["label"];
        if (typeof label === "string") labels.push(label);
      }
      Object.values(record).forEach(walk);
    }
  };
  walk(view.tree());
  return labels;
}

/** The lines the panel added since `atRest`, of the kind that would tell a person about an edit. */
function editLinesSince(view: TestPanel, atRest: ReadonlySet<string>): string[] {
  return drawn(view).filter((line) => !atRest.has(line) && /\bedit/i.test(line));
}

test("the document's text fills one control per editable field, under the label that names it", async () => {
  const { requests } = editorRequests(filesAsMounted());
  const view = await openPanel(requests);
  try {
    assert.deepEqual(view.errors, [], "the panel drew the file without throwing");
    for (const [owner, label, value] of TEXT_FIELDS) {
      assert.equal(await valueOf(view, owner, label), value, `the field labelled "${label}" holds the file's own value`);
    }
    for (const [owner, label, on] of SWITCH_FIELDS) {
      assert.equal(await valueOf(view, owner, label), on, `${owner}'s "${label}" switch is where the file has it`);
    }
    // The roster lists the members in the file's own order, and a member is named by its own name.
    assert.equal(await valueOf(view, "Verifier", "Name"), "Verifier", "member 1 is the file's first member");
    assert.equal(await valueOf(view, "Builder", "Name"), "Builder", "member 2 is the file's second");
  } finally {
    await view.unmount();
  }
});

test("an edit is still on screen after a refresh of the same bytes", async () => {
  const { requests } = editorRequests(filesAsMounted());
  const view = await openPanel(requests);
  try {
    await view.type(await field(view, "team", "Name"), "Renamed by hand", { replace: true });
    await refresh(view);
    assert.equal(await valueOf(view, "team", "Name"), "Renamed by hand", "the refresh returned the same hash, so the edit stays");
    assert.equal(await valueOf(view, "Verifier", "Name"), MEMBER_1.name, "and the fields nobody touched still hold the file");
  } finally {
    await view.unmount();
  }
});

test("a refresh that answers another hash drops the edits, and says so", async () => {
  const files = filesAsMounted();
  const { requests } = editorRequests(files);
  const view = await openPanel(requests);
  try {
    await refresh(view);
    const atRest = new Set(drawn(view));
    await view.type(await field(view, "lead", "Role prompt"), "Add a line about the release.", { replace: true });
    assert.equal(
      await valueOf(view, "lead", "Role prompt"),
      "Add a line about the release.",
      "the edit is on screen while the file stands where it was read",
    );
    files.set(FILE_A, { text: TEXT_REWRITTEN, hash: HASH_B });
    await refresh(view);
    assert.equal(
      await valueOf(view, "team", "Name"),
      "Delivery, rewritten",
      "the screen follows the bytes that are there now, not the ones that were read",
    );
    assert.equal(await valueOf(view, "lead", "Role prompt"), LEAD_A.instructions, "the edit is gone with the hash it was read from");
    assert.ok(
      editLinesSince(view, atRest).length > 0,
      `an edit that was dropped is said on the screen; the new lines were ${editLinesSince(view, atRest).join(" | ")}`,
    );
  } finally {
    await view.unmount();
  }
});

test("opening another file drops the edits, and says so", async () => {
  const { requests, asked } = editorRequests(filesAsMounted());
  const view = await openPanel(requests);
  try {
    await refresh(view);
    const atRest = new Set(drawn(view));
    await view.type(await field(view, "Verifier", "Name"), "Renamed by hand", { replace: true });
    await openFile(view, FILE_B);
    assert.ok(asked.includes(FILE_B), "the panel asked the worker for the file that is on screen now");
    assert.equal(await valueOf(view, "team", "Name"), TEAM_B.name, "the second file's own team is what the fields hold");
    assert.equal(await valueOf(view, "Watcher", "Name"), MEMBER_1_B.name, "and the edited field holds the second file's first member");
    assert.ok(
      editLinesSince(view, atRest).length > 0,
      `an edit dropped by opening another file is said on the screen; the new lines were ${editLinesSince(view, atRest).join(" | ")}`,
    );
  } finally {
    await view.unmount();
  }
});

test("a value past the limit is cut short, its control is disabled, and it never counts as an edit", async () => {
  const files = new Map([[FILE_A, { text: TEXT_LONG, hash: HASH_A }]]);
  const { requests } = editorRequests(files);
  const view = await openPanel(requests);
  try {
    const control = await field(view, "Builder", "Role prompt");
    assert.equal(control.disabled, true, "the control nobody may safely edit is not offered for editing");
    const shown = control.props["value"];
    assert.ok(
      String(shown).length < TOO_LONG.length,
      `the field shows a cut short value, not all ${String(TOO_LONG.length)} characters`,
    );
    assert.ok(
      !String(shown).includes(TOO_LONG) && !control.text!.includes(TOO_LONG),
      "the whole of the value is not on screen",
    );
    await refresh(view);
    const atRest = new Set(drawn(view));
    files.set(FILE_A, { text: TEXT_REWRITTEN, hash: HASH_B });
    await refresh(view);
    assert.deepEqual(
      editLinesSince(view, atRest),
      [],
      "a value the panel cut short is the file's own, so nothing was dropped and nothing is said about edits",
    );
  } finally {
    await view.unmount();
  }
});

test("a value past the limit does not stop the panel drawing the file", async () => {
  const { requests } = editorRequests(new Map([[FILE_A, { text: TEXT_LONG, hash: HASH_A }]]));
  const view = await openPanel(requests);
  try {
    assert.deepEqual(view.errors, [], "one field too long to show is not a render that fails");
    assert.equal(await valueOf(view, "team", "Name"), TEAM_A.name, "the team's own fields are drawn");
    assert.equal(await valueOf(view, "Verifier", "Name"), MEMBER_1.name, "and so are the members around the long one");
    assert.equal(await valueOf(view, "Builder", "Name"), MEMBER_2.name, "including the member the long value belongs to");
  } finally {
    await view.unmount();
  }
});

test("when the worker cannot hand over the document, no control is drawn and its reason is said", async () => {
  const { requests } = editorRequests(filesAsMounted(), { unavailable: true });
  const view = await openPanel(requests);
  try {
    assert.deepEqual(view.errors, [], "a file the worker cannot hand over is answered, not crashed on");
    for (const [owner, label] of [...TEXT_FIELDS, ...SWITCH_FIELDS]) {
      const tab = owner === "team" || owner === "lead" ? "team" : "members";
      await showTab(view, tab);
      assert.equal(controlOrNull(view, label), null, `no control is labelled "${label}" for ${owner} when no document came`);
    }
    assert.ok(
      drawn(view).some((text) => text.includes("the file could not be read")),
      `the screen says in the worker's own words why the fields are missing; it drew ${drawn(view).join(" | ")}`,
    );
    assert.ok(
      drawn(view).some((text) => text.includes("The form has no document to fill")),
      "and it names what is missing, so an empty form is not read as an empty file",
    );
  } finally {
    await view.unmount();
  }
});

test("an edit is kept on the screen alone: nothing is saved, and the cards the panel drew stay", async () => {
  const { requests, saved } = editorRequests(filesAsMounted());
  const view = await openPanel(requests);
  try {
    const stored = structuredClone(view.persisted);
    await view.type(await field(view, "lead", "Role prompt"), "Add a line about the release.", { replace: true });
    await view.select(await field(view, "Builder", "Effort"), "low");
    await view.toggle(await field(view, "Verifier", "Can write files"));
    await view.settled();
    assert.deepEqual(saved, [], "neither typing nor a switch press asks the worker to write the file");
    assert.deepEqual(view.persisted, stored, "and nothing an edit touches is stored by the panel either");
    // What the panel draws beside the fields has not gone anywhere while a person edits: the tab
    // strip, and on File & setup the file's own card and the command that binds the lead.
    const tabs = view.findAll({ type: "Tab" }).map((tab) => String(tab.props["label"]));
    for (const tab of ["Team", "Members (2)", "File & setup"]) {
      assert.ok(tabs.includes(tab), `the ${tab} tab is still drawn while an edit is held; the tabs are ${tabs.join(", ")}`);
    }
    assert.equal(await showTab(view, "file"), true, "and File & setup can still be stood on");
    // The file's own card, which the listing the worker answered draws. The command that binds
    // the lead is `tests/panel-bind-command.test.ts`'s to hold: this file's worker answers no
    // bind command at all, so its absence here is the panel drawing nothing it was not told.
    const cards = view.findAll({ type: "Card" }).map((card) => card.label);
    assert.ok(cards.includes("Team file"), `the Team file card is still drawn beside the fields; the cards are ${cards.join(", ")}`);
    await showTab(view, "team");
    assert.equal(await valueOf(view, "lead", "Role prompt"), "Add a line about the release.", "and the edit survived the walk to the file and back");
  } finally {
    await view.unmount();
  }
});

test("a key no field is offered for draws no control", async () => {
  const { requests } = editorRequests(filesAsMounted());
  const view = await openPanel(requests);
  try {
    const labels = labelsOnScreen(view);
    for (const [key, word] of UNCONTROLLED_KEYS) {
      const named = labels.filter((label) => word.test(label));
      assert.deepEqual(named, [], `the file carries "${key}" and the panel offers no control for it`);
    }
  } finally {
    await view.unmount();
  }
});

/** The most the panel can put on screen: a longer string is cut short before it is drawn. */
const SHOWN_AT_MOST = 1_024;

/** The lines on screen that tell a person about edits being dropped. */
function droppedEditLines(view: TestPanel): string[] {
  return drawn(view).filter((line) => /edit/i.test(line) && /drop/i.test(line));
}

/**
 * Type one edit into a freshly opened panel and close it with nothing saved, which is how a
 * person leaves the screen when they go and come back. The bytes behind the file are untouched:
 * a test moves them afterwards if the reopened panel is to read other ones.
 */
async function closeAPanelWithOneEdit(files: Map<string, FileOnDisk>): Promise<void> {
  const { requests } = editorRequests(files);
  const typed = "Typed in the closed panel";
  const first = await openPanel(requests);
  try {
    await first.type(await field(first, "team", "Name"), typed, { replace: true });
    assert.equal(await valueOf(first, "team", "Name"), typed, "the edit is on screen while the panel that made it is open");
  } finally {
    await first.unmount();
  }
}

test("every control a person types into stops them at the length the panel can show", async () => {
  const { requests } = editorRequests(filesAsMounted());
  const view = await openPanel(requests);
  try {
    // A value longer than this comes back cut short and its control is disabled, so a person who
    // types past it is left holding an edit the screen cannot show them whole. The control has to
    // stop the typing at the length the panel stops the display at, not one character later.
    const typed: TestElement[] = [];
    const pickedLabels = new Set<string>();
    for (const tab of TABS) {
      assert.equal(await showTab(view, tab), true, `the ${tab} tab is drawn in this state`);
      typed.push(...view.findAll({ type: "Input" }), ...view.findAll({ type: "Textarea" }));
      for (const element of view.findAll({ type: "Select" })) {
        if (typeof element.props["label"] === "string") pickedLabels.add(element.props["label"]);
      }
    }
    assert.ok(typed.length > 0, "the panel draws controls a person types into");
    const labels = typed.map((control) => String(control.props["label"]));
    // The four fields this scenario answers for are pickers, not boxes - three from the host
    // gather, and the lead's bot from Orca's own listing - and the picker's own contract is
    // proven in `tests/panel-choices.test.ts`.
    const picked = new Set(["Agent", "Bot", "Model", "Effort"]);
    for (const [, label] of TEXT_FIELDS) {
      if (picked.has(label)) {
        assert.ok(pickedLabels.has(label), `the file's field "${label}" is drawn as a picker, not a box`);
        continue;
      }
      assert.ok(labels.includes(label), `the file's field "${label}" is drawn as a control that is typed into`);
    }
    assert.ok(labels.includes("Team file"), "the box that aims the screen at a file is typed into too");
    for (const control of typed) {
      const label = String(control.props["label"]);
      assert.equal(
        control.props["maxLength"],
        SHOWN_AT_MOST,
        `typing into "${label}" stops at ${String(SHOWN_AT_MOST)} characters, the most the panel can show`,
      );
    }
  } finally {
    await view.unmount();
  }
});

test("a panel that opens after another closed holds no edits of its own", async () => {
  // Edits belong to the panel that made them. A panel that opens has been shown nothing and
  // typed into nothing, so its fields hold the file's values and it has no lost work to report,
  // whether the file still stands where the closed panel read it or was rewritten meanwhile.
  const sameBytes = filesAsMounted();
  await closeAPanelWithOneEdit(sameBytes);
  const overSameBytes = await openPanel(editorRequests(sameBytes).requests);
  try {
    assert.deepEqual(overSameBytes.errors, [], "the reopened panel drew the file without throwing");
    assert.equal(
      await valueOf(overSameBytes, "team", "Name"),
      TEAM_A.name,
      "the field shows the value the file carries, not what the closed panel was typing",
    );
    assert.deepEqual(
      droppedEditLines(overSameBytes),
      [],
      `a panel that opens holds no edits, so it says nothing about dropping any; the lines were ${droppedEditLines(overSameBytes).join(" | ")}`,
    );
  } finally {
    await overSameBytes.unmount();
  }

  // The file is rewritten while no panel is open, so this panel is the first to read other bytes.
  const otherBytes = filesAsMounted();
  await closeAPanelWithOneEdit(otherBytes);
  otherBytes.set(FILE_A, { text: TEXT_REWRITTEN, hash: HASH_B });
  const overOtherBytes = await openPanel(editorRequests(otherBytes).requests);
  try {
    assert.deepEqual(overOtherBytes.errors, [], "the reopened panel drew the new bytes without throwing");
    assert.equal(
      await valueOf(overOtherBytes, "team", "Name"),
      "Delivery, rewritten",
      "the field shows the value the file carries now",
    );
    assert.deepEqual(
      droppedEditLines(overOtherBytes),
      [],
      `a panel that never held an edit reports no dropped edits of its own; the lines were ${droppedEditLines(overOtherBytes).join(" | ")}`,
    );
  } finally {
    await overOtherBytes.unmount();
  }
});

/** The controls a person fills in, as opposed to the buttons and headings that arrange them. */
const FILLED_IN: ReadonlySet<string> = new Set(["Input", "Switch", "Textarea", "Select"]);

/**
 * The form read in the order the panel draws it: each section by its heading, each control by
 * its label, and the Install button by its own word. Order is the claim here, so this walks the
 * drawn tree itself rather than querying one control at a time.
 */
/**
 * Assert that the panel draws these controls, in this order, with nothing drawn between them. Order
 * is the claim, so this walks the drawn tree itself rather than querying one control at a time; the
 * other tabs' fields may sit before or after the run, since a person sees only the tab stood on.
 */
function drawnRun(view: TestPanel, expected: readonly string[]): void {
  const marks = drawnOrder(view);
  const at = marks.findIndex((_, index) => expected.every((mark, offset) => marks[index + offset] === mark));
  assert.ok(at >= 0, `the panel draws ${expected.join(", ")} one after another; it drew ${marks.join(", ")}`);
}

function drawnOrder(view: TestPanel): string[] {
  const marks: string[] = [];
  const words = (node: TreeSnapshot | string): string =>
    typeof node === "string" ? node : (node.children ?? []).map(words).join("");
  const walk = (node: TreeSnapshot | string): void => {
    if (typeof node === "string") return;
    const label = node.props?.["label"];
    if (node.type === "Button" && words(node).trim() === "Install to bot") {
      marks.push("Install to bot");
    } else if (node.type === "Heading") {
      marks.push(`heading:${words(node).trim()}`);
    } else if (FILLED_IN.has(node.type) && typeof label === "string") {
      marks.push(label);
    }
    (node.children ?? []).forEach(walk);
  };
  const tree = view.tree();
  if (tree !== null) walk(tree);
  return marks;
}

/**
 * The rows the panel laid its one-line boxes out in: one entry per Grid it drew, with the labels of
 * the controls inside it and the width the grid was told to fold at. Which controls share a row is a
 * claim about the props the host lays out from, so this reads them out of the tree; the form nests
 * no grid inside another, so one walk finds every row.
 */
function boxRows(view: TestPanel): { minItemWidth: unknown; labels: string[] }[] {
  const rows: { minItemWidth: unknown; labels: string[] }[] = [];
  const labelsUnder = (node: TreeSnapshot | string): string[] => {
    const found: string[] = [];
    const collect = (each: TreeSnapshot | string): void => {
      if (typeof each === "string") return;
      const label = each.props?.["label"];
      if (FILLED_IN.has(each.type) && typeof label === "string") found.push(label);
      (each.children ?? []).forEach(collect);
    };
    collect(node);
    return found;
  };
  const walk = (node: TreeSnapshot | string): void => {
    if (typeof node === "string") return;
    if (node.type === "Grid") {
      rows.push({ minItemWidth: node.props?.["minItemWidth"], labels: labelsUnder(node) });
      return;
    }
    (node.children ?? []).forEach(walk);
  };
  const tree = view.tree();
  if (tree !== null) walk(tree);
  return rows;
}

/** The rows that hold a switch, as the labels of the switches each one holds. */
function switchRows(view: TestPanel): string[][] {
  const rows: string[][] = [];
  const walk = (node: TreeSnapshot | string): void => {
    if (typeof node === "string") return;
    if (node.type === "Row") {
      const held: string[] = [];
      const collect = (each: TreeSnapshot | string): void => {
        if (typeof each === "string") return;
        const label = each.props?.["label"];
        if (each.type === "Switch" && typeof label === "string") held.push(label);
        (each.children ?? []).forEach(collect);
      };
      collect(node);
      if (held.length > 0) rows.push(held);
      return;
    }
    (node.children ?? []).forEach(walk);
  };
  const tree = view.tree();
  if (tree !== null) walk(tree);
  return rows;
}

test("the Team tab draws its one Install button above the form and its two groups in the order the file is read", async () => {
  const { requests } = editorRequests(filesAsMounted());
  const view = await openPanel(requests);
  try {
    assert.equal(await showTab(view, "team"), true, "a team's Team tab is reachable");
    // The owner's live check could not find a way to save, so Save is the first thing the screen
    // The owner's live check could not find a way to save, so Install is the first thing the screen
    // draws, and it is the only control on the screen that writes: a person never compares a Save
    // against an Install to work out which one means the file. The two groups then follow, each
    // headed by whose fields the ones under it are, and each control named for what it holds.
    drawnRun(view, [
      "Install to bot",
      "heading:Team", "Name", "Description",
      "heading:Lead", "Bot", "Role prompt",
    ]);
    const writers = view.findAll({ type: "Button" }).filter((button) => String(button.text).startsWith("Install"));
    assert.equal(writers.length, 1, "the screen draws one Install button, which is the whole of the decision to make");
    assert.equal(view.find({ type: "Button", text: /^Save/ }), null, "and no separate Save is left for a person to look for");
  } finally {
    await view.unmount();
  }
});

test("the Members tab offers the roster in one picker and edits one member, whose switches open its block", async () => {
  const { requests } = editorRequests(filesAsMounted());
  const view = await openPanel(requests);
  try {
    await chooseMember(view, "Builder");
    // One member's editor, in the order a person reads one member: its three switches, the
    // one-line boxes it runs on, then the sentences written for it. The member's name heads nothing -
    // the picker above said which member this is, and the Name box holds those words as the value a
    // person can edit.
    drawnRun(view, [
      "Enabled", "Pinned", "Can write files",
      "Name", "Agent", "Effort", "Model",
      "When to use", "Not for", "Role prompt",
    ]);

    // The picker is how a member is picked, so both members are offered and only one of them has
    // fields on the screen: the page is as long as one member whatever the team's size.
    assert.deepEqual(
      memberChoices(view).map((option) => option.label),
      ["Verifier", "Builder (off)"],
      "the picker offers both members in the file's order and marks the one the file holds off",
    );
    assert.equal(
      pickedMember(view),
      "Builder (off)",
      "the member a person picked is the one the screen marks as the member it is editing",
    );
    assert.equal(
      drawn(view).some((line) => line.includes(MEMBER_1.notFor)),
      false,
      "the member nobody pressed has no fields on the screen",
    );
  } finally {
    await view.unmount();
  }
});

test("a member's model holds a row of its own and its agent shares one with its effort", async () => {
  const { requests } = editorRequests(filesAsMounted());
  const view = await openPanel(requests);
  try {
    await chooseMember(view, "Verifier");
    const rows = boxRows(view);
    const laid = rows.map((row) => row.labels.join(", "));
    // A model id is the longest value on this screen. In a grid that folded two boxes onto one row
    // it was cut at the point where nobody could read the rest of it, so it now has the width to
    // itself; the two short answers about how the host runs the member keep each other company.
    assert.ok(laid.includes("Model"), `the model holds a row to itself, which is the width it needs; the rows are ${laid.join(" | ")}`);
    assert.ok(laid.includes("Agent, Effort"), `the agent and the effort share a row; the rows are ${laid.join(" | ")}`);
    assert.ok(laid.includes("Name"), `the name holds a row to itself rather than being squeezed beside anything; the rows are ${laid.join(" | ")}`);
    for (const row of rows) {
      assert.equal(
        row.minItemWidth,
        "sm",
        `a row that is not told a width to fold at cannot give way in a narrow panel; it held ${row.labels.join(", ")}`,
      );
    }
  } finally {
    await view.unmount();
  }
});

test("the lead offers its bot in a row of its own and no agent at all, and its group draws no name box", async () => {
  const { requests } = editorRequests(filesAsMounted());
  const view = await openPanel(requests);
  try {
    assert.equal(await showTab(view, "team"), true, "a team's Team tab is reachable");
    const laid = boxRows(view).map((row) => row.labels.join(", "));
    // The lead's file carries a name, because this fixture is an older file that wrote one, and
    // the panel leaves that key exactly as it found it: there is no control for it, so the one
    // Name box on this tab is the team's own.
    assert.equal(
      view.findAll({ type: "Input", label: "Name" }).length,
      1,
      "the Team tab draws one Name box, the team's own; the lead's group draws none",
    );
    assert.ok(laid.includes("Bot"), `the bot holds a row of its own; the rows are ${laid.join(" | ")}`);
    // Orca runs a bot on the agent in the bot's own `bot.json`, and that bot's settings choose
    // its model and effort, so the lead's block draws no Agent control beside the bot: the member
    // rows below share their agent with the effort and nothing offers an agent of the lead's own.
    assert.ok(!laid.some((row) => row === "Agent"), `no row holds an agent of its own; the rows are ${laid.join(" | ")}`);
    assert.ok(!laid.some((row) => row.includes("Bot") && row.includes("Agent")), "no lead row shares its bot with an agent");
    assert.ok(!laid.some((row) => row.includes("Effort") && row.includes("Bot")), "and no lead row offers an effort");
  } finally {
    await view.unmount();
  }
});
test("each role prompt says what it is for, beside the box it is written into", async () => {
  const { requests } = editorRequests(filesAsMounted());
  const view = await openPanel(requests);
  try {
    assert.equal(await showTab(view, "team"), true, "a team's Team tab is reachable");
    assert.ok(
      drawn(view).includes("Read by the lead bot"),
      `the lead's role prompt says the lead bot reads it; the screen says ${drawn(view).join(" | ")}`,
    );
    await chooseMember(view, "Verifier");
    assert.ok(
      drawn(view).includes("Put at the top of every task this member is given"),
      `a member's role prompt says those words go at the top of every task the member is given; the screen says ${drawn(view).join(" | ")}`,
    );
    assert.equal(controlOrNull(view, "Instructions"), null, "and no control is still labelled by the key's own name");
  } finally {
    await view.unmount();
  }
});
test("a member's block carries no heading, and its switches open it on one row", async () => {
  const { requests } = editorRequests(filesAsMounted());
  const view = await openPanel(requests);
  try {
    await chooseMember(view, "Builder");
    const headings = view.findAll({ type: "Heading" }).map((heading) => String(heading.text));
    assert.ok(
      !headings.includes("Builder"),
      `the block draws no heading saying the member's name a second time, since the roster row above it says which member is meant; the headings are ${headings.join(", ")}`,
    );
    assert.deepEqual(
      switchRows(view),
      [["Enabled", "Pinned", "Can write files"]],
      "the three switches ride one row, and it is the only row of switches the block draws",
    );
  } finally {
    await view.unmount();
  }
});

test("a panel that opens again reads the team file the last one opened", async () => {
  const files = filesAsMounted();

  // A person aims the panel at a file, then leaves the plugin screen.
  const first = await openPanel(editorRequests(files).requests);
  let kept: Record<string, unknown>;
  try {
    await openFile(first, FILE_B);
    assert.equal(await valueOf(first, "team", "Name"), TEAM_B.name, "the opened file is the one on screen");
    kept = { ...first.persisted.plugin };
    assert.ok(
      Object.values(kept).includes(FILE_B),
      `opening a file keeps its path for the next panel; the panel kept ${JSON.stringify(kept)}`,
    );
  } finally {
    await first.unmount();
  }

  // The same storage and a new panel: coming back to the plugin screen finds the team again.
  const again = await openPanel(editorRequests(files).requests, { plugin: kept });
  try {
    assert.deepEqual(again.errors, [], "the reopened panel drew without throwing");
    assert.equal(
      await valueOf(again, "team", "Name"),
      TEAM_B.name,
      "the team on screen is the one the closed panel had open, not the one the search reaches",
    );
    assert.equal(await again.valueOf(await fileBox(again)), FILE_B, "the box shows the path that was remembered");

    // Clearing the box and pressing Open is how a person gets the plugin's own search back,
    // and the remembered path goes with it.
    await openFile(again, "");
    kept = { ...again.persisted.plugin };
    assert.ok(
      !Object.values(kept).includes(FILE_B),
      `an Open with an empty box forgets the path; the panel kept ${JSON.stringify(kept)}`,
    );
  } finally {
    await again.unmount();
  }

  const cleared = await openPanel(editorRequests(files).requests, { plugin: kept });
  try {
    assert.equal(
      await valueOf(cleared, "team", "Name"),
      TEAM_A.name,
      "a panel that opens after the path was forgotten asks the search again",
    );
  } finally {
    await cleared.unmount();
  }
});

test("a member added to the draft stays across a refresh of the same bytes and is dropped, and said, with other bytes", async () => {
  const files = filesAsMounted();
  const { requests } = editorRequests(files);
  const view = await openPanel(requests);
  try {
    await refresh(view);
    const atRest = new Set(drawn(view));
    assert.equal(panel.addMember(), 2, "the new member comes after the file's two");
    await view.settled();
    await showTab(view, "members");
    // The member a person just asked for is the one on screen, because it is the one with nothing
    // filled in: the picker offers it and its fields are the editor's.
    assert.deepEqual(
      memberChoices(view).map((option) => option.label),
      ["Verifier", "Builder (off)", "New member"],
      "the picker offers the new member beside the file's two",
    );
    assert.equal(await valueOf(view, "New member", "Name"), "New member", "the new member is edited like any other");
    await refresh(view);
    assert.equal(await valueOf(view, "New member", "Name"), "New member", "a refresh that answers the same hash keeps it");
    files.set(FILE_A, { text: TEXT_REWRITTEN, hash: HASH_B });
    await refresh(view);
    assert.deepEqual(
      memberChoices(view).map((option) => option.label),
      ["Verifier", "Builder (off)"],
      "the other bytes have two members, and the added one is gone",
    );
    assert.ok(editLinesSince(view, atRest).length > 0, "and the panel says a draft was dropped");
  } finally {
    await view.unmount();
  }
});
