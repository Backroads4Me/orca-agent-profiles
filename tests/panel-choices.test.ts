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
import { chooseInitialTeam } from "./panel-start.ts";
import { test } from "node:test";
import { mockHost, mount, type MockRequests, type TestElement, type TestPanel } from "orca/testing";
import "../dev/fixtures.ts";
import * as panel from "../src/panel/panel.tsx";
import {
  AGENT_CHOICES_REQUEST,
  BOT_CHOICES_REQUEST,
  BOT_INSTALL_REQUEST,
  BIND_COMMAND_REQUEST,
  SAVE_DOCUMENT_REQUEST,
  STATUS_REQUEST,
  TEAM_DOCUMENT_REQUEST,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  RECHECK_REQUEST,
  type AgentChoices,
  type BotChoices,
  type BindCommandAnswer,
  type BotInstallAnswer,
  type SaveDocumentInput,
  type SetMemberResult,
  type TeamAnswer,
  type TeamDocumentAnswer,
  type TeamList,
  type WorkerStatus,
} from "../src/shared/protocol.ts";
import { gateIssues, validateTeam } from "../src/shared/schema.ts";
import * as worker from "../src/worker/main.ts";
import { installConfirm, pressInstall } from "./panel-install.ts";
import { installedAgentChoices, ownerBots, validTeam } from "./team-fixtures.ts";

const FILE_A = "/project/work/delivery.team.json";
const HASH_A = "a".repeat(64);
const TEAM_A = { name: "Delivery", description: "The team that ships this repository." };
const LEAD_A = {
  name: "Coordinator",
  bot: "orca/team-delivery",
  agent: "pi",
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
  return `${JSON.stringify(validTeam({ preset: { id: "reference-nine", name: "Reference team" }, team: TEAM_A, lead, members }), null, 2)}\n`;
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
function panelRequests(
  text: string,
  choices: AgentChoices = installedAgentChoices(),
  bots: BotChoices = ownerBots(),
): { requests: MockRequests; saved: SaveDocumentInput[] } {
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
    [BOT_CHOICES_REQUEST]: bots,
    [BIND_COMMAND_REQUEST]: BIND,
    [BOT_INSTALL_REQUEST]: installConfirm({ bot: LEAD_A.bot ?? "lead-bot", listed: bots, memberCount: doc.members.length }),
    [SAVE_DOCUMENT_REQUEST]: (input: SaveDocumentInput): SetMemberResult => {
      saved.push(structuredClone(input));
      const sent = input.doc as unknown as Doc;
      const team = teamAnswerFor(sent);
      return { status: "saved", team };
    },
  };
  return { requests, saved };
}

async function openPanel(
  text: string,
  choices?: AgentChoices,
  bots?: BotChoices,
): Promise<{ view: TestPanel; saved: SaveDocumentInput[] }> {
  const { requests, saved } = panelRequests(text, choices, bots);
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


function memberAt(doc: unknown, index: number): Record<string, unknown> {
  const members = (doc as { members?: unknown[] })["members"];
  assert.ok(Array.isArray(members), "the save carries a member list");
  return members[index] as Record<string, unknown>;
}

test("the lead's block draws no Agent picker, and a lead agent the file carries survives a save", async () => {
  // Orca runs a bot on the agent in the bot's own `bot.json`, so the panel asks the team file
  // no lead-agent question. A file that still carries `lead.agent` opens, and a save made for
  // another member's edit hands that key back exactly as the file held it.
  const { view, saved } = await openPanel(fileText([VERIFIER]));
  try {
    await showTab(view, "team");
    assert.equal(view.find({ type: "Select", label: "Agent" }), null, "the Team tab draws no agent picker for the lead");
    assert.equal(view.find({ type: "Input", label: "Agent" }), null, "and no box to type one into");
    await chooseMember(view, "Verifier");
    await choose(view, "Agent", "antigravity");
    await pressInstall(view);
    assert.equal(saved.length, 1, "one save went out for the member's edit");
    const lead = (saved[0]?.doc as { lead: Record<string, unknown> })["lead"];
    assert.equal(lead["agent"], "pi", "the agent key the file held is kept as the file held it");
    assert.equal(lead["name"], "Coordinator", "and every other lead key the save did not touch");
    assert.equal(memberAt(saved[0]?.doc, 0)["agent"], "antigravity", "while the member's own change is carried");
  } finally {
    await view.unmount();
  }
});

test("the model picker lists the agent's models beside Agent default and Other…, and each writes its meaning", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER]));
  try {
    await chooseMember(view, "Verifier");
    assert.deepEqual(
      optionsOf(view, "Model").map((option) => option.label),
      ["local-model", "local-model-two", "Agent default", "Other…"],
      "the model picker holds the agent's own list, then the two choices the picker itself adds",
    );
    await choose(view, "Model", "local-model-two");
    await pressInstall(view);
    assert.equal(memberAt(saved[0]?.doc, 0)["model"], "local-model-two", "a chosen model is the saved value");
  } finally {
    await view.unmount();
  }
});

test("Agent default takes an optional key out, and an unset agent stays the empty string it must be", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER]));
  try {
    await chooseMember(view, "Verifier");
    await choose(view, "Model", "Agent default");
    await pressInstall(view);
    const member = memberAt(saved[0]?.doc, 0);
    assert.equal("model" in member, false, "the file no longer carries a model the agent decides for itself");
    assert.equal(typeof member["agent"], "string", "and agent is still the required string the schema needs");
  } finally {
    await view.unmount();
  }
});

test("Other… reveals a box, and the typed value is what gets saved", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER]));
  try {
    await chooseMember(view, "Verifier");
    await choose(view, "Model", "Other…");
    await view.type({ type: "Input", label: "Model (typed)" }, "a-model-nobody-listed", { replace: true });
    await pressInstall(view);
    assert.equal(
      memberAt(saved[0]?.doc, 0)["model"],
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
    await chooseMember(view, "Verifier");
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

test("a member with no agent draws 'Orca default' selected, and the fallback's picker keeps 'None'", async () => {
  // A member the file gives no agent, model and effort is still a member the file keeps: Orca
  // runs it on its bot's default agent. The picker says that in words, as a choice that
  // writes the blank the file holds, instead of leaving the person at a "choose an agent"
  // placeholder. A fallback needs its agent, so its picker keeps the "None" that ends it and
  // offers no blank.
  const unchosen: Record<string, unknown> = { ...VERIFIER };
  delete unchosen["agent"];
  delete unchosen["model"];
  delete unchosen["effort"];
  const { view } = await openPanel(fileText([unchosen]));
  try {
    await chooseMember(view, "Verifier");
    const blank = optionsOf(view, "Agent").find((option) => option.label === "Orca default");
    assert.notEqual(blank, undefined, "the member's Agent picker names the blank choice");
    assert.ok(blank !== undefined && blank.value !== "" && !["pi", "antigravity", "claude"].includes(blank.value), "and its value is the picker's own, not one of the host's agents");
    assert.equal(picker(view, "Agent").props["value"], blank?.value, "a member with no agent draws it selected");
    assert.equal(
      view.valueOf({ type: "Select", label: "Agent" }),
      blank?.value,
      "the picker stands on the blank choice, whose words beside the Agent label are Orca default",
    );
    const handle = view.find({ type: "Collapsible", label: "Fallback" });
    assert.notEqual(handle, null, "the member editor carries the handle that opens the fallback");
    await view.toggle(handle!);
    await view.settled();
    const open = view.findAll({ type: "Select", label: "Agent" });
    assert.equal(open.length, 2, "the opened section draws its own Agent picker below the member's");
    const offered = (open[1]?.props["options"] ?? []) as { value: string; label: string }[];
    assert.ok(
      offered.some((option) => option.label === "None"),
      "the fallback's picker keeps the choice that ends the fallback",
    );
    assert.ok(
      !offered.some((option) => option.label === "Orca default"),
      "and offers no blank agent, because a fallback needs one",
    );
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
    await pressInstall(view);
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
    await pressInstall(view);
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
  const { view, saved } = await openPanel(fileText([VERIFIER, { ...VERIFIER, name: "Long", model: longModel }]), choices);
  try {
    await chooseMember(view, "Long");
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
    await pressInstall(view);
    assert.equal((saved[0]?.doc as { team: { name: string } })["team"]["name"], "Delivery, renamed", "the edit that was made is saved");
    assert.equal(memberAt(saved[0]?.doc, 0)["model"], "local-model", "one member's model went back whole");
    assert.equal(
      memberAt(saved[0]?.doc, 1)["model"],
      longModel,
      "and the other member's oversized one, past the picker and past the limit, went back whole too",
    );
  } finally {
    await view.unmount();
  }
});

test("when the host was never asked, the three fields stay boxes and the worker's reason is said", async () => {
  const { view } = await openPanel(fileText([VERIFIER]), { state: "failed", reason: "the gather timed out" });
  try {
    await chooseMember(view, "Verifier");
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

// ---------------------------------------------------------------------------
// The lead's Bot field. It is a picker like the other three, with one
// difference worth testing on its own: the words on the choice are the bot's
// name and the value a save writes is the bot's id, because the id is what
// ties the team file to the bot's folder.
// ---------------------------------------------------------------------------

/** The lead of a file whose bot is the first of `ownerBots()`. */
const LISTED_LEAD = { name: "Coordinator", bot: "lead-bot", agent: "pi" };

test("the Bot field lists the owner's bots by name, and choosing one writes that bot's id", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER], LISTED_LEAD), undefined, ownerBots());
  try {
    await showTab(view, "team");
    assert.deepEqual(
      optionsOf(view, "Bot").map((option) => option.label),
      ["Lead bot", "Second bot"],
      "each choice reads as the bot's own name, with the id it writes kept out of the words a person reads",
    );
    assert.equal(picker(view, "Bot").props["value"], "lead-bot", "and the picker stands on the id the file holds");
    await choose(view, "Bot", "Second bot");
    await pressInstall(view);
    assert.equal(saved.length, 1, "one save went out");
    assert.equal(
      (saved[0]?.doc as Doc)["lead"]["bot"],
      "9f2c4d81-7ab6-4c03-9d15-2e6b0a4f7c13",
      "the choice wrote that bot's id, not its name",
    );
    assert.equal((saved[0]?.doc as Doc)["lead"]["name"], "Coordinator", "and every key the picker did not touch");
  } finally {
    await view.unmount();
  }
});

test("two records that share a name still read as the name alone, and each choice writes its own id", async () => {
  // Orca refuses a second bot whose name is already in use, so a listing that hands two records
  // of one name is showing something no owner can make; either way the words beside a choice are
  // the bot's name and the id stays in what the choice writes. The file names the first of the
  // two, so choosing the second is a real edit and the id it writes is the claim.
  const firstId = "2b7e1a90-3c4d-4f5a-8b6c-1d2e3f4a5b6c";
  const secondId = "lead-bot";
  const { view, saved } = await openPanel(fileText([VERIFIER], { ...LISTED_LEAD, bot: firstId }), undefined, {
    state: "ready",
    bots: [
      { id: firstId, name: "Lead bot" },
      { id: secondId, name: "Lead bot" },
    ],
  });
  try {
    await showTab(view, "team");
    assert.deepEqual(
      optionsOf(view, "Bot").map((option) => option.label),
      ["Lead bot", "Lead bot"],
      "both choices read as the bot's name, with the id kept out of the words a person reads",
    );
    assert.ok(
      !optionsOf(view, "Bot").some((option) => option.label.includes(firstId) || option.label.includes(secondId)),
      "no label says a bot id",
    );
    await view.select(picker(view, "Bot"), secondId);
    await view.settled();
    await pressInstall(view);
    assert.equal((saved[0]?.doc as Doc)["lead"]["bot"], secondId, "the second of the two wrote the second bot's id");
  } finally {
    await view.unmount();
  }
});

test("a bot the file names that Orca does not have is offered as one Orca does not list, and survives a save made for another field", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER], { ...LISTED_LEAD, bot: "lead" }), undefined, ownerBots());
  try {
    await showTab(view, "team");
    assert.deepEqual(
      optionsOf(view, "Bot").map((option) => option.label),
      ["Lead bot", "Second bot", "a bot Orca does not list"],
      "the value the file carries is offered even when no bot carries it, said as a bot Orca does not list rather than by its id",
    );
    assert.equal(picker(view, "Bot").props["value"], "lead", "and the picker stands on it rather than on a bot of Orca's");
    await view.type({ type: "Input", label: "Name" }, "Delivery, renamed", { replace: true });
    await pressInstall(view);
    assert.equal((saved[0]?.doc as Doc)["team"]["name"], "Delivery, renamed", "the field that was edited is saved");
    assert.equal((saved[0]?.doc as Doc)["lead"]["bot"], "lead", "and the bot the file named went back to the file unchanged");
  } finally {
    await view.unmount();
  }
});

test("when the bot list cannot be read, the Bot field keeps the file's value, says why, and another field still saves", async () => {
  const { view, saved } = await openPanel(fileText([VERIFIER], LISTED_LEAD), undefined, {
    state: "failed",
    reason: "orca-ide bot list --json exited 1 without a JSON answer",
  });
  try {
    await showTab(view, "team");
    assert.equal(view.find({ type: "Select", label: "Bot" }), null, "a listing that never arrived draws no picker");
    const box = view.find({ type: "Input", label: "Bot" });
    assert.ok(box !== null, "the Bot field is the box it is until the listing can be read");
    assert.equal(box?.props["value"], "lead-bot", "and the box holds the id the file carries");
    assert.ok(
      JSON.stringify(view.tree()).includes("orca-ide bot list --json exited 1 without a JSON answer"),
      "the screen says in the worker's own words why there is no list",
    );
    await view.type({ type: "Input", label: "Name" }, "Delivery, renamed", { replace: true });
    await pressInstall(view);
    assert.equal(saved.length, 1, "the unread listing did not hold the save back");
    assert.equal((saved[0]?.doc as Doc)["team"]["name"], "Delivery, renamed", "the field that was edited is saved");
    assert.equal((saved[0]?.doc as Doc)["lead"]["bot"], "lead-bot", "and the lead's bot is the file's own, unchanged");
  } finally {
    await view.unmount();
  }
});

test("Reload asks Orca for its bots again, the way it asks for the other lists", async () => {
  let asked = 0;
  const { requests } = panelRequests(fileText([VERIFIER], LISTED_LEAD));
  const view = await mount(panel, {
    persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: FILE_A } },
    host: mockHost({
      requests: {
        ...requests,
        [BOT_CHOICES_REQUEST]: () => {
          asked += 1;
          return ownerBots();
        },
      },
    }),
  });
  try {
    await chooseInitialTeam(view, FILE_A);
    assert.equal(asked, 1, "opening the panel asks the worker for the bot list");
    await view.press({ type: "Button", text: "Reload" });
    await view.settled();
    assert.ok(asked >= 2, `a Reload asked the worker for the bot list again (asked ${String(asked)} times)`);
  } finally {
    await view.unmount();
  }
});

test("the install confirm names the bot it would write, by the name Orca gives it", async () => {
  const { requests } = panelRequests(fileText([VERIFIER], LISTED_LEAD), undefined, {
    state: "ready",
    bots: [{ id: "lead-bot", name: "Delivery lead" }],
  });
  const view = await mount(panel, {
    persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: FILE_A } },
    host: mockHost({
      requests: {
        ...requests,
        [BOT_INSTALL_REQUEST]: {
          state: "confirm",
          bot: "lead-bot",
          botName: "Delivery lead",
          memberCount: 1,
          confirmHash: "a".repeat(64),
          files: [{ path: "/fake/.orca/bots/lead/SOUL.md", overwrite: true }],
          registerTool: true,
        } satisfies BotInstallAnswer,
      },
    }),
  });
  try {
    await chooseInitialTeam(view, FILE_A);
    await showTab(view, "team");
    await view.press({ type: "Button", text: "Install to bot" });
    await view.settled();
    const card = JSON.stringify(view.tree());
    assert.ok(
      card.includes("Install this team on Delivery lead?"),
      `the confirm says which bot it writes, in the words the owner gave that bot; the card says ${card}`,
    );
    assert.ok(
      card.includes("This replaces Delivery lead's SOUL.md (who the bot is and how it works) with the team's lead prompt."),
      "and what it replaces there, named by the file rather than by the path it sits at",
    );
    assert.ok(
      card.includes("This adds the profiles tool to Delivery lead."),
      "and the tool this press registers, said beside the bot rather than as a command",
    );
    assert.ok(
      !card.includes("Delivery lead (lead-bot)") && !card.includes("Lead bot: lead-bot"),
      "and the confirm never says the bot's id where its name belongs",
    );
  } finally {
    await view.unmount();
  }
});

test("the missing-bot callout says the bot is one Orca does not list, and never says its id", async () => {
  const missingId = "bb7d0f3a-1c2e-4d5f-8a9b-0c1d2e3f4a56";
  const { requests } = panelRequests(fileText([VERIFIER], { ...LISTED_LEAD, bot: missingId }), undefined, ownerBots());
  const view = await mount(panel, {
    persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: FILE_A } },
    host: mockHost({
      requests: {
        ...requests,
        [BOT_INSTALL_REQUEST]: {
          state: "missingBot",
          bot: missingId,
          reason: "The lead's bot is not one of Orca's bots. Choose the lead's bot on the panel's Team tab from the bots Orca lists, then press Install to bot again.",
        } satisfies BotInstallAnswer,
      },
    }),
  });
  try {
    await chooseInitialTeam(view, FILE_A);
    await showTab(view, "team");
    await view.press({ type: "Button", text: "Install to bot" });
    await view.settled();
    const callout = view.find({ type: "Callout", label: "Create the lead bot first" });
    assert.ok(callout !== null, "the missing-bot answer draws its callout");
    const words = callout.text;
    assert.ok(
      words.includes("Lead bot: a bot Orca does not list"),
      "with no name to read, the callout says the bot is not one of Orca's rather than saying its id",
    );
    assert.ok(!words.includes(missingId), "and the id the file holds stays off the drawn screen");
  } finally {
    await view.unmount();
  }
});
