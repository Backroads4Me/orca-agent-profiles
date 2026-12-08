// The card, the box and the roster, when the file a person named is not a team file.
//
// A screen is allowed to say only what it was handed. That rule is easy to write and hard to keep,
// because the friendly sentence is always the one that is not true: a directory the person pointed
// the box at drew the search's "No team file was found", a parent directory's team files appeared
// as if they were the aim, and a file with the wrong name arrived among the team files as a
// selectable entry. Every row below mounts the real panel over an answer the worker would give and
// reads what came out, so the claim is about the tree rather than about intent.
//
// The reasons enumerated here are the worker's (`AIMED_PATH_REFUSALS`), not the panel's. A new one
// has to appear in both places or this suite says so, and one the worker never measured is refused
// at the border rather than drawn.

import assert from "node:assert/strict";
import { test } from "node:test";
import { mockHost, mount, type MockRequests, type TestPanel } from "orca/testing";
import * as panel from "../src/panel/panel.tsx";
import { AIMED_PATH_REFUSALS, READ_CAUSES, type AimedPathRefusal } from "../src/shared/team-target.ts";
import {
  FILE_LEFT_AS_IT_IS,
  READINESS_REQUEST,
  RECHECK_REQUEST,
  SCRUB_REQUEST,
  SET_MEMBER_REQUEST,
  STATUS_REQUEST,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  type ScrubAnswer,
  type TeamAnswer,
  type TeamList,
} from "../src/shared/protocol.ts";
import { statusFrom } from "../src/worker/main.ts";
// The panel asks a worker, and the worker can reach `src/shared/cli.ts`, so this file runs in test
// mode like every other file that can spawn a program (`tests/cli.test.ts` holds the rule).
import { enterTestMode } from "../dev/fixtures.ts";

enterTestMode();

const AIMED = "/project/aimed/aimed.team.json";
const SIBLING = "/project/aimed/keepme.team.json";
const DIRECTORY = "/project/aimed";

const SCAN: ScrubAnswer = { path: AIMED, fields: 12, clean: true, counts: {}, findings: [], lines: [], unavailable: [] };

const WHEN_TO_USE = "Writes the change, runs the tests, pushes the branch and opens the pull request against the base.";

const TEAM: TeamAnswer = {
  state: "team",
  path: AIMED,
  origin: "panel",
  team: "Starter",
  description: "A first team.",
  lead: "Lead",
  leadProfile: { name: "Lead", bot: "orca/starter", agent: "pi", dispatchSkill: true, projectMode: "pr-only" },
  members: [{ name: "Writer", enabled: true, selection: "auto", whenToUse: WHEN_TO_USE, notFor: "", writes: true }],
  issues: [],
};

/** Mount the panel over one answer and one listing, both in the shapes the worker uses. */
async function screen(answer: TeamAnswer, known: TeamList, overrides: Partial<MockRequests> = {}): Promise<TestPanel> {
  const status = statusFrom(answer, answer.state === "team" ? [] : ["the worker's own line"], []);
  const requests: MockRequests = {
    [STATUS_REQUEST]: status,
    [TEAM_LIST_REQUEST]: known,
    [TEAM_STATUS_REQUEST]: answer,
    [SET_MEMBER_REQUEST]: { status: "unchanged", team: answer },
    [RECHECK_REQUEST]: status,
    [SCRUB_REQUEST]: SCAN,
    [READINESS_REQUEST]: { allowed: true, unresolved: [], fields: SCAN.fields },
    ...overrides,
  };
  const view = await mount(panel, { host: mockHost({ requests }) });
  await view.settled();
  return view;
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

/** Every props bag in the tree, for the claims a string cannot carry: a width, a truncate, a wrap. */
function propsBags(view: TestPanel): Record<string, unknown>[] {
  const bags: Record<string, unknown>[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node !== null && typeof node === "object") {
      bags.push(node as Record<string, unknown>);
      Object.values(node).forEach(walk);
    }
  };
  walk(view.tree());
  return bags;
}

/** The listing the worker gives under a refused aim: nothing listed, and the reason it gave. */
function refusedList(reason: AimedPathRefusal | undefined): TeamList {
  return {
    current: AIMED,
    dir: DIRECTORY,
    files: [],
    origin: "panel",
    aimed: { path: AIMED, listed: false, ...(reason === undefined ? {} : { reason }) },
  };
}

/** The answer that goes with a refused aim, carrying the cause the filesystem gave, if it gave one. */
function unreadable(reason: AimedPathRefusal): TeamAnswer {
  const cause = READ_CAUSES.find((each) => each === reason);
  return {
    state: "unreadable",
    path: AIMED,
    origin: "panel",
    failure: `${AIMED} was not read as a team file`,
    ...(cause === undefined ? {} : { cause }),
  };
}

const aimedListing = (files: string[], aimed: TeamList["aimed"]): TeamList => ({
  current: AIMED,
  dir: DIRECTORY,
  files,
  origin: "panel",
  ...(aimed === undefined ? {} : { aimed }),
});

test("an aimed path the worker refused is answered with the reason the worker measured", async () => {
  // One row per reason the union can hold, so a reason the worker starts giving cannot reach the
  // screen as the search's sentence about a search nobody ran.
  for (const reason of AIMED_PATH_REFUSALS) {
    const view = await screen(unreadable(reason), refusedList(reason));
    try {
      const onScreen = drawn(view).join("\n");
      assert.ok(onScreen.includes(AIMED), `${reason}: the card did not name the path it was refusing`);
      assert.ok(
        !/no team file was found/i.test(onScreen),
        `${reason}: the card borrowed the search's verdict - ${onScreen.slice(0, 400)}`,
      );
      assert.ok(!onScreen.includes(SIBLING), `${reason}: the directory's own team files were drawn beside the aim`);
      switch (reason) {
        case "a directory":
          assert.match(onScreen, /is a directory/, "a directory was not said to be one");
          break;
        case "not readable":
          assert.match(onScreen, /could not be read/, "a barred file was not said to be unreadable");
          assert.ok(!/is not there|does not exist|no such file/i.test(onScreen), "a file that is there was called absent");
          break;
        case "no file at this path":
          assert.match(onScreen, /nothing is at/i, "an absent path was not said to hold no file");
          break;
        case "not a file":
          assert.match(onScreen, /is not a file/, "a socket was not said to be not a file");
          break;
        case "not a team file name":
          assert.match(onScreen, /does not end in \.team\.json/, "the naming rule was not named");
          // The other half of the sentence: a readable file under the wrong name has been read, and
          // a card that says only "not a team file" leaves a person unable to tell that from a path
          // with nothing usable at it.
          assert.match(onScreen, /read and shown below/, "the card did not say the file's own contents were read");
          break;
      }
    } finally {
      await view.unmount();
    }
  }
});

test("a mis-named file says why it is not among the team files, and keeps the team files", async () => {
  const view = await screen(TEAM, aimedListing([SIBLING], { path: AIMED, listed: false, reason: "not a team file name" }));
  try {
    const onScreen = drawn(view).join("\n");
    assert.match(onScreen, /does not end in \.team\.json/, "the refusal did not name the rule");
    assert.ok(onScreen.includes("keepme.team.json"), "the directory's real team file was withheld with it");
    // The aimed path is explained, not offered: it is not one of the entries a person can pick.
    const entries = propsBags(view).filter((bag) => bag["current"] !== undefined && typeof bag["title"] === "string");
    assert.ok(!entries.some((bag) => bag["title"] === AIMED), "the mis-named path was offered as a team file to choose");
  } finally {
    await view.unmount();
  }
});

test("with no reason measured the card says the worker did not say", async () => {
  const view = await screen(unreadable("not readable"), refusedList(undefined));
  try {
    const onScreen = drawn(view).join("\n");
    assert.match(onScreen, /the worker did not say why/, "a card with no reason picked one anyway");
    for (const sentence of [/is a directory/, /does not end in/, /is not a file/]) {
      assert.ok(!sentence.test(onScreen), `the card drew ${sentence} for a reason nobody measured`);
    }
  } finally {
    await view.unmount();
  }
});
test("a reason outside the worker's union is said to be unknown, not passed off as silence", async () => {
  // A worker this panel was not built beside, or a field that arrived from somewhere else, can
  // carry a reason the union does not hold. The card may not draw it as a cause it does not know
  // and may not call it silence either: the worker said something, and what it said is not ours.
  const alien = "written in crayon" as AimedPathRefusal;
  const view = await screen(unreadable("not readable"), refusedList(alien));
  try {
    const onScreen = drawn(view).join("\n");
    assert.match(onScreen, /is not one this screen knows/, "an unrecognised reason went by unremarked");
    assert.ok(!/did not say why/.test(onScreen), "the card called a given reason silence");
    for (const sentence of [/is a directory/, /does not end in/, /is not a file/]) {
      assert.ok(!sentence.test(onScreen), `the card drew ${sentence} for a reason it does not know`);
    }
  } finally {
    await view.unmount();
  }
});


test("a listing with no aim keeps saying the search's own sentence", async () => {
  const none: TeamAnswer = { state: "none", searchedFrom: DIRECTORY };
  const view = await screen(none, { files: [], searchedFrom: DIRECTORY });
  try {
    const onScreen = drawn(view).join("\n");
    assert.match(onScreen, new RegExp(`No team file was found at or above ${DIRECTORY}`), "the unaimed card stopped naming the directory it walked");
    assert.match(onScreen, /press Open/, "and its advice still names the button that is on the screen");
  } finally {
    await view.unmount();
  }
});

test("a card that refuses a file says what it did to the file, and a card that found none does not", async () => {
  const cases: { answer: TeamAnswer; expect: boolean; what: string }[] = [
    {
      answer: { state: "unreadable", path: AIMED, origin: "panel", failure: `${AIMED} is there and could not be read`, cause: "not readable" },
      expect: true,
      what: "the unreadable card",
    },
    {
      answer: { state: "invalid", path: AIMED, origin: "panel", failure: `${AIMED} is not valid JSON: Expected property name` },
      expect: true,
      what: "the invalid card",
    },
    {
      answer: { state: "refused", path: AIMED, origin: "panel", failure: `${AIMED} has a key this plugin does not know` },
      expect: true,
      what: "the shape-rule card",
    },
    { answer: { state: "none", searchedFrom: DIRECTORY }, expect: false, what: "the no-team-file card" },
    { answer: { state: "ambiguous", dir: DIRECTORY, names: ["a.team.json", "b.team.json"] }, expect: false, what: "the more-than-one card" },
  ];
  for (const each of cases) {
    const view = await screen(each.answer, { files: [], searchedFrom: DIRECTORY });
    try {
      const onScreen = drawn(view).join("\n");
      const said = onScreen.includes(`${FILE_LEFT_AS_IT_IS}.`);
      assert.equal(said, each.expect, `${each.what} said "${FILE_LEFT_AS_IT_IS}"=${String(said)}, expected ${String(each.expect)}`);
    } finally {
      await view.unmount();
    }
  }
});

test("the box's button is Open, and nothing on the screen is called Aim", async () => {
  const view = await screen(TEAM, aimedListing([AIMED], { path: AIMED, listed: true }));
  try {
    const onScreen = drawn(view);
    assert.ok(onScreen.includes("Open"), "the button beside the Team file box does not say Open");
    assert.ok(!onScreen.includes("Aim"), "a control or a help line still says Aim");
    await view.press({ type: "Button", text: "Open" });
    await view.settled();
  } finally {
    await view.unmount();
  }
});

test("an unfilled slot is named one way on the roster", async () => {
  const blank: TeamAnswer = {
    ...TEAM,
    members: [{ ...TEAM.members[0]!, whenToUse: "" }],
    issues: [{ path: "members.0.agent", message: "no agent is set, so this profile cannot run until one is chosen", layer: "incomplete" }],
  };
  const view = await screen(blank, aimedListing([AIMED], undefined));
  try {
    const onScreen = drawn(view).join("\n");
    // The badge's word is the shared table's (`src/shared/badges.ts`), which the viewer's frame reads
    // too, so one validator entry cannot be named one thing here and another thing there. The
    // roster's own unfilled fields say `not chosen`.
    assert.match(onScreen, /agent left blank/, "the badge did not wear the shared table's word for an unfilled slot");
    assert.match(onScreen, /not chosen/, "the roster's own unfilled fields lost their one phrase");
    assert.ok(!/missing/i.test(onScreen), `the roster called something missing: ${onScreen.slice(0, 400)}`);
    // The validator's own sentence is quoted, not rewritten by the screen beside it.
    assert.match(onScreen, /no agent is set, so this profile cannot run until one is chosen/);
  } finally {
    await view.unmount();
  }
});

test("what a column can show and what a line can show are decided once, in the widths", async () => {
  const view = await screen(TEAM, aimedListing([AIMED], undefined));
  try {
    const tables = propsBags(view).filter((bag) => Array.isArray(bag["columns"]));
    assert.ok(tables.length > 0, "the roster drew no table to measure");
    const columns = tables[0]!["columns"] as { key: string; width?: string; minWidth?: string }[];
    const byKey = new Map(columns.map((each) => [each.key, each]));
    // A four-rem column cannot hold the word it is labelled with, which is what turned the headers
    // into `WRI...` and `SEL...`.
    assert.equal(byKey.get("writes")?.width, "sm", "the Writes header is back in a column too narrow to read");
    assert.equal(byKey.get("selection")?.width, "md", "the Selection header is back in a column too narrow to read");
    assert.ok(byKey.get("member")?.minWidth !== undefined, "the member column lost the floor that keeps its name readable");

    // The member's own line under the switch is where a long whenToUse is read; the column above it
    // can only ever ellipsise, so this one must not truncate.
    const truncated = propsBags(view).filter((bag) => bag["truncate"] === true);
    assert.ok(
      !truncated.some((bag) => JSON.stringify(bag["children"] ?? "").includes(WHEN_TO_USE)),
      "the member's whenToUse was truncated where it is meant to be read",
    );

    // A problem row that wraps puts its layer badge on a line of its own, away from what it grades.
    const rows = propsBags(view).filter((bag) => bag["align"] === "start" && bag["gap"] === "sm");
    assert.ok(rows.every((bag) => bag["wrap"] === undefined), "a badge row was set to wrap away from its message");
  } finally {
    await view.unmount();
  }
});
