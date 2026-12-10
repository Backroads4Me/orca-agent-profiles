// The worker's own host facts: where they come from, and what a caller may not do.
//
// The save contract checks a proposal's host rules against facts the worker
// gathered itself, through one injected dependency. Three answers reach a check,
// and the three must never collapse into one another: verified facts answer the
// rules, a failed gather names the reason the command gave, and the absence of
// facts says none were supplied. What no answer may do is arrive from the request:
// a renderer's claims about this machine are not a fact about it, and a host check
// run against the caller's word is a verified answer anyone could manufacture.
//
// Every row here drives the registered request handlers through `askWorker`, so
// the wire the panel uses is the wire under test, not a helper that skips it.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { fakeCli } from "../dev/fake-cli.ts";
import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { gatherHostFacts } from "../src/shared/model-sources.ts";
import { PROPOSAL_PREVIEW_REQUEST, PROPOSAL_SAVE_REQUEST, SET_MEMBER_REQUEST, TEAM_STATUS_REQUEST, type ProposalBase, type SaveAnswer, type SetMemberResult, type WriteAnswer } from "../src/shared/protocol.ts";
import type { HostFacts, HostFactsAnswer, ModelListing } from "../src/shared/schema.ts";
import { newTokenKey } from "../src/worker/save-contract.ts";
import { activateWorker, runHostChecked, type WorkerDeps } from "../src/worker/main.ts";
import { realReadFs, recordingWriteFs, validTeamText } from "./team-fixtures.ts";
import { askWorker, mockOrca } from "./worker-host.ts";

/** The agent ids the fixture team names: every member runs one of these. */
const FIXTURE_AGENTS = ["pi", "antigravity", "claude"];

/** The words the schema uses for a check nobody supplied facts for. */
const ABSENT_WORDS = "no host facts were supplied";

/** The reason a gather hands back when the installed list could not be obtained. */
const FAILURE = "orca-ide agent installed --json exited 1: not signed in";

/** A host that answers for the fixture's agents: pi lists one of the two models. */
function facts(overrides: { listings?: Record<string, ModelListing> } = {}): HostFacts {
  const listings: Record<string, ModelListing> = {
    pi: { state: "listed", models: ["local-model", "gpt-mini"] },
    antigravity: { state: "listed", models: ["hosted-model"] },
    claude: { state: "unlistable" },
    ...overrides.listings,
  };
  return {
    installedAgents: FIXTURE_AGENTS,
    modelListing: (agent) => listings[agent] ?? { state: "failed", reason: `agent "${agent}" is not installed` },
    effortsFor: () => ["low", "medium", "high"],
  };
}

/** The team that keeps a gather's questions few: one member, one agent, and no model
 * or effort to look up. With nothing installed, no slot can reach a model listing. */
function piOnlyTeamText(): string {
  return validTeamText({
    members: [
      {
        name: "Engineer",
        whenToUse: "Writes the change, runs the tests and pushes the branch.",
        agent: "pi",
        writes: true,
      },
    ],
  });
}

type Harness = {
  deps(over: Partial<WorkerDeps>): WorkerDeps;
  file(name: string, text: string): string;
};

async function harness(): Promise<Harness> {
  const tree: TempTree = await tempTree();
  const base: WorkerDeps = {
    env: {},
    cwd: tree.dir,
    selfDir: join(tree.dir, "plugin-self"),
    roots: { home: tree.dir, orcaRoot: join(tree.dir, ".orca") },
    readFs: realReadFs,
    writeFs: recordingWriteFs(),
    serverBytes: () => new TextEncoder().encode("the server bytes\n"),
    skillBytes: () => new TextEncoder().encode("---\nname: agent-profiles-team\ndescription: How to edit a team.\n---\n\nthe skill text\n"),
    teamCliBytes: () => new TextEncoder().encode("#!/usr/bin/env node\nconsole.log(\"the team cli\");\n"),
    probe: async () => ({ ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" }),
    hostFacts: () => ({ home: tree.dir, hostName: "testbox", userName: "tester", unavailable: [] }),
    // The default is the absence of facts, which is the state every other row here
    // overrides: a test sees a verified answer only when it supplied the answers.
    teamHostFacts: () => undefined,
    // One key for the pair, so a preview's read token is verifiable by the save.
    tokenKey: newTokenKey(),
  };
  return {
    deps: (over) => ({ ...base, ...over }),
    file: (name, text) => tree.write(name, text),
  };
}

/** The change every row applies: a field no host rule reads. */
const CHANGE = [{ kind: "member field", member: { name: "Engineer" }, field: "instructions", value: "Run the focused tests before pushing the branch." }] as const;

function preview(deps: WorkerDeps, path: string, extra: Record<string, unknown> = {}): WriteAnswer {
  return askWorker<WriteAnswer>(deps, PROPOSAL_PREVIEW_REQUEST, { target: { path }, change: CHANGE, ...extra });
}

/** Preview through the handler, then save the bytes that preview sealed. */
function saveWithConsent(deps: WorkerDeps, path: string): SaveAnswer {
  const shown = preview(deps, path);
  assert.equal(shown.outcome, "previewed", `the preview produced no proposal: ${shown.reason ?? ""}`);
  assert.ok(shown.readToken !== undefined && shown.intended?.token !== undefined, "the preview issued no read token");
  const base: ProposalBase = { kind: "bytes", token: shown.readToken };
  return askWorker<SaveAnswer>(deps, PROPOSAL_SAVE_REQUEST, {
    target: { path },
    change: CHANGE,
    base,
    approved: { path, digest: shown.intended.token },
  });
}

const unverifiedReasons = (answer: { unverified?: { reason: string }[] }): string[] =>
  [...new Set((answer.unverified ?? []).map((entry) => entry.reason))];

test("verified facts gathered by the worker answer the host rules, and an unlisted model is reported beside a preview that still succeeds", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  // pi does not list gpt-mini for the field this change does not touch, but it does
  // not list the model the team carries either way: ask for a model pi does not list.
  const answer = askWorker<WriteAnswer>(h.deps({ teamHostFacts: () => facts({ listings: { pi: { state: "listed", models: ["some-other-model"] } } }) }), PROPOSAL_PREVIEW_REQUEST, {
    target: { path },
    change: [{ kind: "member field", member: { name: "Engineer" }, field: "model", value: "gpt-mini" }],
  });
  assert.equal(answer.outcome, "previewed", answer.reason ?? "");
  assert.ok(
    (answer.hostFindings ?? []).some((finding) => finding.message === 'model "gpt-mini" is not listed for agent "pi"'),
    `the host answer produced no finding: ${JSON.stringify(answer.hostFindings)}`,
  );
  // The rules the host answered are answered, not unverified: no entry for the
  // checked agent or model may hide behind an unverified line.
  const checked = (answer.unverified ?? []).filter((entry) => entry.path.startsWith("members.0.model"));
  assert.deepEqual(checked, [], "a rule this host answered was reported as unverified");
});

test("verified facts that match produce no host findings and no unverified host rules", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const answer = preview(h.deps({ teamHostFacts: () => facts() }), path);
  assert.equal(answer.outcome, "previewed", answer.reason ?? "");
  assert.deepEqual(answer.hostFindings ?? [], [], "a host that answers in the team's favour produced findings");
  assert.deepEqual(answer.unverified ?? [], [], "a host rule was left unverified while every agent, model and effort was answered");
});

test("a failed gather leaves every host rule unverified under the command's own reason, and the save still lands", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const deps = h.deps({ teamHostFacts: () => ({ reason: FAILURE }) });

  const shown = preview(deps, path);
  assert.equal(shown.outcome, "previewed", shown.reason ?? "");
  assert.ok((shown.unverified ?? []).length > 0, "a failed gather left no unverified entry");
  assert.deepEqual(unverifiedReasons(shown), [FAILURE], "the failed gather did not report its own reason on every rule");
  assert.deepEqual(shown.hostFindings ?? [], [], "a host nobody could ask produced findings anyway");
  // Failed is not absent: the absent words belong to the other answer alone.
  assert.ok(!JSON.stringify(shown.unverified).includes(ABSENT_WORDS), "a failed gather was reported as the absence of facts");

  // Failed is not a refusal either: host rules never gate the save, and the bytes land.
  const answer = saveWithConsent(deps, path);
  assert.equal(answer.outcome, "saved", answer.reason ?? "");
  assert.equal(answer.wrote, true);
  assert.deepEqual(unverifiedReasons(answer), [FAILURE], "the saved answer lost the failed gather's reason");
});

test("absent facts say none were supplied, and the answer differs from a failed gather's", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const answer = preview(h.deps({ teamHostFacts: () => undefined }), path);
  assert.equal(answer.outcome, "previewed", answer.reason ?? "");
  assert.deepEqual(unverifiedReasons(answer), [ABSENT_WORDS], "the absence of facts was not named as the absence of facts");
  assert.ok(!JSON.stringify(answer.unverified).includes(FAILURE), "the absent answer carried a failure reason it never had");
  assert.deepEqual(answer.hostFindings ?? [], [], "a host that was never asked produced findings");
});

test("the three states stay three: each answer is distinguishable from the other two", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const verified = preview(h.deps({ teamHostFacts: () => facts() }), path);
  const failed = preview(h.deps({ teamHostFacts: () => ({ reason: FAILURE }) }), path);
  const absent = preview(h.deps({ teamHostFacts: () => undefined }), path);
  // Each state reports a different set of reasons, and no state is the empty set
  // that would let a surface read the answer as clean.
  assert.deepEqual(unverifiedReasons(verified), []);
  assert.deepEqual(unverifiedReasons(failed), [FAILURE]);
  assert.deepEqual(unverifiedReasons(absent), [ABSENT_WORDS]);
  // Absent is never reported as verified: the two answers cannot be confused.
  assert.notDeepEqual(unverifiedReasons(absent), unverifiedReasons(verified));
});

test("a caller-supplied host object is never consulted: its methods are not even reached", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  let listingAsked = 0;
  // The strongest form the renderer's forgery takes in-process: a live object with
  // working methods that answer everything in the team's favour.
  const forged = {
    installedAgents: FIXTURE_AGENTS,
    modelListing(agent: string): ModelListing {
      listingAsked += 1;
      return facts().modelListing(agent);
    },
    effortsFor: () => ["low", "medium", "high"],
  };
  const deps = h.deps({ teamHostFacts: () => ({ reason: FAILURE }) });
  const answer = preview(deps, path, { host: forged });
  assert.equal(listingAsked, 0, "the worker asked a caller-supplied host object a question");
  assert.deepEqual(unverifiedReasons(answer), [FAILURE], "the caller's claims changed what the worker reported");
  assert.deepEqual(answer.hostFindings ?? [], [], "a caller manufactured a verified host finding");
});

test("host data that survives the JSON boundary cannot manufacture a verified answer", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const deps = h.deps({ teamHostFacts: () => ({ reason: FAILURE }) });
  const plain = { installedAgents: FIXTURE_AGENTS, models: ["local-model", "gpt-mini", "hosted-model"] };
  // The way the wire can carry it: one JSON value, no methods. Whatever survives is
  // exactly the field that could read as verified, and it still answers nothing.
  const forged = JSON.parse(JSON.stringify({ target: { path }, change: CHANGE, host: plain }));
  const answer = askWorker<WriteAnswer>(deps, PROPOSAL_PREVIEW_REQUEST, forged);
  assert.equal(answer.outcome, "previewed", answer.reason ?? "");
  assert.deepEqual(unverifiedReasons(answer), [FAILURE], "a caller-supplied installed list overrode the worker's own gather");
  assert.deepEqual(answer.hostFindings ?? [], [], "a caller manufactured a verified host answer through the wire");
  // The same request without the forgery answers identically: the field is inert.
  const honest = preview(deps, path);
  assert.deepEqual(
    { unverified: answer.unverified, hostFindings: answer.hostFindings },
    { unverified: honest.unverified, hostFindings: honest.hostFindings },
    "the forged field changed the answer",
  );
});

test("the worker's verified answer comes from the supported installed-agent command through the dependency", async () => {
  const h = await harness();
  const path = h.file("team.team.json", piOnlyTeamText());
  // The real gather, with only the command's answers supplied: the installed list is
  // empty, which is what `agent installed --json` says on a box with nothing. Then no
  // slot reaches a listing, and the runner that throws proves no agent CLI is asked.
  const deps = h.deps({
    teamHostFacts: () =>
      gatherHostFacts({
        orcaJson: () => ({ ok: true, result: { agents: [] } }),
        run: () => {
          throw new Error("the worker asked an agent CLI for a listing the installed list already refused");
        },
      }),
  });
  const answer = preview(deps, path);
  assert.equal(answer.outcome, "previewed", answer.reason ?? "");
  assert.ok(
    (answer.hostFindings ?? []).some((finding) => finding.message === 'agent "pi" is not installed on this host'),
    `the installed list the command answered with did not reach the check: ${JSON.stringify(answer.hostFindings)}`,
  );
});

test("a slow fake host does not block another worker request", async () => {
  const fake = fakeCli();
  try {
    fake.responder("orca-ide", `/bin/sleep 0.3\nprintf '%s' '{"ok":true,"result":{"agents":[]}}'`);
    const h = await harness();
    const path = h.file("team.team.json", piOnlyTeamText());
    const deps = h.deps({ runHostChecked: (action) => runHostChecked(fake.env, action) });
    const orca = mockOrca();
    activateWorker(orca.api, deps);
    const previewHandler = orca.requests.get(PROPOSAL_PREVIEW_REQUEST)!;
    const statusHandler = orca.requests.get(TEAM_STATUS_REQUEST)!;
    let finished = false;
    const pending = Promise.resolve(previewHandler({ target: { path }, change: CHANGE }) as WriteAnswer).then((answer) => {
      finished = true;
      return answer;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(finished, false);
    assert.equal((statusHandler({ target: { path } }) as { state: string }).state, "team");
    const answer = await pending;
    assert.equal(answer.outcome, "previewed");
    assert.ok(answer.hostFindings?.some((finding) => finding.message.includes("not installed")));
  } finally {
    fake.dispose();
  }
});

test("an asynchronous host timeout leaves host rules unverified", async () => {
  const tree = tempTree("agent-profiles-slow-host-");
  try {
    const executable = tree.write("orca-ide", "#!/bin/sh\nexec /bin/sleep 5\n", 0o755);
    const h = await harness();
    const path = h.file("team.team.json", piOnlyTeamText());
    const env = { HOME: tree.dir, PATH: tree.dir, ORCA_CLI_COMMAND: executable };
    const deps = h.deps({ runHostChecked: (action) => runHostChecked(env, action, undefined, 100) });
    const answer = await askWorker<Promise<WriteAnswer>>(deps, PROPOSAL_PREVIEW_REQUEST, { target: { path }, change: CHANGE });
    assert.equal(answer.outcome, "previewed");
    assert.ok(unverifiedReasons(answer).some((reason) => reason.includes("timed out")));
    assert.deepEqual(answer.hostFindings ?? [], []);
  } finally {
    tree.remove();
  }
});

test("a file changed while asynchronous host discovery waits is not overwritten", async () => {
  const fake = fakeCli();
  try {
    fake.responder("orca-ide", `/bin/sleep 0.3\nprintf '%s' '{"ok":true,"result":{"agents":[]}}'`);
    const h = await harness();
    const path = h.file("team.team.json", piOnlyTeamText());
    const deps = h.deps({});
    const shown = preview(deps, path);
    assert.equal(shown.outcome, "previewed");
    const asyncDeps = { ...deps, runHostChecked: <T>(action: (facts: () => HostFactsAnswer) => T) => runHostChecked(fake.env, action) };
    const pending = askWorker<Promise<SaveAnswer>>(asyncDeps, PROPOSAL_SAVE_REQUEST, {
      target: { path },
      change: CHANGE,
      base: { kind: "bytes", token: shown.readToken },
      approved: { path, digest: shown.intended!.token },
    });
    const changed = piOnlyTeamText().replace("Test team", "Edited elsewhere");
    writeFileSync(path, changed);
    const answer = await pending;
    assert.equal(answer.outcome, "stale");
    assert.equal(answer.wrote, false);
    assert.equal(readFileSync(path, "utf8"), changed);
  } finally {
    fake.dispose();
  }
});

test("asynchronous discovery preserves model and effort findings", async () => {
  const fake = fakeCli({
    "orca-ide": { [JSON.stringify(["agent", "installed", "--json"])]: { stdout: JSON.stringify({ ok: true, result: { agents: [{ id: "pi" }] } }) } },
    pi: {
      [JSON.stringify(["--list-models"])]: { stdout: "provider model thinking\nexample chosen yes\n" },
      [JSON.stringify(["--help"])]: { stdout: "--thinking: low, high\n" },
    },
  });
  try {
    const h = await harness();
    const path = h.file("team.team.json", validTeamText({
      members: [{ name: "Engineer", whenToUse: "Writes the change and runs the tests.", agent: "pi", model: "example/chosen", effort: "medium", writes: true }],
    }));
    const deps = h.deps({ runHostChecked: (action) => runHostChecked(fake.env, action) });
    const answer = await askWorker<Promise<WriteAnswer>>(deps, PROPOSAL_PREVIEW_REQUEST, { target: { path }, change: CHANGE });
    assert.equal(answer.outcome, "previewed");
    assert.ok(answer.hostFindings?.some((finding) => finding.message.includes("effort") && finding.message.includes("not one")));
    assert.deepEqual(answer.unverified ?? [], []);
    assert.deepEqual(fake.calls().map((call) => call.args), [
      ["agent", "installed", "--json"], ["--list-models"], ["--help"],
    ]);
  } finally {
    fake.dispose();
  }
});

test("asynchronous save and changed toggle write once and announce their changes", async () => {
  const fake = fakeCli({
    "orca-ide": { [JSON.stringify(["agent", "installed", "--json"])]: { stdout: JSON.stringify({ ok: true, result: { agents: [] } }) } },
  });
  try {
    const h = await harness();
    const path = h.file("team.team.json", validTeamText());
    const deps = h.deps({ runHostChecked: (action) => runHostChecked(fake.env, action) });
    const orca = mockOrca();
    activateWorker(orca.api, deps);
    const previewHandler = orca.requests.get(PROPOSAL_PREVIEW_REQUEST)!;
    const saveHandler = orca.requests.get(PROPOSAL_SAVE_REQUEST)!;
    const toggleHandler = orca.requests.get(SET_MEMBER_REQUEST)!;
    const shown = await previewHandler({ target: { path }, change: CHANGE }) as WriteAnswer;
    assert.equal(shown.outcome, "previewed");
    const saved = await saveHandler({
      target: { path },
      change: CHANGE,
      base: { kind: "bytes", token: shown.readToken },
      approved: { path, digest: shown.intended!.token },
    }) as SaveAnswer;
    assert.equal(saved.outcome, "saved");
    const toggled = await toggleHandler({ target: { path }, name: "Reviewer", enabled: false }) as SetMemberResult;
    assert.equal(toggled.status, "saved");
    const team = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(team.members[0].instructions, "Run the focused tests before pushing the branch.");
    assert.equal(team.members[1].enabled, false);
    assert.equal(orca.posts.length, 2);
  } finally {
    fake.dispose();
  }
});

test("a cancelled save or toggle does not write after host discovery finishes", async () => {
  const fake = fakeCli();
  try {
    fake.responder("orca-ide", `/bin/sleep 0.2\nprintf '%s' '{"ok":true,"result":{"agents":[]}}'`);
    const h = await harness();
    const original = validTeamText();
    const path = h.file("team.team.json", original);
    const deps = h.deps({});
    const shown = preview(deps, path);
    const orca = mockOrca();
    activateWorker(orca.api, { ...deps, runHostChecked: (action) => runHostChecked(fake.env, action) });
    const requests: [string, unknown][] = [
      [PROPOSAL_SAVE_REQUEST, {
        target: { path },
        change: CHANGE,
        base: { kind: "bytes", token: shown.readToken },
        approved: { path, digest: shown.intended!.token },
      }],
      [SET_MEMBER_REQUEST, { target: { path }, name: "Reviewer", enabled: false }],
    ];
    for (const [name, input] of requests) {
      const controller = new AbortController();
      const pending = orca.requests.get(name)!(input, {
        panel: { id: "panel", surface: "panel", contributionId: "profiles" },
        signal: controller.signal,
      }) as Promise<unknown>;
      controller.abort();
      await assert.rejects(pending, /cancelled/);
      assert.equal(readFileSync(path, "utf8"), original);
    }
    assert.deepEqual(orca.posts, []);
  } finally {
    fake.dispose();
  }
});

test("a toggle refuses a file changed while host discovery waits", async () => {
  const fake = fakeCli();
  try {
    fake.responder("orca-ide", `/bin/sleep 0.2\nprintf '%s' '{"ok":true,"result":{"agents":[]}}'`);
    const h = await harness();
    const original = validTeamText();
    const path = h.file("team.team.json", original);
    const deps = h.deps({ runHostChecked: (action) => runHostChecked(fake.env, action) });
    const pending = askWorker<Promise<SetMemberResult>>(deps, SET_MEMBER_REQUEST, {
      target: { path }, name: "Reviewer", enabled: false,
    });
    const changed = original.replace("Test team", "Edited elsewhere");
    writeFileSync(path, changed);
    const answer = await pending;
    assert.equal(answer.status, "refused");
    assert.match(answer.reason ?? "", /changed while checking/);
    assert.equal(readFileSync(path, "utf8"), changed);
  } finally {
    fake.dispose();
  }
});
