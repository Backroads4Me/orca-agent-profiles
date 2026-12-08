// The two teams that ship with the plugin, held to the member lists the specification
// gives them, to what a published plugin may and may not say, and to the one behaviour a
// preset has beyond data: a copy records where it came from and is then on its own.

import assert from "node:assert/strict";
import { test } from "node:test";

import { gateIssues, validateTeam, type TeamFile } from "../src/shared/schema.ts";
import { copyPreset, PRESETS, presetById, REFERENCE_TEAM, STARTER_TEAM, type Preset } from "../src/shared/presets.ts";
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
      // `instructions` is guidance too, and the first member to carry one is the first
      // chance for it to be written as an instruction to a reader rather than about a worker.
      assert.ok(member.instructions === undefined || !/\byou\b/i.test(member.instructions), `${member.name}'s instructions address the reader directly`);
    }
  }
});

// ---------------------------------------------------------------- the members that report what happened

/**
 * The three members whose job is to say what a change really did. Their `instructions`
 * travel at the top of the worker's `--spec` (brief Section 7 step 3), because
 * `worker-start` takes no system-prompt flag, so what these lines say is the only thing
 * that reaches a worker about how it reports.
 */
const REPORTING_MEMBERS = ["Engineer", "Verifier", "Reviewer"] as const;

/** The shipped instructions of one named member of one starter. */
function instructionsOf(preset: Preset, name: string): string | undefined {
  return preset.team.members.find((member) => member.name === name)?.instructions;
}

test("the Verifier, Reviewer and Engineer of both starters carry standing instructions", () => {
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

test("each member's instructions back the claim its role makes", () => {
  for (const preset of PRESETS) {
    const verifier = instructionsOf(preset, "Verifier") ?? "";
    assert.match(verifier, /\bruns the commands it reports\b/i, `${preset.id}: a Verifier may report a command it never ran`);
    assert.match(verifier, /\breal output\b/i, `${preset.id}: a Verifier's result may be asserted rather than printed`);
    assert.match(verifier, /\bbaseline\b/i, `${preset.id}: a pass after the change may be reported with no result before it`);
    assert.match(verifier, /\bstopped running\b/i, `${preset.id}: a test that no longer executes may pass unnoticed`);

    const reviewer = instructionsOf(preset, "Reviewer") ?? "";
    assert.match(reviewer, /\bonly the change it was given\b/i, `${preset.id}: a Reviewer may widen past the diff it was handed`);
    assert.match(reviewer, /\bre-ran\b/i, `${preset.id}: a Reviewer may report what it expects to pass rather than what did`);

    const engineer = instructionsOf(preset, "Engineer") ?? "";
    assert.match(engineer, /\bonly the files the brief lists\b/i, `${preset.id}: an Engineer may change files nobody asked it to`);
    assert.match(engineer, /\bdoes not describe a result it did not observe\b/i, `${preset.id}: an Engineer may report an unmeasured result`);

    // The stance these lines exist to carry: a report is a claim until a command's output
    // backs it, so no shipped instruction may itself vouch for an unmeasured outcome.
    for (const [name, text] of [["Verifier", verifier], ["Reviewer", reviewer], ["Engineer", engineer]] as const) {
      assert.doesNotMatch(text, /\bshould work\b/i, `${preset.id}: ${name}'s instructions settle for "should work"`);
    }
  }
});

test("instructions stay agent-agnostic: they name no runtime, model or folder", () => {
  for (const preset of PRESETS) {
    for (const name of REPORTING_MEMBERS) {
      const text = instructionsOf(preset, name) ?? "";
      assert.doesNotMatch(text, /\bpi\b|\bclaude\b|\bantigravity\b|\bgemini\b|\bcodex\b/i, `${preset.id}: ${name}'s instructions name a runtime`);
      assert.doesNotMatch(text, /\bmodel\b/i, `${preset.id}: ${name}'s instructions speak of a model, which the lead chooses and the member never sees`);
      assert.doesNotMatch(text, /~[/\\]|\/home[/\\]|\/Users[/\\]|C:[\\]{1,2}Users/, `${preset.id}: ${name}'s instructions name a folder on some machine`);
    }
  }
});

// ---------------------------------------------------------------- both validate

test("both starters are structure-clean with no host facts, and every blank agent is reported as unchosen", () => {
  for (const preset of PRESETS) {
    const result = validateTeam(preset.team);
    // Data-driven rather than assumed: the slots whose agent is blank are the ones that are
    // unchosen, and the rest are questions no host was asked.
    const blankAgent = (value: unknown) => typeof value !== "string" || value.trim() === "";
    const blanks = [
      ...(blankAgent(preset.team.lead.agent) ? ["lead.agent"] : []),
      ...preset.team.members.map((_member, index) => index).filter((index) => blankAgent(preset.team.members[index]?.agent)).map((index) => `members.${index}.agent`),
      ...(preset.team.fallbacks ?? []).map((_entry, index) => index).filter((index) => blankAgent(preset.team.fallbacks?.[index]?.agent)).map((index) => `fallbacks.${index}.agent`),
    ];
    const asked = [
      ...(!blankAgent(preset.team.lead.agent) ? ["lead.agent"] : []),
      ...preset.team.members.map((_member, index) => index).filter((index) => !blankAgent(preset.team.members[index]?.agent)).map((index) => `members.${index}.agent`),
      ...(preset.team.fallbacks ?? []).map((_entry, index) => index).filter((index) => !blankAgent(preset.team.fallbacks?.[index]?.agent)).map((index) => `fallbacks.${index}.agent`),
    ];
    // Amendment 6 in one line: a starter is meant to be opened and saved on a host where
    // nothing is chosen yet.
    assert.deepEqual(gateIssues(result, "save"), [], `${preset.id}: Save refuses a shipped starter by nothing`);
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
