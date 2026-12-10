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
//   - the panel stores nothing about itself - not an acceptance, not a sort, not which cards
//     were open - and its bundle stays a panel's bundle, with the schema and its zod on the
//     worker's side (amendment 53).
// `mount` runs the real panel runtime and Orca's own checks, so a dropped prop, a refused host
// call or a thrown render fails here the way it would fail in the sidebar.
import assert from "node:assert/strict";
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
  type TeamDocumentAnswer,
  type ReadinessInput,
  type ScrubAnswer,
  type SetMemberResult,
  type TeamList,
  type TeamAnswer,
  type WorkerStatus,
} from "../src/shared/protocol.ts";
import { DISPATCH_SKILL_DEFAULT, NOT_SAID, PROJECT_MODE_DEFAULT, SELECTION_DEFAULT } from "../src/shared/defaults.ts";
import { validateTeam } from "../src/shared/schema.ts";
import { unresolved } from "../src/shared/scrubber.ts";
import * as worker from "../src/worker/main.ts";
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

// Every word the roster can put on a member's line: the labels the shared table chooses by
// slot and layer, plus the two the roster adds. The one-line-per-member claim below reads the
// screen for exactly these words.
const MEMBER_STATUS_WORDS = [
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

test("every problem the worker reported is on the screen, and one status line per member", async () => {
  const view = await openPanel(answers({ [TEAM_STATUS_REQUEST]: BROKEN_TEAM }));
  try {
    for (const issue of BROKEN_TEAM.issues.filter((entry) => entry.layer !== "unverified")) {
      const line = `${issue.path}: ${issue.message}`;
      assert.ok(drawn(view).includes(line), `the problem list carries the worker's own line: ${line}`);
    }
    // The roster gives each member one line under the table, opening with the validator's own word
    // for the slot that matters most. The words are the shared table's, so the screen adds no claim
    // of its own: no whenToUse, an agent this host does not offer, and an entry about no single slot.
    const statusWords = drawn(view).filter((text) => MEMBER_STATUS_WORDS.includes(text));
    assert.deepEqual(
      statusWords,
      ["whenToUse empty", "agent not offered", "read the list"],
      "a member gets exactly one status line, whatever the validator said about it, and it names the slot that matters most",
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
    assert.deepEqual(Object.keys(view.persisted.storage), [], "the panel writes no storage key, so no acceptance and no team is persisted (amendment 70)");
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

test("the check fixture answers the names the worker registers", () => {
  for (const [scenario, given] of Object.entries(panelCheckScenarios)) {
    assert.deepEqual(
      Object.keys(given.requests ?? {}).sort(),
      [...PANEL_REQUESTS].sort(),
      `${scenario}: the fixture answers every request the panel makes, so a render is not silently half-built`,
    );
  }
});

/**
 * The file `plugin check` renders from is the checked-in fixture, byte for byte. Without
 * this, `dist/panel.check.ts` could still show a screen the panel stopped drawing: the
 * check would pass on a stale picture of the plugin.
 */
test("the check fixture on disk is the hand-written fixture the build copies", () => {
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
  // byte comparison below proves what sits there is the checked-in fixture.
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

    // The one thing a panel keeps for the next one is the path of the last Open, and it is kept
    // in the plugin's own persisted state. Plugin storage is where no team fact goes at all, and
    // a remembered path is a path only: no bytes of the file travel with it.
    assert.deepEqual(Object.keys(view.persisted.storage), [], "and nothing about the aim reaches the plugin's storage");
    assert.deepEqual(
      view.persisted.plugin,
      { [panel.OPENED_TEAM_FILE_KEY]: path },
      "the last Open is kept for the next panel, by path alone",
    );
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

/** The empty states on the screen that carry this sentence as their description. */
function noTeamFileStates(view: TestPanel): TestElement[] {
  return view.findAll({ type: "EmptyState" }).filter((element) => element.props["description"] === panel.NO_TEAM_FILE_SENTENCE);
}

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
    const degraded = view
      .findAll({ type: "Callout" })
      .filter((element) => element.props["tone"] === "danger");
    assert.ok(degraded.length >= 1, "a request that failed is named on the screen while nothing has answered it since");
    assert.ok(
      drawn(view).some((text) => text.includes("agent-profiles.teamStatus: the worker has not started yet")),
      "named by request and by the reason the host gave",
    );

    await view.press({ type: "Button", text: "Refresh" });
    await view.settled();

    assert.deepEqual(
      view.findAll({ type: "Callout" }).filter((element) => element.props["tone"] === "danger"),
      [],
      "once that same request answers, the panel stops claiming it is degraded",
    );
    assert.ok(asked >= 2, "the refresh really did ask the worker again");
    assert.ok(view.findAll({ type: "Table" }).length > 0, "and the team it can now see is drawn");
  } finally {
    await view.unmount();
  }
});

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
    view = await mount(panel, { host });
    await view.settled();
    const said = await mounted.request(STATUS_REQUEST, undefined);
    const words = drawn(view);
    const numbered = words.filter((each) => /^\d+ problems?$/.test(each));
    assert.equal(numbered.length, 1, `the panel numbers its problems exactly once; it drew ${JSON.stringify(words)}`);
    const digit = Number((numbered[0] ?? "0").split(" ")[0]);
    assert.equal(digit, said.problems.length, "the digit the panel prints is the number the worker counted");
    const listed = view
      .findAll({ type: "Row" })
      .filter((element) => (element.key ?? "").startsWith("blocking."));
    assert.equal(
      listed.length,
      digit,
      `the panel printed "${numbered[0] ?? ""}" but lists ${String(listed.length)} problem line(s); the digit and the list are one quantity. It drew ${words.join(" | ")}`,
    );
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

