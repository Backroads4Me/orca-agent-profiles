// The panel: what it draws, what it asks for, and the one thing it may change.
//
// The panel holds no team, so the tests below are about the boundary rather than about
// rendering. Four things are worth proving, and none of them is visible in a screenshot:
//
//   - every problem the worker reported reaches the screen, in the worker's own words, and a
//     member whose agent is missing is named once rather than once per slot (amendment 55);
//   - the editor's Save travels as one request and the panel draws the worker's answer, so
//     what is on screen is the file, not the click (design part 4);
//   - a team the worker hands over with no document beside it still says why: the form draws
//     no field, and the worker's own reason is what the screen says in the fields' place;
//   - the panel's own display state is the only thing it stores, and its bundle stays a panel's
//   - the panel stores nothing about itself - not an acceptance, not a sort, not which cards
//     were open - and its bundle stays a panel's bundle, with the schema and its zod on the
//     worker's side (amendment 53).
// `mount` runs the real panel runtime and Orca's own checks, so a dropped prop, a refused host
// call or a thrown render fails here the way it would fail in the sidebar.
import assert from "node:assert/strict";
import { chooseInitialTeam } from "./panel-start.ts";
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { mockHost, mount, mountWorker, type MockRequests, type TestElement, type TestPanel } from "orca/testing";
import { BROWSER_FILE_LIMIT_BYTES } from "../dev/browser-targets.ts";
import { tempTree } from "../dev/fixtures.ts";
import { panelCheckScenarios } from "../dev/panel.check.ts";
import * as panel from "../src/panel/panel.tsx";
import {
  BIND_COMMAND_REQUEST,
  BOT_CHOICES_REQUEST,
  BOT_INSTALL_REQUEST,
  NEW_TEAM_PREVIEW_REQUEST,
  PANEL_REQUESTS,
  RECHECK_REQUEST,
  SAVE_DOCUMENT_REQUEST,
  STATUS_REQUEST,
  TEAM_CHANGED_EVENT,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  TEAM_DOCUMENT_REQUEST,
  type BindCommandAnswer,
  type BotChoices,
  type BotInstallAnswer,
  type TeamDocumentAnswer,
  type SetMemberResult,
  type TeamList,
  type TeamAnswer,
  type NewTeamPreview,
  type WorkerStatus,
  AGENT_CHOICES_REQUEST,
} from "../src/shared/protocol.ts";
import { validateTeam } from "../src/shared/schema.ts";
import { buttonStyleOf, type ButtonStyle } from "../src/shared/button-theme.ts";
import type { ButtonProps } from "orca";
import * as worker from "../src/worker/main.ts";
import { installedAgentChoices, ownerBots, validTeam, validTeamText } from "./team-fixtures.ts";
import { confirmButton, installButton, installConfirm, pressInstall, pressMark } from "./panel-install.ts";

const CHECKED_TEAM = "/project/work/team.team.json";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** Every source file the built bundles are compiled from, for the freshness check below. */
function sourceFiles(dir: string, into: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(path, into);
    else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) into.push(path);
  }
  return into;
}

const CLEAN_TEAM: TeamAnswer = {
  state: "team",
  path: CHECKED_TEAM,
  origin: "working directory",
  team: "Delivery",
  description: "The team that ships this repository.",
  lead: "Coordinator",
  leadProfile: { name: "Coordinator", bot: "orca/team-delivery", agent: "claude", dispatchSkill: true, projectMode: "pr-only" },
  members: [
    { name: "Engineer", enabled: true, selection: "auto", whenToUse: "Writes the change and pushes the branch.", notFor: "", writes: true },
    { name: "Verifier", enabled: false, selection: "named-only", whenToUse: "Reads the diff.", notFor: "", writes: false },
  ],
  issues: [],
};

/** One entry per layer, on three different members, so each member's line and each list has one job. */
const BROKEN_TEAM: TeamAnswer = {
  state: "team",
  path: CHECKED_TEAM,
  origin: "working directory",
  team: "Delivery",
  description: "The team that ships this repository.",
  lead: "Coordinator",
  leadProfile: { name: "Coordinator", bot: "orca/team-delivery", agent: "claude", dispatchSkill: true, projectMode: "pr-only" },
  members: [
    { name: "Engineer", enabled: true, selection: "auto", whenToUse: "", notFor: "", writes: true },
    { name: "Verifier", enabled: true, selection: "auto", whenToUse: "Reads the diff.", notFor: "", writes: false },
    { name: "Recorder", enabled: false, selection: "named-only", whenToUse: "Writes the summary.", notFor: "", writes: false },
  ],
  issues: [
    { path: "members.0.whenToUse", message: "whenToUse is what the lead chooses the member by, and it is empty", layer: "structure" },
    { path: "members.1.agent", message: "the agent ghost is not one this host offers", layer: "host" },
    { path: "members.2.name", message: "Recorder repeats a name the file already uses", layer: "incomplete" },
    { path: "members.1.agent", message: 'effort "ultra" is not on the list this host gave', layer: "unverified" },
  ],
};

const LIST: TeamList = { current: CHECKED_TEAM, dir: "/project/work", files: [CHECKED_TEAM] };

/** Every request the panel makes, answered. A name left out rejects, and the panel says so. */
/**
 * The status that belongs with an answer: the worker's own renderer over that answer, counting what
 * its save gate counts. A mock that typed its own status line could put "no problems" above a
 * team carrying a defect that blocks a save, which is the parting the ruling forbids. The
 * counting rule itself is pinned against the real worker in `tests/worker.test.ts`.
 */
/**
 * The bind command the worker hands over for the answer on screen. Both lines are composed here
 * from the answer's own path and lead bot, because a mock that typed its own command could name a
 * file other than the one the rest of the screen is drawing.
 */
function bindAnswerFor(answer: TeamAnswer): BindCommandAnswer {
  if (answer.state !== "team") {
    return { state: "noTeamFile", reason: "there is no saved team file to bind: no team file was found" };
  }
  const server = "/srv/owner/.orca/scripts/agent-profiles/mcp-server.mjs";
  const bot = answer.leadProfile.bot;
  // A file that names no bot gets no line, which is what the worker answers too, so the panel
  // sees a refusal rather than a command built on an absent bot.
  if (bot === undefined || bot.trim() === "") {
    return { state: "refused", reason: "the saved team file names no lead bot, so there is no bot to register the tool on." };
  }
  return {
    state: "ready",
    path: answer.path,
    bot,
    serverPath: server,
    addCommand: `orca-ide bot tools add 'node "${server}" --team "${answer.path}"' --name agent-profiles --bot '${bot}'`,
    removeCommand: `orca-ide bot tools rm agent-profiles --bot '${bot}'`,
  };
}
function statusForTeam(answer: TeamAnswer): WorkerStatus {
  const problems =
    answer.state === "team"
      ? answer.issues.filter((entry) => entry.layer === "structure").map((entry) => `${entry.path}: ${entry.message}`)
      : [];
  return worker.statusFrom(answer, problems, []);
}

/**
 * Every request the panel makes, answered. A name left out rejects, and the panel says so. A field
 * the worker would leave absent is left out of the answer too, rather than held `undefined`: the
 * panel reads such an answer as no answer at all, and draws the card for a worker that never replied.
 */
function answers(overrides: Partial<MockRequests> = {}): MockRequests {
  const chosen = overrides[TEAM_STATUS_REQUEST];
  const team = typeof chosen === "function" || chosen === undefined ? CLEAN_TEAM : chosen;
  const said = statusForTeam(team);
  return {
    [STATUS_REQUEST]: said,
    [TEAM_LIST_REQUEST]: LIST,
    [TEAM_STATUS_REQUEST]: team,
    // The form's fields are drawn only from a document the worker handed over. These
    // scenarios are about the status line and the two lists, so the answer here is the
    // honest one for a file whose text was never asked for: none came, and no field is
    // drawn. The rows that test the fields mount the worker for real.
    [TEAM_DOCUMENT_REQUEST]: { state: "unavailable", reason: "no document was asked for in this scenario", team } satisfies TeamDocumentAnswer,
    [RECHECK_REQUEST]: said,
    [BIND_COMMAND_REQUEST]: bindAnswerFor(team),
    [BOT_INSTALL_REQUEST]: { state: "refused", reason: "a plugin check writes no files and does not run bot commands" } satisfies BotInstallAnswer,
    [AGENT_CHOICES_REQUEST]: installedAgentChoices(),
    [BOT_CHOICES_REQUEST]: ownerBots(),
    ...overrides,
  };
}

async function openPanel(requests: MockRequests, panelOptions: Parameters<typeof mount>[1] = {}): Promise<TestPanel> {
  const view = await mount(panel, { host: mockHost({ requests }), persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: CHECKED_TEAM } }, ...panelOptions });
  await chooseInitialTeam(view, CHECKED_TEAM);
  return view;
}

/** The three tabs, in the order the strip draws them. */
const TABS = ["team", "members", "file"] as const;

/** Move the screen to one of the three tabs and wait for it to draw. Orca draws only the selected
 *  tab, so a test that reaches for a field has to stand on its tab first; a tab the panel
 *  disabled is refused by Orca, and is reported rather than worked around. */
async function showTab(view: TestPanel, tab: "team" | "members" | "file"): Promise<boolean> {
  const drawn = view.findAll({ type: "Tab" }).at(TABS.indexOf(tab));
  if (drawn === undefined || drawn.disabled === true) return false;
  await view.select({ type: "Tabs" }, tab);
  await view.settled();
  return true;
}

/** The team's own name box. The Team tab draws one box labelled "Name": the team's. The lead's
 *  group carries no Name control, so there is no second box this one has to be told apart from. */
async function teamNameBox(view: TestPanel): Promise<TestElement> {
  assert.equal(await showTab(view, "team"), true, "a team's Team tab is reachable");
  const boxes = view.findAll({ type: "Input", label: "Name" });
  assert.equal(boxes.length, 1, `the Team tab draws one Name box, the team's own; it drew ${String(boxes.length)}`);
  const box = boxes[0];
  if (box === undefined) assert.fail("the Team tab draws the team's own Name box first");
  return box;
}

/** Name a file the way a person does: open File & setup, type the path into the box, press Open. */
async function openFile(view: TestPanel, path: string): Promise<void> {
  assert.equal(await showTab(view, "file"), true, "File & setup is reachable in every state");
  await view.type({ type: "Input", label: "Team file" }, path, { replace: true });
  await view.press({ type: "Button", text: "Open" });
  await view.settled();
}

/** The member picker's choices, in the order the file holds the roster. */
function memberChoices(view: TestPanel): { value: string; label: string }[] {
  const picker = view.find({ type: "Select", label: "Member" });
  return (picker?.props["options"] ?? []) as { value: string; label: string }[];
}

/**
 * The choices the `Open a team file` picker offers, in the order it offers them: the team files the
 * worker listed, then the files opened most recently that the listing does not already hold.
 */
function fileChoices(view: TestPanel): { value: string; label: string }[] {
  const picker = view.find({ type: "Select", label: "Open a team file" });
  return (picker?.props["options"] ?? []) as { value: string; label: string }[];
}

/** Choose a file the way a person does without typing: stand on File & setup and pick it from the
 *  picker. */
async function chooseFile(view: TestPanel, path: string): Promise<void> {
  assert.equal(await showTab(view, "file"), true, "File & setup is reachable in every state");
  const choices = fileChoices(view);
  if (!choices.some((option) => option.value === path)) {
    assert.fail(`the file picker holds no choice for "${path}"; it offers ${choices.map((option) => option.value).join(", ")}`);
  }
  await view.select({ type: "Select", label: "Open a team file" }, path);
  await view.settled();
}

/** Every string the panel drew, so a claim about what is on screen is a claim about the tree. */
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
 * The node of this component type whose `title` prop reads `title`, or nothing when the drawn tree
 * holds none. A Card's and a Callout's title is a prop, so a container's own heading is never one
 * of the lines a claim is made about below.
 */
function nodeTitled(node: unknown, kind: string, title: string): unknown {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = nodeTitled(child, kind, title);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (node === null || typeof node !== "object") return undefined;
  const record = node as Record<string, unknown>;
  const props = record["props"];
  if (record["type"] === kind && props !== null && typeof props === "object" && (props as Record<string, unknown>)["title"] === title) {
    return record;
  }
  for (const value of Object.values(record)) {
    const found = nodeTitled(value, kind, title);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Every `Text` drawn under a node, in the order it is drawn, each as the one line a person reads. */
function textsUnder(node: unknown, lines: string[]): void {
  if (Array.isArray(node)) {
    node.forEach((child) => textsUnder(child, lines));
    return;
  }
  if (node === null || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  if (record["type"] === "Text") {
    const words = wordsOf(record["children"]);
    if (words.trim() !== "") lines.push(words);
    return;
  }
  Object.values(record).forEach((value) => textsUnder(value, lines));
}

/**
 * The whole of what one card or callout says, line by line: every `Text` it draws, nothing else it
 * draws, and nothing the rest of the screen draws. Saying these are the lines is the claim that none
 * is missing and none has been added beside them.
 */
function linesOf(view: TestPanel, kind: "Card" | "Callout", title: string): string[] {
  const container = nodeTitled(view.tree(), kind, title);
  assert.ok(container !== undefined, `the panel draws the ${kind.toLowerCase()} titled "${title}"`);
  const lines: string[] = [];
  textsUnder(container, lines);
  return lines;
}

/** The words a drawn node carries, its descendants' included. */
function wordsOf(node: unknown): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(wordsOf).join("");
  if (node === null || typeof node !== "object") return "";
  return wordsOf((node as Record<string, unknown>)["children"]);
}

/**
 * The landmarks of the drawn screen, in the order the panel draws them: each collapsible section by
 * its title and each group by its heading. Order is the claim, so this walks the tree itself rather
 * than querying one control at a time, and it sees only what Orca draws: an unselected tab or a
 * closed section holds its contents out.
 */
function drawnMarks(view: TestPanel): string[] {
  const marks: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    const props = (record["props"] ?? {}) as Record<string, unknown>;
    if (record["type"] === "Collapsible" && typeof props["title"] === "string") marks.push(`section:${props["title"]}`);
    if (record["type"] === "Heading") marks.push(`heading:${wordsOf(record["children"]).trim()}`);
    Object.values(record).forEach(walk);
  };
  walk(view.tree());
  return marks;
}

/** The props bag of every drawn node of this component type, for the claims a string cannot carry. */
function propsOfType(view: TestPanel, type: string): Record<string, unknown>[] {
  const bags: Record<string, unknown>[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (record["type"] === type) bags.push((record["props"] ?? {}) as Record<string, unknown>);
    Object.values(record).forEach(walk);
  };
  walk(view.tree());
  return bags;
}

/** The answers behind the screen the worker reaches when its walk finds no team file anywhere. */
function noTeamFileAnswers(): MockRequests {
  return answers({
    [TEAM_STATUS_REQUEST]: { state: "none", searchedFrom: "/project/work" } satisfies TeamAnswer,
    [TEAM_LIST_REQUEST]: { files: [], searchedFrom: "/project/work" } satisfies TeamList,
    [NEW_TEAM_PREVIEW_REQUEST]: { presets: [{ id: "reference-nine", name: "Dev Team", description: "A crew that ships one repository." }] } satisfies NewTeamPreview,
  });
}

test("the panel draws the team the worker answers with", async () => {
  const view = await openPanel(answers());
  try {
    assert.ok(drawn(view).includes("Delivery"), "the team's name is drawn from the worker's answer");
    assert.deepEqual(
      view.findAll({ type: "Switch" }).map((element) => element.label),
      [],
      "this scenario hands over no document, so the form draws no switch to hold an edit",
    );
    assert.ok(drawn(view).includes(CHECKED_TEAM), "the file on screen is named, not implied");
    assert.deepEqual(view.errors, [], "and nothing threw on the way there");
  } finally {
    await view.unmount();
  }
});

test("every problem the worker reported is on the screen", async () => {
  const view = await openPanel(answers({ [TEAM_STATUS_REQUEST]: BROKEN_TEAM }));
  try {
    for (const issue of BROKEN_TEAM.issues.filter((entry) => entry.layer !== "unverified")) {
      const line = `${issue.path}: ${issue.message}`;
      assert.ok(drawn(view).includes(line), `the problem list carries the worker's own line: ${line}`);
    }
    assert.ok(
      drawn(view).some((text) => text === `${String(statusForTeam(BROKEN_TEAM).problems.length)} counted, the same lines the bar numbers`),
      "the callout numbers one list and says whose: the bar's, so the two surfaces cannot hold two counts of problems",
    );
    assert.equal(
      statusForTeam(BROKEN_TEAM).bar.text,
      "Profiles: 1",
      "and the number the bar shows is that same count, not everything the validator had to say",
    );
    assert.ok(
      drawn(view).some((text) => text === "Fix before installing"),
      "the entry that stops an install stands under the heading that says so, apart from the entries nothing refuses",
    );
    assert.ok(
      drawn(view).some((text) => text === "Not offered by this computer, and none of them stops an install."),
    );
  } finally {
    await view.unmount();
  }
});

test("what this host could not answer is listed, and counted as no problem", async () => {
  const view = await openPanel(answers({ [TEAM_STATUS_REQUEST]: BROKEN_TEAM }));
  try {
    const held = BROKEN_TEAM.issues.filter((entry) => entry.layer === "unverified");
    assert.ok(
      drawn(view).includes(`Couldn't check ${String(held.length)} ${held.length === 1 ? "setting" : "settings"} on this computer`),
      "one line says how many settings this host could not check",
    );
    for (const { cause, count } of panel.heldCauses(held)) {
      assert.ok(drawn(view).includes(`${cause} (${String(count)})`), `each cause is named once with its count: ${cause}`);
    }
    assert.ok(
      drawn(view).some((text) => text.includes("counted as no problem")),
      "and it says so, rather than leaving a person to work out which lines matter",
    );
    assert.ok(!drawn(view).some((text) => text.startsWith("Profiles: 2")), "the status line keeps its own count");
    // The owner's rule for these entries: File & setup alone, each with its reason, never a
    // count. The badge beside the team's name speaks only of what was counted or reported.
    for (const text of drawn(view)) {
      assert.ok(!/^\d+ unverified$/.test(text), `the header badge never numbers the entries this host could not answer for: ${text}`);
      assert.ok(!/entries? are? unverified/.test(text), `no callout words the unanswered facts as a count: ${text}`);
    }
  } finally {
    await view.unmount();
  }
});

test("a team whose only entries are unanswered is not numbered anywhere but File & setup", async () => {
  const heldOnly: TeamAnswer = {
    ...CLEAN_TEAM,
    issues: [{ path: "members.0.effort", message: "effort \"ultra\" is not on the list this host gave", layer: "unverified" }],
  };
  const view = await openPanel(
    answers({
      [TEAM_STATUS_REQUEST]: heldOnly,
      [TEAM_DOCUMENT_REQUEST]: { state: "document", path: CHECKED_TEAM, text: validTeamText(), hash: "a".repeat(64) } satisfies TeamDocumentAnswer,
    }),
  );
  try {
    assert.ok(drawn(view).includes("Couldn't check 1 setting on this computer"), "the one place the entries are listed is the file's own setup");
    assert.ok(
      drawn(view).includes("effort \"ultra\" is not on the list this host gave (1)"),
      "and its cause keeps the reason the worker gave",
    );
    assert.deepEqual(
      view.findAll({ type: "Callout" }),
      [],
      "a check that could not ask raises no callout of its own over a file the rules refused nothing",
    );
    for (const text of drawn(view)) {
      assert.ok(!/^\d+ unverified$/.test(text), `the header badge carries no unverified count: ${text}`);
    }
  } finally {
    await view.unmount();
  }
});

test("a change the worker refuses is named on the screen, and stays where it was made", async () => {
  // The form is filled from the document the worker handed over, so this scenario hands one
  // over: it is the file the person is looking at, and the only thing they can change.
  const opened: TeamDocumentAnswer = { state: "document", path: CHECKED_TEAM, text: validTeamText(), hash: "a".repeat(64) };
  const view = await openPanel(
    answers({
      [TEAM_DOCUMENT_REQUEST]: opened,
      [SAVE_DOCUMENT_REQUEST]: { status: "refused", reason: "a plugin check writes no files", team: CLEAN_TEAM } satisfies SetMemberResult,
      [BOT_INSTALL_REQUEST]: installConfirm({ bot: "lead-bot", listed: ownerBots(), memberCount: 2 }),
    }),
  );
  try {
    await view.type(await teamNameBox(view), "Delivery, renamed", { replace: true });
    await pressInstall(view);
    await view.settled();
    assert.ok(drawn(view).includes("a plugin check writes no files"), "the refusal's own reason is what a person reads");
    assert.equal(view.valueOf(await teamNameBox(view)), "Delivery, renamed", "and the change stays where it was typed");
    // A refusal is the worker answering, not the worker failing: it wears a callout of its
    // own, and the answered request is not also reported as the silence of no answer.
    const refusal = view.findAll({ type: "Callout" }).filter((element) => element.props["tone"] === "danger");
    assert.equal(refusal.length, 1, "the refusal is one callout of its own, because a refusal is not a note");
  } finally {
    await view.unmount();
  }
});

test("a request that fails is reported instead of leaving a blank panel", async () => {
  const view = await openPanel(
    answers(),
    // No host answers at all: every request rejects, and the panel has to say so.
    { host: mockHost() },
  );
  try {
    assert.ok(view.errors.length === 0, "a refused request is not a crash");
    const lines = drawn(view).filter((text) => text.startsWith(TEAM_STATUS_REQUEST));
    assert.ok(lines.length > 0, `the failed request names itself: ${drawn(view).join(" | ")}`);
    // The body used to fall through to "No team file" here, telling the person their file was
    // missing when nobody had answered. A panel that heard nothing says it heard nothing, and
    // claims no state the worker did not establish.
    assert.ok(
      drawn(view).includes("No answer about the team file"),
      `the body says the worker did not answer, which is all the panel knows; it drew ${drawn(view).join(" | ")}`,
    );
    for (const claim of ["No team file", "Point the plugin at a .team.json file"]) {
      assert.ok(!drawn(view).includes(claim), `a panel nobody answered never claims "${claim}"`);
    }
  } finally {
    await view.unmount();
  }
});

// The host's two size limits fail in two different ways, and only one of them is loud. A text
// node over 16 KiB refuses the render outright; a prop over 1,024 characters quietly takes
// something else away - a whole set of rows can go and Orca draws a placeholder in their
// place, and an oversized ListItem key refuses the render. A person who writes a 20,000
// character team name or a long member name would lose the screen with no error on it, so the
// probes below put a long value where each limit bites and assert that nothing was dropped and
// nothing warned, rather than merely that what survived was short.
test("a long team file still draws, with nothing dropped", async () => {
  // The host validates every prop at 1,024 characters, and past that it refuses the whole
  // render rather than dropping one attribute. Two lengths are measured: just past the cap, and
  // well past it, because a clipped value that happens to land under the cap proves nothing.
  for (const length of [1_025, 2_049]) {
    const longProp = "p".repeat(length);
    const longChild = "c".repeat(20_000);
    const longPath = `/${"d".repeat(2_000)}/team.team.json`;
    // The held line carries the validator's own words, so the probe asks the validator for
    // them rather than paraphrasing: `claude` is never refused an unlisted model, so a member
    // carrying a pasted model id reaches the `effort` rule, whose sentence interpolates that
    // id and so grows with the file. `path: message` of the entry it returns is that line.
    const model = `m${"x".repeat(length)}`;
    const candidate = validTeam();
    const flagged = (candidate["members"] as Record<string, unknown>[])[0]!;
    flagged["agent"] = "claude";
    flagged["model"] = model;
    flagged["effort"] = "high";
    const checked = validateTeam(candidate, {
      installedAgents: ["claude"],
      modelListing: () => ({ state: "listed", models: [model] }),
      effortsFor: () => "unknown",
    });
    const held = checked.unverified.find((entry) => entry.rule === "effort");
    assert.ok(held !== undefined, "the validator leaves this member's effort for a surface to hold back");
    const heldEntry = { path: held.path, message: held.message };
    const heldLine = `${heldEntry.path}:${heldEntry.message}`;
    const over: TeamAnswer = {
      ...CLEAN_TEAM,
      path: longPath,
      team: longChild,
      description: longChild,
      members: [
        { ...CLEAN_TEAM.members[0]!, name: longProp, whenToUse: longProp },
        { ...CLEAN_TEAM.members[1]!, notFor: longProp },
      ],
      // A validator line whose path carries a key nobody typed, which reaches a row and a text
      // child, and the unverified entry beside it, whose sentence is as long as the model id
      // the file was built to carry. Both are drawn, so both are measured against the limits.
      issues: [
        ...CLEAN_TEAM.issues,
        { path: `${"i".repeat(length)}.agent`, message: "an entry about a field this long named", layer: "structure" },
        { ...heldEntry, layer: "unverified" as const },
      ],
    };
    // The line the held list has to draw is this entry's own words. The probe only means
    // anything if that line is one the host would refuse, so the length is measured here.
    assert.ok(heldLine.length > 1_024, `the held line the panel must clip is only ${String(heldLine.length)} characters`);
    const view = await openPanel(
      answers({
        [TEAM_STATUS_REQUEST]: over,
        [TEAM_LIST_REQUEST]: { current: longPath, dir: `/${"d".repeat(2_000)}`, files: [longPath] },
      }),
    );
    try {
      await view.settled();
      assert.deepEqual(view.warnings, [], `Orca dropped no prop of what the panel drew at ${String(length)} characters`);
      assert.deepEqual(view.errors, [], "and refused no part of the render");
      // The held list is where a validator's longest sentence lands, so it is asserted as
      // something drawn, not as text somewhere: a render the host rejected has no card and no
      // lines under it either, which is how this probe first came to pass over a refused panel.
      assert.ok(
        drawn(view).includes("Couldn't check 1 setting on this computer"),
        "and the held list is still listed on the screen",
      );
      assert.ok(
        drawn(view).some((text) => text.startsWith(heldEntry.message.replace(/^could not check on this host: /, "").slice(0, 40))),
        "with its cause readable, clipped rather than gone",
      );
      for (const text of drawn(view)) {
        assert.ok(Buffer.byteLength(text, "utf8") <= 16_384, `Orca drops a text node over 16 KiB; this one is ${Buffer.byteLength(text, "utf8")} bytes`);
      }
      assert.ok(
        drawn(view).includes(`${"c".repeat(2_999)}…`),
        "the 20,000-character team name is drawn clipped, not dropped with the render",
      );
    } finally {
      await view.unmount();
    }
  }
});

test("the panel asks nothing Orca would refuse, and drops no props", async () => {
  for (const requests of [answers(), answers({ [TEAM_STATUS_REQUEST]: BROKEN_TEAM }), answers({ [TEAM_STATUS_REQUEST]: { state: "none", searchedFrom: CHECKED_TEAM.slice(0, CHECKED_TEAM.lastIndexOf("/")) } })]) {
    const view = await openPanel(requests);
    try {
      assert.deepEqual(view.refusals, [], "no host call here is one a panel may not make");
      assert.deepEqual(view.warnings, [], "and Orca would drop no prop of what it drew");
      assert.deepEqual(view.errors, [], "nothing threw");
    } finally {
      await view.unmount();
    }
  }
});

test("the check fixture answers the names the worker registers", () => {
  for (const [scenario, given] of Object.entries(panelCheckScenarios)) {
    assert.deepEqual(
      Object.keys(given.requests ?? {}).sort(),
      [...PANEL_REQUESTS].sort(),
      `${scenario}: the fixture answers every request the panel makes, so a render is not silently half-built`,
    );
  }
});

test("the confirm and the result of an install draw exactly the lines the plan calls for", async () => {
  // The confirm is one question about the bot and, only where they apply, the two things an install
  // does to that bot which its owner cannot see for themselves: the prompt it replaces and the tool
  // it adds. The result is the one line saying where the person goes next. Paths, a member count and
  // the bot's id belong to the request and the team file, so none of them reaches the screen, and a
  // bot that holds every byte already is told so rather than asked a question with a known answer.
  const opened: TeamDocumentAnswer = {
    state: "document",
    path: CHECKED_TEAM,
    text: validTeamText(),
    hash: "a".repeat(64),
  };
  const coordinator: BotChoices = { state: "ready", bots: [{ id: "lead-bot", name: "Coordinator" }] };
  const inputs: unknown[] = [];
  const view = await openPanel(answers({
    [TEAM_DOCUMENT_REQUEST]: opened,
    [BOT_CHOICES_REQUEST]: coordinator,
    [BOT_INSTALL_REQUEST]: (input) => {
      inputs.push(structuredClone(input));
      const request = input as { action?: string };
      return request.action === "confirm"
        ? {
            state: "confirm",
            bot: "lead-bot",
            botName: "Coordinator",
            memberCount: 2,
            confirmHash: "confirm-token",
            files: [
              { path: "/fake/.orca/bots/lead-bot/SOUL.md", overwrite: true },
              { path: "/fake/.orca/bots/lead-bot/skills/agent-profiles-dispatch/SKILL.md", overwrite: false },
            ],
            registerTool: true,
          } satisfies BotInstallAnswer
        : {
            state: "installed",
            bot: "lead-bot",
            files: [{ path: "/fake/.orca/bots/lead-bot/SOUL.md", wrote: true }],
            registeredTool: true,
          } satisfies BotInstallAnswer;
    },
  }));
  try {
    assert.equal(await showTab(view, "team"), true, "a team's Team tab is reachable");
    const pressed = pressMark(inputs);
    await view.press({ type: "Button", text: "Install to bot" });
    await view.settled();
    assert.deepEqual(
      linesOf(view, "Card", "Install to bot"),
      [
        "Install this team on Coordinator?",
        "This replaces Coordinator's SOUL.md (who the bot is and how it works) with the team's lead prompt.",
        "This adds the profiles tool to Coordinator.",
      ],
      "the confirm asks one question about the bot and says only what this press would do to it",
    );
    assert.ok(view.find({ type: "Button", text: "Confirm" }) !== null, "Confirm stands under the question");
    assert.ok(view.find({ type: "Button", text: "Cancel" }) !== null, "and Cancel closes it without a request of any kind");
    assert.deepEqual(
      inputs.slice(pressed).map((input) => (input as { action?: string }).action),
      ["confirm"],
      "the first press asked one confirm, and it wrote nothing",
    );
    assert.deepEqual(
      inputs[pressed],
      { action: "confirm", target: { path: CHECKED_TEAM } },
      "a screen holding no edit has no document to carry, so the file on disk is what it speaks for",
    );

    await view.press({ type: "Button", text: "Confirm" });
    await view.settled();
    assert.deepEqual(
      inputs.slice(pressed).map((input) => (input as { action?: string }).action),
      ["confirm", "install", "confirm"],
      "the owner confirms with a separate press, and the screen then asks the worker its own read-only confirm to learn that the press is spent",
    );
    assert.deepEqual(inputs[pressed + 1], { action: "install", confirmHash: "confirm-token", target: { path: CHECKED_TEAM } });
    assert.ok(drawn(view).includes("Installed on Coordinator."), "the success line names the configured bot");
  } finally {
    await view.unmount();
  }
  // Nothing to write is a fact the panel can have before anyone presses: it asked the worker's
  // read-only confirm when it came to hold the file, so the success line replaces the card.
  const resting = await openPanel(answers({
    [TEAM_DOCUMENT_REQUEST]: opened,
    [BOT_CHOICES_REQUEST]: coordinator,
    [BOT_INSTALL_REQUEST]: {
      state: "confirm",
      bot: "lead-bot",
      botName: "Coordinator",
      memberCount: 2,
      confirmHash: "confirm-token",
      files: [],
      registerTool: false,
    } satisfies BotInstallAnswer,
  }));
  try {
    assert.equal(await showTab(resting, "team"), true, "a team's Team tab is reachable");
    assert.ok(drawn(resting).includes("Installed on Coordinator."));
    assert.equal(installButton(resting), null);
  } finally {
    await resting.unmount();
  }
  const switching = await openPanel(answers({
    [TEAM_DOCUMENT_REQUEST]: opened,
    [BOT_CHOICES_REQUEST]: coordinator,
    [BOT_INSTALL_REQUEST]: {
      state: "confirm",
      bot: "lead-bot",
      botName: "Coordinator",
      memberCount: 2,
      confirmHash: "confirm-token",
      files: [{ path: "/fake/.orca/bots/lead-bot/teams/first.team.json", overwrite: true }],
      registerTool: false,
      replaceTeam: true,
    } satisfies BotInstallAnswer,
  }));
  try {
    await showTab(switching, "team");
    await switching.press({ type: "Button", text: "Install to bot" });
    await switching.settled();
    assert.ok(linesOf(switching, "Card", "Install to bot").includes("This replaces the team currently installed on Coordinator."));
  } finally {
    await switching.unmount();
  }
});

test("the selected bot folder is validated, remembered, and used on reopen", async () => {
  const opened: TeamDocumentAnswer = { state: "document", path: CHECKED_TEAM, text: validTeamText(), hash: "a".repeat(64) };
  const requestsSeen: Array<{ action?: string; botFolder?: string }> = [];
  let installed = false;
  const requests = answers({
    [TEAM_DOCUMENT_REQUEST]: opened,
    [BOT_CHOICES_REQUEST]: { state: "ready", bots: [{ id: "lead-bot", name: "Coordinator" }] } satisfies BotChoices,
    [BOT_INSTALL_REQUEST]: (input) => {
      const request = input as { action?: string; botFolder?: string };
      requestsSeen.push(structuredClone(request));
      if (request.botFolder !== "chosen") {
        return { state: "chooseFolder", bot: "lead-bot", botName: "Coordinator", folders: ["chosen", "wrong"], reason: "Choose the bot folder." } satisfies BotInstallAnswer;
      }
      if (request.action === "install") {
        installed = true;
        return { state: "installed", bot: "lead-bot", files: [], registeredTool: true } satisfies BotInstallAnswer;
      }
      return {
        state: "confirm", bot: "lead-bot", botName: "Coordinator", memberCount: 2,
        confirmHash: "token", files: installed ? [] : [{ path: "/fake/team.team.json", overwrite: false }],
        registerTool: !installed,
      } satisfies BotInstallAnswer;
    },
  });
  const host = mockHost({ requests });
  const view = await openPanel(requests, { host });
  try {
    await view.press({ type: "Button", text: "Install to bot" });
    await view.settled();
    await view.select({ type: "Select", label: "Bot folder" }, "wrong");
    await view.settled();
    assert.equal(view.find({ type: "Select", label: "Bot folder" }) !== null, true);
    assert.deepEqual(view.persisted.storage["selectedBotFolders"] ?? {}, {});
    await view.select({ type: "Select", label: "Bot folder" }, "chosen");
    await view.settled();
    assert.ok(view.find({ type: "Button", text: "Confirm" }));
    assert.deepEqual(view.persisted.storage["selectedBotFolders"], { "lead-bot": "chosen" });
    await view.press({ type: "Button", text: "Confirm" });
    await view.settled();
    assert.ok(requestsSeen.some((request) => request.action === "install" && request.botFolder === "chosen"));
    assert.ok(drawn(view).includes("Installed on Coordinator."));
    assert.deepEqual(view.errors, []);
  } finally {
    await view.unmount();
  }
  const reopened = await openPanel(requests, { host });
  try {
    assert.ok(drawn(reopened).includes("Installed on Coordinator."));
    assert.equal(reopened.find({ type: "Select", label: "Bot folder" }), null);
    assert.equal(requestsSeen.at(-1)?.botFolder, "chosen");
    assert.deepEqual(reopened.errors, []);
  } finally {
    await reopened.unmount();
  }
});

test("an installed team replaces the install card until an edit, including after reopening", async () => {
  // The panel hides the card after install and restores it on edit. It does not keep score of a
  // press it liked - the panel
  // asks the worker's read-only `confirm` for itself once on opening a team, once on Reload and
  // once after an install, and the press stands down while the worker says these bytes change
  // nothing. A second Reload is what proves the claim outlives the result line that came from the
  // press, because Reload takes that line down and the panel asks again.
  const opened: TeamDocumentAnswer = {
    state: "document",
    path: CHECKED_TEAM,
    text: validTeamText(),
    hash: "a".repeat(64),
  };
  const coordinator: BotChoices = { state: "ready", bots: [{ id: "lead-bot", name: "Coordinator" }, { id: "other-bot", name: "Other bot" }] };
  // The fact under test is whether the bot holds this team, so the fake answers from it and from
  // nothing else: while the bot does not have the team a confirm names the file it would write,
  // and once the install has landed it names no file and asks for no tool, which is exactly what
  // the panel is told to read as "this press would change nothing".
  let botHoldsThisTeam = false;
  const requests = answers({
    [TEAM_DOCUMENT_REQUEST]: opened,
    [BOT_CHOICES_REQUEST]: coordinator,
    [BOT_INSTALL_REQUEST]: (input) => {
      const request = input as { action?: string };
      if (request.action === "install") {
        botHoldsThisTeam = true;
        return {
          state: "installed",
          bot: "lead-bot",
          files: [{ path: "/fake/.orca/bots/lead-bot/teams/Test team.team.json", wrote: true }],
          registeredTool: true,
        } satisfies BotInstallAnswer;
      }
      return botHoldsThisTeam
        ? { state: "confirm", bot: "lead-bot", botName: "Coordinator", memberCount: 2, confirmHash: "spent", files: [], registerTool: false } satisfies BotInstallAnswer
        : {
            state: "confirm",
            bot: "lead-bot",
            botName: "Coordinator",
            memberCount: 2,
            confirmHash: "to-install",
            files: [{ path: "/fake/.orca/bots/lead-bot/teams/Test team.team.json", overwrite: false }],
            registerTool: false,
          } satisfies BotInstallAnswer;
    },
  });
  const view = await openPanel(requests);
  try {
    assert.equal(await showTab(view, "team"), true, "a team's Team tab is reachable");
    assert.equal(installButton(view)?.disabled, false, "a team the bot does not hold yet can be installed");
    assert.deepEqual(linesOf(view, "Card", "Install to bot"), [], "and the card says nothing about a bot that does not hold it");

    await view.press({ type: "Button", text: "Install to bot" });
    await view.settled();
    assert.ok(confirmButton(view) !== null, "the press asks its question first, as ever");
    await view.press({ type: "Button", text: "Confirm" });
    await view.settled();
    assert.equal(installButton(view), null);
    assert.ok(drawn(view).includes("Installed on Coordinator."));
    assert.equal(view.find({ type: "Card", label: "Install to bot" }), null, "the card is absent after install");
    assert.equal(view.find({ type: "Callout", label: "Bot configured" }), null, "the success is one line, not a second callout");

    await view.press({ type: "Button", text: "Reload" });
    await view.settled();
    assert.ok(drawn(view).includes("Installed on Coordinator."));
    assert.equal(installButton(view), null);

    await view.type(await teamNameBox(view), "Test team, renamed", { replace: true });
    assert.equal(installButton(view)?.disabled, false, "edit a field, then it is enabled");
    assert.deepEqual(linesOf(view, "Card", "Install to bot"), [], "and the card stops claiming the bot holds bytes nobody saved");
  } finally {
    await view.unmount();
  }
  const reopened = await openPanel(requests);
  try {
    assert.equal(await showTab(reopened, "team"), true, "the reopened team is ready");
    assert.ok(drawn(reopened).includes("Installed on Coordinator."));
    assert.equal(installButton(reopened), null);
    assert.equal(reopened.find({ type: "Card", label: "Install to bot" }), null, "the reopened team also hides the card");
    await reopened.type(await teamNameBox(reopened), "Test team, renamed", { replace: true });
    assert.equal(installButton(reopened)?.disabled, false, "an edit after reopen restores the enabled button");
    assert.ok(!drawn(reopened).includes("Installed on Coordinator."));
    await reopened.press({ type: "Button", text: "Discard changes" });
    await reopened.select({ type: "Select", label: "Bot" }, "other-bot");
    await reopened.settled();
    assert.equal(installButton(reopened)?.disabled, false);
    assert.ok(!drawn(reopened).includes("Installed on Coordinator."));
  } finally {
    await reopened.unmount();
  }
});

test("a fallback with no agent is drawn under Fix before installing, and the install waits for it", async () => {
  // The screen, the gate and the press answer to one list. The entries the worker's install refuses
  // are the lines this callout draws, each named by the field the owner goes and fills in rather than
  // by the validator's path, and the press above them is disabled while any of them stands against
  // the bytes on screen. An edit is bytes the worker was never shown, so it brings the press back for
  // the worker to judge - which is also the proof that the disabled button is the blockers' doing.
  const team = validTeam();
  const members = team["members"] as Record<string, unknown>[];
  const engineer = members[0];
  if (engineer === undefined) throw new Error("the fixture team has no first member");
  engineer["fallback"] = { agent: "", model: "hosted-model", effort: "low", when: "when the local model is busy" };
  const text = `${JSON.stringify(team, null, 2)}\n`;
  // The entries are this file's own check rather than a typed-in list, and the host is asked nothing,
  // so the settings nobody could check stand beside the one line the install refuses.
  const answered = validateTeam(team);
  const blocked: TeamAnswer = {
    state: "team",
    path: CHECKED_TEAM,
    origin: "working directory",
    team: "Test team",
    description: "The team that ships this repository.",
    lead: "Lead",
    leadProfile: { name: "Lead", bot: "lead-bot", agent: "pi", dispatchSkill: true, projectMode: "pr-only" },
    members: [
      { name: "Engineer", enabled: true, selection: "auto", whenToUse: "Writes the change, runs the tests and pushes the branch.", notFor: "", writes: true },
      { name: "Reviewer", enabled: true, selection: "auto", whenToUse: "Reads the whole diff line by line and reports what it finds.", notFor: "", writes: false },
    ],
    issues: [
      ...answered.issues,
      ...answered.unverified.map((entry) => ({ path: entry.path, message: entry.message, layer: "unverified" as const })),
    ],
  };
  const view = await openPanel(answers({
    [TEAM_STATUS_REQUEST]: blocked,
    [TEAM_DOCUMENT_REQUEST]: { state: "document", path: CHECKED_TEAM, text, hash: "a".repeat(64) } satisfies TeamDocumentAnswer,
  }));
  try {
    assert.equal(await showTab(view, "team"), true, "a team's Team tab is reachable");
    const onScreen = drawn(view);
    const heading = onScreen.indexOf("Fix before installing");
    assert.ok(heading >= 0, `the lines an install refuses are drawn under their own heading; the screen drew ${JSON.stringify(onScreen)}`);
    assert.ok(
      onScreen.slice(heading).some((line) => line.startsWith("Engineer fallback: Agent")),
      "the line names the field by the label the picker carries, so the owner knows which one to open",
    );
    assert.ok(
      !onScreen.some((line) => line.includes("members.0.fallback.agent")),
      "and no raw validator path reaches the screen",
    );
    assert.equal(installButton(view)?.disabled, true, "the press is disabled while the line stands");
    assert.ok(
      onScreen.includes("Fix the line below to install"),
      "and the line beside the button says what the press waits for",
    );
    await view.type(await teamNameBox(view), "Test team, renamed", { replace: true });
    assert.equal(installButton(view)?.disabled, false, "and an edit the worker has not judged brings the press back");
  } finally {
    await view.unmount();
  }
});

test("no install line says a bot id: the confirm, the result and every refusal use the bot name", async () => {
  // The id is what the team file holds in `lead.bot` and what `orca-ide bot tools` names a bot
  // by, so it travels in the file and in the request. Orca refuses a second bot with a name
  // already in use, so the name alone tells the owner which bot is meant, and a screen that said
  // the id as well would be showing a string nobody can read or type back.
  const BOT_ID = "3c1f9a2e-5b7d-4e6a-9c0b-1d2f3a4b5c6d";
  const BOT_NAME = "Night shift";
  const listed: BotChoices = { state: "ready", bots: [{ id: BOT_ID, name: BOT_NAME }] };
  const unlisted: BotChoices = { state: "ready", bots: [{ id: "9d4e7a11-2f3b-4c5d-8e6f-7a8b9c0d1e2f", name: "Another bot" }] };
  const document: TeamDocumentAnswer = {
    state: "document",
    path: CHECKED_TEAM,
    text: validTeamText({ lead: { name: "Lead", bot: BOT_ID, agent: "" } }),
    hash: "a".repeat(64),
  };
  const confirmAnswer: BotInstallAnswer = {
    state: "confirm",
    bot: BOT_ID,
    botName: BOT_NAME,
    memberCount: 2,
    confirmHash: "confirm-token",
    files: [{ path: "/fake/.orca/bots/night-shift/SOUL.md", overwrite: true }],
    registerTool: true,
  };
  const resultAnswer: BotInstallAnswer = {
    state: "installed",
    bot: BOT_ID,
    files: [{ path: "/fake/.orca/bots/night-shift/SOUL.md", wrote: true }],
    registeredTool: true,
  };
  const refusals: BotInstallAnswer[] = [
    {
      state: "missingBot",
      bot: BOT_ID,
      reason: "The lead's bot is not one of Orca's bots. Choose the lead's bot on the panel's Team tab from the bots Orca lists, then press Install to bot again.",
    },
    {
      state: "refused",
      reason: `bot ${BOT_NAME} is listed in Orca, but no folder under /fake/.orca/bots holds its bot.json, so there is no bot folder to install into`,
    },
    {
      state: "stale",
      reason: "The bot or one of its files changed after you confirmed. Press Install to bot again to see the files as they stand now.",
    },
    {
      state: "partial",
      reason: `the files were written, but the MCP tool could not be registered on bot ${BOT_NAME}`,
      files: [{ path: "/fake/.orca/bots/night-shift/SOUL.md", wrote: true }],
    },
  ];
  /** The words of the one card that speaks about the install, so a claim about the screen is a
   *  claim about text a person reads rather than about a prop a control carries. */
  const cardWords = (view: TestPanel): string => {
    const card = view.find({ type: "Card", label: "Install to bot" });
    assert.ok(card !== null, "the Team tab draws the Install to bot card");
    return card.text;
  };
  const view = await openPanel(answers({
    [TEAM_DOCUMENT_REQUEST]: document,
    [BOT_CHOICES_REQUEST]: listed,
    [BOT_INSTALL_REQUEST]: (input: unknown) =>
      (input as { action?: string }).action === "install" ? resultAnswer : confirmAnswer,
  }));
  try {
    assert.equal(await showTab(view, "team"), true, "a team's Team tab is reachable");
    await view.press({ type: "Button", text: "Install to bot" });
    await view.settled();
    const confirm = cardWords(view);
    assert.ok(confirm.includes(`Install this team on ${BOT_NAME}?`), `the confirm names the bot as its owner named it: ${confirm}`);
    assert.ok(!confirm.includes(BOT_ID), `the confirm draws no bot id: ${confirm}`);
    await view.press({ type: "Button", text: "Confirm" });
    await view.settled();
    const result = view.findAll({ type: "Text" }).map((line) => line.text).join("\n");
    assert.ok(result.includes(`Installed on ${BOT_NAME}.`), `the installed line names the bot: ${result}`);
    assert.ok(!result.includes(BOT_ID), `the result draws no bot id: ${result}`);
  } finally {
    await view.unmount();
  }
  for (const refusal of refusals) {
    const asked = await openPanel(answers({
      [TEAM_DOCUMENT_REQUEST]: document,
      [BOT_CHOICES_REQUEST]: refusal.state === "missingBot" ? unlisted : listed,
      [BOT_INSTALL_REQUEST]: refusal,
    }));
    try {
      assert.equal(await showTab(asked, "team"), true, "a team's Team tab is reachable");
      await asked.press({ type: "Button", text: "Install to bot" });
      await asked.settled();
      const words = cardWords(asked);
      assert.ok(!words.includes(BOT_ID), `a ${refusal.state} draws no bot id: ${words}`);
      if (refusal.state === "missingBot") {
        assert.ok(
          words.includes("Lead bot: a bot Orca does not list"),
          `the missing-bot callout says the bot is not one of Orca's: ${words}`,
        );
      }
      // `stale` answers about timing and says nothing about which bot, so only the answers that
      // speak of the bot are held to the name.
      if (refusal.state === "refused" || refusal.state === "partial") {
        assert.ok(words.includes(BOT_NAME), `a ${refusal.state} names the bot as its owner named it: ${words}`);
      }
      // Half a press is told by its reason alone. The files the worker had already written are the
      // plan's own business, so an incomplete install draws no path beside what went wrong.
      if (refusal.state === "partial") {
        assert.ok(!words.includes("/fake/.orca/bots"), `a ${refusal.state} keeps its reason and lists no paths: ${words}`);
      }
    } finally {
      await asked.unmount();
    }
  }
});

/**
 * The file `plugin check` renders from is the checked-in fixture, byte for byte. Without
 * this, `dist/panel.check.ts` could still show a screen the panel stopped drawing: the
 * check would pass on a stale picture of the plugin.
 */
test("the check fixture on disk is the generated fixture the build copies", () => {
  const entry = manifestPanelEntry();
  const fixture = `${entry.replace(/\.[^./]+$/, "")}.check.ts`;
  const onDisk = readFileSync(join(repoRoot, fixture), "utf8");
  const source = readFileSync(join(repoRoot, "dev", "panel.check.ts"), "utf8");
  assert.equal(onDisk, source, `${fixture}: the shipped fixture is not the current source; rebuild before trusting a green check`);
});
/**
 * The panel entry the manifest names. Orca loads that file, the build writes it, and the check
 * fixture belongs beside it, so anything measuring the shipped panel measures this path rather
 * than a second copy of the name: a build and a manifest that disagree would otherwise have the
 * suite certify a file the host never loads.
 */
function manifestPanelEntry(): string {
  const manifest = JSON.parse(readFileSync(join(repoRoot, "orca-plugin.json"), "utf8")) as { contributes?: { panels?: { entry?: string }[] } };
  const entry = manifest.contributes?.panels?.[0]?.entry;
  assert.equal(typeof entry, "string", "the manifest names a panel entry");
  return String(entry);
}

// Both sides of the wire read these names from one constant, so renaming one keeps every test
// green while splitting anything else that reads the wire. The literals are written out here so
// a rename has to be a decision made in a test as well as in the source.
test("the panel and the worker are wired by the names they are meant to use", () => {
  assert.deepEqual(
    [...PANEL_REQUESTS].sort(),
    [
      "agent-profiles.agentChoices",
      "agent-profiles.bindCommand",
      "agent-profiles.botChoices",
      "agent-profiles.botInstall",
      "agent-profiles.createTeam",
      "agent-profiles.newTeamPreview",
      "agent-profiles.recheck",
      "agent-profiles.saveDocument",
      "agent-profiles.status",
      "agent-profiles.teamDocument",
      "agent-profiles.teamList",
      "agent-profiles.teamStatus",
    ].sort(),
    "the requests the panel may ask, by name",
  );
  assert.equal(TEAM_CHANGED_EVENT, "agent-profiles.teamChanged", "and the one event the worker posts after a save");
});

// The manifest is the only place the panel's address is written. `build.mjs` used to spell the
// bundle's output path a second time, so a manifest rename built a bundle the host never loads and
// left the fixture beside nothing; taking the address from the manifest is what makes the two
// unable to disagree. That also means renaming the manifest is now just a rename, so this is what
// keeps the derivation from quietly becoming a second spelling again.
test("the build takes the panel bundle's address from the manifest", () => {
  const build = readFileSync(join(repoRoot, "build.mjs"), "utf8");
  assert.match(build, /outfile:\s*PANEL_ENTRY\b/, "the panel bundle is written where the manifest says the panel lives");
  assert.doesNotMatch(
    build,
    /["']dist\/panel[^"']*["']/,
    "and build.mjs names no panel bundle path of its own, so it has no way to name the wrong one",
  );
});

// The size that ships is the size in `dist/`, not the size of a rebuild this file performs:
// a banner added to the panel target by the build would otherwise grow the shipped file with
// every test still green. `npm run test` does not build, so the bytes are only worth measuring
// once they are provably newer than the sources they came from, which is how the MCP server's
// bundle is already pinned.
test("the panel bundle that ships is a panel's bundle", () => {
  // 1 MiB is what one file may take in the browser sandbox (D37), and the way to blow it is to
  // import the schema into a panel: the validator and its zod are the worker's, and asking the
  // worker is what keeps this file a fraction of the budget.
  const entry = manifestPanelEntry();
  const built = join(repoRoot, entry);
  assert.ok(existsSync(built), `build before testing: ${built} is missing`);
  let newest = 0;
  let newestFile = "";
  for (const file of sourceFiles(join(repoRoot, "src"))) {
    const at = statSync(file).mtimeMs;
    if (at > newest) {
      newest = at;
      newestFile = file.slice(repoRoot.length);
    }
  }
  assert.ok(
    statSync(built).mtimeMs >= newest,
    `${entry} is older than ${newestFile}: run \`npm run build\` before \`npm run test\``,
  );

  const bytes = statSync(built).size;
  // Printed rather than hand-copied, so a quoted figure is a figure a run produced:
  // `APS_SIZE_REPORT=1 npm test`, the same report the other slices' gates give.
  if (process.env["APS_SIZE_REPORT"] !== undefined) {
    console.log(`size ${entry} (esm, orca external): ${bytes} bytes of the ${BROWSER_FILE_LIMIT_BYTES}-byte budget`);
  }
  assert.ok(bytes <= BROWSER_FILE_LIMIT_BYTES, `${entry} is ${bytes} bytes of the ${BROWSER_FILE_LIMIT_BYTES}-byte budget`);
  assert.ok(bytes < BROWSER_FILE_LIMIT_BYTES / 8, `${entry} should be a fraction of the budget, not all of it: ${bytes} bytes`);
  // Stated again where it is cheapest to read: the panel may import types from the schema, which
  // leave nothing behind, but one value import there - a default, a rule - drags the validator and
  // its zod into the file the renderer loads, and the size line above is what notices.
  const source = readFileSync(join(repoRoot, "src", "panel", "panel.tsx"), "utf8");
  assert.doesNotMatch(
    source,
    /^import \{[^}]*\} from "\.\.\/shared\/schema\.ts"/m,
    "the panel asks the worker to validate; importing the schema here would bundle it into the browser",
  );
  const bundle = readFileSync(built, "utf8");
  assert.match(bundle, /agent-profiles\.teamStatus/, "and it is really the panel that bundled");
  assert.doesNotMatch(bundle, /unrecognized_keys/, "the schema rules stayed where the validator runs");
});

// The aim. Orca gives a panel a focused workspace's id, branch and display name and no path of
// its own, and there is no open document to read a file from and no picker to choose one with,
// so a path somebody types is the one way this surface can be pointed at a team file. Three
// things are worth proving about it, and none of them is visible in a screenshot: the path
// travels with every request the screen makes including the write, clearing the box is how the
// plugin's own search comes back, and nothing about the aim survives the closing of the panel.
test("the path in the Team file box travels with every request the screen makes", async () => {
  // A save is made against a document, so this scenario hands the form one: without it the
  // panel would draw no field and there would be no write to follow.
  const opened: TeamDocumentAnswer = { state: "document", path: CHECKED_TEAM, text: validTeamText(), hash: "a".repeat(64) };
  const base: Record<string, unknown> = {
    ...answers(),
    [TEAM_DOCUMENT_REQUEST]: opened,
    [SAVE_DOCUMENT_REQUEST]: { status: "saved", team: CLEAN_TEAM } satisfies SetMemberResult,
    [BOT_INSTALL_REQUEST]: installConfirm({ bot: "lead-bot", listed: ownerBots(), memberCount: 2 }),
  };
  const seen = new Map<string, unknown[]>();
  const recording: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(base)) {
    recording[name] = (input: unknown) => {
      const bucket = seen.get(name) ?? [];
      bucket.push(structuredClone(input));
      seen.set(name, bucket);
      // An answer may itself be a function of the request, as the confirm is: the recorder's job is
      // to note the aim, not to hand the panel an answer that was never asked.
      return typeof value === "function" ? (value as (asked: unknown) => unknown)(input) : value;
    };
  }
  const view = await openPanel(recording as MockRequests);
  try {
    const path = "/project/chosen/my.team.json";
    await openFile(view, path);

    const lastAsked = (name: string): { target?: { path: string } } | undefined => (seen.get(name) ?? []).at(-1) as { target?: { path: string } } | undefined;
    for (const name of [STATUS_REQUEST, TEAM_STATUS_REQUEST]) {
      assert.equal(lastAsked(name)?.target?.path, path, `${name} has to be asked about the file on screen; it was asked with ${JSON.stringify(lastAsked(name))}`);
    }
    assert.ok(
      (seen.get(TEAM_LIST_REQUEST) ?? []).some((input) => (input as { target?: { path: string } } | undefined)?.target?.path === path),
      "the listing is asked about the file on screen, alongside checks of recent files",
    );

    // Save is the one write, and a write addressed to wherever the worker's own search
    // lands would edit a file this person is not looking at.
    await view.type(await teamNameBox(view), "Delivery, renamed", { replace: true });
    await pressInstall(view);
    await view.settled();
    const save = lastAsked(SAVE_DOCUMENT_REQUEST);
    assert.equal(save?.target?.path, path, "the save is addressed to the file on screen");

    // Before the press nothing was aimed. A request that always carried the field would make
    // every question an aimed one, and the search the worker runs unaided would never happen.
    const first = (seen.get(TEAM_STATUS_REQUEST) ?? [])[0] as { target?: unknown } | undefined;
    assert.deepEqual(first?.target, { path: CHECKED_TEAM }, "the explicitly opened file is the initial aim");

    // The one thing a panel keeps for the next one is the path of the last Open, and it is kept
    // in the plugin's own persisted state. Plugin storage is where no team fact goes at all, and
    // a remembered path is a path only: no bytes of the file travel with it. The files opened most
    // recently live beside it, and what joins them is the file the worker handed over - here the
    // one this mock reads for every aim.
    assert.deepEqual(Object.keys(view.persisted.storage), [], "and nothing about the aim reaches the plugin's storage");
    assert.deepEqual(
      view.persisted.plugin,
      { [panel.OPENED_TEAM_FILE_KEY]: "", [panel.RECENT_TEAM_FILES_KEY]: [] },
      "opening a file does not save it for the next panel",
    );
  } finally {
    await view.unmount();
  }
});

test("clearing the Team file box does not trigger an implicit search", async () => {
  const base: Record<string, unknown> = { ...answers() };
  const asked: unknown[] = [];
  const recording: Record<string, unknown> = {
    ...base,
    [TEAM_STATUS_REQUEST]: (input: unknown) => {
      asked.push(structuredClone(input));
      return CLEAN_TEAM;
    },
  };
  const view = await openPanel(recording as MockRequests);
  try {
    await openFile(view, "/project/chosen/my.team.json");
    assert.equal((asked.at(-1) as { target?: { path: string } })?.target?.path, "/project/chosen/my.team.json", "the aim is in force");

    // Clearing the box is the way back, and it has to be a press like any other: a panel that
    // kept the last aim it was ever given would leave a person unable to get the search back
    // without closing the sidebar.
    await showTab(view, "file");
    await view.type({ type: "Input", label: "Team file" }, "   ", { replace: true });
    const beforeBlank = asked.length;
    await view.press({ type: "Button", text: "Open" });
    await view.settled();
    assert.equal(asked.length, beforeBlank, "blank text does not request an unaided search");

    // Typing without pressing changes only the box. The screen answers the last press, so a
    // half-typed path cannot retarget the roster under somebody's cursor.
    const before = asked.length;
    await showTab(view, "file");
    await view.type({ type: "Input", label: "Team file" }, "/project/half-typed.team.json", { replace: true });
    await view.settled();
    assert.equal(asked.length, before, "and editing the box asks nothing until Open is pressed");
  } finally {
    await view.unmount();
  }
});

// A person standing in the panel has one lever: the box above these cards. An environment
// variable Orca strips from the worker before this process ever starts, and a command flag no
// panel can pass, are both instructions nobody here can follow - and the panel used to name the
// first of them twice. The CLI and the MCP server keep those sentences, because those surfaces
// really do have the flags; this one does not, so the screen has to say something somebody
// standing in front of it can actually do, and name the directory it really looked in.
test("the panel never tells a person to pull a lever this surface does not have", async () => {
  const unreachable = ["AGENT_PROFILES_TEAM", "--file", "--team"];
  // The bind command is the one thing on this screen a shell reads rather than the person standing
  // in front of it. The worker composes both lines, and the line that adds the tool names the flag
  // that starts the MCP server, which is no lever here. Both are set aside as whole strings only, so
  // the flag inside any other drawn sentence still fails this row, and the two checks below show
  // that the lines really are drawn and that this match is what spares them.
  const bind = bindAnswerFor(CLEAN_TEAM);
  const handed = bind.state === "ready" ? [bind.addCommand, bind.removeCommand] : [];
  /** Every lever the screen offers, counting none of the lines the worker handed over. */
  function levers(view: TestPanel): string[] {
    return unreachable.filter((lever) => drawn(view).some((text) => !handed.includes(text) && text.includes(lever)));
  }
  // The three screens that used to reach for a variable or a flag: the card with nothing in it,
  // the body with no team to draw, and the card that found two candidates and will not guess.
  const noListing: TeamList = { files: [], searchedFrom: "/project/work" };
  const screens = [
    answers(),
    answers({ [TEAM_STATUS_REQUEST]: { state: "none", searchedFrom: "/project/work" }, [TEAM_LIST_REQUEST]: noListing }),
    answers({ [TEAM_STATUS_REQUEST]: { state: "ambiguous", dir: "/project/work", names: ["one.team.json", "two.team.json"] }, [TEAM_LIST_REQUEST]: noListing }),
  ];
  for (const requests of screens) {
    const view = await openPanel(requests);
    try {
      assert.deepEqual(levers(view), [], `the screen offers a lever no panel can pass; it drew ${drawn(view).join(" | ")}`);
    } finally {
      await view.unmount();
    }
  }

  // The set-aside is narrow rather than a curtain. Both lines are drawn on the screen that holds a
  // team, so something had to spare them, and the flag survives in a sentence the worker did not
  // compose: this one comes from the card that found no text to fill the form from.
  const shown = await openPanel(answers());
  try {
    const onScreen = drawn(shown);
    for (const line of handed) {
      assert.ok(onScreen.includes(line), `the worker's own line is drawn whole, so the whole-string match is what spares it; it drew ${onScreen.join(" | ")}`);
    }
    assert.ok(handed.some((line) => line.includes("--team")), "what is spared is the text that carries the banned flag, or the match proves nothing");
  } finally {
    await shown.unmount();
  }
  const namedElsewhere = await openPanel(answers({
    [TEAM_DOCUMENT_REQUEST]: { state: "unavailable", reason: "no text was read from the file, so pass --team to name another one", team: CLEAN_TEAM } satisfies TeamDocumentAnswer,
  }));
  try {
    assert.deepEqual(levers(namedElsewhere), ["--team"], "the same flag in a sentence the worker did not hand over still fails this row");
  } finally {
    await namedElsewhere.unmount();
  }

  // And the advice that replaces them is about this surface and this directory.
  const none = await openPanel(answers({ [TEAM_STATUS_REQUEST]: { state: "none", searchedFrom: "/project/work" }, [TEAM_LIST_REQUEST]: { files: [], searchedFrom: "/project/work" } }));
  try {
    const onScreen = drawn(none).join(" | ");
    assert.ok(onScreen.includes("Team file box"), `the advice names the one control that works here; it drew ${onScreen}`);
    assert.ok(onScreen.includes("/project/work"), `and it names the directory the search actually walked up from; it drew ${onScreen}`);
  } finally {
    await none.unmount();
  }
});

/** The empty states on the screen that carry this sentence as their description. */
function noTeamFileStates(view: TestPanel): TestElement[] {
  return view.findAll({ type: "EmptyState" }).filter((element) => element.props["description"] === panel.NO_TEAM_FILE_SENTENCE);
}

test("every state that is not absence keeps its own message, and none of them says this one", async () => {
  // The refusal paths are the ones a reader would confuse with absence: a directory the walk could
  // not open, a file that is not JSON, a file the shape rules refuse. Each keeps the sentence the
  // state established, and `none`'s sentence must not leak into any of them.
  const notAbsence: [string, TeamAnswer][] = [
    ["unlistable", { state: "unlistable", dir: "/project/work" }],
    ["unreadable", { state: "unreadable", path: "/project/work/broken.team.json", origin: "working directory", failure: "the file could not be read", cause: "not readable" }],
    ["invalid", { state: "invalid", path: "/project/work/broken.team.json", origin: "working directory", failure: "the file is not valid JSON" }],
    ["refused", { state: "refused", path: "/project/work/broken.team.json", origin: "working directory", failure: "the shape rules refused this file" }],
    ["ambiguous", { state: "ambiguous", dir: "/project/work", names: ["one.team.json", "two.team.json"] }],
  ];
  for (const [state, answer] of notAbsence) {
    const view = await openPanel(answers({ [TEAM_STATUS_REQUEST]: answer }));
    try {
      assert.equal(
        noTeamFileStates(view).length,
        0,
        `"${state}" is not absence and may not draw the no-team-file sentence; it drew ${JSON.stringify(drawn(view))}`,
      );
    } finally {
      await view.unmount();
    }
  }
});

test("the panel and the worker agree on one host, through the real handlers", async () => {
  const tree = tempTree("agent-profiles-panel-");
  const before = process.env["AGENT_PROFILES_TEAM"];
  try {
    const file = tree.write("team.team.json", validTeamText());
    process.env["AGENT_PROFILES_TEAM"] = file;
    const host = mockHost();
    const mounted = await mountWorker(worker, { host });
    const view = await mount(panel, { host, persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: file } } });
    try {
      await chooseInitialTeam(view, file);
      assert.ok(drawn(view).includes("Test team"), "the panel drew the team the worker read from disk");
      await showTab(view, "members");
      // The picker offers the members the file holds, and the editor below it holds the one the
      // picker stands on - the first, until somebody moves it. Its three switches are the file's own
      // `enabled`, `pinned` and `writes`; the roster writes nothing, so this is the only place they exist.
      assert.deepEqual(
        memberChoices(view).map((option) => option.label),
        ["Engineer", "Reviewer"],
        "the picker offers the members the file holds, in the file's order",
      );
      assert.deepEqual(
        view.findAll({ type: "Switch" }).map((element) => element.label),
        ["Enabled", "Pinned", "Can write files"],
        "the member on screen carries its three switches, and no other member carries any",
      );
      assert.deepEqual(view.refusals, [], "the panel asked only what a panel may ask");

      await view.toggle({ type: "Switch", label: "Enabled" });
      await view.press({ type: "Button", text: /^Install/ });
      await view.settled();
      assert.ok(
        drawn(view).some((text) => text.includes("writes no files")),
        "under the plugin-check guard the worker writes nothing, and says so to the panel",
      );
      assert.equal(readFileSync(file, "utf8"), validTeamText(), "and the file on disk is the file that went in");
      assert.ok(
        mounted.posts.some((post) => post.event === "agent-profiles.teamChanged") === false,
        "a refused change posts nothing, so no panel is told to re-read a file that did not change",
      );
    } finally {
      await view.unmount();
      await mounted.deactivate();
    }
  } finally {
    if (before === undefined) delete process.env["AGENT_PROFILES_TEAM"];
    else process.env["AGENT_PROFILES_TEAM"] = before;
    tree.remove();
  }
});

// The status line, the MCP server and an open panel all describe one file, so the answer a
// panel gets has to be what the disk holds when it asks. A team built once per activation
// would pass every test that mounts a worker and never touches the file again, which is what
// this file did until this test; the `teamChanged` post and the Reload press below are what force
// a second answer out of the same activation.
test("a panel that stayed open across a save shows the file as it is now", async () => {
  const tree = tempTree("agent-profiles-panel-");
  const before = process.env["AGENT_PROFILES_TEAM"];
  try {
    const file = tree.write("team.team.json", validTeamText());
    process.env["AGENT_PROFILES_TEAM"] = file;
    const host = mockHost();
    const mounted = await mountWorker(worker, { host });
    const view = await mount(panel, { host, persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: file } } });
    try {
      await chooseInitialTeam(view, file);
      assert.ok(
        drawn(view).some((text) => text.includes("Writes the change, runs the tests and pushes the branch.")),
        "the panel first draws what the file said when it opened",
      );

      // Somebody else edits the file while the panel is open: another window, a git checkout,
      // or the MCP server. Asking the worker anything must answer from that text.
      writeFileSync(file, validTeamText().replace("Writes the change, runs the tests and pushes the branch.", "Writes the change on the ci box."), "utf8");
      // Two ways a person finds out, and both have to land on the file: the worker's own
      // `teamChanged` post, which is what any save sends to every open panel, and the Refresh
      // button, which re-asks from the panel side.
      await view.post(TEAM_CHANGED_EVENT, { path: file, reason: "saved" });
      await view.settled();
      assert.ok(
        drawn(view).some((text) => text.includes("Writes the change on the ci box.")),
        "the post alone brings the open panel to the file as it now stands",
      );

      await view.press({ type: "Button", text: "Reload" });
      await view.settled();

      assert.ok(
        drawn(view).some((text) => text.includes("Writes the change on the ci box.")),
        "and so does a re-ask: the open panel shows the edited line, not the team the activation first read",
      );
      assert.ok(
        !drawn(view).some((text) => text.includes("runs the tests and pushes the branch.")),
        "and the text that is no longer in the file has left the screen",
      );
    } finally {
      await view.unmount();
      await mounted.deactivate();
    }
  } finally {
    if (before === undefined) delete process.env["AGENT_PROFILES_TEAM"];
    else process.env["AGENT_PROFILES_TEAM"] = before;
    tree.remove();
  }
});

// A file the shape rules refused is the state D53 exists for, and the one thing this panel may
// never do is present it as a healthy team. `teamStatus` carries the refused file's `path` beside
// its `failure`, so a predicate that trusts `path` alone draws the entire body, green "No
// problems" included, and the line naming the key never reaches the screen. This drives the real
// worker and the real panel over a file carrying one unknown key.
test("a file the shape rules refused is shown as refused, and nothing on it says healthy", async () => {
  const tree = tempTree("agent-profiles-panel-");
  const before = process.env["AGENT_PROFILES_TEAM"];
  try {
    const team = validTeam();
    const members = team["members"] as Record<string, unknown>[];
    members[0]!["futureField"] = "a key this version has never heard of";
    const file = tree.write("refused.team.json", `${JSON.stringify(team, null, 2)}\n`);
    process.env["AGENT_PROFILES_TEAM"] = file;
    const host = mockHost();
    const mounted = await mountWorker(worker, { host });
    const view = await mount(panel, { host, persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: file } } });
    try {
      await chooseInitialTeam(view, file);
      const onScreen = drawn(view);

      // The refusal in the worker's own words, naming the key. This is the assertion that dies
      // if the failure line stops being drawn, which is how the state went unnoticed at all.
      assert.ok(
        onScreen.some((text) => text.includes("futureField") && /unrecognized key/i.test(text)),
        `the panel shows the line naming the key the file could not be read with; it drew ${JSON.stringify(onScreen)}`,
      );
      assert.ok(
        onScreen.some((text) => text.includes("refused.team.json")),
        "and it says which file it refused, so the person knows which one to open",
      );

      const callouts = view.findAll({ type: "Callout" });
      assert.ok(callouts.length > 0, "the refusal is drawn as a callout of its own");
      assert.deepEqual(
        callouts.map((element) => [element["role"], element.props["tone"]]),
        [["note", "danger"]],
        "and it is the only callout on the screen: no success callout may stand over a refused file",
      );
      assert.deepEqual(
        callouts.map((element) => element.label),
        ["This file doesn't match the team format"],
        "and the one callout drawn is the refusal itself",
      );
      for (const healthy of [
        "No problems",
        "The structure rules found nothing in this file.",
      ]) {
        assert.ok(!onScreen.includes(healthy), `a refused file never draws the healthy line "${healthy}"`);
      }
      assert.deepEqual(
        view.findAll({ type: "Switch" }),
        [],
        "and no member is offered for a team nobody validated",
      );
    } finally {
      await view.unmount();
      await mounted.deactivate();
    }
  } finally {
    if (before === undefined) delete process.env["AGENT_PROFILES_TEAM"];
    else process.env["AGENT_PROFILES_TEAM"] = before;
    tree.remove();
  }
});

// A panel that recovered must not go on saying it is degraded. Every line `ask()` records names a
// request `load()` is about to ask again, so a retry settles the question the line was asking.
test("a panel whose worker answered again stops saying it could not answer", async () => {
  let asked = 0;
  const view = await openPanel(
    answers({
      [TEAM_STATUS_REQUEST]: () => {
        asked += 1;
        if (asked === 1) throw new Error("the worker has not started yet");
        return CLEAN_TEAM;
      },
    }),
  );
  try {
    const degraded = view
      .findAll({ type: "Callout" })
      .filter((element) => element.props["tone"] === "danger");
    assert.ok(degraded.length >= 1, "a request that failed is named on the screen while nothing has answered it since");
    assert.ok(
      drawn(view).some((text) => text.includes("agent-profiles.teamStatus: the worker has not started yet")),
      "named by request and by the reason the host gave",
    );

    await view.press({ type: "Button", text: "Reload" });
    await view.settled();

    assert.deepEqual(
      view.findAll({ type: "Callout" }).filter((element) => element.props["tone"] === "danger"),
      [],
      "once that same request answers, the panel stops claiming it is degraded",
    );
    assert.ok(asked >= 2, "the refresh really did ask the worker again");
    assert.ok(drawn(view).includes("Delivery"), "and the team it can now see is drawn");
  } finally {
    await view.unmount();
  }
});

test("the panel's count is the worker's count, not the panel's own", async () => {
  // The count is one quantity: `WorkerStatus.problems`. The digit beside the panel's words and the
  // problem lines it lists are the same list read twice, so a screen that numbers problems it never
  // lists is saying a number the answer does not show. A directory the walk cannot list is where
  // the property bites: the worker counts that read failure, and the screen carries the line.
  const tree = tempTree("agent-profiles-count-");
  const before = { team: process.env["AGENT_PROFILES_TEAM"], check: process.env["ORCA_PLUGIN_CHECK"] };
  let view: TestPanel | undefined;
  let mounted: Awaited<ReturnType<typeof mountWorker>> | undefined;
  const walkedFrom = process.cwd();
  try {
    tree.write("keep", "");
    tree.write("unlistable/keep", "");
    // Enterable but not listable: a mode of 0o000 would stop the walk entering at all, and the
    // worker would report a different state than the one this test is about.
    chmodSync(join(tree.dir, "unlistable"), 0o100);
    delete process.env["AGENT_PROFILES_TEAM"];
    // The guard keeps the real worker off the stable copy and off any child process; the walk
    // through this tree is still real, which is the half under test here.
    process.env["ORCA_PLUGIN_CHECK"] = "1";
    process.chdir(join(tree.dir, "unlistable"));
    const host = mockHost();
    mounted = await mountWorker(worker, { host });
    const said = await mounted.request(STATUS_REQUEST, undefined);
    view = await openPanel(answers({ [STATUS_REQUEST]: said, [TEAM_STATUS_REQUEST]: said.team }));
    await view.settled();
    const numbered = drawn(view).filter((each) => /^\d+ problems?$/.test(each));
    assert.equal(numbered.length, 1);
    const digit = Number((numbered[0] ?? "0").split(" ")[0]);
    assert.equal(digit, said.problems.length);
    assert.equal(view.findAll({ type: "Row" }).filter((element) => (element.key ?? "").startsWith("blocking.")).length, digit);
  } finally {
    if (view !== undefined) await view.unmount();
    if (mounted !== undefined) await mounted.deactivate();
    if (before.team === undefined) delete process.env["AGENT_PROFILES_TEAM"];
    else process.env["AGENT_PROFILES_TEAM"] = before.team;
    if (before.check === undefined) delete process.env["ORCA_PLUGIN_CHECK"];
    else process.env["ORCA_PLUGIN_CHECK"] = before.check;
    try {
      chmodSync(join(tree.dir, "unlistable"), 0o755);
    } catch {
      // The directory is the test's own; if it is not there, there is nothing to restore.
    }
    process.chdir(walkedFrom);
    tree.remove();
  }
});


// ---------------------------------------------------------------------------
// The shell: what the header owns, the three tabs a team is read through, and the file's own
// setup. The panel draws no CSS of its own, so these are claims about the host's components and
// the presses they carry: a header the person cannot read, a tab that cannot be reached, or a
// file row that cannot be pressed is a shell that does not work, whatever words are on it.
// ---------------------------------------------------------------------------

test("the header holds the team's name, the one badge the check earned, and the presses the screen owns", async () => {
  const view = await openPanel(answers());
  try {
    assert.equal(
      view.find({ type: "Heading" })?.text,
      "Delivery",
      "the heading is the team's own name, which is what tells a person which file they are looking at",
    );
    assert.equal(view.findAll({ type: "Badge" }).length, 1, "the header carries one badge, not one per thing the check had to say");
    const solid = view.findAll({ type: "Button" }).filter((button) => button.props["variant"] === "solid");
    assert.deepEqual(
      solid.map((button) => button.text),
      ["Install to bot"],
      "Install to bot is the only solid button on the screen, which is what makes it the thing a person finds first",
    );
    const outline = view.findAll({ type: "Button" }).filter((button) => button.props["variant"] === "outline").map((button) => button.text);
    assert.ok(outline.includes("New team"), "the header offers the start screen");
    assert.deepEqual(
      view.findAll({ type: "IconButton" }).map((button) => String(button.props["label"])),
      ["File & setup"],
      "the shortcut to File & setup is the one icon-only press in the header",
    );
    assert.ok(outline.includes("Discard changes"), `Discard changes stands beside Install to bot; the outline buttons are ${outline.join(", ")}`);
    assert.ok(outline.includes("Reload"), `Reload carries its word, so it reads as a button; the outline buttons are ${outline.join(", ")}`);
    assert.equal(
      view.find({ type: "Button", text: "Reload" })?.props["tooltip"],
      "Re-read the team file and re-check it",
      "the one re-read button says it does both, so nobody hunts for a second one",
    );
  } finally {
    await view.unmount();
  }
});

// ---------------------------------------------------------------------------
// The button theme. `src/shared/button-theme.ts` names the two styles every press carries, and
// these are the claims that make the screen read as one website-like theme rather than a pile of
// controls: no button is drawn outside the two styles, and the only filled one is the write the
// screen is asking for. A button the host draws with its own default, or filled by accident, is
// the all-black button this section exists to keep off the owner's screen.
// ---------------------------------------------------------------------------

/** The style a drawn press carries: the theme's two, or null when it carries neither. */
function styleOf(button: TestElement): ButtonStyle | null {
  return buttonStyleOf({
    variant: button.props["variant"] as ButtonProps["variant"],
    tone: button.props["tone"] as ButtonProps["tone"],
  });
}

/** What a person reads on a press: its words, or the label an icon-only press carries. */
function pressName(button: TestElement): string {
  return button.text !== "" ? button.text : String(button.label ?? button.type);
}

/** Every press on the screen: the words of the `Button`s and the labels of the icon-only ones. */
function drawnPresses(view: TestPanel): TestElement[] {
  return [...view.findAll({ type: "Button" }), ...view.findAll({ type: "IconButton" })];
}

/** The presses on the screen that the theme fills, by name. */
function filledPresses(view: TestPanel): string[] {
  return drawnPresses(view).filter((button) => styleOf(button) === "primary").map(pressName);
}

test("every press the panel draws carries one of the two button styles", async () => {
  const view = await openPanel(answers());
  try {
    const names: string[] = [];
    for (const tab of TABS) {
      assert.equal(await showTab(view, tab), true, `the ${tab} tab is reachable`);
      for (const button of drawnPresses(view)) {
        const name = pressName(button);
        assert.notEqual(
          styleOf(button),
          null,
          `${name}, drawn on the ${tab} tab, carries variant ${String(button.props["variant"] ?? "none")} and tone ${String(button.props["tone"] ?? "none")}, which is neither of the two styles the button theme names`,
        );
        if (!names.includes(name)) names.push(name);
      }
    }
    // The sweep is only worth what it saw: a screen that drew nothing would carry no style at all.
    for (const expected of ["Install to bot", "Discard changes", "Reload", "File & setup", "Open"]) {
      assert.ok(names.includes(expected), `the sweep drew no ${expected} press on any tab, so it checked less than it claims; it drew ${names.join(", ")}`);
    }
  } finally {
    await view.unmount();
  }
});

test("one press holds the fill on every tab, and it is the write the panel offers", async () => {
  const view = await openPanel(answers());
  try {
    for (const tab of TABS) {
      assert.equal(await showTab(view, tab), true, `the ${tab} tab is reachable`);
      assert.deepEqual(
        filledPresses(view),
        ["Install to bot"],
        `the ${tab} tab fills exactly the panel's one write, so nothing competes with it; it filled ${filledPresses(view).join(", ") || "nothing"}`,
      );
    }
  } finally {
    await view.unmount();
  }
});

test("no press on any tab is labelled Save, because Install is the panel's one write", async () => {
  // The screen once drew a Save beside the install, and the owner had to order the two writes
  // for themselves. Install carries the whole write now, so the word stays off every control:
  // a second press with a save's name on it would put that choice back in the owner's way.
  const view = await openPanel(answers());
  try {
    const names: string[] = [];
    for (const tab of TABS) {
      assert.equal(await showTab(view, tab), true, `the ${tab} tab is reachable`);
      for (const button of drawnPresses(view)) {
        const name = pressName(button);
        assert.ok(
          !/^Save(\s|$)/.test(name),
          `the ${tab} tab draws a press labelled "${name}"; Install is the panel's only write, so no press may be a second Save`,
        );
        if (!names.includes(name)) names.push(name);
      }
    }
    // The sweep only earns its claim if it saw the live screen: a panel that drew no presses
    // would carry no Save either, and mean nothing by it.
    assert.ok(names.includes("Install to bot"), `the sweep saw the screen's own write; it drew ${names.join(", ")}`);
  } finally {
    await view.unmount();
  }
});

test("the start screen's create press is outlined", async () => {
  const open = await openPanel(answers());
  try {
    await open.press({ type: "Button", text: "New team" });
    await open.settled();
    const create = open.find({ type: "Button", text: "Create team" });
    assert.ok(create !== null, "open, the section draws the press that creates a team");
    assert.equal(styleOf(create), "secondary");
    assert.equal(open.find({ type: "Button", text: "Install to bot" }), null);
  } finally {
    await open.unmount();
  }
});

test("the install confirm takes the fill, and Install steps back until it is answered", async () => {
  const view = await openPanel(
    answers({
      // The press only stands ready over a document it could save, so this screen is handed one.
      [TEAM_DOCUMENT_REQUEST]: {
        state: "document",
        path: CHECKED_TEAM,
        text: validTeamText(),
        hash: "a".repeat(64),
      } satisfies TeamDocumentAnswer,
      [BOT_INSTALL_REQUEST]: installConfirm({ bot: "lead-bot", listed: ownerBots(), memberCount: 2 }),
    }),
  );
  try {
    await view.press({ type: "Button", text: /^Install/ });
    await view.settled();
    const confirm = view.find({ type: "Button", text: "Confirm" });
    assert.ok(confirm !== null, "pressing Install drew the confirm a person answers");
    assert.deepEqual(
      filledPresses(view),
      ["Confirm"],
      `while the confirm stands it is the next thing to do, so it holds the fill alone; it filled ${filledPresses(view).join(", ") || "nothing"}`,
    );
    const install = installButton(view);
    assert.ok(install !== null, "the Install press stays on screen while its confirm is open");
    assert.equal(styleOf(install), "secondary", "and it steps back to outlined, so the confirm is the one filled press of that card");
    const cancel = view.find({ type: "Button", text: "Cancel" });
    assert.ok(cancel !== null, "the confirm offers a way out that writes nothing");
    assert.equal(styleOf(cancel), "secondary", "and the way out is outlined, so it cannot be mistaken for the press that writes");
  } finally {
    await view.unmount();
  }
});

// The header's one re-read, and where the section that starts a team lives. The header used to
// carry two buttons that asked two questions a person had to order for themselves, and a "New team"
// button beside a Save whose file it had nothing to do with.
test("the one Reload press runs the check and then asks the screen's own questions again", async () => {
  const asked: string[] = [];
  const view = await openPanel({
    ...answers(),
    [RECHECK_REQUEST]: () => {
      asked.push("recheck");
      return statusForTeam(CLEAN_TEAM);
    },
    [TEAM_DOCUMENT_REQUEST]: () => {
      asked.push("document");
      return { state: "unavailable", reason: "this scenario hands over no text", team: CLEAN_TEAM } satisfies TeamDocumentAnswer;
    },
  });
  try {
    asked.length = 0;
    await view.press({ type: "Button", text: "Reload" });
    await view.settled();
    assert.deepEqual(
      asked,
      ["recheck", "document"],
      "the check runs against the file before the screen asks what the file says, so the badge's number and the fields are one reading of one file",
    );
  } finally {
    await view.unmount();
  }
});
test("a Reload whose check failed still says the check failed", async () => {
  // `load` clears the lines naming a request it is about to ask again. The check is not one of
  // them, so a check that failed has to outlive the re-read that follows it: a screen that redrew
  // the team and dropped the line would read as a file whose check had simply passed.
  let checks = 0;
  const view = await openPanel({
    ...answers(),
    [RECHECK_REQUEST]: () => {
      checks += 1;
      if (checks === 1) throw new Error("the check could not run");
      return statusForTeam(CLEAN_TEAM);
    },
  });
  try {
    await view.press({ type: "Button", text: "Reload" });
    await view.settled();
    assert.ok(
      drawn(view).some((text) => text.includes(`${RECHECK_REQUEST}: the check could not run`)),
      `the failed check is named on the screen; it drew ${drawn(view).join(" | ")}`,
    );
    await view.press({ type: "Button", text: "Reload" });
    await view.settled();
    assert.ok(
      !drawn(view).some((text) => text.includes("the check could not run")),
      "and the line goes once the same press finds the check answering",
    );
  } finally {
    await view.unmount();
  }
});

test("Reload shows progress, success, and failed checks or reads", async () => {
  let release: ((status: WorkerStatus) => void) | undefined;
  let checks = 0;
  let failDocument = false;
  const view = await openPanel({
    ...answers(),
    [RECHECK_REQUEST]: () => {
      checks += 1;
      if (checks === 1) return new Promise<WorkerStatus>((resolve) => { release = resolve; });
      if (checks <= 3) throw new Error("the check could not run");
      if (checks === 4) return worker.statusFrom({ state: "checkFailed", failure: "the check crashed" }, [], []);
      return statusForTeam(CLEAN_TEAM);
    },
    [TEAM_DOCUMENT_REQUEST]: () => {
      if (failDocument) throw new Error("the file could not be read");
      return { state: "document", path: CHECKED_TEAM, text: validTeamText(), hash: "a".repeat(64) } satisfies TeamDocumentAnswer;
    },
  });
  try {
    const pressing = view.press({ type: "Button", text: "Reload" });
    for (let attempt = 0; attempt < 100 && release === undefined; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.ok(release, "the check is in flight");
    assert.ok(drawn(view).includes("Reloading..."));
    assert.equal(view.find({ type: "Button", text: "Reload" })?.disabled, true);
    assert.equal(view.find({ type: "Button", text: "New team" })?.disabled, true);
    release(statusForTeam(CLEAN_TEAM));
    await pressing;
    await view.settled();
    assert.ok(drawn(view).includes("Reloaded."));

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await view.press({ type: "Button", text: "Reload" });
      await view.settled();
      assert.ok(drawn(view).includes("Reload finished with issues."));
      assert.ok(drawn(view).some((line) => line.includes("the check could not run")));
      assert.ok(!drawn(view).includes("Reloaded."));
    }
    await view.press({ type: "Button", text: "Reload" });
    await view.settled();
    assert.ok(drawn(view).includes("Reload finished with issues."));
    assert.ok(drawn(view).some((line) => line.includes("the check crashed")));

    failDocument = true;
    await view.press({ type: "Button", text: "Reload" });
    await view.settled();
    assert.ok(drawn(view).includes("Reload finished with issues."));
    assert.ok(drawn(view).some((line) => line.includes("the file could not be read")));
    failDocument = false;
    await view.press({ type: "Button", text: "Reload" });
    await view.settled();
    assert.ok(drawn(view).includes("Reloaded."));
    assert.ok(!drawn(view).some((line) => line.includes("the file could not be read")));
  } finally {
    release?.(statusForTeam(CLEAN_TEAM));
    await view.unmount();
  }
});

test("New team replaces the team view", async () => {
  const view = await openPanel(
    answers({
      [TEAM_DOCUMENT_REQUEST]: { state: "document", path: CHECKED_TEAM, text: validTeamText(), hash: "a".repeat(64) } satisfies TeamDocumentAnswer,
    }),
  );
  try {
    await view.press({ type: "Button", text: "New team" });
    await view.settled();
    assert.ok(view.find({ type: "Select", label: "Preset" }));
    assert.equal(view.find({ type: "Tabs" }), null);
  } finally {
    await view.unmount();
  }
});
test("every row the panel draws can give way in a narrow panel", async () => {
  // A row that cannot wrap pushes its second control past the edge of a narrow panel, which is how
  // the owner found the form unreadable. The claim is about the props the host lays out from.
  for (const requests of [answers(), answers({ [TEAM_STATUS_REQUEST]: BROKEN_TEAM })]) {
    const view = await openPanel(requests);
    try {
      for (const which of TABS) {
        if (!(await showTab(view, which))) continue;
        const rows = propsOfType(view, "Row");
        assert.ok(rows.length >= 3, `the screen has to draw rows for this to mean anything; the ${which} tab drew ${String(rows.length)}`);
        for (const row of rows) {
          assert.equal(row["wrap"], true, `a row on the ${which} tab cannot wrap; it carried ${JSON.stringify(row)}`);
        }
      }
    } finally {
      await view.unmount();
    }
  }
});

test("the team is read through three tabs, and the members tab counts the roster the worker answered with", async () => {
  const view = await openPanel(answers());
  try {
    assert.deepEqual(
      view.findAll({ type: "Tab" }).map((tab) => String(tab.props["label"])),
      ["Team", "Members (2)", "File & setup"],
      "the count in the members tab is the roster on screen, so a person can see how big the team is before opening it",
    );
    assert.equal(view.valueOf({ type: "Tabs" }), "team", "a panel that opens starts on the team, not on its file");
  } finally {
    await view.unmount();
  }
});

test("a file nobody could read keeps File & setup reachable and the roster's tab shut", async () => {
  const broken: readonly (readonly [string, TeamAnswer])[] = [
    ["unreadable", { state: "unreadable", path: "/project/work/broken.team.json", origin: "working directory", failure: "the file could not be read", cause: "not readable" }],
    ["invalid", { state: "invalid", path: "/project/work/broken.team.json", origin: "working directory", failure: "the file is not JSON" }],
    ["refused", { state: "refused", path: "/project/work/broken.team.json", origin: "working directory", failure: "the shape rules refused this file" }],
  ];
  for (const [state, answer] of broken) {
    const view = await openPanel(answers({ [TEAM_STATUS_REQUEST]: answer }));
    try {
      const tabs = view.findAll({ type: "Tab" });
      assert.deepEqual(
        tabs.map((tab) => [String(tab.props["label"]), tab.disabled === true]),
        [["Team", false], ["Members (0)", true], ["File & setup", false]],
        `a ${state} file has no team to edit, so the Members tab is shut and the file's own tab is open; the Team tab is not, because the section that starts a team lives there and a broken file is when a person wants one`,
      );
      assert.equal(view.valueOf({ type: "Tabs" }), "file", `the ${state} screen opens on the one tab that can still help`);
      assert.notEqual(view.find({ type: "Input", label: "Team file" }), null, "and the box that names another file is on screen without anyone hunting for it");
      assert.ok(
        drawn(view).some((text) => text.includes("broken.team.json")),
        `the ${state} screen says which file it could not use, in the path the worker answered with`,
      );
      // The Team tab is the one tab that no longer shuts beside a broken file: it holds the section
      // that starts a team, and a file nobody can use is exactly when a person reaches for it. It
      // still draws no fields, because a file nobody read has no team to fill them from.
      assert.equal(await showTab(view, "team"), true, `the ${state} screen's Team tab can be stood on`);
      assert.equal(view.find({ type: "Input", label: "Name" }), null, "and the tab offers no team fields beside a file nobody read");
      assert.ok(view.find({ type: "Button", text: "New team" }));
    } finally {
      await view.unmount();
    }
  }
});

test("the folder button moves the screen to the file's own setup", async () => {
  const view = await openPanel(answers());
  try {
    assert.equal(view.find({ type: "Input", label: "Team file" }), null, "the box is not drawn while the person is on the team");
    await view.press({ type: "IconButton", label: "File & setup" });
    await view.settled();
    assert.notEqual(view.find({ type: "Input", label: "Team file" }), null, "one press from the header stands the person on File & setup");
  } finally {
    await view.unmount();
  }
});

test("a choice from the found team files opens the file it names, and Enter in the box does the same", async () => {
  const other = "/project/work/other.team.json";
  const asked: unknown[] = [];
  const view = await openPanel(
    answers({
      [TEAM_LIST_REQUEST]: { current: CHECKED_TEAM, dir: "/project/work", files: [CHECKED_TEAM, other] },
      [TEAM_STATUS_REQUEST]: (input: unknown) => {
        asked.push(structuredClone(input));
        return CLEAN_TEAM;
      },
    }),
  );
  try {
    // Choosing a file from the picker is the same act as typing its path and pressing Open; a
    // listing a person can read but not choose leaves the file they want unopenable.
    assert.equal(await showTab(view, "file"), true, "the listing is on File & setup");
    await chooseFile(view, other);
    assert.equal((asked.at(-1) as { target?: { path: string } })?.target?.path, other, "choosing the file aimed the screen at it");
    assert.equal(view.valueOf({ type: "Tabs" }), "team", "and the screen lands on the team that file holds, not on the picker it was chosen from");
    await showTab(view, "file");
    assert.equal(view.valueOf({ type: "Input", label: "Team file" }), other, "the box shows the file the press settled on, as though it had been typed");

    // Enter is the same press as the button beside the box.
    await showTab(view, "file");
    await view.type({ type: "Input", label: "Team file" }, CHECKED_TEAM, { replace: true, submit: true });
    await view.settled();
    assert.equal((asked.at(-1) as { target?: { path: string } })?.target?.path, CHECKED_TEAM, "Enter in the box aimed the screen too, with no button to find");
  } finally {
    await view.unmount();
  }
});

test("opening a file from the listing carries no half-typed text with it", async () => {
  const other = "/project/work/other.team.json";
  const asked: unknown[] = [];
  const view = await openPanel(
    answers({
      [TEAM_LIST_REQUEST]: { current: CHECKED_TEAM, dir: "/project/work", files: [CHECKED_TEAM, other] },
      [TEAM_STATUS_REQUEST]: (input: unknown) => {
        asked.push(structuredClone(input));
        return CLEAN_TEAM;
      },
    }),
  );
  try {
    await showTab(view, "file");
    await view.type({ type: "Input", label: "Team file" }, "/project/work/half-typed.team.json", { replace: true });
    await chooseFile(view, other);
    assert.equal((asked.at(-1) as { target?: { path: string } })?.target?.path, other, "the choice asked about the file, not about the text beside it");
    await showTab(view, "file");
    assert.equal(view.valueOf({ type: "Input", label: "Team file" }), other, "and the box holds the file that was opened, not what was left typed in it");
  } finally {
    await view.unmount();
  }
});

test("the picker offers only the files the worker listed, and choosing one opens it", async () => {
  const dir = "/project/work";
  const listed = `${dir}/listed.team.json`;
  const remembered = `${dir}/remembered.team.json`;
  const asked: unknown[] = [];
  const view = await openPanel(
    answers({
      [TEAM_LIST_REQUEST]: { current: listed, dir, files: [listed] },
      [TEAM_STATUS_REQUEST]: (input: unknown) => {
        asked.push(structuredClone(input));
        return CLEAN_TEAM;
      },
    }),
    { persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: CHECKED_TEAM, [panel.RECENT_TEAM_FILES_KEY]: [remembered, listed] } } },
  );
  try {
    assert.equal(await showTab(view, "file"), true, "File & setup is reachable in every state");
    const choices = fileChoices(view);
    assert.deepEqual(
      choices.map((option) => option.value),
      [listed],
      "old saved paths do not join the worker's listing",
    );
    assert.deepEqual(
      choices.map((option) => option.label),
      ["listed.team.json"],
      "each file is named by its own name, which is what a person scans a picker by",
    );
    await chooseFile(view, listed);
    assert.equal(
      (asked.at(-1) as { target?: { path: string } })?.target?.path,
      listed,
      "choosing the listed file opens it",
    );
  } finally {
    await view.unmount();
  }
});

test("a path the worker refused to open does not join the files opened most recently", async () => {
  const dir = "/project/work";
  const refused = `${dir}/notes.json`;
  const view = await openPanel(
    answers({
      [TEAM_LIST_REQUEST]: { dir, files: [], aimed: { path: refused, listed: false, reason: "not a team file name" } },
      [TEAM_DOCUMENT_REQUEST]: { state: "unavailable", reason: "the worker read no bytes for that path", team: CLEAN_TEAM } satisfies TeamDocumentAnswer,
    }),
  );
  try {
    await openFile(view, refused);
    assert.deepEqual(
      view.persisted.plugin,
      { [panel.OPENED_TEAM_FILE_KEY]: "", [panel.RECENT_TEAM_FILES_KEY]: [] },
      "the refused path is not saved",
    );
    assert.ok(
      drawn(view).some((text) => text.includes(refused)),
      "and the card still says what the worker did with the path that was typed",
    );
  } finally {
    await view.unmount();
  }
});

test("opening files does not save their paths or add them to the listing", async () => {
  const dir = "/project/work";
  const six = ["one", "two", "three", "four", "five", "six"].map((name) => `${dir}/${name}.team.json`);
  const view = await openPanel(
    answers({
      [TEAM_LIST_REQUEST]: { dir, files: [] },
      [TEAM_DOCUMENT_REQUEST]: (input: unknown) => {
        const target = (input as { target?: { path?: string } })?.target;
        return target?.path === undefined
          ? ({ state: "unavailable", reason: "the search found nothing to read", team: CLEAN_TEAM } satisfies TeamDocumentAnswer)
          : ({ state: "document", path: target.path, text: validTeamText(), hash: "a".repeat(64) } satisfies TeamDocumentAnswer);
      },
    }),
  );
  try {
    for (const path of six) await openFile(view, path);
    assert.deepEqual(
      view.persisted.plugin[panel.RECENT_TEAM_FILES_KEY],
      [],
      "opened paths are not saved",
    );
    await showTab(view, "file");
    assert.deepEqual(
      fileChoices(view).map((option) => option.value),
      [],
      "an empty worker listing does not offer previous paths",
    );
  } finally {
    await view.unmount();
  }
});
