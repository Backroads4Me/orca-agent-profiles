// The team that ships with the plugin, held to the member list the specification gives it,
// to what a published plugin may and may not say, and to the one behaviour a
// preset has beyond data: a copy records where it came from and is then on its own.

import assert from "node:assert/strict";
import { test } from "node:test";

import { gateIssues, validateTeam, type TeamFile } from "../src/shared/schema.ts";
import { copyPreset, PRESETS, REFERENCE_TEAM, type Preset } from "../src/shared/presets.ts";


function names(team: TeamFile): string[] {
  return team.members.map((member) => member.name);
}


// ---------------------------------------------------------------- the shipped roster


test("the shipped preset has exactly the nine roles of brief 159-168", () => {
  assert.deepEqual(names(REFERENCE_TEAM.team), [
    "Architect",
    "Engineer",
    "Verifier",
    "Reviewer",
    "Researcher",
    "Analyst",
    "Consultant",
    "Senior Dev",
    "Claude",
  ]);
});


// ---------------------------------------------------------------- what is blank, and what is not


test("the shipped preset leaves every member's agent, model and effort blank", () => {
  for (const member of REFERENCE_TEAM.team.members) {
    assert.equal(member.agent, "", `${member.name}'s agent`);
    assert.equal(member.model, undefined, `${member.name} ships no model`);
    assert.equal(member.effort, undefined, `${member.name} ships no effort`);
  }
});

test("a team a new user makes from the shipped preset names no bot and no lead name", () => {
  const copy = copyPreset(REFERENCE_TEAM);
  // A preset cannot name anyone's bot or call anyone's lead by a name, so it ships neither key
  // rather than a placeholder: the owner's own bot and their own words fill them in.
  assert.equal("bot" in copy.lead, false, "the copy names no bot");
  assert.equal("name" in copy.lead, false, "the copy names no lead");
  assert.equal("agent" in copy.lead, false, "and it holds no agent for the lead: Orca runs the bot on the agent in its own bot.json");
  // The offer in the picker is still named, because the label belongs to the preset and not to
  // the team the preset hands over.
  assert.equal(copy.preset?.name, "Reference team", "the preset keeps its own label in the picker");
  assert.equal(copy.team.name, REFERENCE_TEAM.team.team.name, "and the copy keeps the team name the preset carries");
});

test("a team made from the shipped preset is valid and savable with nothing chosen", () => {
  const copy = copyPreset(REFERENCE_TEAM);
  const result = validateTeam(copy);
  assert.deepEqual(gateIssues(result, "save"), [], "Save refuses a brand-new team by nothing");
  assert.deepEqual(
    result.issues.filter((issue) => issue.layer === "structure"),
    [],
    "a team made from the preset is structure-clean before its owner has chosen anything",
  );
});

test("only the writer and the named member of the shipped preset write, and one of them is the lead's default", () => {
  const writers = REFERENCE_TEAM.team.members.filter((member) => member.writes).map((member) => member.name);
  assert.deepEqual(writers, ["Engineer", "Senior Dev", "Claude"]);
  const namedOnly = REFERENCE_TEAM.team.members.filter((member) => member.selection === "named-only").map((member) => member.name);
  assert.deepEqual(namedOnly, ["Claude"], "brief 168: the last member runs only when the owner names it");
  const automatic = REFERENCE_TEAM.team.members.filter((member) => member.writes && member.enabled !== false && member.selection !== "named-only");
  assert.deepEqual(automatic.map((member) => member.name), ["Engineer", "Senior Dev"], "the lead has someone to choose by default");
});


// ---------------------------------------------------------------- the members that report what happened

/**
 * The three members whose job is to say what a change really did. Their `instructions`
 * travel at the top of the worker's `--spec` (brief Section 7 step 3), because
 * `worker-start` takes no system-prompt flag, so what these lines say is the only thing
 * that reaches a worker about how it reports.
 */
const REPORTING_MEMBERS = ["Engineer", "Verifier", "Reviewer"] as const;

/** The shipped instructions of one named member of one preset. */
function instructionsOf(preset: Preset, name: string): string | undefined {
  return preset.team.members.find((member) => member.name === name)?.instructions;
}

test("the Verifier, Reviewer and Engineer of the shipped preset carry standing instructions", () => {
  for (const preset of PRESETS) {
    for (const name of REPORTING_MEMBERS) {
      const text = instructionsOf(preset, name);
      assert.ok(
        typeof text === "string" && text.trim() !== "",
        `${preset.id}: ${name} ships nothing to put above the task`,
      );
      assert.equal(text, text?.trim(), `${preset.id}: ${name}'s instructions carry stray spacing`);
    }
    // Shipped text is paid for per byte inside the plugin's own 1 MiB budget, so the field
    // stays on the three roles that report a result rather than spreading over the roster.
    for (const member of preset.team.members) {
      if ((REPORTING_MEMBERS as readonly string[]).includes(member.name)) continue;
      assert.equal(member.instructions, undefined, `${preset.id}: ${member.name} carries instructions no role asked for`);
    }
  }
});


// ---------------------------------------------------------------- the lead prompt's shape

test("the shipped lead prompt keeps the shape Orca's bots keep for SOUL.md", () => {
  for (const preset of PRESETS) {
    const text = preset.team.lead.instructions;
    assert.ok(typeof text === "string" && text.trim() !== "", `${preset.id}: the lead ships no prompt to install as SOUL.md`);
    assert.equal(text, text?.trim(), `${preset.id}: the lead prompt carries stray spacing`);
    const lines = text!.split("\n");
    // A prompt that already reads in the shape the bot keeps gives the bot
    // nothing to rewrite: the purpose sentence stands alone above the section.
    const purpose = lines[0] ?? "";
    assert.ok(purpose !== "" && !purpose.startsWith("#"), `${preset.id}: the lead prompt does not open with a purpose sentence`);
    assert.ok(purpose.endsWith("."), `${preset.id}: the purpose line is not a sentence`);
    assert.equal(lines[1], "", `${preset.id}: no blank line separates the purpose from the section`);
    assert.equal(lines[2], "## How I work", `${preset.id}: the rules do not stand under "## How I work"`);
    const rules = lines.slice(3).filter((line) => line.trim() !== "");
    assert.ok(rules.length >= 2, `${preset.id}: the section lists no rules`);
    for (const rule of rules) {
      assert.ok(rule.startsWith("- "), `${preset.id}: a rule is not a bullet: ${rule.slice(0, 40)}`);
    }
    // The rules the lead must keep ride the bullets, so flattening them back
    // into a paragraph, or dropping the skills they point at, breaks this test.
    assert.ok(rules.some((rule) => rule.includes("agent-profiles-team-loop")), `${preset.id}: no bullet names the team-loop skill`);
    assert.ok(rules.some((rule) => rule.includes("agent-profiles-dispatch")), `${preset.id}: no bullet names the dispatch skill`);
    // The lead launches workers only through the host's orchestration
    // command, so no host CLI belongs in its own prompt.
    assert.doesNotMatch(text, /\borca\s+\w+/, `${preset.id}: the lead prompt tells the bot to run a bare orca command`);
  }
});


// ---------------------------------------------------------------- structure-clean and blank-aware

test("the shipped preset is structure-clean with no host facts, and every blank agent is reported as unchosen", () => {
  for (const preset of PRESETS) {
    const result = validateTeam(preset.team);
    // Data-driven rather than assumed: the member and fallback slots whose agent is blank are
    // the ones that are unchosen, and the rest are questions no host was asked. The lead is
    // neither: Orca runs the bot on the agent in its own bot.json, so the file is asked nothing.
    const blankAgent = (value: unknown) => typeof value !== "string" || value.trim() === "";
    const namesSomething = (value: unknown) => typeof value === "string" && value.trim() !== "";
    const blanks = [
      // A member whose slot names no agent, no model and no effort runs on the host's own
      // defaults, which is a choice the file makes rather than one it owes, so only a member
      // that names a model or an effort without an agent is reported as unchosen.
      ...preset.team.members
        .map((_member, index) => index)
        .filter((index) => {
          const member = preset.team.members[index];
          return member !== undefined && blankAgent(member.agent) && (namesSomething(member.model) || namesSomething(member.effort));
        })
        .map((index) => `members.${index}.agent`),
      ...(preset.team.fallbacks ?? []).map((_entry, index) => index).filter((index) => blankAgent(preset.team.fallbacks?.[index]?.agent)).map((index) => `fallbacks.${index}.agent`),
    ];
    const asked = [
      ...preset.team.members.map((_member, index) => index).filter((index) => !blankAgent(preset.team.members[index]?.agent)).map((index) => `members.${index}.agent`),
      ...(preset.team.fallbacks ?? []).map((_entry, index) => index).filter((index) => !blankAgent(preset.team.fallbacks?.[index]?.agent)).map((index) => `fallbacks.${index}.agent`),
    ];
    // Amendment 6 in one line: the shipped preset is meant to be opened and saved on a
    // host where nothing is chosen yet.
    assert.deepEqual(gateIssues(result, "save"), [], `${preset.id}: Save refuses the shipped preset by nothing`);
    assert.deepEqual(
      result.issues.filter((issue) => issue.layer === "structure").map((issue) => issue.path),
      [],
      `${preset.id} must ship structure-clean`,
    );
    assert.deepEqual(result.issues.filter((issue) => issue.layer === "host"), [], `${preset.id} makes no claim about a host it never asked`);
    // Amendment 55: an unchosen agent is the team's own text, not a question for this
    // machine, so it is `incomplete` and never `unverified`. A named agent with no host
    // facts stays a question, which is what the two lists separate.
    assert.deepEqual(result.unverified.map((entry) => entry.path), asked, `${preset.id}: only a named agent leaves a question here`);
    assert.deepEqual(
      result.issues.filter((issue) => issue.layer === "incomplete").map((issue) => issue.path),
      blanks,
      `${preset.id}: every blank agent is reported as unchosen, at its own path`,
    );
    for (const issue of result.issues.filter((issue) => issue.layer === "incomplete")) {
      assert.doesNotMatch(issue.message, /host|installed|listed/i, `${issue.path}: an unchosen agent must not read like a failed host check`);
    }
  }
});

test("a shipped preset installs against a host that answers with every member and the lead left blank", () => {
  // The members are still every one of them blank when this passes: a slot that names no agent,
  // no model and no effort is the file leaving the choice to the host, which the validator
  // refuses nowhere. The lead names no agent of its own and is checked for none, so no member
  // and no lead agent has to be filled in to get an installable team.
  const team = structuredClone(REFERENCE_TEAM.team);
  for (const member of team.members) assert.equal(member.agent, "", `${member.name} ships no agent`);
  const result = validateTeam(team, {
    installedAgents: ["pi", "antigravity", "claude"],
    modelListing: () => ({ state: "listed", models: [] }),
    effortsFor: () => "unknown",
  });
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.unverified, [], "nothing is left unchecked once the agents are chosen");
});


// ---------------------------------------------------------------- provenance

test("copying a preset records where the copy came from (brief 126-128)", () => {
  for (const preset of PRESETS) {
    const copy = copyPreset(preset);
    assert.deepEqual(copy.preset, { id: preset.id, name: preset.name });
    assert.deepEqual(names(copy), names(preset.team), "the copy starts as the preset");
    assert.equal(copy.team.name, preset.team.team.name, "the copy keeps the team's own name");
  }
});

test("changing a preset after a copy was taken leaves the copy alone", () => {
  const copy = copyPreset(REFERENCE_TEAM);
  const before = structuredClone(copy);
  const original = REFERENCE_TEAM.team.members[1];
  try {
    original.whenToUse = "Changed long after anyone copied this team out of it.";
    original.name = "Renamed Later";
    REFERENCE_TEAM.team.fallbacks?.push({ for: ["Engineer"], agent: "pi", when: "Added long after the copy too." });

    assert.deepEqual(copy.members[1], before.members[1], "the copy keeps the guidance it was copied with");
    assert.deepEqual(copy.fallbacks, before.fallbacks, "and never gains a fallback the preset grew later");
  } finally {
    // The preset is shared with every other test in this file.
    REFERENCE_TEAM.team.fallbacks?.pop();
    original.whenToUse = before.members[1].whenToUse;
    original.name = before.members[1].name;
  }
});

test("editing a copy does not reach back into the preset", () => {
  // Captured rather than hardcoded: teardown puts back whatever the shipped preset held
  // when the test started. Restoring a string copied from `presets.ts` leaves the shipped
  // singleton rewritten by the test whenever that file changes, and stays green only
  // because the literal happens to match today.
  const shipped = structuredClone(REFERENCE_TEAM.team);
  const copy = copyPreset(REFERENCE_TEAM);
  try {
    // The premise first. An earlier revision of this test edited `members[0].folders`, and
    // Architect has no folders at all, so the branch fell through to an assignment and the
    // comparison below matched `undefined` against `undefined`: a real deep-copy bug stayed
    // invisible. The members that actually carry arrays are Engineer at index 1, Senior Dev
    // at 7 and Claude at 8, and a copy test says what its fixture holds before it trusts it.
    assert.ok(
      Array.isArray(REFERENCE_TEAM.team.members[1].folders) && REFERENCE_TEAM.team.members[1].folders.length > 0,
      "the reference team's Engineer ships folders, which is what makes this a deep-copy test at all",
    );
    assert.ok(
      Array.isArray(REFERENCE_TEAM.team.fallbacks?.[0]?.for) && (REFERENCE_TEAM.team.fallbacks?.[0]?.for.length ?? 0) > 0,
      "the reference team ships a fallback with a `for` list, for the same reason",
    );

    copy.members[0].whenToUse = "A locally edited purpose that the shipped preset must never show.";
    copy.members[1].folders?.push("src/added-by-the-copy/");
    copy.members.push({ name: "Added", whenToUse: "A role the owner added to their own copy only.", agent: "pi", writes: false });
    copy.fallbacks?.[0]?.for.push("Someone else entirely");

    // The copy really did change, so the assertions below cannot pass by editing nothing.
    assert.ok(copy.members[1].folders?.includes("src/added-by-the-copy/"), "the copy's folders were edited");
    assert.equal(copy.fallbacks?.[0]?.for.includes("Someone else entirely"), true, "the copy's fallback was edited");

    assert.notEqual(REFERENCE_TEAM.team.members[0].whenToUse, copy.members[0].whenToUse);
    assert.equal(REFERENCE_TEAM.team.members.length, 9, "the shipped roster stays at nine");
    // The nested arrays are what a deep copy actually has to earn: a shallow one hands the
    // copy the preset's own array, so the edit above lands in the shipped team too. Both
    // halves are checked twice, once for identity and once for contents, because a shared
    // array shows up as one before it shows up as the other.
    assert.notEqual(copy.members[1].folders, REFERENCE_TEAM.team.members[1].folders, "a copied member's folders are a different array");
    assert.deepEqual(
      REFERENCE_TEAM.team.members[1].folders,
      shipped.members[1].folders,
      "the shipped member's folders never gained the copy's path",
    );
    assert.notEqual(copy.fallbacks?.[0]?.for, REFERENCE_TEAM.team.fallbacks?.[0]?.for, "a copied fallback's `for` list is a different array");
    assert.deepEqual(
      REFERENCE_TEAM.team.fallbacks?.[0].for,
      shipped.fallbacks?.[0].for,
      "the shipped fallback's `for` list never gained the copy's name",
    );
  } finally {
    REFERENCE_TEAM.team = shipped;
  }
});
