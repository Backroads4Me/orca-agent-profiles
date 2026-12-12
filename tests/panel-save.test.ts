// Putting the team file on disk and installing it from the panel: the draft a person edits, the one
// request that writes it, and what the screen does with the answers. The Install press waits for a
// bot the draft names, and no line about a press outlives the press it spoke about.
//
// Every control edits one draft: the opened document, parsed. What differs from the file is listed
// by label with the value it now holds, and the button that sends it is the panel's one Install
// button. Nothing reads as a change until someone typed it, flipped it, or added or removed a
// member, a value put back is no change, and nothing is written until that button is pressed and
// its confirm answered.
//
// One press of Install asks the worker what would change and writes nothing. The press of Confirm
// that follows sends one `saveDocument`: the file on screen as its aim, the hash the draft was made
// from, and the draft. Keys the form offers no control for, and a value too long for a control, go
// back as they came. Clearing an optional field takes the key out of the document rather than
// leaving it empty, a field the file never had is never added, and `enabled` follows `setField` in
// `src/shared/proposal.ts`, so off writes `false` and on removes the key. A draft with nothing held
// saves nothing at all: the install speaks for the file as it stands.
//
// `saved` and `unchanged` mean the worker wrote and read the file back, so the draft is replaced by
// one of what it found. `refused` is the worker answering and declining, and a request nobody
// answered is neither: either way the draft stays where it was made, nothing is written, and no
// install is asked for. While a save is out there, pressing again sends nothing.
//
// `mount` runs the real panel runtime, so a button the panel does not draw is missing here the way
// it would be missing in the sidebar, and a thrown render lands in `view.errors`. The kit refuses
// to act on a disabled control, so whether a press may be made is read off the element's own props.
import assert from "node:assert/strict";
import { chooseInitialTeam } from "./panel-start.ts";
import { test } from "node:test";
import { mockHost, mount, type MockRequests, type TestElement, type TestPanel } from "orca/testing";
// The harness arms test mode, which this file needs because it loads the worker for its status.
import "../dev/fixtures.ts";
import * as panel from "../src/panel/panel.tsx";
import {
  BIND_COMMAND_REQUEST,
  AGENT_CHOICES_REQUEST,
  type BindCommandAnswer,
  BOT_CHOICES_REQUEST,
  BOT_INSTALL_REQUEST,
  RECHECK_REQUEST,
  SAVE_DOCUMENT_REQUEST,
  STATUS_REQUEST,
  TEAM_DOCUMENT_REQUEST,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  type BotInstallAnswer,
  type BotInstallInput,
  type SaveDocumentInput,
  type SetMemberResult,
  type TargetedRequest,
  type TeamAnswer,
  type TeamDocumentAnswer,
  type TeamList,
  type WorkerStatus,
} from "../src/shared/protocol.ts";
import { CONFIRM_HASH, confirmButton, installButton, installConfirm, pressInstall, pressMark } from "./panel-install.ts";
import * as worker from "../src/worker/main.ts";
import { installedAgentChoices, ownerBots, validTeam } from "./team-fixtures.ts";

const FILE_A = "/project/work/delivery.team.json";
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
/** No `enabled` key: the file is silent about it and the switch shows it on. */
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
/** Off in the file, so its switch starts off and turning it on has to remove the key. */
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
/** Only the keys the shape rules require, so every optional field the form shows is absent. */
const MEMBER_3 = { name: "Runner", whenToUse: "Runs the overnight suite and reports the first failure.", agent: "pi", writes: true };

/** The file the panel is handed, as the file holds it: the owner's own bytes. */
function fileText(
  team: Record<string, unknown>,
  lead: Record<string, unknown>,
  members: readonly Record<string, unknown>[],
): string {
  return `${JSON.stringify(validTeam({ preset: { id: "reference-nine", name: "Reference team" }, team, lead, members }), null, 2)}\n`;
}

const TEXT_A = fileText(TEAM_A, LEAD_A, [MEMBER_1, MEMBER_2, MEMBER_3]);
/** `TEXT_A` with one member's instructions past what a control may carry. */
const TEXT_LONG = fileText(TEAM_A, LEAD_A, [MEMBER_1, { ...MEMBER_2, instructions: TOO_LONG }, MEMBER_3]);
/** `TEXT_A` as it stands after someone else wrote the file. */
const TEXT_REWRITTEN = fileText({ ...TEAM_A, name: "Delivery, rewritten by hand" }, LEAD_A, [MEMBER_1, MEMBER_2, MEMBER_3]);

type FileOnDisk = { text: string; hash: string };

type Doc = Record<string, unknown>;

const isRecord = (value: unknown): value is Doc => typeof value === "object" && value !== null && !Array.isArray(value);
const asRecord = (value: unknown): Doc => (isRecord(value) ? value : {});
const textOf = (holder: Doc, key: string): string => {
  const value = holder[key];
  return typeof value === "string" ? value : "";
};

/** The member the form numbers `number` (from 1), which is the file's own order. */
function memberAt(doc: unknown, number: number): Doc {
  const members = Array.isArray(asRecord(doc)["members"]) ? (asRecord(doc)["members"] as unknown[]) : [];
  return asRecord(members[number - 1]);
}

/** The team answer for the file at `path`, read out of the bytes the worker is answering with. */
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

const statusOf = (answer: TeamAnswer): WorkerStatus => worker.statusFrom(answer, [], []);

/** What the worker answers a save with: a fixed answer, or one decided from the input it got. */
type SaveAnswer = SetMemberResult | ((input: SaveDocumentInput) => SetMemberResult | Promise<SetMemberResult>);

/**
 * The confirm one press of Install gets for this file: the bot's name, the size of the roster that
 * rides along, and the files whose bytes would change. A request that carried a document is a
 * screen holding edits, so the team file the edits belong to is one of them; a request that carried
 * none speaks for the file as the disk holds it, and this bot already holds the rest.
 */
/**
 * The confirm a press of Install gets for this file: the bot the file names, the three members that
 * ride along with it, and the team file itself among the files whose bytes would change while the
 * screen still holds the edits.
 */
function installedTeamConfirm(input: BotInstallInput): BotInstallAnswer {
  return installConfirm({ bot: LEAD_A.bot, listed: ownerBots(), memberCount: 3 })(input);
}

/** What the worker answers a confirm with: a fixed answer, or one decided from the input it got. */
type InstallAnswer = BotInstallAnswer | ((input: BotInstallInput) => BotInstallAnswer);

/**
 * Every request the panel makes, answered, with the team file behind it.
 *
 * `files` is what the worker reads from, so a test moves the file under the panel by writing this
 * map. The document, the team answer and the save's answer all come out of the same bytes, so no
 * two parts of the screen can describe two different files. The save answers what the test says;
 * a test that says nothing is refused, which is how a save nobody meant to allow still shows up as
 * a failed assertion rather than a silent write.
 *
 * The install answers with a confirm, because that is what a press of Install gets: a screen with
 * edits has its own team file among the files whose bytes would change, and a screen with nothing
 * held is told the bot already matches. Every input is recorded, so a test can read what the panel
 * actually asked about.
 */
function panelRequests(
  files: Map<string, FileOnDisk>,
  options: { save?: SaveAnswer; install?: InstallAnswer } = {},
): { requests: MockRequests; saved: SaveDocumentInput[]; installs: BotInstallInput[]; documentReads: string[] } {
  const saved: SaveDocumentInput[] = [];
  const installs: BotInstallInput[] = [];
  const documentReads: string[] = [];
  const pathOf = (input: TargetedRequest | undefined): string => input?.target?.path ?? FILE_A;
  const docAt = (path: string): Doc => JSON.parse(files.get(path)?.text ?? "{}") as Doc;
  const requests: MockRequests = {
    [STATUS_REQUEST]: (input: TargetedRequest | undefined) => statusOf(teamAnswerFor(docAt(pathOf(input)), pathOf(input))),
    [TEAM_LIST_REQUEST]: (input: TargetedRequest | undefined): TeamList => ({
      current: pathOf(input),
      dir: "/project/work",
      files: [...files.keys()],
    }),
    [TEAM_STATUS_REQUEST]: (input: TargetedRequest | undefined) => teamAnswerFor(docAt(pathOf(input)), pathOf(input)),
    [TEAM_DOCUMENT_REQUEST]: (input: TargetedRequest | undefined): TeamDocumentAnswer => {
      const path = pathOf(input);
      documentReads.push(path);
      const file = files.get(path);
      if (file === undefined) return { state: "unavailable", reason: `nothing is filed at ${path}`, team: teamAnswerFor({}, path) };
      return { state: "document", path, text: file.text, hash: file.hash };
    },
    [AGENT_CHOICES_REQUEST]: installedAgentChoices(),
    [BOT_CHOICES_REQUEST]: ownerBots(),
    // The bind line is asked of the same bytes as everything else. A worker with no bot to name
    // answers with its reason and no command at all, which is an answer and not a failure; left
    // unhandled here, the request would join the lines naming a request nobody answered, and every
    // mount in this file would carry an error callout no test here is about.
    [BIND_COMMAND_REQUEST]: (input: TargetedRequest | undefined): BindCommandAnswer => {
      const path = pathOf(input);
      const bot = textOf(asRecord(docAt(path)["lead"]), "bot");
      if (bot.trim() === "") return { state: "refused", reason: `the saved team file names no lead bot, so there is no command for ${path}` };
      return {
        state: "ready",
        path,
        bot,
        serverPath: "/opt/agent-profiles/server.mjs",
        addCommand: `orca-ide bot tools add '/opt/agent-profiles/server.mjs' --name agent-profiles --bot '${bot}'`,
        removeCommand: `orca-ide bot tools remove --name agent-profiles --bot '${bot}'`,
      };
    },
    [SAVE_DOCUMENT_REQUEST]: (input: SaveDocumentInput): SetMemberResult | Promise<SetMemberResult> => {
      saved.push(structuredClone(input));
      const answer: SaveAnswer =
        options.save ?? { status: "refused", reason: "this step saves nothing", team: teamAnswerFor(docAt(pathOf(input)), pathOf(input)) };
      return typeof answer === "function" ? answer(input) : answer;
    },
    [BOT_INSTALL_REQUEST]: (input: BotInstallInput): BotInstallAnswer => {
      installs.push(structuredClone(input));
      const asked: InstallAnswer = options.install ?? installedTeamConfirm(input);
      return typeof asked === "function" ? asked(input) : asked;
    },
    [RECHECK_REQUEST]: (input: TargetedRequest | undefined) => statusOf(teamAnswerFor(docAt(pathOf(input)), pathOf(input))),
  };
  return { requests, saved, installs, documentReads };
}

function filesAsMounted(text: string = TEXT_A): Map<string, FileOnDisk> {
  return new Map([[FILE_A, { text, hash: HASH_A }]]);
}

/**
 * The panel with the file open. The path is typed and Open pressed because that is how a person
 * aims the panel, and because a save is addressed to that aim: a document request that answered a
 * file nobody opened would let a save write the wrong file.
 */
async function openPanel(requests: MockRequests): Promise<TestPanel> {
  const view = await mount(panel, { host: mockHost({ requests }), persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: FILE_A } } });
  await chooseInitialTeam(view, FILE_A);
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

/** Stand the picker for one field on the option whose label is `option`, as a person does. */
async function choose(view: TestPanel, owner: string, label: string, option: string): Promise<void> {
  const control = await field(view, owner, label);
  const options = (control.props["options"] ?? []) as { value: string; label: string }[];
  const at = options.find((each) => each.label === option);
  if (at === undefined) {
    assert.fail(`the ${label} picker holds no "${option}"; it offers ${options.map((each) => each.label).join(", ")}`);
  }
  await view.select(control, at.value);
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

const CONTROLS = new Set(["Button", "Checkbox", "Input", "NumberInput", "Select", "Slider", "Switch", "Textarea"]);

/**
 * The words the panel draws beside the controls, not the ones a control carries as its own value.
 * A change is listed for a person to read, so it has to be here; a field holding what was typed is
 * not a list of changes.
 */
function lines(view: TestPanel): string[] {
  const strings: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === "string") {
      strings.push(node);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node !== null && typeof node === "object") {
      const record = node as Record<string, unknown>;
      if (typeof record["type"] === "string" && CONTROLS.has(record["type"])) return;
      // `key` is how Orca tells two elements apart; it is never a word a person reads.
      Object.entries(record).forEach(([name, value]) => {
        if (name !== "key") walk(value);
      });
    }
  };
  walk(view.tree());
  return strings;
}

/** The lines the panel added since `atRest` that talk about edits. */
function editLinesSince(view: TestPanel, atRest: ReadonlySet<string>): string[] {
  return drawn(view).filter((line) => !atRest.has(line) && /\bedit/i.test(line));
}



/** The heading the header puts over the changes it is holding: the panel's own claim about the draft. */
function holdsChanges(view: TestPanel): boolean {
  return drawn(view).some((line) => line.includes("What Install would write:"));
}

/** The picker's choices, in the order the file holds the roster, each named by the member it stands for. */
async function rosterRows(view: TestPanel): Promise<string[]> {
  assert.equal(await showTab(view, "members"), true, "a team's Members tab is reachable");
  return memberChoices(view).map((option) => option.label);
}


/** Wait until `ready()` says so, and say what never arrived when it does not. */
async function until(ready: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
}

test("an edit is listed by label with the value it holds, and Install stands ready whatever the draft holds", async () => {
  const { requests } = panelRequests(filesAsMounted());
  const view = await openPanel(requests);
  const edits: readonly (readonly [listedAs: string, owner: string, label: string, value: string])[] = [
    ["Team name", "team", "Name", "Delivery, renamed"],
    ["Lead bot", "lead", "Bot", "9f2c4d81-7ab6-4c03-9d15-2e6b0a4f7c13"],
  ];
  try {
    assert.deepEqual(view.errors, [], "the panel drew the file without throwing");
    for (const [label, , , value] of edits) {
      const listed = lines(view);
      assert.ok(!listed.some((line) => line.includes(label)), `nothing names "${label}" as a change before anyone edits it`);
      assert.ok(!listed.some((line) => line.includes(value)), `and nothing shows "${value}" outside its own control`);
    }
    assert.equal(holdsChanges(view), false, "with nothing held, the header lists no change");
    const resting = installButton(view);
    assert.ok(resting !== null && resting.disabled !== true, "and Install can still be pressed: a file as it stands is installable");
    for (const [, owner, label, value] of edits) {
      const control = await field(view, owner, label);
      // A picker is set by choosing its option; a box, by typing. The table says which field,
      // not which control, because the screen has already decided that.
      if (control.type === "Select") await view.select(control, value);
      else await view.type(control, value, { replace: true });
    }
    const listed = lines(view);
    for (const [label, , , value] of edits) {
      assert.ok(listed.some((line) => line.includes(label)), `the change to "${label}" is listed under its label; the screen says ${listed.join(" | ")}`);
      assert.ok(listed.some((line) => line.includes(value)), `and it is listed with the new value "${value}"`);
    }
    assert.equal(await valueOf(view, "team", "Name"), "Delivery, renamed", "the field itself holds what was typed");
    assert.equal(holdsChanges(view), true, "with edits held, the header lists them as what Install would write");
    const pressed = installButton(view);
    assert.ok(pressed !== null && pressed.disabled === false, "and Install can be pressed to take them");
  } finally {
    await view.unmount();
  }
});

test("one press sends one saveDocument for the file on screen, against the hash the edits were read from", async () => {
  const files = filesAsMounted();
  const { requests, saved } = panelRequests(files, {
    save: (input) => ({ status: "saved", team: teamAnswerFor(input.doc, FILE_A) }),
  });
  const view = await openPanel(requests);
  try {
    await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
    // Someone else writes the file while the edits are held, and nobody refreshes the screen. The
    // save is an answer about the bytes the person read, so it carries that hash and nothing else.
    files.set(FILE_A, { text: TEXT_REWRITTEN, hash: HASH_B });
    await pressInstall(view);
    assert.equal(saved.length, 1, "one save request reached the worker");
    const input = saved[0];
    assert.ok(input !== undefined, "and it is there to read");
    assert.deepEqual(input.target, { path: FILE_A }, "the save is addressed to the file on screen");
    assert.equal(input.baseHash, HASH_A, "and carries the hash the edits were made against, not one taken at the press");
  } finally {
    await view.unmount();
  }
});

test("the Install press asks about the edits on screen, and Confirm saves those before installing", async () => {
  // The one button, asked twice: the first press is a question about what the screen holds, the
  // second is the write. The document the confirm is built from is the one that ends up saved, so
  // the bytes the person was shown are the bytes the bot is given.
  const { requests, saved, installs } = panelRequests(filesAsMounted(), {
    save: (input) => ({ status: "saved", team: teamAnswerFor(input.doc, FILE_A) }),
  });
  const view = await openPanel(requests);
  try {
    await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
    const pressed = pressMark(installs);
    await view.press({ type: "Button", text: /^Install/ });
    await view.settled();
    assert.deepEqual(
      installs.slice(pressed).map((input) => (input as { action?: string }).action),
      ["confirm"],
      "the press asked one confirm, and nothing else",
    );
    const asked = installs[pressed] as { action?: string; doc?: Record<string, unknown>; baseHash?: string; target?: { path?: string } };
    assert.equal((asked.doc?.["team"] as Record<string, unknown>)?.["name"], "Delivery, renamed", "the confirm speaks for the edit on screen, not for the file as it stands");
    assert.equal(asked.baseHash, HASH_A, "it says which bytes the draft was read from");
    assert.deepEqual(asked.target, { path: FILE_A }, "and it speaks for the file on screen");
    assert.equal(saved.length, 0, "and it saved nothing on its own");

    await view.press({ type: "Button", text: "Confirm" });
    await view.settled();
    assert.equal(saved.length, 1, "Confirm saved the draft");
    assert.deepEqual(saved[0]?.doc, asked.doc, "the very document the confirm was built from");
    assert.deepEqual(
      installs.slice(pressed).map((input) => (input as { action?: string }).action),
      ["confirm", "install"],
      "and the install was asked after the save, never before it",
    );
    assert.deepEqual(
      installs[pressed + 1],
      { action: "install", confirmHash: CONFIRM_HASH, target: { path: FILE_A } },
      "the install carries the digest that confirm handed back",
    );
  } finally {
    await view.unmount();
  }
});

test("a save the worker refuses installs nothing and says why the press stopped", async () => {
  // The confirm was answered, so the person has pressed Confirm. The save is the half of the press
  // that can still say no, and when it does nothing may reach the bot: the install is never asked
  // for, and the reason the worker gave is what the screen shows where the press happened.
  const reason = "the file changed after this screen read it, so nothing was written";
  const { requests, saved, installs } = panelRequests(filesAsMounted(), {
    save: () => ({ status: "refused", reason, team: teamAnswerFor(JSON.parse(TEXT_A) as Doc, FILE_A) }),
  });
  const view = await openPanel(requests);
  try {
    await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
    const pressed = pressMark(installs);
    await pressInstall(view);
    assert.equal(saved.length, 1, "the Confirm press sent the save");
    assert.deepEqual(
      installs.slice(pressed).map((input) => (input as { action?: string }).action),
      ["confirm"],
      "the refusal stopped the flow: the install was never asked for",
    );
    assert.ok(drawn(view).some((line) => line.includes(reason)), "the screen carries the worker's own reason for the refusal");
  } finally {
    await view.unmount();
  }
});

test("Cancel on the confirm sends no save and no install, and the edits stay on the screen", async () => {
  // The confirm is a question, and Cancel is the answer that asks for nothing: no save leaves
  // for the worker, no install is asked for, the team file keeps the bytes the draft was read
  // from, and the edits the person made stay put, listed in the header and held in their field.
  const files = filesAsMounted();
  const { requests, saved, installs } = panelRequests(files, {
    save: (input) => {
      // A save that lands rewrites the file, so the bytes staying put below is a claim the
      // harness could have changed and not a default nobody bothered to write.
      files.set(FILE_A, { text: `${JSON.stringify(input.doc, null, 2)}\n`, hash: HASH_B });
      return { status: "saved", team: teamAnswerFor(input.doc, FILE_A) };
    },
  });
  const view = await openPanel(requests);
  try {
    await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
    const pressed = pressMark(installs);
    await view.press({ type: "Button", text: /^Install/ });
    await view.settled();
    assert.ok(confirmButton(view) !== null, "pressing Install drew the confirm a person answers");
    assert.ok(view.find({ type: "Button", text: "Cancel" }) !== null, "and the confirm offers the way out this press takes");
    await view.press({ type: "Button", text: "Cancel" });
    await view.settled();
    assert.equal(confirmButton(view), null, "Cancel takes the confirm down");
    assert.deepEqual(installs.slice(pressed).map((input) => input.action), ["confirm"], "the screen asked its one confirm and never asked for an install");
    assert.equal(saved.length, 0, "and it sent no save on the way out");
    assert.deepEqual(files.get(FILE_A), { text: TEXT_A, hash: HASH_A }, "the team file still holds the bytes the draft was made from");
    assert.equal(holdsChanges(view), true, "the header still lists what Install would write");
    assert.equal(await valueOf(view, "team", "Name"), "Delivery, renamed", "and the Name box still holds what was typed");
  } finally {
    await view.unmount();
  }
});

test("a save that lands before an install the host left incomplete says the file was saved and the install stopped", async () => {
  // `partial` is the worker's own way of saying half the press happened: the bot files landed,
  // the MCP tool did not register. The screen puts the save's words in front of the worker's
  // reason on one line, so a person reads both halves at once: the team is on disk, the install
  // is not finished, and the card that says so is the incomplete one rather than a refusal.
  const reason = "the files were written, but the MCP tool could not be registered: the bot refused the tool registration";
  const { requests, installs } = panelRequests(filesAsMounted(), {
    save: (input) => ({ status: "saved", team: teamAnswerFor(input.doc, FILE_A) }),
    install: (input) =>
      input.action === "install"
        ? { state: "partial", reason, files: [{ path: "/fake/.orca/bots/lead-bot/SOUL.md", wrote: true }] }
        : installedTeamConfirm(input),
  });
  const view = await openPanel(requests);
  try {
    await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
    const pressed = pressMark(installs);
    await pressInstall(view);
    assert.deepEqual(
      installs.slice(pressed).map((input) => input.action),
      ["confirm", "install"],
      "the save landed, so the install was asked for",
    );
    const lines = drawn(view);
    assert.ok(
      lines.some((line) => line.includes(`The team file was saved; the install failed: ${reason}`)),
      `the screen says the team file was saved and carries the worker's reason for the unfinished install; it says ${lines.join(" | ")}`,
    );
    assert.ok(
      lines.some((line) => line.includes("Install incomplete")),
      `the card standing on the screen is the incomplete one, not a refusal; it says ${lines.join(" | ")}`,
    );
  } finally {
    await view.unmount();
  }
});

test("a save that lands before a failed install says which half of the press happened", async () => {
  // The save is the half that goes first, and the install can still fail after it wrote. Two answers
  // arrived, so the screen says which half landed rather than leaving a person to guess whether the
  // file they edited was written: the worker's own reason arrives behind that half's own words.
  const reason = "the bot folder refused the write";
  for (const [status, said] of [
    ["saved", "The team file was saved; the install failed: "],
    ["unchanged", "The team file already held these bytes; the install failed: "],
  ] as const) {
    const { requests, installs } = panelRequests(filesAsMounted(), {
      save: (input) => ({ status, team: teamAnswerFor(input.doc, FILE_A) }),
      install: (input) => (input.action === "install" ? { state: "refused", reason } : installedTeamConfirm(input)),
    });
    const view = await openPanel(requests);
    try {
      await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
      const pressed = pressMark(installs);
      await pressInstall(view);
      assert.deepEqual(
        installs.slice(pressed).map((input) => (input as { action?: string }).action),
        ["confirm", "install"],
        `a ${status} save is an answer that worked, so the install was asked for`,
      );
      assert.ok(
        drawn(view).some((line) => line.includes(`${said}${reason}`)),
        `the screen says the save answered "${status}" and names why the install stopped; it says ${drawn(view).join(" | ")}`,
      );
    } finally {
      await view.unmount();
    }
  }
});

test("the document sent is the file's own text with only the edited fields changed", async () => {
  const { requests, saved } = panelRequests(filesAsMounted(), {
    save: (input) => ({ status: "saved", team: teamAnswerFor(input.doc, FILE_A) }),
  });
  const view = await openPanel(requests);
  try {
    await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
    await view.type(await field(view, "Verifier", "Role prompt"), "Quote the file and the line.", { replace: true });
    await pressInstall(view);
    const expected = JSON.parse(TEXT_A) as Doc;
    asRecord(expected["team"])["name"] = "Delivery, renamed";
    memberAt(expected, 1)["instructions"] = "Quote the file and the line.";
    assert.deepEqual(saved[0]?.doc, expected, "the file's parsed text, with the two edited fields changed and nothing else");
  } finally {
    await view.unmount();
  }
});

test("a value too long for a control goes back whole", async () => {
  const { requests, saved } = panelRequests(filesAsMounted(TEXT_LONG), {
    save: (input) => ({ status: "saved", team: teamAnswerFor(input.doc, FILE_A) }),
  });
  const view = await openPanel(requests);
  try {
    assert.equal((await field(view, "Builder", "Role prompt")).disabled, true, "the field nobody may edit is shown cut short");
    await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
    await pressInstall(view);
    assert.equal(memberAt(saved[0]?.doc, 2)["instructions"], TOO_LONG, "the value the panel could not show is sent as the file holds it");
  } finally {
    await view.unmount();
  }
});

test("clearing an optional field takes the key out, and one the file never had is never added", async () => {
  const { requests, saved } = panelRequests(filesAsMounted(), {
    save: (input) => ({ status: "saved", team: teamAnswerFor(input.doc, FILE_A) }),
  });
  const view = await openPanel(requests);
  try {
    await view.type(await field(view, "team", "Description"), "", { replace: true });
    await choose(view, "Verifier", "Effort", "Agent default");
    await choose(view, "Runner", "Model", "local-model-two");
    await choose(view, "Runner", "Model", "Agent default");
    await pressInstall(view);
    const doc = saved[0]?.doc;
    assert.ok(doc !== undefined, "the save carries a document");
    assert.equal("description" in asRecord(asRecord(doc)["team"]), false, "a description the file held is cleared away, not left empty");
    assert.equal("effort" in memberAt(doc, 1), false, "an effort the file held is cleared away too");
    assert.equal("model" in memberAt(doc, 3), false, "a model typed and then cleared again leaves no key behind");
    for (const key of ["notFor", "model", "effort", "instructions"]) {
      assert.equal(key in memberAt(doc, 3), false, `the form shows nothing in "Member 3 ${key}", so the file keeps not carrying it`);
    }
  } finally {
    await view.unmount();
  }
});

test("the enabled switch follows the file's own rule: off writes false, on removes the key", async () => {
  const { requests, saved } = panelRequests(filesAsMounted(), {
    save: (input) => ({ status: "saved", team: teamAnswerFor(input.doc, FILE_A) }),
  });
  const view = await openPanel(requests);
  try {
    assert.equal(await valueOf(view, "Verifier", "Enabled"), true, "a member the file says nothing about starts on");
    assert.equal(await valueOf(view, "Builder", "Enabled"), false, "and one the file turned off starts off");
    await view.toggle(await field(view, "Verifier", "Enabled"));
    await view.toggle(await field(view, "Builder", "Enabled"));
    await pressInstall(view);
    const doc = saved[0]?.doc;
    assert.ok(doc !== undefined, "the save carries a document");
    assert.equal(memberAt(doc, 1)["enabled"], false, "turning a member off writes false");
    assert.equal("enabled" in memberAt(doc, 2), false, "turning one on removes the key, which is `setField`'s rule for `enabled`");
  } finally {
    await view.unmount();
  }
});


for (const status of ["saved", "unchanged"] as const) {
  test(`a save the worker answers "${status}" replaces the draft with the file it read back`, async () => {
    const files = filesAsMounted();
    const { requests, saved, documentReads } = panelRequests(files, {
      // The worker put these bytes through the one write path and read the file from disk, so the
      // answer is what the file holds now. `unchanged` is the case where the file already held them.
      save: (input) => {
        const text = status === "saved" ? `${JSON.stringify(input.doc, null, 2)}\n` : TEXT_A;
        if (status === "saved") files.set(FILE_A, { text, hash: HASH_B });
        return { status, team: teamAnswerFor(JSON.parse(text) as Doc, FILE_A) };
      },
    });
    const view = await openPanel(requests);
    try {
      const atRest = new Set(lines(view));
      const typed = "Delivery, renamed";
      await view.type(await field(view, "team", "Name"), typed, { replace: true });
      assert.equal(panel.lastSave(), null, "nothing has been saved yet");
      const readsBefore = documentReads.length;
      await pressInstall(view);
      assert.equal(saved.length, 1, "one save went out");
      await until(() => documentReads.length > readsBefore, "the panel to read the file back after the answer");
      await view.settled();
      assert.equal(await valueOf(view, "team", "Name"), status === "saved" ? typed : TEAM_A.name, "the field holds the value the file carries now");
      assert.ok(
        !lines(view).some((line) => line.includes("Team name")),
        `the saved change is no longer listed; the screen says ${lines(view).join(" | ")}`,
      );
      assert.deepEqual(editLinesSince(view, atRest), [], "and nothing is said about edits nobody holds any more");
      assert.equal(panel.lastSave(), status, "the panel keeps the answer for the callout that reports the write");
      await view.type(await field(view, "team", "Name"), "Typed after the save", { replace: true });
      assert.equal(panel.lastSave(), null, "and the next edit clears it");
    } finally {
      await view.unmount();
    }
  });
}

test("a refusal keeps every edit and says the worker's own reason", async () => {
  const reason = "the file changed since you read it, so nothing was written";
  const { requests, saved } = panelRequests(filesAsMounted(), {
    save: () => ({ status: "refused", reason, team: teamAnswerFor(JSON.parse(TEXT_A) as Doc, FILE_A) }),
  });
  const view = await openPanel(requests);
  try {
    await view.type(await field(view, "lead", "Role prompt"), "Add a line about the release.", { replace: true });
    await view.toggle(await field(view, "Builder", "Enabled"));
    await pressInstall(view);
    assert.equal(saved.length, 1, "the press reached the worker once");
    assert.ok(drawn(view).includes(reason), `the worker's reason is what a person reads; the screen says ${drawn(view).join(" | ")}`);
    assert.equal(await valueOf(view, "lead", "Role prompt"), "Add a line about the release.", "the typed edit stays where it was typed");
    assert.equal(await valueOf(view, "Builder", "Enabled"), true, "and the flipped switch stays flipped");
    const listed = lines(view);
    assert.ok(listed.some((line) => line.includes("Lead role prompt")), "both are still listed as changes; the screen says " + listed.join(" | "));
    assert.ok(listed.some((line) => line.includes("Builder enabled")), "including the switch");
  } finally {
    await view.unmount();
  }
});

test("Discard changes puts every field back to the file and writes nothing, even after a refusal", async () => {
  const reason = "the worker would not write this";
  const { requests, saved } = panelRequests(filesAsMounted(), {
    save: () => ({ status: "refused", reason, team: teamAnswerFor(JSON.parse(TEXT_A) as Doc, FILE_A) }),
  });
  const view = await openPanel(requests);
  const discard = (): TestElement | null => view.find({ type: "Button", text: "Discard changes" });
  try {
    assert.equal(discard()?.disabled, true, "with nothing held there is nothing to discard");
    await view.type(await field(view, "lead", "Role prompt"), "Add a line about the release.", { replace: true });
    await view.toggle(await field(view, "Builder", "Enabled"));
    await pressInstall(view);
    assert.ok(drawn(view).includes(reason), "the refusal is on screen before the discard");
    assert.equal(discard()?.disabled, false, "with edits held, Discard changes can be pressed");
    await view.press({ type: "Button", text: "Discard changes" });
    assert.equal(await valueOf(view, "lead", "Role prompt"), LEAD_A.instructions, "the typed box holds the file's text again");
    assert.equal(await valueOf(view, "Builder", "Enabled"), false, "and the switch is back where the file has it");
    assert.equal(holdsChanges(view), false, "nothing is left for the press to save");
    assert.ok(!drawn(view).includes(reason), "the refusal of the discarded change goes with it");
    assert.equal(saved.length, 1, "the discard itself sent nothing");
  } finally {
    await view.unmount();
  }
});

test("a second press while a save is in flight sends nothing more", async () => {
  let release: ((value: SetMemberResult) => void) | undefined;
  const inFlight = new Promise<SetMemberResult>((resolve) => {
    release = resolve;
  });
  const { requests, saved } = panelRequests(filesAsMounted(), { save: () => inFlight });
  const view = await openPanel(requests);
  try {
    await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
    // The press stays outstanding while the worker has not answered, as it does on a slow write.
    await view.press({ type: "Button", text: /^Install/ });
    await view.settled();
    const first = view.press({ type: "Button", text: "Confirm" }).then(() => undefined, () => undefined);
    await until(() => saved.length === 1, "the first save to reach the worker");
    const second = await Promise.race([
      view.press({ type: "Button", text: "Confirm" }).then(() => "sent" as const, () => "refused by the screen" as const),
      new Promise<string>((resolve) => setTimeout(() => resolve("still waiting"), 250)),
    ]);
    assert.equal(saved.length, 1, `pressing Confirm again while a save is in flight sends nothing more; the second press ${second}`);
    release?.({ status: "saved", team: teamAnswerFor(JSON.parse(TEXT_A) as Doc, FILE_A) });
    await first;
  } finally {
    release?.({ status: "saved", team: teamAnswerFor(JSON.parse(TEXT_A) as Doc, FILE_A) });
    await view.unmount();
  }
});

test("a save refused as stale keeps the draft and writes nothing", async () => {
  const files = filesAsMounted();
  const { requests, saved } = panelRequests(files, {
    // The worker compares the hash the draft carries with the file standing now.
    save: (input) => ({
      status: "refused",
      reason: input.baseHash === files.get(FILE_A)?.hash ? "not stale" : "the file changed since you read it, so nothing was written",
      team: teamAnswerFor(JSON.parse(files.get(FILE_A)?.text ?? "{}") as Doc, FILE_A),
    }),
  });
  const view = await openPanel(requests);
  try {
    await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
    files.set(FILE_A, { text: TEXT_REWRITTEN, hash: HASH_B });
    await pressInstall(view);
    assert.equal(saved.length, 1, "the press reached the worker");
    assert.equal(files.get(FILE_A)?.text, TEXT_REWRITTEN, "the other writer's bytes stand");
    assert.equal(await valueOf(view, "team", "Name"), "Delivery, renamed", "the draft is still on screen");
    assert.ok(lines(view).some((line) => line.includes("Team name")), "and still listed as a change");
    assert.equal(panel.lastSave(), null, "a refused save leaves no saved answer");
    assert.equal(holdsChanges(view), true, "Save can be pressed again");
  } finally {
    await view.unmount();
  }
});

test("a save nobody answers keeps the draft", async () => {
  const { requests, saved } = panelRequests(filesAsMounted(), {
    save: () => {
      throw new Error("the worker went away");
    },
  });
  const view = await openPanel(requests);
  try {
    await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
    await pressInstall(view);
    assert.equal(saved.length, 1, "the press reached the worker");
    assert.equal(await valueOf(view, "team", "Name"), "Delivery, renamed", "the draft is still on screen");
    assert.equal(panel.lastSave(), null, "and nothing was saved");
    assert.equal(holdsChanges(view), true, "Save can be pressed again");
  } finally {
    await view.unmount();
  }
});

test("a value typed and then put back is no change", async () => {
  const { requests, saved } = panelRequests(filesAsMounted());
  const view = await openPanel(requests);
  try {
    await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
    assert.equal(holdsChanges(view), true, "a typed value is a change");
    await view.type(await field(view, "team", "Name"), TEAM_A.name, { replace: true });
    assert.equal(holdsChanges(view), false, "the same value put back is none");
    assert.deepEqual(saved, [], "and nothing was sent");
  } finally {
    await view.unmount();
  }
});

test("opening another file takes the draft with it, and Save has nothing to send", async () => {
  const files = filesAsMounted();
  files.set("/project/work/other.team.json", { text: TEXT_REWRITTEN, hash: HASH_B });
  const { requests, saved } = panelRequests(files);
  const view = await openPanel(requests);
  try {
    await view.type(await field(view, "Verifier", "Name"), "Renamed by hand", { replace: true });
    await openFile(view, "/project/work/other.team.json");
    assert.equal(await valueOf(view, "team", "Name"), "Delivery, rewritten by hand", "the other file's own text fills the fields");
    assert.equal(await valueOf(view, "Verifier", "Name"), MEMBER_1.name, "and none of the draft is in them");
    assert.equal(holdsChanges(view), false, "so Save has no change to send");
    assert.deepEqual(saved, [], "and nothing was sent");
  } finally {
    await view.unmount();
  }
});

test("a member added, edited and removed is saved without moving any other member's values", async () => {
  const { requests, saved } = panelRequests(filesAsMounted(), {
    save: (input) => ({ status: "saved", team: teamAnswerFor(input.doc, FILE_A) }),
  });
  const view = await openPanel(requests);
  try {
    // Removing the first member renumbers the rest, and each keeps its own values.
    assert.equal(panel.removeMember(0), true, "a member can be removed while others remain");
    await view.settled();
    assert.deepEqual(
      await rosterRows(view),
      ["Builder (off)", "Runner"],
      "the two members left are the file's own, in the file's order, with the removed one out of the list",
    );
    assert.equal(await valueOf(view, "Builder", "Name"), MEMBER_2.name, "the member that moved up kept its own name");
    assert.equal(await valueOf(view, "Builder", "Agent"), MEMBER_2.agent, "and brought its own agent");
    assert.equal(await valueOf(view, "Runner", "Name"), MEMBER_3.name, "and the member behind it kept its own");
    assert.deepEqual(
      lines(view).filter((line) => /removed|added|Member \d/.test(line)),
      ["Verifier: removed"],
      "the only change is the member that left; no field of another member is listed",
    );
    const added = panel.addMember();
    await view.settled();
    assert.equal(added, 2, "the new member comes last");
    assert.deepEqual(await rosterRows(view), ["Builder (off)", "Runner", "New member"], "the new member is on the list, at the end");
    assert.equal(await valueOf(view, "New member", "Name"), "New member", "it starts with the name the panel gives it");
    assert.equal(await valueOf(view, "New member", "Can write files"), false, "and can not write");
    await view.type(await field(view, "New member", "Name"), "Reviewer", { replace: true });
    await view.type(await field(view, "Reviewer", "When to use"), "Reads the diff and reports what it finds.", { replace: true });
    await choose(view, "Reviewer", "Agent", "pi");
    assert.ok(lines(view).some((line) => line.includes("Reviewer: added")), "the new member is listed as added");
    await pressInstall(view);
    assert.equal(saved.length, 1, "one save went out");
    const doc = saved[0]?.doc;
    const members = asRecord(doc)["members"] as unknown[];
    assert.deepEqual(members, [MEMBER_2, MEMBER_3, { name: "Reviewer", whenToUse: "Reads the diff and reports what it finds.", agent: "pi", writes: false }]);
    assert.equal(panel.lastSave(), "saved", "the answer is kept");
  } finally {
    await view.unmount();
  }
});

test("the last member cannot be removed, and a member that is not there is not removed", async () => {
  const { requests, saved } = panelRequests(filesAsMounted(fileText(TEAM_A, LEAD_A, [MEMBER_3])));
  const view = await openPanel(requests);
  try {
    assert.equal(panel.removeMember(0), false, "the schema needs one member, so the last stays");
    assert.equal(panel.removeMember(5), false, "a place past the list removes nothing");
    assert.equal(panel.removeMember(-1), false, "and neither does one before it");
    await view.settled();
    assert.equal(await valueOf(view, "Runner", "Name"), MEMBER_3.name, "the member is still drawn");
    assert.equal(holdsChanges(view), false, "and nothing changed");
    assert.equal(panel.addMember(), 1, "one more can be added");
    assert.equal(panel.removeMember(1), true, "and then removed again");
    await view.settled();
    assert.equal(holdsChanges(view), false, "a member added and removed again leaves no change");
    assert.deepEqual(saved, [], "nothing was sent");
  } finally {
    await view.unmount();
  }
});

test("a team fallback is added, given its members, run and when, and saved; one removed is gone", async () => {
  const { requests, saved } = panelRequests(filesAsMounted(), {
    save: (input) => ({ status: "saved", team: teamAnswerFor(input.doc, FILE_A) }),
  });
  const view = await openPanel(requests);
  try {
    assert.equal(await showTab(view, "team"), true, "a team's Team tab is reachable");
    assert.deepEqual(view.findAll({ type: "Checkbox" }), [], "a file with no team fallbacks draws none");
    await view.press({ type: "Button", text: "Add fallback" });
    assert.deepEqual(
      view.findAll({ type: "Checkbox" }).map((box) => [box.label, view.valueOf(box)]),
      [["Verifier", false], ["Builder", false], ["Runner", false]],
      "the new fallback offers every member, none ticked",
    );
    assert.ok(lines(view).includes("Fallback 1: added"), "the new fallback is listed as a change");
    await view.press({ type: "Button", text: "Add fallback" });
    assert.equal(view.findAll({ type: "Checkbox" }).length, 6, "a second fallback offers the members again");
    await view.press(view.findAll({ type: "Button", text: "Remove" })[1]!);
    assert.equal(view.findAll({ type: "Checkbox" }).length, 3, "Remove takes the second one off the screen");
    assert.equal(panel.removeFallback(1), false, "and out of the draft, so it cannot be removed twice");
    await view.toggle({ type: "Checkbox", label: "Verifier" });
    await view.toggle({ type: "Checkbox", label: "Runner" });
    const agents = view.findAll({ type: "Select", label: "Agent" });
    assert.equal(agents.length, 1, "the fallback's Agent picker is the only one on the Team tab: the lead has no agent to pick");
    await view.select(agents[0]!, "antigravity");
    const models = view.findAll({ type: "Select", label: "Model" });
    assert.equal(models.length, 1, "the fallback's Model picker is the only one on the Team tab");
    const hosted = ((models[0]?.props["options"] ?? []) as { value: string; label: string }[]).find((each) => each.label === "hosted-model");
    assert.ok(hosted, "the fallback's Model picker follows its own agent");
    await view.select(models[0]!, hosted.value);
    const whens = view.findAll({ type: "Textarea", label: "When" });
    await view.type(whens[whens.length - 1]!, "when the local model is down", { replace: true });
    await pressInstall(view);
    assert.equal(saved.length, 1, "one save went out");
    assert.deepEqual(asRecord(saved[0]?.doc)["fallbacks"], [
      { for: ["Verifier", "Runner"], agent: "antigravity", when: "when the local model is down", model: "hosted-model" },
    ]);

  } finally {
    await view.unmount();
  }
});

test("a team fallback naming no member offers that name ticked, and unticking it is listed as a change", async () => {
  const doc = JSON.parse(TEXT_A) as Doc;
  doc["fallbacks"] = [{ for: ["verifier", "Ghost"], agent: "antigravity", when: "when the local model is down" }];
  const { requests } = panelRequests(filesAsMounted(`${JSON.stringify(doc, null, 2)}\n`));
  const view = await openPanel(requests);
  try {
    assert.equal(await showTab(view, "team"), true, "a team's Team tab is reachable");
    assert.deepEqual(
      view.findAll({ type: "Checkbox" }).map((box) => [box.label, view.valueOf(box)]),
      [["Verifier", true], ["Builder", false], ["Runner", false], ["Ghost (no such member)", true]],
      "a name is matched to its member ignoring case, and a name no member carries stays offered",
    );
    await view.toggle({ type: "Checkbox", label: "Ghost (no such member)" });
    assert.ok(lines(view).includes("Fallback 1 for: verifier"), "the list of changes names what the fallback now covers");
    assert.equal(view.findAll({ type: "Checkbox" }).length, 3, "the unticked name is gone, because no member carries it");
  } finally {
    await view.unmount();
  }
});

// ---------------------------------------------------------------------------
// Install waits for a bot, and no error outlives the press it spoke about.
//
// A team made from a shipped preset names no bot, so the one write control has no folder to
// write into: it stands disabled, the line beside it says what is missing, and the screen asks
// the worker for nothing and complains about nothing. The moment the Bot picker holds a choice
// the press is ready, saved or not, because the install is asked about the bytes on screen.
//
// Every line the panel draws about one press - a save the worker refused, an install that did
// not happen, a request nobody answered - is taken down by the next edit, by Discard, by Reload
// and by opening another team. A fact the check still holds against the file is not one of
// those lines, and it stays where the check lists it.
// ---------------------------------------------------------------------------

/** A team as a shipped preset hands it over: the lead names no bot, so nothing is chosen to install into. */
const LEAD_NO_BOT = { name: "Coordinator", agent: "pi", instructions: "Dispatch one member at a time and wait for it." };
const TEXT_NO_BOT = fileText(TEAM_A, LEAD_NO_BOT, [MEMBER_1, MEMBER_2, MEMBER_3]);
/** The callouts that report something going wrong, which is what a screen with nothing to do may not draw. */
function errorCallouts(view: TestPanel): TestElement[] {
  return view.findAll({ type: "Callout" }).filter((callout) => callout.props["tone"] === "danger");
}
/** The screen says nothing is broken: nothing threw, no error callout, and no line about a press. */
function screenIsQuiet(view: TestPanel, where: string): void {
  assert.deepEqual(view.errors, [], `${where}: the panel threw nothing`);
  assert.deepEqual(view.refusals, [], `${where}: the panel made no host call that failed`);
  assert.deepEqual(
    errorCallouts(view).map((callout) => String(callout.props["title"] ?? "")),
    [],
    `${where}: no error callout; the screen says ${lines(view).join(" | ")}`,
  );
  const said = lines(view);
  assert.ok(!said.some((line) => line.includes("The worker could not answer")), `${where}: no request stands unanswered`);
  assert.ok(!said.some((line) => line.includes("The worker refused the change")), `${where}: no refusal stands`);
}
/** The lines that name one press the worker refused or could not finish. */
function pressErrorLines(view: TestPanel, reason: string): string[] {
  return drawn(view).filter((line) => line.includes(reason));
}

test("Install waits for the lead bot: disabled with the reason beside it, and a chosen bot readies it", async () => {
  const { requests, installs, saved } = panelRequests(filesAsMounted(TEXT_NO_BOT));
  const view = await openPanel(requests);
  try {
    screenIsQuiet(view, "a preset team with no bot chosen");
    const resting = installButton(view);
    assert.ok(resting !== null, "the panel draws its one Install button");
    assert.equal(resting.disabled, true, "and it cannot be pressed while the lead names no bot");
    assert.ok(
      lines(view).includes("Choose a bot to install"),
      `the line beside the button says what is missing; it drew ${lines(view).join(" | ")}`,
    );
    assert.deepEqual(installs, [], "and the screen asked the worker for no install");
    await choose(view, "lead", "Bot", "Lead bot");
    const ready = installButton(view);
    assert.ok(ready !== null && ready.disabled === false, "the bot chosen in the picker readies the press before any save");
    assert.ok(!lines(view).includes("Choose a bot to install"), "and the line beside it goes with the reason");
    assert.deepEqual(view.errors, [], "and choosing a bot threw nothing");
    assert.deepEqual(saved, [], "choosing a bot wrote nothing of its own");
  } finally {
    await view.unmount();
  }
});

test("a team with no bot chosen opens, edits, discards and reloads with nothing failed and nothing thrown", async () => {
  const { requests, installs } = panelRequests(filesAsMounted(TEXT_NO_BOT));
  const view = await openPanel(requests);
  try {
    screenIsQuiet(view, "opened");
    await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
    screenIsQuiet(view, "after an edit");
    await view.press({ type: "Button", text: "Discard changes" });
    await view.settled();
    screenIsQuiet(view, "after a Discard");
    await view.press({ type: "Button", text: "Reload" });
    await view.settled();
    screenIsQuiet(view, "after a Reload");
    assert.deepEqual(installs, [], "the screen never asked the worker to install a team with no bot");
    const resting = installButton(view);
    assert.ok(resting !== null && resting.disabled === true, "and Install still waits for a bot through all of it");
  } finally {
    await view.unmount();
  }
});

test("the next edit clears the save the worker refused, and it does not come back", async () => {
  const reason = "the file changed after this screen read it, so nothing was written";
  const { requests } = panelRequests(filesAsMounted(), {
    save: () => ({ status: "refused", reason, team: teamAnswerFor(JSON.parse(TEXT_A) as Doc, FILE_A) }),
  });
  const view = await openPanel(requests);
  try {
    await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
    await pressInstall(view);
    assert.ok(pressErrorLines(view, reason).length > 0, "the refusal of the save stands on the screen");
    await view.type(await field(view, "team", "Description"), "The team that ships the change.", { replace: true });
    await view.settled();
    assert.deepEqual(pressErrorLines(view, reason), [], "the next edit takes the refusal down");
    await view.rerender();
    await view.settled();
    assert.deepEqual(pressErrorLines(view, reason), [], "and it does not come back by itself");
  } finally {
    await view.unmount();
  }
});

test("Discard changes clears the save the worker refused along with the edits", async () => {
  const reason = "the file changed after this screen read it, so nothing was written";
  const { requests, installs } = panelRequests(filesAsMounted(), {
    save: () => ({ status: "refused", reason, team: teamAnswerFor(JSON.parse(TEXT_A) as Doc, FILE_A) }),
  });
  const view = await openPanel(requests);
  try {
    await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
    const pressed = pressMark(installs);
    await pressInstall(view);
    assert.ok(pressErrorLines(view, reason).length > 0, "the refusal of the save stands on the screen");
    await view.press({ type: "Button", text: "Discard changes" });
    await view.settled();
    assert.deepEqual(pressErrorLines(view, reason), [], "Discard takes the refusal down with the edits");
    assert.equal(holdsChanges(view), false, "and the fields are back to what the file says");
    assert.deepEqual(installs.slice(pressed).map((input) => (input as { action?: string }).action), ["confirm"], "and nothing was installed after the refusal");
  } finally {
    await view.unmount();
  }
});

test("the next edit clears an install that did not happen, and it does not come back", async () => {
  const reason = "no folder under the bots directory carries this bot's id";
  const { requests } = panelRequests(filesAsMounted(), {
    install: () => ({ state: "refused", reason }),
  });
  const view = await openPanel(requests);
  try {
    await view.press({ type: "Button", text: /^Install/ });
    await view.settled();
    assert.ok(pressErrorLines(view, reason).length > 0, "the install's own refusal stands on the screen");
    await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
    await view.settled();
    assert.deepEqual(pressErrorLines(view, reason), [], "the next edit takes the failed install down");
    await view.rerender();
    await view.settled();
    assert.deepEqual(pressErrorLines(view, reason), [], "and it does not come back by itself");
  } finally {
    await view.unmount();
  }
});

test("Discard changes clears an install that did not happen, with nothing held to undo", async () => {
  const reason = "no folder under the bots directory carries this bot's id";
  const { requests } = panelRequests(filesAsMounted(), {
    install: () => ({ state: "refused", reason }),
  });
  const view = await openPanel(requests);
  try {
    await view.press({ type: "Button", text: /^Install/ });
    await view.settled();
    assert.ok(pressErrorLines(view, reason).length > 0, "the install's own refusal stands on the screen");
    const discard = view.find({ type: "Button", text: "Discard changes" });
    assert.ok(discard !== null && discard.disabled === false, "Discard is reachable to take the line down, though the draft holds no edit");
    await view.press({ type: "Button", text: "Discard changes" });
    await view.settled();
    assert.deepEqual(pressErrorLines(view, reason), [], "Discard takes the failed install down");
    assert.equal(holdsChanges(view), false, "and the fields still say what the file says");
  } finally {
    await view.unmount();
  }
});

test("the next edit takes down a request nobody answered", async () => {
  const reason = "the bot listing did not answer";
  const { requests } = panelRequests(filesAsMounted());
  requests[BIND_COMMAND_REQUEST] = () => {
    throw new Error(reason);
  };
  const view = await openPanel(requests);
  try {
    assert.ok(pressErrorLines(view, reason).length > 0, "the unanswered request is named on the screen");
    assert.deepEqual(
      errorCallouts(view).map((callout) => String(callout.props["title"] ?? "")),
      ["The worker could not answer"],
      "and it is drawn as the error it is",
    );
    await view.type(await field(view, "team", "Name"), "Delivery, renamed", { replace: true });
    await view.settled();
    assert.deepEqual(pressErrorLines(view, reason), [], "the next edit takes the unanswered request down");
    assert.equal(
      errorCallouts(view).filter((callout) => callout.props["title"] === "The worker could not answer").length,
      0,
      "and the callout that named it is gone",
    );
  } finally {
    await view.unmount();
  }
});

test("Discard changes takes down a request nobody answered", async () => {
  const reason = "the bot listing did not answer";
  const { requests } = panelRequests(filesAsMounted());
  requests[BIND_COMMAND_REQUEST] = () => {
    throw new Error(reason);
  };
  const view = await openPanel(requests);
  try {
    assert.ok(pressErrorLines(view, reason).length > 0, "the unanswered request is named on the screen");
    await view.press({ type: "Button", text: "Discard changes" });
    await view.settled();
    assert.deepEqual(pressErrorLines(view, reason), [], "Discard takes the unanswered request down");
    assert.equal(
      errorCallouts(view).filter((callout) => callout.props["title"] === "The worker could not answer").length,
      0,
      "and the callout that named it is gone",
    );
  } finally {
    await view.unmount();
  }
});

test("Reload and opening another team take a stale action error down, and the check's own line stays", async () => {
  const reason = "no folder under the bots directory carries this bot's id";
  const checkLine = "lead.bot: the team names no lead bot";
  const files = filesAsMounted();
  const other = "/project/work/other.team.json";
  files.set(other, { text: TEXT_A, hash: HASH_B });
  const { requests } = panelRequests(files, { install: () => ({ state: "refused", reason }) });
  const checked = (): WorkerStatus => worker.statusFrom(teamAnswerFor(JSON.parse(TEXT_A) as Doc, FILE_A), [checkLine], []);
  requests[STATUS_REQUEST] = checked;
  requests[RECHECK_REQUEST] = checked;
  const view = await openPanel(requests);
  try {
    assert.ok(lines(view).includes(checkLine), "the line the check holds against the file is listed");
    await view.press({ type: "Button", text: /^Install/ });
    await view.settled();
    assert.ok(pressErrorLines(view, reason).length > 0, "an install that did not happen stands on the screen");
    await view.press({ type: "Button", text: "Reload" });
    await view.settled();
    assert.deepEqual(pressErrorLines(view, reason), [], "Reload takes the stale action error down");
    assert.ok(lines(view).includes(checkLine), "and the check still lists what it holds against the file");
    await view.press({ type: "Button", text: /^Install/ });
    await view.settled();
    assert.ok(pressErrorLines(view, reason).length > 0, "a second install can say the same thing again");
    await openFile(view, other);
    assert.deepEqual(pressErrorLines(view, reason), [], "and opening another team leaves the last team's error behind");
  } finally {
    await view.unmount();
  }
});
