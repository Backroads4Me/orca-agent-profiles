// The owner-side team CLI: its verbs, its refusals, and the discipline of its writes.
//
// Every case drives `main` the way `tools/check-teams.ts` is driven, with the outside world
// injected: a temp tree for the files, a recording writer for the bytes, a fake identity for
// the scrubber, and a diff runner that answers without git. Nothing here reaches a home
// directory, a bot folder or the Orca install.
//
// The cases are organised by what could go wrong rather than by verb order, because the point of
// the CLI is not the verbs, it is that an owner's team file survives every one of them.

import assert from "node:assert/strict";
import { chmodSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { hostname, userInfo } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { faultedCreateFs } from "./team-fixtures.ts";
import { GUARDED_WRITE_APIS, nodeWriteFs, type WriteFs } from "../src/worker/fs-writer.ts";
import { identityHostFacts } from "../src/shared/host-facts.ts";
import { gateIssues, validateTeam, type HostFacts } from "../src/shared/schema.ts";
import { reportEntries, reportLayers } from "../src/shared/report.ts";
import { readHostFacts } from "../src/worker/main.ts";
import { resolveTeamSource } from "../src/mcp-server/server.ts";
import {
  EXIT_INVALID,
  EXIT_OK,
  EXIT_REFUSED,
  MESSAGE_PREFIX,
  gitDiffRunner,
  main,
  readRefusal,

  type CliDeps,
  type DiffResult,
} from "../src/cli/team-cli.ts";
import type { CliResult, RunOptions } from "../src/shared/cli.ts";
import { recordingWriteFs, realReadFs, validTeam, validTeamText, type CreateFault, type RecordingWriteFs } from "./team-fixtures.ts";
import { copyPreset, PRESETS, presetById } from "../src/shared/presets.ts";
import { codePresetProvider } from "../src/shared/preset-provider.ts";
import { VERBS } from "../src/cli/team-cli.ts";
import type { TeamFile } from "../src/shared/schema.ts";

/** A writable copy of the team a first-time person actually creates: the shipped starter-five. */
function createStarterTeam(): TeamFile {
  const preset = presetById("starter-five");
  assert.ok(preset !== undefined, "the plugin ships starter-five");
  return copyPreset(preset);
}

/** A host with every agent any fixture or preset names, so only the blanks are left to find. */
const allAgentsInstalled: HostFacts = {
  installedAgents: ["pi", "claude", "antigravity", "codex"],
  modelListing: () => ({ state: "unlistable" }),
  effortsFor: () => "unknown",
};

/** The identity the scrubber's definite rules are built from, distinct from anything a fixture says. */
const HOST = { home: "/host/home", hostName: "sandbox-host", userName: "tester-one" };

const CLOCK = new Date("2026-12-07T05:00:00.000Z");

type Harness = {
  tree: TempTree;
  fs: RecordingWriteFs;
  out: string[];
  err: string[];
  /** The file most cases run against. */
  target: string;
  run(argv: string[], overrides?: Partial<CliDeps>): Promise<{ code: number; out: string; err: string }>;
  bytes(path?: string): string;
  clearBackups(): void;
};

/** A temp directory path as a regex that matches only itself. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function harness(options: { team?: string; env?: Record<string, string | undefined>; writeFs?: RecordingWriteFs } = {}): Harness {
  const tree = tempTree("agent-profiles-cli-");
  const target = tree.write("work/review.team.json", options.team ?? validTeamText());
  const out: string[] = [];
  const err: string[] = [];
  const fs = options.writeFs ?? recordingWriteFs();
  const deps: CliDeps = {
    env: options.env ?? {},
    cwd: tree.dir,
    // No `team.json` beside the CLI, and nothing above the tree: a case that does not name a
    // file is testing resolution, not this default.
    selfDir: join(tree.dir, "stable"),
    readFs: realReadFs,
    writeFs: fs,
    out: (line) => void out.push(line),
    err: (line) => void err.push(line),
    identity: () => ({ ...HOST, unavailable: [] }),
    hostFacts: () => ({ reason: "this test asked no host" }),
    diff: () => ({ kind: "unavailable", reason: "this test supplies no git" }),
    now: () => CLOCK,
    presets: codePresetProvider(),
  };
  return {
    tree,
    fs,
    out,
    err,
    target,
    async run(argv, overrides) {
      out.length = 0;
      err.length = 0;
      const code = await main(argv, { ...deps, ...overrides });
      return { code, out: out.join("\n"), err: err.join("\n") };
    },
    bytes(path = target) {
      return readFileSync(path, "utf8");
    },
    clearBackups() {
      // The harness clock answers one instant, so a second write to the same file in one test
      // would collide with the first write's backup and be refused for it. The refusal itself is
      // what the backup test pins; a test doing two writes clears the way first.
      for (const name of readdirSync(dirname(target))) {
        if (name.startsWith(`${basename(target)}.bak-`)) rmSync(join(dirname(target), name));
      }
    },
  };
}


// ------------------------------------------------------------------ the verbs

test("validate reads the file the owner named and exits 0 with the report on stdout", async () => {
  const each = harness();
  const run = await each.run(["validate", "--file", each.target]);
  assert.equal(run.code, EXIT_OK, run.err);
  assert.match(run.out, /review\.team\.json \(argument\)/, "it says which file and how it was chosen");
  assert.match(run.out, /is not clean: the lead has no agent/, "the fixture's lead has no agent, so no verdict of clean is available");
  assert.doesNotMatch(run.out, / is clean/, "a team that cannot dispatch a single worker is never called clean");
  assert.match(run.out, /^! lead\.agent: /m, "a blank agent is reported as unchosen, not as a failure");
  each.tree.remove();
});

test("validate --json answers with one object an agent can filter", async () => {
  const each = harness();
  const run = await each.run(["validate", "--file", each.target, "--json"]);
  assert.equal(run.code, EXIT_OK, run.err);
  const answer = JSON.parse(run.out) as {
    path: string;
    origin: string;
    gate: string;
    clean: boolean;
    dispatch: { runnable: boolean | null; leadBlank: boolean; enabledMembers: number; enabledMembersBlank: number };
    issues: unknown[];
    unverified: unknown[];
  };
  assert.equal(answer.path, each.target);
  assert.equal(answer.origin, "argument");
  assert.equal(answer.gate, "save");
  // The fixture's lead has no agent, so the team dispatches nobody. `clean` is the same verdict
  // the text branch withholds, not the save gate's answer under another name: a caller that
  // reads this object instead of the screen gets the same answer, not the greener old one.
  assert.equal(answer.clean, false, "the JSON must not hand a machine the clean claim the screen no longer makes");
  assert.equal(answer.dispatch.runnable, false);
  assert.equal(answer.dispatch.leadBlank, true);
  assert.equal(answer.dispatch.enabledMembersBlank, 0, "both fixture members have an agent; the lead alone is blank");
  assert.deepEqual(
    answer.issues.filter((issue) => (issue as { layer: string }).layer === "structure"),
    [],
    "a clean file carries no structure finding, whatever it leaves unchosen",
  );
  each.tree.remove();
});
test("validate withholds the clean verdict from a team whose every agent is blank, and counts the six", async () => {
  // The blind test's actual file: the shipped starter preset, whose lead and five members all
  // ship with `agent: ""`. Nothing refuses it, so this is the case where the old answer was
  // `is clean` with exit 0 on a team that dispatches nobody.
  const each = harness({ team: `${JSON.stringify(createStarterTeam(), null, 2)}\n` });
  for (const flag of [[], ["--host"]] as const) {
    const run = await each.run(["validate", "--file", each.target, ...flag], { hostFacts: () => ({ host: allAgentsInstalled }) });
    assert.equal(run.code, EXIT_OK, `blank-but-well-formed is refused by nothing, so it stays exit 0: ${run.err}`);
    assert.doesNotMatch(run.out, / is clean/, `validate ${flag.join(" ")} must never call a dead team clean`);
    assert.match(run.out, /is not clean: the lead has no agent, and 5 of its 5 switched-on member\(s\) have no agent, so the lead can dispatch nothing from it/);
    // Count parity: the six blanks the report names are the six blanks the file has.
    assert.equal(run.out.split("\n").filter((line) => line.startsWith("! ") && line.includes("no agent is set")).length, 6);
    const json = await each.run(["validate", "--file", each.target, "--json", ...flag], { hostFacts: () => ({ host: allAgentsInstalled }) });
    const answer = JSON.parse(json.out) as { clean: boolean; dispatch: { runnable: boolean; enabledMembersBlank: number } };
    assert.equal(answer.clean, false, `--json withholds the clean claim too (--host: ${flag.length > 0})`);
    assert.equal(answer.dispatch.enabledMembersBlank, 5);
  }
  each.tree.remove();
});

test("validate says clean only after the lead and one enabled member pass host checks", async () => {
  // The other direction, so the guard is proven to withhold rather than to never grant. The
  // team's three remaining blanks are still reported; they are no longer all of them.
  const team = createStarterTeam();
  team.lead.agent = "pi";
  team.members[0]!.agent = "claude";
  const each = harness({ team: `${JSON.stringify(team, null, 2)}\n` });
  const run = await each.run(["validate", "--file", each.target, "--host"], { hostFacts: () => ({ host: allAgentsInstalled }) });
  assert.equal(run.code, EXIT_OK, run.err);
  assert.match(run.out, / is clean/, "a team that can dispatch one worker is still called clean");
  assert.doesNotMatch(run.out, /is not clean/);
  assert.equal(run.out.split("\n").filter((line) => line.startsWith("! ")).length, 4, "the four remaining blanks are still reported");
  const json = await each.run(["validate", "--file", each.target, "--json", "--host"], { hostFacts: () => ({ host: allAgentsInstalled }) });
  assert.equal((JSON.parse(json.out) as { clean: boolean }).clean, true);
  each.tree.remove();
});

test("validate withholds the clean verdict from a lead whose every switched-on member is blank", async () => {
  // The other half of the rule, and the half the starter preset cannot exercise on its own: the
  // lead can start, so nothing about the lead is wrong, and there is still nobody to start. A
  // guard that only checks the lead passes this file and calls it clean.
  const team = createStarterTeam();
  team.lead.agent = "pi";
  const each = harness({ team: `${JSON.stringify(team, null, 2)}\n` });
  const run = await each.run(["validate", "--file", each.target]);
  assert.equal(run.code, EXIT_OK, run.err);
  assert.doesNotMatch(run.out, / is clean/, "a lead with nobody to dispatch is not clean");
  assert.match(run.out, /is not clean: 5 of its 5 switched-on member\(s\) have no agent, so the lead can dispatch nothing from it/);
  const json = await each.run(["validate", "--file", each.target, "--json"]);
  assert.equal((JSON.parse(json.out) as { clean: boolean }).clean, false, "--json withholds it too");
  each.tree.remove();
});

test("validate treats a whitespace-only agent as no agent, the way the validator's own slots do", async () => {
  // `"  "` reaches a surface untrimmed (amendment 58), so the only honest reading of "has an
  // agent" is the validator's: `slotValue`, which answers `undefined` for whitespace. A guard
  // that compared the raw string would call this team runnable and print `is clean` directly
  // above the report's own `! ... no agent is set` line for the same profile.
  const team = createStarterTeam();
  team.lead.agent = "   ";
  team.members[0]!.agent = " claude ";
  const each = harness({ team: `${JSON.stringify(team, null, 2)}\n` });
  const run = await each.run(["validate", "--file", each.target]);
  assert.equal(run.code, EXIT_OK, run.err);
  assert.doesNotMatch(run.out, / is clean/, "a lead whose agent is only spaces cannot start");
  assert.match(run.out, /is not clean: the lead has no agent, and 4 of its 5 switched-on member\(s\) have no agent, so the lead can dispatch nothing from it/);
  each.tree.remove();
});


test("validate does not count an agent on a switched-off member as someone to dispatch", async () => {
  // `enabled: false` hides a member from the lead, so the agent on a switched-off member buys
  // the lead nobody and must not be what earns the word clean. Engineer stays switched on and
  // blank, which is also what keeps the file's structure valid.
  const team = createStarterTeam();
  team.lead.agent = "pi";
  team.members[3]!.enabled = false;
  team.members[3]!.agent = "claude";
  const each = harness({ team: `${JSON.stringify(team, null, 2)}\n` });
  const run = await each.run(["validate", "--file", each.target]);
  assert.equal(run.code, EXIT_OK, run.err);
  assert.match(run.out, /is not clean: 4 of its 4 switched-on member\(s\) have no agent, so the lead can dispatch nothing from it/);
  assert.doesNotMatch(run.out, / is clean/);
  each.tree.remove();
});


test("validate --host fails over an agent the host does not have, and passes over one it does", async () => {
  const absent: HostFacts = {
    installedAgents: [],
    modelListing: () => ({ state: "unlistable" }),
    effortsFor: () => "unknown",
  };
  const present: HostFacts = {
    // The fixture's Engineer names a fallback agent too, so a host that satisfies the team has
    // to have that one installed as well.
    installedAgents: ["pi", "antigravity", "claude"],
    modelListing: () => ({ state: "listed", models: ["local-model", "hosted-model"] }),
    effortsFor: () => ["low", "medium", "high"],
  };
  const each = harness();
  const refused = await each.run(["validate", "--host", "--file", each.target], { hostFacts: () => ({ host: absent }) });
  assert.equal(refused.code, EXIT_INVALID, "a host-layer failure fails a run that asked the host");
  assert.match(refused.out, /agent: /, "the finding names the field");
  const accepted = await each.run(["validate", "--host", "--file", each.target], { hostFacts: () => ({ host: present }) });
  assert.equal(accepted.code, EXIT_OK, accepted.out);
  each.tree.remove();
});

test("validate without --host withholds runnability for configured but unverified agents", async () => {
  const team = createStarterTeam();
  team.lead.agent = "pi";
  for (const member of team.members) member.agent = "pi";
  const each = harness({ team: `${JSON.stringify(team, null, 2)}\n` });
  const run = await each.run(["validate", "--file", each.target]);
  assert.equal(run.code, EXIT_OK, "amendment 2: a rule it never asked about cannot fail the file");
  assert.match(run.out, /is not verified: \d+ host checks were not checked/);
  assert.doesNotMatch(run.out, / is clean/);
  const json = await each.run(["validate", "--file", each.target, "--json"]);
  const answer = JSON.parse(json.out) as { clean: boolean; dispatch: { runnable: boolean | null } };
  assert.equal(answer.clean, false);
  assert.equal(answer.dispatch.runnable, null, "unknown host facts are not a pass or a failure");
  each.tree.remove();
});


/**
 * The verdict `validate` prints for a file: the words after the path on the verdict line, or
 * `undefined` when something refused the file and no verdict was printed at all. The status line
 * naming the file and the step that found it carries the same prefix, so the verdict's own opening
 * words are what tell the two apart.
 */
function verdictOf(run: { out: string }, path: string): string | undefined {
  const prefix = `${MESSAGE_PREFIX} ${path} `;
  for (const line of run.out.split("\n")) {
    if (!line.startsWith(prefix)) continue;
    const words = line.slice(prefix.length);
    if (/^(is clean|is not clean: |is not verified: )/.test(words)) return words;
  }
  return undefined;
}

/** What `--json` answers about readiness, in the fields a caller reads for a verdict. */
type ReadinessAnswer = {
  clean: boolean;
  dispatch: { runnable: boolean | null; leadBlank: boolean; enabledMembers: number; enabledMembersBlank: number };
  issues: { path: string; message: string; layer: string }[];
  unverified: { path: string; rule: string; message: string }[];
};

/** One file read both ways: the words a person reads off the screen and the object an agent reads. */
async function readiness(
  each: Harness,
  argv: readonly string[],
  overrides?: Partial<CliDeps>,
): Promise<{ text: { code: number; out: string; err: string }; answer: ReadinessAnswer; verdict: string | undefined }> {
  const text = await each.run(["validate", "--file", each.target, ...argv], overrides);
  const machine = await each.run(["validate", "--file", each.target, "--json", ...argv], overrides);
  return { text, answer: JSON.parse(machine.out) as ReadinessAnswer, verdict: verdictOf(text, each.target) };
}

test("validate --host withholds every runnability claim when the host itself cannot answer", async () => {
  // The host was asked and nothing came back. That is neither a pass nor a refusal: the save gate
  // still refuses nothing, so the file keeps exit 0, and the six host rules those chosen agents
  // raise stay questions. Only `--host` takes this branch, so it is the only run that can show a
  // host asked and failed to answer, which is the case a clean verdict must never rest on.
  const team = createStarterTeam();
  team.lead.agent = "pi";
  for (const member of team.members) member.agent = "pi";
  const each = harness({ team: `${JSON.stringify(team, null, 2)}\n` });
  const unreadable = { hostFacts: () => ({ reason: "the host command exited 1" }) };
  const run = await each.run(["validate", "--file", each.target, "--host"], unreadable);
  assert.equal(run.code, EXIT_OK, `a host that cannot answer refuses nothing: ${run.err}`);
  assert.doesNotMatch(run.out, / is clean/, "an answer the host never gave is not a pass");
  assert.match(
    run.out,
    /is not verified: 6 host checks could not be completed; no runnability claim is available/,
    "the verdict says the host was asked and could not answer, and withholds the claim",
  );
  assert.match(
    run.err,
    /host facts could not be read \(the host command exited 1\); every host rule is unverified/,
    "the reason the host could not answer is said once, on stderr",
  );
  const machine = await each.run(["validate", "--file", each.target, "--json", "--host"], unreadable);
  const answer = JSON.parse(machine.out) as ReadinessAnswer;
  assert.equal(answer.clean, false, "--json withholds the clean claim too");
  assert.equal(answer.dispatch.runnable, null, "an unreadable host leaves runnability unknown, never refused");
  assert.equal(answer.unverified.length, 6, "the count the verdict speaks is the count the list holds");
  each.tree.remove();
});

test("validate --host withholds clean when the host answers every agent but cannot list one model", async () => {
  // The sharpest case in this area: the host was reached, every agent it was asked about is
  // installed, and no rule it answered failed. One question still went unanswered, so the team is
  // configured, refused by nothing, and still not clean. A guard that reads "asked the host" as
  // "the host agreed" calls this file clean and hands the lead a member that may not exist.
  const team = validTeam();
  team["lead"] = { ...(team["lead"] as Record<string, unknown>), agent: "pi" };
  const each = harness({ team: `${JSON.stringify(team, null, 2)}\n` });
  const partialHost = {
    hostFacts: () => ({
      host: {
        installedAgents: ["pi", "claude", "antigravity"],
        modelListing: (agent: string) =>
          agent === "pi"
            ? { state: "failed", reason: "the model list command failed" }
            : { state: "listed", models: ["local-model", "hosted-model"] },
        effortsFor: () => ["low", "medium", "high"],
      } satisfies HostFacts,
    }),
  };
  const { text, answer, verdict } = await readiness(each, ["--host"], partialHost);
  assert.equal(text.code, EXIT_OK, `nothing failed a rule the host answered: ${text.out}`);
  assert.equal(verdict, "is not verified: 1 host check could not be completed; no runnability claim is available");
  assert.equal(answer.clean, false, "--json withholds the clean claim the screen withholds");
  assert.equal(answer.dispatch.runnable, null, "one unanswered question leaves runnability unknown");
  assert.deepEqual(
    answer.unverified.map((entry) => entry.rule),
    ["model"],
    "the unanswered question is the model list, and it is the only one",
  );
  each.tree.remove();
});

test("the JSON verdict is the screen's verdict in every readiness state", async () => {
  // `--json` once answered `clean` from the save gate alone, so an agent reading the object got a
  // greener answer than the person standing at the screen. Both surfaces now render the one
  // verdict, and each readiness state is pinned on both at once: the team that can dispatch, the
  // teams that cannot, the teams whose host facts are missing, and the files something refused.
  const allBlank = () => createStarterTeam();
  const configured = () => {
    const team = createStarterTeam();
    team.lead.agent = "pi";
    team.members[0]!.agent = "claude";
    return team;
  };
  const leadOnly = () => {
    const team = createStarterTeam();
    team.lead.agent = "pi";
    return team;
  };
  const duplicateName = () => {
    const team = createStarterTeam();
    team.lead.agent = "pi";
    team.members[0]!.agent = "pi";
    team.members[1]!.name = team.members[0]!.name;
    return team;
  };
  const installedHost = (): HostFacts => ({
    installedAgents: ["pi", "claude", "antigravity", "codex"],
    modelListing: () => ({ state: "unlistable" }),
    effortsFor: () => "unknown",
  });
  const emptyHost = (): HostFacts => ({
    installedAgents: [],
    modelListing: () => ({ state: "unlistable" }),
    effortsFor: () => "unknown",
  });
  const noHost = () => ({ reason: "this test asked no host" });
  const askedHost = (): { host?: HostFacts; reason?: string } => ({ host: installedHost() });
  const failedHost = (): { host?: HostFacts; reason?: string } => ({ reason: "the host command exited 1" });
  const refusedHost = (): { host?: HostFacts; reason?: string } => ({ host: emptyHost() });
  const scenarios: readonly {
    name: string;
    team: () => TeamFile;
    argv: readonly string[];
    hostFacts: () => { host?: HostFacts; reason?: string };
    expect: "clean" | "not clean" | "not verified" | "refused";
  }[] = [
    { name: "every agent blank, no host asked", team: allBlank, argv: [], hostFacts: noHost, expect: "not clean" },
    { name: "every agent blank, host asked", team: allBlank, argv: ["--host"], hostFacts: askedHost, expect: "not clean" },
    { name: "lead and one member set, host asked", team: configured, argv: ["--host"], hostFacts: askedHost, expect: "clean" },
    { name: "lead set, every switched-on member blank", team: leadOnly, argv: [], hostFacts: noHost, expect: "not clean" },
    { name: "configured, host never asked", team: configured, argv: [], hostFacts: noHost, expect: "not verified" },
    { name: "configured, host could not answer", team: configured, argv: ["--host"], hostFacts: failedHost, expect: "not verified" },
    { name: "an agent the host does not have", team: configured, argv: ["--host"], hostFacts: refusedHost, expect: "refused" },
    { name: "a file the save gate refuses", team: duplicateName, argv: [], hostFacts: noHost, expect: "refused" },
  ];
  for (const scenario of scenarios) {
    const each = harness({ team: `${JSON.stringify(scenario.team(), null, 2)}\n` });
    const { text, answer, verdict } = await readiness(each, scenario.argv, { hostFacts: scenario.hostFacts });
    const said = (claim: string): string => `${scenario.name}: ${claim}\n${text.out}`;
    if (scenario.expect === "clean") {
      assert.equal(text.code, EXIT_OK, said("a dispatchable team refuses nothing"));
      assert.equal(verdict, "is clean", said("the screen's verdict"));
      assert.equal(answer.clean, true, said("--json claims clean where the screen does"));
      assert.equal(answer.dispatch.runnable, true, said("--json holds the same runnability claim"));
    } else if (scenario.expect === "not clean") {
      assert.equal(text.code, EXIT_OK, said("a dead team is well-formed and refuses nothing"));
      assert.ok(verdict?.startsWith("is not clean: "), said(`the screen withholds clean, got ${String(verdict)}`));
      assert.equal(answer.clean, false, said("--json withholds the clean claim"));
      assert.equal(answer.dispatch.runnable, false, said("a known gap blocks dispatch rather than leaving it open"));
    } else if (scenario.expect === "not verified") {
      assert.equal(text.code, EXIT_OK, said("a rule never answered cannot fail the file"));
      assert.ok(verdict?.startsWith("is not verified: "), said(`the screen withholds runnability, got ${String(verdict)}`));
      assert.equal(answer.clean, false, said("--json withholds the clean claim over an unanswered host"));
      assert.equal(answer.dispatch.runnable, null, said("an unanswered host leaves runnability unknown"));
      assert.ok(answer.unverified.length > 0, said("the verdict's not-verified rests on rules the list names"));
    } else {
      assert.equal(text.code, EXIT_INVALID, said("a finding refuses the file"));
      assert.equal(verdict, undefined, said("a refused file is handed no verdict line"));
      assert.equal(answer.clean, false, said("--json withholds the clean claim over a refusal"));
      assert.equal(answer.dispatch.runnable, false, said("a refused file dispatches nobody"));
      assert.ok(answer.issues.length > 0, said("the refusal the screen reports is in the object too"));
    }
    // Parity stated once, in the direction a caller actually reads: the object may claim clean only
    // where the screen said the words.
    assert.equal(answer.clean, verdict === "is clean", said("the two surfaces disagree over the verdict"));
    each.tree.remove();
  }
});

test("show prints the file's own bytes, and --json the team the validator read", async () => {
  const each = harness();
  const raw = await each.run(["show", "--file", each.target]);
  assert.equal(raw.code, EXIT_OK, raw.err);
  assert.equal(raw.out, each.bytes(), "what comes back is what is on disk, key order and all");
  assert.match(raw.err, /review\.team\.json \(argument\)/, "which file was read is a status line, not file content");

  const parsed = await each.run(["show", "--file", each.target, "--json"]);
  const team = JSON.parse(parsed.out) as { members: { name: string }[] };
  assert.deepEqual(team.members.map((member) => member.name), ["Engineer", "Reviewer"]);
  each.tree.remove();
});

test("create --preset writes a team that reads back valid and records where it came from", async () => {
  const each = harness();
  const into = join(each.tree.dir, "new/team.team.json");
  const dry = await each.run(["create", "--preset", "starter-five", "--file", into]);
  assert.equal(dry.code, EXIT_OK, dry.err);
  assert.equal(each.fs.writes().filter((record) => record.path === into).length, 0, "a dry run creates nothing");

  const wrote = await each.run(["create", "--preset", "starter-five", "--file", into, "--yes"]);
  assert.equal(wrote.code, EXIT_OK, wrote.err);
  const written = JSON.parse(each.bytes(into)) as { preset?: { id: string }; members: unknown[] };
  assert.equal(written.preset?.id, "starter-five", "a preset team says so, the way the panel's import does");
  assert.ok(Array.isArray(written.members) && written.members.length > 0);
  each.tree.remove();
});

test("create names its source exactly once, and its target always", async () => {
  const each = harness();
  assert.equal((await each.run(["create", "--file", join(each.tree.dir, "x.team.json")])).code, EXIT_REFUSED);
  assert.equal(
    (await each.run(["create", "--preset", "starter-five", "--from", each.target, "--file", join(each.tree.dir, "x.team.json")])).code,
    EXIT_REFUSED,
  );
  const unnamed = await each.run(["create", "--preset", "starter-five"]);
  assert.equal(unnamed.code, EXIT_REFUSED);
  assert.match(unnamed.err, /create names its target with --file; nothing was written/);
  each.tree.remove();
});

test("help and --help print the usage text on stdout and exit 0", async () => {
  // The blind test's first move was `$CLI --help`, and it came back as an unknown-verb refusal.
  // Help is an answer, so it goes to stdout at exit 0: a person piping it to a pager, or a script
  // checking it, must not read the help of a working command as the command having failed.
  const each = harness();
  for (const spelling of ["--help", "-h", "help"]) {
    const run = await each.run([spelling]);
    assert.equal(run.code, EXIT_OK, `${spelling} must succeed: ${run.err}`);
    assert.equal(run.err, "", `${spelling} answers on stdout, not stderr`);
    for (const verb of VERBS) assert.match(run.out, new RegExp(`\\b${verb}\\b`), `${spelling} never mentions the verb ${verb}`);
    assert.match(run.out, /--yes/, `${spelling} never says how a write is confirmed`);
    assert.match(run.out, /exit 0/, `${spelling} never says what the codes mean`);
    assert.match(run.out, /! a line/, `${spelling} never explains the report marks`);
  }
  each.tree.remove();
});

test("the usage text names every verb and every flag the parser actually accepts", async () => {
  // Help written out by hand is help that goes on listing a flag after the flag has been renamed.
  // This reads the same tables `parseCommand` reads, so the text drifts only by failing here.
  const each = harness();
  const run = await each.run(["--help"]);
  // A flag is named by either spelling, exactly as `canonicalFlag` accepts either: the usage text
  // writes `--team-name` and the file and the parser both know `--teamName`. Pinning one spelling
  // would fail a rewording rather than the drift this is here for.
  const mentions = (name: string): RegExp => {
    const folded = name.replace(/-/g, "").toLowerCase();
    const body = [...folded].map((ch) => `${ch}-*`).join("");
    return new RegExp(`--${body}\\b`, "i");
  };
  for (const flag of ["file", "yes", "json", "host", "index", "preset", "from", "teamName", "list"]) {
    assert.match(run.out, mentions(flag), `the parser takes --${flag} and the usage text does not mention it`);
  }
  for (const field of ["agent", "model", "effort", "whenToUse", "notFor", "instructions", "writes", "folders", "selection", "enabled"]) {
    assert.match(run.out, mentions(field), `a member verb takes --${field} and the usage text does not mention it`);
  }
  each.tree.remove();
});


test("the usage text sends the reader to the documented wrapper, never to a bare orca", async () => {
  // Help is what a person follows when nothing else is on screen, so the command it names has to be
  // the command this repository documents. A bare `orca` is the screen reader on Linux, and it is
  // not the executable the plugin resolves (D19), so help that told a person to type it would teach
  // a mistake whose only symptom is a host that appears to have no agents at all.
  const each = harness();
  const help = (await each.run(["--help"])).out;
  assert.doesNotMatch(help, /(^|[\s`])orca\s+agent\b/, "the help tells the reader to run a bare `orca`");
  assert.match(
    help,
    /sh dev\/orca-cli\.sh agent installed --json/,
    "the help does not name the wrapper the README and dev/orca-cli.sh document",
  );
  // The same rule over every string the module can print, not only the help: a refusal is read just
  // as literally, and a command named in one is a command a person types.
  const source = readFileSync(fileURLToPath(new URL("../src/cli/team-cli.ts", import.meta.url)), "utf8");
  assert.doesNotMatch(
    source,
    /(^|[\s`"'(])orca\s+(agent|plugin|orchestration|repo|worktree|terminal)\b/,
    "the CLI tells a reader to run a bare `orca` in some string other than the help",
  );
  each.tree.remove();
});
test("create --list names the shipped presets without an error and writes nothing", async () => {
  // The tester had to pass `--preset bogus` to make an error enumerate the presets. Listing them
  // is not an error to recover from, so it answers on its own, at exit 0, with nothing written.
  const each = harness();
  const run = await each.run(["create", "--list"]);
  assert.equal(run.code, EXIT_OK, `listing presets must not be a failure: ${run.err}`);
  assert.equal(run.err, "", "the list is an answer, not a refusal");
  for (const preset of PRESETS) {
    assert.match(run.out, new RegExp(`\\b${preset.id}\\b`), `create --list omits the shipped preset ${preset.id}`);
  }
  assert.match(run.out, /nothing was written/);
  assert.deepEqual(each.fs.writes(), [], "create --list wrote nothing anywhere");
  assert.equal(each.bytes(), validTeamText(), "create --list left the existing file's bytes alone");
  each.tree.remove();
});

test("create --list answers with no --file and no --yes, and still writes nothing", async () => {
  const fs = recordingWriteFs();
  const each = harness({ writeFs: fs });
  const run = await each.run(["create", "--list"]);
  assert.equal(run.code, EXIT_OK, run.err);
  assert.deepEqual(fs.writes(), [], "the preset list is not a write");
  each.tree.remove();
});

test("create says where the team file it wrote lives and how the next command finds it", async () => {
  // The tester got the file's location out of an error string naming AGENT_PROFILES_TEAM and the
  // walk-up. `create` is the moment a first-time person is asking, so it says it unprompted.
  const each = harness();
  const target = join(each.tree.dir, "fresh", "my-team.team.json");
  const run = await each.run(["create", "--preset", "starter-five", "--file", target, "--yes"]);
  assert.equal(run.code, EXIT_OK, run.err);
  assert.match(run.out, /created .*my-team\.team\.json/);
  assert.match(run.out, /A new team file goes at the root of the folder the lead works from/);
  assert.match(run.out, /AGENT_PROFILES_TEAM/, "it names the host-wide way to point at one file");
  assert.match(run.out, /\.team\.json/, "it names the suffix the resolver looks for");
  assert.match(run.out, new RegExp(escapeRegExp(each.tree.dir)), "it names the directory it is speaking about");
  each.tree.remove();
});

test("the usage text says where a team file lives, not only the no-file refusal", async () => {
  const each = harness();
  const run = await each.run(["--help"]);
  // All five, not one of them: the walk-up is the step a person's first file is actually found by,
  // and a help text that quietly loses it sends them to put the file somewhere the next command
  // cannot read back. Each phrase is the one teamLocationSteps states for that step.
  for (const step of [
    "--file <path> names it outright",
    "the file opened from the panel's Team file box",
    "AGENT_PROFILES_TEAM, the host-wide current team",
    "beside the running file itself",
    "the nearest *.team.json at or above the working directory",
  ]) {
    assert.ok(run.out.includes(step), `the usage text omits the resolution step: ${step}`);
  }
  each.tree.remove();
});
test("create never overwrites a file that is already there", async () => {
  const each = harness();
  const before = each.bytes();
  const run = await each.run(["create", "--preset", "starter-five", "--file", each.target, "--yes"]);
  assert.equal(run.code, EXIT_REFUSED);
  assert.match(run.err, /already exists; create never overwrites/);
  assert.equal(each.bytes(), before, "the existing team is untouched");
  each.tree.remove();
});

test("a create refuses a file that appeared after the command looked, and leaves it alone", async () => {
  const each = harness();
  const into = join(each.tree.dir, "race/team.team.json");
  const sentinel = "written by somebody else while the command was deciding\n";
  let looked = false;
  // The race, forced rather than waited for: the outsider's file comes into existence at the
  // exact moment the command asks whether the name is free, and that one look is answered
  // "free". Everything after the injection is the real filesystem, so the sequence is fixed -
  // a check that said absent, a real file appearing, then the write - with nothing scheduled
  // and nothing to lose. Before the exclusive create this renamed over the sentinel and
  // reported success; now the write itself meets the name taken.
  const raced: WriteFs = {
    ...nodeWriteFs,
    exists(path) {
      if (path === into && !looked) {
        looked = true;
        nodeWriteFs.mkdir(dirname(into));
        writeFileSync(into, sentinel);
        return false;
      }
      return nodeWriteFs.exists(path);
    },
  };
  const run = await each.run(["create", "--preset", "starter-five", "--file", into, "--yes"], { writeFs: raced });
  assert.equal(run.code, EXIT_REFUSED, `${run.out}\n${run.err}`);
  assert.match(run.err, /already exists; create never overwrites/);
  assert.doesNotMatch(run.out, /created /, "a refused create does not report a file created");
  assert.equal(readFileSync(into, "utf8"), sentinel, "the create overwrote a file that appeared after its check");
  each.tree.remove();
});

test("a created team file gets the mode an ordinary write gives it", async () => {
  const each = harness();
  const into = join(each.tree.dir, "mode/team.team.json");
  const run = await each.run(["create", "--preset", "starter-five", "--file", into, "--yes"]);
  assert.equal(run.code, EXIT_OK, run.err);
  // The exclusive create asks for 0o600 because it also serves temp files; a team file a
  // person shares through git is not one of those.
  assert.equal(statSync(into).mode & 0o777, 0o644);
  each.tree.remove();
});

// A create can fail where a disk fails, and the moments leave different files behind: a refused
// open, a write thrown partway, a write thrown after every byte, and the mode step after the bytes.
// Each test drives the real `create` with the failure injected at that moment and then reads both
// what the command printed and what the path holds. The bugs these guard against were a create that
// had already written bytes reporting that nothing was written, an entry standing in the path
// reported as an empty path, a create that chmodded somebody else's file through a name that had
// been pointed at it, and a refusal that named the problem but not the way out.

test("a create whose bytes landed and then failed says the bytes there are not the ones it promised", async () => {
  const each = harness();
  const into = join(each.tree.dir, "halfway/team.team.json");
  const writer = faultedCreateFs(into, { at: "write", keep: "partial", message: "No space left on device", code: "ENOSPC" });

  const run = await each.run(["create", "--preset", "starter-five", "--file", into, "--yes"], { writeFs: writer });

  assert.equal(run.code, EXIT_REFUSED, `${run.out}\n${run.err}`);
  assert.ok(
    run.err.includes(`${into} holds bytes that are not the ones this command promised, and the create failed (No space left on device). This command wrote some bytes and then failed, and has not touched that file. Remove ${into}, or create the team under another name, and run create again`),
    `the command did not say what the path holds, and give the way out: ${run.err}`,
  );
  assert.doesNotMatch(
    run.err,
    /nothing was written|already exists|left exactly as it is|an incomplete file|Nothing stands at the path/,
    `the command described an untouched file, an empty path, or a shape it had not read: ${run.err}`,
  );
  // What the command would have written, from the same command writing it successfully next
  // door: the leftover has to be the beginning of exactly that, and shorter than it.
  const whole = join(each.tree.dir, "whole/team.team.json");
  const done = await each.run(["create", "--preset", "starter-five", "--file", whole, "--yes"]);
  assert.equal(done.code, EXIT_OK, done.err);
  const left = statSync(into).size;
  assert.ok(left > 0 && left < statSync(whole).size, `the file on the disk is not the partial one the command described: ${String(left)} bytes`);
  assert.equal(readFileSync(into, "utf8"), readFileSync(whole, "utf8").slice(0, left), "the bytes left behind are not the start of the team the command was writing");
  assert.ok(!writer.records.some((record) => record.op === "remove" && record.path === into), "the command deleted a file at the target, which a create may never do");
  each.tree.remove();
});

test("a create that landed every byte and then failed leaves the complete file and says it wrote", async () => {
  const each = harness();
  const into = join(each.tree.dir, "fsync/team.team.json");
  const writer = faultedCreateFs(into, { at: "write", keep: "all", message: "fsync failed", code: "EIO" });

  const run = await each.run(["create", "--preset", "starter-five", "--file", into, "--yes"], { writeFs: writer });

  assert.equal(run.code, EXIT_REFUSED, `${run.out}\n${run.err}`);
  assert.ok(
    run.err.includes(`${into} holds exactly the bytes this command was going to write, and the create failed (fsync failed). This command does not delete a file by name, so it is still there. Remove ${into}, or create the team under another name, and run create again`),
    `the command did not say its bytes reached the file, or give the way out: ${run.err}`,
  );
  assert.doesNotMatch(
    run.err,
    /nothing was written|already exists|was removed, so nothing stands/,
    `the command called a write it did no write, or claimed a cleanup: ${run.err}`,
  );
  assert.ok(statSync(into).size > 100, "the complete team file the create wrote is not on the disk");
  assert.ok(!writer.records.some((record) => record.op === "remove" && record.path === into), "the command removed the file it had just written, from under the person's feet");
  each.tree.remove();
});

test("a create that could not set the mode says the file is there, the bytes are, and the bits are not", async () => {
  const each = harness();
  const into = join(each.tree.dir, "perm/team.team.json");
  const writer = faultedCreateFs(into, { at: "mode", message: "Operation not permitted", code: "EPERM" });

  const run = await each.run(["create", "--preset", "starter-five", "--file", into, "--yes"], { writeFs: writer });

  assert.equal(run.code, EXIT_REFUSED, `${run.out}\n${run.err}`);
  assert.match(run.err, /holds exactly the bytes this command was going to write/, `the command did not say the team is on the disk: ${run.err}`);
  assert.ok(run.err.includes(`Remove ${into}, or create the team under another name`), `the refusal named the problem and left the person to find the fix: ${run.err}`);
  assert.ok(statSync(into).size > 100, "the complete team file the create wrote is not on the disk");
  // The mode goes on the descriptor, so a create that fails at that step leaves the private bits
  // the file was opened with, and the answer may not imply the person is holding a shared file.
  assert.equal(statSync(into).mode & 0o777, 0o600, "the mode the failed step never set is reported as set");
  each.tree.remove();
});

test("a create sets the mode on the file it opened, not on whatever the name points at afterwards", async () => {
  const each = harness();
  const into = join(each.tree.dir, "symlink/team.team.json");
  const victim = join(each.tree.dir, "symlink/someone-elses-notes.txt");
  mkdirSync(join(each.tree.dir, "symlink"), { recursive: true });
  // The Reviewer's symlink: the create succeeds, and in the moment before it returns the name is
  // replaced with a link to somebody else's file. A mode step that looked the name up again would
  // follow that link and make a private file readable, changing a file this command never made.
  writeFileSync(victim, "a person's private notes\n", { mode: 0o600 });
  chmodSync(victim, 0o600);
  const real = recordingWriteFs();
  const writer: RecordingWriteFs = {
    ...real,
    createExclusive(p, data, mode) {
      real.createExclusive(p, data, mode);
      if (p === into) {
        unlinkSync(p);
        symlinkSync(victim, p);
      }
    },
  };

  const run = await each.run(["create", "--preset", "starter-five", "--file", into, "--yes"], { writeFs: writer });

  assert.equal(statSync(victim).mode & 0o777, 0o600, `the command changed the mode of a file it did not make: ${(statSync(victim).mode & 0o777).toString(8)}`);
  assert.ok(lstatSync(into).isSymbolicLink(), "the name is not the link the rival put there, so this test is not measuring the swap");
  assert.ok(
    !writer.records.some((record) => record.op === "chmod"),
    `a create that names files after the open chmods by pathname, and that is the bug: ${JSON.stringify(writer.records)}`,
  );
  assert.ok(!writer.records.some((record) => record.op === "remove"), `the command removed an entry it did not make: ${JSON.stringify(writer.records)}`);
  assert.doesNotMatch(
    run.err,
    /the file this command opened|its own file|the file it made/,
    `the command claimed the file at the name is its own: ${run.err}`,
  );
  each.tree.remove();
});

test("a create that finds a directory in the path says it could not read the entry, not that the path is empty", async () => {
  const each = harness();
  const into = join(each.tree.dir, "directory/team.team.json");
  const writer = faultedCreateFs(into, {
    at: "write",
    keep: "partial",
    message: "No space left on device",
    code: "ENOSPC",
    after: (at) => {
      unlinkSync(at);
      mkdirSync(at);
    },
  });

  const run = await each.run(["create", "--preset", "starter-five", "--file", into, "--yes"], { writeFs: writer });

  assert.equal(run.code, EXIT_REFUSED, `${run.out}\n${run.err}`);
  assert.ok(lstatSync(into).isDirectory(), "the directory did not stay in the path, so this test is not measuring an unreadable entry");
  assert.ok(
    run.err.includes(`${into} holds an entry this command could not read, and the create failed (No space left on device). This command has not touched it. Remove ${into}, or create the team under another name, and run create again`),
    `the command did not say the entry is there and unreadable, or give the way out: ${run.err}`,
  );
  assert.doesNotMatch(run.err, /Nothing stands at the path|was not created/, `a directory standing in the path was reported as an empty path: ${run.err}`);
  each.tree.remove();
});

test("a create that finds a dangling link in the path says it could not read the entry", async () => {
  const each = harness();
  const into = join(each.tree.dir, "dangling/team.team.json");
  const writer = faultedCreateFs(into, {
    at: "write",
    keep: "partial",
    message: "No space left on device",
    code: "ENOSPC",
    after: (at) => {
      unlinkSync(at);
      symlinkSync(join(each.tree.dir, "dangling/nothing-there"), at);
    },
  });

  const run = await each.run(["create", "--preset", "starter-five", "--file", into, "--yes"], { writeFs: writer });

  assert.equal(run.code, EXIT_REFUSED, `${run.out}\n${run.err}`);
  assert.ok(lstatSync(into).isSymbolicLink(), "the link did not stay in the path, so this test is not measuring an unreadable entry");
  assert.match(run.err, /holds an entry this command could not read/, `a link standing in the path was not reported as one: ${run.err}`);
  assert.ok(run.err.includes(`Remove ${into}, or create the team under another name`), `the refusal named the problem and left the person to find the fix: ${run.err}`);
  each.tree.remove();
});

test("every answer that leaves a file behind names the path, says what to do, and claims nothing it cannot know", async () => {
  const cases: { readonly name: string; readonly fault: CreateFault }[] = [
    { name: "halfway", fault: { at: "write", keep: "partial", message: "No space left on device", code: "ENOSPC" } },
    { name: "fsync", fault: { at: "write", keep: "all", message: "fsync failed", code: "EIO" } },
    { name: "perm", fault: { at: "mode", message: "Operation not permitted", code: "EPERM" } },
    {
      name: "unreadable",
      fault: { at: "write", keep: "partial", message: "No space left on device", code: "ENOSPC", after: (at) => void (unlinkSync(at), mkdirSync(at)) },
    },
  ];
  for (const each of cases) {
    const harnessFor = harness();
    const into = join(harnessFor.tree.dir, `${each.name}/team.team.json`);
    const run = await harnessFor.run(["create", "--preset", "starter-five", "--file", into, "--yes"], {
      writeFs: faultedCreateFs(into, each.fault),
    });
    assert.equal(run.code, EXIT_REFUSED, `${each.name}: ${run.out}\n${run.err}`);
    assert.ok(run.err.includes(into), `${each.name}: the answer did not name the path: ${run.err}`);
    assert.ok(
      run.err.includes(`Remove ${into}, or create the team under another name`),
      `${each.name}: the answer named the problem and left the person to find the fix: ${run.err}`,
    );
    // No answer may say which file the name points at, or call bytes it never promised an
    // unfinished version of its own.
    assert.doesNotMatch(run.err, /the file this command opened|its own file|the file it made/, `${each.name}: the answer claimed a file is the command's own: ${run.err}`);
    assert.doesNotMatch(run.err, /incomplete/, `${each.name}: the answer called bytes it never promised incomplete: ${run.err}`);
    harnessFor.tree.remove();
  }
});

test("a create reads the file back and says it reads back with the bytes it was given", async () => {
  const each = harness();
  const into = join(each.tree.dir, "readback/team.team.json");

  const run = await each.run(["create", "--preset", "starter-five", "--file", into, "--yes"]);

  assert.equal(run.code, EXIT_OK, `${run.out}\n${run.err}`);
  assert.ok(
    run.out.includes(`agent-profiles: created ${into}, and it reads back with the bytes that were written to it`),
    `the success line claimed the create without saying the file was read back: ${run.out}`,
  );
  assert.ok(statSync(into).size > 100, "the file the command read back as written is not on the disk");
  each.tree.remove();
});

test("a create whose name is swapped between the write and the read says it did not read back, and touches nobody's file", async () => {
  const each = harness();
  const into = join(each.tree.dir, "swap/team.team.json");
  const rival = join(each.tree.dir, "swap/someone-elses.team.json");
  mkdirSync(join(each.tree.dir, "swap"), { recursive: true });
  // The rival file exists under its own name before the command runs, and the swap gives the team
  // file's name to it once the exclusive create has returned. "Created" stays true of the open;
  // the read-back is the only look at what the name holds now, and a person who reads the success
  // line believes a team file is standing there.
  writeFileSync(rival, "not the team this command wrote\n", { mode: 0o600 });
  const real = recordingWriteFs();
  const writer: RecordingWriteFs = {
    ...real,
    createExclusive(p, data, mode) {
      real.createExclusive(p, data, mode);
      if (p === into) {
        unlinkSync(p);
        linkSync(rival, p);
      }
    },
  };

  const run = await each.run(["create", "--preset", "starter-five", "--file", into, "--yes"], { writeFs: writer });

  assert.equal(run.code, EXIT_REFUSED, `${run.out}\n${run.err}`);
  assert.ok(!run.out.includes(`created ${into}, and it reads back`), `the command printed a plain success for a file it could not verify: ${run.out}`);
  assert.ok(
    run.err.includes(`${into} was created and does not hold the bytes this command wrote. This command does not delete a file by name, so whatever stands at the path is still there. Remove ${into}, or create the team under another name, and run create again`),
    `the command did not say the read-back failed, or give the way out: ${run.err}`,
  );
  assert.equal(readFileSync(rival, "utf8"), "not the team this command wrote\n", "the command changed the file under its own name");
  assert.equal(readFileSync(into, "utf8"), "not the team this command wrote\n", "the command removed the rival from the team file's name");
  assert.ok(!writer.records.some((record) => record.op === "remove"), `the command removed an entry it did not make: ${JSON.stringify(writer.records)}`);
  each.tree.remove();
});

test("a create does not read a team file back through a link somebody else put in its place", async () => {
  const each = harness();
  const into = join(each.tree.dir, "linked/team.team.json");
  const victim = join(each.tree.dir, "linked/someone-elses-notes.txt");
  mkdirSync(join(each.tree.dir, "linked"), { recursive: true });
  // Bytes the command would have written, taken from the same command writing one successfully
  // next door. A read that follows the name would find exactly these bytes behind the link and
  // call the create verified; the entry question, asked without following anything, is what stops
  // a file nobody made from being read as the team file.
  const whole = join(each.tree.dir, "whole/team.team.json");
  assert.equal((await each.run(["create", "--preset", "starter-five", "--file", whole, "--yes"])).code, EXIT_OK);
  const intended = readFileSync(whole, "utf8");
  writeFileSync(victim, intended, { mode: 0o600 });
  const real = recordingWriteFs();
  const writer: RecordingWriteFs = {
    ...real,
    createExclusive(p, data, mode) {
      real.createExclusive(p, data, mode);
      if (p === into) {
        unlinkSync(p);
        symlinkSync(victim, p);
      }
    },
  };

  const run = await each.run(["create", "--preset", "starter-five", "--file", into, "--yes"], { writeFs: writer });

  assert.equal(run.code, EXIT_REFUSED, `${run.out}\n${run.err}`);
  assert.ok(!run.out.includes(`created ${into}, and it reads back`), `a link was read as the created team file: ${run.out}`);
  assert.ok(
    run.err.includes(`${into} was created and nothing readable stands at it now, so this command cannot say what is there. This command removes nothing. Remove ${into} if it is still there, or create the team under another name, and run create again`),
    `the command trusted the bytes behind a link: ${run.err}`,
  );
  assert.equal(readFileSync(victim, "utf8"), intended, "the command changed the file the link led to");
  each.tree.remove();
});

test("create --from keeps the copied team's bytes and its key order, and renames only the team", async () => {
  const each = harness();
  const into = join(each.tree.dir, "copied.team.json");
  const run = await each.run(["create", "--from", each.target, "--file", into, "--team-name", "Copied team", "--yes"]);
  assert.equal(run.code, EXIT_OK, run.err);
  const source = JSON.parse(each.bytes()) as Record<string, unknown>;
  const copy = JSON.parse(each.bytes(into)) as Record<string, unknown>;
  assert.deepEqual(copy["members"], source["members"], "the members come across unchanged");
  assert.deepEqual(
    Object.keys(copy as Record<string, unknown>),
    Object.keys(source as Record<string, unknown>),
    "the copied file keeps the source's own key order rather than the schema's",
  );
  assert.equal((copy["team"] as { name: string }).name, "Copied team");
  each.tree.remove();
});

test("member add writes a member with exactly the fields that were named", async () => {
  const each = harness();
  const run = await each.run([
    "member", "add", "Planner",
    "--agent", "pi",
    "--whenToUse", "Breaks the work into steps and names the order to do them in.",
    "--writes", "false",
    "--model", "local-model",
    "--not-for", "Writing the code it planned.",
    "--file", each.target,
    "--yes",
  ]);
  assert.equal(run.code, EXIT_OK, `${run.out}\n${run.err}`);
  const members = (JSON.parse(each.bytes())["members"] as Record<string, unknown>[]) ?? [];
  const added = members[2] ?? {};
  assert.deepEqual(Object.keys(added), ["name", "whenToUse", "notFor", "agent", "model", "writes"]);
  assert.equal(added["name"], "Planner");
  assert.equal(added["writes"], false);
  assert.equal(members.length, 3);
  each.tree.remove();
});

test("member add refuses without the fields a member cannot be without", async () => {
  const each = harness();
  for (const argv of [
    ["member", "add", "Planner", "--whenToUse", "Plans the work in a fixed order.", "--writes", "false"],
    ["member", "add", "Planner", "--agent", "pi", "--writes", "false"],
    ["member", "add", "Planner", "--agent", "pi", "--whenToUse", "Plans the work in a fixed order."],
  ]) {
    const run = await each.run([...argv, "--file", each.target, "--yes"]);
    assert.equal(run.code, EXIT_REFUSED, `member add accepted ${argv.join(" ")}:\n${run.out}`);
    const missing = !argv.includes("--agent") ? "agent" : !argv.includes("--whenToUse") ? "whenToUse" : "writes";
    assert.match(run.err, new RegExp(`member add needs --${missing}`));
  }
  assert.equal(each.fs.writes().length, 0, "a refused add wrote nothing at all");
  each.tree.remove();
});

test("member set touches one field and leaves every other byte of the file alone", async () => {
  const each = harness();
  const before = each.bytes();
  const run = await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", each.target, "--yes"]);
  assert.equal(run.code, EXIT_OK, `${run.out}\n${run.err}`);
  const after = each.bytes();
  const changed = after
    .split("\n")
    .map((line, at) => ({ line, at }))
    .filter((each2) => each2.line !== (before.split("\n")[each2.at] ?? ""));
  assert.equal(changed.length, 1, `one line changed, not a rewrite:\n${changed.map((each2) => each2.line).join("\n")}`);
  assert.match(changed[0]?.line ?? "", /"model": "another-model"/);
  each.tree.remove();
});

test("member set names an optional field empty to clear it, and leaves required ones to the validator", async () => {
  const each = harness();
  const cleared = await each.run(["member", "set", "Reviewer", "--not-for", "", "--file", each.target, "--yes"]);
  assert.equal(cleared.code, EXIT_OK, cleared.err);
  const reviewer = (JSON.parse(each.bytes())["members"] as Record<string, unknown>[])[1] ?? {};
  assert.ok(!("notFor" in reviewer), "naming an optional field empty deletes the key rather than storing an empty string");

  const blanked = await each.run(["member", "set", "Reviewer", "--whenToUse", "", "--file", each.target, "--yes"]);
  assert.equal(blanked.code, EXIT_INVALID, "a member without a whenToUse is not a member the lead can choose");
  each.tree.remove();
});

test("member set with no field is a refusal, not a save", async () => {
  const each = harness();
  const run = await each.run(["member", "set", "Reviewer", "--file", each.target, "--yes"]);
  assert.equal(run.code, EXIT_REFUSED);
  assert.match(run.err, /names no field to change/);
  assert.equal(each.fs.writes().length, 0);
  each.tree.remove();
});

test("member remove takes the member out and revalidates what is left", async () => {
  const each = harness();
  const run = await each.run(["member", "remove", "Reviewer", "--file", each.target, "--yes"]);
  assert.equal(run.code, EXIT_OK, `${run.out}\n${run.err}`);
  const members = (JSON.parse(each.bytes())["members"] as { name: string }[]) ?? [];
  assert.deepEqual(members.map((member) => member.name), ["Engineer"]);
  each.tree.remove();
});

test("member disable hides a member and member enable brings it back by removing the key", async () => {
  const each = harness();
  const off = await each.run(["member", "disable", "Reviewer", "--file", each.target, "--yes"]);
  assert.equal(off.code, EXIT_OK, off.err);
  let reviewer = (JSON.parse(each.bytes())["members"] as Record<string, unknown>[])[1] ?? {};
  assert.equal(reviewer["enabled"], false, "disabled is written down, not deleted");

  each.clearBackups();
  const on = await each.run(["member", "enable", "Reviewer", "--file", each.target, "--yes"]);
  assert.equal(on.code, EXIT_OK, on.err);
  reviewer = (JSON.parse(each.bytes())["members"] as Record<string, unknown>[])[1] ?? {};
  assert.ok(!("enabled" in reviewer), "absent means enabled, so enabling deletes the key");
  each.tree.remove();
});

test("--enabled and member enable are the same operation, in both directions", async () => {
  const each = harness();
  const off = await each.run(["member", "set", "Reviewer", "--enabled", "false", "--file", each.target, "--yes"]);
  assert.equal(off.code, EXIT_OK, off.err);
  assert.equal(((JSON.parse(each.bytes())["members"] as Record<string, unknown>[])[1] ?? {})["enabled"], false);

  each.clearBackups();
  const on = await each.run(["member", "set", "Reviewer", "--enabled", "true", "--file", each.target, "--yes"]);
  assert.equal(on.code, EXIT_OK, on.err);
  assert.ok(!("enabled" in ((JSON.parse(each.bytes())["members"] as Record<string, unknown>[])[1] ?? {})));
  each.tree.remove();
});

test("lead set writes only the lead fields that were named", async () => {
  const each = harness();
  const run = await each.run(["lead", "set", "--agent", "pi", "--instructions", "Dispatch the smallest member that can do the work.", "--file", each.target, "--yes"]);
  assert.equal(run.code, EXIT_OK, `${run.out}\n${run.err}`);
  const lead = (JSON.parse(each.bytes())["lead"] as Record<string, unknown>) ?? {};
  assert.equal(lead["agent"], "pi");
  assert.equal(lead["instructions"], "Dispatch the smallest member that can do the work.");
  assert.equal(lead["name"], "Lead", "the fields nobody named keep their values");
  each.tree.remove();
});

// ------------------------------------------------------------------ the refusals

test("a folder holding two team files is refused by the CLI and by the server alike", async () => {
  const each = harness();
  each.tree.write("work/second.team.json", validTeamText({ team: { name: "Second team" } }));
  const run = await each.run(["validate"], { cwd: join(each.tree.dir, "work") });
  assert.equal(run.code, EXIT_REFUSED);
  assert.match(
    run.err,
    /holds more than one team file: review\.team\.json, second\.team\.json\. Name the file with --file; nothing was guessed and nothing was written\./,
  );

  // The same folder through the server's own entry into the same resolver: one rule, two
  // surfaces, and neither may pick a file.
  const server = resolveTeamSource({ argv: [], env: {}, serverDir: join(each.tree.dir, "nowhere"), cwd: join(each.tree.dir, "work"), readFs: realReadFs });
  assert.ok(!("path" in server), `the server must refuse the same folder: ${JSON.stringify(server)}`);
  assert.match((server as { error: string }).error, /holds more than one team file/);
  each.tree.remove();
});

test("a member name two members hold is refused by position, not guessed at", async () => {
  const team = validTeam();
  const members = team["members"] as Record<string, unknown>[];
  members[1] = { ...(members[1] ?? {}), "name": "Engineer" };
  const each = harness({ team: `${JSON.stringify(team, null, 2)}\n` });
  const run = await each.run(["member", "disable", "Engineer", "--file", each.target, "--yes"]);
  assert.equal(run.code, EXIT_REFUSED);
  assert.match(run.err, /Engineer is held by 2 members \(indexes 0, 1\)\. Name the member with --index/);
  assert.equal(each.fs.writes().length, 0);

  // Naming the position settles the ambiguity, and the run then does what it always does with a
  // proposal: ask the validator, which refuses this file because two members hold one name.
  const named = await each.run(["member", "disable", "Engineer", "--index", "1", "--file", each.target, "--yes"]);
  assert.equal(named.code, EXIT_INVALID, `${named.out}\n${named.err}`);
  assert.doesNotMatch(named.err, /Name the member with --index/, "the ambiguity refusal is gone once the position is named");
  assert.match(named.out, /used by another member/, "and the validator's own finding is what stops the write");
  assert.equal(each.fs.writes().length, 0);
  each.tree.remove();
});

test("a member nobody named is refused with the names the team does hold", async () => {
  const each = harness();
  const run = await each.run(["member", "set", "Doctor", "--model", "x", "--file", each.target, "--yes"]);
  assert.equal(run.code, EXIT_REFUSED);
  assert.match(run.err, /no member is named Doctor; the team holds: Engineer, Reviewer\. Nothing was written\./);
  assert.equal(each.fs.writes().length, 0);
  each.tree.remove();
});

test("an index outside the member list is refused", async () => {
  const each = harness();
  const run = await each.run(["member", "disable", "Reviewer", "--index", "9", "--file", each.target, "--yes"]);
  assert.equal(run.code, EXIT_REFUSED);
  assert.match(run.err, /there is no member at index 9; the team holds 2/);
  each.tree.remove();
});

test("a file that is not JSON is refused in the one sentence about it", async () => {
  const each = harness({ team: "{ not json\n" });
  const run = await each.run(["member", "set", "Reviewer", "--model", "x", "--file", each.target, "--yes"]);
  assert.equal(run.code, EXIT_REFUSED);
  assert.match(run.err, new RegExp(`${each.target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} is not valid JSON`));
  assert.equal(each.fs.writes().length, 0);
  each.tree.remove();
});

test("a file that is JSON but not a team is refused as what it is", async () => {
  const each = harness({ team: '{ "team": { "name": "Almost" } }\n' });
  const run = await each.run(["validate", "--file", each.target]);
  assert.equal(run.code, EXIT_REFUSED);
  assert.match(run.err, /is not readable as a team: /);
  each.tree.remove();
});

test("a target that is not there is refused, and says nothing was written", async () => {
  const each = harness();
  const missing = join(each.tree.dir, "work/gone.team.json");
  const run = await each.run(["member", "set", "Reviewer", "--model", "x", "--file", missing, "--yes"]);
  assert.equal(run.code, EXIT_REFUSED);
  assert.match(run.err, /there is no readable file at/);
  assert.equal(each.fs.writes().length, 0);
  each.tree.remove();
});

test("the read refusal is chosen by the failure's kind, never by its wording", async () => {
  // The three sentences `loadTeamFile` writes today happen to be tellable apart by their prose,
  // so a CLI that recognised them by matching that prose passes every case above and still
  // changes behaviour the first time one of those sentences is rephrased. Each input here wears
  // a different kind's words, which is the one thing the two approaches disagree about.
  const path = "/work/review.team.json";
  assert.equal(
    readRefusal({ ok: false, path, kind: "refused", failure: `there is no readable file at ${path}` }),
    `${path} is not readable as a team: there is no readable file at ${path}`,
    "a shape refusal is introduced as one even when its text reads like the missing-file case",
  );
  assert.equal(
    readRefusal({ ok: false, path, kind: "invalid", failure: "the roster is not JSON at all" }),
    "the roster is not JSON at all",
    "the JSON case passes its own words through, prefixless, whatever they say",
  );
  assert.equal(
    readRefusal({ ok: false, path, kind: "unreadable", failure: `${path} is not valid JSON: hand-written` }),
    `${path} is not valid JSON: hand-written`,
    "and so does the missing-file case",
  );
});

test("a proposal that fails the save gate is refused with or without --yes", async () => {
  for (const yes of [false, true]) {
    const each = harness();
    const argv = ["member", "set", "Reviewer", "--model", "", "--file", each.target];
    const run = yes ? await each.run([...argv, "--yes"]) : await each.run(argv);
    assert.equal(run.code, EXIT_INVALID, `exit code for --yes=${String(yes)}`);
    assert.match(run.out, /would not be a valid team:/, "the report lines are on stdout");
    assert.match(run.out, /effort/, "and they name the field that fails");
    assert.equal(each.fs.writes().length, 0, "an invalid file is never produced");
    each.tree.remove();
  }
});

test("a definite private locator in a field refuses the write", async () => {
  const each = harness();
  const run = await each.run(["member", "set", "Reviewer", "--instructions", `read ${HOST.home}/notes first`, "--file", each.target, "--yes"]);
  assert.equal(run.code, EXIT_REFUSED);
  assert.match(run.err, /refusing to write .*: members\.1\.instructions matches home directory; rewrite the field and run again\./);
  assert.equal(each.fs.writes().length, 0);
  each.tree.remove();
});

test("a possible match warns and lets the owner decide", async () => {
  const each = harness();
  const run = await each.run(["member", "set", "Reviewer", "--instructions", "ask for the api_key: alpha-9 value", "--file", each.target, "--yes"]);
  assert.equal(run.code, EXIT_OK, `${run.out}\n${run.err}`);
  assert.match(run.err, /warning: members\.1\.instructions may match/);
  each.tree.remove();
});

test("an unknown verb, flag or value is a usage refusal", async () => {
  const each = harness();
  assert.match((await each.run(["frobnicate"])).err, /unknown verb "frobnicate"/);
  assert.match((await each.run(["validate", "--colour", "red", "--file", each.target])).err, /validate has no --colour flag/);
  assert.match((await each.run(["member", "flip", "Reviewer", "--file", each.target])).err, /member has no "flip" action/);
  assert.match((await each.run(["member", "set", "Reviewer", "--selection", "sometimes", "--file", each.target])).err, /--selection must be one of auto, named-only/);
  assert.match((await each.run(["member", "set", "Reviewer", "--index", "one", "--file", each.target])).err, /needs a whole number/);
  for (const argv of [["validate", "extra"], ["show", "extra"], ["lead", "set", "extra"]]) {
    assert.equal((await each.run(argv)).code, EXIT_REFUSED, `${argv.join(" ")} was accepted`);
  }
  each.tree.remove();
});

// ------------------------------------------------------------------ the writes

test("a dry run prints the diff and writes nothing to the file", async () => {
  const each = harness();
  const before = each.bytes();
  const run = await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", each.target]);
  assert.equal(run.code, EXIT_OK, run.err);
  assert.match(run.out, /would write /);
  assert.match(run.out, /nothing was written; re-run with --yes/);
  assert.equal(each.bytes(), before, "the file is byte-for-byte what it was");
  const onto = each.fs.writes().filter((record) => record.path === each.target);
  assert.deepEqual(onto, [], `a dry run renamed onto the target: ${JSON.stringify(onto)}`);
  // The proposal reaches the diff process on standard input, so the run never holds a name of
  // its own beside the team file. A private temporary directory does not protect such a name
  // from another process running as the same user id, and the only ways out of a name the run
  // made are a delete by pathname or leaving the proposal's bytes on the disk.
  const scratch = each.fs.records.filter((record) => record.path.includes(".proposed-"));
  assert.deepEqual(scratch, [], `the run wrote a scratch copy of the proposal beside the team file: ${JSON.stringify(scratch)}`);
  const removals = each.fs.records.filter((record) => record.op === "remove");
  assert.deepEqual(removals, [], `the run removed a name by pathname: ${JSON.stringify(removals)}`);
  each.tree.remove();
});

test("the diff a dry run prints is the diff git was asked for", async () => {
  const each = harness();
  const asked: [string, string][] = [];
  const diff = (current: string, proposed: string): DiffResult => {
    asked.push([current, proposed]);
    return { kind: "diff", text: "--- a\n+++ b\n+hello from the diff\n" };
  };
  const run = await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", each.target], { diff });
  assert.equal(run.code, EXIT_OK, run.err);
  assert.match(run.out, /\+hello from the diff/, "whatever the runner returns is what is printed");
  assert.equal(asked.length, 1);
  assert.equal(asked[0]?.[0], each.target, "the file compared against is the team file the owner named");
  // What the diff process is handed is the proposal's own bytes. A path to a copy of them would
  // mean a file on the disk that this run then has some way to clear.
  const handed = asked[0]?.[1] ?? "";
  assert.match(handed, /"another-model"/, "the diff is handed the proposal's bytes, not a name for them");
  assert.doesNotMatch(handed, new RegExp(escapeRegExp(each.tree.dir)), "no path into the tree is handed over, so nothing is opened beside the team file");
  const proposed = JSON.parse(handed) as { members: { name: string; model?: string }[] };
  assert.ok(
    proposed.members.some((member) => member.name === "Reviewer" && member.model === "another-model"),
    "what is handed over is the proposed team file, parseable as the file the run would have written",
  );
  each.tree.remove();
});

test("when git cannot answer, the whole proposal is printed instead", async () => {
  const each = harness();
  let proposal = "";
  const run = await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", each.target], {
    diff: (_current, text) => {
      proposal = text;
      return { kind: "unavailable", reason: "this test's git is not there" };
    },
  });
  assert.match(run.err, /no diff available/);
  // What is printed is the whole proposal, not the one field the command moved: a print that
  // dropped every untouched field would still satisfy an assertion picking a line out of it.
  assert.ok(run.out.includes(proposal), "the entire proposed text is on stdout, so the owner can still read what was not shown as a diff");
  const wanted = JSON.parse(validTeamText()) as TeamFile;
  const reviewer = wanted.members.find((member) => member.name === "Reviewer");
  assert.ok(reviewer !== undefined, "the fixture holds the member this command edits");
  reviewer.model = "another-model";
  assert.deepEqual(
    JSON.parse(proposal),
    wanted,
    "the text handed to git and printed in its place is the whole file with one field moved, the lead, the team name and the other members included",
  );
  // A run whose diff cannot start still prints the whole proposal, and it still writes nothing:
  // the proposal reaches the diff process on standard input, so there is no copy of it beside the
  // team file for the run to clear by pathname.
  const left = readdirSync(dirname(each.target)).filter((name) => name.includes(".proposed-"));
  assert.deepEqual(left, [], `a diff that could not run left the proposal on the disk: ${left.join(", ")}`);
  const removals = each.fs.records.filter((record) => record.op === "remove");
  assert.deepEqual(removals, [], `a diff that could not run removed a name by pathname: ${JSON.stringify(removals)}`);
  each.tree.remove();
});

/**
 * The real `git`, started by this test rather than by the plugin's own runner.
 *
 * `runCli` vets every program it would execute while `APS_TESTING` is set and refuses the host's
 * `/usr/bin`, which is the right answer for a stand-in and a wall here: what has to be classified
 * is what git itself answers with when it cannot read a side, and a stand-in written by the same
 * hand that wrote the classifier cannot say what git does.
 */
function realGit(command: string, args: readonly string[], opts?: RunOptions): CliResult {
  const child = spawnSync(command, [...args], { input: opts?.input, encoding: "utf8" });
  return {
    exit: child.status,
    stdout: child.stdout ?? "",
    stderr: child.stderr ?? "",
    ...(child.error === undefined ? {} : { spawnError: String((child.error as { code?: unknown }).code ?? child.error) }),
  };
}

/**
 * The same real spawn on a machine with no git on it: an empty `PATH` resolves nothing, so the child
 * never starts. A stand-in cannot speak for this case either, because the question is what a spawn
 * answers with when there is no program to run.
 */
function realGitWithoutAPath(command: string, args: readonly string[], opts?: RunOptions): CliResult {
  const child = spawnSync(command, [...args], { input: opts?.input, encoding: "utf8", env: { PATH: "" } });
  return {
    exit: child.status,
    stdout: child.stdout ?? "",
    stderr: child.stderr ?? "",
    ...(child.error === undefined ? {} : { spawnError: String((child.error as { code?: unknown }).code ?? child.error) }),
  };
}

test("git that could not read a side is no diff, whatever its exit status said", async () => {
  const tree = tempTree("agent-profiles-cli-");
  const proposal = '{"team":{"name":"review"},"lead":{"name":"Lead","agent":"pi"},"members":[]}\n';
  try {
    // Real git, a current file that is not there: it exits 1, prints nothing on stdout and says
    // why on stderr. An exit of 1 alone cannot tell that from "these two sides differ".
    const missing = gitDiffRunner(realGit)(join(tree.dir, "gone.team.json"), proposal);
    assert.equal(missing.kind, "unavailable", `a side git could not read is not a preview of a change: ${JSON.stringify(missing)}`);
    if (missing.kind === "unavailable") {
      assert.match(missing.reason, /could not access|error/i, `git's own words travel to whoever reads them: ${missing.reason}`);
    }

    // Real git, a current file whose bytes are barred. Only a real filesystem answers this one,
    // and only for somebody who is not the superuser.
    if (typeof process.getuid === "function" && process.getuid() !== 0) {
      const barred = tree.write("work/barred.team.json", validTeamText());
      chmodSync(barred, 0o000);
      try {
        const unreadable = gitDiffRunner(realGit)(barred, proposal);
        assert.equal(unreadable.kind, "unavailable", `a file git cannot open is not an empty diff: ${JSON.stringify(unreadable)}`);
      } finally {
        chmodSync(barred, 0o644);
      }
    }

    // The answers the exit status really carries are still the answers it gives.
    const current = tree.write("work/current.team.json", validTeamText());
    assert.equal(gitDiffRunner(realGit)(current, proposal).kind, "diff", "a genuine difference is still shown as a diff");
    const identical = gitDiffRunner(realGit)(current, readFileSync(current, "utf8"));
    assert.equal(identical.kind, "diff", "both sides the same is git's own no-differences answer");
    if (identical.kind === "diff") assert.equal(identical.text, "", "and it arrives as an empty patch from an exit of 0");

    // A git that never started is no diff either. An empty `PATH` is what a machine with no git on
    // it looks like to a real spawn: the process never ran, so its empty stdout is not a patch of
    // nothing to approve and the answer has to name the missing program.
    const absent = gitDiffRunner(realGitWithoutAPath)(current, proposal);
    assert.equal(absent.kind, "unavailable", `a git that never started is not a preview: ${JSON.stringify(absent)}`);
    if (absent.kind === "unavailable") {
      assert.match(absent.reason, /ENOENT|did not run/, `and it says the program never started: ${absent.reason}`);
    }
  } finally {
    tree.remove();
  }
});

test("a target that vanishes before the preview prints the proposal whole and writes nothing", async () => {
  const each = harness();
  const original = each.bytes();
  let proposal = "";
  // The file goes after this run has read it and before it can show what it would change, which
  // is the moment git has one side and not the other.
  const vanish = {
    diff: (current: string, text: string) => {
      proposal = text;
      rmSync(current, { force: true });
      return gitDiffRunner(realGit)(current, text);
    },
  };
  const dry = await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", each.target], vanish);
  assert.match(dry.err, /no diff available/, `a diff that could not be made is announced as one: ${dry.err}`);
  assert.ok(dry.out.includes(proposal), "the entire proposed text is printed in the preview's place");
  assert.equal(dry.code, EXIT_OK, "a dry run that wrote nothing is not itself a failure");

  // The confirmed run is the one that could have written: the file is gone by the time the write
  // would have started, and it is refused before any name is created.
  writeFileSync(each.target, original);
  const confirmed = await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", each.target, "--yes"], vanish);
  assert.match(confirmed.err, /no diff available/, "the confirmed run is told the same thing");
  assert.ok(confirmed.out.includes(proposal), "and it prints the proposal too, rather than an empty preview to approve");
  assert.equal(confirmed.code, EXIT_REFUSED, `the confirmed run refuses: ${confirmed.code} ${confirmed.out} ${confirmed.err}`);
  assert.deepEqual(each.fs.writes(), [], `nothing was put at the target: ${JSON.stringify(each.fs.records)}`);
  // Nothing was created in its place either: a proposal is not a file until the write is allowed.
  assert.throws(() => readFileSync(each.target, "utf8"), "the refused run made no file at the target out of the proposal");
  each.tree.remove();
});

test("a git that never started leaves the caller to print the proposal whole", async () => {
  const each = harness();
  const noGit = gitDiffRunner(realGitWithoutAPath);
  let handed = "";
  const run = await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", each.target], {
    diff: (current, text) => {
      handed = text;
      return noGit(current, text);
    },
  });
  assert.match(run.err, /no diff available/, `the owner is told there is no diff to read: ${run.err}`);
  assert.ok(run.out.includes(handed), "the whole proposal is printed where the diff would have been");
  // A print of the one field the command moved would satisfy a search for that field: the owner is
  // approving a file, so what has to appear is the file, lead and untouched members and all.
  const wanted = JSON.parse(validTeamText()) as TeamFile;
  const reviewer = wanted.members.find((member) => member.name === "Reviewer");
  assert.ok(reviewer !== undefined, "the fixture holds the member this command edits");
  reviewer.model = "another-model";
  assert.deepEqual(
    JSON.parse(handed),
    wanted,
    "the text printed in the diff's place is the complete file with one field moved",
  );
  assert.deepEqual(each.fs.writes(), [], `a run with no git to ask wrote nothing: ${JSON.stringify(each.fs.records)}`);
  each.tree.remove();
});



test("the git runner asks for a no-index diff of the file against the proposal on standard input", async () => {
  const seen: [string, readonly string[], { input?: string } | undefined][] = [];
  const differing = gitDiffRunner((command, args, opts) => {
    seen.push([command, args, opts]);
    return { exit: 1, stdout: "the patch", stderr: "" };
  });
  const proposedText = '{"members":[{"name":"Reviewer","model":"another-model"}]}\n';
  assert.deepEqual(differing("/a/team.json", proposedText), { kind: "diff", text: "the patch" });
  // The second side is `-`, which git reads from the child's standard input: the proposal is
  // what the process is fed, never a file it is pointed at, so the run leaves nothing to delete.
  assert.deepEqual(
    seen[0],
    ["git", ["diff", "--no-index", "--", "/a/team.json", "-"], { input: proposedText }],
    "the proposal went to the diff process on standard input rather than as a path beside the team file",
  );

  const absent = gitDiffRunner(() => ({ exit: null, stdout: "", stderr: "", spawnError: "ENOENT" }))("/a", "the proposal");
  assert.equal(absent.kind, "unavailable");
  if (absent.kind === "unavailable") assert.match(absent.reason, /ENOENT/);

  const refused = gitDiffRunner(() => {
    throw new Error("refused: git lives outside the temp directory");
  })("/a", "the proposal");
  assert.equal(refused.kind, "unavailable", "a refused program is no diff, not a crash");
  const exploded = gitDiffRunner(() => ({ exit: 7, stdout: "", stderr: "fatal: not a repository" }))("/a", "the proposal");
  assert.equal(exploded.kind, "unavailable");
  if (exploded.kind === "unavailable") assert.match(exploded.reason, /not a repository/);
});

test("a write backs the file up first, through the one writer", async () => {
  const each = harness();
  const before = each.bytes();
  const run = await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", each.target, "--yes"]);
  assert.equal(run.code, EXIT_OK, `${run.out}\n${run.err}`);
  const backup = `${each.target}.bak-20261207T050000000Z`;
  assert.match(run.out, new RegExp(`the file it replaced is at ${backup.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.equal(each.bytes(backup), before, "the backup holds the bytes the write replaced");
  assert.notEqual(each.bytes(), before, "and the file itself changed");
  const ops = each.fs.records.map((record) => record.op);
  assert.ok(ops.includes("createExclusive") && ops.includes("rename"), `the write went through temp+rename: ${ops.join(",")}`);
  each.tree.remove();
});

test("a write that fails halfway leaves the original file intact", async () => {
  const each = harness();
  const before = each.bytes();
  const broken: WriteFs = {
    ...nodeWriteFs,
    rename(from, to) {
      // The temp file was written and the rename is where it dies: exactly the crash the
      // temp-plus-rename discipline exists for.
      if (to === each.target) throw new Error("disk said no");
      nodeWriteFs.rename(from, to);
    },
  };
  await assert.rejects(
    async () => { await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", each.target, "--yes"], { writeFs: broken }); },
    /disk said no/,
  );
  assert.equal(each.bytes(), before, "the team file is still the file it was");
  each.tree.remove();
});

test("a file that changed since it was read is refused at the check before the write", async () => {
  const each = harness();
  const before = each.bytes();
  // One read answers the file as it was when the run started, the next answers the outside
  // change that landed while the owner was being shown the diff.
  let reads = 0;
  const stale: WriteFs = {
    ...nodeWriteFs,
    read(path) {
      // The run's own first read of the target goes through `readFs`; the first read through the
      // writer is the check made immediately before replacing, which is where the change appears.
      if (path === each.target && reads === 0) {
        reads += 1;
        return new TextEncoder().encode(`${JSON.stringify(validTeam({ team: { name: "Someone else saved" } }), null, 2)}\n`);
      }
      reads += 1;
      return nodeWriteFs.read(path);
    },
  };
  const run = await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", each.target, "--yes"], { writeFs: stale });
  assert.equal(run.code, EXIT_REFUSED);
  assert.match(run.err, /changed since it was read\. Nothing was overwritten; run again to edit the current file\./);
  assert.equal(each.bytes(), before, "the outside save is still there");
  each.tree.remove();
});

test("an edit reads the file back and says it reads back with the bytes it was given", async () => {
  const each = harness();
  const backup = `${each.target}.bak-20261207T050000000Z`;

  const run = await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", each.target, "--yes"]);

  assert.equal(run.code, EXIT_OK, `${run.out}\n${run.err}`);
  assert.ok(
    run.out.includes(`agent-profiles: wrote ${each.target}; the file it replaced is at ${backup}, and it reads back with the bytes that were written to it`),
    `the success line claimed the write without saying the file was read back: ${run.out}`,
  );
  each.tree.remove();
});

test("an edit whose file is swapped in after the write says it did not read back, and does not call it a saved edit", async () => {
  const each = harness();
  const before = each.bytes();
  const backup = `${each.target}.bak-20261207T050000000Z`;
  const rival = join(each.tree.dir, "work/someone-elses-team.team.json");
  // A rival file with a name of its own, hard-linked into the team file's name at the moment the
  // write's rename lands. It is valid JSON, so the re-parse the edit used to do would have been
  // satisfied; the byte comparison is what catches it. The stale check cannot: at that moment the
  // file still held the bytes this run had read.
  writeFileSync(rival, `${JSON.stringify(validTeam({ team: { name: "A rival's team" } }), null, 2)}\n`, { mode: 0o600 });
  const real = recordingWriteFs();
  const writer: RecordingWriteFs = {
    ...real,
    rename(from, to) {
      real.rename(from, to);
      if (to === each.target) {
        unlinkSync(each.target);
        linkSync(rival, each.target);
      }
    },
  };

  const run = await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", each.target, "--yes"], { writeFs: writer });

  assert.equal(run.code, EXIT_REFUSED, `${run.out}\n${run.err}`);
  assert.ok(!run.out.includes(`wrote ${each.target}; the file it replaced is at`), `the command called a swapped-in file a saved edit: ${run.out}`);
  assert.doesNotMatch(run.err, /changed since it was read/, `the post-write mismatch was answered by the pre-write check: ${run.err}`);
  assert.ok(
    run.err.includes(`${each.target} was written and does not hold the bytes this command wrote. This command does not delete a file by name, so whatever stands at the path is still there. The bytes it replaced are at ${backup}: copy that file back to ${each.target} to have the team as it was, then run the edit again`),
    `the command did not say the read-back failed, or point at the backup: ${run.err}`,
  );
  assert.equal(each.bytes(backup), before, "the backup no longer holds the bytes the edit replaced");
  assert.match(readFileSync(rival, "utf8"), /A rival's team/, "the command changed the file under its own name");
  // The only removal the run may ask for is of its own `.proposed-*` scratch file.
  assert.ok(
    !writer.records.some((record) => record.op === "remove" && (record.path === each.target || record.path === rival)),
    `the command removed the rival's name or the team file's: ${JSON.stringify(writer.records)}`,
  );
  each.tree.remove();
});

test("an edit does not read its file back through a link somebody else put in its place", async () => {
  const each = harness();
  const victim = join(each.tree.dir, "work/someone-elses-notes.txt");
  // The exact bytes this edit would write, taken from the same edit run successfully on a copy
  // next door, and put behind a link at the team file's name once the rename lands. A read that
  // follows the name finds the team file it wanted, and so does the re-parse: the entry question,
  // asked without following anything, is the only thing that notices.
  const twin = each.tree.write("twin/review.team.json", validTeamText());
  assert.equal((await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", twin, "--yes"])).code, EXIT_OK);
  const intended = readFileSync(twin, "utf8");
  writeFileSync(victim, intended, { mode: 0o600 });
  const real = recordingWriteFs();
  const writer: RecordingWriteFs = {
    ...real,
    rename(from, to) {
      real.rename(from, to);
      if (to === each.target) {
        unlinkSync(each.target);
        symlinkSync(victim, each.target);
      }
    },
  };

  const run = await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", each.target, "--yes"], { writeFs: writer });

  assert.equal(run.code, EXIT_REFUSED, `${run.out}\n${run.err}`);
  assert.ok(!run.out.includes(`wrote ${each.target}; the file it replaced is at`), `a link was read as the edited team file: ${run.out}`);
  assert.match(run.err, /was written and nothing readable stands at it now/, `the command trusted the bytes behind a link: ${run.err}`);
  assert.ok(
    run.err.includes(`The bytes it replaced are at ${each.target}.bak-20261207T050000000Z: copy that file back to ${each.target} to have the team as it was, then run the edit again`),
    `the answer did not point at the backup: ${run.err}`,
  );
  assert.equal(readFileSync(victim, "utf8"), intended, "the command changed the file the link led to");
  each.tree.remove();
});

test("a backup name that is already taken stops the write rather than covering it", async () => {
  const each = harness();
  each.tree.write("work/review.team.json.bak-20261207T050000000Z", "someone else's backup\n");
  const run = await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", each.target, "--yes"]);
  assert.equal(run.code, EXIT_REFUSED);
  assert.match(run.err, /already exists, so no backup could be taken\. Nothing was written\./);
  assert.equal(each.bytes(join(each.tree.dir, "work/review.team.json.bak-20261207T050000000Z")), "someone else's backup\n");
  each.tree.remove();
});

test("asking for a change the file already holds writes nothing at all", async () => {
  const each = harness();
  const run = await each.run(["member", "set", "Reviewer", "--model", "hosted-model", "--file", each.target, "--yes"]);
  assert.equal(run.code, EXIT_OK, `${run.out}\n${run.err}`);
  assert.match(run.out, /already holds exactly these bytes; nothing was written/);
  assert.deepEqual(each.fs.writes(), [], "not even a temp file");
  each.tree.remove();
});

test("a resolved file is reported with the step that found it", async () => {
  const each = harness();
  const run = await each.run(["validate"], { env: { AGENT_PROFILES_TEAM: each.target } });
  assert.equal(run.code, EXIT_OK, run.err);
  assert.match(run.out, /\(environment\)/, "an owner who set the variable sees that it was what answered");
  each.tree.remove();
});

test("the file beside the running CLI is the step after the environment", async () => {
  const each = harness();
  const beside = each.tree.write("stable/team.json", validTeamText({ team: { name: "Beside the CLI" } }));
  const run = await each.run(["validate"]);
  assert.equal(run.code, EXIT_OK, run.err);
  assert.match(run.out, new RegExp(`${beside.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\(beside\\)`));
  each.tree.remove();
});

// ------------------------------------------------------------------ one source of truth

test("what validate prints is gateIssues' answer and nothing else", async () => {
  const team = validTeam();
  const members = team["members"] as Record<string, unknown>[];
  members[1] = { ...(members[1] ?? {}), "name": "Engineer" };
  const text = `${JSON.stringify(team, null, 2)}\n`;
  const each = harness({ team: text });

  const expected = gateIssues(validateTeam(JSON.parse(text)), "save").map((issue) => `${issue.path}: ${issue.message}`);
  assert.ok(expected.length > 0, "the fixture must actually trip the save gate");
  const run = await each.run(["validate", "--file", each.target]);
  assert.equal(run.code, EXIT_INVALID);
  for (const line of expected) assert.ok(run.out.includes(line), `validate hid a save-gate finding: ${line}\n${run.out}`);
  assert.equal(run.out.split("\n").filter((line) => expected.includes(line)).length, expected.length);
  each.tree.remove();
});

test("the CLI and the team checker report the same layers of the same file", async () => {
  const team = validTeam();
  const members = team["members"] as Record<string, unknown>[];
  members[1] = { ...(members[1] ?? {}), "name": "Engineer" };
  const text = `${JSON.stringify(team, null, 2)}\n`;
  const each = harness({ team: text });
  const run = await each.run(["validate", "--file", each.target]);

  const entries = reportEntries(reportLayers(validateTeam(JSON.parse(text))));
  assert.ok(entries.some((entry) => entry.marker === ""), "a structure finding carries no marker");
  assert.ok(entries.some((entry) => entry.marker === "!"), "an unchosen value carries the bang");

  // `npm run teams` over the same bytes, run the way the command runs it.
  const dir = join(each.tree.dir, "local");
  each.tree.write("local/broken.team.json", text);
  const tool = fileURLToPath(new URL("../tools/check-teams.ts", import.meta.url));
  const child = spawnSync(process.execPath, [tool, "--local", dir], { encoding: "utf8" });
  assert.equal(child.status, 1, `${child.stdout}\n${child.stderr}`);
  for (const entry of entries) {
    assert.ok(child.stdout.includes(entry.path), `the checker dropped ${entry.path}`);
    assert.ok(run.out.includes(entry.marker === "" ? `${entry.path}:` : `${entry.marker} ${entry.path}:`), `the CLI dropped ${entry.path}`);
  }
  each.tree.remove();
});

test("the shared identity gatherer and the worker's reader answer the same facts", async () => {
  const system = { hostname: () => hostname(), userName: () => userInfo().username };
  const envs: Record<string, string | undefined>[] = [
    { HOME: "/host/home", HOSTNAME: "sandbox-host", USER: "tester-one" },
    { HOME: "", HOSTNAME: "", USER: "" },
    { HOME: "/host/home", COMPUTERNAME: "other-box", USERNAME: "other-one" },
    {},
  ];
  for (const env of envs) {
    assert.deepEqual(identityHostFacts(env, system), readHostFacts(env), `the two readers disagree over ${JSON.stringify(env)}`);
  }
});

test("the CLI writes only through the one writer", async () => {
  const source = readFileSync(fileURLToPath(new URL("../src/cli/team-cli.ts", import.meta.url)), "utf8");
  assert.ok(!source.includes('from "node:fs"'), "the CLI imports no filesystem module of its own");
  for (const api of GUARDED_WRITE_APIS) {
    assert.ok(!new RegExp(`\\b${api}\\b`).test(source), `the CLI names a guarded write API: ${api}`);
  }
  assert.match(source, /from "\.\.\/worker\/fs-writer\.ts"/, "and it reaches the disk through the single writer");
});

test("a backup whose mode step failed says what failed, not that the name was taken", async () => {
  const each = harness();
  const before = each.bytes();
  const backup = `${each.target}.bak-20261207T050000000Z`;
  const real = recordingWriteFs();
  const writer: RecordingWriteFs = {
    ...real,
    createExclusive(p, data, mode) {
      // The backup's bytes all land, and the step that sets its permission bits is what fails:
      // a different fact from a name that was already taken, and the person's next step differs.
      real.createExclusive(p, data, mode);
      if (p === backup) throw new Error("fchmod failed: operation not permitted");
    },
  };

  const run = await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", each.target, "--yes"], { writeFs: writer });

  assert.equal(run.code, EXIT_REFUSED, `${run.out}\n${run.err}`);
  assert.doesNotMatch(run.err, /already exists, so no backup could be taken/, `a mode failure was reported as a name already taken: ${run.err}`);
  assert.ok(
    run.err.includes(`${backup} could not be taken (fchmod failed: operation not permitted).`),
    `the answer did not carry what the filesystem said: ${run.err}`,
  );
  assert.ok(
    run.err.includes(`Its bytes read back as the copy of ${each.target} this command tried to leave, so the bytes landed and the step after them failed`),
    `the answer did not say the backup's bytes had already landed: ${run.err}`,
  );
  assert.ok(run.err.includes(`Nothing was written to ${each.target}.`), `the answer left the team file's state unclear: ${run.err}`);
  assert.ok(run.err.includes(`Remove ${backup}, and run the edit again`), `the answer gave no way out: ${run.err}`);
  assert.equal(each.bytes(), before, "the team file was changed by an edit refused at its backup");
  each.tree.remove();
});

test("a recovery copy that does not read back is refused before the team file is touched", async () => {
  const each = harness();
  const before = each.bytes();
  const backup = `${each.target}.bak-20261207T050000000Z`;
  const real = recordingWriteFs();
  const writer: RecordingWriteFs = {
    ...real,
    createExclusive(p, data, mode) {
      real.createExclusive(p, data, mode);
      if (p === backup) {
        // Somebody else's bytes end up behind the name the person would restore from. Before this
        // was checked, the command printed a line promising exactly that copy.
        unlinkSync(p);
        writeFileSync(p, "not the team's bytes at all\n");
      }
    },
  };

  const run = await each.run(["member", "set", "Reviewer", "--model", "another-model", "--file", each.target, "--yes"], { writeFs: writer });

  assert.equal(run.code, EXIT_REFUSED, `${run.out}\n${run.err}`);
  assert.ok(!run.out.includes(`wrote ${each.target}; the file it replaced is at`), `the command promised a backup it could not vouch for: ${run.out}`);
  assert.ok(
    run.err.includes(`${backup} does not read back as the copy of ${each.target} this command left`),
    `the command did not say the recovery copy failed its read-back: ${run.err}`,
  );
  assert.ok(
    run.err.includes("It holds bytes that are not the copy this command promised, and this command has not touched that file"),
    `the answer called somebody else's bytes the person's own copy: ${run.err}`,
  );
  assert.equal(each.bytes(), before, "the team file was edited behind an unverifiable recovery copy");
  assert.equal(readFileSync(backup, "utf8"), "not the team's bytes at all\n", "the command removed the file at the backup name");
  assert.ok(!writer.records.some((record) => record.op === "remove" && record.path === backup), `the command cleared the backup name: ${JSON.stringify(writer.records)}`);
  each.tree.remove();
});
