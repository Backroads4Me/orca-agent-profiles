// The worker's host facts: one async gather of one plain snapshot, and the two
// promises that hang off it.
//
//   - The snapshot distinguishes `unlistable` from `failed`, and an installed agent
//     with no model source is `unlistable`: nothing failed, it simply has no list.
//   - A made-up agent comes back as a `host` problem, one entry for the slot, which
//     is an entry the panel's answer reports.
//   - A team naming a real installed agent that lists no models carries no unverified
//     line for its model or its effort.
//   - `agentChoices` answers with what the fake `orca-ide`, `pi` and `agy` report,
//     and a gather that failed says so with the command's own reason.
//   - Every command runs through the injected or fake executables: no test here
//     reaches this machine's `orca-ide`, `pi`, `agy` or `claude`. Under a plugin
//     check nothing spawns at all.
//
// The commands are the harness's stand-ins from `dev/fake-cli.ts`; the timeout is
// asked of the real `runCliAsync` through a responder that hangs.

import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";

import { fakeCli, type FakeAnswer, type FakeAnswers, type FakeCli, type FakeCommand } from "../dev/fake-cli.ts";
import { tempTree, type TempTree } from "../dev/fixtures.ts";
import {
  gatherAgentFacts,
  hostFactsFrom,
  mergePath,
  parseAgyModels,
  parseEffortNames,
  parseInstalledAgents,
  parsePiEffortNames,
  parsePiModels,
  parsePiRpcModels,
  piModelEfforts,
  PI_RPC_ARGS,
  PI_RPC_MODELS_INPUT,
  type AgentFactsSnapshot,
} from "../src/worker/agent-facts.ts";
import { AGENT_CHOICES_REQUEST, RECHECK_REQUEST, STATUS_REQUEST, TEAM_STATUS_REQUEST, entryGroup, reportedIssues } from "../src/shared/protocol.ts";
import type { AgentChoices, TeamAnswer, WorkerStatus } from "../src/shared/protocol.ts";
import { activateWorker, type WorkerDeps } from "../src/worker/main.ts";
import { validateTeam } from "../src/shared/schema.ts";
import { mockOrca } from "./worker-host.ts";
import { realReadFs, recordingWriteFs } from "./team-fixtures.ts";

/** The installed-agent envelope, with the ids the tests name. */
function installedJson(ids: string[]): string {
  return JSON.stringify({ ok: true, result: { agents: ids.map((id) => ({ id })) } });
}

/** The pi table: two models, one thinking and one not. */
const PI_TABLE = "provider   model      context  max-out  thinking  images\ntestllm    one        8K       4K       yes       yes\ntinyllm    tiny-7b    4K       2K       no        no\n";
const PI_HELP = "Usage: pi [options]\n  --thinking <level>   Set thinking level: off, minimal, low, medium, high, xhigh, max\n";
const AGY_LISTING = "Fetching available models...\nhosted-one\tHosted One\nhosted-one-high\tHosted One, high effort\nbare-hosted\tBare Hosted\n";
const AGY_HELP = "Usage: agy [flags]\n  --effort                        Reasoning effort for the current CLI session (low|medium|high|xhigh|max)\n";
const CLAUDE_HELP = "Usage: claude [options]\n  --effort <level>          Effort level for the current session\n                            (low, medium, high, xhigh, max)\n";

/** The stand-in answers for the three sourced agents and the Orca CLI. */
function hostAnswers(installed: readonly string[]): Partial<Record<FakeCommand, FakeAnswers>> {
  return {
    "orca-ide": { [JSON.stringify(["agent", "installed", "--json"])]: { stdout: installedJson([...installed]) } },
    pi: {
      [JSON.stringify(["--list-models"])]: { stdout: PI_TABLE },
      [JSON.stringify(["--help"])]: { stdout: PI_HELP },
    },
    agy: {
      [JSON.stringify(["models"])]: { stdout: AGY_LISTING },
      [JSON.stringify(["--help"])]: { stdout: AGY_HELP },
    },
    claude: { [JSON.stringify(["--help"])]: { stdout: CLAUDE_HELP } },
  };
}

/**
 * A stand-in beyond the harness's four commands, answering exact argv with fixed text.
 * The harness puts its temp directory first on the child PATH, so a script written
 * beside the other stand-ins is found the same way the real binary would be.
 */
function installStandIn(cli: FakeCli, command: string, answers: Record<string, FakeAnswer>): void {
  const lines = ["#!/bin/sh"];
  for (const [key, answer] of Object.entries(answers)) {
    const argv = JSON.parse(key) as string[];
    const quote = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`;
    const test = [`[ "$#" -eq ${String(argv.length)} ]`, ...argv.map((arg, at) => `[ "\${${String(at + 1)}}" = ${quote(arg)} ]`)].join(" && ");
    lines.push(`if ${test}; then`);
    if (answer.stdout !== undefined) lines.push(`  printf '%s' ${quote(answer.stdout)}`);
    lines.push(`  exit ${String(answer.exit ?? 0)}`);
    lines.push("fi");
  }
  lines.push("printf 'unexpected arguments\\n' >&2", "exit 127", "");
  const path = join(cli.dir, command);
  writeFileSync(path, lines.join("\n"));
  chmodSync(path, 0o755);
}

/** Gather through the real async CLI layer, under the harness's stand-in env. */
async function gatherFrom(cli: FakeCli, timeoutMs?: number): Promise<AgentFactsSnapshot | { reason: string }> {
  return await gatherAgentFacts({ env: cli.env, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
}

function snapshotOrThrow(outcome: AgentFactsSnapshot | { reason: string }): AgentFactsSnapshot {
  if ("reason" in outcome) throw new Error(`the gather failed: ${outcome.reason}`);
  return outcome;
}

/** The team the worker tests put on disk: a pi lead and one member built by the caller. */
function teamWithMember(member: Record<string, unknown>): string {
  return `${JSON.stringify(
    {
      schemaVersion: 1,
      team: { name: "Test team" },
      lead: { name: "Lead", bot: "lead-bot", agent: "pi" },
      members: [{ name: "Engineer", whenToUse: "Writes the change, runs the tests and pushes the branch.", writes: true, ...member }],
    },
    null,
    2,
  )}\n`;
}

/** The deps of a worker over one fixture tree on one fake host. */
function depsFor(tree: TempTree, cli: FakeCli, overrides: Partial<WorkerDeps> = {}): WorkerDeps {
  return {
    env: {
      HOME: tree.dir,
      PATH: cli.env["PATH"],
      ORCA_CLI_COMMAND: join(cli.dir, "orca-ide"),
    },
    cwd: tree.dir,
    selfDir: join(tree.dir, "plugin-self"),
    roots: { home: tree.dir, orcaRoot: join(tree.dir, ".orca") },
    readFs: realReadFs,
    writeFs: recordingWriteFs(),
    serverBytes: () => new TextEncoder().encode("the server bytes\n"),
    skillBytes: (name) => new TextEncoder().encode(`---\nname: ${name}\ndescription: The guidance a session reads.\n---\n\nthe skill text\n`),
    teamCliBytes: () => new TextEncoder().encode("the team cli\n"),
    probe: async () => ({ ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" }),
    hostFacts: () => ({ home: tree.dir, hostName: "testbox", userName: "tester", unavailable: [] }),
    ...overrides,
  };
}

/** Ask one fresh worker over one tree and one fake host, and settle its answer. */
async function ask<Answer>(deps: WorkerDeps, name: string, input: unknown): Promise<Answer> {
  const orca = mockOrca();
  activateWorker(orca.api, deps);
  const handler = orca.requests.get(name);
  if (handler === undefined) throw new Error(`the worker registered no handler for ${name}`);
  return (await handler(input)) as Answer;
}

function teamAnswerOf(answer: unknown): TeamAnswer {
  if (typeof answer !== "object" || answer === null || !("state" in answer)) {
    throw new Error(`the status request answered ${JSON.stringify(answer)}, not a team answer`);
  }
  return answer as TeamAnswer;
}

// ---------------------------------------------------------------------------
// The snapshot itself.
// ---------------------------------------------------------------------------

test("the gather answers once for every installed agent: pi lists, agy folds, claude lists nothing", async () => {
  const cli = fakeCli(hostAnswers(["pi", "antigravity", "claude"]));
  try {
    const snapshot = snapshotOrThrow(await gatherFrom(cli));
    assert.deepEqual(snapshot.installedAgents, ["pi", "antigravity", "claude"]);
    const facts = hostFactsFrom(snapshot);

    assert.deepEqual(facts.modelListing("pi"), { state: "listed", models: ["testllm/one", "tinyllm/tiny-7b"] });
    assert.deepEqual(facts.modelListing("antigravity"), { state: "listed", models: ["hosted-one", "bare-hosted"] });
    assert.deepEqual(facts.modelListing("claude"), { state: "unlistable" });

    // The pi table's thinking column is a flag: thinking yes reads the --help levels,
    // thinking no answers the empty list, and nothing in the table is "unknown".
    assert.deepEqual(facts.effortsFor("pi", "testllm/one"), ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
    assert.deepEqual(facts.effortsFor("pi", "tinyllm/tiny-7b"), []);
    assert.equal(facts.effortsFor("pi", "nobody/unknown"), "unknown");

    // The agy suffixes are the efforts; a bare id among suffixed ones says nothing.
    assert.deepEqual(facts.effortsFor("antigravity", "hosted-one"), ["high"]);
    assert.equal(facts.effortsFor("antigravity", "bare-hosted"), "unknown");

    // Claude lists nothing and its efforts are what its --help printed.
    assert.deepEqual(facts.effortsFor("claude", "anything-at-all"), ["low", "medium", "high", "xhigh", "max"]);

    // The gather asked the whole host in one round: one call per command, however
    // many questions the team goes on to ask of the snapshot.
    const asked = cli.calls().map((call) => `${call.command} ${call.args.join(" ")}`);
    assert.deepEqual(
      asked.sort(),
      [
        "agy --help",
        "agy models",
        "claude --help",
        "orca-ide agent installed --json",
        "pi --help",
        "pi --list-models",
        "pi --mode rpc --no-session --no-extensions",
      ].sort(),
    );
  } finally {
    cli.dispose();
  }
});

/** pi's RPC answer for the two table models: one narrowed by its level map, one that does not reason. */
const PI_RPC_ANSWER = `${JSON.stringify({
  type: "response",
  command: "get_available_models",
  success: true,
  data: {
    models: [
      { provider: "testllm", id: "one", reasoning: true, thinkingLevelMap: { off: "none", minimal: null, high: null, xhigh: "xhigh" } },
      { provider: "tinyllm", id: "tiny-7b", reasoning: false },
    ],
  },
})}\n`;

test("pi's RPC level maps narrow each model's efforts, and validation refuses a hidden level", async () => {
  const answers = hostAnswers(["pi"]);
  answers.pi = { ...answers.pi, [JSON.stringify([...PI_RPC_ARGS])]: { stdout: PI_RPC_ANSWER } };
  const cli = fakeCli(answers);
  try {
    const facts = hostFactsFrom(snapshotOrThrow(await gatherFrom(cli)));
    // `minimal` and `high` are hidden by null, `xhigh` is named, `max` is never opted in.
    assert.deepEqual(facts.effortsFor("pi", "testllm/one"), ["off", "low", "medium", "xhigh"]);
    assert.deepEqual(facts.effortsFor("pi", "tinyllm/tiny-7b"), []);
    const team = JSON.parse(teamWithMember({ agent: "pi", model: "testllm/one", effort: "high" })) as unknown;
    const refused = validateTeam(team, facts).issues.map((issue) => issue.message);
    assert.deepEqual(refused, ['effort "high" is not one agent "pi" accepts with model "testllm/one" (it accepts off, low, medium, xhigh)']);
    const pi = cli.calls().find((call) => call.args[0] === "--mode");
    assert.deepEqual(pi?.args, [...PI_RPC_ARGS]);
  } finally {
    cli.dispose();
  }
});

test("a pi with no RPC answer keeps its --help levels for every thinking model", async () => {
  const answers = hostAnswers(["pi"]);
  answers.pi = { ...answers.pi, [JSON.stringify([...PI_RPC_ARGS])]: { stdout: "", stderr: "Unknown option: --mode", exit: 1 } };
  const cli = fakeCli(answers);
  try {
    const facts = hostFactsFrom(snapshotOrThrow(await gatherFrom(cli)));
    assert.deepEqual(facts.effortsFor("pi", "testllm/one"), ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
  } finally {
    cli.dispose();
  }
});

test("the pi RPC parser reads the models answer and nothing else", () => {
  const event = JSON.stringify({ type: "agent_start" });
  const parsed = parsePiRpcModels(`${event}\nnot json\n${PI_RPC_ANSWER}`);
  assert.deepEqual(parsed?.["testllm/one"]?.levelMap, { off: "none", minimal: null, high: null, xhigh: "xhigh" });
  assert.equal(parsed?.["tinyllm/tiny-7b"]?.reasoning, false);
  assert.equal(parsePiRpcModels(event), null);
  assert.equal(parsePiRpcModels(JSON.stringify({ type: "response", command: "get_available_models", success: false })), null);
  assert.match(PI_RPC_MODELS_INPUT, /"type":"get_available_models"/);

  const all = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
  // No map: `off` through `high` stay, and the opt-in levels stay out.
  assert.deepEqual(piModelEfforts(all, { reasoning: true, levelMap: {} }), ["off", "minimal", "low", "medium", "high"]);
  assert.deepEqual(piModelEfforts(all, { reasoning: true, levelMap: { off: null, max: "max" } }), ["minimal", "low", "medium", "high", "max"]);
  assert.deepEqual(piModelEfforts(all, { reasoning: false, levelMap: { max: "max" } }), []);
});

test("an installed agent with no model source is unlistable, never failed", async () => {
  const cli = fakeCli(hostAnswers(["pi", "codex"]));
  try {
    // `codex` is no one's listing source; its own --help names its effort levels.
    installStandIn(cli, "codex", {
      [JSON.stringify(["--help"])]: { stdout: "Usage: codex\n  --effort  Reasoning (light|deep)\n" },
    });
    const facts = hostFactsFrom(snapshotOrThrow(await gatherFrom(cli)));
    assert.deepEqual(facts.modelListing("codex"), { state: "unlistable" }, "no listing command is a silence, not a failure");
    assert.deepEqual(facts.effortsFor("codex", "gpt-any"), ["light", "deep"]);
  } finally {
    cli.dispose();
  }
});

test("an agent only the owner's shell PATH reaches is still asked, after the worker's own PATH", async () => {
  const cli = fakeCli(hostAnswers(["pi", "codex"]));
  const shellDir = tempTree();
  try {
    // `codex` sits in a directory the worker's PATH lacks, as an agent installed from a
    // shell startup file does when a service manager started Orca.
    installStandIn({ ...cli, dir: shellDir.dir }, "codex", {
      [JSON.stringify(["--help"])]: { stdout: "Usage: codex\n  --effort  Reasoning (light|deep)\n" },
    });
    const unreached = hostFactsFrom(snapshotOrThrow(await gatherFrom(cli)));
    assert.equal(unreached.effortsFor("codex", "gpt-any"), "unknown", "without the shell's PATH the agent is not found");
    const asked: string[] = [];
    const outcome = await gatherAgentFacts({
      env: cli.env,
      shellPath: async (env) => {
        asked.push(env["PATH"] ?? "");
        return `${shellDir.dir}${delimiter}${cli.dir}`;
      },
    });
    assert.deepEqual(hostFactsFrom(snapshotOrThrow(outcome)).effortsFor("codex", "gpt-any"), ["light", "deep"]);
    assert.deepEqual(asked, [cli.env["PATH"] ?? ""], "the shell is asked once, with the worker's own env");
  } finally {
    cli.dispose();
    shellDir.remove();
  }
});

test("mergePath keeps the first PATH's order and adds only what it lacks", () => {
  assert.equal(mergePath(["/a", "/b"].join(delimiter), ["/b", "/c", "", "/a", "/d"].join(delimiter)), ["/a", "/b", "/c", "/d"].join(delimiter));
  assert.equal(mergePath(undefined, "/x"), "/x");
  assert.equal(mergePath("/x", undefined), "/x");
});

test("a listing that could not be asked is failed, and failed is never unlistable", async () => {
  const cli = fakeCli(hostAnswers(["pi"]));
  try {
    cli.setAnswers("pi", {
      [JSON.stringify(["--list-models"])]: { stdout: "", stderr: "pi: not signed in", exit: 1 },
      [JSON.stringify(["--help"])]: { stdout: PI_HELP },
    });
    const listing = hostFactsFrom(snapshotOrThrow(await gatherFrom(cli))).modelListing("pi");
    assert.equal(listing.state, "failed");
    assert.ok(listing.state === "failed" && listing.reason.includes("not signed in"), "the command's own stderr is the reason an owner can act on");
    assert.equal(hostFactsFrom(snapshotOrThrow(await gatherFrom(cli))).effortsFor("pi", "testllm/one"), "unknown");
  } finally {
    cli.dispose();
  }
});

test("a command that hangs is killed by the timeout and reported as timed out", async () => {
  const cli = fakeCli(hostAnswers(["pi"]));
  try {
    cli.responder("pi", "sleep 5\nexit 0");
    const listing = hostFactsFrom(snapshotOrThrow(await gatherFrom(cli, 200))).modelListing("pi");
    assert.equal(listing.state, "failed");
    assert.ok(listing.state === "failed" && listing.reason.includes("timed out"), `expected a timeout, got ${JSON.stringify(listing)}`);
  } finally {
    cli.dispose();
  }
});

test("a gather whose installed list failed carries the command's own reason", async () => {
  const cli = fakeCli({
    "orca-ide": {
      [JSON.stringify(["agent", "installed", "--json"])]: {
        stdout: JSON.stringify({ ok: false, error: { code: "unavailable", message: "Orca is not running" } }),
        exit: 1,
      },
    },
  });
  try {
    const outcome = await gatherFrom(cli);
    assert.ok(!("installedAgents" in outcome), "a broken CLI is a failed gather, never an empty list");
    assert.ok("reason" in outcome && outcome.reason.includes("Orca is not running"), `the reason is the host's own words: ${JSON.stringify(outcome)}`);
  } finally {
    cli.dispose();
  }
});

test("the parsers keep their rules: the pi flag, the agy suffixes, the --effort spellings, the installed ids", () => {
  const pi = parsePiModels(PI_TABLE);
  assert.ok(pi);
  assert.deepEqual(pi.models, ["testllm/one", "tinyllm/tiny-7b"]);
  assert.deepEqual(pi.thinking, { "testllm/one": true, "tinyllm/tiny-7b": false });
  assert.equal(parsePiModels("provider  model\n"), null, "a table with no rows is not an answer");

  const agy = parseAgyModels(AGY_LISTING);
  assert.ok(agy);
  assert.deepEqual(agy.models, ["hosted-one", "bare-hosted"]);
  assert.deepEqual(agy.efforts, { "hosted-one": ["high"] });
  assert.equal(parseAgyModels("Fetching available models...\n"), null, "the progress line alone lists nothing");

  assert.deepEqual(parsePiEffortNames(PI_HELP), ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(parseEffortNames(AGY_HELP), ["low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(parseEffortNames(CLAUDE_HELP), ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(parseEffortNames("Usage: agy [flags]\n  --model  Model\n"), null, "no --effort line");

  assert.deepEqual(parseInstalledAgents({ agents: [{ id: "pi" }, { id: "pi" }, { id: "codex" }] }), ["pi", "codex"]);
  assert.equal(parseInstalledAgents({ agents: "none" }), null);
});

// ---------------------------------------------------------------------------
// The worker over the snapshot: the panel's answers and the choices request.
// ---------------------------------------------------------------------------

test("a team naming a made-up agent is a host problem, and the panel's answer reports it", async () => {
  const tree = tempTree("agent-profiles-facts-");
  const cli = fakeCli(hostAnswers(["pi", "antigravity", "claude"]));
  try {
    tree.write("team.team.json", teamWithMember({ agent: "totally-made-up", model: "any-model", effort: "high" }));
    const answer = teamAnswerOf(await ask(depsFor(tree, cli), TEAM_STATUS_REQUEST, undefined));
    assert.equal(answer.state, "team");
    const agentIssues = answer.issues.filter((issue) => issue.path === "members.0.agent");
    assert.equal(agentIssues.length, 1, `one entry for the slot, not three: ${JSON.stringify(answer.issues)}`);
    assert.equal(agentIssues[0]?.layer, "host");
    assert.match(agentIssues[0]?.message ?? "", /totally-made-up.*is not installed on this host/);
    // The group the panel takes its list from: a host issue is reported, not held.
    assert.equal(entryGroup("host"), "reported");
    assert.ok(
      reportedIssues(answer.issues).some((issue) => issue.path === "members.0.agent"),
      "the panel's reported list carries the made-up agent",
    );
    // A model or effort of an uninstalled agent has nothing to check against, so
    // the slot gives no other line.
    assert.equal(answer.issues.filter((issue) => issue.path.startsWith("members.0.")).length, 1);
  } finally {
    cli.dispose();
    tree.remove();
  }
});

test("a real installed agent that lists no models leaves no unverified line, for model or effort", async () => {
  const tree = tempTree("agent-profiles-facts-");
  const cli = fakeCli(hostAnswers(["pi", "codex"]));
  try {
    installStandIn(cli, "codex", { [JSON.stringify(["--help"])]: { stdout: "Usage: codex\n  --effort  Reasoning (light|deep)\n" } });
    tree.write("team.team.json", teamWithMember({ agent: "codex", model: "gpt-any", effort: "deep" }));
    const answer = teamAnswerOf(await ask(depsFor(tree, cli), TEAM_STATUS_REQUEST, undefined));
    assert.equal(answer.state, "team");
    assert.deepEqual(answer.issues, [], `an unlistable agent answers both questions: ${JSON.stringify(answer.issues)}`);
  } finally {
    cli.dispose();
    tree.remove();
  }
});

test("a gather that failed leaves every host rule unverified under its own reason, not under silence", async () => {
  const tree = tempTree("agent-profiles-facts-");
  const cli = fakeCli(hostAnswers(["pi"]));
  try {
    cli.setAnswers("orca-ide", {
      [JSON.stringify(["agent", "installed", "--json"])]: {
        stdout: JSON.stringify({ ok: false, error: { code: "unavailable", message: "Orca is not running" } }),
        exit: 1,
      },
    });
    tree.write("team.team.json", teamWithMember({ agent: "pi", model: "testllm/one", effort: "high" }));
    const answer = teamAnswerOf(await ask(depsFor(tree, cli), TEAM_STATUS_REQUEST, undefined));
    assert.equal(answer.state, "team");
    const held = answer.issues.filter((issue) => issue.layer === "unverified");
    assert.ok(held.length >= 1, "the rules the host could not answer are still questions");
    for (const entry of held) {
      assert.match(entry.message, /^could not check on this host: orca-ide agent installed --json/);
      assert.ok(entry.message.includes("Orca is not running"), "the line carries the command's own reason");
    }
  } finally {
    cli.dispose();
    tree.remove();
  }
});

test("agentChoices answers with what the fake orca-ide, pi and agy report", async () => {
  const tree = tempTree("agent-profiles-facts-");
  const cli = fakeCli(hostAnswers(["pi", "antigravity", "claude"]));
  try {
    const choices = await ask<AgentChoices>(depsFor(tree, cli), AGENT_CHOICES_REQUEST, undefined);
    assert.equal(choices.state, "ready");
    if (choices.state !== "ready") return;
    assert.deepEqual(
      choices.agents.map((entry) => entry.agent),
      ["pi", "antigravity", "claude"],
    );
    const byAgent = new Map(choices.agents.map((entry) => [entry.agent, entry]));
    assert.deepEqual(byAgent.get("pi")?.models, ["testllm/one", "tinyllm/tiny-7b"]);
    assert.deepEqual(byAgent.get("pi")?.efforts, ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
    // Each listed model carries the efforts validation accepts for it.
    assert.deepEqual(byAgent.get("pi")?.modelEfforts, {
      "testllm/one": ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
      "tinyllm/tiny-7b": [],
    });
    assert.deepEqual(byAgent.get("antigravity")?.modelEfforts, { "hosted-one": ["high"] });
    assert.equal(byAgent.get("claude")?.modelEfforts, undefined);
    assert.deepEqual(byAgent.get("antigravity")?.models, ["hosted-one", "bare-hosted"]);
    assert.deepEqual(byAgent.get("antigravity")?.efforts, ["low", "medium", "high", "xhigh", "max"]);
    assert.equal(byAgent.get("claude")?.models, "unlistable");
    assert.deepEqual(byAgent.get("claude")?.efforts, ["low", "medium", "high", "xhigh", "max"]);
  } finally {
    cli.dispose();
    tree.remove();
  }
});

test("agentChoices says when the gather failed and carries the command's reason", async () => {
  const tree = tempTree("agent-profiles-facts-");
  const cli = fakeCli({});
  try {
    const choices = await ask<AgentChoices>(depsFor(tree, cli), AGENT_CHOICES_REQUEST, undefined);
    assert.equal(choices.state, "failed");
    assert.ok(choices.state === "failed" && choices.reason.includes("unexpected arguments"), `the stand-in's own stderr is the reason: ${JSON.stringify(choices)}`);
  } finally {
    cli.dispose();
    tree.remove();
  }
});

test("requests that arrive while the first gather runs wait for it, and the host is asked once", async () => {
  const tree = tempTree("agent-profiles-facts-");
  const cli = fakeCli(hostAnswers(["pi"]));
  try {
    tree.write("team.team.json", teamWithMember({ agent: "pi", model: "testllm/one", effort: "high" }));
    const orca = mockOrca();
    activateWorker(orca.api, depsFor(tree, cli));
    const status = orca.requests.get(STATUS_REQUEST);
    const teamStatus = orca.requests.get(TEAM_STATUS_REQUEST);
    if (status === undefined || teamStatus === undefined) throw new Error("the worker registered no handler for these requests");
    const [first, second] = await Promise.all([status(undefined), teamStatus(undefined)]);
    assert.notEqual(first, undefined, "both requests settled");
    assert.notEqual(second, undefined, "both requests settled");
    const gathers = cli.calls().filter((call) => call.command === "orca-ide");
    assert.equal(gathers.length, 1, `one gather covers the worker's life until a Check again: ${JSON.stringify(cli.calls())}`);
  } finally {
    cli.dispose();
    tree.remove();
  }
});

test("nothing spawns under a plugin check, not on load and not on Check again", async () => {
  const tree = tempTree("agent-profiles-facts-");
  const cli = fakeCli(hostAnswers(["pi"]));
  try {
    tree.write("team.team.json", teamWithMember({ agent: "pi", model: "testllm/one", effort: "high" }));
    const deps = depsFor(tree, cli, { env: { ...depsFor(tree, cli).env, ORCA_PLUGIN_CHECK: "1" } });
    const status = await ask<WorkerStatus>(deps, STATUS_REQUEST, undefined);
    assert.ok(status, "the status request still answers");
    const recheck = await ask<WorkerStatus>(deps, RECHECK_REQUEST, undefined);
    assert.ok(recheck, "Check again still answers");
    const answer = teamAnswerOf(await ask(deps, TEAM_STATUS_REQUEST, undefined));
    assert.equal(answer.state, "team");
    // Not one stand-in was asked: the check starts no commands at all...
    assert.deepEqual(cli.calls(), [], "a plugin check gathers no agent facts");
    // ...and what it cannot check stays a question rather than a claim.
    assert.ok(
      answer.issues.some((issue) => issue.layer === "unverified" && issue.message.includes("no host facts were supplied")),
      "under the guard every host rule stays unverified",
    );
  } finally {
    cli.dispose();
    tree.remove();
  }
});
