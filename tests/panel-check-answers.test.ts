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
//   - The start screen matches the screen a New team press leaves, and the fixture's member editor
//     is reachable by choosing its team and member.

import assert from "node:assert/strict";
import { test } from "node:test";
import { mockHost, mount, type MockRequests } from "orca/testing";
import { chooseInitialTeam } from "./panel-start.ts";

// The harness arms test mode, which this file needs because it loads the worker for its answers.
import { panelCheckScreens } from "../dev/panel-answers.ts";
import { PANEL_CHECK_SAVE_EDIT } from "../dev/fixtures.ts";
import { panelCheckScenarios } from "../dev/panel.check.ts";
import * as panel from "../src/panel/panel.tsx";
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
  const team = panelCheckScenarios["start with a team fixture"]?.requests?.[TEAM_STATUS_REQUEST];
  if (team?.state !== "team") throw new Error(`the plain team screen reads ${String(team?.state)}, not a team`);
  assert.deepEqual(
    team.members.map((member) => member.name),
    ["Engineer", "Reviewer"],
    "the roster the check is judged on is not the two-member team the fixture file holds",
  );
});

test("the refused file carries the two problems its screen is named for", () => {
  const status = panelCheckScenarios["start with a two-problem fixture"]?.requests?.[STATUS_REQUEST];
  assert.equal(status?.problems.length, 2, 'the screen named "two problems" is not drawn from two problems the worker counted');
});

test("the save screen holds the edit its own press made", () => {
  const given = panelCheckScenarios["start with a saved fixture"]?.requests;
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
  const before = panelCheckScenarios["start with a team fixture"]?.requests?.[TEAM_DOCUMENT_REQUEST];
  if (reRead?.state !== "document" || before?.state !== "document") {
    throw new Error("the save screen and the screen before it must both hold a document to compare");
  }
  assert.notEqual(reRead.text, before.text, "the file the save screen re-reads is the file from before the press: the edit never reached the bytes");
  assert.ok(reRead.text.includes(PANEL_CHECK_SAVE_EDIT.value), "the file the save screen re-reads does not hold the line the press typed");
});

test("the start screen is the screen a New team press leaves", async () => {
  const screens = await panelCheckScreens();
  const requests = screens["start with preset choices"]?.requests as MockRequests | undefined;
  if (requests === undefined) throw new Error("the worker answers no new-team screen");

  const pressed = await mount(panel, {
    host: mockHost({ requests }),
    persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: "/project/work/team.team.json" } },
  });
  await chooseInitialTeam(pressed, "/project/work/team.team.json");
  await pressed.press({ type: "Button", text: "New team" });
  await pressed.settled();
  const opened = pressed.tree();
  await pressed.unmount();

  const started = await mount(panel, {
    host: mockHost({ requests }),
    persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: "/project/work/team.team.json" } },
  });
  await started.settled();
  assert.deepEqual(started.tree(), opened, "startup and New team draw the same screen");
  await started.unmount();
});

test("the fixture's second member opens after explicit selection", async () => {
  const screens = await panelCheckScreens();
  const requests = screens["start with a two-member fixture"]?.requests as MockRequests | undefined;
  if (requests === undefined) throw new Error("the worker answers no Members screen");

  const pressed = await mount(panel, {
    host: mockHost({ requests }),
    persisted: { plugin: { [panel.OPENED_TEAM_FILE_KEY]: "/project/work/team.team.json" } },
  });
  await chooseInitialTeam(pressed, "/project/work/team.team.json");
  await pressed.select({ type: "Tabs" }, "members");
  await pressed.settled();
  const choices = (pressed.find({ type: "Select", label: "Member" })?.props["options"] ?? []) as { value: string; label: string }[];
  const choice = choices.find((option) => option.label.startsWith("Reviewer"));
  if (choice === undefined) {
    assert.fail(`the member picker holds no choice for the member the check picks out; it offers ${choices.map((option) => option.label).join(", ")}`);
  }
  await pressed.select({ type: "Select", label: "Member" }, choice.value);
  await pressed.settled();
  assert.equal(
    pressed.find({ type: "Input", label: "Name" })?.props["value"],
    "Reviewer",
    "the selected member's editor is shown",
  );
  await pressed.unmount();
});
