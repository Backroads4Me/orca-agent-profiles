// The badge vocabulary in `src/shared/badges.ts`: the words it holds, and the rule that decides
// whether a word belongs there. The panel and the viewer's frame both read this table, so the claim
// is tested against the rules it describes rather than against either screen that draws it. A label
// for a slot at a layer the validator cannot raise an entry at is a word waiting for a row to wear,
// and an entry with no label is a fact a row has to be sent to the list for.

import assert from "node:assert/strict";
import { test } from "node:test";

import { BADGE_LABEL, BADGE_SLOTS, BADGE_TONE, badgeFor, type BadgeLayer, type BadgeSlot, type BadgeTone } from "../src/shared/badges.ts";
import { validateTeam, type HostFacts, type Member, type TeamFile } from "../src/shared/schema.ts";

/** Long enough to clear the placeholder floor (D11) and not one of the placeholder words. */
const WHEN = "Handles the part of the work that fits its role and reports what it did.";

function member(name: string, extra: Partial<Member> = {}): Member {
  return { name, whenToUse: WHEN, agent: "pi", writes: false, ...extra };
}

/** A team the structure rules accept, with one writer so the "at least one writer" rule holds. */
function teamOf(names: readonly string[], extra: Partial<TeamFile> = {}): TeamFile {
  return {
    schemaVersion: 1,
    team: { name: "Test team" },
    lead: { name: "Lead", bot: "lead-bot", agent: "pi" },
    members: names.map((name, index) => member(name, index === 0 ? { writes: true } : {})),
    ...extra,
  };
}

/** A host that answers every rule, so a test can show what a checked team looks like. */
const ANSWERING_HOST: HostFacts = {
  installedAgents: ["pi"],
  modelListing: (agent) => (agent === "pi" ? { state: "listed", models: ["gpt-test"] } : { state: "unlistable" }),
  effortsFor: () => ["low", "high"],
};

/** A host that has never heard of the agent the file names. */
const MISSING_AGENT_HOST: HostFacts = {
  installedAgents: ["codex"],
  modelListing: () => ({ state: "unlistable" }),
  effortsFor: () => "unknown",
};

test("each slot at each layer earns the label the table rules", () => {
  // The four slots the viewer reports, at the four things a validator can have established. A slot
  // that could not be asked about must never be labelled as one that was found wanting.
  assert.deepEqual([...BADGE_SLOTS], ["agent", "whenToUse", "model", "effort"], "the four slots are the four the lead chooses on");
  // Spelled out rather than read back out of the table the view reads: a test that compares the
  // badges against the same table cannot notice the table being wrong.
  const EXPECTED: [BadgeSlot, BadgeLayer, BadgeTone, string][] = [
    ["agent", "structure", "problem", "agent unusable"],
    ["agent", "host", "warning", "agent not offered"],
    ["agent", "incomplete", "warning", "agent left blank"],
    ["agent", "unverified", "neutral", "agent not checked here"],
    ["whenToUse", "structure", "problem", "whenToUse empty"],
    ["model", "structure", "problem", "model unusable"],
    ["model", "host", "warning", "model not offered"],
    ["model", "unverified", "neutral", "model not checked here"],
    ["effort", "structure", "problem", "effort unusable"],
    ["effort", "host", "warning", "effort refused"],
    ["effort", "unverified", "neutral", "effort not checked here"],
  ];
  for (const [slot, layer, tone, label] of EXPECTED) {
    assert.deepEqual(
      badgeFor("members.0", [{ path: `members.0.${slot}`, layer }]),
      { tone, label },
      `${slot} at ${layer}`,
    );
  }

  // A slot at a layer the rules cannot raise it at has no word of its own. `model` and `effort` are
  // legitimately absent - the agent's own default runs - and `whenToUse` is nobody's host rule, so
  // a label for them there was a word for a finding nobody can make, which a row is free to wear.
  for (const [slot, layer] of [
    ["whenToUse", "host"],
    ["whenToUse", "incomplete"],
    ["whenToUse", "unverified"],
    ["model", "incomplete"],
    ["effort", "incomplete"],
  ] as [BadgeSlot, BadgeLayer][]) {
    assert.equal(BADGE_LABEL[slot][layer], undefined, `${slot} earns nothing at ${layer}, so it has no word there`);
    assert.deepEqual(
      badgeFor("members.0", [{ path: `members.0.${slot}`, layer }]),
      { tone: BADGE_TONE[layer], label: "read the list" },
      `and an entry raised there anyway sends the person to the list rather than wearing a word`,
    );
  }

  const quiet = badgeFor("members.0", [
    { path: "members.1.agent", layer: "structure" },
    { path: "members.0", layer: "structure" },
  ]);
  assert.deepEqual(quiet, { tone: "problem", label: "read the list" }, "an entry with no slot of its own still sends the person to the list");
  assert.equal(badgeFor("members.0", []), undefined, "and a member with nothing to report carries no badge");
});

test("the badge table's words belong to entries the rules can actually raise", () => {
  // The table used to carry `model missing`, `effort missing` and three `whenToUse` labels although
  // the rules raise an incomplete entry at `agent` alone and hold no host rule for `whenToUse` at
  // all. A word nothing on any disk can earn is a word waiting for a row to wear, so the set comes
  // from the validator's own answer: one file per pair, the pair is in the table only if that file
  // makes the rules raise it, and every pair the table names has such a file.
  const pair = (slot: BadgeSlot, layer: BadgeLayer): string => `members.0.${slot}/${layer}`;
  const cases: [BadgeSlot, BadgeLayer, TeamFile, HostFacts | undefined][] = [
    ["agent", "structure", { ...teamOf(["Engineer"]), members: [{ ...member("Engineer"), agent: 7 as unknown as string }] }, ANSWERING_HOST],
    ["agent", "host", teamOf(["Ghost"]), MISSING_AGENT_HOST],
    // A member that also names a model: the wholly unchosen member runs on the host's own
    // defaults and raises nothing, so the blank-with-a-choice-outstanding is the shape that
    // earns the incomplete entry.
    ["agent", "incomplete", { ...teamOf(["Engineer"]), members: [{ ...member("Engineer"), agent: "  ", model: "gpt-test" }] }, ANSWERING_HOST],
    ["agent", "unverified", teamOf(["Engineer"]), undefined],
    ["whenToUse", "structure", { ...teamOf(["Engineer"]), members: [{ ...member("Engineer"), whenToUse: "tbd" }] }, ANSWERING_HOST],
    ["model", "structure", { ...teamOf(["Engineer"]), members: [{ ...member("Engineer"), model: 7 as unknown as string }] }, ANSWERING_HOST],
    ["model", "host", { ...teamOf(["Engineer"]), members: [{ ...member("Engineer"), model: "no-such-model" }] }, ANSWERING_HOST],
    ["model", "unverified", { ...teamOf(["Engineer"]), members: [{ ...member("Engineer"), model: "gpt-test", effort: "low" }] }, undefined],
    ["effort", "structure", { ...teamOf(["Engineer"]), members: [{ ...member("Engineer"), effort: 7 as unknown as string }] }, ANSWERING_HOST],
    ["effort", "host", { ...teamOf(["Engineer"]), members: [{ ...member("Engineer"), model: "gpt-test", effort: "ultra" }] }, ANSWERING_HOST],
    ["effort", "unverified", { ...teamOf(["Engineer"]), members: [{ ...member("Engineer"), model: "gpt-test", effort: "low" }] }, undefined],
  ];

  const raised = new Set<string>();
  for (const [slot, layer, team, host] of cases) {
    const result = validateTeam(team, host);
    const paths = [...result.issues.map((issue) => `${issue.path}/${issue.layer}`), ...result.unverified.map((entry) => `${entry.path}/unverified`)];
    assert.ok(paths.includes(pair(slot, layer)), `${pair(slot, layer)} is what this case is for, and the rules raised ${JSON.stringify(paths)}`);
    for (const p of paths) if (p.startsWith("members.0.")) raised.add(p);
  }

  const labelled = new Set<string>();
  for (const slot of BADGE_SLOTS) {
    for (const [layer, label] of Object.entries(BADGE_LABEL[slot]) as [BadgeLayer, string][]) {
      assert.ok(label.startsWith(`${slot} `), `"${label}" is the ${slot} slot's badge and says so`);
      assert.ok(!/missing|no such|not installed|absent|not set|not chosen/i.test(label), `"${label}" at ${pair(slot, layer)} speaks of a slot's absence`);
      labelled.add(pair(slot, layer));
    }
  }
  assert.deepEqual(
    [...labelled].sort(),
    [...raised].sort(),
    "the table holds a word for exactly the entries the rules can raise at a member's slot",
  );
});

test("nothing to report is no badge, and the shared vocabulary has no word for a clean member", () => {
  // D67. A badge is a thing the rules raised, so the honest rendering of nothing having been raised
  // about a member is no badge at all: the name and the enable switch carry the row. A green `OK` on
  // an enabled member with nothing to report states a cleanliness no worker answer established, and
  // a green badge beside a member whose agent nobody chose is the mixed signal that started this
  // round. Nothing in the shared path can produce either one, because no entries is no badge and the
  // vocabulary holds no word and no colour for a member being fine.
  assert.equal(badgeFor("members.0", []), undefined, "a member with no entries wears no badge");
  assert.equal(
    badgeFor("members.0", [{ path: "members.1.agent", layer: "incomplete" }]),
    undefined,
    "another member's entry is not this member's badge, whichever way its switch sits",
  );
  assert.equal(
    badgeFor("members.0", [{ path: "lead.agent", layer: "structure" }]),
    undefined,
    "nor is the lead's entry, and an entry nobody raised for this row cannot be coloured at all",
  );

  const words = BADGE_SLOTS.flatMap((slot) => Object.values(BADGE_LABEL[slot]));
  assert.ok(words.length > 0, `the vocabulary has words worth checking: ${String(words.length)}`);
  for (const word of words) {
    assert.doesNotMatch(word, /^(?:ok|fine|clean|clean member|no problems|all good)$/i, `"${word}" is a badge for nothing having been raised`);
  }
  assert.deepEqual(
    [...new Set(Object.values(BADGE_TONE))].sort(),
    ["neutral", "problem", "warning"],
    "the shared vocabulary colours an entry the rules raised and knows no colour for a member being fine",
  );
});

