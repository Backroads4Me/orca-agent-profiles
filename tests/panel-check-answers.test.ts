// The screens `orca plugin check` prints are answers the worker gave, not pictures of them.
//
// `dev/panel.check.ts` is generated. `dev/panel-answers.ts` starts one worker over one temp tree
// holding one of the files in `dev/fixtures.ts`, asks it the questions the panel's load asks - in
// that order, with the writes a press can send asked where the screen is drawn after a press - and
// writes what comes back. The check then renders the panel in those answers, so a screen the
// worker cannot produce has nowhere to be drawn from.
//
// A file of answers is also a file somebody can leave behind, so these tests are the seam:
//
//   - Every answer on disk is compared, answer by answer, with what a worker asked the same
//     questions today answers. A field that changes name, a problem the validator rewords, or a
//     preset that stops existing fails here, and any screen that kept showing the old answer fails
//     with it.
//   - Each screen holds the quantities its name claims: two members on the roster, two problems on
//     the file the rules refused, and on the save screen the edit its own press made, read out of
//     the bytes the worker wrote rather than out of what was handed to it.
//   - The one screen a press normally opens is opened the way a press opens it. The mount the
//     fixture seeds is compared with a mount a person opened, drawn tree against drawn tree, so
//     the check cannot print a new-team box the panel itself would not draw - and the seed is
//     spent on that one mount, so the panel after it starts closed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { mockHost, mount, type MockRequests } from "orca/testing";

// The harness arms test mode, which this file needs because it loads the worker for its answers.
import { panelCheckScreens } from "../dev/panel-answers.ts";
import { PANEL_CHECK_SAVE_EDIT } from "../dev/fixtures.ts";
import { panelCheckScenarios } from "../dev/panel.check.ts";
import * as panel from "../src/panel/panel.tsx";
import { CHECK_MEMBERS_SCREEN, CHECK_NEW_TEAM_SCREEN, CHECK_SCREEN_KEY } from "../src/panel/check-screen.ts";
import {
  SAVE_DOCUMENT_REQUEST,
  STATUS_REQUEST,
  TEAM_DOCUMENT_REQUEST,
  TEAM_STATUS_REQUEST,
} from "../src/shared/protocol.ts";

test("every answer the check prints is an answer the worker gives today", async () => {
  const screens = await panelCheckScreens();
  assert.deepEqual(
    Object.keys(panelCheckScenarios),
    Object.keys(screens),
    "the check prints a different set of screens from the ones the worker answers for the fixture files",
  );
  for (const [name, screen] of Object.entries(screens)) {
    const printed = panelCheckScenarios[name];
    assert.ok(printed !== undefined, `the check prints no scenario named "${name}"`);
    assert.deepEqual(printed.requests, screen.requests, `"${name}" is drawn from answers the worker no longer gives`);
    assert.deepEqual(printed.storage, screen.storage, `"${name}" seeds a screen the panel never opens on its own`);
  }
});

test("the roster the check prints is the roster the fixture file carries", () => {
  const team = panelCheckScenarios["plain team"]?.requests?.[TEAM_STATUS_REQUEST];
  if (team?.state !== "team") throw new Error(`the plain team screen reads ${String(team?.state)}, not a team`);
  assert.deepEqual(
    team.members.map((member) => member.name),
    ["Engineer", "Reviewer"],
    "the roster the check is judged on is not the two-member team the fixture file holds",
  );
});

test("the refused file carries the two problems its screen is named for", () => {
  const status = panelCheckScenarios["two problems"]?.requests?.[STATUS_REQUEST];
  assert.equal(status?.problems.length, 2, 'the screen named "two problems" is not drawn from two problems the worker counted');
});

test("the save screen holds the edit its own press made", () => {
  const given = panelCheckScenarios["after a save"]?.requests;
  if (given === undefined) throw new Error("the check prints no screen drawn after a save");

  const saved = given[SAVE_DOCUMENT_REQUEST];
  if (saved?.status !== "saved") {
    throw new Error(
      `the screen after a Save shows a save that ${saved === undefined ? "was never asked" : `never happened (${saved.status})`}`,
    );
  }
  assert.ok(
    saved.team.state === "team" && saved.team.members.some((member) => member.whenToUse === PANEL_CHECK_SAVE_EDIT.value),
    "the team the save hands back is not the team the press typed into",
  );

  const reRead = given[TEAM_DOCUMENT_REQUEST];
  const before = panelCheckScenarios["plain team"]?.requests?.[TEAM_DOCUMENT_REQUEST];
  if (reRead?.state !== "document" || before?.state !== "document") {
    throw new Error("the save screen and the screen before it must both hold a document to compare");
  }
  assert.notEqual(reRead.text, before.text, "the file the save screen re-reads is the file from before the press: the edit never reached the bytes");
  assert.ok(reRead.text.includes(PANEL_CHECK_SAVE_EDIT.value), "the file the save screen re-reads does not hold the line the press typed");
});

test("the screen the check seeds is the screen a press leaves", async () => {
  const screens = await panelCheckScreens();
  const requests = screens["new team open"]?.requests as MockRequests | undefined;
  if (requests === undefined) throw new Error("the worker answers no new-team screen");

  const pressed = await mount(panel, {
    host: mockHost({ requests }),
    persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: "/project/work/team.team.json" } },
  });
  await pressed.settled();
  await pressed.press({ type: "Button", text: "New team" });
  await pressed.settled();
  const opened = pressed.tree();
  await pressed.unmount();

  const seeded = await mount(panel, {
    host: mockHost({ requests, storage: { [CHECK_SCREEN_KEY]: CHECK_NEW_TEAM_SCREEN } }),
    persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: "/project/work/team.team.json" } },
  });
  await seeded.settled();
  assert.deepEqual(seeded.tree(), opened, "the mount the fixture seeds does not draw the screen a press of that section leaves");
  assert.notEqual(
    seeded.persisted.storage[CHECK_SCREEN_KEY],
    CHECK_NEW_TEAM_SCREEN,
    "the mount that read the seed left it in place, so the next panel would open on the same screen",
  );
  await seeded.unmount();
});

test("the screen the check seeds for a member is the screen the two gestures leave", async () => {
  // The check's Members screen stands on the tab and picks the second member out of the roster,
  // because `orca plugin check` sends no gestures. Seeding it is only honest if the screen it draws
  // is the one a person arrives at by pressing the tab and then choosing that member in the picker.
  const screens = await panelCheckScreens();
  const requests = screens["members tab, second member"]?.requests as MockRequests | undefined;
  if (requests === undefined) throw new Error("the worker answers no Members screen");

  const pressed = await mount(panel, {
    host: mockHost({ requests }),
    persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: "/project/work/team.team.json" } },
  });
  await pressed.settled();
  await pressed.select({ type: "Tabs" }, "members");
  await pressed.settled();
  const choices = (pressed.find({ type: "Select", label: "Member" })?.props["options"] ?? []) as { value: string; label: string }[];
  const choice = choices.find((option) => option.label.startsWith("Reviewer"));
  if (choice === undefined) {
    assert.fail(`the member picker holds no choice for the member the check picks out; it offers ${choices.map((option) => option.label).join(", ")}`);
  }
  await pressed.select({ type: "Select", label: "Member" }, choice.value);
  await pressed.settled();
  const opened = pressed.tree();
  await pressed.unmount();

  const seeded = await mount(panel, {
    host: mockHost({ requests, storage: { [CHECK_SCREEN_KEY]: CHECK_MEMBERS_SCREEN } }),
    persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: "/project/work/team.team.json" } },
  });
  await seeded.settled();
  assert.deepEqual(seeded.tree(), opened, "the mount the fixture seeds does not draw the screen the two gestures leave");
  // The member's own name is no longer drawn as a heading over its block, so the box that edits
  // that name is what says the editor - and not merely the roster - is on the printed screen.
  assert.equal(
    seeded.find({ type: "Input", label: "Name" })?.props["value"],
    "Reviewer",
    "and the screen the check prints holds the member's own editor, not just the list",
  );
  await seeded.unmount();
});
