// The schema's own tests: every rule in brief 330-345 asserted at the exact dotted path
// it must report, the two layers separated, and the three gates shown refusing what each
// one is supposed to refuse.
//
// Each rule gets both halves: the broken team that must report it, and the base team that
// must not. A rule only the first half exercises is a rule that can pass by never firing.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

import {
  CURRENT_SCHEMA_VERSION,
  gateBlocked,
  gateIssues,
  leadSchema,
  memberSchema,
  structureRules,
  teamFileSchema,
  validateTeam,
  whenToUseProblem,
  type HostFacts,
  type ModelListing,
  type TeamFile,
  type ValidationIssue,
  type ValidationResult,
} from "../src/shared/schema.ts";
import { importSpecifiers } from "./import-graph.ts";

/** A member the lead can choose, long enough to say something with. */
const GOOD_WHEN = "Reads the repository before proposing a design, and cites the files it looked at.";

type Loose = Record<string, unknown>;
type Member = TeamFile["members"][number];

function architect(): Member {
  return { name: "Architect", whenToUse: GOOD_WHEN, agent: "pi", writes: false };
}

function engineer(): Member {
  return {
    name: "Engineer",
    whenToUse: "Writes the change in an isolated worktree and reports what it touched.",
    agent: "pi",
    model: "local-model",
    effort: "high",
    writes: true,
    folders: ["src/"],
  };
}

function researcher(): Member {
  return {
    name: "Researcher",
    whenToUse: "Reads documentation and the web across many pages and reports the sources.",
    agent: "antigravity",
    model: "hosted-model",
    writes: false,
  };
}

/** A team that passes every rule, rebuilt on each call so a test may break a copy. */
function base(): TeamFile {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    team: { name: "Local first team", description: "A team for a host with one local runtime." },
    lead: { name: "Lead", bot: "lead-bot", agent: "pi", instructions: "Plan the work, then dispatch it." },
    members: [architect(), engineer(), researcher()],
    fallbacks: [{ for: ["Researcher"], agent: "pi", model: "local-model", effort: "low", when: "The hosted runtime is unreachable." }],
  };
}

/** The same team as the loose object the rules have to cope with, for the break-this tests. */
function raw(team: TeamFile): Loose {
  return team as unknown as Loose;
}

function rawMember(team: TeamFile, index: number): Loose {
  return (raw(team).members as Loose[])[index] as Loose;
}

function rawLead(team: TeamFile): Loose {
  return raw(team).lead as Loose;
}


/** Replace one member, keeping the rest of the team as it was. */
function withMember(team: TeamFile, index: number, member: Member): TeamFile {
  const members = team.members.slice();
  members[index] = member;
  return { ...team, members };
}

function paths(result: ValidationResult): string[] {
  return result.issues.map((issue) => issue.path);
}

/** The one issue reported at `path`, failing when that path reports nothing or reports twice. */
function issueAt(result: ValidationResult, path: string): ValidationIssue {
  const found = result.issues.filter((issue) => issue.path === path);
  assert.equal(found.length, 1, `expected exactly one issue at ${path}, got ${JSON.stringify(paths(result))}`);
  return found[0] as ValidationIssue;
}

function assertClean(result: ValidationResult, note = "the base team must report no issues"): void {
  assert.deepEqual(result.issues, [], note);
}

function unverifiedPaths(result: ValidationResult): string[] {
  return result.unverified.map((entry) => entry.path);
}

/** A host that answers every question, agent by agent. */
function host(
  overrides: { listings?: Record<string, ModelListing>; installed?: string[] } = {},
): HostFacts {
  const listings: Record<string, ModelListing> = {
    pi: { state: "listed", models: ["local-model", "other-model"] },
    antigravity: { state: "listed", models: ["hosted-model"] },
    claude: { state: "unlistable" },
    silent: { state: "failed", reason: "agy models exited 1" },
    ...overrides.listings,
  };
  const installed = overrides.installed ?? ["pi", "antigravity", "claude", "silent"];
  return {
    installedAgents: installed,
    modelListing: (agent) => listings[agent] ?? { state: "failed", reason: `agent "${agent}" is not installed` },
    effortsFor: (agent, model) => {
      if (agent === "pi" && model === "local-model") return ["low", "high"];
      if (agent === "antigravity") return "unknown";
      return ["low", "high"];
    },
  };
}

// ---------------------------------------------------------------- the base team

test("a well-formed team reports no issues and no unverified entries once the host answers", () => {
  assertClean(validateTeam(base(), host()));
  assert.deepEqual(validateTeam(base(), host()).unverified, []);
});

test("the same team is structure-clean with no host facts, and every host rule turns unverified", () => {
  const result = validateTeam(base());
  assert.deepEqual(result.issues, [], "absent host facts must never become issues (amendment 1)");
  assert.deepEqual(
    unverifiedPaths(result),
    ["members.0.agent", "members.1.agent", "members.1.model", "members.1.effort", "members.2.agent", "members.2.model", "fallbacks.0.agent", "fallbacks.0.model", "fallbacks.0.effort"],
    "every agent, model and effort the host could not answer is listed where it sits; the lead's agent is asked nowhere, so it leaves no question",
  );
  for (const entry of result.unverified) assert.match(entry.message, /^could not check on this host: /);
});

// ---------------------------------------------------------------- structure rules

test("member names are unique ignoring case, reported on the later member", () => {
  const team = withMember(base(), 2, { ...researcher(), name: "engineer" });
  assert.match(issueAt(validateTeam(team, host()), "members.2.name").message, /unique ignoring case/);
});

test("a member may not share the lead's name", () => {
  const team = base();
  team.lead.name = "Architect";
  assert.match(issueAt(validateTeam(team, host()), "members.0.name").message, /lead's name/);
});

test("an empty whenToUse is refused at the member's own path", () => {
  for (const value of ["", "   "]) {
    const team = withMember(base(), 1, { ...engineer(), whenToUse: value });
    assert.match(issueAt(validateTeam(team, host()), "members.1.whenToUse").message, /whenToUse is empty/);
  }
});

test("a placeholder whenToUse is refused from the fixed word set (D11)", () => {
  for (const value of ["tbd", "TBD", "todo", "n/a", "none", "fixme", "xxx", "?", " <what it is for> ", "{fill in}"]) {
    const team = withMember(base(), 0, { ...architect(), whenToUse: value });
    const result = validateTeam(team, host());
    assert.equal(paths(result).filter((path) => path === "members.0.whenToUse").length, 1, `${value}: ${JSON.stringify(paths(result))}`);
    assert.match(issueAt(result, "members.0.whenToUse").message, /placeholder|template/);
  }
});

test("a whenToUse under twelve characters is refused, and twelve characters is enough (D11)", () => {
  const team = withMember(base(), 0, { ...architect(), whenToUse: "help out" });
  assert.match(issueAt(validateTeam(team, host()), "members.0.whenToUse").message, /under 12 characters/);

  assert.equal(whenToUseProblem("twelve chars"), undefined, "the floor is inclusive");
  assertClean(validateTeam(withMember(base(), 0, { ...architect(), whenToUse: "twelve chars" }), host()));
});

test("folders on a member that writes nothing are refused at members.i.folders", () => {
  const team = withMember(base(), 0, { ...architect(), folders: ["docs/"] });
  assert.match(issueAt(validateTeam(team, host()), "members.0.folders").message, /writes: true/);
});

test("an empty folders list is not a contradiction of writes: false", () => {
  assertClean(validateTeam(withMember(base(), 0, { ...architect(), folders: [] }), host()));
});

test("a folder that leaves the repository is refused at members.i.folders.j", () => {
  for (const entry of ["/etc/passwd", "../secrets", "~/notes", "docs/../../etc", "D:\\Windows\\system32", ""]) {
    const team = withMember(base(), 1, { ...engineer(), folders: ["src/", entry] });
    assert.match(issueAt(validateTeam(team, host()), "members.1.folders.1").message, /path inside the repository/);
  }
});

test("a folder written with a trailing separator is still relative", () => {
  assertClean(validateTeam(withMember(base(), 1, { ...engineer(), folders: ["src/", "docs/", "a/b"] }), host()));
});

test("an effort without a model is refused at members.i.effort", () => {
  const noModel = engineer();
  delete (noModel as { model?: string }).model;
  assert.match(issueAt(validateTeam(withMember(base(), 1, noModel), host()), "members.1.effort").message, /together with a model/);
});

test("an effort without a model is refused in a member fallback and in a team fallback", () => {
  const team = withMember(base(), 1, { ...engineer(), fallback: { agent: "pi", effort: "low", when: "Busy." } });
  team.fallbacks = [{ for: ["Engineer"], agent: "pi", effort: "low", when: "Busy." }];
  const result = validateTeam(team, host());
  assert.match(issueAt(result, "members.1.fallback.effort").message, /together with a model/);
  assert.match(issueAt(result, "fallbacks.0.effort").message, /together with a model/);
});

test("a lead model or effort is refused, because Orca's bot settings choose both", () => {
  for (const key of ["model", "effort"] as const) {
    const team = base();
    rawLead(team)[key] = "anything";
    const result = validateTeam(team, host());
    const issue = issueAt(result, `lead.${key}`);
    assert.equal(issue.layer, "structure");
    assert.match(issue.message, new RegExp(`the lead bot's ${key} is set in Orca's bot settings`));
    assert.ok(gateIssues(result, "save").length > 0, `Save refuses a lead ${key}`);
  }
});

test("a lead with neither a model nor an effort is clean", () => {
  assertClean(validateTeam(base(), host()), "the lead's model and effort live in Orca");
});

test("a pinned member may hold no fallback of its own", () => {
  const team = base();
  team.members[1] = { ...team.members[1]!, pinned: true, fallback: { agent: "pi", when: "never" } };
  assert.match(issueAt(validateTeam(team, host()), "members.1.fallback").message, /pinned/);
});

test("a team-level fallback may not name a pinned member", () => {
  const team = base();
  team.members[2] = { ...team.members[2]!, pinned: true };
  assert.match(issueAt(validateTeam(team, host()), "fallbacks.0.for.0").message, /pinned/);
});

test("a pinned member with no fallback is clean", () => {
  const team = base();
  team.members[1] = { ...team.members[1]!, pinned: true };
  assertClean(validateTeam(team, host()), "pinning a member that nothing falls back from is allowed");
});

test("an unknown schemaVersion above this build reports that a newer plugin wrote the file", () => {
  const team = { ...base(), schemaVersion: CURRENT_SCHEMA_VERSION + 1 };
  assert.match(issueAt(validateTeam(team, host()), "schemaVersion").message, /written by a newer plugin/);
});

test("a schemaVersion below every known version reports that too, and a non-number is refused", () => {
  const old = validateTeam({ ...base(), schemaVersion: 0 }, host());
  assert.ok(paths(old).includes("schemaVersion"), JSON.stringify(paths(old)));

  const newer = validateTeam({ ...base(), schemaVersion: 99 }, host());
  assert.match(issueAt(newer, "schemaVersion").message, /newer plugin/);

  const textVersion = validateTeam({ ...base(), schemaVersion: "1" }, host());
  assert.ok(paths(textVersion).includes("schemaVersion"), JSON.stringify(paths(textVersion)));
});

test("a fallback that names no member is refused at fallbacks.i.for.j", () => {
  const team = base();
  team.fallbacks = [{ for: ["Researcher", "Analyst"], agent: "pi", when: "Busy." }];
  assert.match(issueAt(validateTeam(team, host()), "fallbacks.0.for.1").message, /names no member/);
});

test("a fallback naming a member by another spelling of its name is accepted", () => {
  const team = base();
  team.fallbacks = [{ for: [" researcher "], agent: "pi", when: "Busy." }];
  assertClean(validateTeam(team, host()));
});

test("a lead carrying whenToUse is refused at lead.whenToUse", () => {
  const team = base();
  rawLead(team).whenToUse = "when the owner asks";
  assert.match(issueAt(validateTeam(team, host()), "lead.whenToUse").message, /never chosen by itself/);
});

test("a team with no enabled auto member that writes is refused at members", () => {
  const team = base();
  team.members = [architect()];
  assert.match(issueAt(validateTeam(team, host()), "members").message, /writes: true/);
});

test("a writer that is disabled or named-only leaves the team with no one to dispatch to", () => {
  const hidden = withMember(base(), 1, { ...engineer(), enabled: false });
  assert.ok(paths(validateTeam(hidden, host())).includes("members"), "a hidden writer is not available to the lead");

  const namedOnly = withMember(base(), 1, { ...engineer(), selection: "named-only" });
  assert.ok(paths(validateTeam(namedOnly, host())).includes("members"), "a named-only writer is not available to the lead");

  const secondWriter = withMember(base(), 2, { ...researcher(), writes: true });
  assertClean(validateTeam(secondWriter, host()));
});

test("lead.bot must be the bot's Orca id, as orca-ide bot list reports it", () => {
  for (const bot of ["Lead Bot", "lead/bot", "../elsewhere", "-lead", "réf", "", "a".repeat(65)]) {
    const team = base();
    team.lead.bot = bot;
    assert.match(issueAt(validateTeam(team, host()), "lead.bot").message, /Orca id/, `rejected: ${JSON.stringify(bot)}`);
  }
  for (const bot of ["lead", "lead2", "a", "0", "lead-bot-9", "6f9d2a34-1c7b-4a1e-9b52-0d4c8e7a3f11"]) {
    const team = base();
    team.lead.bot = bot;
    assertClean(validateTeam(team, host()), `accepted: ${bot}`);
  }
});

test("a lead that names neither a bot nor a name is valid, which is how a shipped preset arrives", () => {
  const team = base();
  delete rawLead(team).name;
  delete rawLead(team).bot;
  const result = validateTeam(team, host());
  assertClean(result, "a lead with nothing chosen is a team a new user can save");
  assert.deepEqual(gateIssues(result, "save"), [], "Save refuses it by nothing");
  assert.equal("name" in (result.data?.lead ?? {}), false, "the absent name stays absent through the parse");
  assert.equal("bot" in (result.data?.lead ?? {}), false, "and so does the absent bot");
});

test("a lead that carries a name and a bot keeps both", () => {
  // The keys became optional so a preset can ship neither; a file that already carried them is
  // read the same way it always was, because a plugin update must not quietly drop what a
  // team file says about its own lead.
  const team = base();
  const result = validateTeam(team, host());
  assertClean(result, "an older file that names its lead still validates");
  assert.equal(result.data?.lead.name, "Lead", "the name the file carries is the name it keeps");
  assert.equal(result.data?.lead.bot, "lead-bot", "and so is the bot");
});

test("a team name with nothing to slug is refused at team.name (amendment 7)", () => {
  const team = base();
  team.team.name = "!!!";
  assert.match(issueAt(validateTeam(team, host()), "team.name").message, /file name/);
});

test("an empty agent is structurally valid so the shipped preset can ship one (amendments 5 and 55)", () => {
  // Engineer and Researcher carry models and an effort, so their missing agent still names
  // a choice somebody owes: one line each, at the agent. Architect names no agent, no model
  // and no effort, so the host's defaults run that member and it reports nothing at all.
  // A blank lead agent reports nothing either: Orca runs the bot on its own agent.
  const team = withMember(withMember(withMember(base(), 0, { ...architect(), agent: "" }), 1, { ...engineer(), agent: "" }), 2, {
    ...researcher(),
    agent: "",
  });
  team.lead.agent = "";
  const result = validateTeam(team, host());
  assert.deepEqual(result.issues.filter((issue) => issue.layer === "structure"), [], "an empty agent is not a structure issue");
  assert.deepEqual(result.issues.filter((issue) => issue.layer === "host"), [], "and it says nothing about this host either");
  assert.deepEqual(unverifiedPaths(result), [], "an unchosen agent is not a host question this machine failed to answer (amendment 55)");
  assert.deepEqual(
    result.issues.filter((issue) => issue.layer === "incomplete").map((issue) => issue.path),
    ["members.1.agent", "members.2.agent"],
    "one entry per refused slot, at the slot's own agent path; the wholly unchosen member and the lead report nothing",
  );
  for (const issue of result.issues.filter((issue) => issue.layer === "incomplete")) {
    assert.doesNotMatch(issue.message, /host|installed|listed|could not check/i, `${issue.path}: the message must not claim a host check failed`);
  }
  assert.equal(gateBlocked(result, "save"), false, "a team with nothing chosen yet stays editable (amendment 6)");
  assert.equal(gateBlocked(result, "install"), true, "and the destructive paths refuse it (amendment 5)");
});

// ---------------------------------------------------------------- strict objects

test("every object refuses an unrecognized key, addressed at the key", () => {
  const cases: { label: string; patch: (team: Loose) => void; path: string }[] = [
    { label: "team file", patch: (t) => { t.stray = 1; }, path: "stray" },
    { label: "team info", patch: (t) => { (t.team as Loose).stray = 1; }, path: "team.stray" },
    { label: "lead", patch: (t) => { (t.lead as Loose).stray = 1; }, path: "lead.stray" },
    { label: "lead defaults", patch: (t) => { (t.lead as Loose).defaults = { projectMode: "pr-only", stray: 1 }; }, path: "lead.defaults.stray" },
    { label: "member", patch: (t) => { ((t.members as Loose[])[0] as Loose).stray = 1; }, path: "members.0.stray" },
    { label: "preset", patch: (t) => { t.preset = { id: "x", name: "X", stray: 1 }; }, path: "preset.stray" },
    { label: "member fallback", patch: (t) => { (t.members as Loose[])[1].fallback = { agent: "pi", when: "Busy.", stray: 1 }; }, path: "members.1.fallback.stray" },
    { label: "team fallback", patch: (t) => { (t.fallbacks as Loose[])[0].stray = 1; }, path: "fallbacks.0.stray" },
  ];
  for (const each of cases) {
    const team = base();
    each.patch(raw(team));
    assert.match(issueAt(validateTeam(team, host()), each.path).message, /unrecognized key/, each.label);
  }
});

test("a required field that is missing is reported at its own path, and the lead's agent is not required", () => {
  const team = base();
  delete rawMember(team, 0).whenToUse;
  delete rawMember(team, 0).writes;
  delete rawLead(team).agent;
  const reported = paths(validateTeam(team, host()));
  for (const path of ["members.0.whenToUse", "members.0.writes"]) {
    assert.ok(reported.includes(path), `${path} missing from ${JSON.stringify(reported)}`);
  }
  assert.ok(!reported.includes("lead.agent"), "the lead's agent is optional: Orca runs the bot on the agent in its own bot.json");
});

test("an empty members array is refused, and a member must be an object", () => {
  assert.ok(paths(validateTeam({ ...base(), members: [] }, host())).includes("members"), "a team needs a member");
  const reported = paths(validateTeam({ ...base(), members: [architect(), "not a member"] }, host()));
  assert.ok(reported.includes("members.1"), JSON.stringify(reported));
});

test("structureRules stays quiet instead of throwing when the value is not shaped like a team", () => {
  for (const value of [undefined, null, 7, "team", [], {}, { members: "nope" }, { members: [null, 3] }, { lead: "x", team: 5, fallbacks: {} }]) {
    assert.doesNotThrow(() => structureRules(value), `structureRules must guard against ${JSON.stringify(value)}`);
    assert.ok(validateTeam(value, host()).issues.length > 0, `${JSON.stringify(value)} must not validate`);
  }
});

// ---------------------------------------------------------------- amendment 9

test("an unrecognized key and a rule violation in one member are both reported", () => {
  const team = base();
  const member = rawMember(team, 0);
  member.folders = ["docs/"];
  member.stray = 1;
  const reported = paths(validateTeam(team, host()));
  assert.ok(reported.includes("members.0.stray"), JSON.stringify(reported));
  assert.ok(reported.includes("members.0.folders"), JSON.stringify(reported));

  // The exported schema is the other half of that contract: a caller holding a parsed team
  // reads `teamFileSchema`, not `validateTeam`. It sees zod's own list, where an
  // unrecognized key arrives on the object that holds it with the key named in `keys`,
  // and the rule violation still arrives at its own dotted path: neither hides the other.
  const refused = teamFileSchema.safeParse(team);
  if (refused.success) assert.fail("an unrecognized key with a rule violation must not parse");
  const issues = refused.success ? [] : refused.error.issues;
  const stray = issues.find((issue) => issue.code === "unrecognized_keys");
  assert.ok(stray !== undefined && (stray.keys ?? []).includes("stray"), `the exported schema has to name the key: ${JSON.stringify(issues.map((issue) => issue.path.join(".")))}`);
  assert.ok(
    issues.map((issue) => issue.path.join(".")).includes("members.0.folders"),
    "the exported schema carries the rules too, so D31 holds for a caller holding a parsed team",
  );
});

test("zod 4 skips a member's rules once one of its fields failed, and validateTeam does not (amendment 9)", () => {
  const team = base();
  const member = rawMember(team, 0);
  member.folders = ["docs/"]; // a rule violation, owned by structureRules
  member.selection = "sometimes"; // a field that fails to parse

  const refused = teamFileSchema.safeParse(team);
  if (refused.success) assert.fail("the team must not parse");
  const fromSchema = refused.success ? [] : refused.error.issues.map((issue) => issue.path.join("."));
  assert.ok(fromSchema.includes("members.0.selection"), JSON.stringify(fromSchema));
  // What zod 4.6.7 actually does, pinned here rather than in a comment: once a field of an
  // object fails, that object's whole superRefine is skipped, so the rule violation is absent.
  assert.ok(!fromSchema.includes("members.0.folders"), `zod changed behaviour: the refinement reported after all: ${JSON.stringify(fromSchema)}`);

  // The validator runs the rules itself, so what a caller sees never depends on that.
  const reported = paths(validateTeam(team, host()));
  assert.ok(reported.includes("members.0.selection"), JSON.stringify(reported));
  assert.ok(reported.includes("members.0.folders"), JSON.stringify(reported));
});

// ---------------------------------------------------------------- host rules

test("an agent the host does not have is a host issue, at every place an agent sits (amendment 4)", () => {
  const team = withMember(base(), 0, { ...architect(), agent: "ghost" });
  team.lead.agent = "ghost";
  team.members[1] = { ...engineer(), fallback: { agent: "ghost", when: "Busy." } };
  team.fallbacks = [{ for: ["Engineer"], agent: "ghost", when: "Busy." }];
  const result = validateTeam(team, host());
  for (const path of ["members.0.agent", "members.1.fallback.agent", "fallbacks.0.agent"]) {
    const reported = issueAt(result, path);
    assert.equal(reported.layer, "host", path);
    assert.match(reported.message, /not installed on this host/, path);
  }
  // The lead is not a place an agent sits: Orca runs the bot on the agent in its own
  // `bot.json`, so a lead naming an agent the host never heard of raises nothing.
  assert.ok(!paths(result).some((path) => path.startsWith("lead.")), `the lead is checked nowhere: ${JSON.stringify(paths(result))}`);
});

test("a model the agent does not list is refused, and a model from an unlistable agent never is (amendment 3)", () => {
  const wrong = issueAt(validateTeam(withMember(base(), 1, { ...engineer(), model: "not-a-model" }), host()), "members.1.model");
  assert.equal(wrong.layer, "host");
  assert.match(wrong.message, /not listed for agent "pi"/);

  // Amendment 3 is the state that must be neither a refusal nor a question: an entry in
  // `unverified` here would block Install for every claude member on every
  // host, which is the opposite of what the brief asks for.
  const unlistable = validateTeam(withMember(base(), 2, { ...researcher(), agent: "claude", model: "anything-at-all", effort: "high" }), host());
  assert.deepEqual(unlistable.issues, [], "a claude model is never refused for being unlisted");
  assert.deepEqual(unlistable.unverified, [], `an unlistable agent answers the question, so nothing is left unverified: ${JSON.stringify(unverifiedPaths(unlistable))}`);
  assert.equal(gateBlocked(unlistable, "install"), false, "an unlistable agent's member must still install");
  assert.equal(gateBlocked(unlistable, "install"), false, "and still install");
});

test("an agent that cannot list models turns its model unverified with the reason, never a refusal", () => {
  const result = validateTeam(withMember(base(), 2, { ...researcher(), agent: "silent" }), host());
  assert.deepEqual(result.issues, [], "a failed listing is not a refusal");
  const entry = result.unverified.find((each) => each.path === "members.2.model");
  assert.ok(entry, `expected members.2.model unverified, got ${JSON.stringify(result.unverified)}`);
  assert.equal(entry.rule, "model");
  assert.equal(entry.message, "could not check on this host: agy models exited 1");

  // The failed branch must not stop at the model: a member carrying a model AND an
  // effort against a failed listing and `effortsFor` answering "unknown" keeps both
  // questions open (ruling 55). An early return after the model entry would pass
  // every other test in this file.
  const dead: HostFacts = {
    installedAgents: ["pi", "antigravity", "claude", "silent"],
    modelListing: () => ({ state: "failed", reason: "agy models exited 1" }),
    effortsFor: () => "unknown",
  };
  const both = validateTeam(
    withMember(base(), 2, { ...researcher(), agent: "silent", model: "hosted-model", effort: "turbo" }),
    dead,
  );
  assert.deepEqual(both.issues, [], "a failed listing and an unknown effort set refuse nothing outright");
  const modelEntry = both.unverified.find((each) => each.path === "members.2.model");
  assert.ok(modelEntry, `the model stays unverified: ${JSON.stringify(both.unverified)}`);
  assert.equal(modelEntry.rule, "model");
  assert.equal(modelEntry.reason, "agy models exited 1");
  const effortEntry = both.unverified.find((each) => each.path === "members.2.effort");
  assert.ok(effortEntry, `the effort stays unverified too, not folded into the model entry: ${JSON.stringify(both.unverified)}`);
  assert.equal(effortEntry.rule, "effort");
  assert.match(effortEntry.reason, /nothing says which efforts agent "silent" accepts with model "hosted-model"/);
  assert.equal(gateBlocked(both, "install"), true, "unverified entries block the install gate");
});

test("an effort outside the efforts the model accepts is refused, and an unknown set is unverified", () => {
  const wrong = issueAt(validateTeam(withMember(base(), 1, { ...engineer(), effort: "maximal" }), host()), "members.1.effort");
  assert.equal(wrong.layer, "host");
  assert.match(wrong.message, /accepts low, high/);

  const unknownSet = validateTeam(withMember(base(), 2, { ...researcher(), effort: "high" }), host());
  assert.deepEqual(unknownSet.issues, [], "antigravity says nothing about efforts, so nothing is refused");
  const entry = unknownSet.unverified.find((each) => each.path === "members.2.effort");
  assert.ok(entry, JSON.stringify(unknownSet.unverified));
  assert.equal(entry.rule, "effort");
});

test("an agent the host does not have is refused once, and its model and effort say nothing (amendments 4 and 55)", () => {
  // Engineer carries a model and an effort, so this is the case that used to render three
  // lines for one uninstalled agent.
  const result = validateTeam(withMember(base(), 1, { ...engineer(), agent: "ghost" }), host());
  assert.equal(issueAt(result, "members.1.agent").layer, "host");
  assert.match(issueAt(result, "members.1.agent").message, /ghost" is not installed/);
  assert.deepEqual(unverifiedPaths(result), [], "a slot whose agent is not installed asks no further question (amendment 55)");
  assert.deepEqual(
    paths(result).filter((path) => path.startsWith("members.1.")),
    ["members.1.agent"],
    "one entry per slot, so the panel shows one line for one bad agent",
  );
});

test("a disabled member is exempt from the host layer unless the caller asks (brief 150-151)", () => {
  const team = withMember(base(), 0, { ...architect(), agent: "ghost", enabled: false });
  assertClean(validateTeam(team, host()), "a hidden member must not block an install");
  assert.equal(issueAt(validateTeam(team, host(), { checkDisabledMembers: true }), "members.0.agent").layer, "host");

  const hidden = withMember(base(), 0, { ...architect(), agent: "", model: "local-model", enabled: false });
  // A hidden member with no agent reports nothing: the incomplete rule that would
  // fire for a visible one is skipped with it, so `issues` and `unverified` are
  // both empty and the install gate stands down. Asserting only `unverified` here
  // would be tautological: an unchosen agent never reaches that list anyway.
  const hiddenResult = validateTeam(hidden, host());
  assert.deepEqual(hiddenResult.issues, [], "a hidden member with no agent is not reported at all");
  assert.deepEqual(hiddenResult.unverified, [], "and asks the host nothing");
  assert.equal(gateBlocked(hiddenResult, "install"), false, "so the install gate lets the team through");
  const checkedHidden = validateTeam(hidden, host(), { checkDisabledMembers: true });
  assert.equal(issueAt(checkedHidden, "members.0.agent").layer, "incomplete", "checked, the same member reports its unchosen agent");
  assert.equal(gateBlocked(checkedHidden, "install"), true, "and the install gate refuses it");
});

test("a member that is disabled keeps every structure rule", () => {
  const team = withMember(base(), 0, { ...architect(), whenToUse: "tbd", enabled: false });
  assert.ok(paths(validateTeam(team, host())).includes("members.0.whenToUse"), "structure rules run whatever enabled says");
});

// ---------------------------------------------------------------- the gates

test("Save refuses structure issues only, so a team from another host stays editable (amendment 6)", () => {
  const foreign = withMember(withMember(base(), 0, { ...architect(), agent: "ghost" }), 1, { ...engineer(), agent: "" });
  const result = validateTeam(foreign, host());
  assert.ok(result.issues.some((issue) => issue.layer === "host"), "the host layer must be reporting something");
  assert.ok(result.issues.some((issue) => issue.layer === "incomplete"), "and an unchosen agent is reported beside it");
  assert.deepEqual(unverifiedPaths(result), [], "a missing or uninstalled agent leaves no model or effort entry of its own (amendment 55)");
  assert.deepEqual(gateIssues(result, "save"), [], "Save takes none of it");
  assert.equal(gateBlocked(result, "save"), false);

  const broken = base();
  rawMember(broken, 0).whenToUse = "tbd";
  const saveResult = validateTeam(broken, host());
  assert.equal(gateBlocked(saveResult, "save"), true);
  assert.deepEqual(gateIssues(saveResult, "save").map((issue) => issue.path), ["members.0.whenToUse"]);
});

test("Install refuses the host layer, the unverified entries and every empty agent (amendments 2 and 5)", () => {
  const foreign = withMember(withMember(withMember(base(), 0, { ...architect(), agent: "ghost" }), 1, { ...engineer(), agent: "" }), 2, {
    ...researcher(),
    agent: "silent",
  });
  const result = validateTeam(foreign, host());
  const blocked = gateIssues(result, "install");
  const byPath = new Map(blocked.map((issue) => [issue.path, issue.message]));

  assert.equal(byPath.get("members.0.agent"), 'agent "ghost" is not installed on this host');
  assert.equal(byPath.get("members.1.agent"), "no agent is set, so this profile cannot run until one is chosen");
  assert.equal(byPath.get("members.2.model"), "could not check on this host: agy models exited 1");
  assert.equal(gateBlocked(result, "install"), true);
  assert.ok(gateIssues(result, "save").length === 0, "and none of that reaches Save");
});

test("an empty agent blocks Install even with no host facts at all", () => {
  const team = withMember(base(), 1, { ...engineer(), agent: "" });
  const result = validateTeam(team);
  assert.deepEqual(gateIssues(result, "save"), []);
  assert.ok(
    gateIssues(result, "install").some((issue) => issue.path === "members.1.agent" && issue.message === "no agent is set, so this profile cannot run until one is chosen"),
    JSON.stringify(gateIssues(result, "install")),
  );
});

test("Install refuses a team that does not parse at all", () => {
  assert.equal(gateBlocked(validateTeam({ schemaVersion: 1, team: { name: "T" } }, host()), "install"), true, "a file with no lead and no members is refused");
  assert.equal(gateBlocked(validateTeam(base(), host()), "install"), false, "and a good team is not");
});

// ---------------------------------------------------------------- the exported schema

test("the exported schema accepts the base team and reports the same dotted paths", () => {
  assert.ok(teamFileSchema.safeParse(base()).success);
  const refused = teamFileSchema.safeParse(withMember(base(), 2, { ...researcher(), folders: ["/etc"] }));
  if (refused.success) assert.fail("a member with an absolute folder must not parse");
  const reported = refused.success ? [] : refused.error.issues.map((issue) => issue.path.join("."));
  assert.ok(reported.includes("members.2.folders.0"), JSON.stringify(reported));
});

test("the member and lead schemas are reusable and strict on their own", () => {
  assert.ok(memberSchema.safeParse(architect()).success);
  assert.ok(!memberSchema.safeParse({ ...architect(), id: "invented" }).success, "the shape from brief 44 has no id field");
  assert.ok(leadSchema.safeParse(base().lead).success);
  assert.ok(!leadSchema.safeParse({ ...base().lead, whenToUse: "x" }).success);
});


test("a fallback that names nobody is refused", () => {
  const team = { ...base(), fallbacks: [{ for: [], agent: "pi", when: "when the chosen member is away" }] };
  const paths = validateTeam(team).issues.map((issue) => issue.path);
  assert.ok(paths.includes("fallbacks.0.for"), JSON.stringify(paths));
});

test("a rule inside a list reports a numeric path segment, not a string of digits", () => {
  const refused = teamFileSchema.safeParse(withMember(base(), 2, { ...researcher(), whenToUse: "tbd" }));
  if (refused.success) assert.fail("a placeholder whenToUse must not parse");
  const paths = refused.success ? [] : refused.error.issues.map((issue) => issue.path);
  assert.ok(
    paths.some((path) => path.length === 3 && path[0] === "members" && path[1] === 2 && path[2] === "whenToUse"),
    `a list index has to arrive as the number 2 for a form to find the field: ${JSON.stringify(paths)}`,
  );
});

test("the schema reaches zod the one way the host loader accepts (D37)", () => {
  const schema = new URL("../src/shared/schema.ts", import.meta.url);
  const source = readFileSync(schema, "utf8");
  const specifiers = importSpecifiers(source);
  const zod = specifiers.filter((specifier) => specifier.includes("zod"));
  assert.deepEqual(zod, ["../../node_modules/zod/index.js"], "the schema names zod in exactly one place, and not bare");
  assert.ok(existsSync(new URL(zod[0], schema)), "the pinned package is where that relative path says it is");

  // Amendment 52's duty: the relative path holds only under an exact pin, a committed
  // lockfile, zod's own exports map naming the same file, and the module's depth.
  const root = new URL("../", import.meta.url);
  const pinned = (JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as { devDependencies: Record<string, string> }).devDependencies["zod"];
  assert.match(pinned ?? "", /^\d+\.\d+\.\d+$/, "zod is pinned exactly, with no range");
  const lock = JSON.parse(readFileSync(new URL("package-lock.json", root), "utf8")) as { packages: Record<string, { version?: string }> };
  assert.equal(lock.packages["node_modules/zod"]?.version, pinned, "the committed lockfile pins the same zod");
  const installed = JSON.parse(readFileSync(new URL("node_modules/zod/package.json", root), "utf8")) as {
    version: string;
    exports: Record<string, { import?: string }>;
  };
  assert.equal(installed.version, pinned, "the installed zod is the pinned one");
  assert.equal(installed.exports["."]?.import, "./index.js", "zod's exports map still resolves a bare import to the file the schema names");
  assert.equal(new URL(zod[0]!, schema).href, new URL("node_modules/zod/index.js", root).href, "the schema still sits two folders below the root");
});

// ---------------------------------------------------------------- text that has to say something

test("a name or a word of only whitespace is refused at the path it was written at", () => {
  const team = base();
  team.members[0] = { ...architect(), name: "   " };
  team.members[1] = { ...engineer(), name: " " };
  team.members[2] = { ...researcher(), fallback: { agent: "pi", when: "\t" } };
  team.lead = { ...base().lead, name: "  " };
  team.fallbacks = [{ for: ["Researcher"], agent: "pi", when: " " }];
  team.preset = { id: "  ", name: " " };

  const result = validateTeam(team, host());
  const reported = new Map(result.issues.map((issue) => [issue.path, issue.message]));
  for (const path of [
    "members.0.name",
    "members.1.name",
    "members.2.fallback.when",
    "lead.name",
    "fallbacks.0.when",
    "preset.id",
    "preset.name",
  ]) {
    assert.ok(reported.has(path), `${path} must be refused rather than accepted and compared away: ${JSON.stringify([...reported.keys()])}`);
  }
  assert.equal(gateBlocked(result, "save"), true, "a blank name is a structure issue, so Save refuses it");
});

test("names that differ only in whitespace are the same name, and are reported as duplicates", () => {
  const duplicate = issueAt(validateTeam(withMember(base(), 2, { ...researcher(), name: " Engineer " }), host()), "members.2.name");
  assert.equal(duplicate.layer, "structure");
  assert.match(duplicate.message, /used by another member/);

  const againstLead = issueAt(validateTeam(withMember(base(), 2, { ...researcher(), name: " lead " }), host()), "members.2.name");
  assert.match(againstLead.message, /lead's name/);
});


// ---------------------------------------------------------------- every slot the host layer checks

test("a member fallback's model and effort are host-checked at their own paths (amendment 4)", () => {
  const wrongModel = validateTeam(
    withMember(base(), 1, { ...engineer(), fallback: { agent: "pi", model: "not-a-model", when: "The first choice is busy." } }),
    host(),
  );
  assert.equal(issueAt(wrongModel, "members.1.fallback.model").layer, "host");
  assert.match(issueAt(wrongModel, "members.1.fallback.model").message, /not listed for agent "pi"/);

  const wrongEffort = validateTeam(
    withMember(base(), 1, { ...engineer(), fallback: { agent: "pi", model: "local-model", effort: "maximal", when: "The first choice is busy." } }),
    host(),
  );
  assert.equal(issueAt(wrongEffort, "members.1.fallback.effort").layer, "host");
  assert.match(issueAt(wrongEffort, "members.1.fallback.effort").message, /accepts low, high/);
});

test("a team fallback's model and effort are host-checked at their own paths (amendment 4)", () => {
  const team = { ...base(), fallbacks: [{ for: ["Researcher"], agent: "pi", model: "not-a-model", effort: "maximal", when: "The hosted runtime is unreachable." }] };
  const result = validateTeam(team, host());
  assert.equal(issueAt(result, "fallbacks.0.model").layer, "host");
  assert.match(issueAt(result, "fallbacks.0.model").message, /not listed for agent "pi"/);
  assert.equal(issueAt(result, "fallbacks.0.effort").layer, "host");
  assert.match(issueAt(result, "fallbacks.0.effort").message, /accepts low, high/);
});

// ---------------------------------------------------------------- the install gate alone

test("Install refuses a structure failure on its own, with nothing unverified", () => {
  const result = validateTeam(withMember(base(), 2, { ...researcher(), name: "Engineer" }), host());
  assert.deepEqual(unverifiedPaths(result), [], "the host answered every question, so this is a structure-only failure");
  assert.ok(result.issues.some((issue) => issue.layer === "structure"), JSON.stringify(paths(result)));
  assert.equal(gateBlocked(result, "install"), true);
  assert.equal(gateBlocked(result, "install"), true);
});


// ---------------------------------------------------------------- what a surface reads back

test("validateTeam hands back the parsed team, so no surface re-parses (amendment 54)", () => {
  const team = base();
  const result = validateTeam(team, host());
  const parsed = result.data;
  assert.ok(parsed, "a team that parses comes back parsed");
  // Identity, not just contents: a surface that binds a form to `data` must not be binding
  // itself to the caller's object, which the caller is free to keep mutating.
  assert.notEqual(parsed, team, "the returned team is zod's output, not the caller's object");
  assert.notEqual(parsed.members, team.members, "including the arrays inside it");
  assert.notEqual(parsed.members[0], team.members[0], "or the members themselves");
  assert.deepEqual(parsed, team, "and it is the same team, field for field");
  team.team.name = "Renamed after the fact";
  assert.equal(parsed.team.name, "Local first team", "editing the input afterwards does not reach what came back");
});

test("data comes back for a team the gates refuse, untrimmed, so callers gate on gateBlocked (amendment 58)", () => {
  // A host failure and an incomplete member both leave the shape parsed: `data` is there
  // while the gates refuse, so a caller that read "data present" as "installable" would
  // install a refused team.
  const refused = validateTeam(withMember(base(), 2, { ...researcher(), agent: "ghost", model: undefined }), host());
  assert.ok(refused.data !== undefined, "the shape parsed, so data is present");
  assert.equal(gateBlocked(refused, "install"), true, "and the gate still refuses it");
  const unchosen = validateTeam(withMember(base(), 2, { ...researcher(), agent: "" }), host());
  assert.ok(unchosen.data !== undefined && gateBlocked(unchosen, "install"), "an incomplete member also carries data");
  // The strings are the author's, untrimmed: matching a name means trimming and folding.
  const spaced = base();
  spaced.members[0] = { ...architect(), name: "  Architect  " };
  assert.equal(validateTeam(spaced, host()).data?.members[0]?.name, "  Architect  ");
});

test("a team that does not parse comes back with no team at all (amendment 54)", () => {
  const result = validateTeam({ ...base(), schemaVersion: 0 }, host());
  assert.equal(result.data, undefined, "no data rather than a half-built one");
  assert.ok(paths(result).includes("schemaVersion"), "the refusal is still addressed");
  assert.equal(gateBlocked(result, "install"), true);
});

// ---------------------------------------------------------------- text that has to say something

test("blank text is refused once at its path, by the shape and not again by a rule", () => {
  const blankName = base();
  blankName.team.name = "   ";
  const nameResult = validateTeam(blankName, host());
  const atName = nameResult.issues.filter((issue) => issue.path === "team.name");
  assert.equal(atName.length, 1, `one line for one box: ${JSON.stringify(atName)}`);
  assert.match(atName[0]?.message ?? "", /blank/);
  assert.equal(gateBlocked(nameResult, "save"), true, "blank team text is a structure refusal (amendment 6)");

  const blankFor = { ...base(), fallbacks: [{ for: ["   "], agent: "pi", when: "The hosted runtime is unreachable." }] };
  const forResult = validateTeam(blankFor, host());
  const atFor = forResult.issues.filter((issue) => issue.path === "fallbacks.0.for.0");
  assert.equal(atFor.length, 1, `one line for one box: ${JSON.stringify(atFor)}`);
  assert.match(atFor[0]?.message ?? "", /blank/);
  assert.equal(gateBlocked(forResult, "save"), true);
});

// ---------------------------------------------------------------- the two enums and the empty effort list

test("selection is auto or named-only, and auto is the value that lets the lead choose (brief 336)", () => {
  // Checked on a reader: Engineer is the team's only writer, and changing a writer's
  // selection trips the rule the next test pins rather than this one.
  for (const selection of ["auto", "named-only"] as const) {
    const team = withMember(base(), 2, { ...researcher(), selection });
    assertClean(validateTeam(team, host()), `selection: ${selection}`);
  }
  const team = base();
  (team.members as Loose[])[2].selection = "sometimes";
  assert.ok(paths(validateTeam(team, host())).includes("members.2.selection"), "a third value is refused at the key");
});

test("an auto writer stays available to the lead while a named-only one does not (brief 336)", () => {
  // `auto` is not merely accepted: it is the only selection that satisfies the rule that a
  // team needs someone the lead can send work to, so a schema that dropped it would show up
  // here as a team with no dispatchable writer.
  const onlyAuto = withMember(withMember(base(), 1, { ...engineer(), selection: "auto" }), 2, { ...researcher(), selection: "named-only" });
  assertClean(validateTeam(onlyAuto, host()), "the auto writer is the one the rule is looking for");
  const noneAuto = withMember(withMember(base(), 1, { ...engineer(), selection: "named-only" }), 2, { ...researcher(), selection: "named-only" });
  assert.ok(paths(validateTeam(noneAuto, host())).includes("members"), "with no auto writer the team has no one to dispatch to");
});

test("the lead's project mode is one of the three the host has, and no fourth (brief 337)", () => {
  for (const projectMode of ["pr-only", "local-merge", "read-only"] as const) {
    const team = base();
    team.lead.defaults = { projectMode };
    assertClean(validateTeam(team, host()), `projectMode ${projectMode}`);
  }
  const team = base();
  (team.lead as Loose).defaults = { projectMode: "everything" };
  assert.ok(paths(validateTeam(team, host())).includes("lead.defaults.projectMode"), "a mode the host does not have is refused");
});

test("a model that takes no effort at all is said so, rather than as an empty list (amendment 4, D39)", () => {
  // An empty list is the agent's answer, not its silence: "this model accepts no effort"
  // rules out the value, where `"unknown"` asks. Rendering it as `accepts )` reads as a bug.
  const facts: HostFacts = {
    installedAgents: ["pi", "antigravity"],
    modelListing: (agent) =>
      agent === "pi" ? { state: "listed", models: ["plain-model", "local-model", "other-model"] } : { state: "listed", models: ["hosted-model"] },
    effortsFor: (agent, model) => (agent === "pi" && model === "plain-model" ? [] : ["low", "high"]),
  };
  const result = validateTeam(withMember(base(), 1, { ...engineer(), model: "plain-model", effort: "high" }), facts);
  const issue = issueAt(result, "members.1.effort");
  assert.equal(issue.layer, "host");
  assert.match(issue.message, /accepts no effort levels/);
  assert.ok(!issue.message.includes("accepts )"), `the sentence never ends on an empty list: ${issue.message}`);
  assert.deepEqual(unverifiedPaths(result), [], "an answer, however empty, leaves nothing unverified (D39)");
  const accepted = validateTeam(withMember(base(), 1, { ...engineer(), model: "plain-model", effort: undefined }), facts);
  assertClean(accepted, "a model that takes no effort is fine without one");
});

test("a disabled member is exempt from its fallback's host rules too (brief 150-151)", () => {
  // A reader again, so that hiding it does not remove the team's only writer.
  const hidden = {
    ...researcher(),
    enabled: false,
    fallback: { agent: "ghost", model: "not-a-model", effort: "maximal", when: "The local runtime is down." },
  };
  const result = validateTeam(withMember(base(), 2, hidden), host());
  assertClean(result, "a hidden member's fallback asks nothing of this host");
  const checked = validateTeam(withMember(base(), 2, hidden), host(), { checkDisabledMembers: true });
  // Amendment 55 again, one slot further down: an uninstalled fallback agent is one line,
  // not one for its model and one for its effort as well.
  assert.deepEqual(
    paths(checked).filter((path) => path.startsWith("members.2.fallback.")),
    ["members.2.fallback.agent"],
    JSON.stringify(paths(checked)),
  );
  assert.equal(issueAt(checked, "members.2.fallback.agent").layer, "host");
});

test("slot validation trims agent, model and effort and case-folds agent (amendment 75)", () => {
  // Team-file strings stay untrimmed on parse (D52), so checkSlot compares them through
  // `slotValue`/`slotListed`.
  const padded = base();
  padded.lead = { ...padded.lead, agent: " PI " };
  padded.members[0] = { ...architect(), agent: " pi " };
  padded.members[1] = {
    ...engineer(),
    agent: " Pi ",
    model: " local-model ",
    effort: " high ",
    fallback: { agent: " PI ", model: " other-model ", effort: " low ", when: "Fallback slot." },
  };
  padded.members[2] = { ...researcher(), agent: " AntiGravity ", model: " hosted-model " };
  padded.fallbacks = [{ for: ["Researcher"], agent: " pi ", model: " local-model ", effort: " low ", when: "Team fallback." }];

  const paddedHost = host({
    installed: [" PI ", " AntiGravity ", "claude"],
    listings: {
      pi: { state: "listed", models: [" local-model ", " other-model "] },
      antigravity: { state: "listed", models: [" hosted-model "] },
    },
  });
  const ok = validateTeam(padded, paddedHost);
  assertClean(ok, "a team carrying padded or mixed-case agent, model and effort validates");
  assert.deepEqual(unverifiedPaths(ok), []);
  assert.equal(gateBlocked(ok, "install"), false);
  assert.equal(gateBlocked(ok, "install"), false);
  assert.equal(ok.data?.members[1]?.agent, " Pi ", "data stays untrimmed (D52)");

  const bad = validateTeam(
    withMember(base(), 1, { ...engineer(), agent: " pi ", model: " not-a-model ", effort: " maximal " }),
    host(),
  );
  assert.match(issueAt(bad, "members.1.model").message, /model "not-a-model" is not listed for agent "pi"/);

  const badEffort = validateTeam(
    withMember(base(), 1, { ...engineer(), agent: " pi ", model: " local-model ", effort: " maximal " }),
    host(),
  );
  assert.match(issueAt(badEffort, "members.1.effort").message, /effort "maximal" is not one agent "pi" accepts/);
});
