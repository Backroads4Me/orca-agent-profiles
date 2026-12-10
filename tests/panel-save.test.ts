// Saving the team file from the panel: the edits a person holds, the one request that puts them
// on disk, and what the screen does with the answer.
//
// Edits are listed by label with the value each holds, and the button that sends them is "Save".
// Nothing reads as a change until someone typed it or flipped it, and nothing is sent until that
// button is pressed. The roster above the form writes nothing on its own, so the form's
// "Member n enabled" switch is the only enabled control and it waits for the press like every
// other field.
//
// One press sends one `saveDocument`: the file on screen as its aim, the hash the edits were made
// against, and the file's own parsed text with only the edited fields changed. Keys the form
// offers no control for, and a value too long for a control, go back as they came. Clearing an
// optional field takes the key out of the document rather than leaving it empty, a field the file
// never had is never added, and `enabled` follows `setField` in `src/shared/proposal.ts`, so off
// writes `false` and on removes the key.
//
// `saved` and `unchanged` mean the worker wrote and read the file back, so the edits are gone from
// the screen and the fields hold what it found. `refused` is the worker answering and declining:
// every edit stays where it was and the worker's own reason is said. While a save is out there,
// pressing again sends nothing.
//
// `mount` runs the real panel runtime, so a button the panel does not draw is missing here the way
// it would be missing in the sidebar, and a thrown render lands in `view.errors`. The kit refuses
// to act on a disabled control, so whether Save may be pressed is read off the element's own props.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mockHost, mount, type MockRequests, type TestElement, type TestPanel } from "orca/testing";
// The harness arms test mode, which this file needs because it loads the worker for its status.
import "../dev/fixtures.ts";
import * as panel from "../src/panel/panel.tsx";
import {
  READINESS_REQUEST,
  RECHECK_REQUEST,
  SAVE_DOCUMENT_REQUEST,
  SCRUB_REQUEST,
  SET_MEMBER_REQUEST,
  STATUS_REQUEST,
  TEAM_DOCUMENT_REQUEST,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  type SaveDocumentInput,
  type ScrubAnswer,
  type SetMemberResult,
  type TargetedRequest,
  type TeamAnswer,
  type TeamDocumentAnswer,
  type TeamList,
  type WorkerStatus,
} from "../src/shared/protocol.ts";
import * as worker from "../src/worker/main.ts";
import { validTeam } from "./team-fixtures.ts";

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
  model: "local-model",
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
  return `${JSON.stringify(validTeam({ preset: { id: "starter", name: "Starter" }, team, lead, members }), null, 2)}\n`;
}

const TEXT_A = fileText(TEAM_A, LEAD_A, [MEMBER_1, MEMBER_2, MEMBER_3]);
/** `TEXT_A` with one member's instructions past what a control may carry. */
const TEXT_LONG = fileText(TEAM_A, LEAD_A, [MEMBER_1, { ...MEMBER_2, instructions: TOO_LONG }, MEMBER_3]);
/** `TEXT_A` as it stands after someone else wrote the file. */
const TEXT_REWRITTEN = fileText({ ...TEAM_A, name: "Delivery, rewritten by hand" }, LEAD_A, [MEMBER_1, MEMBER_2, MEMBER_3]);

const SCAN: ScrubAnswer = { fields: 12, clean: true, counts: {}, findings: [], lines: [], unavailable: [] };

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
 * Every request the panel makes, answered, with the team file behind it.
 *
 * `files` is what the worker reads from, so a test moves the file under the panel by writing this
 * map. The document, the roster and the answer to the save all come out of the same bytes, so no
 * two parts of the screen can describe two different files. The save answers what the test says;
 * a test that says nothing is refused, which is how a save nobody meant to allow still shows up as
 * a failed assertion rather than a silent write.
 */
function panelRequests(
  files: Map<string, FileOnDisk>,
  options: { save?: SaveAnswer } = {},
): { requests: MockRequests; saved: SaveDocumentInput[]; memberWrites: unknown[]; documentReads: string[] } {
  const saved: SaveDocumentInput[] = [];
  const memberWrites: unknown[] = [];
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
    [SAVE_DOCUMENT_REQUEST]: (input: SaveDocumentInput): SetMemberResult | Promise<SetMemberResult> => {
      saved.push(structuredClone(input));
      const answer: SaveAnswer =
        options.save ?? { status: "refused", reason: "this step saves nothing", team: teamAnswerFor(docAt(pathOf(input)), pathOf(input)) };
      return typeof answer === "function" ? answer(input) : answer;
    },
    [SET_MEMBER_REQUEST]: (input: TargetedRequest | undefined): SetMemberResult => {
      memberWrites.push(structuredClone(input));
      return { status: "unchanged", team: teamAnswerFor(docAt(pathOf(input)), pathOf(input)) };
    },
    [RECHECK_REQUEST]: (input: TargetedRequest | undefined) => statusOf(teamAnswerFor(docAt(pathOf(input)), pathOf(input))),
    [SCRUB_REQUEST]: SCAN,
    [READINESS_REQUEST]: { allowed: true, unresolved: [], fields: SCAN.fields },
  };
  return { requests, saved, memberWrites, documentReads };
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
  const view = await mount(panel, { host: mockHost({ requests }) });
  await view.settled();
  await view.type({ type: "Input", label: "Team file" }, FILE_A, { replace: true });
  await view.press({ type: "Button", text: "Open" });
  await view.settled();
  return view;
}

function controlFor(view: TestPanel, label: string): TestElement {
  const found = view.find({ label });
  if (found === null) {
    assert.fail(`the panel draws no control labelled "${label}"; the controls are ${view.findAll({}).map((element) => element.label ?? element.type).join(", ")}`);
  }
  return found;
}

function valueOf(view: TestPanel, label: string): unknown {
  return view.valueOf(controlFor(view, label));
}

/** Every string the panel drew, so a claim about the screen is a claim about the tree. */
function drawn(view: TestPanel): string[] {
  const strings: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === "string") strings.push(node);
    else if (Array.isArray(node)) node.forEach(walk);
    else if (node !== null && typeof node === "object") Object.values(node).forEach(walk);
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
      Object.values(record).forEach(walk);
    }
  };
  walk(view.tree());
  return strings;
}

/** The lines the panel added since `atRest` that talk about edits. */
function editLinesSince(view: TestPanel, atRest: ReadonlySet<string>): string[] {
  return drawn(view).filter((line) => !atRest.has(line) && /\bedit/i.test(line));
}

/** The button that sends the edits, or nothing when the panel draws none. */
function saveButton(view: TestPanel): TestElement | null {
  return view.find({ type: "Button", text: "Save" });
}

function pressSave(view: TestPanel): Promise<void> {
  return view.press({ type: "Button", text: "Save" });
}

/** Wait until `ready()` says so, and say what never arrived when it does not. */
async function until(ready: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
}

test("an edit is listed by label with the value it holds, and only an edit makes Save pressable", async () => {
  const { requests } = panelRequests(filesAsMounted());
  const view = await openPanel(requests);
  const edits: readonly (readonly [string, string])[] = [
    ["Team name", "Delivery, renamed"],
    ["Lead model", "local-model-two"],
  ];
  try {
    assert.deepEqual(view.errors, [], "the panel drew the file without throwing");
    for (const [label, value] of edits) {
      const listed = lines(view);
      assert.ok(!listed.some((line) => line.includes(label)), `nothing names "${label}" as a change before anyone edits it`);
      assert.ok(!listed.some((line) => line.includes(value)), `and nothing shows "${value}" outside its own control`);
    }
    const resting = saveButton(view);
    assert.ok(resting === null || resting.disabled === true, "with no edits held there is no Save that can be pressed");
    for (const [label, value] of edits) await view.type(controlFor(view, label), value, { replace: true });
    const listed = lines(view);
    for (const [label, value] of edits) {
      assert.ok(listed.some((line) => line.includes(label)), `the change to "${label}" is listed under its label; the screen says ${listed.join(" | ")}`);
      assert.ok(listed.some((line) => line.includes(value)), `and it is listed with the new value "${value}"`);
    }
    assert.equal(valueOf(view, "Team name"), "Delivery, renamed", "the field itself holds what was typed");
    const pressed = saveButton(view);
    assert.ok(pressed !== null && pressed.disabled === false, "with edits held, Save can be pressed");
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
    await view.type(controlFor(view, "Team name"), "Delivery, renamed", { replace: true });
    // Someone else writes the file while the edits are held, and nobody refreshes the screen. The
    // save is an answer about the bytes the person read, so it carries that hash and nothing else.
    files.set(FILE_A, { text: TEXT_REWRITTEN, hash: HASH_B });
    await pressSave(view);
    assert.equal(saved.length, 1, "one save request reached the worker");
    const input = saved[0];
    assert.ok(input !== undefined, "and it is there to read");
    assert.deepEqual(input.target, { path: FILE_A }, "the save is addressed to the file on screen");
    assert.equal(input.baseHash, HASH_A, "and carries the hash the edits were made against, not one taken at the press");
  } finally {
    await view.unmount();
  }
});

test("the document sent is the file's own text with only the edited fields changed", async () => {
  const { requests, saved } = panelRequests(filesAsMounted(), {
    save: (input) => ({ status: "saved", team: teamAnswerFor(input.doc, FILE_A) }),
  });
  const view = await openPanel(requests);
  try {
    await view.type(controlFor(view, "Team name"), "Delivery, renamed", { replace: true });
    await view.type(controlFor(view, "Member 1 instructions"), "Quote the file and the line.", { replace: true });
    await pressSave(view);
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
    assert.equal(controlFor(view, "Member 2 instructions").disabled, true, "the field nobody may edit is shown cut short");
    await view.type(controlFor(view, "Team name"), "Delivery, renamed", { replace: true });
    await pressSave(view);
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
    await view.type(controlFor(view, "Team description"), "", { replace: true });
    await view.type(controlFor(view, "Member 1 effort"), "", { replace: true });
    await view.type(controlFor(view, "Member 3 model"), "local-model-two", { replace: true });
    await view.type(controlFor(view, "Member 3 model"), "", { replace: true });
    await pressSave(view);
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
    assert.equal(valueOf(view, "Member 1 enabled"), true, "a member the file says nothing about starts on");
    assert.equal(valueOf(view, "Member 2 enabled"), false, "and one the file turned off starts off");
    await view.toggle(controlFor(view, "Member 1 enabled"));
    await view.toggle(controlFor(view, "Member 2 enabled"));
    await pressSave(view);
    const doc = saved[0]?.doc;
    assert.ok(doc !== undefined, "the save carries a document");
    assert.equal(memberAt(doc, 1)["enabled"], false, "turning a member off writes false");
    assert.equal("enabled" in memberAt(doc, 2), false, "turning one on removes the key, which is `setField`'s rule for `enabled`");
  } finally {
    await view.unmount();
  }
});

test("the roster writes nothing: the form's Member n enabled switch is the only one, and it waits for Save", async () => {
  const { requests, saved, memberWrites } = panelRequests(filesAsMounted(), {
    save: (input) => ({ status: "saved", team: teamAnswerFor(input.doc, FILE_A) }),
  });
  const view = await openPanel(requests);
  try {
    for (const name of ["Verifier", "Builder", "Runner"]) {
      assert.equal(view.find({ type: "Switch", label: name }), null, `the roster draws no switch labelled "${name}"`);
    }
    const enabled = view.findAll({ type: "Switch" }).map((element) => element.label).filter((label) => label !== undefined && /\benabled$/.test(label));
    assert.deepEqual(enabled, ["Member 1 enabled", "Member 2 enabled", "Member 3 enabled"], "one enabled switch per member, in the form");
    await view.toggle(controlFor(view, "Member 1 enabled"));
    assert.deepEqual(memberWrites, [], "flipping it asks the worker to change no member");
    assert.deepEqual(saved, [], "and no save goes out before the button is pressed");
    assert.equal(valueOf(view, "Member 1 enabled"), false, "the flip is held on the screen as an edit");
    await pressSave(view);
    assert.equal(saved.length, 1, "the press is what writes it");
  } finally {
    await view.unmount();
  }
});

for (const status of ["saved", "unchanged"] as const) {
  test(`a save the worker answers "${status}" clears the edits and shows the file it read back`, async () => {
    const files = filesAsMounted();
    const { requests, saved, documentReads } = panelRequests(files, {
      // The worker put these bytes through the one write path and read the file from disk, so the
      // answer is what the file holds now. `unchanged` is the case where it already did.
      save: (input) => {
        const text = `${JSON.stringify(input.doc, null, 2)}\n`;
        if (status === "saved") files.set(FILE_A, { text, hash: HASH_B });
        return { status, team: teamAnswerFor(JSON.parse(text) as Doc, FILE_A) };
      },
    });
    const view = await openPanel(requests);
    try {
      const atRest = new Set(lines(view));
      const typed = status === "saved" ? "Delivery, renamed" : TEAM_A.name;
      await view.type(controlFor(view, "Team name"), typed, { replace: true });
      const readsBefore = documentReads.length;
      await pressSave(view);
      assert.equal(saved.length, 1, "one save went out");
      await until(() => documentReads.length > readsBefore, "the panel to read the file back after the answer");
      await view.settled();
      assert.equal(valueOf(view, "Team name"), typed, "the field holds the value the file carries now");
      assert.ok(
        !lines(view).some((line) => line.includes("Team name")),
        `the saved change is no longer listed as an edit; the screen says ${lines(view).join(" | ")}`,
      );
      assert.deepEqual(editLinesSince(view, atRest), [], "and nothing is said about edits nobody holds any more");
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
    await view.type(controlFor(view, "Lead instructions"), "Add a line about the release.", { replace: true });
    await view.toggle(controlFor(view, "Member 2 enabled"));
    await pressSave(view);
    assert.equal(saved.length, 1, "the press reached the worker once");
    assert.ok(drawn(view).includes(reason), `the worker's reason is what a person reads; the screen says ${drawn(view).join(" | ")}`);
    assert.equal(valueOf(view, "Lead instructions"), "Add a line about the release.", "the typed edit stays where it was typed");
    assert.equal(valueOf(view, "Member 2 enabled"), true, "and the flipped switch stays flipped");
    const listed = lines(view);
    assert.ok(listed.some((line) => line.includes("Lead instructions")), "both are still listed as changes; the screen says " + listed.join(" | "));
    assert.ok(listed.some((line) => line.includes("Member 2 enabled")), "including the switch");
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
    await view.type(controlFor(view, "Team name"), "Delivery, renamed", { replace: true });
    // The press stays outstanding while the worker has not answered, as it does on a slow write.
    const first = pressSave(view).then(() => undefined, () => undefined);
    await until(() => saved.length === 1, "the first save to reach the worker");
    const second = await Promise.race([
      pressSave(view).then(() => "sent" as const, () => "refused by the screen" as const),
      new Promise<string>((resolve) => setTimeout(() => resolve("still waiting"), 250)),
    ]);
    assert.equal(saved.length, 1, `pressing Save again while a save is in flight sends nothing more; the second press ${second}`);
    release?.({ status: "saved", team: teamAnswerFor(JSON.parse(TEXT_A) as Doc, FILE_A) });
    await first;
  } finally {
    release?.({ status: "saved", team: teamAnswerFor(JSON.parse(TEXT_A) as Doc, FILE_A) });
    await view.unmount();
  }
});
