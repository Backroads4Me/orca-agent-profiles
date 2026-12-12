// The bind command on the owner's screen: one line to paste, and nothing that runs it.
//
// The owner binds a lead by registering a bot tool, and the panel is the screen that hands that
// line over for the team file it has open. Two rules decide every case below.
//
//   - The line is the worker's. The panel asks `agent-profiles.bindCommand` with the same aim
//     every other request carries and draws what comes back, whole. It composes nothing of its
//     own, because the paths, the bot and the server the command starts are all facts about the
//     owner's disk that only the worker is allowed to read, and a screen that rebuilt the line
//     would be free to name a file the worker never confirmed. The one exception is silence: a
//     state that carries no command draws no command, so a refusal cannot survive as half a line.
//   - The command describes the file as saved. It is re-read with the file, so an edit the
//     person holds changes the fields and nothing else, and a save, which is the moment the
//     bytes on disk change, is the moment the line changes. A line for bytes nobody wrote would
//     register a bot that reads a team other than the one the owner has.
//
// A line over the 1,024 characters a panel control may carry is drawn whole or not at all:
// `src/panel/panel.tsx` clips a prop and Orca discards an oversized one, so a cut command is a
// command that silently stops registering the server the owner meant. And the panel never runs
// what it shows. The fake-CLI harness records every call its stand-ins receive; a plugin that
// ran `orca-ide` itself would leave a call here, and the line is drawn with no press to make it.
//
// `mount` runs the real panel runtime, so a line the panel does not draw is missing here the way
// it would be missing from the sidebar, and a thrown render lands in `view.errors`.

import assert from "node:assert/strict";
import { chooseInitialTeam } from "./panel-start.ts";
import { test } from "node:test";
import { mockHost, mount, type MockRequests, type TestElement, type TestPanel } from "orca/testing";

// The harness arms test mode, which this file needs because it loads the worker for its status.
import "../dev/fixtures.ts";
import { fakeCli } from "../dev/fake-cli.ts";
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
  type BotChoices,
  type WorkerStatus,
  AGENT_CHOICES_REQUEST,
  BOT_CHOICES_REQUEST,
  BOT_INSTALL_REQUEST,
  type BotInstallAnswer,
  type BotInstallInput,
} from "../src/shared/protocol.ts";
import * as worker from "../src/worker/main.ts";
import { installedAgentChoices, validTeam } from "./team-fixtures.ts";
import { installConfirm, pressInstall } from "./panel-install.ts";

/** The request the panel asks for the bind command, and the tool it registers. */
const BIND_COMMAND_REQUEST = "agent-profiles.bindCommand";
const TOOL_NAME = "agent-profiles";

/**
 * The answer the worker owes the panel, spelled out here so the screen is held to the same
 * written contract as the worker.
 */
type BindCommandAnswer =
  | {
      state: "ready";
      path: string;
      bot: string;
      serverPath: string;
      addCommand: string;
      removeCommand: string;
    }
  | { state: "noTeamFile"; reason: string }
  | { state: "noServer"; serverPath: string; reason: string }
  | { state: "refused"; reason: string };

const FILE_A = "/project/work/delivery.team.json";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const LEAD_BOT = "team-delivery";
/** The owner's bots, as the worker's reading of the bot listing answered them: the one the file's
 *  lead names, and the one a test chooses in its place. The picker writes the id, so this is where
 *  a test says which ids the owner's Orca has. */
const BOTS: BotChoices = {
  state: "ready",
  bots: [
    { id: LEAD_BOT, name: "Delivery bot" },
    { id: "crew-two", name: "Crew two" },
  ],
};

/** The stable copy the command starts, as the worker would name it. */
const STABLE_SERVER = "/srv/owner/.orca/scripts/agent-profiles/mcp-server.mjs";

const TEAM_A = { name: "Delivery", description: "The team that ships this repository." };
const LEAD_A = {
  name: "Coordinator",
  bot: LEAD_BOT,
  agent: "pi",
  model: "local-model",
  instructions: "Dispatch one member at a time and wait for it.",
};
const MEMBER_1 = {
  name: "Verifier",
  whenToUse: "Reads the whole diff line by line and reports what it finds.",
  notFor: "Writing the change it is reading.",
  agent: "pi",
  model: "local-model",
  instructions: "Quote every line a finding points at.",
  writes: false,
};

function fileText(lead: Record<string, unknown> = LEAD_A): string {
  return `${JSON.stringify(validTeam({ preset: { id: "reference-nine", name: "Reference team" }, team: TEAM_A, lead, members: [MEMBER_1] }), null, 2)}\n`;
}

const TEXT_A = fileText();

type FileOnDisk = { text: string; hash: string };
type Doc = Record<string, unknown>;

const isRecord = (value: unknown): value is Doc => typeof value === "object" && value !== null && !Array.isArray(value);
const asRecord = (value: unknown): Doc => (isRecord(value) ? value : {});
const textOf = (holder: Doc, key: string): string => {
  const value = holder[key];
  return typeof value === "string" ? value : "";
};

/** The team answer the worker gives for the bytes the test has the file holding. */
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

/** The pair of lines the worker hands over for one file: the mock's own, in the shape the contract gives. */
type BindReady = Extract<BindCommandAnswer, { state: "ready" }>;

/** POSIX single-quoting, spelled the way the worker spells it in the lines it hands over. */
function quoted(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** The pair of lines the worker hands over for one file: the mock's own, in the shape the contract gives. */
function bindReady(path: string, bot: string, serverPath: string = STABLE_SERVER): BindReady {
  return {
    state: "ready",
    path,
    bot,
    serverPath,
    addCommand: `orca-ide bot tools add 'node "${serverPath}" --team "${path}"' --name ${TOOL_NAME} --bot ${quoted(bot)}`,
    removeCommand: `orca-ide bot tools rm ${TOOL_NAME} --bot ${quoted(bot)}`,
  };
}

/** What the worker said about the bind command, or the file's own answer when a case says nothing. */
type BindAnswer = BindCommandAnswer | ((input: TargetedRequest | undefined) => BindCommandAnswer);

/**
 * Every request the panel makes, answered, with the team file behind it.
 *
 * `files` is what the worker reads from, and the document, the team answer, the save and the
 * bind command are all worked out of those bytes, so no two parts of the screen can describe
 * two different files. A bind override lets a case be about a refusal or a missing server; the
 * inputs the panel sent are kept so an aim can be read off the request rather than inferred.
 */
function panelRequests(
  files: Map<string, FileOnDisk>,
  options: { bind?: BindAnswer } = {},
): { requests: MockRequests; bindInputs: (TargetedRequest | undefined)[]; saved: SaveDocumentInput[] } {
  const bindInputs: (TargetedRequest | undefined)[] = [];
  const saved: SaveDocumentInput[] = [];
  const pathOf = (input: TargetedRequest | undefined): string => input?.target?.path ?? FILE_A;
  const docAt = (path: string): Doc => JSON.parse(files.get(path)?.text ?? "{}") as Doc;
  const botAt = (path: string): string => textOf(asRecord(docAt(path)["lead"]), "bot");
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
      const file = files.get(path);
      if (file === undefined) return { state: "unavailable", reason: `nothing is filed at ${path}`, team: teamAnswerFor({}, path) };
      return { state: "document", path, text: file.text, hash: file.hash };
    },
    [SAVE_DOCUMENT_REQUEST]: (input: SaveDocumentInput): SetMemberResult => {
      saved.push(structuredClone(input));
      const path = pathOf(input);
      // A save is the moment the bytes on disk change, which is the moment the command changes
      // with them: this is the one write the screen can ask for, and it is what the next read
      // of the file, the document and the command all answer from.
      files.set(path, { text: `${JSON.stringify(input.doc, null, 2)}\n`, hash: HASH_B });
      return { status: "saved", team: teamAnswerFor(input.doc, path) };
    },
    [RECHECK_REQUEST]: (input: TargetedRequest | undefined) => statusOf(teamAnswerFor(docAt(pathOf(input)), pathOf(input))),
    [AGENT_CHOICES_REQUEST]: installedAgentChoices(),
    [BOT_CHOICES_REQUEST]: BOTS,
    // A press of Install is answered here because this file's subject is the command line, not the
    // install: the confirm names the bot the file holds and the roster that file carries, which is
    // all the panel needs in order to go on and ask for the save.
    [BOT_INSTALL_REQUEST]: (input: BotInstallInput): BotInstallAnswer => {
      const path = pathOf(input);
      const members = docAt(path)["members"];
      return installConfirm({ bot: botAt(path), listed: BOTS, memberCount: Array.isArray(members) ? members.length : 0 })(input);
    },
    [BIND_COMMAND_REQUEST]: (input: TargetedRequest | undefined): BindCommandAnswer => {
      bindInputs.push(structuredClone(input));
      const path = pathOf(input);
      const chosen = options.bind;
      if (chosen !== undefined) return typeof chosen === "function" ? chosen(input) : structuredClone(chosen);
      return bindReady(path, botAt(path));
    },
  };
  return { requests, bindInputs, saved };
}

function filesAsMounted(text: string = TEXT_A): Map<string, FileOnDisk> {
  return new Map([[FILE_A, { text, hash: HASH_A }]]);
}

/** The panel with the file open, which is how a person aims it: type the path, press Open. */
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

/** The lines on the screen that are bind commands, add or remove. */
function commandLines(view: TestPanel): string[] {
  return drawn(view).filter((text) => text.includes("orca-ide bot tools"));
}

/** The add line on the screen, or nothing when the panel draws none. */
function addLine(view: TestPanel): string | undefined {
  return commandLines(view).find((text) => text.includes("orca-ide bot tools add "));
}

test("the panel draws the one line that adds the tool, and the line that takes it off first", async () => {
  const { requests } = panelRequests(filesAsMounted());
  const view = await openPanel(requests);
  try {
    assert.deepEqual(view.errors, [], "the panel drew the file without throwing");
    const lines = commandLines(view);
    assert.ok(
      lines.includes(bindReady(FILE_A, LEAD_BOT).addCommand),
      `the add line is on the screen whole; the screen says ${JSON.stringify(lines)}`,
    );
    assert.ok(
      lines.includes(bindReady(FILE_A, LEAD_BOT).removeCommand),
      "and the line that clears a bot that already carries the tool is drawn beside it",
    );
    const add = addLine(view);
    assert.ok(add !== undefined, "one line adds the tool");
    assert.ok(add.includes(`--team "${FILE_A}"`), "it binds the team file the panel has open");
    assert.ok(add.includes(`--name ${TOOL_NAME}`), "it registers the tool under the plugin's name");
    assert.ok(add.includes(`--bot ${quoted(LEAD_BOT)}`), "and it names the lead bot the saved file holds");
  } finally {
    await view.unmount();
  }
});

test("the panel asks the worker for the command of the file the person opened", async () => {
  const { requests, bindInputs } = panelRequests(filesAsMounted());
  const view = await openPanel(requests);
  try {
    assert.ok(
      bindInputs.some((input) => input?.target?.path === FILE_A),
      `the command was asked for the aimed file; the requests carried ${JSON.stringify(bindInputs)}`,
    );
  } finally {
    await view.unmount();
  }
});

test("an edit nobody saved leaves the command the file's, and a save hands over the saved one", async () => {
  const files = filesAsMounted();
  const { requests, saved } = panelRequests(files);
  const view = await openPanel(requests);
  try {
    const atRest = addLine(view);
    assert.ok(atRest !== undefined, "the line is on the screen before anyone edits");
    assert.ok(atRest.includes(`--bot ${quoted(LEAD_BOT)}`), "and it names the bot the saved file holds");

    await view.select(await field(view, "lead", "Bot"), "crew-two");
    await pressInstall(view);

    assert.equal(saved.length, 1, "one save carried the edit to the worker");
    const after = addLine(view);
    assert.ok(after !== undefined, "the screen still shows a command after the save");
    assert.ok(after.includes("--bot 'crew-two'"), `the line now names the bot the file holds; it says ${after}`);
    assert.notEqual(after, atRest, "and it is a different line, because the file is a different file");
  } finally {
    await view.unmount();
  }
});

test("an edit that was never saved changes no part of the command", async () => {
  const { requests, saved } = panelRequests(filesAsMounted());
  const view = await openPanel(requests);
  try {
    const before = addLine(view);
    assert.ok(before !== undefined, "the line is on the screen before anyone edits");
    await view.select(await field(view, "lead", "Bot"), "crew-two");
    await view.settled();
    assert.equal(saved.length, 0, "typing saves nothing, so the file the command describes is the file on disk");
    assert.equal(addLine(view), before, "and the line the owner would paste is the one that was there before the edit");
    assert.ok(
      !commandLines(view).some((text) => text.includes("crew-two")),
      "no drawn command names the bot nobody saved",
    );
  } finally {
    await view.unmount();
  }
});

test("a command the worker refused is shown as its reason, with no line to paste", async () => {
  const reason =
    'botToolCommand refuses a team file path that holds a dollar sign: /project/work/cost$work/delivery.team.json. A shell expands what follows a dollar sign inside the quoting pair, and the expansion can name another file, so the lead would run on a file the owner never named.';
  const { requests } = panelRequests(filesAsMounted(), { bind: { state: "refused", reason } });
  const view = await openPanel(requests);
  try {
    assert.ok(
      drawn(view).some((text) => text.includes(reason)),
      "the worker's own reason is what the screen says in the command's place",
    );
    assert.deepEqual(commandLines(view), [], `and no line is drawn to paste; the screen says ${JSON.stringify(commandLines(view))}`);
  } finally {
    await view.unmount();
  }
});

test("a stable path with no server this plugin installed is said, with no line to paste", async () => {
  const reason = "no MCP server this plugin installed stands at /srv/owner/.orca/scripts/agent-profiles/mcp-server.mjs, so there is nothing for a bot tool to start.";
  const { requests } = panelRequests(filesAsMounted(), { bind: { state: "noServer", serverPath: STABLE_SERVER, reason } });
  const view = await openPanel(requests);
  try {
    assert.ok(
      drawn(view).some((text) => text.includes(reason)),
      "the screen says what the worker found at the stable path, in the worker's words",
    );
    assert.deepEqual(commandLines(view), [], `and no line is drawn to paste; the screen says ${JSON.stringify(commandLines(view))}`);
  } finally {
    await view.unmount();
  }
});

test("no team file open draws no command", async () => {
  const none: TeamAnswer = { state: "none", searchedFrom: "/project/work" };
  const { requests } = panelRequests(filesAsMounted(), { bind: { state: "noTeamFile", reason: "no team file is open on this screen." } });
  requests[TEAM_STATUS_REQUEST] = none;
  requests[STATUS_REQUEST] = statusOf(none);
  requests[TEAM_LIST_REQUEST] = { dir: "/project/work", files: [] };
  requests[TEAM_DOCUMENT_REQUEST] = {
    state: "unavailable",
    reason: "no team file is open",
    team: none,
  } satisfies TeamDocumentAnswer;
  const view = await mount(panel, { host: mockHost({ requests }) });
  try {
    await view.settled();
    assert.deepEqual(view.errors, [], "the panel drew the empty state without throwing");
    assert.deepEqual(commandLines(view), [], `with no file open there is nothing to bind; the screen says ${JSON.stringify(commandLines(view))}`);
  } finally {
    await view.unmount();
  }
});

test("a command longer than a control may carry is drawn whole, never cut short", async () => {
  const longDir = `/${"s".repeat(600)}`;
  const server = `${longDir}/.orca/scripts/agent-profiles/mcp-server.mjs`;
  const team = `${longDir}/teams/delivery.team.json`;
  const answer = bindReady(team, LEAD_BOT, server);
  const add = answer.addCommand;
  assert.ok(add.length > 1_024, `the fixture is a line no control may carry: ${String(add.length)} characters`);
  assert.ok(add.length <= 3_000, "and it is inside the length one text node may carry, so nothing else can excuse it");

  const { requests } = panelRequests(filesAsMounted(), { bind: answer });
  const view = await openPanel(requests);
  try {
    const lines = commandLines(view);
    assert.ok(lines.includes(add), `the whole line is on the screen; the screen says ${JSON.stringify(lines.map((text) => text.slice(0, 40)))}`);
    assert.ok(
      !lines.some((text) => text.endsWith("…")),
      "and no part of it is drawn cut short, because a pasted half-command registers a server nobody chose",
    );
    assert.deepEqual(view.warnings, [], "and Orca would drop no prop of what the panel drew");
    assert.deepEqual(view.errors, [], "and no part of the render was refused");
  } finally {
    await view.unmount();
  }
});

test("a command too long for the screen is said, and no part of it is drawn to paste", async () => {
  // Both paths are long, which is how a real owner reaches this: the add line carries the
  // server's path and the team file's path, and each of them needs around 1,400 characters
  // before the pair passes what one text child may hold.
  const longDir = `/${"s".repeat(2_000)}`;
  const server = `${longDir}/.orca/scripts/agent-profiles/mcp-server.mjs`;
  const team = `${longDir}/teams/delivery.team.json`;
  const answer = bindReady(team, LEAD_BOT, server);
  assert.ok(answer.addCommand.length > 3_000, `the fixture is past what one text child may carry: ${String(answer.addCommand.length)} characters`);

  const { requests } = panelRequests(filesAsMounted(), { bind: answer });
  const view = await openPanel(requests);
  try {
    assert.deepEqual(
      commandLines(view),
      [],
      `the pair is withheld together, because a remove line pasted without its add line leaves the bot holding nothing; the screen says ${JSON.stringify(commandLines(view).map((text) => text.slice(0, 60)))}`,
    );
    assert.ok(
      drawn(view).some((text) => text.includes("too long to show")),
      `the screen says the command is too long to show; it drew ${drawn(view).join(" | ").slice(0, 300)}`,
    );
    assert.deepEqual(view.warnings, [], "and Orca dropped no prop of what the panel drew");
    assert.deepEqual(view.errors, [], "and no part of the render was refused");
  } finally {
    await view.unmount();
  }
});

test("the panel never runs the command it shows", async () => {
  const cli = fakeCli();
  const { requests } = panelRequests(filesAsMounted());
  const view = await mount(panel, { host: mockHost({ requests }), persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: FILE_A } } });
  try {
    await chooseInitialTeam(view, FILE_A);
    await view.press({ type: "Button", text: "Reload" });
    await view.settled();

    assert.ok(addLine(view) !== undefined, "the line is on the screen, which is the whole of what the panel does with it");
    assert.deepEqual(cli.calls(), [], "no stand-in executable was called, so nothing ran the command");
    for (const element of view.findAll({ type: "Button" })) {
      assert.ok(
        !element.text.includes("orca-ide bot tools"),
        `the command is not a control a press runs; "${element.label ?? element.text}" carries it`,
      );
    }
    assert.deepEqual(view.refusals, [], "and the panel asked nothing Orca would refuse");
  } finally {
    cli.dispose();
    await view.unmount();
  }
});
