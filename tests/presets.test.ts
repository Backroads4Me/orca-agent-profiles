// The two teams that ship with the plugin, held to the member lists the specification
// gives them, to what a published plugin may and may not say, and to the one behaviour a
// preset has beyond data: a copy records where it came from and is then on its own.

import assert from "node:assert/strict";
import { test } from "node:test";

import { validateTeam, type TeamFile } from "../src/shared/schema.ts";
import { copyPreset, PRESETS, presetById, REFERENCE_TEAM, STARTER_TEAM } from "../src/shared/presets.ts";
import { chars, identityRules, readHostFacts } from "../dev/privacy-gate.ts";


function names(team: TeamFile): string[] {
  return team.members.map((member) => member.name);
}

/** Every string a shipped team carries, so a rule can be run over all of it. */
function prose(team: TeamFile): string {
  const found: string[] = [];
  const walk = (node: unknown, key = ""): void => {
    if (typeof node === "string") {
      if (key !== "agent") found.push(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, key);
      return;
    }
    if (node !== null && typeof node === "object") {
      for (const [name, value] of Object.entries(node)) walk(value, name);
    }
  };
  walk(team);
  return found.join("\n");
}

// ---------------------------------------------------------------- the two rosters

test("the first starter has exactly the five roles of brief 198-200", () => {
  assert.deepEqual(names(STARTER_TEAM.team), ["Architect", "Engineer", "Verifier", "Reviewer", "Researcher"]);
});

test("the second starter has exactly the nine roles of brief 159-168", () => {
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

test("the presets are offered in the order the panel lists them, and by id", () => {
  assert.deepEqual(
    PRESETS.map((preset) => preset.id),
    ["starter-five", "reference-nine"],
  );
  assert.equal(presetById("starter-five"), STARTER_TEAM);
  assert.equal(presetById("reference-nine"), REFERENCE_TEAM);
  assert.equal(presetById("no-such-team"), undefined);
});

// ---------------------------------------------------------------- what is blank, and what is not

test("the first starter leaves every agent, model and effort blank (brief 200)", () => {
  for (const member of STARTER_TEAM.team.members) {
    assert.equal(member.agent, "", `${member.name} ships no agent`);
    assert.equal(member.model, undefined, `${member.name} ships no model`);
    assert.equal(member.effort, undefined, `${member.name} ships no effort`);
  }
  assert.equal(STARTER_TEAM.team.lead.agent, "", "and the lead's agent is the owner's to choose");
});

test("the second starter fills agent ids and leaves models and efforts blank (amendment 19)", () => {
  const expected: Record<string, string> = {
    Architect: "pi",
    Engineer: "pi",
    Verifier: "pi",
    Reviewer: "antigravity",
    Researcher: "antigravity",
    Analyst: "antigravity",
    Consultant: "pi",
    "Senior Dev": "pi",
    Claude: "claude",
  };
  for (const member of REFERENCE_TEAM.team.members) {
    assert.equal(member.agent, expected[member.name], `${member.name}'s agent`);
    assert.equal(member.model, undefined, `${member.name} ships no model`);
    assert.equal(member.effort, undefined, `${member.name} ships no effort`);
  }
});

test("only the writer and the named member of the second starter write, and one of them is the lead's default", () => {
  const writers = REFERENCE_TEAM.team.members.filter((member) => member.writes).map((member) => member.name);
  assert.deepEqual(writers, ["Engineer", "Senior Dev", "Claude"]);
  const namedOnly = REFERENCE_TEAM.team.members.filter((member) => member.selection === "named-only").map((member) => member.name);
  assert.deepEqual(namedOnly, ["Claude"], "brief 168: the last member runs only when the owner names it");
  const automatic = REFERENCE_TEAM.team.members.filter((member) => member.writes && member.enabled !== false && member.selection !== "named-only");
  assert.deepEqual(automatic.map((member) => member.name), ["Engineer", "Senior Dev"], "the lead has someone to choose by default");
});

// ---------------------------------------------------------------- what the presets say

test("every member of the second starter says in words what model it is meant for (amendment 19)", () => {
  for (const member of REFERENCE_TEAM.team.members) {
    assert.match(member.whenToUse, /Intended for (a local model|a strong hosted model|a hosted coding model)\./, `${member.name} states its tier`);
  }
  const local = REFERENCE_TEAM.team.members.filter((member) => /a local model\./.test(member.whenToUse)).map((member) => member.name);
  assert.deepEqual(local, ["Architect", "Engineer", "Verifier"], "the three local roles say so, and no other does");
});

test("the second starter says a pi member with no model runs pi's default (amendment 19)", () => {
  const description = REFERENCE_TEAM.team.team.description ?? "";
  assert.match(description, /until one is chosen|until a model is chosen/i);
  assert.match(description, /runs pi's default model/);
  assert.match(description, /every member whose agent is pi/);
});

test("the first starter tells the owner why everything is blank", () => {
  assert.match(STARTER_TEAM.team.team.description ?? "", /blank on purpose/);
  assert.match(STARTER_TEAM.team.team.description ?? "", /choose an agent/i);
});

test("guidance is written about the owner and never names a bot or a person (amendment 21)", () => {
  // The repository-wide gate is what really enforces this; the assertions here are the
  // local ones that keep a reworded starter from quietly reintroducing a name.
  const facts = readHostFacts(new URL("..", import.meta.url).pathname);
  const rules = identityRules(facts).filter((rule) => rule.scope === "identity");
  for (const preset of PRESETS) {
    const text = `${preset.name}\n${prose(preset.team)}`;
    for (const rule of rules) {
      const pattern = new RegExp(rule.pattern.source, rule.pattern.flags.includes("g") ? rule.pattern.flags : `${rule.pattern.flags}g`);
      assert.ok(!pattern.test(text), `${preset.id}: guidance matched the identity rule "${rule.name}"`);
    }
  }
  assert.match(prose(REFERENCE_TEAM.team), /the owner/);
  assert.ok(!prose(REFERENCE_TEAM.team).includes(chars(114, 117, 115, 116, 121)), "no bot's name appears in a shipped team");
});

test("a shipped team's guidance never uses the second person", () => {
  for (const preset of PRESETS) {
    for (const member of preset.team.members) {
      assert.ok(!/\byou\b/i.test(member.whenToUse), `${member.name} addresses the reader directly`);
      assert.ok(member.notFor === undefined || !/\byou\b/i.test(member.notFor), `${member.name}'s notFor addresses the reader directly`);
    }
  }
});

// ---------------------------------------------------------------- both validate

test("both starters are structure-clean with no host facts, and every blank agent is unverified", () => {
  for (const preset of PRESETS) {
    const result = validateTeam(preset.team);
    assert.deepEqual(result.issues, [], `${preset.id} must ship structure-clean`);
    assert.deepEqual(
      result.unverified.map((entry) => entry.path),
      ["lead.agent", ...preset.team.members.map((_member, index) => `members.${index}.agent`), ...(preset.team.fallbacks ?? []).map((_entry, index) => `fallbacks.${index}.agent`)],
      `${preset.id}: the blanks are reported as unanswered, never as failures`,
    );
  }
});

test("filling the starter's blanks makes it installable against a host that answers", () => {
  const team = structuredClone(STARTER_TEAM.team);
  team.lead.agent = "pi";
  for (const member of team.members) member.agent = "pi";
  const result = validateTeam(team, {
    installedAgents: ["pi"],
    modelListing: () => ({ state: "listed", models: [] }),
    effortsFor: () => "unknown",
  });
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.unverified, [], "nothing is left unchecked once the agents are chosen");
});

test("a starter's lead is a placeholder the owner replaces, not anyone's bot", () => {
  for (const preset of PRESETS) {
    assert.equal(preset.team.lead.bot, "lead");
    assert.equal(preset.team.lead.name, "Lead");
    assert.equal(preset.team.lead.dispatchSkill, undefined, "the default is the plugin's, not a value a preset imposes");
  }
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
  const copy = copyPreset(STARTER_TEAM);
  const before = structuredClone(copy);
  const original = STARTER_TEAM.team.members[1];
  try {
    original.whenToUse = "Changed long after anyone copied this team out of it.";
    original.name = "Renamed Later";
    STARTER_TEAM.team.fallbacks = [{ for: ["Engineer"], agent: "pi", when: "Added long after the copy too." }];

    assert.deepEqual(copy.members[1], before.members[1], "the copy keeps the guidance it was copied with");
    assert.deepEqual(copy.fallbacks, undefined, "and never gains a fallback the preset grew later");
  } finally {
    // The preset is shared with every other test in this file.
    delete STARTER_TEAM.team.fallbacks;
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
    copy.members[0].whenToUse = "A locally edited purpose that the shipped preset must never show.";
    if (copy.members[0].folders) copy.members[0].folders.push("src/added-by-the-copy/");
    else copy.members[0].folders = ["src/added-by-the-copy/"];
    copy.members.push({ name: "Added", whenToUse: "A role the owner added to their own copy only.", agent: "pi", writes: false });
    if (copy.fallbacks?.[0]) copy.fallbacks[0].for.push("Someone else entirely");

    // The copy really did change, so the three assertions below cannot pass by editing nothing.
    assert.ok(copy.members[0].folders?.includes("src/added-by-the-copy/"), "the copy's folders were edited");
    assert.equal(copy.fallbacks?.[0]?.for.includes("Someone else entirely"), true, "the copy's fallback was edited");

    assert.notEqual(REFERENCE_TEAM.team.members[0].whenToUse, copy.members[0].whenToUse);
    assert.equal(REFERENCE_TEAM.team.members.length, 9, "the shipped roster stays at nine");
    // The nested structures are what a shallow copy actually breaks on: a shared array
    // would gain the copy's edit here, in the shipped preset, not in the copy.
    assert.deepEqual(
      REFERENCE_TEAM.team.members[0].folders,
      shipped.members[0].folders,
      "a copied member's folders are not the preset's array",
    );
    assert.deepEqual(
      REFERENCE_TEAM.team.fallbacks?.[0].for,
      shipped.fallbacks?.[0].for,
      "a copied fallback's `for` list is not the preset's array",
    );
  } finally {
    REFERENCE_TEAM.team = shipped;
  }
});
