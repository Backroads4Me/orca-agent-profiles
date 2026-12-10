// The panel: what it draws, what it asks for, and the one thing it may change.
//
// The panel holds no team, so the tests below are about the boundary rather than about
// rendering. Four things are worth proving, and none of them is visible in a screenshot:
//
//   - every problem the worker reported reaches the screen, in the worker's own words, and a
//     member whose agent is missing is named once rather than once per slot (amendment 55);
//   - the enabled toggle travels as one request and the panel draws the worker's answer, so
//     what is on screen is the file, not the click (design part 4);
//   - the owner's decision that a finding is not private is memory alone: never persisted, and
//     never the authority for whether an export may go ahead. The worker recomputes the report
//     from the file and answers that, and an acceptance carried across the boundary as plain
//     data still resolves there (amendments 63, 70, 74);
//   - the panel's own display state is the only thing it stores, and its bundle stays a panel's
//     bundle - the schema and its zod stay on the worker's side (amendment 53).
//
// `mount` runs the real panel runtime and Orca's own checks, so a dropped prop, a refused host
// call or a thrown render fails here the way it would fail in the sidebar.
import assert from "node:assert/strict";
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { mockHost, mount, mountWorker, type MockRequests, type TestElement, type TestPanel } from "orca/testing";
import type { Tone } from "orca";
import ts from "typescript";
import { BROWSER_FILE_LIMIT_BYTES } from "../dev/browser-targets.ts";
import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { assertPairCoverage, checkFileText, scenariosFor, scenarioNames } from "../dev/check-scenarios.ts";
import { askWorker } from "./worker-host.ts";
import * as panel from "../src/panel/panel.tsx";
import {
  PANEL_REQUESTS,
  READINESS_REQUEST,
  RECHECK_REQUEST,
  SAVE_DOCUMENT_REQUEST,
  SCRUB_REQUEST,
  SET_MEMBER_REQUEST,
  STATUS_REQUEST,
  TEAM_CHANGED_EVENT,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  TEAM_DOCUMENT_REQUEST,
  type TargetedRequest,
  type TeamDocumentAnswer,
  type ReadinessInput,
  type ScrubAnswer,
  type SetMemberResult,
  type TeamList,
  type TeamAnswer,
  type WorkerStatus,
  UNVERIFIED_WORD,
} from "../src/shared/protocol.ts";
import { BADGE_LABEL, BADGE_TONE, type BadgeTone, type BadgeLayer } from "../src/shared/badges.ts";
import { DISPATCH_SKILL_DEFAULT, NOT_SAID, PROJECT_MODE_DEFAULT, SELECTION_DEFAULT } from "../src/shared/defaults.ts";
import { BAR_ONLY, forbiddenPhraseHits, forbiddenVocabulary, STATE_ROWS } from "./state-table.ts";
import {
  MEMBER_SORT_KEY,
  type MemberSort,
  SECTIONS_KEY,
} from "../src/panel/display-state.ts";
import { validateTeam } from "../src/shared/schema.ts";
import { unresolved } from "../src/shared/scrubber.ts";
import { TEAM_TARGET_ORIGINS } from "../src/shared/team-target.ts";
import * as worker from "../src/worker/main.ts";
import { nodeReadFs } from "../src/worker/teams.ts";
import { nodeWriteFs } from "../src/worker/fs-writer.ts";
import { TEAM_ANSWER_STATES } from "../src/shared/protocol.ts";
import { statesCovered, type StateRow, WORDING } from "./state-table.ts";
import { validTeam, validTeamText } from "./team-fixtures.ts";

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

/**
 * The status line beside the team above. Its `bar` is the worker's own sentence, written by
 * `statusFrom`, and the fixture is held to it below: a check fixture that types its own prose can
 * pass while the real worker says something else, which is how the status bar and the panel first
 * parted company.
 */
const CLEAN_STATUS: WorkerStatus = {
  checked: true,
  team: CLEAN_TEAM,
  problems: [],
  hostFactsUnavailable: [],
  bar: { text: "Profiles: OK", tone: "success", tooltip: `Agent Profiles: no problems. Team file: ${CHECKED_TEAM}` },
};

/** One entry per layer, on three different members, so each badge and each list has one job. */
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

const CLEAN_SCAN: ScrubAnswer = { path: CHECKED_TEAM, fields: 42, clean: true, counts: {}, findings: [], lines: [], unavailable: [] };

const DIRTY_SCAN: ScrubAnswer = {
  path: CHECKED_TEAM,
  fields: 42,
  clean: false,
  counts: { "host name": 1, "ipv4 address": 2 },
  findings: [
    { path: "team.description", rule: "host name", tier: "definite", count: 1, digest: "a".repeat(64) },
    { path: "members.0.whenToUse", rule: "ipv4 address", tier: "possible", count: 2, digest: "b".repeat(64) },
  ],
  lines: ["team.description: 1 host name", "members.0.whenToUse: 2 possible ipv4 addresses"],
  unavailable: [],
};

const LIST: TeamList = { current: CHECKED_TEAM, dir: "/project/work", files: [CHECKED_TEAM] };

/** Every request the panel makes, answered. A name left out rejects, and the panel says so. */
/**
 * The status that belongs with an answer: the worker's own renderer over that answer, counting what
 * its save gate counts. A mock that typed its own status line could put "no problems" above a
 * roster carrying a defect that blocks a save, which is the parting the ruling forbids. The
 * counting rule itself is pinned against the real worker in `tests/worker.test.ts`.
 */
function statusForTeam(answer: TeamAnswer): WorkerStatus {
  const problems =
    answer.state === "team"
      ? answer.issues.filter((entry) => entry.layer === "structure").map((entry) => `${entry.path}: ${entry.message}`)
      : [];
  return worker.statusFrom(answer, problems, []);
}

/**
 * The entries the rules reported without refusing them, spelled out here rather than read from the
 * module under test: the same rule `entryGroup` states, written independently so a screen and the
 * helper cannot agree with each other and disagree with the validator.
 */
function reportedOf(answer: TeamAnswer): number {
  return answer.state === "team" ? answer.issues.filter((entry) => entry.layer === "host" || entry.layer === "incomplete").length : 0;
}

/**
 * The entries this host could not answer, spelled out here for the same reason `reportedOf` is: a
 * screen and a helper must not be able to agree with each other and disagree with the validator. The
 * held count decides what a callout may claim, so the test needs its own reading of it.
 */
function heldOf(answer: TeamAnswer): number {
  return answer.state === "team" ? answer.issues.filter((entry) => entry.layer === "unverified").length : 0;
}

/**
 * The words a problem row can carry, derived from the table that decides what each one means, so this
 * list cannot fall behind the validator's vocabulary.
 */
/**
 * What a badge's words mean, taken from the table that chose them: a layer name means its own layer, and
 * a member label means the layer the entry behind it carried. Read this way the colour a badge wears is
 * checked against the meaning behind its words whichever kind of badge it is, which matters because the
 * `neutral` arm of the panel's map is reached almost entirely by member badges - the Problems card never
 * lists an entry nobody could check, so no layer badge ever says `unverified`.
 */
const BADGE_MEANING = new Map<string, BadgeTone>();
for (const [layer, tone] of Object.entries(BADGE_TONE) as [BadgeLayer, BadgeTone][]) {
  BADGE_MEANING.set(layer, tone);
}
for (const labels of Object.values(BADGE_LABEL)) {
  for (const [layer, label] of Object.entries(labels) as [BadgeLayer, BadgeTone][]) {
    BADGE_MEANING.set(label, BADGE_TONE[layer]);
  }
}

/** Which of the three meanings the assertions below have actually seen a badge wear. */
const meaningsWorn = new Set<BadgeTone>();

/**
 * The colour each meaning wears, written out here rather than read from the panel, because the map at
 * the panel's edge is the thing being held to. An entry the rules refused is `danger`; one they
 * reported without refusing is a `warning`; an entry nobody could check, and a slot whose rule this
 * host does not carry, are `neutral`. None of them is green: nothing the validator returns
 * establishes that a file is right, and the map used to be a table no test read.
 */
const EXPECTED_ORCA_TONE: Record<BadgeTone, Tone> = { problem: "danger", warning: "warning", neutral: "neutral" };


/**
 * The callouts mounted inside the card with this title, read out of the tree rather than matched by
 * title. A card's colour is a claim about the one quantity it draws, so an assertion about that claim
 * has to know which card wore it; scanning every callout on the screen would hold the Problems card's
 * green tick to the privacy scan's facts.
 */
function calloutsInCard(view: TestPanel, title: string): { tone: string; title: string }[] {
  const found: { tone: string; title: string }[] = [];
  const walk = (node: unknown, inside: boolean): void => {
    if (node === null || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    const props = record["props"];
    const named = props !== null && typeof props === "object" ? (props as Record<string, unknown>) : {};
    if (record["type"] === "Callout" && inside) {
      found.push({ tone: String(named["tone"] ?? ""), title: String(named["title"] ?? "") });
    }
    const within = inside || (record["type"] === "Card" && named["title"] === title);
    for (const value of Object.values(record)) {
      if (Array.isArray(value)) value.forEach((each) => walk(each, within));
      else walk(value, within);
    }
  };
  walk(view.tree(), false);
  return found;
}

/**
 * The tones a callout may wear. Typed against Orca's own `Tone`, so a name that is not a tone is a
 * compile error rather than a test that never matches, and a tone drawn outside this list is a tone
 * the panel picked for itself.
 */
const CALLOUT_TONES = ["success", "warning", "danger", "neutral"] as const satisfies readonly Tone[];

/** Every request the panel makes, answered. A name left out rejects, and the panel says so. */
function answers(overrides: Partial<MockRequests> = {}): MockRequests {
  const chosen = overrides[TEAM_STATUS_REQUEST];
  const team = typeof chosen === "function" || chosen === undefined ? CLEAN_TEAM : chosen;
  const said = statusForTeam(team);
  return {
    [STATUS_REQUEST]: said,
    [TEAM_LIST_REQUEST]: LIST,
    [TEAM_STATUS_REQUEST]: team,
    // The fields beside the cards are drawn only from a document the worker handed
    // over. These scenarios are about the cards and the roster, so the answer here is
    // the honest one for a file whose text was never asked for: none came, and no
    // field is drawn. The rows that test the fields mount the worker for real.
    [TEAM_DOCUMENT_REQUEST]: { state: "unavailable", reason: "no document was asked for in this scenario", team } satisfies TeamDocumentAnswer,
    [SET_MEMBER_REQUEST]: { status: "unchanged", team } satisfies SetMemberResult,
    [RECHECK_REQUEST]: said,
    [SCRUB_REQUEST]: CLEAN_SCAN,
    [READINESS_REQUEST]: { allowed: true, unresolved: [], fields: CLEAN_SCAN.fields },
    ...overrides,
  };
}

async function openPanel(requests: MockRequests, panelOptions: Parameters<typeof mount>[1] = {}): Promise<TestPanel> {
  const view = await mount(panel, { host: mockHost({ requests }), ...panelOptions });
  await view.settled();
  return view;
}

/** Every string the panel drew, so a claim about what is on screen is a claim about the tree. */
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

// Every label the shared badge table can put on a member badge, plus the three the roster adds. The
// test below compares this list with the table, because a word the sweep does not name is a word no
// forbidden claim is ever checked against.
const MEMBER_BADGES = [
  "OK",
  "hidden from the lead",
  "read the list",
  "agent unusable",
  "agent not offered",
  "agent left blank",
  "agent not checked here",
  "whenToUse empty",
  "model unusable",
  "model not offered",
  "model not checked here",
  "effort unusable",
  "effort refused",
  "effort not checked here",
];

/**
 * `MEMBER_BADGES` is the list the vocabulary sweep filters by: a badge whose words are not in it is
 * never read against a row's forbidden words, so a label missing from the list is a label no forbidden
 * claim can ever be caught on. It used to be a hand copy of the panel's badge table and had drifted -
 * five labels it named that the shared table never produced, and `agent left blank`, which the table
 * does produce, missing from it. The list stays written out, because a claim somebody can read is the
 * point; the equality below is what stops it drifting again.
 */
test("the badge words the sweep filters by are the words the table can produce", () => {
  // The table's values are complete labels ("agent left blank"), chosen by slot and layer.
  const produced = Object.values(BADGE_LABEL).flatMap((slot) => Object.values(slot));
  const panelOwns = ["OK", "read the list", "hidden from the lead"];
  assert.deepEqual(
    [...MEMBER_BADGES].sort(),
    [...produced, ...panelOwns].sort(),
    `the sweep's list and the labels the shared table can put on a member badge (${produced.length} from the table, plus ${panelOwns.length} the roster adds) have come apart; the sweep cannot see a word it does not name`,
  );
});

test("the panel draws the team the worker answers with", async () => {
  const view = await openPanel(answers());
  try {
    assert.ok(drawn(view).includes("Delivery"), "the team's name is drawn from the worker's answer");
    assert.deepEqual(
      view.findAll({ type: "Switch" }).map((element) => element.label),
      [],
      "the roster writes nothing, so it offers no switch; the enabled controls are the form's, and this scenario hands over no document to fill them from",
    );
    assert.deepEqual(view.rowsOf({ type: "Table" }), ["members.0", "members.1"], "the roster keeps the file's own order");
    assert.ok(drawn(view).some((text) => text.includes("1 of 2 shown to the lead")), "how many members the lead may pick is said");
    assert.ok(drawn(view).includes(CHECKED_TEAM), "the file on screen is named, not implied");
    assert.deepEqual(view.errors, [], "and nothing threw on the way there");
  } finally {
    await view.unmount();
  }
});

test("the roster's Selection column says whose value a member's selection is", async () => {
  // `selection` is optional on disk and the schema decides what its absence means, so a file that
  // never mentions the key holds no token to print. The column used to print the schema's answer as
  // though the file had given it, which showed a member the author never classified as `auto`: the
  // same word a decision produces, on a screen with nothing to tell the two files apart.
  const oneSaid: TeamAnswer = {
    ...CLEAN_TEAM,
    members: [
      { name: "Engineer", enabled: true, whenToUse: "Writes the change and pushes the branch.", notFor: "", writes: true },
      { name: "Verifier", enabled: true, selection: "named-only", whenToUse: "Reads the diff.", notFor: "", writes: false },
    ],
  };
  const view = await openPanel(answers({ [TEAM_STATUS_REQUEST]: oneSaid }));
  try {
    const words = drawn(view);
    assert.ok(words.includes("named-only"), "a member the file classifies is drawn with what the file said");
    assert.ok(
      words.includes(`${SELECTION_DEFAULT} (the default: ${NOT_SAID})`),
      `a member the file never classifies is drawn with the default and whose default it is: ${JSON.stringify(words.filter((word) => /auto|default/.test(word)))}`,
    );
    assert.equal(
      words.filter((word) => word === SELECTION_DEFAULT).length,
      0,
      "the bare token is not drawn for a member the file says nothing about, because it is not a fact about that file",
    );
  } finally {
    await view.unmount();
  }
});

test("every problem the worker reported is on the screen, and one badge per member", async () => {
  const view = await openPanel(answers({ [TEAM_STATUS_REQUEST]: BROKEN_TEAM }));
  try {
    for (const issue of BROKEN_TEAM.issues.filter((entry) => entry.layer !== "unverified")) {
      const line = `${issue.path}: ${issue.message}`;
      assert.ok(drawn(view).includes(line), `the problem list carries the worker's own line: ${line}`);
    }
    const badges = view.findAll({ type: "Badge" }).filter((element) => element.text !== undefined && MEMBER_BADGES.includes(element.text));
    assert.equal(badges.length, BROKEN_TEAM.members.length, "a member gets exactly one badge, whatever the validator said about it");
    assert.deepEqual(
      badges.map((element) => element.text),
      ["whenToUse empty", "agent not offered", "read the list"],
      "the badge is the slot that matters most: no whenToUse, an agent this host does not offer, and an entry about no single slot",
    );
    assert.ok(
      drawn(view).some((text) => text === `${String(statusForTeam(BROKEN_TEAM).problems.length)} counted, the same lines the status line numbers`),
      "the card numbers one list and says whose: the bar's, so the two surfaces cannot hold two counts of problems",
    );
    assert.equal(
      statusForTeam(BROKEN_TEAM).bar.text,
      "Profiles: 1",
      "and the number the bar shows is that same count, not everything the validator had to say",
    );
    assert.ok(
      drawn(view).some((text) => text === "Reported by the rules, and refused by none of them."),
      "what the rules reported without refusing it keeps a heading of its own instead of being dropped or counted twice",
    );
  } finally {
    await view.unmount();
  }
});

test("what this host could not answer is listed, and counted as no problem", async () => {
  const view = await openPanel(answers({ [TEAM_STATUS_REQUEST]: BROKEN_TEAM }));
  try {
    const held = BROKEN_TEAM.issues.filter((entry) => entry.layer === "unverified");
    for (const entry of held) {
      assert.ok(drawn(view).includes(`${entry.path}: ${entry.message}`), `the unanswered fact is named: ${entry.path}`);
    }
    assert.ok(
      drawn(view).some((text) => text.includes("counted as no problem")),
      "and it says so, rather than leaving a person to work out which lines matter",
    );
    assert.ok(!drawn(view).some((text) => text.startsWith("Profiles: 2")), "the status line keeps its own count");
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
    }),
  );
  try {
    await view.type({ type: "Input", label: "Team name" }, "Delivery, renamed", { replace: true });
    await view.press({ type: "Button", text: "Save" });
    await view.settled();
    assert.ok(drawn(view).includes("a plugin check writes no files"), "the refusal's own reason is what a person reads");
    assert.equal(view.valueOf({ type: "Input", label: "Team name" }), "Delivery, renamed", "and the change stays where it was typed");
    // A refusal is the worker answering, not the worker failing, so it wears its own title and
    // its own tone rather than the silence of an unanswered request.
    const refusal = view.findAll({ type: "Callout", label: WORDING.refusedChange.title });
    assert.equal(refusal.length, 1, "the refusal is one callout of its own, under the one title the table gives it");
    assert.equal(refusal[0]?.props["tone"], WORDING.refusedChange.tone, "and it carries the table's tone, because a refusal is not a note");
    assert.ok(!drawn(view).includes(WORDING.unanswered.title), "and it is not reported as silence");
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

test("the member sort is display state, and it comes back next time", async () => {
  const host = mockHost({ requests: answers() });
  const view = await mount(panel, { host });
  try {
    await view.settled();
    assert.deepEqual(view.rowsOf({ type: "Table" }), ["members.0", "members.1"], "the file's order first");
    await view.sort({ type: "Table" }, "writes");
    const sorted = view.rowsOf({ type: "Table" });
    assert.deepEqual(sorted, ["members.1", "members.0"], "the member that writes nothing sorts first by writes");
    assert.deepEqual(host.data().storage[MEMBER_SORT_KEY], { column: "writes", direction: "asc" }, "the choice is the panel's own, in its own key");
    await view.unmount();

    const kept = host.data().storage[MEMBER_SORT_KEY] as MemberSort;
    const again = await mount(panel, { host: mockHost({ requests: answers(), storage: { [MEMBER_SORT_KEY]: kept } }) });
    try {
      await again.settled();
      assert.deepEqual(again.rowsOf({ type: "Table" }), sorted, "and the next opening sorts the same way");
    } finally {
      await again.unmount();
    }
  } finally {
    await view.unmount();
  }
});

test("acceptances are memory only, and the worker answers whether an export may go ahead", async () => {
  const sent: ReadinessInput[] = [];
  const view = await openPanel(
    answers({
      [SCRUB_REQUEST]: DIRTY_SCAN,
      // The worker keeps saying two findings are unresolved no matter what is accepted: the
      // panel's own view of what it accepted may never decide this (amendment 74).
      [READINESS_REQUEST]: (input) => {
        sent.push(structuredClone(input ?? { accepted: [] }));
        return { allowed: false, unresolved: DIRTY_SCAN.findings, fields: DIRTY_SCAN.fields };
      },
    }),
  );
  try {
    assert.ok(drawn(view).includes("team.description: 1 host name"), "the definite finding is named by class");
    assert.ok(drawn(view).includes("members.0.whenToUse: 2 possible ipv4 addresses"), "the possible one says possible on the row");
    assert.ok(drawn(view).some((text) => text.includes("2 findings still to decide")), "the worker's answer is what the panel reports");

    await view.press({ type: "Button", text: "Accept" });
    await view.press({ type: "Button", text: "Accept all possible findings" });

    assert.ok(sent.length >= 2, "each gesture asks the worker again");
    const last = sent[sent.length - 1] as ReadinessInput;
    assert.deepEqual(
      last.accepted.map((acceptance) => [acceptance.path, acceptance.rule, acceptance.digest]),
      [
        ["team.description", "host name", "a".repeat(64)],
        ["members.0.whenToUse", "ipv4 address", "b".repeat(64)],
      ],
      "both gestures sent their acceptances to the worker as plain data",
    );
    assert.ok(drawn(view).some((text) => text.includes("2 findings still to decide")), "and the panel still reports the worker's answer");
    assert.ok(drawn(view).includes("accepted"), "its own rows say which ones it has accepted");

    assert.ok(!JSON.stringify(view.host.data()).includes("a".repeat(64)), "no acceptance is persisted, in storage, settings or secrets (amendment 70)");
    const persisted = Object.keys(view.persisted.storage).filter((key) => key !== MEMBER_SORT_KEY && key !== SECTIONS_KEY);
    assert.deepEqual(persisted, [], "whatever the panel persists, it is not an acceptance or a team (amendment 70)");
  } finally {
    await view.unmount();
  }
});

test("an acceptance made in the panel still resolves in the worker's context", async () => {
  // Amendment 74's claim, measured: the gesture happens here, the answer happens there, and
  // what crosses is JSON. A second JavaScript context that holds the same report resolves it.
  const report = { findings: DIRTY_SCAN.findings, counts: DIRTY_SCAN.counts, clean: DIRTY_SCAN.clean, summary: () => DIRTY_SCAN.lines };
  assert.equal(unresolved(report, []).length, 2, "nothing accepted: both findings block");
  const asPanelsSawThem = structuredClone(DIRTY_SCAN.findings.map((finding) => ({ path: finding.path, rule: finding.rule, digest: finding.digest })));
  assert.deepEqual(unresolved(report, asPanelsSawThem), [], "accepted there, resolved here");
});

// The worker can answer the scan with findings and no sentences at all, and the panel then has
// to say, in its own words, which of them are only a shape that is sometimes innocent. With the
// worker's own lines on screen an assertion there is satisfied by the worker, so this scan
// carries none: anything that reads `possible` below was written by the panel.
test("the panel itself says which findings are only possible", async () => {
  const noSentences: ScrubAnswer = { ...DIRTY_SCAN, lines: [] };
  const view = await openPanel(answers({ [SCRUB_REQUEST]: noSentences }));
  try {
    await view.settled();
    const drawnLines = drawn(view);
    assert.ok(
      drawnLines.some((text) => text.includes("members.0.whenToUse: 2 possible ipv4 address")),
      "the row the worker said nothing about still names its tier, in the panel's own title",
    );
    assert.ok(
      drawnLines.some((text) => text.includes("possible: a shape that is sometimes innocent")),
      "and its description says what accepting a possible finding means",
    );
    assert.ok(
      drawnLines.some((text) => text.includes("credential format or a fact about this machine")),
      "the definite one reads differently, so the two tiers are not the same sentence",
    );
  } finally {
    await view.unmount();
  }
});

// The host's two size limits fail in two different ways, and only one of them is loud. A text
// node over 16 KiB refuses the render outright; a prop over 1,024 characters quietly takes
// something else away - an oversized Table cell discards the whole row set and Orca draws a
// placeholder, and an oversized ListItem key refuses the render. A person who writes a long
// `whenToUse` today would lose the roster and every toggle in it with no error on screen, so
// the probes below put a long value where each limit bites and assert that nothing was dropped
// and nothing warned, rather than merely that what survived was short.
test("a long team file still draws the whole roster, with nothing dropped", async () => {
  // The host validates every prop at 1,024 characters, and past that it refuses the whole
  // render rather than dropping one attribute. Two lengths are measured: just past the cap, and
  // well past it, because a clipped value that happens to land under the cap proves nothing.
  for (const length of [1_025, 2_049]) {
    const longProp = "p".repeat(length);
    const longChild = "c".repeat(20_000);
    const longPath = `/${"d".repeat(2_000)}/team.team.json`;
    // The held row keyed itself on the validator's own words, so the probe asks the validator
    // for them rather than paraphrasing: `claude` is never refused an unlisted model, so a
    // member carrying a pasted model id reaches the `effort` rule, whose sentence interpolates
    // that id and so grows with the file. `path:message` of the entry it returns is the key.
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
    const heldKey = `${heldEntry.path}:${heldEntry.message}`;
    const over: TeamAnswer = {
      ...CLEAN_TEAM,
      path: longPath,
      team: longChild,
      description: longChild,
      members: [
        { ...CLEAN_TEAM.members[0]!, name: longProp, whenToUse: longProp },
        { ...CLEAN_TEAM.members[1]!, notFor: longProp },
      ],
      // A validator line whose path carries a key nobody typed, which reaches a row key and a
      // text child, and a privacy finding whose path and rule are the same length, which reach
      // a ListItem key, a title and a description.
      issues: [
        ...CLEAN_TEAM.issues,
        { path: `${"i".repeat(length)}.agent`, message: "an entry about a field this long named", layer: "structure" },
        { ...heldEntry, layer: "unverified" as const },
      ],
    };
    const longFinding: ScrubAnswer = {
      ...DIRTY_SCAN,
      lines: [],
      findings: [{ path: `${"f".repeat(length)}.whenToUse`, rule: "r".repeat(length), tier: "definite", count: 1, digest: "a".repeat(64) }],
    };
    // The key the held row built for itself out of this entry. The probe only means anything if
    // that key is one the host would refuse, so the length is asserted rather than assumed.
    assert.ok(heldKey.length > 1_024, `the held row's old key was only ${String(heldKey.length)} characters`);
    const view = await openPanel(
      answers({
        [TEAM_STATUS_REQUEST]: over,
        [TEAM_LIST_REQUEST]: { current: longPath, dir: `/${"d".repeat(2_000)}`, files: [longPath] },
        [SCRUB_REQUEST]: longFinding,
      }),
    );
    try {
      await view.settled();
      assert.deepEqual(view.warnings, [], `Orca dropped no prop of what the panel drew at ${String(length)} characters`);
      assert.deepEqual(view.errors, [], "and refused no part of the render");
      assert.deepEqual(
        view.rowsOf({ type: "Table" }),
        ["members.0", "members.1"],
        `a ${String(length)}-character whenToUse and member name cost the roster nothing`,
      );
      const rows = view.findAll({ type: "Row" }).filter((element) => (element.key ?? "").startsWith("control.members"));
      assert.equal(rows.length, CLEAN_TEAM.members.length, "one control row per member is on the screen");
      for (const element of rows) {
        assert.ok((element.key ?? "").length <= 1_024, `the row key is a prop: ${(element.key ?? "").length} characters`);
      }
      // The held row is the one whose key came from this entry, so it is asserted as something
      // drawn, not as text somewhere: a render the host rejected has no roster and no rows
      // under it either, which is how this probe originally came to pass over a refused panel.
      assert.ok(
        drawn(view).includes("Held back from Import and Install"),
        "and the held list is still a card on the screen",
      );
      assert.ok(
        drawn(view).some((text) => text.startsWith("members.0.effort: could not check on this host")),
        "with its own line readable, clipped rather than gone",
      );
      for (const text of drawn(view)) {
        assert.ok(Buffer.byteLength(text, "utf8") <= 16_384, `Orca drops a text node over 16 KiB; this one is ${Buffer.byteLength(text, "utf8")} bytes`);
      }
      assert.ok(
        drawn(view).some((text) => text.includes("1 of 2 shown to the lead")),
        "the card is still describing the real roster, not a placeholder",
      );
    } finally {
      await view.unmount();
    }
  }
});

test("the panel asks nothing Orca would refuse, and drops no props", async () => {
  for (const requests of [answers(), answers({ [TEAM_STATUS_REQUEST]: BROKEN_TEAM, [SCRUB_REQUEST]: DIRTY_SCAN }), answers({ [TEAM_STATUS_REQUEST]: { state: "none", searchedFrom: CHECKED_TEAM.slice(0, CHECKED_TEAM.lastIndexOf("/")) } })]) {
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

test("the check fixture answers the names the worker registers", async () => {
  const scenarios = await scenariosFor();
  assert.deepEqual(Object.keys(scenarios), scenarioNames(), "one scenario per row that renders, in the table's own order");
  for (const [scenario, given] of Object.entries(scenarios)) {
    assert.deepEqual(
      Object.keys(given.requests).sort(),
      [...PANEL_REQUESTS].sort(),
      `${scenario}: the fixture answers every request the panel makes, so a render is not silently half-built`,
    );
  }
});

/**
 * The bar each scenario carries, measured against the ruling's table rather than against the
 * fixture. The text is the sentence the state owns and the tone is the one the row declares for
 * it, both written by hand in the table rather than re-derived from the rule the worker prints:
 * a comparison against that rule could only show a function agreeing with itself. The instruction
 * to open the panel appears where a person standing at
 * the bar needs it. This is the half that catches a wrong *rule*; the half that catches a fixture
 * drifting from the worker is the byte comparison against `dist/panel.check.ts` below.
 */
test("every check scenario's status line obeys the ruling's table", async () => {
  const scenarios = await scenariosFor();
  for (const [scenario, given] of Object.entries(scenarios)) {
    const row = STATE_ROWS.find((candidate) => scenarioNames([candidate])[0] === scenario);
    assert.ok(row !== undefined, `${scenario}: a scenario with no row behind it is a screen nobody specified`);
    const said = given.requests[STATUS_REQUEST] as WorkerStatus | string;
    // One scenario is allowed to have no status line at all, and only one: the request that did not
    // answer. A check cannot hold a request open, so that scenario's requests throw; asserting on a
    // status it does not have would mean inventing one.
    if (typeof said === "string") {
      assert.equal(row.id, "P2-unanswered", `${scenario}: only the unanswered row may answer nothing`);
      continue;
    }
    const problems = said.problems;
    // The bar's text and tone come from one rule - `barTextFor` and `statusTone` in
    // `src/shared/protocol.ts` - which the worker prints. Holding the fixture to that rule would
    // only show a function agreeing with itself, so what the fixture is held to is the row's
    // hand-written reading: the fact a row can get wrong, which is what lets a row fix a claim
    // without fixing the code beside it.
    const declared = row.bar;
    assert.ok(declared !== undefined, `${scenario}: a row whose scenario answers with a bar has to declare the reading it expects`);
    if (declared.text.includes("<dir>")) {
      // The one sentence the ruling spells out with a path in it, held to the same three things the
      // worker row holds it to: the sentence, the directory's own name, and the item's limit.
      const sentence = declared.text.slice(0, declared.text.indexOf("<dir>"));
      assert.ok(said.bar.text.startsWith(sentence), `${scenario}: the line the fixture carries opens as the ruling writes it (${said.bar.text})`);
      assert.ok(said.bar.text.endsWith(row.unlistable ?? "unlistable"), `${scenario}: and names the directory it could not read (${said.bar.text})`);
      assert.ok(said.bar.text.length <= 64, `${scenario}: and stays inside what the item accepts (${String(said.bar.text.length)} characters)`);
    } else {
      assert.equal(said.bar.text, declared.text, `${scenario}: the line the fixture carries is not the reading the table gives this state`);
    }
    assert.equal(said.bar.tone, declared.tone, `${scenario}: the tone the fixture carries is not the tone the table gives this state`);
    assert.equal(
      said.checked,
      said.team.state !== "unchecked" && said.team.state !== "checkFailed",
      `${scenario}: checked says the check finished, which a crashed one and a pending one both deny`,
    );
    if (problems.length > 0) {
      assert.ok(said.bar.tooltip.includes(BAR_ONLY[0]!), `${scenario}: a counted problem tells a person where to go read it`);
    }
  }
});

/**
 * The rows' declared bars have to stay hand-written, and this is the check that keeps them so.
 *
 * What keeps the item honest is a live worker's line against a sentence somebody wrote in the table:
 * a person can write the wrong sentence and be contradicted. Ask the table to compute that sentence
 * from `barTextFor` - the function the worker prints, and the only home the rule has - and the
 * comparison passes for every possible input while proving nothing at all.
 *
 * So this reads the table with the TypeScript parser rather than as text. A scan was tried, and two
 * ordinary edits walked straight past it: a comment left inside the row's span satisfied the "is a
 * literal" half, because a scan cannot tell a comment from code, and `import { barTextFor as ruleText }`
 * walked past the ban, because a ban written against a name never sees the referent behind an alias.
 * The parser is told neither. The value node of each property has to be a string literal, in the
 * object that is that row's bar, and an import has to answer for what it refers to rather than for
 * what it happens to be called. Reading with the parser is how the ban on a forged default in the
 * editor's tests was settled too, for the same reason: deciding it from text means writing a parser,
 * and a hand-written one drifts quietly.
 *
 * Its limit, which a reader who relies on this should know. The check parses a file it names, so it can be
 * pointed at a byte copy of that file: the copy holds the very literals the live module computed, every
 * value assertion still passes, and the check certifies a table nobody edits. Nothing inside the check can
 * see that, because the name it was given is all it has to go on. What stands in the way is the pair of
 * lines below that name what it reads twice - through the resolver the import goes through, and off this
 * file's own location - so the attack has to delete a binding rather than redirect a read, which puts it
 * in a diff somebody reads. Those two lines are the load-bearing part of this check. They deserve the
 * scrutiny the check itself never gets, and a change to them is not a refactor.
 */
test("a row states its bar in its own words, and the table cannot reach the rule under another name", () => {
  // The bytes parsed have to be the bytes of the module this suite imported, or the check holds a
  // copy while the assertions below are made against the live rows.
  const resolved = import.meta.resolve("./state-table.ts");
  // Two independent ways of naming the same module: the resolver the import goes through, and the
  // specifier read off this file's own location. A check that reads a byte copy of the table while the
  // rows it asserts come from the live module passes every value test, because the copy holds the very
  // literals the live module computed - so the two names have to be made to agree.
  assert.equal(resolved, new URL("./state-table.ts", import.meta.url).href, "the table this suite imports and the table this check reads are two different files, so the check can be pointed at a copy while the rows come from elsewhere");
  const tablePath = fileURLToPath(resolved);
  const source = readFileSync(tablePath, "utf8");
  const file = ts.createSourceFile(tablePath, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  // The parser's own syntactic diagnostics, which are not on the public `SourceFile` type, read
  // through the shape the parser leaves behind. A table that stopped parsing would otherwise come
  // back below as "no such row", which blames the table for what is a syntax failure.
  const diagnostics = (file as unknown as { parseDiagnostics?: readonly { messageText: string }[] }).parseDiagnostics ?? [];
  assert.equal(diagnostics.length, 0, `the table does not parse, so nothing below can tell a literal from a call: ${JSON.stringify(diagnostics.map((each: { messageText: string }) => each.messageText))}`);

  const declared = STATE_ROWS.filter((row) => row.bar !== undefined);
  assert.ok(declared.length > 0, "no row declares a bar at all, which would make this the vacuous check it exists to catch");

  /** The value a named property of this object literal holds, as a node. */
  const propertyOf = (object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined => {
    for (const property of object.properties) {
      if (!ts.isPropertyAssignment(property)) continue;
      const key = property.name;
      if ((ts.isIdentifier(key) || ts.isStringLiteral(key)) && key.text === name) return property.initializer;
    }
    return undefined;
  };

  // A row is an object literal with an `id`, and its bar is a property of that same object. A scan
  // could be satisfied by a value that merely sat near the id; three rows declare the same bar, and a
  // comment could sit anywhere inside the span. An object literal cannot be fooled that way.
  const rowsById = new Map<string, ts.ObjectLiteralExpression>();
  const collect = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const id = propertyOf(node, "id");
      if (id !== undefined && ts.isStringLiteral(id) && !rowsById.has(id.text)) rowsById.set(id.text, node);
    }
    ts.forEachChild(node, collect);
  };
  collect(file);

  const shape = (node: ts.Expression): string => {
    if (ts.isNoSubstitutionTemplateLiteral(node)) return "a template literal";
    if (ts.isTemplateExpression(node)) return "a template with a substitution in it";
    if (ts.isBinaryExpression(node)) return "built by concatenation";
    if (ts.isCallExpression(node)) return "the result of a call";
    if (ts.isIdentifier(node)) return `the identifier ${node.text}`;
    if (ts.isConditionalExpression(node)) return "chosen by a condition";
    return `a node the table has no business putting here (${ts.SyntaxKind[node.kind]})`;
  };

  for (const row of declared) {
    const object = rowsById.get(row.id);
    assert.ok(object !== undefined, `${row.id}: the table has no row object carrying this id, so its reading belongs to no row`);
    const bar = propertyOf(object!, "bar");
    assert.ok(
      bar !== undefined && ts.isObjectLiteralExpression(bar),
      `${row.id}: its bar is not an object written out in the row, so its reading was computed, borrowed or spread rather than stated`,
    );
    for (const [field, value] of [["text", row.bar!.text], ["tone", row.bar!.tone], ["says", row.bar!.says]] as const) {
      const node = propertyOf(bar!, field);
      assert.ok(node !== undefined, `${row.id}: its bar carries no ${field}, and the row owes one in its own words`);
      assert.ok(
        ts.isStringLiteral(node!),
        `${row.id}: its ${field} is ${shape(node!)}, not a sentence somebody wrote, so the worker would be held to a reading nobody stated (${value})`,
      );
      assert.equal(
        (node as ts.StringLiteral).text,
        value,
        `${row.id}: the ${field} the suite holds it to and the string in its own declaration are different values`,
      );
    }
  }

  // The rule cannot come in under another name. `import { barTextFor as ruleText }` refers to the
  // function the worker prints, and a ban written against the alias never sees it, so each import is
  // asked what it refers to, which is the thing that decides whether a row can still contradict the
  // build.
  const RULES = ["barTextFor", "statusTone", "barDir"];
  const checkImports = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const bindings = node.importClause?.namedBindings;
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        for (const spec of bindings.elements) {
          const referent = (spec.propertyName ?? spec.name).text;
          if (!RULES.includes(referent)) continue;
          const alias = spec.propertyName === undefined ? "" : ` as ${spec.name.text}`;
          assert.fail(`the table imports ${referent}${alias}, so a row's reading can come from the function the worker prints and can no longer contradict it`);
        }
      }
    }
    ts.forEachChild(node, checkImports);
  };
  checkImports(file);
});

/**
 * A row is required to declare the line it expects only if some other test happens to compare one,
 * which is how a row could stop declaring a bar and lose the checks along with it: deleting
 * `S9-beside-team`'s bar took `the worker itself reaches S9-beside-team` out of the suite with it and
 * left 665 tests passing. A declaration that removes its own scrutiny is not a declaration. This test
 * exists whether or not any row declares anything, and it is the reason a bar cannot quietly go away.
 */
test("every row that renders a status line declares a reading for it", () => {
  // Two states draw no status line at all, and both are exempt for a reason the table already gives:
  // the panel before an answer arrives, and the request that never answered. Nothing else is exempt.
  const noStatusLine = ["asking", "unanswered"];
  const silent = STATE_ROWS.filter((row) => !noStatusLine.includes(row.state));
  for (const row of silent) {
    assert.ok(
      row.bar !== undefined,
      `${row.id}: its state draws a status line and the row declares no reading for it, so no sentence holds the bar and the comparisons that would have used it are skipped rather than failed`,
    );
  }
  assert.deepEqual(
    STATE_ROWS.filter((row) => noStatusLine.includes(row.state)).map((row) => row.id),
    ["P1-asking", "P2-unanswered"],
    "the two exempt rows are the panel's pre-answer states; a row joining them has to say why it draws no status line",
  );
});

/**
 * The file `plugin check` renders from is the one the generator produces, byte for byte. Without
 * this, the scenarios above could be the current truth while `dist/panel.check.ts` still showed a
 * screen the worker stopped answering: the check would pass on a stale picture of the plugin.
 */
test("the check fixture on disk is what the generator produces", async () => {
  const entry = manifestPanelEntry();
  const fixture = `${entry.replace(/\.[^./]+$/, "")}.check.ts`;
  const onDisk = readFileSync(join(repoRoot, fixture), "utf8");
  assert.equal(onDisk, await checkFileText(), `${fixture}: the shipped scenarios are the current generator's output, so rebuild before trusting a green check`);
});
/**
 * The fixture's readiness verdict, held to the worker.
 *
 * The generator used to answer `agent-profiles.readiness` with `{ allowed: true, unresolved: [],
 * fields: 0 }` for every worker-driven scenario: a verdict no check computed, sitting in a file the
 * suite certifies byte for byte, and false on its face for a team whose scan read 23 fields. The
 * byte comparison to the generator cannot catch that - a literal regenerates to itself - so these
 * two assertions look where it cannot: at how the generator answers, and at whether any verdict on
 * disk shows a scan actually happened.
 */
test("the fixture's readiness verdict is the worker's, not a sentence the generator typed", async () => {
  const generator = readFileSync(join(repoRoot, "dev/check-scenarios.ts"), "utf8");
  assert.match(
    generator,
    /"agent-profiles\.readiness": teamReadiness\(deps, \[\]\)/,
    "a worker-driven scenario is answered by the worker's own readiness, with the panel's empty grants; a literal here would certify a verdict nobody computed",
  );
  assert.doesNotMatch(
    generator,
    /"agent-profiles\.readiness": \{[^}]*"allowed"/,
    "the generator writes no readiness verdict out as an object of its own",
  );
  const fixture = readFileSync(join(repoRoot, `${manifestPanelEntry().replace(/\.[^./]+$/, "")}.check.ts`), "utf8");
  const fields = [...fixture.matchAll(/"agent-profiles\.readiness": \{[^}]*"fields": (\d+)/g)].map((match) => Number(match[1]));
  assert.ok(fields.length > 0, "the emitted scenarios carry a readiness payload to read");
  assert.ok(
    fields.some((each) => each > 0),
    `at least one scenario has to carry the fields the worker really scanned; every verdict on disk read ${JSON.stringify(fields)}, which is what a typed zero looks like`,
  );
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
      "agent-profiles.readiness",
      "agent-profiles.recheck",
      "agent-profiles.saveDocument",
      "agent-profiles.scrub",
      "agent-profiles.setMember",
      "agent-profiles.status",
      "agent-profiles.teamDocument",
      "agent-profiles.teamList",
      "agent-profiles.teamStatus",
    ].sort(),
    "the requests the panel may ask, by name",
  );
  assert.equal(TEAM_CHANGED_EVENT, "agent-profiles.teamChanged", "and the one event the worker posts after a save");
});

// `orca plugin check` finds the scenarios by looking beside the entry the manifest names, so
// that is where the build has to put them. A destination spelled independently of the manifest
// survives an entry rename as a fixture nobody looks for, and the check then reports no
// scenarios while still exiting 0.
test("the check fixture sits beside the panel entry the manifest names", () => {
  const entry = manifestPanelEntry();
  // The host's own rule: the entry's stem, plus `.check.ts`. Nothing writes that address by hand
  // any more - `build.mjs` derives it from the manifest it already read for the bundle, and the
  // byte comparison below proves what sits there is what the generator makes.
  const fixture = join(repoRoot, `${entry.replace(/\.[^./]+$/, "")}.check.ts`);
  assert.ok(existsSync(fixture), `plugin check looks for ${entry.replace(/[^/]*\./, "")}check.ts beside the entry it loads, and ${fixture} is not there`);
  const build = readFileSync(join(repoRoot, "build.mjs"), "utf8");
  assert.match(build, /writeFileSync\(checkFixtureFor\(PANEL_ENTRY\)/, "and the build puts the generated fixture where the manifest's entry says it belongs");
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
  };
  const seen = new Map<string, unknown[]>();
  const recording: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(base)) {
    recording[name] = (input: unknown) => {
      const bucket = seen.get(name) ?? [];
      bucket.push(structuredClone(input));
      seen.set(name, bucket);
      return value;
    };
  }
  const view = await openPanel(recording as MockRequests);
  try {
    const path = "/project/chosen/my.team.json";
    await view.type({ type: "Input", label: "Team file" }, path, { replace: true });
    await view.press({ type: "Button", text: "Open" });
    await view.settled();

    const lastAsked = (name: string): { target?: { path: string } } | undefined => (seen.get(name) ?? []).at(-1) as { target?: { path: string } } | undefined;
    for (const name of [STATUS_REQUEST, TEAM_LIST_REQUEST, TEAM_STATUS_REQUEST, SCRUB_REQUEST, READINESS_REQUEST]) {
      assert.equal(lastAsked(name)?.target?.path, path, `${name} has to be asked about the file on screen; it was asked with ${JSON.stringify(lastAsked(name))}`);
    }

    // Save is the one write, and a write addressed to wherever the worker's own search
    // lands would edit a file this person is not looking at.
    await view.type({ type: "Input", label: "Team name" }, "Delivery, renamed", { replace: true });
    await view.press({ type: "Button", text: "Save" });
    await view.settled();
    const save = lastAsked(SAVE_DOCUMENT_REQUEST);
    assert.equal(save?.target?.path, path, "the save is addressed to the file on screen");

    // Before the press nothing was aimed. A request that always carried the field would make
    // every question an aimed one, and the search the worker runs unaided would never happen.
    const first = (seen.get(TEAM_STATUS_REQUEST) ?? [])[0] as { target?: unknown } | undefined;
    assert.equal(first?.target, undefined, "and a panel that has aimed nothing asks the unaimed question");

    // An aim is a question asked now, not a preference. A remembered one would have this panel
    // reading, on its next opening, a file nobody chose today.
    const persisted = Object.keys(view.persisted.storage).filter((key) => key !== MEMBER_SORT_KEY && key !== SECTIONS_KEY);
    assert.deepEqual(persisted, [], "and nothing about the aim is kept for the next time the panel opens");
  } finally {
    await view.unmount();
  }
});

test("clearing the Team file box and pressing Open asks the plugin's own search again", async () => {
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
    await view.type({ type: "Input", label: "Team file" }, "/project/chosen/my.team.json", { replace: true });
    await view.press({ type: "Button", text: "Open" });
    await view.settled();
    assert.equal((asked.at(-1) as { target?: { path: string } })?.target?.path, "/project/chosen/my.team.json", "the aim is in force");

    // Clearing the box is the way back, and it has to be a press like any other: a panel that
    // kept the last aim it was ever given would leave a person unable to get the search back
    // without closing the sidebar.
    await view.type({ type: "Input", label: "Team file" }, "   ", { replace: true });
    await view.press({ type: "Button", text: "Open" });
    await view.settled();
    assert.equal((asked.at(-1) as { target?: unknown })?.target, undefined, "blank text is no aim, and the next request is the unaided search");

    // Typing without pressing changes only the box. The screen answers the last press, so a
    // half-typed path cannot retarget the roster under somebody's cursor.
    const before = asked.length;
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
      const onScreen = drawn(view).join(" | ");
      for (const lever of unreachable) {
        assert.ok(!onScreen.includes(lever), `the screen offers "${lever}", which no panel can pass; it drew ${onScreen}`);
      }
    } finally {
      await view.unmount();
    }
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

/**
 * The owner's approved words for the page with no team file, carried here as the record they are.
 *
 * `src/panel/panel.tsx` exports the one copy the screen renders; this is the copy the owner signed
 * off, and the test below requires the two to be the same string. That is the shape D72
 * (main:dev-docs/decisions.md:1000) set for `OPEN_TEAM_SENTENCE`, where the register carries the
 * sentence and is held to the constant by equality: a rewording then fails by name instead of
 * passing a pattern nobody thought to ban.
 */
const APPROVED_NO_TEAM_FILE = 'No agent team file yet. Ask your agent about Agent Profiles - say: "create my first agent team."';

/** The empty states on the screen that carry this sentence as their description. */
function noTeamFileStates(view: TestPanel): TestElement[] {
  return view.findAll({ type: "EmptyState" }).filter((element) => element.props["description"] === panel.NO_TEAM_FILE_SENTENCE);
}

test("no team file: the screen says the approved sentence, held to the constant by equality", async () => {
  // The silence this exists to end. The worker walked the directory tree, found no `.team.json` in
  // any directory it could list, and answered `none` - the one state that may say there is no team
  // file (main:dev-docs/decisions.md:958, D56) - and until now the page offered nothing to do about it.
  const view = await openPanel(
    answers({
      [TEAM_STATUS_REQUEST]: { state: "none", searchedFrom: "/project/work" },
      [TEAM_LIST_REQUEST]: { files: [], searchedFrom: "/project/work" },
    }),
  );
  try {
    assert.equal(
      panel.NO_TEAM_FILE_SENTENCE,
      APPROVED_NO_TEAM_FILE,
      "the sentence the panel renders is not the one the owner approved as written",
    );
    const stated = noTeamFileStates(view);
    assert.equal(stated.length, 1, `the absent team draws the sentence exactly once; the screen drew ${JSON.stringify(drawn(view))}`);
    // The heading is the state's own name and stays the state's own claim; the sentence below it
    // states an absence and names an action, and is not dressed up as a status.
    assert.equal(stated[0]?.label, "No team file", "the heading above the sentence names the state that earned it");
    assert.equal(
      stated[0]?.props["description"],
      panel.NO_TEAM_FILE_SENTENCE,
      "the rendered description is the constant, character for character",
    );
  } finally {
    await view.unmount();
  }
});

test("a team file present never draws the no-team-file sentence", async () => {
  // The other half of the claim, and the half the old silence hid: this is the absence case alone,
  // not a catch-all. A screen holding a team the worker read is not a screen missing one, and an
  // empty state that rendered here would tell a person their team is not there.
  const view = await openPanel(answers());
  try {
    assert.ok(drawn(view).includes("Delivery"), "the fixture team is what drew, so this really is the file-present case");
    assert.equal(noTeamFileStates(view).length, 0, `the no-team-file sentence speaks on a screen holding a team; it drew ${JSON.stringify(drawn(view))}`);
    assert.ok(
      !drawn(view).includes(panel.NO_TEAM_FILE_SENTENCE),
      `the sentence is nowhere on a screen with a team; it drew ${JSON.stringify(drawn(view))}`,
    );
  } finally {
    await view.unmount();
  }
});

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
    const view = await mount(panel, { host });
    try {
      await view.settled();
      assert.ok(drawn(view).includes("Test team"), "the panel drew the team the worker read from disk");
      assert.deepEqual(
        view.findAll({ type: "Switch" }).map((element) => element.label),
        // The roster's two switches, then the file's two switches per member in the
        // file's order: the editor's `writes` and `enabled` for each of the two
        // members the file holds, which is what the fields the panel now draws add.
        // The file's own switches, in the file's order: the form's `writes` and `enabled` for
        // each of the two members it holds. The roster offers none, which is the point: the
        // roster writes nothing, so this is the only place an enabled switch exists.
        ["Member 1 writes", "Member 1 enabled", "Member 2 writes", "Member 2 enabled"],
        "the fields are the file's, not a fixture's",
      );
      assert.deepEqual(view.refusals, [], "the panel asked only what a panel may ask");

      await view.toggle({ type: "Switch", label: "Member 1 enabled" });
      await view.press({ type: "Button", text: "Save" });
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
// this file did until this test; the toggle below is what forces a second answer out of the
// same activation.
test("a panel that stayed open across a save shows the file as it is now", async () => {
  const tree = tempTree("agent-profiles-panel-");
  const before = process.env["AGENT_PROFILES_TEAM"];
  try {
    const file = tree.write("team.team.json", validTeamText());
    process.env["AGENT_PROFILES_TEAM"] = file;
    const host = mockHost();
    const mounted = await mountWorker(worker, { host });
    const view = await mount(panel, { host });
    try {
      await view.settled();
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

      await view.press({ type: "Button", text: "Refresh" });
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
    const view = await mount(panel, { host });
    try {
      await view.settled();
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
        ["The team file was refused by the shape rules"],
        "and the one callout drawn is the refusal itself",
      );
      for (const healthy of [
        "No problems",
        "The structure rules found nothing in this file.",
        "Nothing private found",
        "0 of 0 shown to the lead",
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
    assert.equal(
      view.findAll({ type: "Callout", label: WORDING.unanswered.title }).length,
      1,
      "a request that failed is named on the screen while nothing has answered it since",
    );
    assert.ok(
      drawn(view).some((text) => text.includes("agent-profiles.teamStatus: the worker has not started yet")),
      "named by request and by the reason the host gave",
    );

    await view.press({ type: "Button", text: "Refresh" });
    await view.settled();

    assert.deepEqual(
      view.findAll({ type: "Callout", label: WORDING.unanswered.title }),
      [],
      "once that same request answers, the panel stops claiming it is degraded",
    );
    assert.ok(asked >= 2, "the refresh really did ask the worker again");
    assert.ok(view.findAll({ type: "Table" }).length > 0, "and the team it can now see is drawn");
  } finally {
    await view.unmount();
  }
});

// ---------------------------------------------------------------------------
// The state table.
//
// Every blocker this panel has carried was one derivation going wrong: the screen asserting a
// fact the worker never told it. The table is the Reviewer's, made executable. One state, one
// test, and each test says three things: what draws, what the status line says, and what the
// screen is forbidden to claim in that state. States the real worker can produce are driven
// through the real worker and the real panel over a real file; the two it cannot produce say so
// where they run.
// ---------------------------------------------------------------------------







/**
 * What the panel says about slots it was not able to check: the member badges. The held rows carry
 * the validator's own line, so their words are the worker's claim rather than this panel's, and
 * the Lead card's dispatch-skill line is the preset fact the worker reported - the words forbidden
 * to a slot nobody looked at are forbidden here, where the panel chooses them.
 */
function uncheckedClaims(view: TestPanel): string[] {
  return view.findAll({ type: "Badge" }).map((element) => element.text ?? "").filter((text) => MEMBER_BADGES.includes(text));
}

function forbidWords(lines: readonly string[], words: readonly string[], because: string): void {
  for (const word of words) {
    const hit = lines.find((line) => line.includes(word));
    assert.ok(hit === undefined, `an unchecked slot may not say "${word}" when ${because}; it said: ${hit ?? "nothing"}`);
  }
}

/**
 * One row's fixture on disk, with the worker and the panel mounted on it.
 *
 * Rows the worker can produce are driven through the real worker reading a real file, because the
 * finding this table exists to stop is a screen asserting what a stand-in said. Rows carrying an
 * answer no file on this branch yields - a team with nothing at all on it, a check that threw, the
 * panel before an answer arrives - declare that answer instead, and say so in the test name.
 */
async function openRowPanel(row: StateRow): Promise<{ view: TestPanel; tree: TempTree; asked: () => number; said: () => WorkerStatus | undefined; close: () => Promise<void> }> {
  const tree = tempTree(`agent-profiles-state-${row.id}-`);
  const before = { team: process.env["AGENT_PROFILES_TEAM"], check: process.env["ORCA_PLUGIN_CHECK"] };
  // The worker resolves the team file from the process's own working directory, so a row that
  // describes a walk describes it from this tree. Tests here run one at a time, and the directory
  // goes back the moment the row closes.
  let walkedFrom: string | undefined;
  const chmodUnlistable = (mode: number): void => {
    if (row.unlistable === undefined) return;
    try {
      chmodSync(join(tree.dir, row.unlistable), mode);
    } catch {
      // The directory is the row's own; if it is not there, there is nothing to restore.
    }
  };
  const restore = (): void => {
    if (before.team === undefined) delete process.env["AGENT_PROFILES_TEAM"];
    else process.env["AGENT_PROFILES_TEAM"] = before.team;
    if (before.check === undefined) delete process.env["ORCA_PLUGIN_CHECK"];
    else process.env["ORCA_PLUGIN_CHECK"] = before.check;
  };
  let view: TestPanel | undefined;
  let mounted: Awaited<ReturnType<typeof mountWorker>> | undefined;
  // The status the row hands the panel, kept so the row can hold the screen to it: the panel's
  // digit and its list of problem lines are compared against this, never against each other.
  let said: WorkerStatus | undefined;
  try {
    for (const [relative, contents] of Object.entries(row.files ?? {})) tree.write(relative, contents);
    const kept = row.cwd === "empty" ? tree.write("empty/keep", "") : row.cwd === "unlistable" ? tree.write(`${row.unlistable ?? "unlistable"}/keep`, "") : tree.write("keep", "");
    const dir = dirname(kept);
    // Enterable but not listable: a mode of 0o000 would stop the walk entering at all, and the
    // worker would be reporting a different state than the one this row is about.
    if (row.unlistable !== undefined) chmodSync(join(tree.dir, row.unlistable), 0o100);
    // A row that toggles has its write performed by the worker's own save path, unguarded, with its
    // file and its roots inside this tree: `saved` then means bytes moved on disk, which is the
    // only thing a panel may build a claim about a write on. Whether the row then shows the worker
    // or a declared answer, the refusal and the saved bytes are the worker's own.
    const toggle = row.write;
    const rowDeps: worker.WorkerDeps = {
      env: {},
      cwd: dir,
      // A directory of the plugin's own that no row writes into, so step 4 of the order stays
      // inert and each row answers from the lever it actually set.
      selfDir: join(tree.dir, "plugin-self"),
      roots: { home: tree.dir, orcaRoot: join(tree.dir, ".orca") },
      readFs: nodeReadFs,
      writeFs: nodeWriteFs,
      serverBytes: () => new Uint8Array(),
      probe: async () => ({ ok: true, protocolVersion: "2025-06-18", serverName: "agent-profiles" }),
      hostFacts: () => ({ home: tree.dir, hostName: "testbox", userName: "tester", unavailable: [] }),
      skillBytes: () => new TextEncoder().encode("---\nname: agent-profiles-team\ndescription: How to edit a team.\n---\n\nthe skill text\n"),
      teamCliBytes: () => new TextEncoder().encode("#!/usr/bin/env node\nconsole.log(\"the team cli\");\n"),
    };
    // What the file said before the write, read by the same worker. A toggle row's screen starts
    // The aim the row presses, resolved against the tree the row is laid out in. The box and the
    // button are driven for real below, so what the screen shows is the answer to a path somebody
    // typed and not to a fixture handed to the panel.
    const aimed = row.aim === undefined ? undefined : { path: join(tree.dir, row.aim) };
    const pre = toggle === undefined ? undefined : worker.teamAnswer(rowDeps, aimed?.path);
    const written = toggle === undefined ? undefined : askWorker<SetMemberResult>(rowDeps, SET_MEMBER_REQUEST, {
      name: toggle.name,
      enabled: toggle.enabled,
      ...(aimed === undefined ? {} : { target: aimed }),
    });
    if (written !== undefined && toggle !== undefined) {
      assert.equal(written.status, toggle.expect, `${row.id}: the worker's own answer to the toggle`);
    }
    let requests: MockRequests;
    // Counted so a toggle row can insist the panel really asked the worker about the press. A row
    // whose switch was never pressed proves nothing about a refusal, and used to pass anyway.
    let togglesAsked = 0;
    if (row.drive === "mock") {
      const silent = row.state === "unanswered";
      // A toggle row's roster and line come off the disk through the worker: the screen starts at
      // what the file said before the write and lands on what came back after it. `row.mock` owns
      // them only where a state has no readable file to read one from - a refused file draws no
      // roster, so the roster a person pressed a switch on is the declared one.
      const detail = row.mock?.detail ?? pre;
      const status = row.mock?.status ?? (pre === undefined ? undefined : worker.statusFrom(pre, [], []));
      // The card comes off the disk too, for the same reason: which files the plugin knows of, and
      // which one it is showing, are the listing's facts and the worker is the one that resolves
      // them. A toggle row whose card was left blank could not be held to naming the file on it.
      const listing = row.mock?.listing ?? (pre === undefined ? undefined : worker.teamList(rowDeps, aimed?.path));
      const refuses = (): never => {
        throw new Error("the worker is not answering in this row");
      };
      // The document the fields are filled from is the file the box aims at, which is the file
      // the person opened; with nothing typed it is the file this row's own read resolved. An
      // answer that is not a team has no text to fill a field from, and the panel draws none.
      const documentAt = (input: TargetedRequest | undefined): TeamDocumentAnswer => {
        const opened: TeamAnswer = detail ?? { state: "unchecked" };
        if (opened.state !== "team") return worker.teamDocument(rowDeps, opened);
        const resolved = pre !== undefined && pre.state === "team" ? pre.path : undefined;
        return worker.teamDocument(rowDeps, { ...opened, path: input?.target?.path ?? resolved ?? opened.path });
      };
      requests = {
        [STATUS_REQUEST]: silent ? refuses : status,
        [TEAM_LIST_REQUEST]: silent ? refuses : listing,
        [TEAM_STATUS_REQUEST]: silent ? refuses : detail,
        [TEAM_DOCUMENT_REQUEST]: (input: TargetedRequest | undefined) => (silent ? refuses() : documentAt(input)),
        // The panel's one write answers with what the worker said to the same change made
        // through its only write path above, so `saved` here is the worker's own word.
        [SAVE_DOCUMENT_REQUEST]: () => {
          togglesAsked += 1;
          return written ?? { status: "refused", reason: "this row asks for no change", team: detail ?? { state: "unchecked" } };
        },
        [RECHECK_REQUEST]: silent ? refuses : status,
        [SCRUB_REQUEST]: silent ? refuses : row.mock?.scan,
        [READINESS_REQUEST]: silent ? refuses : row.mock?.readiness,
      };
      // The status this row hands the panel's own status request, so a declared row is held to the
      // same comparison as a worker row. A silent row has answered nothing, so it has no count to be
      // held to and nothing is compared.
      said = silent ? undefined : status;
    } else {
      // The guard keeps the real worker off the stable copy and off any child process; the team
      // file is still read for real, which is the half under test here.
      process.env["ORCA_PLUGIN_CHECK"] = "1";
      for (const [name, value] of Object.entries(row.env ?? {})) {
        process.env[name] = name === "AGENT_PROFILES_TEAM" ? join(dir, value) : value;
      }
      const host = mockHost();
      walkedFrom = process.cwd();
      process.chdir(dir);
      mounted = await mountWorker(worker, { host });
      view = await mount(panel, { host });
      await view.settled();
      // The worker's own status for this tree: the panel's digit and its listed lines are held to
      // this, so the comparison is against what the worker said and not against the screen. Taken
      // from the handler the worker registered, and asked with the row's aim, because that is the
      // question the screen above actually asked.
      said = await mounted.request(STATUS_REQUEST, aimed === undefined ? undefined : { target: aimed });
      requests = written === undefined ? {} : { [SET_MEMBER_REQUEST]: written };
    }
    const shown = view ?? (await mount(panel, { host: mockHost({ requests }) }));
    if (view === undefined) await shown.settled();
    if (aimed !== undefined) {
      // Driven the way a person drives it, under either driver: the path is typed into the box and
      // the button pressed, so no aimed row - real or declared - is handed its answer behind the
      // control. A declared row that was never aimed would draw the unaimed screen and still pass,
      // which is the hole this closes.
      await shown.type({ type: "Input", label: "Team file" }, aimed.path, { replace: true });
      await shown.press({ type: "Button", text: "Open" });
      await shown.settled();
    }
    return {
      view: shown,
      tree,
      asked: () => togglesAsked,
      said: () => said,
      close: async () => {
        await shown.unmount();
        if (mounted !== undefined) await mounted.deactivate();
        restore();
        chmodUnlistable(0o755);
        if (walkedFrom !== undefined) process.chdir(walkedFrom);
        tree.remove();
      },
    };
  } catch (error) {
    if (view !== undefined) await view.unmount();
    if (mounted !== undefined) await mounted.deactivate();
    restore();
    chmodUnlistable(0o755);
    if (walkedFrom !== undefined) process.chdir(walkedFrom);
    tree.remove();
    throw error;
  }
}

/** The sentences every claim class in the row is made of, plus the ones the bar owns. */
function forbiddenSentences(row: StateRow): string[] {
  return [...BAR_ONLY, ...forbiddenVocabulary(row).phrases];
}

/** The bare words a claim turns on, matched where this panel chooses its own words. */
function forbiddenWords(row: StateRow): string[] {
  return forbiddenVocabulary(row).words;
}

/**
 * Every state the union declares has a row. A variant added to `TeamAnswer` without one would
 * otherwise reach a screen nobody ever rendered, which is how a refused file came to be drawn as a
 * healthy team in the first place.
 */
test("the state table speaks to every state the answer union declares", () => {
  const covered = new Set(statesCovered());
  for (const state of TEAM_ANSWER_STATES) {
    assert.ok(covered.has(state), `the answer union declares "${state}" and the state table has no row for it`);
  }
  assert.equal(covered.size, TEAM_ANSWER_STATES.length, "and no row speaks to a state the union does not have");
});

/**
 * Every route a file can arrive by has a row. The bar's tooltip names the route out loud, so an
 * origin no row speaks to is a sentence no test holds to anything: the state coverage above says
 * every answer is drawn, and says nothing about the five ways the same answer can be reached.
 * The two directions are checked, because a row that leaves its route undeclared is the same
 * hole seen from the other side.
 */
test("every way a file can arrive has a row that says what may be claimed about it", () => {
  const named = STATE_ROWS.filter((row) => row.origin !== undefined);
  for (const origin of TEAM_TARGET_ORIGINS) {
    assert.ok(
      named.some((row) => row.origin === origin),
      `the resolver can report an answer whose file arrived by "${origin}" and no row says what a surface may say about it`,
    );
  }
  for (const row of STATE_ROWS) {
    const answered = row.answer ?? row.mock?.detail?.state;
    const namesAFile = answered === "team" || answered === "unreadable" || answered === "invalid" || answered === "refused";
    if (namesAFile) {
      assert.ok(row.origin !== undefined, `${row.id}: an answer that names a file has to say how it was reached, because the bar says it out loud`);
    } else if (row.origin !== undefined) {
      assert.fail(`${row.id}: declares an origin but answers for no file, so the bar would name a route it never resolved`);
    }
  }
});

/**
 * Every answer the union can take, for every route the resolver can report, has the rows it owes.
 *
 * The two gates above hold from each side: one walks the states, one walks the origins. Neither
 * walks the product, and the product is where the table was thin - eight rows answered for
 * (team, working directory) together, so any seven of them could be deleted and both gates stayed
 * green, because the state was still covered by the eighth and the origin by anything. The gate is
 * the build's, so this asserts the same thing the build asserts: a row that disappears leaves its
 * pair short of a declared row, and the refusal names the pair.
 */
test("every answer has a row for every route a file can arrive by", () => {
  assertPairCoverage();
});

/**
 * One test per row, generated. A state cannot be added without saying what draws, what the bar
 * says, and which of the five claims it may not make - which is the point of generating it.
 */
test("a lead that says nothing about the dispatch skill is drawn as the default, not as a person's no", async () => {
  // `dispatchSkill` is a field in the person's file that defaults to true, and `defaults.projectMode`
  // defaults to pr-only. Silence is not a no: a build that reads an absent key as false shows a
  // lead who never opted out as one who did, in a card whose whole job is saying what the file says.
  const silent: TeamAnswer = { ...CLEAN_TEAM, leadProfile: { name: "Coordinator", bot: "orca/team-delivery", agent: "claude" } };
  const stated: TeamAnswer = {
    ...CLEAN_TEAM,
    leadProfile: { name: "Coordinator", bot: "orca/team-delivery", agent: "claude", dispatchSkill: false, projectMode: "local-merge" },
  };
  const quiet = await openPanel(answers({ [TEAM_STATUS_REQUEST]: silent }));
  try {
    const words = drawn(quiet).join(" | ");
    assert.ok(
      words.includes(`${DISPATCH_SKILL_DEFAULT ? "enabled" : "disabled"} (the default: the file does not say)`),
      `a file with no dispatchSkill key carries the schema's default, and the card has to say so; it drew ${words}`,
    );
    assert.ok(
      words.includes(`${PROJECT_MODE_DEFAULT} (the default: the file does not say)`),
      `a file with no defaults.projectMode carries the schema's default too; it drew ${words}`,
    );
    assert.ok(!words.includes("disabled"), "the panel may not read a person's silence as their no");
  } finally {
    await quiet.unmount();
  }
  const decided = await openPanel(answers({ [TEAM_STATUS_REQUEST]: stated }));
  try {
    const words = drawn(decided).join(" | ");
    assert.ok(words.includes("disabled"), `a file that says false is drawn as false; it drew ${words}`);
    assert.ok(words.includes("local-merge"), "and a mode the file names is drawn as the mode it names");
    assert.ok(!words.includes("the file does not say"), "nothing on this card is a default, so nothing may say it is");
  } finally {
    await decided.unmount();
  }
});

test("the panel's count is the worker's count, not the panel's own", async () => {
  // The count is one quantity: `WorkerStatus.problems`. The digit beside the panel's words and the
  // problem lines it lists are the same list read twice, so a screen that numbers problems it never
  // lists is saying a number the answer does not show. The unlistable row is where the property
  // bites: the worker counts one read failure there, and the callout has to carry that line.
  const row = STATE_ROWS.find((each) => each.id === "S2-unlistable");
  assert.ok(row !== undefined, "the table has an unlistable row to ask this of");
  const run = await openRowPanel(row);
  try {
    const badges = run.view.findAll({ type: "Badge" }).map((element) => element.text ?? "");
    const numbered = badges.filter((each) => /^\d+ problems?$/.test(each));
    assert.equal(numbered.length, 1, `the panel numbers its problems exactly once; it drew ${JSON.stringify(badges)}`);
    const digit = Number((numbered[0] ?? "0").split(" ")[0]);
    const listed = run.view
      .findAll({ type: "Row" })
      .filter((element) => (element.key ?? "").startsWith("blocking."));
    assert.equal(
      listed.length,
      digit,
      `the panel printed "${numbered[0] ?? ""}" but lists ${String(listed.length)} problem line(s); the digit and the list are one quantity. It drew ${drawn(run.view).join(" | ")}`,
    );
  } finally {
    await run.close();
  }
});

/**
 * The label of the enabled switch the form draws for one member: `Member n enabled`, with n
 * the member's place in the file's own order. The roster above the form sorts members however
 * the person last asked, so the file is the only thing a test can take a member's number from.
 */
function enabledSwitchLabel(texts: readonly string[], name: string): string {
  for (const text of texts) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    const members = parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>)["members"] : undefined;
    if (!Array.isArray(members)) continue;
    const at = members.findIndex((member) => member !== null && typeof member === "object" && (member as Record<string, unknown>)["name"] === name);
    if (at >= 0) return `Member ${String(at + 1)} enabled`;
  }
  throw new Error(`no file the panel was handed holds a member named ${JSON.stringify(name)}`);
}

for (const row of STATE_ROWS) {
  test(`state ${row.id}: ${row.note}`, async () => {
    const run = await openRowPanel(row);
    try {
      if (row.bar !== undefined) {
        // One answer, one tone. The badge beside the panel's own words and the item in the host's
        // bar are the same reading of the same answer, so a screen free to colour itself as it
        // likes - green because green looks finished - is the first thing this row refuses.
        const tone = run.view
          .findAll({ type: "Badge" })
          .map((element) => element.props["tone"])
          .filter((each: unknown) => each !== undefined)[0];
        assert.equal(
          tone,
          row.bar.tone,
          `${row.id}: the panel's tone is the tone the ruling's table gives this state; badges=${JSON.stringify(run.view.findAll({ type: "Badge" }).map((e) => [e.text ?? "", String(e.props["tone"] ?? "")]))} errors=${JSON.stringify(run.view.errors.map((e) => String(e)))}`,
        );
      }
      const toggle = row.write;
      if (toggle !== undefined) {
        const texts = [
          ...(row.aim === undefined ? [] : [readFileSync(join(run.tree.dir, row.aim), "utf8")]),
          ...readdirSync(run.tree.dir).filter((name) => name.endsWith(".team.json")).map((name) => readFileSync(join(run.tree.dir, name), "utf8")),
        ];
        const enabled = enabledSwitchLabel(texts, toggle.name);
        const onScreen = run.view.findAll({ type: "Switch" }).find((element) => element.label === enabled);
        assert.ok(onScreen !== undefined, `${row.id}: a save row needs the form's ${enabled} switch, and only a document the worker handed over draws one`);
        const wasOn = run.view.valueOf({ type: "Switch", label: enabled });
        // A row whose answer is `unchanged` holds the value the file already has, which the screen
        // reaches by flipping the switch and flipping it back: the person still made a change the
        // form is holding, and the document still matches the file byte for byte.
        const flips = toggle.expect === "unchanged" ? 2 : 1;
        for (let flip = 0; flip < flips; flip += 1) {
          await run.view.toggle({ type: "Switch", label: enabled });
        }
        await run.view.settled();
        assert.equal(run.view.valueOf({ type: "Switch", label: enabled }), flips === 1 ? !wasOn : wasOn, `${row.id}: the field shows the held value, not the file's`);
        assert.ok(drawn(run.view).some((line) => line.includes(enabled)), `${row.id}: the held change is listed under the field's own label; it drew ${drawn(run.view).join(" | ")}`);
        await run.view.press({ type: "Button", text: "Save" });
        await run.view.settled();
        assert.ok(run.asked() >= 1, `${row.id}: the press has to reach the worker, or every claim below this one is about a save nobody made`);
        // The field shows what came back off the disk, not what was clicked. A build that painted
        // the click would keep the form looking right and be lying about the file.
        assert.equal(run.view.valueOf({ type: "Switch", label: enabled }), wasOn, `${row.id}: a write the worker answered clears the change and shows the file it read back`);
        const disk = readdirSync(run.tree.dir)
          .filter((name) => name.endsWith(".team.json"))
          .map((name) => readFileSync(join(run.tree.dir, name), "utf8"));
        // An aim puts two readable team files in reach at once, and a write that landed on the one
        // the search reaches satisfies a check read across the whole tree. So the aimed rows name
        // both files: the aimed one has to hold what the press asked for, and the one nobody
        // pointed at has to be byte for byte the fixture the row laid down.
        const aimedText = row.aim === undefined ? undefined : readFileSync(join(run.tree.dir, row.aim), "utf8");
        if (toggle.fileMustContain !== undefined) {
          assert.ok(
            (aimedText ?? disk.join("\n")).includes(toggle.fileMustContain),
            `${row.id}: a save the worker accepted has to move bytes on disk, and under an aim they have to be the aimed file's`,
          );
        }
        if (toggle.fileUnchanged !== undefined) {
          if (aimedText === undefined) {
            assert.ok(disk.every((text) => text.includes(toggle.fileUnchanged ?? "")), `${row.id}: a write that did not happen leaves the file's own bytes alone`);
          } else {
            assert.ok(aimedText.includes(toggle.fileUnchanged), `${row.id}: a write that did not happen leaves the file's own bytes alone`);
          }
        }
        if (toggle.untouchedFile !== undefined) {
          const laid = row.files?.[toggle.untouchedFile];
          assert.ok(laid !== undefined, `${row.id}: the file an aimed row says must not move is not one of the files that row lays down`);
          assert.equal(
            readFileSync(join(run.tree.dir, toggle.untouchedFile), "utf8"),
            laid,
            `${row.id}: the file the plugin's own search would have reached is byte for byte what the row wrote, so the aim is what chose the file`,
          );
        }
      }
      const onScreen = drawn(run.view);
      const joined = onScreen.join(" | ");
      for (const sentence of row.allowed) {
        assert.ok(joined.includes(sentence), `${row.id}: the screen must say "${sentence}"; it drew ${joined}`);
      }
      const claimed = forbiddenPhraseHits(joined, forbiddenSentences(row));
      assert.deepEqual(
        claimed,
        [],
        `${row.id}: the screen may not say ${claimed.map((sentence) => JSON.stringify(sentence)).join(", ")}, which this answer does not establish; it drew ${joined}`,
      );
      // Bare words are checked where the panel chooses them itself: the badges. A held row's text is
      // the validator's own sentence, and quoting it is not this panel making a claim.
      forbidWords(uncheckedClaims(run.view), forbiddenWords(row), row.id);
      // One quantity, read twice (ruling §7.2). The digit beside the panel's words and the problem
      // lines it lists are the same `WorkerStatus.problems` the worker returned, so every row - not
      // only the one a test happened to pick - fails if the screen numbers what the worker did not
      // only the one a test happened to pick - fails if the screen numbers what the worker did not
      // count, lists what it did not count, words a line differently from the worker, or stays
      // silent about a count it did make.
      const counted = run.said();
      if (counted !== undefined) {
        const listed = run.view.findAll({ type: "Row" }).filter((element) => (element.key ?? "").startsWith("blocking."));
        assert.equal(
          listed.length,
          counted.problems.length,
          `${row.id}: the worker counted ${String(counted.problems.length)} problem(s) and the screen lists ${String(listed.length)}; the digit and the list are one quantity`,
        );
        for (const [index, line] of counted.problems.entries()) {
          const shown = listed[index];
          assert.ok(
            shown !== undefined && shown.text.includes(line),
            `${row.id}: its problem line ${String(index)} is not the line the worker wrote (${line}); the screen drew ${shown?.text ?? "nothing"}`,
          );
        }
        // Every digit the panel prints about problems, wherever it prints it: the badge's "N
        // problems" and the card's "N counted" are two sentences about the one list, and a digit
        // that agrees with neither is a number the answer never established.
        // Every digit the panel prints about the rules' entries, wherever it prints it: the
        // badge's "N problems" and "N reported", the card's "N counted" and its "N reported by the
        // rules". Each word describes its own list, and a digit that agrees with neither is a
        // number the answer never established.
        const digits = onScreen.flatMap((each) => {
          const numbered = /^(\d+) (?:problems?|counted)\b/.exec(each);
          if (numbered !== null) return [{ word: numbered[0] ?? "", value: Number(numbered[1] ?? "0"), expected: counted.problems.length }];
          const reported = /^(\d+) reported\b/.exec(each);
          if (reported !== null) {
            return [{ word: reported[0] ?? "", value: Number(reported[1] ?? "0"), expected: reportedOf(counted.team) }];
          }
          return [];
        });
        for (const digit of digits) {
          assert.equal(
            digit.value,
            digit.expected,
            `${row.id}: the panel prints "${digit.word}" where the worker's own list holds ${String(digit.expected)}; the digit and the list are one quantity`,
          );
        }
        // The badge's words about a reported entry, on the same footing as the counted digit. A
        // badge reading "no problems" over entries the rules reported is the defect itself, and it
        // prints no disagreeing number for the loop above to catch.
        if (counted.problems.length === 0 && reportedOf(counted.team) > 0) {
          const worn = run.view.findAll({ type: "Badge" }).map((element) => element.text ?? "");
          const said = `${String(reportedOf(counted.team))} reported`;
          assert.ok(
            worn.includes(said),
            `${row.id}: the worker reported ${said} and the badge's own words have to carry that number; the badges it wore were ${JSON.stringify(worn)}`,
          );
        }
        // The panel's own words about the count, not merely a number somewhere on the screen. The
        // badge it wears has to carry the worker's digit: a team that says "several problems" over
        // one counted problem is false about the count while printing no disagreeing number, and the
        // card's correct "1 counted" would otherwise cover for it.
        const worn = run.view.findAll({ type: "Badge" }).map((element) => element.text ?? "");
        const expected = `${String(counted.problems.length)} ${counted.problems.length === 1 ? "problem" : "problems"}`;
        if (counted.problems.length > 0) {
          const said = counted.problems.length === 1 ? "one problem" : `${String(counted.problems.length)} problems`;
          assert.ok(
            worn.includes(expected),
            `${row.id}: the worker counted ${said} and the panel's own words about them have to say that number; the badges it wore were ${JSON.stringify(worn)}`,
          );
        }
      }
      // A callout's tone is a claim, and the answer decides who may make it. `success` says this file
      // has nothing against it, so every list the answer carries - counted, reported, and held back
      // by a host that could not be asked - has to be empty. This card drew a green tick with the
      // third list full, and the tone no test reads is a tone the panel is free to choose, so every
      // row reads the tones off the screen rather than trusting the words beside them.
      for (const callout of run.view.findAll({ type: "Callout" })) {
        const tone = String(callout.props["tone"] ?? "");
        const titles = run.view.findAll({ type: "Callout" }).map((each) => String(each.props["title"] ?? ""));
        assert.ok(
          (CALLOUT_TONES as readonly string[]).includes(tone),
          `a callout wore tone "${tone}", which is not one this screen is allowed to choose; its callouts were ${JSON.stringify(titles)}`,
        );
      }
      // Each card's green belongs to its own quantity. The Problems card's tick is a claim about the
      // rules' reading of this file, so the answer decides whether it may be drawn; the privacy card's
      // tick is a claim about the scan, which is why this reads the callouts out of the one card whose
      // claim is in question rather than every green thing on the screen.
      const cardAnswer = row.mock?.detail ?? run.said()?.team;
      if (cardAnswer !== undefined) {
        const countedLines = run.said()?.problems ?? [];
        const earned = countedLines.length === 0 && reportedOf(cardAnswer) === 0 && heldOf(cardAnswer) === 0;
        const problems = calloutsInCard(run.view, "Problems");
        const green = problems.filter((each) => each.tone === "success").map((each) => each.title);
        if (!earned) {
          assert.deepEqual(
            green,
            [],
            `${row.id}: the Problems card drew a success callout (${JSON.stringify(green)}) over an answer carrying ${String(countedLines.length)} counted, ${String(reportedOf(cardAnswer))} reported and ${String(heldOf(cardAnswer))} unverified entries; no check that stopped short of those entries earns a green tick`,
          );
        }
        if (earned && cardAnswer.state === "team") {
          assert.ok(
            green.includes("Nothing the rules reported"),
            `${row.id}: the answer carries nothing at all, so the one reading that does earn the green tick has to be drawn; the Problems card drew ${JSON.stringify(problems)}`,
          );
        }
      }
      // A row's screen and a row's status line are two renderings of one answer, and until now
      // nothing compared them: slicing one copy of an answer from ten entries to nine left all 666
      // tests green while the bar said ten and the list held nine. Every quantity below has exactly
      // one source - the answer the row carries - and every mock row is held to it, including rows
      // written after this sentence was.
      const carried = row.mock?.detail;
      if (carried !== undefined && row.mock?.status !== undefined) {
        const held = heldOf(carried);
        const reported = reportedOf(carried);
        const listed = (prefix: string): number =>
          run.view.findAll({ type: "Row" }).filter((element) => (element.key ?? "").startsWith(prefix)).length;
        assert.equal(
          listed("held."),
          held,
          `${row.id}: the held list holds ${String(listed("held."))} row(s) while the answer carries ${String(held)} unverified entries; the list and its heading are one quantity`,
        );
        assert.equal(
          listed("reported."),
          reported,
          `${row.id}: the reported list holds ${String(listed("reported."))} row(s) while the answer carries ${String(reported)} entries the rules reported without refusing; the list and its heading are one quantity`,
        );
        const quantities = onScreen.flatMap((each) => {
          const entries = /^(\d+) (?:entry|entries) (?:is|are) unverified\b/.exec(each);
          if (entries !== null) return [{ word: entries[0] ?? "", value: Number(entries[1] ?? "0") }];
          const host = /^(\d+) this host could not answer\b/.exec(each);
          if (host !== null) return [{ word: host[0] ?? "", value: Number(host[1] ?? "0") }];
          return [];
        });
        for (const digit of quantities) {
          assert.equal(
            digit.value,
            held,
            `${row.id}: the screen prints "${digit.word}" while the answer it is drawn from carries ${String(held)} unverified entries; a screen and a bar line are not allowed two quantities`,
          );
        }
        // The status line is the same reading at the other end of the screen, so its digit is held to
        // the same answer rather than to a number somebody typed beside it.
        const tooltip = run.said()?.bar.tooltip ?? "";
        const numbered = /(\d+) (?:entry|entries) (?:is|are) unverified/.exec(tooltip)?.[1];
        if (numbered !== undefined) {
          assert.equal(
            Number(numbered),
            held,
            `${row.id}: the status line says "${numbered} unverified" while the answer the screen draws carries ${String(held)}; one of the two is wrong about the same file`,
          );
        }
        // And the two renderings have to be the same object, not two objects that happen to agree:
        // that is what lets a row revise one of them alone. A row that names a different answer for
        // its status - the roster from before the file went bad - is exempt by shape, not by list.
        const statusTeam = run.said()?.team;
        if (carried.state === "team" && statusTeam?.state === "team") {
          assert.equal(
            statusTeam,
            carried,
            `${row.id}: its screen and its status line were built from two answers that merely look alike, so either can be revised alone; use mockFor so they are one value`,
          );
        }
      }
      // The word each held entry is introduced with, and the colour every badge wears, read off the
      // screen from whichever answer it is drawn from: a mock row's declared answer, or a worker row's
      // own. The live answer is the only place a real validator layer ever appears, and the colour a
      // badge wears comes from the panel's own map - a claim no test read until this block existed.
      const wornAnswer = carried ?? run.said()?.team;
      if (wornAnswer !== undefined && wornAnswer.state === "team") {
        const worn = run.view
          .findAll({ type: "Badge" })
          .map((element) => ({ tone: String(element.props["tone"] ?? ""), words: element.text ?? "" }));
        const listRows = run.view
          .findAll({ type: "Row" })
          .filter((element) => (element.key ?? "").startsWith("held.")).length;
        const named = worn.filter((each) => each.words === UNVERIFIED_WORD);
        // One word per entry of the list, and no badge anywhere on the screen borrowing it for an entry
        // the rules did read. How many entries belong on that list is the row's own claim, made above
        // against the answer it carries; what this holds is the list's own rows.
        assert.equal(
          named.length,
          listRows,
          `${row.id}: the unverified list draws ${String(listRows)} row(s) while ${String(named.length)} badge(s) name an entry as ${JSON.stringify(UNVERIFIED_WORD)}; an entry on that list is introduced by that word and nothing else`,
        );
        assert.ok(
          named.every((each) => each.tone === "neutral"),
          `${row.id}: an entry nobody could check is neither a problem nor an all-clear, and the badges naming it wore ${JSON.stringify(named)}`,
        );
        for (const synonym of ["held", "not verified", "unchecked"]) {
          assert.ok(
            !worn.some((each) => each.words === synonym),
            `${row.id}: a badge says ${JSON.stringify(synonym)} where the one word for an entry this host could not check is ${JSON.stringify(UNVERIFIED_WORD)}; the badges it wore were ${JSON.stringify(worn.map((each) => each.words))}`,
          );
        }
        for (const badge of worn) {
          const meaning = BADGE_MEANING.get(badge.words);
          if (meaning === undefined) continue;
          meaningsWorn.add(meaning);
          assert.equal(
            badge.tone,
            EXPECTED_ORCA_TONE[meaning],
            `${row.id}: a badge naming ${JSON.stringify(badge.words)} wore ${JSON.stringify(badge.tone)}, where that meaning wears ${JSON.stringify(EXPECTED_ORCA_TONE[meaning])}`,
          );
        }
      }

      assert.deepEqual(run.view.errors, [], `${row.id}: nothing threw on the way there`);
      assert.deepEqual(run.view.refusals, [], `${row.id}: the panel asked nothing Orca would refuse`);
    } finally {
      await run.close();
    }
  });
}

/**
 * Every colour the panel's map can produce has to have been worn by something the assertions above
 * actually read. A meaning no badge on any row wears is a meaning the map at the panel's edge can set to
 * anything and no test can tell, which is how `neutral` sat unexamined while it decided what an entry
 * nobody could check looked like.
 */
test("every colour the badge map can produce is worn by something the suite reads", () => {
  assert.deepEqual(
    [...meaningsWorn].sort(),
    ["neutral", "problem", "warning"],
    `the badge colour assertions only ever saw ${JSON.stringify([...meaningsWorn].sort())} worn; a meaning no row ever wears is a meaning the panel's map can set to anything`,
  );
});
