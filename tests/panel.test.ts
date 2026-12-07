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
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { mockHost, mount, mountWorker, type MockRequests, type TestPanel } from "orca/testing";
import { BROWSER_FILE_LIMIT_BYTES } from "../dev/browser-targets.ts";
import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { panelCheckScenarios } from "../src/panel/panel.check.ts";
import * as panel from "../src/panel/panel.tsx";
import {
  PANEL_REQUESTS,
  READINESS_REQUEST,
  RECHECK_REQUEST,
  SCRUB_REQUEST,
  SET_MEMBER_REQUEST,
  STATUS_REQUEST,
  TEAM_CHANGED_EVENT,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  type ReadinessInput,
  type ScrubAnswer,
  type SetMemberResult,
  type TeamList,
  type TeamStatus,
  type WorkerStatus,
} from "../src/shared/protocol.ts";
import {
  MEMBER_SORT_KEY,
  type MemberSort,
  SECTIONS_KEY,
} from "../src/panel/display-state.ts";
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

const CLEAN_STATUS: WorkerStatus = {
  text: "Profiles: OK",
  tone: "success",
  // The worker's own sentence for this state, not a summary of the panel's choosing: the status
  // line on screen is the worker's, and a fixture that writes its own prose can hide a drift in it.
  tooltip: `Agent Profiles: no problems. Team file: ${CHECKED_TEAM}`,
  problems: [],
  checked: true,
  hostFactsUnavailable: [],
};

const CLEAN_TEAM: TeamStatus = {
  path: CHECKED_TEAM,
  team: "Delivery",
  lead: "Coordinator",
  leadProfile: { name: "Coordinator", bot: "orca/team-delivery", agent: "claude", dispatchSkill: true, projectMode: "pr-only" },
  members: [
    { name: "Engineer", enabled: true, selection: "auto", whenToUse: "Writes the change and pushes the branch.", notFor: "", writes: true },
    { name: "Verifier", enabled: false, selection: "named-only", whenToUse: "Reads the diff.", notFor: "", writes: false },
  ],
  problems: [],
  held: [],
  issues: [],
};

/** One entry per layer, on three different members, so each badge and each list has one job. */
const BROKEN_TEAM: TeamStatus = {
  path: CHECKED_TEAM,
  team: "Delivery",
  lead: "Coordinator",
  members: [
    { name: "Engineer", enabled: true, selection: "auto", whenToUse: "", notFor: "", writes: true },
    { name: "Verifier", enabled: true, selection: "auto", whenToUse: "Reads the diff.", notFor: "", writes: false },
    { name: "Recorder", enabled: false, selection: "named-only", whenToUse: "Writes the summary.", notFor: "", writes: false },
  ],
  problems: ["members.0.whenToUse: whenToUse is what the lead chooses the member by, and it is empty"],
  held: [{ path: "members.1.agent", message: "could not check on this host: no host facts were supplied" }],
  issues: [
    { path: "members.0.whenToUse", message: "whenToUse is what the lead chooses the member by, and it is empty", layer: "structure" },
    { path: "members.1.agent", message: "the agent ghost is not one this host offers", layer: "host" },
    { path: "members.2.name", message: "Recorder repeats a name the file already uses", layer: "incomplete" },
    { path: "members.1.agent", message: "could not check on this host: no host facts were supplied", layer: "unverified" },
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
function answers(overrides: Partial<MockRequests> = {}): MockRequests {
  return {
    [STATUS_REQUEST]: CLEAN_STATUS,
    [TEAM_LIST_REQUEST]: LIST,
    [TEAM_STATUS_REQUEST]: CLEAN_TEAM,
    [SET_MEMBER_REQUEST]: { status: "unchanged", team: CLEAN_TEAM } satisfies SetMemberResult,
    [RECHECK_REQUEST]: CLEAN_STATUS,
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

// Every label the panel's (slot, layer) badge table can produce, plus the two the roster adds.
// A label added to that table and missed here stops being counted, which fails the badge tests
// rather than quietly ignoring the new word.
const MEMBER_BADGES = [
  "OK",
  "hidden from the lead",
  "read the list",
  "agent unusable",
  "agent not offered",
  "agent missing",
  "agent not checked here",
  "whenToUse empty",
  "whenToUse refused",
  "whenToUse not checked here",
  "model unusable",
  "model not offered",
  "model missing",
  "model not checked here",
  "effort unusable",
  "effort refused",
  "effort missing",
  "effort not checked here",
];

test("the panel draws the team the worker answers with", async () => {
  const view = await openPanel(answers());
  try {
    assert.ok(drawn(view).includes("Delivery"), "the team's name is drawn from the worker's answer");
    assert.deepEqual(
      view.findAll({ type: "Switch" }).map((element) => element.label),
      ["Engineer", "Verifier"],
      "one toggle per member, named as the file names them",
    );
    assert.deepEqual(view.rowsOf({ type: "Table" }), ["members.0", "members.1"], "the roster keeps the file's own order");
    assert.ok(drawn(view).some((text) => text.includes("1 of 2 shown to the lead")), "how many members the lead may pick is said");
    assert.ok(drawn(view).includes(CHECKED_TEAM), "the file on screen is named, not implied");
    assert.deepEqual(view.errors, [], "and nothing threw on the way there");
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
      drawn(view).some((text) => text === "3 reported, 1 of them blocking a save"),
      "the count is what blocks a save, not everything the validator had to say",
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

test("the enabled toggle is one request, and the panel draws the answer it gets back", async () => {
  const asked: unknown[] = [];
  const shown: TeamStatus = { ...CLEAN_TEAM, members: CLEAN_TEAM.members.map((member) => (member.name === "Verifier" ? { ...member, enabled: true } : member)) };
  const view = await openPanel(
    answers({
      [SET_MEMBER_REQUEST]: (input) => {
        asked.push(structuredClone(input));
        return { status: "saved", team: shown } satisfies SetMemberResult;
      },
    }),
  );
  try {
    assert.equal(view.valueOf({ type: "Switch", label: "Verifier" }), false, "the member starts hidden");
    await view.toggle({ type: "Switch", label: "Verifier" });
    assert.deepEqual(asked, [{ name: "Verifier", enabled: true }], "one request, naming the member and what it should become");
    assert.equal(view.valueOf({ type: "Switch", label: "Verifier" }), true, "and the screen shows what the worker answered, not what was clicked");
  } finally {
    await view.unmount();
  }
});

test("a change the worker refuses is named on the screen", async () => {
  const view = await openPanel(
    answers({
      [SET_MEMBER_REQUEST]: { status: "refused", reason: "a plugin check writes no files", team: CLEAN_TEAM } satisfies SetMemberResult,
    }),
  );
  try {
    await view.toggle({ type: "Switch", label: "Verifier" });
    assert.ok(drawn(view).includes("a plugin check writes no files"), "the refusal's own reason is what a person reads");
    assert.equal(view.valueOf({ type: "Switch", label: "Verifier" }), false, "and the toggle stays where the file has it");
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
        sent.push(structuredClone(input));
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
    const over: TeamStatus = {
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
      held: [heldEntry],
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
      const switches = view.findAll({ type: "Switch" });
      assert.equal(switches.length, CLEAN_TEAM.members.length, "both toggles are on the screen");
      for (const element of switches) {
        assert.ok((element.label ?? "").length <= 1_024, `the Switch label is a prop: ${(element.label ?? "").length} characters`);
      }
      // The held row is the one whose key came from this entry, so it is asserted as something
      // drawn, not as text somewhere: a render the host rejected has no roster and no toggles
      // either, which is how this probe originally came to pass over a refused panel.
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
  for (const requests of [answers(), answers({ [TEAM_STATUS_REQUEST]: BROKEN_TEAM, [SCRUB_REQUEST]: DIRTY_SCAN }), answers({ [TEAM_STATUS_REQUEST]: { members: [], problems: [], held: [], issues: [] } })]) {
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

test("the check fixture's status line is the sentence the worker itself would write", () => {
  for (const [scenario, given] of Object.entries(panelCheckScenarios)) {
    const requests = given.requests ?? {};
    const saidAnswer = requests[STATUS_REQUEST];
    const answeredAnswer = requests[TEAM_STATUS_REQUEST];
    const said = typeof saidAnswer === "function" ? undefined : saidAnswer;
    const answered = typeof answeredAnswer === "function" ? undefined : answeredAnswer;
    assert.ok(
      said !== undefined && answered !== undefined,
      `${scenario}: the fixture answers the status line and the team with plain values, which is what the worker sends`,
    );
    // The worker writes the status line from the problems it found and from which of the three
    // team-file states it is in. The fixture is allowed no sentence of its own: a check that
    // passes while the real worker would have said something else certifies nothing.
    const file = answered.path === undefined ? undefined : { path: answered.path, refused: answered.failure !== undefined };
    const expected = worker.statusFrom(said.problems, file, said.hostFactsUnavailable);
    assert.equal(said.tooltip, expected.tooltip, `${scenario}: the tooltip is the worker's own words for this state`);
    assert.equal(said.text, expected.text, `${scenario}: the count is the number of problems, counted as the worker counts them`);
    assert.equal(said.tone, expected.tone, `${scenario}: the tone follows the count, not the fixture's mood`);
  }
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
      "agent-profiles.scrub",
      "agent-profiles.setMember",
      "agent-profiles.status",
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
  // The host's own rule: the entry's stem, plus `.check.ts`.
  const fixture = join(repoRoot, `${entry.replace(/\.[^./]+$/, "")}.check.ts`);
  assert.ok(existsSync(fixture), `plugin check looks for ${entry}.check.ts beside the entry it loads, and ${fixture} is not there`);
  assert.equal(
    readFileSync(fixture, "utf8"),
    readFileSync(join(repoRoot, "src", "panel", "panel.check.ts"), "utf8"),
    "and what sits there is the fixture this suite runs, not a copy the build left behind",
  );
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
  const bundle = readFileSync(built, "utf8");
  assert.match(bundle, /agent-profiles\.teamStatus/, "and it is really the panel that bundled");
  assert.doesNotMatch(bundle, /unrecognized_keys/, "the schema rules stayed where the validator runs");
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
        ["Engineer", "Reviewer"],
        "the roster is the file's, not a fixture's",
      );
      assert.deepEqual(view.refusals, [], "the panel asked only what a panel may ask");

      await view.toggle({ type: "Switch", label: "Reviewer" });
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
        ["The team file could not be read"],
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
      view.findAll({ type: "Callout", label: "The worker could not answer" }).length,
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
      view.findAll({ type: "Callout", label: "The worker could not answer" }),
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

/** Words that state a fact somebody has to establish. A row forbids the set its own answer has
 * no authority for: a green callout over a file nobody read, and an absence word over a file
 * nobody answered about, are the two claims this panel has been caught making. */
const CLAIMS = {
  /** Only a worker that looked and found nothing may say there is no file. */
  absent: ["No team file", "Point the plugin at a .team.json file"],
  /** Only a file somebody read may be called clean. */
  clean: ["No problems", "The structure rules found nothing in this file.", "Nothing private found"],
  /** Only a slot somebody was able to look at may be called empty, and only in the validator's
   * own words: an answer of "this host could not check" is not an answer about the value. */
  slotEmpty: ["missing", "no such", "not installed", "absent"],
};

function forbid(view: TestPanel, words: readonly string[], because: string): void {
  const onScreen = drawn(view).join(" | ");
  for (const word of words) {
    assert.ok(!onScreen.includes(word), `the screen may not say "${word}" when ${because}; it drew: ${onScreen}`);
  }
}

function callouts(view: TestPanel): { title: string | undefined; tone: unknown }[] {
  return view.findAll({ type: "Callout" }).map((element) => ({ title: element.label, tone: element.props["tone"] }));
}

function cardTitles(view: TestPanel): (string | undefined)[] {
  return view.findAll({ type: "Card" }).map((element) => element.label);
}

/** The panel's sections, whether drawn as a Card or as a Collapsible: the roster and the problems
 * list are cards, the held list and the privacy report are collapsibles, and a row of the table
 * asks about either. */
function headings(view: TestPanel): (string | undefined)[] {
  return [...view.findAll({ type: "Card" }), ...view.findAll({ type: "Collapsible" })].map((element) => element.label);
}

/**
 * What the panel says about slots it was not able to check: the member badges. The held rows carry
 * the validator's own line, so their words are the worker's claim rather than this panel's, and
 * the Lead card's `Dispatch skill | not installed` is the preset fact the worker reported - the
 * words forbidden to a slot nobody looked at are forbidden here, where the panel chooses them.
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
 * The real worker and the real panel over one file on disk. `ORCA_PLUGIN_CHECK` is what makes it
 * safe to run the real worker here: the guard keeps it off the stable copy and off any child
 * process, and the team file is still read for real, which is the half under test.
 */
async function openRealPanel(name: (tree: TempTree) => string | undefined): Promise<{ view: TestPanel; close: () => Promise<void> }> {
  const tree = tempTree("agent-profiles-panel-");
  const before = { team: process.env["AGENT_PROFILES_TEAM"], check: process.env["ORCA_PLUGIN_CHECK"] };
  const restore = (): void => {
    if (before.team === undefined) delete process.env["AGENT_PROFILES_TEAM"];
    else process.env["AGENT_PROFILES_TEAM"] = before.team;
    if (before.check === undefined) delete process.env["ORCA_PLUGIN_CHECK"];
    else process.env["ORCA_PLUGIN_CHECK"] = before.check;
  };
  process.env["ORCA_PLUGIN_CHECK"] = "1";
  let view: TestPanel | undefined;
  let mounted: Awaited<ReturnType<typeof mountWorker>> | undefined;
  try {
    const path = name(tree);
    if (path === undefined) delete process.env["AGENT_PROFILES_TEAM"];
    else process.env["AGENT_PROFILES_TEAM"] = path;
    const host = mockHost();
    mounted = await mountWorker(worker, { host });
    view = await mount(panel, { host });
    await view.settled();
  } catch (error) {
    if (view !== undefined) await view.unmount();
    if (mounted !== undefined) await mounted.deactivate();
    restore();
    tree.remove();
    throw error;
  }
  const shown = view;
  const workerHandle = mounted;
  return {
    view: shown,
    close: async () => {
      await shown.unmount();
      await workerHandle.deactivate();
      restore();
      tree.remove();
    },
  };
}

test("state: nothing resolved, so only this state may say there is no team file", async () => {
  const run = await openRealPanel(() => undefined);
  try {
    assert.ok(drawn(run.view).includes("No team file"), "the worker looked and found none, which is the one state allowed to say so");
    assert.deepEqual(cardTitles(run.view), ["Team files"], "no team card, no roster, no problems list and no privacy card, because nothing was read");
    assert.deepEqual(callouts(run.view), [], "and no callout at all: nothing is clean and nothing failed");
    assert.deepEqual(run.view.findAll({ type: "Switch" }), [], "no member is offered");
    assert.ok(drawn(run.view).some((text) => text === "Profiles: OK"), "the status line reports a check with nothing in it");
    assert.ok(drawn(run.view).some((text) => text.endsWith("Team file: no team file was found")), "and the tooltip claims no file");
    forbid(run.view, CLAIMS.clean, "the worker found no file to read");
  } finally {
    await run.close();
  }
});

test("state: a named file that is not on disk is refused, and is never called absent", async () => {
  const run = await openRealPanel((tree) => join(tree.dir, "gone.team.json"));
  try {
    assert.deepEqual(callouts(run.view), [{ title: "The team file could not be read", tone: "danger" }], "the refusal is the only callout on the screen");
    assert.ok(drawn(run.view).some((text) => text.includes("gone.team.json")), "and it names the file it could not read");
    assert.ok(drawn(run.view).some((text) => text === "Profiles: 1"), "the status line counts the refusal as the problem it is");
    assert.ok(drawn(run.view).some((text) => text.endsWith("which this version could not read as a team")), "and the tooltip admits the file exists");
    forbid(run.view, CLAIMS.absent, "the worker found a file and could not read it");
    forbid(run.view, CLAIMS.clean, "nobody read the file");
  } finally {
    await run.close();
  }
});

test("state: a file that is not JSON is refused by the line that says so", async () => {
  const run = await openRealPanel((tree) => tree.write("broken.team.json", "{ this is not json "));
  try {
    assert.deepEqual(callouts(run.view), [{ title: "The team file could not be read", tone: "danger" }], "the refusal is the only callout");
    assert.ok(drawn(run.view).some((text) => /is not valid JSON/.test(text)), "and its own words say the file is not JSON");
    forbid(run.view, CLAIMS.absent, "the file is there");
    forbid(run.view, CLAIMS.clean, "nobody read it");
  } finally {
    await run.close();
  }
});

test("state: a file the shape rules refused names the key and says nothing healthy", async () => {
  const run = await openRealPanel((tree) => {
    const team = validTeam();
    (team["members"] as Record<string, unknown>[])[0]!["futureField"] = "a key this version has never heard of";
    return tree.write("refused.team.json", `${JSON.stringify(team, null, 2)}\n`);
  });
  try {
    assert.deepEqual(callouts(run.view), [{ title: "The team file could not be read", tone: "danger" }], "the refusal is the only callout, and it is the danger one");
    assert.ok(drawn(run.view).some((text) => text.includes("futureField") && /unrecognized key/i.test(text)), "the line naming the key is on the screen");
    forbid(run.view, CLAIMS.absent, "the file exists and was refused, not missing");
    forbid(run.view, CLAIMS.clean, "the file was never validated");
    assert.deepEqual(run.view.findAll({ type: "Switch" }), [], "and no member is offered for a team nobody read");
  } finally {
    await run.close();
  }
});

test("state: a valid file with a blocking issue is drawn, and is never called problem-free", async () => {
  const run = await openRealPanel((tree) => {
    const team = validTeam();
    (team["members"] as Record<string, unknown>[])[0]!["whenToUse"] = "";
    return tree.write("blocking.team.json", `${JSON.stringify(team, null, 2)}\n`);
  });
  try {
    assert.ok(cardTitles(run.view).includes("Problems"), "the problems card is drawn for a file with an entry against it");
    assert.ok(
      drawn(run.view).some((text) => /reported.*blocking a save/.test(text)),
      `and counts what refuses a save; it drew ${drawn(run.view).join(" | ")}`,
    );
    forbid(run.view, ["No problems", "The structure rules found nothing in this file."], "the validator reported something that blocks a save");
    assert.ok(run.view.findAll({ type: "Switch" }).length > 0, "the roster is real, because the file was read");
  } finally {
    await run.close();
  }
});

test("state: a valid file whose only entries this host could not check never calls a slot missing", async () => {
  const run = await openRealPanel((tree) => tree.write("heldonly.team.json", validTeamText()));
  try {
    assert.ok(
      drawn(run.view).some((text) => /nothing blocking a save|reported.*blocking a save/.test(text)),
      `the problems card counts what a save really refuses, not what the host could not answer; it drew ${drawn(run.view).join(" | ")}`,
    );
    assert.ok(
      drawn(run.view).some((text) => text.includes("could not answer")),
      "and the held card says these are facts this host could not answer",
    );
    const badges = run.view.findAll({ type: "Badge" }).map((element) => element.text ?? "");
    assert.ok(badges.some((text) => text.includes("not checked here")), `an unchecked slot says so plainly; the badges were ${badges.join(", ")}`);
    forbidWords(uncheckedClaims(run.view), CLAIMS.slotEmpty, "the worker only said it could not check");
    forbid(run.view, ["No problems", "The structure rules found nothing in this file."], "the validator did report entries, as unverified");
  } finally {
    await run.close();
  }
});

test("state: a team with nothing to report draws in full, and this branch's worker cannot produce it", async () => {
  // `loadTeamFile` calls `validateTeam(parsed)` with no host facts at all
  // (`src/worker/teams.ts:86`), so every filled slot comes back unverified and no real file is
  // ever fully clean on this branch - by design, per the ruling that the team loader takes no
  // host facts. This row therefore draws the answer's shape from the panel's side; `plugin
  // check`'s `ready` scenario is the other place it appears. It is pinned so the clean case
  // cannot drift either.
  const view = await openPanel(answers({ [TEAM_STATUS_REQUEST]: CLEAN_TEAM }));
  try {
    assert.ok(drawn(view).includes("Delivery"), "the team is drawn from the worker's answer");
    for (const card of ["Lead", "Members", "Problems", "Privacy before export"]) {
      assert.ok(headings(view).includes(card), `and the ${card} section is part of a complete view`);
    }
    assert.ok(
      drawn(view).includes("Nothing is waiting on a fact this host cannot supply."),
      "and the held section says it holds nothing, rather than being left out and read as an omission",
    );
    const shown = callouts(view);
    assert.deepEqual(shown.map((each) => each.title).sort(), ["No problems", "Nothing private found"], "two green callouts, and this is the state that has earned them");
    assert.ok(shown.every((each) => each.tone === "success"), "both read as good news because the worker said so");
    assert.ok(drawn(view).includes("OK"), "every member's badge is the validator's silence");
    forbid(view, CLAIMS.slotEmpty, "nothing is wrong with any slot");
  } finally {
    await view.unmount();
  }
});

test("state: entries this host could not check leave the problems card saying nothing blocks a save", async () => {
  const unverified = {
    path: "members.0.agent",
    message: "could not check on this host: no host facts were supplied",
    layer: "unverified",
  } as const;
  const view = await openPanel(
    answers({
      [TEAM_STATUS_REQUEST]: {
        ...CLEAN_TEAM,
        issues: [unverified],
        held: [{ path: unverified.path, message: unverified.message }],
      },
    }),
  );
  try {
    assert.ok(
      drawn(view).some((text) => text === "nothing blocking a save"),
      `entries nobody could check do not become a save the file cannot make; it drew ${drawn(view).join(" | ")}`,
    );
    assert.ok(
      headings(view).includes("Held back from Import and Install"),
      "and what could not be checked is shown rather than dropped",
    );
    // The green callout is scoped to the rules that genuinely found nothing ("The structure rules
    // found nothing in this file"), and the held card beside it counts its entries "as no
    // problem", so the two agree. What must never come back is the unqualified claim that the
    // validator reported nothing at all.
    forbid(view, ["nothing the validator reported"], "the validator did report entries, as unverified");
    forbid(view, CLAIMS.slotEmpty, "the worker only said it could not check");
  } finally {
    await view.unmount();
  }
});

test("state: an unanswered request is named, and the panel claims nothing about the file", async () => {
  const view = await openPanel(answers(), { host: mockHost() });
  try {
    assert.ok(drawn(view).includes("No answer about the team file"), "the body says the panel heard nothing");
    assert.deepEqual(callouts(view).map((each) => each.title), ["The worker could not answer"], "the failed requests are named under their own title");
    forbid(view, CLAIMS.absent, "nobody answered whether a file exists");
    forbid(view, CLAIMS.clean, "nothing was read");
    forbid(view, CLAIMS.slotEmpty, "no slot was ever looked at");
  } finally {
    await view.unmount();
  }
});

test("state: while the team-file request is outstanding, the body waits instead of guessing", async () => {
  // The harness settles outstanding requests inside `mount`, so a request held open deadlocks the
  // mount instead of showing an in-flight panel. Mounting the component without `setup` reaches
  // the same branch by the front door: nothing has been asked yet, which is what `asking` is.
  const view = await mount(() => panel.default());
  try {
    // The body's own words, not "Asking the worker": the file list draws a line that begins with
    // those same two words, so a probe that loose passes even when the body has stopped waiting.
    assert.ok(
      drawn(view).includes("The panel has asked which team file the plugin resolves. What the worker answers appears here."),
      `the body says it is waiting for the team-file answer; it drew ${drawn(view).join(" | ")}`,
    );
    assert.ok(drawn(view).includes("Waiting for the worker."), "and the status line waits too, instead of reporting a check");
    assert.ok(
      drawn(view).includes("Asking the worker which team files it knows of."),
      "the file list waits with it",
    );
    forbid(view, CLAIMS.absent, "the panel has not heard whether a file exists");
    forbid(view, CLAIMS.clean, "nothing has been read yet");
  } finally {
    await view.unmount();
  }
});

test("state: a refused change is the worker answering, not the worker failing to answer", async () => {
  const view = await openPanel(
    answers({
      [SET_MEMBER_REQUEST]: { status: "refused", reason: "a plugin check writes no files", team: CLEAN_TEAM } satisfies SetMemberResult,
    }),
  );
  try {
    await view.toggle({ type: "Switch", label: "Verifier" });
    await view.settled();
    assert.deepEqual(
      callouts(view).filter((each) => each.tone === "danger").map((each) => each.title),
      ["The worker refused the change"],
      "the refusal is the one danger callout, under its own title",
    );
    assert.ok(drawn(view).includes("a plugin check writes no files"), "and the worker's own reason");
    forbid(view, ["The worker could not answer"], "the worker answered, and what it said was no");
    assert.ok(drawn(view).includes("Delivery"), "and the team it answered with stays on the screen");
  } finally {
    await view.unmount();
  }
});
