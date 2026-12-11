// The agent, model and effort pickers: what each offers, what choosing writes, and what a
// value the host never offered does.
//
// The pickers are the panel's only view of the host, and the host answers through one request
// (`agentChoices`), so the claims worth proving here are all about the wire and the draft:
//
//   - choosing from a picker writes its own key, and one press of Save hands the worker the
//     document with exactly that change;
//   - "Agent default" takes an optional key out, and "Other…" reveals a box whose typed
//     value is what gets saved;
//   - a file value outside the offered list is still the file's own after a save made for a
//     different edit, because the draft is the file's parse and a picker that cannot name a
//     value must not silently drop it;
//   - a long model list, or a file value longer than a control may carry, leaves the panel
//     drawing: the picker's whole list travels as one host prop, so an oversized entry is
//     left out and an oversized value falls back to the disabled box the too-long rule owns.
//
// The worker answers through `mockHost`; no test here runs `orca-ide`, `pi`, `agy` or `claude`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mockHost, mount, type MockRequests, type TestElement, type TestPanel } from "orca/testing";
import "../dev/fixtures.ts";
import * as panel from "../src/panel/panel.tsx";
import {
  AGENT_CHOICES_REQUEST,
  BIND_COMMAND_REQUEST,
  SAVE_DOCUMENT_REQUEST,
  STATUS_REQUEST,
  TEAM_DOCUMENT_REQUEST,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  RECHECK_REQUEST,
  type AgentChoices,
  type BindCommandAnswer,
  type SaveDocumentInput,
  type SetMemberResult,
  type TeamAnswer,
  type TeamDocumentAnswer,
  type TeamList,
  type WorkerStatus,
} from "../src/shared/protocol.ts";
import { gateIssues, validateTeam } from "../src/shared/schema.ts";
import * as worker from "../src/worker/main.ts";
import { installedAgentChoices, validTeam } from "./team-fixtures.ts";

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

function fileText(members: readonly Record<string, unknown>[], lead: Record<string, unknown> = LEAD_A): string {
  return `${JSON.stringify(validTeam({ preset: { id: "starter", name: "Starter" }, team: TEAM_A, lead, members }), null, 2)}\n`;
}

type Doc = {
  team: { name: string; description?: string };
  lead: Record<string, unknown>;
  members: Record<string, unknown>[];
};

function teamAnswerFor(doc: Doc): TeamAnswer {
  return {
    state: "team",
    path: FILE_A,
    origin: "working directory",
    team: doc.team.name,
    description: doc.team.description ?? "",
    lead: String(doc.lead["name"] ?? ""),
    leadProfile: {
      name: String(doc.lead["name"] ?? ""),
      bot: String(doc.lead["bot"] ?? ""),
      agent: String(doc.lead["agent"] ?? ""),
      dispatchSkill: true,
      projectMode: "pr-only",
    },
    members: doc.members.map((member, index) => ({
      name: String(member["name"] ?? `Member ${String(index + 1)}`),
      enabled: member["enabled"] !== false,
      selection: index === 0 ? "auto" : "named-only",
      whenToUse: String(member["whenToUse"] ?? ""),
      notFor: String(member["notFor"] ?? ""),
      writes: member["writes"] === true,
    })),
    issues: [],
  };
}

const BIND: BindCommandAnswer = {
  state: "ready",
  path: FILE_A,
  bot: LEAD_A.bot,
  serverPath: "/srv/owner/.orca/scripts/agent-profiles/mcp-server.mjs",
  addCommand: "true",
  removeCommand: "true",
};

/**
 * Every request the panel makes, answered over the bytes at `text`. A save is captured and
 * answered `saved` with the worker's own reading of the sent document, so the panel follows
 * the bytes it just wrote exactly as it does in the sidebar.
 */
function panelRequests(text: string, choices: AgentChoices = installedAgentChoices()): { requests: MockRequests; saved: SaveDocumentInput[] } {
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
    [AGENT_CHOICES_REQUEST]: choices,
    [BIND_COMMAND_REQUEST]: BIND,
    [SAVE_DOCUMENT_REQUEST]: (input: SaveDocumentInput): SetMemberResult => {
      saved.push(structuredClone(input));
      const sent = input.doc as unknown as Doc;
      const team = teamAnswerFor(sent);
      return { status: "saved", team };
    },
  };
  return { requests, saved };
}

async function openPanel(text: string, choices?: AgentChoices): Promise<{ view: TestPanel; saved: SaveDocumentInput[] }> {
  const { requests, saved } = panelRequests(text, choices);
  const view = await mount(panel, { host: mockHost({ requests }) });
  await view.settled();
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
  await view.select({ type: "Select", label: "Member" }, at.value);
  await view.settled();
}

function picker(view: TestPanel, label: string): TestElement {
  const control = view.find({ type: "Select", label });
  if (control === null) assert.fail(`the panel draws no picker labelled "${label}"`);
  return control;
}

function optionsOf(view: TestPanel, label: string): { value: string; label: string }[] {
  return (picker(view, label).props["options"] ?? []) as { value: string; label: string }[];
}

/** Choose a picker's option by its label, as a person does, and let the screen settle. */
async function choose(view: TestPanel, label: string, option: string): Promise<void> {
  const at = optionsOf(view, label).find((each) => each.label === option);
  if (at === undefined) {
    assert.fail(`the "${label}" picker holds no "${option}"; it offers ${optionsOf(view, label).map((each) => each.label).join(", ")}`);
  }
  await view.select(picker(view, label), at.value);
  await view.settled();
}

async function pressSave(view: TestPanel): Promise<void> {
  await view.press({ type: "Button", text: /^Save/ });
  await view.settled();
}

function memberAt(doc: unknown, index: number): Record<string, unknown> {
  const members = (doc as { members?: unknown[] })["members"];
  assert.ok(Array.isArray(members), "the save carries a member list");
  return members[index] as Record<string, unknown>;
}

test("the lead's agent picker offers the installed agents, and choosing one writes the key", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER]));
  try {
    await showTab(view, "team");
    assert.deepEqual(
      optionsOf(view, "Agent").map((option) => option.label),
      ["pi", "antigravity", "claude"],
      "the lead's agent picker offers exactly the agents the host answered",
    );
    await choose(view, "Agent", "antigravity");
    await pressSave(view);
    assert.equal(saved.length, 1, "one save went out");
    assert.equal((saved[0]?.doc as { lead: Record<string, unknown> })["lead"]["agent"], "antigravity", "the save carries the chosen agent");
    assert.equal((saved[0]?.doc as { lead: Record<string, unknown> })["lead"]["model"], "local-model", "and every key the picker did not touch");
  } finally {
    await view.unmount();
  }
});

test("the model picker lists the agent's models beside Agent default and Other…, and each writes its meaning", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER]));
  try {
    await showTab(view, "team");
    assert.deepEqual(
      optionsOf(view, "Model").map((option) => option.label),
      ["local-model", "local-model-two", "Agent default", "Other…"],
      "the model picker holds the agent's own list, then the two choices the picker itself adds",
    );
    await choose(view, "Model", "local-model-two");
    await pressSave(view);
    assert.equal((saved[0]?.doc as { lead: Record<string, unknown> })["lead"]["model"], "local-model-two", "a chosen model is the saved value");
  } finally {
    await view.unmount();
  }
});

test("Agent default takes an optional key out, and an unset agent stays the empty string it must be", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER]));
  try {
    await showTab(view, "team");
    await choose(view, "Model", "Agent default");
    await pressSave(view);
    const lead = (saved[0]?.doc as { lead: Record<string, unknown> })["lead"];
    assert.equal("model" in lead, false, "the file no longer carries a model the agent decides for itself");
    assert.equal(typeof lead["agent"], "string", "and agent is still the required string the schema needs");
  } finally {
    await view.unmount();
  }
});

test("Other… reveals a box, and the typed value is what gets saved", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER]));
  try {
    await showTab(view, "team");
    await choose(view, "Model", "Other…");
    await view.type({ type: "Input", label: "Model (typed)" }, "a-model-nobody-listed", { replace: true });
    await pressSave(view);
    assert.equal(
      (saved[0]?.doc as { lead: Record<string, unknown> })["lead"]["model"],
      "a-model-nobody-listed",
      "the box under the picker is how a free-form model reaches the file",
    );
  } finally {
    await view.unmount();
  }
});

test("claude offers its three model names plus Other…, because it lists nothing itself", async () => {
  const { view } = await openPanel(fileText([VERIFIER]));
  try {
    await showTab(view, "team");
    await choose(view, "Agent", "claude");
    assert.deepEqual(
      optionsOf(view, "Model").map((option) => option.label),
      ["opus", "sonnet", "haiku", "local-model", "Agent default", "Other…"],
      "the claude picker offers the three names and the free-form box, not a silence",
    );
  } finally {
    await view.unmount();
  }
});

test("the lead's effort picker offers its agent's levels, and the chosen level reaches a file that validates", async () => {
  // A slug, because `leadSchema` confines the bot to one, and a member that writes, because the
  // rules need one the lead can send work to: this test reads the bytes a save would write
  // through the save gate, which refuses a file neither of those two things holds.
  const { view, saved } = await openPanel(fileText([{ ...VERIFIER, writes: true }], { ...LEAD_A, bot: "team-delivery" }));
  try {
    await showTab(view, "team");
    assert.deepEqual(
      optionsOf(view, "Effort").map((option) => option.label),
      ["low", "medium", "high", "xhigh", "max", "Agent default"],
      "the lead's effort picker offers the levels its agent takes, then the choice that removes the key",
    );
    await choose(view, "Effort", "high");
    await pressSave(view);
    assert.equal(saved.length, 1, "one save went out");
    const lead = (saved[0]?.doc as { lead: Record<string, unknown> })["lead"];
    assert.equal(lead["effort"], "high", "the save carries the level that was chosen");
    assert.deepEqual(
      gateIssues(validateTeam(saved[0]?.doc), "save"),
      [],
      "and the bytes it would write pass the same rules the worker's save gate judges them by",
    );
  } finally {
    await view.unmount();
  }
});

test("the lead's effort picker stands on the file's own level, and Agent default takes the key out", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER], { ...LEAD_A, effort: "high" }));
  try {
    await showTab(view, "team");
    assert.equal(picker(view, "Effort").props["value"], "high", "the picker starts on the level the file holds, not on a default");
    await choose(view, "Effort", "Agent default");
    await pressSave(view);
    const lead = (saved[0]?.doc as { lead: Record<string, unknown> })["lead"];
    assert.equal("effort" in lead, false, "and the save writes a lead with no effort key at all");
    assert.equal(lead["model"], "local-model", "while the model the effort was grading stays where the file put it");
  } finally {
    await view.unmount();
  }
});

test("a member's effort picker offers its agent's levels, and Agent default takes the key out", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER]));
  try {
    await chooseMember(view, "Verifier");
    assert.deepEqual(
      optionsOf(view, "Effort").map((option) => option.label),
      ["low", "medium", "high", "xhigh", "max", "Agent default"],
      "the effort picker holds the levels the agent's help printed, then the choice that removes the key",
    );
    await choose(view, "Effort", "high");
    await pressSave(view);
    assert.equal(memberAt(saved[0]?.doc, 0)["effort"], "high", "the chosen level is the saved value");
  } finally {
    await view.unmount();
  }
});

test("a member's effort picker offers only what its model accepts, and Agent default alone for a model with none", async () => {
  const choices: AgentChoices = {
    state: "ready",
    agents: [
      {
        agent: "pi",
        models: ["local-model", "plain-model"],
        efforts: ["low", "medium", "high", "xhigh", "max"],
        modelEfforts: { "local-model": ["low", "medium", "xhigh"], "plain-model": [] },
      },
    ],
  };
  const { view } = await openPanel(fileText([VERIFIER]), choices);
  try {
    await chooseMember(view, "Verifier");
    assert.deepEqual(
      optionsOf(view, "Effort").map((option) => option.label),
      ["low", "medium", "xhigh", "Agent default"],
      "the levels the member's model accepts, not every level its agent names",
    );
    await choose(view, "Model", "plain-model");
    assert.deepEqual(
      optionsOf(view, "Effort").map((option) => option.label).filter((label) => label !== "low"),
      ["Agent default"],
      "a model that takes no level offers only the choice that removes the key, beside the file's own value",
    );
  } finally {
    await view.unmount();
  }
});

test("when the host could not say what the agent takes, the effort picker offers the five known levels", async () => {
  const choices: AgentChoices = { state: "ready", agents: [{ agent: "pi", models: ["local-model"], efforts: null }] };
  const { view } = await openPanel(fileText([VERIFIER]), choices);
  try {
    await chooseMember(view, "Verifier");
    assert.deepEqual(
      optionsOf(view, "Effort").map((option) => option.label),
      ["low", "medium", "high", "xhigh", "max", "Agent default"],
      "a null from the host is a question left open, and the picker answers it with the levels every agent is known to take",
    );
  } finally {
    await view.unmount();
  }
});

test("a model the host never offered is still offered by the picker, and survives a save made for another edit", async () => {
  const text = fileText([{ ...VERIFIER, model: "a-model-from-the-file" }]);
  const { view, saved } = await openPanel(text);
  try {
    await chooseMember(view, "Verifier");
    assert.ok(
      optionsOf(view, "Model").some((option) => option.label === "a-model-from-the-file"),
      "a file value outside the list joins the picker, so nothing the file holds is unchoosable",
    );
    await showTab(view, "team");
    await view.type({ type: "Input", label: "Name" }, "Delivery, renamed", { replace: true });
    await pressSave(view);
    assert.equal((saved[0]?.doc as { team: { name: string } })["team"]["name"], "Delivery, renamed", "the edit that was made is saved");
    assert.equal(memberAt(saved[0]?.doc, 0)["model"], "a-model-from-the-file", "and the value no picker press touched went back whole");
  } finally {
    await view.unmount();
  }
});

test("a long model list and a value too long for a control both leave the panel drawing", async () => {
  const longModel = `m${"x".repeat(2_000)}`;
  const many = Array.from({ length: 200 }, (_nothing, index) => `model-${String(index)}`);
  const choices: AgentChoices = { state: "ready", agents: [{ agent: "pi", models: [...many, longModel], efforts: null }] };
  const { view, saved } = await openPanel(fileText([VERIFIER], { ...LEAD_A, model: longModel }), choices);
  try {
    await showTab(view, "team");
    const box = view.find({ type: "Input", label: "Model" });
    assert.ok(box !== null && box.disabled === true, "the oversized value is drawn by the disabled box, never as a half the save could write");
    await chooseMember(view, "Verifier");
    assert.deepEqual(view.errors, [], "nothing threw on the way there");
    assert.deepEqual(view.warnings, [], "and Orca dropped no prop of what the panel drew");
    const listed = optionsOf(view, "Model").map((option) => option.label);
    assert.ok(listed.includes("model-199"), "the list a person can choose from is still there");
    assert.ok(!listed.includes(longModel), "the entry too long for the host to carry is left out of the picker, not carried past the limit");
    await showTab(view, "team");
    await view.type({ type: "Input", label: "Name" }, "Delivery, renamed", { replace: true });
    await pressSave(view);
    assert.equal((saved[0]?.doc as { team: { name: string } })["team"]["name"], "Delivery, renamed", "the edit that was made is saved");
    assert.equal(memberAt(saved[0]?.doc, 0)["model"], "local-model", "one member's model went back whole");
    assert.equal(
      (saved[0]?.doc as { lead: Record<string, unknown> })["lead"]["model"],
      longModel,
      "and the lead's oversized one, past the picker and past the limit, went back whole too",
    );
  } finally {
    await view.unmount();
  }
});

test("when the host was never asked, the three fields stay boxes and the worker's reason is said", async () => {
  const { view } = await openPanel(fileText([VERIFIER]), { state: "failed", reason: "the gather timed out" });
  try {
    await showTab(view, "team");
    assert.ok(view.find({ type: "Input", label: "Agent" }) !== null, "the agent field is the box it was before the host could answer");
    assert.ok(view.find({ type: "Input", label: "Model" }) !== null, "and so is the model's");
    assert.ok(
      JSON.stringify(view.tree()).includes("the gather timed out"),
      "and the field says in the worker's own words why there is no list",
    );
  } finally {
    await view.unmount();
  }
});
