// A member the team leaves wholly unchosen.
//
// A member whose agent, model and effort are all blank dispatches on the host's own defaults:
// the lead passes the agent Orca marks default and leaves out --model and --effort. So every
// surface that speaks for the lead has to treat such a member as dispatchable: the validator
// raises nothing against it, the save and install gates let the file through, the save writes
// it, the MCP server lists it and answers it, and the team command does not call the team dead.
// The launch itself belongs to the lead and the dispatch skill, which describe that rule.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import { gateBlocked, gateIssues, validateTeam, type HostFacts, type TeamFile } from "../src/shared/schema.ts";
import { getProfile, listProfiles } from "../src/mcp-server/server.ts";
import { saveTeam } from "../src/worker/save-team.ts";
import { EXIT_OK, main, type CliDeps } from "../src/cli/team-cli.ts";
import { codePresetProvider } from "../src/shared/preset-provider.ts";
import { copyPreset, REFERENCE_TEAM } from "../src/shared/presets.ts";
import { LEAD_NAME_FALLBACK } from "../src/shared/defaults.ts";
import { realReadFs, recordingWriteFs } from "./team-fixtures.ts";

/**
 * A team with two wholly unchosen members. One holds the required `agent` key as `""` and
 * leaves `model` and `effort` out, the other holds all three keys blank: together they are
 * every blank shape the file format allows. The lead names its agent, so the members' blanks
 * are the only question this file asks.
 */
function blankMemberTeam(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    team: { name: "Blank member team" },
    lead: { name: "Lead", bot: "lead-bot", agent: "pi", instructions: "Choose the member and hand over the task." },
    members: [
      {
        name: "Writer",
        whenToUse: "Writes the change in an isolated worktree and reports what it touched.",
        agent: "",
        writes: true,
      },
      {
        name: "Reader",
        whenToUse: "Reads the repository end to end and answers with the files it looked at.",
        agent: "",
        model: "",
        effort: "",
        writes: false,
      },
    ],
  };
}

/** A host that answers every question a named slot could ask. */
const ANSWERING_HOST: HostFacts = {
  installedAgents: ["pi"],
  modelListing: (agent) => (agent === "pi" ? { state: "listed", models: ["gpt-test"] } : { state: "unlistable" }),
  effortsFor: () => ["low", "high"],
};

test("a member with no agent, no model and no effort validates, saves, installs, and is listed and fetched as dispatchable", () => {
  // The validator's answer: nothing at any layer names the blank members.
  const noHost = validateTeam(blankMemberTeam());
  assert.ok(noHost.data !== undefined, "the file parses, so a surface can hold the team");
  assert.deepEqual(gateIssues(noHost, "save"), [], "the save gate lets the file through");
  const answered = validateTeam(blankMemberTeam(), ANSWERING_HOST);
  assert.equal(gateBlocked(answered, "save"), false, "and it stays savable with the host's answer in");
  assert.equal(gateBlocked(answered, "install"), false, "Install accepts the team: no host issue, no unverified entry and no incomplete one stands against the blank members");
  assert.deepEqual(answered.issues.filter((issue) => issue.path.startsWith("members.")), [], "the blank members raise nothing at any layer");
  assert.deepEqual(answered.unverified.filter((entry) => entry.path.startsWith("members.")), [], "and they leave no host question open");

  // The save itself, through the writer that enforces the save gate.
  const tree = tempTree("agent-profiles-blank-member-");
  try {
    const path = join(tree.dir, "blank.team.json");
    const saved = saveTeam(path, null, blankMemberTeam());
    assert.equal(saved.ok, true, `the save writes the file: ${JSON.stringify(saved)}`);
  } finally {
    tree.remove();
  }

  // The lead's two reads, in the order the dispatch skill teaches them.
  const team = noHost.data as TeamFile;
  const listing = listProfiles(team);
  assert.deepEqual(listing.members.map((member) => member.name), ["Writer", "Reader"], "both blank members are listed for choosing");
  for (const name of ["Writer", "Reader"]) {
    const profile = getProfile(team, name);
    assert.ok(profile !== undefined, `get_profile answers ${name}`);
    const json = JSON.parse(JSON.stringify(profile)) as Record<string, unknown>;
    assert.ok(!("agent" in json), `${name} carries no agent key at all, never an empty one`);
    assert.ok(!("model" in json), `${name} carries no model key`);
    assert.ok(!("effort" in json), `${name} carries no effort key`);
  }
});


test("the shipped preset is a team its owner can save and its lead can read with nothing chosen", () => {
  // The team a new user gets is this one, whole: no bot, no lead name, and every member with no
  // agent, no model and no effort. Nothing between that file and a working lead may be filled in
  // by a placeholder, so it is held to the same four answers as a hand-written blank team.
  const team = copyPreset(REFERENCE_TEAM);
  assert.equal("bot" in team.lead, false, "the preset names no bot");
  assert.equal("name" in team.lead, false, "and no name for the lead");
  const result = validateTeam(team);
  assert.ok(result.data !== undefined, "the file parses as it stands");
  assert.deepEqual(gateIssues(result, "save"), [], "the save gate lets a team with nothing chosen through");

  const tree = tempTree("agent-profiles-preset-shape-");
  try {
    const path = join(tree.dir, "reference-team.team.json");
    const saved = saveTeam(path, null, team);
    assert.equal(saved.ok, true, `the save writes the new user's file: ${JSON.stringify(saved)}`);
  } finally {
    tree.remove();
  }

  // The lead's two reads, on the file as it shipped.
  const listing = listProfiles(team);
  assert.equal(listing.lead.name, LEAD_NAME_FALLBACK, "the lead the file never names is read by its role, not as a blank");
  const first = listing.members[0];
  assert.ok(first !== undefined, "the preset's roster is listed for choosing");
  const json = JSON.parse(JSON.stringify(getProfile(team, first.name) ?? {})) as Record<string, unknown>;
  for (const slot of ["agent", "model", "effort"]) {
    assert.ok(!(slot in json), `the blank member "${first.name}" carries no ${slot} key, so the launch leaves it to the host`);
  }
});
test("the team command does not call a team with blank members one that dispatches nobody", async () => {
  // The shipped-preset shape, lead included, still earns `is not clean`; this team's lead
  // named its agent, so only the host question `validate` never asks stands between the
  // blank members and a run. Nothing may claim the members themselves block dispatch.
  const tree = tempTree("agent-profiles-blank-cli-");
  try {
    const target = tree.write("work/blank.team.json", `${JSON.stringify(blankMemberTeam(), null, 2)}\n`);
    const out: string[] = [];
    const err: string[] = [];
    const deps: CliDeps = {
      env: {},
      cwd: tree.dir,
      selfDir: join(tree.dir, "stable"),
      readFs: realReadFs,
      writeFs: recordingWriteFs(),
      out: (line) => void out.push(line),
      err: (line) => void err.push(line),
      diff: () => ({ kind: "unavailable", reason: "this test supplies no git" }),
      now: () => new Date("2026-12-07T05:00:00.000Z"),
      presets: codePresetProvider(),
    };
    const run = async (argv: string[]) => {
      out.length = 0;
      err.length = 0;
      const code = await main(argv, deps);
      return { code, out: out.join("\n"), err: err.join("\n") };
    };

    const text = await run(["validate", "--file", target]);
    assert.equal(text.code, EXIT_OK, text.err);
    assert.doesNotMatch(text.out, /can dispatch nothing/, "the blank members are not reported as nobody to send");

    const machine = await run(["validate", "--file", target, "--json"]);
    const answer = JSON.parse(machine.out) as {
      clean: boolean;
      dispatch: { runnable: boolean | null; leadBlank: boolean; enabledMembers: number; enabledMembersBlank: number };
    };
    assert.equal(answer.dispatch.leadBlank, false, "the lead named its agent, so nothing known blocks the team");
    assert.equal(answer.dispatch.runnable, null, "no known gap; only the host question the command cannot ask leaves runnability open");
    assert.equal(answer.dispatch.enabledMembers, 2);
    assert.equal(answer.dispatch.enabledMembersBlank, 2, "the count stays for the person to read, and blocks nothing");
    assert.equal(answer.clean, false, "and no clean claim is made over a host nobody asked");
  } finally {
    tree.remove();
  }
});

test("the file format asks a member for the agent key and allows the empty string", () => {
  // `agent: ""` is a blank the file may hold; an omitted key is the shape's to refuse, so a
  // member cannot be written that never mentioned an agent at all.
  const blank = validateTeam(blankMemberTeam());
  assert.deepEqual(gateIssues(blank, "save"), [], "the empty string saves");

  const omitted = blankMemberTeam();
  delete (omitted.members as Record<string, unknown>[])[0]!.agent;
  const refused = validateTeam(omitted);
  assert.ok(
    gateIssues(refused, "save").some((issue) => issue.path === "members.0.agent"),
    `an omitted agent key is refused at its own path: ${JSON.stringify(gateIssues(refused, "save"))}`,
  );
});
