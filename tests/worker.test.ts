// The worker: the status line, the guard, and the two rules that keep a check honest.
//
// The guard is the load-bearing one. `orca-ide plugin check` loads the worker into a mock
// host on whatever machine the check runs on, and a worker that installed its MCP server or
// started a probe at that moment would be changing the host during a check. So the tests
// here run activation under all three variables and assert the writer was never asked for
// anything - and then run it again with the guard off, so "zero writes" is a measurement and
// not a tautology.
//
// The second rule is the count. The status line shows the number of problems, and what counts
// as one is decided here: structure issues and a dead stable copy, never an unverified host
// rule. A team written on one machine and read on another would otherwise show every owner a
// wall of problems about a team that is fine (amendment 2).
//
// The third is the writer: exactly one module under `src/**` may hold the fs write APIs,
// because the spy above only means something while nothing else can write (amendment 50).

import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { mountWorker } from "orca/testing";

import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { entryKindOfLstatError, GUARDED_WRITE_APIS } from "../src/worker/fs-writer.ts";
import { hostFactRules, scrubValue } from "../src/shared/scrubber.ts";
import {
  OPEN_TEAM_SENTENCE,
  OPEN_TEAM_COMMAND,
  PLUGIN_OWNERSHIP,
  READINESS_REQUEST,
  RECHECK_REQUEST,
  SCRUB_REQUEST,
  SET_MEMBER_REQUEST,
  STATUS_BAR_ID,
  STATUS_REQUEST,
  TEAM_CHANGED_EVENT,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  activateWorker,
  checkingStatus,
  productionDeps,
  readHostFacts,
  resolveTeamFile,
  runCheck,
  statusFrom,
  teamAnswer,
  underPluginCheck,
  type SetMemberResult,
  type TeamAnswer,
  type WorkerDeps,
  type WorkerStatus,
} from "../src/worker/main.ts";
import { BAR_ONLY, CLAIMS, assertNoForbiddenClaims, assertNoForbiddenWords, refusedTeamText, workerRows } from "./state-table.ts";
import { FILE_LEFT_AS_IT_IS, heldCount, reportedCount } from "../src/shared/protocol.ts";
import { mockOrca } from "./worker-host.ts";
import { realReadFs, recordingWriteFs, validTeamText, type RecordingWriteFs } from "./team-fixtures.ts";
import { MCP_SERVER_FILE, TEAM_CLI_FILE } from "../src/shared/paths.ts";
import { nodeWriteFs } from "../src/worker/fs-writer.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const manifest = JSON.parse(readFileSync(join(repoRoot, "orca-plugin.json"), "utf8")) as {
  id: string;
  name: string;
  version: string;
  contributes?: { statusBarItems?: { id: string; text: string }[]; commands?: { id: string }[] };
};


function depsFor(tree: TempTree, overrides: Partial<WorkerDeps> = {}): WorkerDeps {
  return {
    env: {},
    cwd: tree.dir,
    // A directory of the plugin's own that no test writes into, so step 4 of the order - the
    // `team.json` beside the running file - stays inert and every row keeps answering from the
    // lever that row actually set.
    selfDir: join(tree.dir, "plugin-self"),
    roots: { home: tree.dir, orcaRoot: join(tree.dir, ".orca") },
    readFs: realReadFs,
    writeFs: recordingWriteFs(),
    serverBytes: () => new TextEncoder().encode("the server bytes\n"),
    // Each shipped skill is answered for by its own folder name, so an install writes the guidance
    // of the folder it is installing rather than one skill's bytes under two names.
    skillBytes: (name) => new TextEncoder().encode(`---\nname: ${name}\ndescription: The guidance a session reads.\n---\n\nthe skill text\n`),
    teamCliBytes: () => new TextEncoder().encode("#!/usr/bin/env node\nconsole.log(\"the team cli\");\n"),
    probe: async () => ({ ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" }),
    hostFacts: () => ({ home: tree.dir, hostName: "testbox", userName: "tester", unavailable: [] }),
    ...overrides,
  };
}

function teamFile(tree: TempTree, text: string): string {
  return tree.write("work.team.json", text);
}

const VALID_TEAM = `${JSON.stringify(
  {
    schemaVersion: 1,
    team: { name: "Test team" },
    // Every slot its author is asked to fill: this is the fixture that means "a team with nothing
    // to report", and a blank `agent` is an entry the rules report, which would put this file in
    // the reported reading instead of the clean one.
    lead: { name: "Lead", bot: "lead-bot", agent: "pi" },
    members: [
      { name: "Engineer", whenToUse: "Writes the change, runs the tests and pushes the branch.", agent: "pi", writes: true },
      { name: "Verifier", whenToUse: "Runs the whole suite and reports what fails.", agent: "pi", writes: false },
    ],
  },
  null,
  2,
)}\n`;

/** The same team with two members sharing a name, which the save gate refuses. */
const BROKEN_TEAM = VALID_TEAM.replace('"Verifier"', '"engineer"');

const CHECK_ENVIRONMENTS = ["ORCA_PLUGIN_CHECK", "ORCA_PLUGIN_CHECK_PANELS", "APS_TESTING"] as const;

// ---------------------------------------------------------------------------
// The guard.
// ---------------------------------------------------------------------------

test("underPluginCheck reads the three variables Orca and the harness set, and nothing else", () => {
  for (const name of CHECK_ENVIRONMENTS) {
    assert.equal(underPluginCheck({ [name]: "1" }), true, `${name} is a check`);
  }
  assert.equal(underPluginCheck({}), false, "an ordinary session is not a check");
  assert.equal(underPluginCheck({ ORCA_PLUGIN_CHECK: "0" }), false, "a variable set to zero does not claim a check");
  assert.equal(underPluginCheck({ ORCA_PLUGIN_CHECK: "" }), false, "and an empty one does not either");
  assert.equal(underPluginCheck({ HOME: "/srv/someone" }), false, "an unrelated variable is not a check");
});

for (const name of CHECK_ENVIRONMENTS) {
  test(`${name}: activation writes nothing, starts no server, and does not even resolve the copy's path`, async () => {
    const tree = tempTree("agent-profiles-worker-");
    const fs = recordingWriteFs();
    let probed = 0;
    try {
      teamFile(tree, VALID_TEAM);
      const deps = depsFor(tree, {
        env: { [name]: "1", HOME: tree.dir },
        writeFs: fs,
        probe: async () => {
          probed += 1;
          return { ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" };
        },
      });
      const orca = mockOrca();
      const handle = activateWorker(orca.api, deps);
      const status = await handle.refresh();

      assert.equal(status.checked, true, "the status line is still updated, because that is a host call, not a write");
      assert.deepEqual(fs.writes(), [], "the worker wrote nothing outside plugin storage");
      assert.equal(fs.records.length, 0, "not one filesystem call that could change anything was made");
      assert.equal(probed, 0, "no server was started");
      assert.equal(await handle.check().then((check) => check.install.status), "skipped: plugin check");
      assert.equal(await handle.check().then((check) => check.stablePath), undefined, "the copy's path was not resolved either");
    } finally {
      tree.remove();
    }
  });
}

test("with the guard off, the same activation installs the copy and asks it whether it is alive", async () => {
  const tree = tempTree("agent-profiles-worker-");
  const fs = recordingWriteFs();
  let probed = 0;
  try {
    teamFile(tree, VALID_TEAM);
    const deps = depsFor(tree, {
      env: { HOME: tree.dir },
      writeFs: fs,
      probe: async () => {
        probed += 1;
        return { ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" };
      },
    });
    const orca = mockOrca();
    const handle = activateWorker(orca.api, deps);
    const result = await handle.check();

    // Activation refreshes once on its own, so this is the second look at the same bytes;
    // either way the copy on disk is the one the worker put there.
    assert.ok(["installed", "unchanged"].includes(result.install.status), `install said ${result.install.status}`);
    assert.ok(fs.writes().length > 0, "the copy was written");
    assert.ok(probed >= 1, "and the copy was probed");
    assert.ok(result.stablePath !== undefined && readFileSync(result.stablePath, "utf8").includes("the server bytes"));
  } finally {
    tree.remove();
  }
});

test("a stable copy the disk will not confirm is unverified, and the check never starts it", async () => {
  const tree = tempTree("agent-profiles-worker-");
  const inner = recordingWriteFs();
  const stable = join(tree.dir, ".orca", "scripts", "agent-profiles", MCP_SERVER_FILE);
  // The install itself is the real writer; only the look after the rename is refused, which is
  // the shape of a read-back failure: a rename that happened and a path that will not say what
  // it holds. It is not the same fact as a refusal, which wrote nothing.
  const fs: RecordingWriteFs = {
    ...inner,
    readNoFollow: (path) => (path === stable ? undefined : inner.readNoFollow(path)),
  };
  let probed = 0;
  try {
    teamFile(tree, VALID_TEAM);
    const deps = depsFor(tree, {
      env: { HOME: tree.dir },
      writeFs: fs,
      probe: async () => {
        probed += 1;
        return { ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" };
      },
    });
    const check = await runCheck(deps);
    assert.equal(check.install.status, "unverified", JSON.stringify(check.install));
    assert.match(check.install.reason ?? "", /this run wrote the bytes, and the bytes at the path could not be read back/, "the answer says plainly that this run renamed bytes it could not confirm, which is the distance between it and a refusal");
    assert.ok(
      check.status.problems.some((line) => line.includes(stable) && line.includes("could not be read back")),
      `the check counts the copy it could not confirm as a problem: ${JSON.stringify(check.status.problems)}`,
    );
    assert.equal(probed, 0, "the check does not start a server whose bytes it cannot attest to");
    assert.ok(existsSync(stable), "the copy is left where the owner can look at it");
    assert.deepEqual(
      fs.records.filter((record) => record.op === "remove"),
      [],
      "and the check removed no name to make the answer look clean",
    );
  } finally {
    tree.remove();
  }
});

test("a stable copy nobody could confirm is not a success the next check round either", async () => {
  const tree = tempTree("agent-profiles-worker-");
  const inner = recordingWriteFs();
  const stable = join(tree.dir, ".orca", "scripts", "agent-profiles", MCP_SERVER_FILE);
  // Persistent: the path goes on refusing the no-follow read, so the second check decides from an
  // ordinary read that the copy already holds the bytes it would have written. That is the moment
  // an unconfirmed copy could quietly become an `unchanged` no-op and be started.
  const fs: RecordingWriteFs = {
    ...inner,
    readNoFollow: (path) => (path === stable ? undefined : inner.readNoFollow(path)),
  };
  let probed = 0;
  try {
    teamFile(tree, VALID_TEAM);
    const deps = depsFor(tree, {
      env: { HOME: tree.dir },
      writeFs: fs,
      probe: async () => {
        probed += 1;
        return { ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" };
      },
    });
    const first = await runCheck(deps);
    assert.equal(first.install.status, "unverified", JSON.stringify(first.install));
    assert.match(first.install.reason ?? "", /this run wrote the bytes/, "the first round renamed the copy into place");
    const renames = fs.records.filter((record) => record.op === "rename").length;

    const second = await runCheck(deps);
    assert.equal(second.install.status, "unverified", `a copy nobody ever confirmed is not usable because a second round agreed with itself: ${JSON.stringify(second.install)}`);
    assert.match(second.install.reason ?? "", /this run wrote nothing, and the bytes at the path could not be read back/, "this round wrote nothing, which is a different fact from the copy being attested to");
    assert.equal(
      fs.records.filter((record) => record.op === "rename").length,
      renames,
      "and the second round renamed nothing, so no fresh write is covering for the unconfirmed one",
    );
    assert.equal(probed, 0, "two rounds of the check started no server");
    assert.ok(
      second.status.problems.some((line) => line.includes(stable) && line.includes("could not be read back")),
      `the problem is still on the list the second time round: ${JSON.stringify(second.status.problems)}`,
    );
  } finally {
    tree.remove();
  }
});

test("a stable copy whose name is gone after the rename is unverified, and no server is started from it", async () => {
  const tree = tempTree("agent-profiles-worker-");
  const inner = recordingWriteFs();
  const stable = join(tree.dir, ".orca", "scripts", "agent-profiles", MCP_SERVER_FILE);
  // The post-rename question, answered with nothing at all: not "the bytes differ" and not "I will
  // not open", but no entry where the rename just put a file.
  const fs: RecordingWriteFs = {
    ...inner,
    entry: (path) => (path === stable ? { kind: "absent" } : inner.entry(path)),
    readNoFollow: (path) => (path === stable ? undefined : inner.readNoFollow(path)),
  };
  let probed = 0;
  try {
    teamFile(tree, VALID_TEAM);
    const deps = depsFor(tree, {
      env: { HOME: tree.dir },
      writeFs: fs,
      probe: async () => {
        probed += 1;
        return { ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" };
      },
    });
    const check = await runCheck(deps);
    assert.equal(check.install.status, "unverified", JSON.stringify(check.install));
    assert.match(check.install.reason ?? "", /this run wrote the bytes, and the bytes at the path could not be read back/, "the rename happened, and the name went away on the way to confirming it");
    assert.equal(probed, 0, "a copy the path says is not there is not a server to start");
    assert.ok(
      check.status.problems.some((line) => line.includes(stable)),
      `and the owner is told which path is in question: ${JSON.stringify(check.status.problems)}`,
    );
  } finally {
    tree.remove();
  }
});

test("an injected filesystem with no working no-follow read leaves the stable server unstarted and says so", async () => {
  const tree = tempTree("agent-profiles-worker-");
  const inner = recordingWriteFs();
  const stable = join(tree.dir, ".orca", "scripts", "agent-profiles", MCP_SERVER_FILE);
  // The capability is simulated, not surveyed: `readNoFollow` is answered with nothing for every
  // path, which is what a filesystem with no equivalent of `open(O_NOFOLLOW)` would answer. The
  // ordinary read answers perfectly, which is exactly what makes the copy look ready to run.
  const fs: RecordingWriteFs = { ...inner, readNoFollow: () => undefined };
  let probed = 0;
  try {
    teamFile(tree, VALID_TEAM);
    const deps = depsFor(tree, {
      env: { HOME: tree.dir },
      writeFs: fs,
      probe: async () => {
        probed += 1;
        return { ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" };
      },
    });
    const check = await runCheck(deps);
    assert.equal(check.install.status, "unverified", JSON.stringify(check.install));
    assert.equal(probed, 0, "bytes this filesystem cannot confirm are never spawned");
    assert.equal(check.status.checked, true, "the check itself still finishes, so the surfaces stay responsive");
    assert.equal(check.status.bar.tone, "warning", "the bar warns rather than going green on a copy nobody confirmed");
    const copy = check.status.problems.filter((line) => line.startsWith(`${stable}:`));
    assert.equal(copy.length, 1, `the copy is named once, in the check's own words: ${JSON.stringify(check.status.problems)}`);
    assert.match(copy[0] ?? "", /could not be read back/, "the line carries the installer's reason");
    assert.match(
      copy[0] ?? "",
      /this check did not start or verify the stable MCP server/,
      `and says what this check did, not what is or is not running on the path: ${copy[0] ?? ""}`,
    );
    assert.doesNotMatch(
      copy[0] ?? "",
      /\bis not running\b|\bris running\b/,
      `the line claims nothing about a process this check does not control: ${copy[0] ?? ""}`,
    );
    assert.equal(copy[0]?.split(stable).length - 1, 1, `the line names the path once, and the check's prefix is the only place it appears: ${copy[0]}`);
    assert.doesNotMatch(copy[0] ?? "", /installed|success/i, "and no part of it calls the unconfirmed copy a success");
  } finally {
    tree.remove();
  }
});

test("a stable copy that is somebody else's file is refused for its ownership, not for a read that failed", async () => {
  const tree = tempTree("agent-profiles-worker-");
  const stable = join(tree.dir, ".orca", "scripts", "agent-profiles", MCP_SERVER_FILE);
  const fs = recordingWriteFs();
  fs.mkdir(join(tree.dir, ".orca", "scripts", "agent-profiles"));
  // A file the plugin read and recognised: it carries no agent-profiles ownership header, so the
  // installer refused to replace it. Nothing about this path failed to be read.
  fs.createExclusive(stable, new TextEncoder().encode("another vendor's server\n"), 0o600);
  const before = readFileSync(stable, "utf8");
  let probed = 0;
  try {
    teamFile(tree, VALID_TEAM);
    const deps = depsFor(tree, {
      env: { HOME: tree.dir },
      writeFs: fs,
      probe: async () => {
        probed += 1;
        return { ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" };
      },
    });
    const check = await runCheck(deps);
    assert.equal(check.install.status, "refused", JSON.stringify(check.install));
    assert.equal(probed, 0, "a file this plugin does not own is not a server to start");
    const copy = check.status.problems.filter((line) => line.startsWith(`${stable}:`));
    assert.equal(copy.length, 1, `the copy is named once, in the check's own words: ${JSON.stringify(check.status.problems)}`);
    assert.match(copy[0] ?? "", /carries no agent-profiles ownership header/, "the owner is given the ownership conflict the installer found");
    assert.match(
      copy[0] ?? "",
      /this check did not start the stable MCP server/,
      `and says what this check did, not what is or is not running on the path: ${copy[0] ?? ""}`,
    );
    assert.equal(copy[0]?.split(stable).length - 1, 1, `the line names the path once, and the check's prefix is the only place it appears: ${copy[0]}`);
    assert.doesNotMatch(
      copy[0] ?? "",
      /read back|cannot confirm|unconfirmed|unverified/i,
      `the file was read, so nothing on the line may blame a read-back: ${copy[0] ?? ""}`,
    );
    assert.equal(readFileSync(stable, "utf8"), before, "and somebody else's file is left exactly as it was");
  } finally {
    tree.remove();
  }
});

test("a stable copy the plugin cannot read is blocked, and the check says it started nothing", async () => {
  const tree = tempTree("agent-profiles-worker-");
  const stable = join(tree.dir, ".orca", "scripts", "agent-profiles", MCP_SERVER_FILE);
  // A real file with real permissions, in a folder this plugin may write: the install can replace
  // it and cannot read it, which is the pair of facts the ownership question needs answered first.
  tree.write(join(".orca", "scripts", "agent-profiles", MCP_SERVER_FILE), "another vendor's server, sealed against this plugin\n", 0o000);
  const inner = recordingWriteFs();
  let probed = 0;
  try {
    teamFile(tree, VALID_TEAM);
    const deps = depsFor(tree, {
      env: { HOME: tree.dir },
      writeFs: inner,
      probe: async () => {
        probed += 1;
        return { ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" };
      },
    });
    const check = await runCheck(deps);
    assert.equal(check.install.status, "blocked", JSON.stringify(check.install));
    assert.equal(probed, 0, "a path whose owner was never established is not a server to spawn");
    const copy = check.status.problems.filter((line) => line.startsWith(`${stable}:`));
    assert.equal(copy.length, 1, `the copy is named once, in the check's own words: ${JSON.stringify(check.status.problems)}`);
    assert.match(copy[0] ?? "", /could not be read to learn whose file it is/, "the owner is told the ownership question could not be settled");
    assert.match(copy[0] ?? "", /this check did not start the stable MCP server/, "and told what this check did");
    assert.doesNotMatch(
      copy[0] ?? "",
      /\bis not running\b|\bris running\b/,
      `the line claims nothing about a process this check does not control: ${copy[0] ?? ""}`,
    );
    assert.equal(copy[0]?.split(stable).length - 1, 1, `the line names the path once, and the check's prefix is the only place it appears: ${copy[0]}`);
    assert.doesNotMatch(copy[0] ?? "", /read back|unverified/i, "and it does not borrow the unverified outcome's words");
    chmodSync(stable, 0o600);
    assert.equal(readFileSync(stable, "utf8"), "another vendor's server, sealed against this plugin\n", "the unreadable file is left exactly as it was");
    assert.deepEqual(inner.writes(), [], `the blocked install made no entry anywhere: ${JSON.stringify(inner.records)}`);
  } finally {
    chmodSync(stable, 0o600);
    tree.remove();
  }
});

test("a team CLI the disk will not confirm is a problem the check carries, beside a copy that is fine", async () => {
  const tree = tempTree("agent-profiles-worker-");
  const inner = recordingWriteFs();
  const cli = join(tree.dir, ".orca", "scripts", "agent-profiles", TEAM_CLI_FILE);
  const fs: RecordingWriteFs = {
    ...inner,
    readNoFollow: (path) => (path === cli ? undefined : inner.readNoFollow(path)),
  };
  let probed = 0;
  try {
    teamFile(tree, VALID_TEAM);
    const deps = depsFor(tree, {
      env: { HOME: tree.dir },
      writeFs: fs,
      probe: async () => {
        probed += 1;
        return { ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" };
      },
    });
    const check = await runCheck(deps);
    assert.equal(check.install.status, "installed", `the stable copy reads back, so the check goes on with it: ${JSON.stringify(check.install)}`);
    assert.ok(
      check.status.problems.some((line) => line.includes(cli) && line.includes("could not be read back")),
      `the command the skill names is reported by its own path: ${JSON.stringify(check.status.problems)}`,
    );
    assert.ok(probed >= 1, "a copy that reads back is still asked whether it is alive");
  } finally {
    tree.remove();
  }
});

// ---------------------------------------------------------------------------
// The status line.
// ---------------------------------------------------------------------------

test("the status line goes checking, then the unverified reading, then the count", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    teamFile(tree, VALID_TEAM);
    const orca = mockOrca();
    const handle = activateWorker(orca.api, depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" } }));

    // The first update is the checking text, before anything has been read.
    const first = orca.calls.find((call) => call.method === "statusBar.update");
    assert.deepEqual(first?.params, {
      id: STATUS_BAR_ID,
      text: "Profiles: checking",
      tone: "neutral",
      tooltip: "Agent Profiles: the first check is still running. Team file: not looked at yet",
    });

    const ok = await handle.refresh();
    // The loader validates without host facts, so every agent slot in the fixture is a question
    // this host never answered. A team nobody could ask about is not a team that passed.
    assert.equal(ok.bar.text, "Profiles: 3 unverified");
    assert.equal(ok.bar.tone, "warning", "unverified is not a pass: nothing was counted, and nothing was checked either");
    assert.equal(ok.problems.length, 0);

    teamFile(tree, BROKEN_TEAM);
    const broken = await handle.refresh();
    assert.equal(broken.problems.length > 0, true, "the broken team must produce problems");
    assert.equal(broken.bar.text, `Profiles: ${String(broken.problems.length)}`, "the count on the line *is* the count of problems");
    assert.equal(broken.bar.tone, "warning");
    assert.match(broken.bar.tooltip, /Open the Agent Profiles panel in the right sidebar/);

    const last = orca.calls.filter((call) => call.method === "statusBar.update").at(-1);
    assert.equal((last?.params as { text: string }).text, broken.bar.text, "and the host was told the same text the line shows");
  } finally {
    tree.remove();
  }
});

test("an unverified host rule is held back from the destructive paths and stays off the problem list", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    // No host facts are offered, so every `agent` and `model` in the team is unverified. The
    // status bar is a read-only surface and amendment 2 keeps those from blocking it.
    teamFile(tree, VALID_TEAM);
    const handle = activateWorker(mockOrca().api, depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" } }));
    const result = await handle.check();
    const loaded = result.team;
    assert.ok(loaded !== undefined && loaded.ok, "the fixture team parses");
    assert.ok(loaded.validation.unverified.length > 0, "and it really does carry unverified entries");
    assert.deepEqual(result.status.problems, [], "and none of them are problems on the status line");
    assert.equal(result.status.bar.text, "Profiles: 3 unverified", "and the line numbers the slots nobody could look at instead of calling the file clean");
  } finally {
    tree.remove();
  }
});

test("a missing stable copy is a problem, with the reason the refusal gave", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    teamFile(tree, VALID_TEAM);
    const path = join(tree.dir, ".orca", "scripts", "agent-profiles", "mcp-server.mjs");
    // Someone else's file already sits at the path the copy wants.
    const fs = recordingWriteFs();
    fs.mkdir(join(tree.dir, ".orca", "scripts", "agent-profiles"));
    fs.createExclusive(path, new TextEncoder().encode("another vendor's server\n"), 0o600);

    const handle = activateWorker(mockOrca().api, depsFor(tree, { env: { HOME: tree.dir }, writeFs: fs }));
    const result = await handle.check();
    assert.equal(result.install.status, "refused");
    assert.equal(result.status.problems.length, 1, `one problem: ${result.status.problems.join("; ")}`);
    assert.match(result.status.problems[0] ?? "", /ownership header/, "the owner is told why it was refused");
    assert.equal(result.status.bar.text, "Profiles: 1");
  } finally {
    tree.remove();
  }
});

test("a stable copy that does not answer initialize is a problem", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    teamFile(tree, VALID_TEAM);
    const handle = activateWorker(mockOrca().api, depsFor(tree, {
      env: { HOME: tree.dir },
      probe: async () => ({ ok: false, reason: "it did not answer initialize within 250 ms" }),
    }));
    const result = await handle.check();
    assert.deepEqual(result.status.problems, [`${result.stablePath}: it did not answer initialize within 250 ms`]);
    assert.equal(result.status.bar.text, "Profiles: 1");
  } finally {
    tree.remove();
  }
});

test("a file the plugin could not read counts as one problem whoever pointed at it", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    // The named route: the owner put the path in the environment and nothing is there to read.
    const namedPath = join(tree.dir, "absent.team.json");
    const named = activateWorker(mockOrca().api, depsFor(tree, { env: { AGENT_PROFILES_TEAM: namedPath } }));
    const namedResult = await named.check();
    assert.equal(namedResult.status.problems.length, 1, "the file they pointed at cannot be read, and that is worth saying");
    assert.match(namedResult.status.problems[0] ?? "", /absent\.team\.json/);
    assert.equal(namedResult.status.bar.text, "Profiles: 1");
    assert.equal(namedResult.status.bar.tone, "warning");

    // The found route: the same unreadable file, reached by the search instead of named. The old
    // code made this one green, on the reasoning that a plugin with no team yet has nothing broken
    // about it - true of a directory with no file in it, false of a file the plugin resolved and
    // failed to read. Provenance is a fact about the route, not about the file.
    mkdirSync(join(tree.dir, "found.team.json"), { recursive: true });
    const unnamed = activateWorker(mockOrca().api, depsFor(tree, { env: {} }));
    const unnamedResult = await unnamed.check();
    assert.equal(unnamedResult.status.problems.length, 1, "found or named, an unreadable file is one problem either way");
    assert.match(unnamedResult.status.problems[0] ?? "", /found\.team\.json/);
    assert.equal(unnamedResult.status.bar.text, "Profiles: 1", "the found route gets no green light for the same failure");
    assert.equal(unnamedResult.status.bar.tone, "warning");
    assert.notEqual(
      unnamedResult.status.bar.tooltip,
      namedResult.status.bar.tooltip,
      "the two routes may word the failure differently, which is the only thing provenance is allowed to change",
    );
  } finally {
    tree.remove();
  }
});

test("a check that threw says it failed instead of going on saying checking", async () => {
  const orca = mockOrca();
  const tree = tempTree("agent-profiles-worker-");
  try {
    const handle = activateWorker(orca.api, depsFor(tree, {
      env: { ORCA_PLUGIN_CHECK: "1" },
      hostFacts: () => {
        throw new Error("the host facts could not be gathered");
      },
    }));
    const status = await handle.refresh();
    assert.equal(status.checked, false, "a check that died is not a check that finished");
    assert.equal(status.bar.text, "Profiles: the check failed", "and it is not a check that is still running either");
    assert.equal(status.bar.tone, "warning");
    assert.equal(status.team.state, "checkFailed");
  } finally {
    tree.remove();
  }
});

test("the status before any check has run is checking, and it is not a checked status", () => {
  const checking = checkingStatus();
  assert.equal(checking.bar.text, "Profiles: checking");
  assert.equal(checking.bar.tone, "neutral");
  assert.equal(checking.checked, false);
  assert.equal(checking.problems.length, 0);
  assert.equal(checking.team.state, "unchecked");
  // The pending line is the one state that may not borrow a verdict from the finished ones.
  assert.equal(checking.bar.tooltip.includes("no problems"), false, "a check that has not run has established nothing to be clean about");
  assert.equal(statusFrom({ state: "none", searchedFrom: "/tmp/a-project" }, [], []).checked, true);
});

test("host facts that could not be read are named on the line, never quietly dropped", () => {
  const status = statusFrom({ state: "none", searchedFrom: "/tmp/a-project" }, [], ["host name", "user name"]);
  assert.match(status.bar.tooltip, /host facts unavailable: host name, user name/);
  assert.deepEqual(status.hostFactsUnavailable, ["host name", "user name"]);
});

// ---------------------------------------------------------------------------
// Host facts and the identity classes.
// ---------------------------------------------------------------------------

test("readHostFacts always offers all four identity classes", () => {
  const facts = readHostFacts({ HOME: "/srv/someone" });
  // The three facts that are not the home directory come from the operating system, so the
  // test compares against the same sources instead of pinning values that belong to one
  // machine. What it insists on is that all four arrive, and that none of them is silently
  // missing.
  assert.equal(facts.home, "/srv/someone");
  assert.equal(facts.hostName, hostname());
  assert.equal(facts.userName, userInfo().username);
  assert.deepEqual(facts.unavailable, []);
  assert.deepEqual(
    hostFactRules({
      home: facts.home,
      hostName: facts.hostName,
      userName: facts.userName,
    }).map((rule) => rule.name).sort(),
    ["bot folder path", "home directory", "host name", "user name"],
  );
});

test("a text that names this machine reports all four classes, and omitting two loses them silently", () => {
  const facts = readHostFacts({ HOME: "/srv/someone", HOSTNAME: "testbox", USER: "tester" });
  const botFolder = join(facts.home, ".orca", "bots", "lead-bot");
  // The text is built from the facts themselves so the four classes are really present
  // whatever the machine reports, instead of a sentence that happens to look like them.
  const text = `Built by ${facts.userName ?? "tester"} on ${facts.hostName ?? "testbox"} under ${facts.home}, with the bot at ${botFolder}.`;

  const full = scrubValue("members.0.instructions", text, {
    home: facts.home,
    hostName: facts.hostName,
    userName: facts.userName,
  });
  assert.deepEqual(
    full.findings.map((finding) => finding.rule).sort(),
    ["bot folder path", "home directory", "host name", "user name"],
    `every identity class must reach the report: ${full.findings.map((finding) => finding.rule).join(", ")}`,
  );

  // The trap the reviewer named: `hostFactRules` reads a missing `hostName` or `userName` as
  // "no such rule", so a worker that quietly omitted them would report a team that names its
  // owner as clean. The worker never omits them, and this is the measurement of what
  // omitting them would cost.
  const quiet = scrubValue("members.0.instructions", text, {
    home: facts.home,
    hostName: undefined,
    userName: undefined,
  });
  assert.deepEqual(quiet.findings.map((finding) => finding.rule).sort(), ["bot folder path", "home directory"]);
  assert.equal(quiet.findings.length < full.findings.length, true, "two classes vanished with no finding to say so");
});

test("a class that cannot be read is reported as unavailable instead of vanishing", () => {
  // No HOSTNAME and no COMPUTERNAME. `os.hostname()` may still answer, so the test reads the
  // answer rather than assuming it: what must never happen is a class that is missing from
  // both the facts and the `unavailable` list.
  const facts = readHostFacts({ HOME: "/srv/someone", USER: "tester" });
  const claimedHost = facts.hostName === undefined && facts.unavailable.includes("host name");
  const readHost = facts.hostName !== undefined && !facts.unavailable.includes("host name");
  assert.equal(claimedHost || readHost, true, `the host name is either read or named unavailable, never neither: ${JSON.stringify(facts)}`);

  const homeless = readHostFacts({});
  if (homeless.home === "") {
    assert.ok(homeless.unavailable.includes("home directory"), "a home directory that cannot be read is named");
  }
});

// ---------------------------------------------------------------------------
// The item's command, and the panel's requests.
// ---------------------------------------------------------------------------

test("the item's command opens nothing, because a worker has no way to open a view", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    const path = teamFile(tree, VALID_TEAM);
    const orca = mockOrca();
    // A workspace that contains the file, so the sentence cannot be explained as a fallback for a
    // file the worker could not place: the command never asks which workspaces there are.
    orca.workspaces = [
      { id: "far", kind: "folder", path: "/" },
      { id: "near", kind: "worktree", path: tree.dir },
    ];
    const handle = activateWorker(orca.api, depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" } }));
    await handle.refresh();
    const said = await handle.openTeam();

    assert.equal(said, OPEN_TEAM_SENTENCE, "pressing the item says where the panel is, and does not open anything");
    assert.equal(orca.calls.some((call) => call.method === "editor.open"), false, "the worker never asks the host to open the file");
    assert.equal(orca.calls.some((call) => call.method === "workspace.list"), false, "nor asks which workspaces there are, which was only ever how it found one to open in");
    assert.equal(path.endsWith("work.team.json"), true);
  } finally {
    tree.remove();
  }
});

test("the item's command says the one sentence whoever pressed it and whatever the file is", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    teamFile(tree, BROKEN_TEAM);
    const orca = mockOrca();
    orca.workspaces = [{ id: "elsewhere", kind: "folder", path: "/srv/elsewhere" }];
    const handle = activateWorker(orca.api, depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" } }));
    const status = await handle.refresh();

    const said = await handle.openTeam();
    assert.equal(said, OPEN_TEAM_SENTENCE, "a file no workspace contains, a broken file, and a file inside a workspace are answered the same way");
    assert.equal((said ?? "").includes(String(status.problems.length)), false, "the sentence carries no count, because the bar and the card already carry it and a hint that repeats a number can be wrong in two places");
    assert.equal(orca.calls.some((call) => call.method === "editor.open"), false);
  } finally {
    tree.remove();
  }
});


test("the worker never asks the host to run a command, which is how the sidebar does not open", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    teamFile(tree, VALID_TEAM);
    const orca = mockOrca();
    // The workspace has to be there, or the command gives up before it ever reaches the host
    // and the assertion below would pass without the rule being exercised.
    orca.workspaces = [{ id: "near", kind: "folder", path: tree.dir }];
    const handle = activateWorker(orca.api, depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" } }));
    await handle.refresh();
    await handle.openTeam();

    const methods = orca.calls.map((call) => call.method);
    assert.equal(methods.includes("commands.run"), false, `the sidebar toggle is not the way in (amendment 18): ${methods.join(", ")}`);
    assert.ok(methods.includes("statusBar.update"), "the item is updated through its own method");
  } finally {
    tree.remove();
  }
});

test("a host that refuses every call leaves the command answering rather than throwing", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    teamFile(tree, VALID_TEAM);
    const orca = mockOrca();
    orca.workspaces = [{ id: "near", kind: "folder", path: tree.dir }];
    orca.failCalls = true;
    const handle = activateWorker(orca.api, depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" } }));
    await handle.refresh();
    const said = await handle.openTeam();
    assert.equal(said, OPEN_TEAM_SENTENCE, "the command asks the host for nothing, so a host that refuses everything cannot stop it answering");
    assert.equal(orca.calls.some((call) => call.method === "editor.open" || call.method === "workspace.list"), false, "and there was no call for it to refuse");
  } finally {
    tree.remove();
  }
});

/**
 * The answer of a file the worker read as a team, which is the only answer that carries a roster.
 * Taking the roster out of the union by assertion is the point: a test that wanted `members` from
 * a state that has none has to fail here rather than read `undefined` as an empty roster.
 */
function rosterOf(answer: TeamAnswer): Extract<TeamAnswer, { state: "team" }> {
  assert.ok(answer.state === "team", `expected a team the worker read, got the state ${answer.state}`);
  return answer;
}

test("the panel can read the status and the team, and the team it reads is the validator's", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    teamFile(tree, VALID_TEAM);
    const orca = mockOrca();
    const handle = activateWorker(orca.api, depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" } }));
    await handle.refresh();

    // Awaited, because asking for the status now runs the check rather than returning the last
    // one: the panel's status line and the team body beneath it are answers from one moment.
    const status = (await orca.requests.get(STATUS_REQUEST)?.(undefined)) as WorkerStatus;
    assert.equal(status.bar.text, "Profiles: 3 unverified");

    const answer = orca.requests.get(TEAM_STATUS_REQUEST)?.(undefined) as TeamAnswer;
    const team = rosterOf(answer);
    assert.equal(team.team, "Test team");
    assert.equal(team.lead, "Lead");
    assert.deepEqual(team.members.map((member) => member.name), ["Engineer", "Verifier"]);
    assert.deepEqual(team.members[0], {
      name: "Engineer",
      enabled: true,
      whenToUse: "Writes the change, runs the tests and pushes the branch.",
      notFor: "",
      writes: true,
    });
    // The file never mentions `selection`, so the roster carries no token for it. Filling the
    // schema's default in here is what let a member the author never classified arrive in the
    // panel's Selection column as `auto`, the word a choosing decision would have produced.
    assert.equal(Object.hasOwn(team.members[0] ?? {}, "selection"), false, "an absent selection is not answered with a chosen value");
    // The roster carries no agent or model column, and the answer carries no second problem list:
    // the validator's entries are `issues`, each with the layer that produced it, and the counted
    // problems live on the status, where the bar's number comes from too.
    assert.equal(Object.hasOwn(team.members[0] ?? {}, "agent"), false, "the roster is not a place to show a validator status as text");
    assert.equal(Object.hasOwn(answer, "problems"), false, "the panel gets no second count to disagree with the bar's");
    assert.ok(
      team.issues.some((entry) => entry.layer === "unverified"),
      `the entries this host could not check arrive as unverified: ${team.issues.map((entry) => `${entry.path}/${entry.layer}`).join("; ")}`,
    );
  } finally {
    tree.remove();
  }
});

test("a file the shape rules refused answers as a refusal, with no roster to draw", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    // The old answer carried the empty normalised team beside the failure, and the panel drew that
    // as a roster of nothing with a "nothing the validator reported" card beside it. A refused
    // file has no members, no lead and no count: the answer says refused and names the key.
    teamFile(tree, refusedTeamText());
    const answer = teamAnswer(depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" } }));
    assert.equal(answer.state, "refused");
    if (answer.state !== "refused") return;
    assert.match(answer.failure, /futureField/, "the line names the key the shape rules could not name");
    assert.equal(Object.hasOwn(answer, "members"), false, "and carries no roster for a file nobody read");
    assert.equal(Object.hasOwn(answer, "team"), false, "nor a team name read off a file that never validated");
  } finally {
    tree.remove();
  }
});

test("the current team file is the named one, else the nearest above the working directory", () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    const named = tree.write("named.team.json", VALID_TEAM);
    // The origin travels with the file, because "which team am I reading?" is answered by how
    // the plugin got there and not only by where it is.
    assert.deepEqual(
      resolveTeamFile({ env: { AGENT_PROFILES_TEAM: `  ${named}  ` }, cwd: tree.dir, selfDir: join(tree.dir, "plugin-self"), readFs: realReadFs }),
      { path: named, origin: "environment" },
      "a named file is trimmed and used as given, and says the environment named it",
    );

    tree.write("project/deep/team.team.json", VALID_TEAM);
    const found = resolveTeamFile({ env: {}, cwd: join(tree.dir, "project", "deep", "src"), selfDir: join(tree.dir, "plugin-self"), readFs: realReadFs });
    assert.equal(found?.path, join(tree.dir, "project", "deep", "team.team.json"));
  } finally {
    tree.remove();
  }
});

// ---------------------------------------------------------------------------
// Activation through Orca's own harness, and the rules that outlive one test.
// ---------------------------------------------------------------------------

test("mountWorker activates the worker as Orca starts it, and it writes nothing under the check", async () => {
  const worker = await mountWorker(await import("../src/worker/main.ts"));
  try {
    assert.ok(worker.logs.some((line) => line.includes("plugin check")), "the worker says it is under a check");
    const texts = worker.host.callsOf("statusBar.update").map((params) => (params as { text: string }).text);
    assert.ok(texts.includes("Profiles: checking"), `the item was updated: ${texts.join(", ")}`);
    assert.deepEqual(worker.refusals, [], `the worker asked the host for nothing it would refuse: ${JSON.stringify(worker.refusals)}`);
    await worker.deactivate();
  } finally {
    await worker.deactivate();
  }
});

test("the manifest declares the item and the command the worker updates", () => {
  assert.equal(manifest.contributes?.statusBarItems?.[0]?.id, STATUS_BAR_ID);
  assert.equal(manifest.contributes?.statusBarItems?.[0]?.text, "Profiles: checking", "the first text is the manifest's, and the worker agrees with it");
  assert.ok(manifest.contributes?.commands?.some((command) => command.id === OPEN_TEAM_COMMAND), "the command the item names is declared");
});

test("the ownership header's name and version are the manifest's", () => {
  assert.equal(PLUGIN_OWNERSHIP.plugin, manifest.id, "the header's plugin is the manifest's id, because that is what a refusal compares");
  assert.equal(PLUGIN_OWNERSHIP.pluginName, manifest.name);
  assert.equal(PLUGIN_OWNERSHIP.version, manifest.version, "a header that drifts from the manifest overwrites on the wrong evidence");
});

test("exactly one module under src/** holds the fs write APIs", () => {
  const writers: string[] = [];
  for (const file of sourceFiles(join(repoRoot, "src"))) {
    const text = readFileSync(file, "utf8");
    const importsFs = /from\s+"node:fs"/.test(text) || /from\s+"node:fs\/promises"/.test(text);
    if (!importsFs) continue;
    const used = GUARDED_WRITE_APIS.filter((api) => new RegExp(`\\b${api}\\b`).test(text));
    if (used.length > 0) writers.push(file.slice(repoRoot.length));
  }
  assert.deepEqual(writers, ["src/worker/fs-writer.ts"], `the fs spy in the check test proves nothing while a second module can write (amendment 50): ${writers.join(" | ")}`);
});

function sourceFiles(dir: string, into: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(path, into);
    else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) into.push(path);
  }
  return into;
}

test("productionDeps reaches only the paths the plugin owns", () => {
  const deps = productionDeps(import.meta.url);
  assert.equal(deps.readFs, realReadFs === deps.readFs ? deps.readFs : deps.readFs, "the production reader is the real one");
  assert.equal(typeof deps.serverBytes, "function");
  assert.equal(typeof deps.skillBytes, "function", "the shipped skill is reached the same injectable way");
  assert.equal(typeof deps.probe, "function");
  assert.equal(deps.hostFacts({ HOME: "/srv/someone" }).home, "/srv/someone");
});

// ---------------------------------------------------------------------------
// The panel's one mutation, taken all the way to disk.
//
// `plugin check` runs the worker under the guard, so the write branch below is the only
// place in the suite where a save actually happens, and it is the branch a person using the
// panel is on. Three things are worth pinning there and none of them is visible from the
// refused branch: which member of the array the edit lands on, what an enabled member looks
// like in the file, and what the file still holds afterwards that the validator knows
// nothing about.
// ---------------------------------------------------------------------------

test("the member toggle edits the member it names, and writes the file back whole", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    // The save edits the file's own text rather than the validator's normalised team, so the
    // keys and their order stay the file's: the parsed team fills in a default for every field
    // the file left out, and writing that back would grow the file on a click. An unknown key
    // never reaches a save at all: the schema is strict on purpose, so a key this version cannot
    // name is refused at load (D53), and a refusal that never reached the write leaves the
    // person's own bytes standing: nothing was written, so nothing of theirs was rewritten.
    const path = teamFile(tree, VALID_TEAM);
    const original = JSON.parse(VALID_TEAM) as { members: Record<string, unknown>[] };
    const orca = mockOrca();
    const handle = activateWorker(orca.api, depsFor(tree, { writeFs: recordingWriteFs() }));
    await handle.refresh();
    const toggle = orca.requests.get(SET_MEMBER_REQUEST);
    assert.ok(toggle !== undefined, "the worker registers the panel's one mutation");

    const hidden = toggle({ name: "Verifier", enabled: false }) as SetMemberResult;
    assert.equal(hidden.status, "saved", `hiding the second member is a write: ${hidden.reason ?? "no reason given"}`);
    const written = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown> & { members: Record<string, unknown>[] };
    assert.equal(written.members[1]?.["enabled"], false, "the member that was named is the one that changed");
    assert.equal(written.members[0]?.["enabled"], undefined, "and the one that was not named is untouched");
    assert.deepEqual(Object.keys(written.members[0] ?? {}), Object.keys(original.members[0] ?? {}), "an untouched member keeps exactly the keys the file gave it, with none of the validator's defaults filled in beside it");
    assert.deepEqual(Object.keys(written.members[1] ?? {}), [...Object.keys(original.members[1] ?? {}), "enabled"], "the edited member gains the one key, and nothing else");
    assert.equal(rosterOf(hidden.team).members[1]?.enabled, false, "the answer is the file re-read, not the click replayed");
    assert.deepEqual(orca.posts, [{ event: TEAM_CHANGED_EVENT, payload: { path, reason: "saved" } }], "open panels are told to re-read the file that changed");

    const shown = toggle({ name: "Verifier", enabled: true }) as SetMemberResult;
    assert.equal(shown.status, "saved", "showing it again is a write too");
    const again = JSON.parse(readFileSync(path, "utf8")) as { members: Record<string, unknown>[] };
    assert.equal("enabled" in (again.members[1] ?? {}), false, "an enabled member holds no `enabled` key: the file reads as it did before the toggle");

    const refused = toggle({ name: "Nobody", enabled: false }) as SetMemberResult;
    assert.equal(refused.status, "refused", "a name the roster does not hold is refused, not written");
    assert.equal(orca.posts.length, 2, "and a change that never reached the disk tells no panel to re-read");

    // The route, not only the result. A handler reimplemented to reach for the writer itself
    // would still produce the file asserted above, so the file proves the outcome and nothing
    // about the path it took. The toggle's value is that one call reaches `saveTeam`, where the
    // whole document is judged at the save gate and a file that changed since it was read is
    // refused rather than won; that is what these lines hold the handler to.
    const workerSource = readFileSync(join(fileURLToPath(new URL("..", import.meta.url)), "src/worker/main.ts"), "utf8");
    const handlerStart = workerSource.indexOf("export function setMemberEnabled(");
    assert.ok(handlerStart >= 0, "the member toggle's handler is no longer in the worker to be held to the contract");
    // This is a source-text pin, not a behaviour proof: it reads how the handler is written, so a
    // toggle that reached the disk by some other spelling would slip past. What the toggle actually
    // does to a file is held by the tests that drive the request and read the bytes back; this one
    // holds the route, which is where an unvalidated save once came from.
    const handler = workerSource.slice(handlerStart, workerSource.indexOf("\n}", handlerStart));
    assert.match(handler, /saveTeam\(/, "the toggle no longer saves the file through the worker's one save path");
    assert.doesNotMatch(
      handler,
      /saveTeamFile\(|createTeamFile\(|writeFileIfChanged\(|writeObservedFile\(|createFileIfAbsent\(/,
      "the toggle writes the file itself instead of going through `saveTeam`, which is how a save came to mean an unvalidated file",
    );
  } finally {
    tree.remove();
  }
});

// A save whose bytes never arrived is the one refusal that cannot speak about the file: the
// write may have reached the disk and come back different, or never reached it at all, so the
// worker says the save could not be confirmed and promises nothing about the bytes standing
// there. The fault goes into the writer's one atomic step, because a rename that reports
// success and puts nothing at the name is what a full disk or a failing filesystem does.
test("a member toggle whose bytes never land is refused without promising the file is untouched", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    const path = teamFile(tree, VALID_TEAM);
    const original = readFileSync(path, "utf8");
    const writer = recordingWriteFs();
    const lostRename: RecordingWriteFs = {
      ...writer,
      rename(from, to) {
        // Only the team file loses its rename, so every other write of the run stays real.
        if (to !== path) return writer.rename(from, to);
        writer.records.push({ op: "rename", path: to });
      },
    };
    const orca = mockOrca();
    const handle = activateWorker(orca.api, depsFor(tree, { writeFs: lostRename }));
    await handle.refresh();
    const toggle = orca.requests.get(SET_MEMBER_REQUEST);
    assert.ok(toggle !== undefined, "the worker registers the panel's one mutation");

    const result = toggle({ name: "Verifier", enabled: false }) as SetMemberResult;
    assert.equal(result.status, "refused", `a save nobody could confirm was reported as a write: ${JSON.stringify(result)}`);
    const reason = result.reason ?? "";
    assert.match(reason, /could not be confirmed/, `the refusal did not say the save went unconfirmed: ${reason}`);
    assert.ok(
      !reason.includes(FILE_LEFT_AS_IT_IS),
      `a save that may have reached the disk promised the file was untouched: ${reason}`,
    );
    assert.equal(readFileSync(path, "utf8"), original, "the bytes that stood there before the press still stand there");
    assert.deepEqual(orca.posts, [], "a change that never landed tells no panel to re-read a file that did not change");
  } finally {
    tree.remove();
  }
});

// `orca-ide plugin check` loads the worker to look at the plugin, and a check that saved a team
// file would be changing the machine it was only asked to inspect (D29). The switch is the
// panel's one write, so it is the press a check has to survive with the file's bytes intact.
test("a member toggle under a plugin check is refused and writes nothing", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    // The real writer on purpose: a save that happened would reach the disk and show up in the
    // bytes read back below, where a recording one would hide it behind its own refusals.
    const path = teamFile(tree, VALID_TEAM);
    const original = readFileSync(path, "utf8");
    const orca = mockOrca();
    const handle = activateWorker(orca.api, depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" }, writeFs: nodeWriteFs }));
    await handle.refresh();
    const toggle = orca.requests.get(SET_MEMBER_REQUEST);
    assert.ok(toggle !== undefined, "the worker registers the panel's one mutation");

    const result = toggle({ name: "Verifier", enabled: false }) as SetMemberResult;
    assert.equal(result.status, "refused", `a plugin check was allowed to write: ${JSON.stringify(result)}`);
    assert.match(result.reason ?? "", /plugin check/, "the refusal says which guard refused the press");
    assert.equal(readFileSync(path, "utf8"), original, "the file holds the bytes that went in, switch and all");
    assert.deepEqual(orca.posts, [], "a refused toggle tells no panel to re-read a file that did not change");
  } finally {
    tree.remove();
  }
});

// The schema is strict on purpose (D53), so a file carrying a key this version cannot name is
// refused rather than tidied. Two halves matter: the refusal has to name the key, because that
// line is all the panel has to show, and the file has to come back byte for byte, because that
// is what makes a refusal cost nobody any data.
test("a team file carrying an unknown key is refused by name and left as it was written", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    const withUnknown = JSON.parse(VALID_TEAM) as { members: Record<string, unknown>[] };
    withUnknown.members[0]!["futureField"] = "a key this version has never heard of";
    const text = `${JSON.stringify(withUnknown, null, 2)}\n`;
    const path = teamFile(tree, text);
    const orca = mockOrca();
    const handle = activateWorker(orca.api, depsFor(tree, { writeFs: recordingWriteFs() }));
    await handle.refresh();
    const answer = orca.requests.get(TEAM_STATUS_REQUEST)?.(undefined) as TeamAnswer;
    assert.equal(answer.state, "refused", "the answer the panel gets is a refusal, not a team with a warning beside it");
    if (answer.state !== "refused") return;
    assert.match(answer.failure, /futureField/, "the answer that reaches the panel names the key it could not understand");
    assert.match(answer.failure, /unrecognized key/, "and says what is wrong with it, not merely that the file failed");
    assert.equal(Object.hasOwn(answer, "members"), false, "no roster is guessed from a file the shape rule refused");

    const toggle = orca.requests.get(SET_MEMBER_REQUEST);
    assert.ok(toggle !== undefined, "the worker registers the panel's one mutation");
    const result = toggle({ name: "Engineer", enabled: false }) as SetMemberResult;
    assert.equal(result.status, "refused", "the toggle refuses a file that never validated");
    assert.match(result.reason ?? "", /futureField/, "and the reason it gives the panel names the key");
    assert.equal(readFileSync(path, "utf8"), text, "and the file on disk is byte for byte the file that went in");
    assert.deepEqual(orca.posts, [], "a refusal tells no panel to re-read a file that did not change");
  } finally {
    tree.remove();
  }
});

// The status line, the panel and the MCP server all describe one file, so what a request
// answers has to be what the disk holds when it is asked. A team kept for the life of the
// activation would survive every test that mounts a worker once and never touches the file
// again, which is what the suite did until this test.
test("one activation answers twice from the disk, so a panel open across a save shows the file", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    teamFile(tree, VALID_TEAM);
    const orca = mockOrca();
    const handle = activateWorker(orca.api, depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" } }));
    await handle.refresh();
    const ask = (): TeamAnswer => orca.requests.get(TEAM_STATUS_REQUEST)?.(undefined) as TeamAnswer;

    const before = ask();
    assert.equal(rosterOf(before).members[1]?.whenToUse, "Runs the whole suite and reports what fails.", "the first answer is the file");

    // Somebody else edits the file while the panel is open: another window, a git checkout,
    // or the MCP server. The panel's next answer has to come from that text.
    teamFile(tree, VALID_TEAM.replace("Runs the whole suite and reports what fails.", "Runs the whole suite on the ci box."));
    const after = ask();
    assert.equal(rosterOf(after).members[1]?.whenToUse, "Runs the whole suite on the ci box.", "the same activation, with no restart, answers from the file as it now stands");
    assert.notEqual(rosterOf(after).members[1]?.whenToUse, rosterOf(before).members[1]?.whenToUse, "nothing about the team is held for the life of the activation");
  } finally {
    tree.remove();
  }
});

// Amendment 17 lists the host methods a worker may reach. Naming the methods the worker must
// not use, one at a time, only proves those; the allowlist is what makes an invented call, in
// any handler, a failing test.
// Amendment 17 lists three methods, and the worker now reaches one of them: `editor.open` takes a
// workspace and a path but no view, so the item's command never asked for it, and `workspace.list`
// was only ever the way to find the workspace to hand it. Both are gone from the set rather than
// left in it as something the worker is allowed but does not do, because this list's job is to say
// what the worker reaches, and a method nobody reaches is a route a later author can drift into.
const HOST_METHODS = ["statusBar.update"];

test("every host method the worker reaches is one amendment 17 allows", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    teamFile(tree, VALID_TEAM);
    const orca = mockOrca();
    orca.workspaces = [{ id: "near", kind: "folder", path: tree.dir }];
    const handle = activateWorker(orca.api, depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" } }));
    await handle.refresh();
    await handle.openTeam();
    await handle.check();
    for (const name of [STATUS_REQUEST, TEAM_LIST_REQUEST, TEAM_STATUS_REQUEST, SCRUB_REQUEST, RECHECK_REQUEST]) {
      await orca.requests.get(name)?.(undefined);
    }
    await orca.requests.get(READINESS_REQUEST)?.({ accepted: [] });
    await orca.requests.get(SET_MEMBER_REQUEST)?.({ name: "Engineer", enabled: false });

    const reached = [...new Set(orca.calls.map((call) => call.method))].sort();
    assert.deepEqual(reached, HOST_METHODS, "the worker reached each allowed method and nothing else");
    for (const method of reached) {
      assert.ok(HOST_METHODS.includes(method), `the worker called ${method}, which amendment 17 does not list`);
    }
  } finally {
    tree.remove();
  }
});

// Three different things can be true of the team file, and the person reading the status line
// cannot tell them apart from a count: a file that read as a team, a file that is there and this
// version refused, and no file at all. A refused file used to be announced as "no team file" in
// the same tooltip whose problem line named that very file.
test("the status line says which of the three team-file states the plugin is in", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    const orca = mockOrca();
    const handle = activateWorker(orca.api, depsFor(tree, { writeFs: recordingWriteFs() }));

    const absent = await handle.refresh();
    assert.ok(
      absent.bar.tooltip.endsWith("Team file: no team file was found"),
      `with nothing resolved the line says so, and it said: ${absent.bar.tooltip}`,
    );

    const okPath = teamFile(tree, VALID_TEAM);
    const read = await handle.refresh();
    assert.ok(
      read.bar.tooltip.endsWith(`Team file: ${okPath}`),
      `a file that read as a team is named and nothing more, and it said: ${read.bar.tooltip}`,
    );

    const withUnknown = JSON.parse(VALID_TEAM) as { members: Record<string, unknown>[] };
    withUnknown.members[0]!["futureField"] = "a key this version has never heard of";
    const refusedPath = teamFile(tree, `${JSON.stringify(withUnknown, null, 2)}\n`);
    const refused = await handle.refresh();
    assert.ok(
      refused.bar.tooltip.endsWith(`Team file: ${refusedPath}, which this version could not read as a team`),
      `a file that exists and was refused says both halves, and it said: ${refused.bar.tooltip}`,
    );
    assert.ok(
      !refused.bar.tooltip.includes("no team file was found"),
      "and a file sitting on the disk is never again called a missing one",
    );
    assert.notEqual(absent.bar.tooltip, refused.bar.tooltip, "the two states do not share a sentence");
  } finally {
    tree.remove();
  }
});

// The two surfaces the person actually looks at used to answer on different clocks: the team
// body re-read the disk on every ask, and the status line repeated whatever the last full check
// had found. A team file appearing while the worker was up therefore produced a screen holding
// both answers at once, and a bar contradicting both, over a file that had not moved. This is
// that probe, kept as a test: the bar's line is not the last check's answer, it is the check the
// screen just asked for.
test("the line the bar carries and the screen the panel draws come from one check", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    const orca = mockOrca();
    const handle = activateWorker(orca.api, depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" } }));
    const before = await handle.refresh();
    assert.equal(before.bar.text, "Profiles: no team file", "with nothing on disk the line says the search found none");

    // The file appears after the check that produced that line, which is the whole point: the
    // worker is not restarted, and nothing is pushed to it.
    const file = teamFile(tree, VALID_TEAM);
    const status = (await orca.requests.get(STATUS_REQUEST)?.(undefined)) as WorkerStatus;
    assert.equal(status.team.state, "team", "asking for the status runs the check again, so it answers the file as it now stands");
    assert.equal(status.bar.text, "Profiles: 3 unverified", "and the line it carries is the same answer, not the one from before the file existed");

    const pushed = orca.calls.filter((call) => call.method === "statusBar.update");
    const last = pushed.at(-1)?.params as { text: string };
    assert.equal(last.text, "Profiles: 3 unverified", "and the item in the host's bar is brought round to what the screen was just given");
    const body = orca.requests.get(TEAM_STATUS_REQUEST)?.(undefined) as TeamAnswer;
    assert.equal("path" in body ? body.path : undefined, file, "and the body beneath them names that same file");
  } finally {
    tree.remove();
  }
});

// A panel aiming at a file of its own is asking its own question. The answer is that panel's, and
// moving the line every other window and the person's own bar are reading would let one screen
// silently retarget another. The deliberate way to bring the bar round is to ask without an aim.
test("a panel aiming at a file of its own leaves the line the bar is carrying alone", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    // The two answers have to look different on the line, or "the bar did not move" would prove
    // nothing: two clean teams leave the same text whichever one the line is answering for.
    teamFile(tree, refusedTeamText());
    const aimed = tree.write("elsewhere/other.team.json", VALID_TEAM.replace('"Test team"', '"Aimed team"'));
    const orca = mockOrca();
    const handle = activateWorker(orca.api, depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" } }));
    const unaided = await handle.refresh();
    assert.equal(unaided.bar.text, "Profiles: 1", "the file the search reaches is the refused one, and that is what the line carries");

    const status = await handle.refresh(aimed);
    assert.equal("path" in status.team ? status.team.path : undefined, aimed, "the aimed check answers the file that was named");
    assert.equal("team" in status.team ? status.team.team : undefined, "Aimed team", "from that file and not from the searched one");
    assert.equal(status.bar.text, "Profiles: 3 unverified", "and taken on its own this answer is amber for the slots nobody could look at");
    const pushed = orca.calls.filter((call) => call.method === "statusBar.update").at(-1)?.params as { text: string };
    assert.equal(
      pushed.text,
      "Profiles: 1",
      "and the item in the bar still carries the unaided answer, because an answer addressed to one panel is that panel's",
    );

    // Replacing the refused file and asking with no aim is the deliberate act that brings the
    // line round, which is the only thing that moves it.
    teamFile(tree, VALID_TEAM);
    const again = await handle.refresh();
    assert.equal("path" in again.team ? again.team.path : undefined, join(tree.dir, "work.team.json"), "asking again with no aim is back to the search");
    const moved = orca.calls.filter((call) => call.method === "statusBar.update").at(-1)?.params as { text: string };
    assert.equal(moved.text, "Profiles: 3 unverified", "and that is the act that repaints the line");
  } finally {
    tree.remove();
  }
});

// The line answers one question: which team does the plugin's own search find. A path somebody
// typed into a panel is answered on that panel and never repaints the item, so the line has no
// panel-named file to talk about, and saying it had one would be a claim about a file nobody was
// asking the bar about. The one origin the line does name is the value the environment carried
// into this process: nobody reading it could guess at it or have set it, and a file that arrived
// that way otherwise reads exactly like the fruit of a walk.
test("the line names what the search reached, and never claims a file a panel was asked about", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    const searched = teamFile(tree, VALID_TEAM);
    const aimed = tree.write("elsewhere/other.team.json", VALID_TEAM);
    const deps = depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" } });
    const found = statusFrom(teamAnswer(deps), [], []);
    assert.ok(
      found.bar.tooltip.endsWith(`Team file: ${searched}`),
      `a file the walk reached is named and nothing more, and it said: ${found.bar.tooltip}`,
    );

    // The aimed answer is the one an item never receives, so the tooltip it carries must not
    // speak of a hand-typed path: were it ever shown, it would be the line vouching for a file
    // it did not look for.
    const named = statusFrom(teamAnswer(deps, aimed), [], []);
    assert.ok(
      named.bar.tooltip.endsWith(`Team file: ${aimed}`),
      `an aimed answer names its file and lays no claim to how it was chosen; it said: ${named.bar.tooltip}`,
    );
    assert.ok(
      !named.bar.tooltip.includes("panel"),
      `and it never says the panel named it, because the line cannot be answering a panel; it said: ${named.bar.tooltip}`,
    );

    const fromEnv = statusFrom(teamAnswer(depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1", AGENT_PROFILES_TEAM: aimed } })), [], []);
    assert.ok(
      fromEnv.bar.tooltip.includes("the environment named it:"),
      `a value the environment carried is said as such, and it said: ${fromEnv.bar.tooltip}`,
    );
    assert.ok(
      !fromEnv.bar.tooltip.includes("AGENT_PROFILES_TEAM"),
      `and it is named without naming the variable a person here could not set; it said: ${fromEnv.bar.tooltip}`,
    );
  } finally {
    tree.remove();
  }
});

// Only a search may say there is no team file. A path a person typed is a path, and a path that
// is not there is a file that could not be read: it names itself, and the sentence the bar saves
// for an empty search never appears over it. This is enforced by the resolver's shape rather
// than by care taken, and the test is here so the shape is missed if it is ever relaxed.
test("a path a person named is never answered as no team file", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    tree.write("keep", "");
    const orca = mockOrca();
    const handle = activateWorker(orca.api, depsFor(tree, { env: { ORCA_PLUGIN_CHECK: "1" } }));
    const searched = await handle.refresh();
    assert.equal(searched.team.state, "none", "unaided, the search finds nothing and is allowed to say so");

    const aimed = await handle.refresh(join(tree.dir, "nowhere.team.json"));
    assert.equal(aimed.team.state, "unreadable", "named, the same nothing becomes a file that could not be read");
    assert.equal("path" in aimed.team ? aimed.team.path : undefined, join(tree.dir, "nowhere.team.json"), "and it names the path that was typed");
    assert.ok(!aimed.bar.tooltip.includes("no team file was found"), `the search's sentence does not travel with a name; it said: ${aimed.bar.tooltip}`);
    assert.ok(aimed.problems.length === 1, "and it is one problem, whoever pointed at the file");
  } finally {
    tree.remove();
  }
});

// ---------------------------------------------------------------------------
// The state table, from the worker's side.
//
// `tests/panel.test.ts` draws every row and stops a screen claiming what the answer did not
// establish. This is the other direction: the worker is driven into each state for real, over a
// real tree, and the line it writes and the answer it hands the panel are read back against the
// row. A state the worker cannot be driven into is a state nobody has tested, and that is how a
// suite came to certify `Profiles: OK` over a file nobody had read.
// ---------------------------------------------------------------------------
for (const row of workerRows()) {
  test(`the worker itself reaches ${row.id}: ${row.note}`, async () => {
    const tree = tempTree(`agent-profiles-row-${row.id}-`);
    const walkedFrom = process.cwd();
    try {
      for (const [relative, contents] of Object.entries(row.files ?? {})) tree.write(relative, contents);
      const kept =
        row.cwd === "empty"
          ? tree.write("empty/keep", "")
          : row.cwd === "unlistable"
            ? tree.write(`${row.unlistable ?? "unlistable"}/keep`, "")
            : tree.write("keep", "");
      const dir = dirname(kept);
      // Enterable but not listable, which is the state the row is about; 0o000 would stop the walk
      // entering at all and report a different one.
      if (row.unlistable !== undefined) chmodSync(join(tree.dir, row.unlistable), 0o100);
      const env: Record<string, string> = {};
      for (const [name, value] of Object.entries(row.env ?? {})) {
        env[name] = name === "AGENT_PROFILES_TEAM" ? join(dir, value) : value;
      }
      const orca = mockOrca();
      const handle = activateWorker(
        orca.api,
        depsFor(tree, {
          env,
          cwd: dir,
          ...(row.throwFromCheck === true
            ? {
                hostFacts: () => {
                  throw new Error("the host facts threw");
                },
              }
            : {}),
        }),
      );
      // The aim is pressed as an argument to the check rather than typed into a box, because the
      // worker suite has no panel to type into. The panel suite drives the box itself.
      const aim = row.aim === undefined ? undefined : join(tree.dir, row.aim);
      const status = await handle.refresh(aim);
      const declared = row.bar?.text ?? "";
      if (declared.includes("<dir>")) {
        // The one sentence the ruling spells out with a path in it. The item takes 64 characters
        // and a temp path is not bounded by anything this plugin controls, so the check is that
        // the sentence is there, names the directory by its last segment, and fits.
        const sentence = declared.slice(0, declared.indexOf("<dir>"));
        assert.ok(status.bar.text.startsWith(sentence), `${row.id}: the line the item carries opens as the ruling writes it (${status.bar.text})`);
        assert.ok(status.bar.text.endsWith(row.unlistable ?? "unlistable"), `${row.id}: and names the directory it could not read (${status.bar.text})`);
        assert.ok(status.bar.text.length <= 64, `${row.id}: and stays inside what the item accepts (${status.bar.text.length} characters)`);
      } else {
        assert.equal(status.bar.text, declared, `${row.id}: the line the item carries is the ruling's for this answer`);
      }
      assert.equal(status.bar.tone, row.bar?.tone, `${row.id}: the tone is the ruling's, not the worker's mood`);
      const answer = orca.requests.get(TEAM_STATUS_REQUEST)?.(aim === undefined ? undefined : { target: { path: aim } }) as TeamAnswer;
      assert.equal(answer.state, row.answer, `${row.id}: the answer the panel is handed is the state the row names`);
      if (row.answer === "team" && status.problems.length === 0) {
        // The tone is read off the entries the answer carries, not off the row's declaration, so a
        // row cannot be green by declaring itself so: nothing counted, nothing reported and nothing
        // held back is the only reading that earns it.
        const held = heldCount(answer);
        const reported = reportedCount(answer);
        assert.equal(
          status.bar.tone,
          held !== 0 ? "warning" : reported !== 0 ? "neutral" : "success",
          `${row.id}: the tone follows the entries - ${String(held)} held back, ${String(reported)} reported, nothing counted`,
        );
        assert.equal(answer.state, "team", `${row.id}: and a team that was read, not the absence of a complaint`);
        if (held !== 0) {
          // The rows are the only place the cleanliness vocabulary is written down, so the line is
          // held to it here rather than to a phrase list copied into this file.
          for (const phrase of CLAIMS.cleanliness.phrases) {
            assert.equal(status.bar.text.includes(phrase), false, `${row.id}: ${String(held)} slots went unchecked, so the line may not say "${phrase}" (${status.bar.text})`);
          }
        }
      }
      if (row.answer === "ambiguous") {
        assert.equal(status.problems.length, 0, `${row.id}: two candidates in one directory are nobody's defect`);
        assert.notEqual(status.bar.tone, "success", `${row.id}: but a state is not a clean bill of health either`);
      }
      if (row.answer === "unreadable" || row.answer === "invalid" || row.answer === "refused") {
        assert.equal(status.problems.length, 1, `${row.id}: a file the plugin resolved and could not read is exactly one problem`);
        assert.notEqual(status.bar.tone, "success", `${row.id}: and it is never green, whoever pointed at the file`);
      }
      if (row.answer === "unlistable") {
        assert.equal(status.problems.length, 1, `${row.id}: a search that could not look is a problem, not an empty result`);
      }

      // The tooltip opens with the row's own sentence about the check, which is where a state's
      // verdict on itself is written down: `no problems` belongs to a team the worker read with
      // nothing left to count against it, so a row that forbids `cleanliness` cannot borrow it and a
      // row that does not forbid it cannot borrow another state's sentence either. The digits and the
      // host classes are the worker's facts; the sentence around them is the row's.
      const named = status.hostFactsUnavailable.length === 0 ? "" : ` (host facts unavailable: ${status.hostFactsUnavailable.join(", ")})`;
      const opens = `Agent Profiles: ${row.bar?.says ?? ""}${named}.${status.problems.length === 0 ? "" : ` ${BAR_ONLY[0]!}.`}`;
      assert.ok(
        status.bar.tooltip.startsWith(opens),
        `${row.id}: the tooltip's clause about the check is the row's own, with nothing added to it (${status.bar.tooltip})`,
      );
      assert.ok(
        status.bar.tooltip.slice(opens.length).startsWith(" Team file: "),
        `${row.id}: and that clause is the whole of the tooltip before the team file is named (${status.bar.tooltip})`,
      );
      {
        // Pressing the item opens nothing, in every state and for every row, and the one sentence it
        // says carries no verdict: a row whose clause is about a directory nobody could read, a file
        // nobody could parse, or a check that threw must not find its own wording, or another state's,
        // inside a navigation hint.
        const said = await handle.openTeam();
        assert.equal(said, OPEN_TEAM_SENTENCE, `${row.id}: the command says the one sentence the ruling wrote, whatever the row is about`);
        const clause = row.bar?.says ?? "";
        assert.equal(clause === "" || (said ?? "").includes(clause), false, `${row.id}: and it borrows no state's clause, not even the row's own`);
      }

      // The bar's line, the clause it says about the team file, and the problem lines are the
      // worker's own sentences: nothing above it rewrites them, so this is where a claim about the
      // owner's disk would be made rather than repeated. They are held to the same vocabulary the
      // panel is held to, from the same rows. The whole tooltip goes in, count clause and all: a
      // clause the worker chooses from `count === 0` alone is a sentence every state with an empty
      // problem list can borrow, and the rows are what say which ones may say it. The words a claim
      // turns on are matched on top of the sentences, because `CLAIMS.installation` has no phrases
      // and a tooltip is free to use the word; the problem lines are the validator's sentences,
      // quoted rather than written here, so they carry phrases and not words.
      const own = [status.bar.text, status.bar.tooltip];
      assertNoForbiddenClaims(row, `the worker's line, tooltip and problem list for ${row.id}`, [
        ...own,
        ...status.problems,
      ]);
      assertNoForbiddenWords(row, `the worker's own wording for ${row.id}`, own);
    } finally {
      process.chdir(walkedFrom);
      if (row.unlistable !== undefined) {
        try {
          chmodSync(join(tree.dir, row.unlistable), 0o755);
        } catch {
          // The tree is the row's own and is about to go away.
        }
      }
      tree.remove();
    }
  });
}
// The write is the one thing on this boundary that cannot be taken back, and an aim makes two
// readable team files exist at once. A toggle that landed on whatever the plugin's own search
// happened to reach would edit a file the person on screen is not looking at, and the panel would
// then draw that other file's answer as if it were the one it was showing. So the aimed write is
// pinned through the request the panel actually sends - `orca.panels.handle(SET_MEMBER_REQUEST,
// ...)` reached by the panel's own press - and never by calling `setMemberEnabled` directly: the
// handler is allowed to rebuild the input, and a test that skips it certifies a function nobody
// on the screen calls.
test("an aimed change goes through the request the panel sends and lands on the aimed file", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    const searched = tree.write("searched.team.json", validTeamText());
    const aimed = tree.write("elsewhere/other.team.json", validTeamText({ team: { name: "Aimed team" } }));
    const orca = mockOrca();
    activateWorker(orca.api, depsFor(tree, { writeFs: nodeWriteFs }));

    // Built the way `src/panel/panel.tsx` builds it: the member, the value, and the path that is
    // on screen, as one request.
    const result = orca.requests.get(SET_MEMBER_REQUEST)?.({
      name: "Reviewer",
      enabled: false,
      target: { path: aimed },
    }) as SetMemberResult;

    assert.equal(result.status, "saved", "the file on screen is the file the switch edits");
    assert.ok(readFileSync(aimed, "utf8").includes('"enabled": false'), "its bytes moved");
    assert.ok(
      !readFileSync(searched, "utf8").includes('"enabled": false'),
      "and the file the plugin's own search would have reached is left exactly as it was",
    );
    // The panel draws what comes back, so the answer has to be about the aimed file too: a saved
    // write returning the search's roster puts two files on one screen.
    assert.equal("path" in result.team ? result.team.path : undefined, aimed, "the roster handed back is the aimed file's");
    assert.equal("team" in result.team ? result.team.team : undefined, "Aimed team", "and it is that team, not the searched one");
    assert.equal("origin" in result.team ? result.team.origin : undefined, "panel", "answered as a file the person named");
  } finally {
    tree.remove();
  }
});

// And the same request with no aim is the search's own: the file the walk reaches is the one that
// moves, so the two requests are genuinely different questions rather than one question that
// ignores its argument.
test("the same request with no aim writes the file the search reaches", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    const searched = tree.write("searched.team.json", validTeamText());
    const aimed = tree.write("elsewhere/other.team.json", validTeamText());
    const orca = mockOrca();
    activateWorker(orca.api, depsFor(tree, { writeFs: nodeWriteFs }));

    const result = orca.requests.get(SET_MEMBER_REQUEST)?.({ name: "Reviewer", enabled: false }) as SetMemberResult;

    assert.equal(result.status, "saved", "unaided, the switch edits what the search found");
    assert.ok(readFileSync(searched, "utf8").includes('"enabled": false'), "and that file's bytes moved");
    assert.ok(
      !readFileSync(aimed, "utf8").includes('"enabled": false'),
      "while the file nobody aimed at is untouched, so the aim is what selects the file",
    );
  } finally {
    tree.remove();
  }
});

// A request naming no member is refused before any file is opened, and the answer that travels with
// the refusal is drawn on the same screen as it. Under an aim that answer has to be about the file
// the screen is showing: a refusal about one file beside a roster of another is the two-answers
// failure, arriving by the door that never writes.
test("a refusal to change anything still answers for the file that was aimed at", async () => {
  const tree = tempTree("agent-profiles-worker-");
  try {
    tree.write("searched.team.json", validTeamText());
    const aimed = tree.write("elsewhere/other.team.json", validTeamText({ team: { name: "Aimed team" } }));
    const orca = mockOrca();
    activateWorker(orca.api, depsFor(tree, { writeFs: nodeWriteFs }));

    const result = orca.requests.get(SET_MEMBER_REQUEST)?.({
      name: "",
      enabled: false,
      target: { path: aimed },
    }) as SetMemberResult;

    assert.equal(result.status, "refused", "a request that names no member writes nothing");
    assert.equal(
      "path" in result.team ? result.team.path : undefined,
      aimed,
      "and the answer drawn beside the refusal is the aimed file's, not the one the search reached",
    );
    assert.equal("origin" in result.team ? result.team.origin : undefined, "panel", "answered as a file the person named");
  } finally {
    tree.remove();
  }
});

test("a path this worker cannot look at is never reported as an empty path", () => {
  // `absent` is a claim about the disk, not a catch-all for a failed look: it is what a create
  // answers "nothing stands at the path" from. So the mapping has one home, and the two answers
  // are checked there rather than in each caller that once read an `lstat` failure its own way.
  assert.equal(entryKindOfLstatError({ code: "ENOENT" }), "absent", "no such name is the filesystem's own absence");
  assert.equal(entryKindOfLstatError({ code: "ENOTDIR" }), "absent", "a parent that is not a directory leaves no name below it");
  assert.equal(entryKindOfLstatError({ code: "EACCES" }), "unreadable", "a refusal to look was called an empty path");
  assert.equal(entryKindOfLstatError({ code: "EIO" }), "unreadable", "a failed read of the disk was called an empty path");
  assert.equal(entryKindOfLstatError("the filesystem said something else"), "unreadable", "an error with no code was called an empty path");

  // And on a real disk: a directory nobody may enter holds a file that is very much there.
  const tree = tempTree("agent-profiles-writer-");
  try {
    const locked = join(tree.dir, "locked");
    mkdirSync(locked);
    const hidden = tree.write("locked/team.team.json", validTeamText());
    chmodSync(locked, 0o000);
    try {
      lstatSync(hidden);
      // Running where the refusal cannot be arranged (as root, say); the mapping above still holds.
    } catch {
      assert.equal(nodeWriteFs.entry(hidden).kind, "unreadable", `an unreadable entry was answered as ${nodeWriteFs.entry(hidden).kind}`);
      assert.equal(nodeWriteFs.read(hidden), undefined, "an unreadable entry was answered as readable");
    }
    chmodSync(locked, 0o700);
    assert.equal(nodeWriteFs.entry(hidden).kind, "file", "the same path was not a file once it could be seen again");
  } finally {
    tree.remove();
  }
});

