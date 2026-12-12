// A member's fallback: the four answers about another run, kept in a section a person opens.
//
// The section is closed at first and Orca keeps a closed section's contents out of the tree, so
// the member's own name, agent, effort, model and sentences are all a screen shows until somebody
// presses the handle. What it edits is one nested object, `fallback`, holding the agent, model and
// effort to run the member on and the sentence saying when the lead should reach for them. Three
// claims hold this together:
//
//   - the pickers inside follow the fallback's own agent, not the member's, so the four answers
//     cannot end up describing two different runs;
//   - the object arrives with the first value left in it and goes when every key of it is empty
//     again, so a filled-in section that is cleared hands back the file's original silence;
//   - a save made for another edit sends the object exactly as the file holds it, opened or not,
//     because the draft is the file's own parse.
//
// The list of changes names such a field by its object first, which is the one place the screen
// has nothing above the words. The team-level `fallbacks` list has no control anywhere, so a save
// leaves that key alone; it is named here so the absence stays a decision rather than an oversight.
//
// `mount` runs the real panel runtime, so a control the panel does not draw is missing here the
// way it would be missing in the sidebar, and no test runs `orca-ide`, `pi`, `agy` or `claude`.
import assert from "node:assert/strict";
import { chooseInitialTeam } from "./panel-start.ts";
import { test } from "node:test";
import { mockHost, mount, type MockRequests, type TestElement, type TestPanel } from "orca/testing";

import "../dev/fixtures.ts";
import * as panel from "../src/panel/panel.tsx";
import {
  AGENT_CHOICES_REQUEST,
  BOT_CHOICES_REQUEST,
  BOT_INSTALL_REQUEST,
  RECHECK_REQUEST,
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
} from "../src/shared/protocol.ts";
import { gateIssues, validateTeam } from "../src/shared/schema.ts";
import * as worker from "../src/worker/main.ts";
import { installedAgentChoices, ownerBots, validTeam } from "./team-fixtures.ts";
import { installConfirm, pressInstall } from "./panel-install.ts";

const FILE_A = "/project/work/delivery.team.json";
const HASH_A = "a".repeat(64);

const TEAM_A = { name: "Delivery", description: "The team that ships this repository." };
const LEAD_A = {
  name: "Coordinator",
  bot: "team-delivery",
  agent: "pi",
  instructions: "Dispatch one member at a time and wait for it.",
};
/** Carries a fallback, so the section has something to stand on. */
const VERIFIER = {
  name: "Verifier",
  whenToUse: "Reads the whole diff line by line and reports what it finds.",
  agent: "pi",
  model: "local-model",
  effort: "low",
  writes: false,
  fallback: { agent: "antigravity", model: "hosted-model", effort: "high", when: "when the local model is busy" },
};
/** Holds no fallback, so the section edits an object the file never wrote. */
const BUILDER = {
  name: "Builder",
  whenToUse: "Writes the change, runs the tests and pushes the branch.",
  agent: "antigravity",
  model: "hosted-model",
  writes: true,
};

function fileText(members: readonly Record<string, unknown>[]): string {
  return `${JSON.stringify(validTeam({ preset: { id: "reference-nine", name: "Reference team" }, team: TEAM_A, lead: LEAD_A, members }), null, 2)}\n`;
}

type Doc = Record<string, unknown>;
const asRecord = (value: unknown): Doc => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Doc) : {});

/** The member the file numbers `index` (from 0), as the saved document holds it. */
function memberAt(doc: unknown, index: number): Doc {
  const members = asRecord(doc)["members"];
  assert.ok(Array.isArray(members), "the save carries a member list");
  return asRecord(members[index]);
}

/** What the worker's save gate would refuse about the document a press sent. */
function refused(doc: unknown): string[] {
  return gateIssues(validateTeam(doc), "save").map((issue) => `${issue.path}: ${issue.message}`);
}

function teamAnswerFor(doc: unknown): TeamAnswer {
  const parsed = asRecord(doc);
  const team = asRecord(parsed["team"]);
  const lead = asRecord(parsed["lead"]);
  const members = Array.isArray(parsed["members"]) ? parsed["members"].map(asRecord) : [];
  return {
    state: "team",
    path: FILE_A,
    origin: "working directory",
    team: typeof team["name"] === "string" ? team["name"] : "",
    description: typeof team["description"] === "string" ? team["description"] : "",
    lead: typeof lead["name"] === "string" ? lead["name"] : "",
    leadProfile: {
      name: typeof lead["name"] === "string" ? lead["name"] : "",
      bot: typeof lead["bot"] === "string" ? lead["bot"] : "",
      agent: typeof lead["agent"] === "string" ? lead["agent"] : "",
      dispatchSkill: true,
      projectMode: "pr-only",
    },
    members: members.map((member, index) => ({
      name: typeof member["name"] === "string" ? member["name"] : `Member ${String(index + 1)}`,
      enabled: member["enabled"] !== false,
      selection: index === 0 ? "auto" : "named-only",
      whenToUse: typeof member["whenToUse"] === "string" ? member["whenToUse"] : "",
      notFor: typeof member["notFor"] === "string" ? member["notFor"] : "",
      writes: member["writes"] === true,
    })),
    issues: [],
  };
}

/**
 * Every request the panel makes, answered from the bytes of one file. A save is captured and
 * answered `saved` with the worker's own reading of the document it was sent, so the panel follows
 * the bytes it claims it wrote exactly as it does in the sidebar.
 */
function panelRequests(text: string): { requests: MockRequests; saved: SaveDocumentInput[] } {
  const saved: SaveDocumentInput[] = [];
  const doc = JSON.parse(text) as Doc;
  const answer = teamAnswerFor(doc);
  const status: WorkerStatus = worker.statusFrom(answer, [], []);
  const document: TeamDocumentAnswer = { state: "document", path: FILE_A, text, hash: HASH_A };
  const listing: TeamList = { current: FILE_A, dir: "/project/work", files: [FILE_A] };
  const requests: MockRequests = {
    [STATUS_REQUEST]: status,
    [TEAM_LIST_REQUEST]: listing,
    [TEAM_STATUS_REQUEST]: answer,
    [TEAM_DOCUMENT_REQUEST]: document,
    [RECHECK_REQUEST]: status,
    [AGENT_CHOICES_REQUEST]: installedAgentChoices(),
    [BOT_CHOICES_REQUEST]: ownerBots(),
    // A press of Install is answered here because this file is about the fallback section: the
    // confirm names the bot the file holds and the roster the file carries, which is all the panel
    // needs before it asks for the save.
    [BOT_INSTALL_REQUEST]: installConfirm({
      bot: (doc["lead"] as { bot?: string } | undefined)?.bot ?? "lead-bot",
      listed: ownerBots(),
      memberCount: Array.isArray(doc["members"]) ? doc["members"].length : 0,
    }),
    [SAVE_DOCUMENT_REQUEST]: (input: SaveDocumentInput): SetMemberResult => {
      saved.push(structuredClone(input));
      return { status: "saved", team: teamAnswerFor(input.doc) };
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

async function showTab(view: TestPanel, tab: "team" | "members" | "file"): Promise<void> {
  await view.select({ type: "Tabs" }, tab);
  await view.settled();
}

async function chooseMember(view: TestPanel, name: string): Promise<void> {
  await showTab(view, "members");
  const picker = view.find({ type: "Select", label: "Member" });
  const options = (picker?.props["options"] ?? []) as { value: string; label: string }[];
  const at = options.find((option) => option.label.startsWith(name));
  if (at === undefined) assert.fail(`the member picker holds no "${name}"; it offers ${options.map((option) => option.label).join(", ")}`);
  await view.select(picker!, at.value);
  await view.settled();
}

/** The section's own handle, which is how a person reaches the fields inside it. */
function fallbackHandle(view: TestPanel): TestElement {
  const found = view.find({ type: "Collapsible", label: "Fallback" });
  if (found === null) {
    assert.fail(
      `the member editor draws no section titled "Fallback"; the sections are ${
        view.findAll({ type: "Collapsible" }).map((element) => String(element.props["title"] ?? element.label)).join(" | ") || "none"
      }`,
    );
  }
  return found;
}

async function openFallbackSection(view: TestPanel): Promise<void> {
  await view.toggle(fallbackHandle(view));
  await view.settled();
}

/** The control one field carries, by the exact words on it. */
function controlsNamed(view: TestPanel, label: string): TestElement[] {
  const wanted = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
  return view.findAll({ label: wanted });
}

/**
 * The control one field of the fallback holds.
 *
 * `shared` says whether the member's own block draws a control of the same name above the section:
 * it does for the three answers about a run, and the member's own is the one drawn first. Naming
 * which of the two is meant keeps a test from editing the member by mistake.
 */
function fallbackControl(view: TestPanel, label: string, shared: boolean): TestElement {
  const found = controlsNamed(view, label);
  const at = shared ? 1 : 0;
  assert.equal(
    found.length,
    shared ? 2 : 1,
    `the screen draws the member's own "${label}" and the fallback's; it drew ${String(found.length)} named "${label}"`,
  );
  return found[at] as TestElement;
}

/** Stand one fallback picker on the option whose label is `option`, as a person does. */
async function chooseFallback(view: TestPanel, label: string, option: string): Promise<void> {
  const control = fallbackControl(view, label, true);
  const options = (control.props["options"] ?? []) as { value: string; label: string }[];
  const at = options.find((each) => each.label === option);
  if (at === undefined) {
    assert.fail(`the fallback's "${label}" picker holds no "${option}"; it offers ${options.map((each) => each.label).join(", ")}`);
  }
  await view.select(control, at.value);
  await view.settled();
}

async function typeFallback(view: TestPanel, label: string, value: string): Promise<void> {
  await view.type(fallbackControl(view, label, false), value, { replace: true });
  await view.settled();
}


/** Every word the panel drew outside a control, which is where a change is listed for a person. */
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
      if (typeof record["type"] === "string" && ["Button", "Input", "Select", "Switch", "Textarea"].includes(record["type"])) return;
      Object.entries(record).forEach(([name, value]) => {
        if (name !== "key") walk(value);
      });
    }
  };
  walk(view.tree());
  return strings;
}

test("the fallback section is closed at first, so only the member's own answers are on the screen", async () => {
  const { view } = await openPanel(fileText([VERIFIER, BUILDER]));
  try {
    await chooseMember(view, "Verifier");
    assert.notEqual(fallbackHandle(view), null, "the member editor carries the handle that opens the section");
    assert.deepEqual(
      controlsNamed(view, "Agent").map((element) => element.type),
      ["Select"],
      "closed, it holds its own agent off the screen, so a person reads one agent for one member",
    );
    assert.deepEqual(controlsNamed(view, "Effort").length, 1, "and one effort");
    assert.deepEqual(controlsNamed(view, "Model").length, 1, "and one model");
    assert.deepEqual(controlsNamed(view, "When").length, 0, "and no sentence about when another run takes over");
  } finally {
    await view.unmount();
  }
});

test("opened, the section holds the file's own fallback, and its pickers follow its own agent", async () => {
  const { view } = await openPanel(fileText([VERIFIER, BUILDER]));
  try {
    await chooseMember(view, "Verifier");
    await openFallbackSection(view);
    assert.equal(fallbackControl(view, "Agent", true).props["value"], "antigravity", "the fallback names its own agent");
    assert.equal(fallbackControl(view, "Effort", true).props["value"], "high", "its own effort");
    assert.equal(fallbackControl(view, "When", false).props["value"], "when the local model is busy", "and its own sentence");
    assert.deepEqual(
      ((fallbackControl(view, "Model", true).props["options"] ?? []) as { label: string }[]).map((option) => option.label),
      ["hosted-model", "Agent default", "Other…"],
      "its model picker lists what that agent offers, not what the member's own agent offers",
    );
    assert.equal(controlsNamed(view, "Agent").length, 2, "and the member's own answers stay where they were");
  } finally {
    await view.unmount();
  }
});

test("filling the section in puts the fallback object in the file, and the saved file validates", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER, BUILDER]));
  try {
    await chooseMember(view, "Builder");
    await openFallbackSection(view);
    await chooseFallback(view, "Agent", "pi");
    await chooseFallback(view, "Effort", "high");
    await chooseFallback(view, "Model", "local-model");
    await typeFallback(view, "When", "when the hosted runtime is unreachable");
    await pressInstall(view);
    assert.equal(saved.length, 1, "one save went out");
    assert.deepEqual(
      memberAt(saved[0]?.doc, 1)["fallback"],
      { agent: "pi", effort: "high", model: "local-model", when: "when the hosted runtime is unreachable" },
      "the object arrives holding exactly what was left in it, and no empty keys beside it",
    );
    assert.deepEqual(refused(saved[0]?.doc), [], "and the bytes it would write pass the worker's save gate");
  } finally {
    await view.unmount();
  }
});

test("None on the fallback's agent takes the whole fallback out, so a member can end as it started", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER, BUILDER]));
  try {
    await chooseMember(view, "Verifier");
    await openFallbackSection(view);
    assert.deepEqual(
      ((fallbackControl(view, "Agent", true).props["options"] ?? []) as { label: string }[]).map((option) => option.label),
      ["pi", "antigravity", "claude", "None"],
      "the picker that names the run offers the choice that ends it, after the agents the host has",
    );
    await chooseFallback(view, "Agent", "claude");
    await chooseFallback(view, "Agent", "None");
    assert.equal(
      fallbackControl(view, "When", false).props["value"],
      "",
      "and the sentence inside the object went with it, so nothing half-filled is left on the screen",
    );

    // The same choice on a member that never had a fallback has to be a choice with no consequence:
    // an empty `fallback` object would be a key nobody wrote and the save gate would refuse.
    await chooseMember(view, "Builder");
    await openFallbackSection(view);
    await chooseFallback(view, "Agent", "None");
    await view.type(controlsNamed(view, "Name")[0] as TestElement, "Site Builder", { replace: true });
    await view.settled();

    await pressInstall(view);
    assert.equal(saved.length, 1, "one save went out");
    assert.equal("fallback" in memberAt(saved[0]?.doc, 0), false, "the member that held one is left as a file that never mentioned it");
    assert.equal("fallback" in memberAt(saved[0]?.doc, 1), false, "and the member that never held one gains no empty object");
    assert.equal(memberAt(saved[0]?.doc, 0)["name"], "Verifier", "every key the choice did not touch stays where the file put it");
    assert.equal(memberAt(saved[0]?.doc, 1)["name"], "Site Builder", "beside the edit that was actually made");
    assert.deepEqual(refused(saved[0]?.doc), [], "and the bytes it would write pass the worker's save gate");
  } finally {
    await view.unmount();
  }
});

test("clearing every key of the section takes the fallback out, and the saved file validates", async () => {
  // The agent the fallback runs on is a string the schema always needs, so a file can hold it
  // blank; with nothing else left in the object, the whole key goes rather than an empty object.
  const emptied = { ...VERIFIER, fallback: { agent: "", model: "hosted-model", effort: "high", when: "when the local model is busy" } };
  const { view, saved } = await openPanel(fileText([emptied, BUILDER]));
  try {
    await chooseMember(view, "Verifier");
    await openFallbackSection(view);
    await chooseFallback(view, "Model", "Agent default");
    await chooseFallback(view, "Effort", "Agent default");
    await typeFallback(view, "When", "");
    await pressInstall(view);
    assert.equal("fallback" in memberAt(saved[0]?.doc, 0), false, "the member is left as a file that never mentioned a fallback");
    assert.deepEqual(refused(saved[0]?.doc), [], "and the bytes it would write pass the worker's save gate");
  } finally {
    await view.unmount();
  }
});

test("an edit put into the section and taken out again leaves the member holding no fallback", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER, BUILDER]));
  try {
    await chooseMember(view, "Builder");
    await openFallbackSection(view);
    await typeFallback(view, "When", "when the hosted runtime is unreachable");
    assert.equal(controlsNamed(view, "When").length, 1, "the typed sentence is held by the one box the section draws");
    await typeFallback(view, "When", "");
    assert.ok(
      !lines(view).some((line) => line.includes("What Install would write:")),
      "an edit put in and taken back out is no change, so the header lists nothing for Install to write",
    );
    assert.equal(saved.length, 0, "and the draft that went back to the file's bytes wrote nothing");
  } finally {
    await view.unmount();
  }
});

test("a fallback nobody opened goes back as the file holds it, beside an edit made elsewhere", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER, BUILDER]));
  try {
    await chooseMember(view, "Verifier");
    const name = controlsNamed(view, "Name")[0];
    assert.ok(name !== undefined, "the member's own name box is on the screen");
    await view.type(name, "Diff Verifier", { replace: true });
    await pressInstall(view);
    assert.deepEqual(
      memberAt(saved[0]?.doc, 0)["fallback"],
      VERIFIER.fallback,
      "the closed section wrote nothing of its own, so the object came back byte for byte",
    );
    assert.equal(memberAt(saved[0]?.doc, 0)["name"], "Diff Verifier", "which is the edit that was actually made");
    assert.deepEqual(refused(saved[0]?.doc), [], "and the file the save wrote validates");
  } finally {
    await view.unmount();
  }
});

test("the list of changes names such a field by its object, where the screen has nothing above it", async () => {
  const { view } = await openPanel(fileText([VERIFIER, BUILDER]));
  try {
    await chooseMember(view, "Verifier");
    await openFallbackSection(view);
    await chooseFallback(view, "Agent", "claude");
    const listed = lines(view);
    assert.ok(
      listed.some((line) => line.includes("Verifier fallback agent")),
      `the change says whose fallback agent it is; the screen says ${listed.join(" | ")}`,
    );
  } finally {
    await view.unmount();
  }
});
