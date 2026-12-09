// Which team file is current, decided once.
//
// The worker, the read-only MCP server and the owner-side team CLI all answer "which team am I
// reading?", and an owner who sets `AGENT_PROFILES_TEAM` or drops a `team.json` beside an
// installed file means all three at once. Two of them carried their own copy of the walk upward
// at different times, which is how one folder could be answered differently by two surfaces, so
// the walk and the states it ends on live in `src/shared/team-target.ts` and nothing else
// defines them. These tests hold that single definition and check the three surfaces against
// each other rather than against their own copies.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import { main as runCli } from "../src/cli/team-cli.ts";
import { codePresetProvider } from "../src/shared/preset-provider.ts";
import { handleLine, resolveTeamSource } from "../src/mcp-server/server.ts";
import { teamAnswer } from "../src/worker/main.ts";
import { isAbsenceError, nearestTeamFile, nodeReadFs, readCause, resolveTeamTarget } from "../src/shared/team-target.ts";
import { entryKindOfLstatError } from "../src/worker/fs-writer.ts";
import { relativeImports } from "./import-graph.ts";
import { realReadFs, recordingWriteFs, validTeamText } from "./team-fixtures.ts";
import { assertNoForbiddenClaims, assertNoForbiddenWords, stateRow } from "./state-table.ts";


/**
 * The team file beside the running program, asked of the filesystem rather than assumed away.
 *
 * The step reads the name and asks the filesystem why it gave no bytes: bytes that came back make
 * that file the answer, and only a no-such-name answer (`no file at this path`) lets the walk go on
 * to a lower-priority team. `EACCES` on a parent, a link that circles and an I/O error are not
 * absence, so the run stops at the beside path and every surface answers for it with the cause the
 * filesystem gave.
 */

test("a beside file the filesystem will not answer for is the file the resolver stops at", async () => {
  const tree = tempTree("agent-profiles-beside-");
  const cwd = join(tree.dir, "project");
  mkdirSync(cwd, { recursive: true });
  // A team the upward walk would happily answer with. Choosing it is the failure these three
  // assertions are about: it is a different owner's file, reached only because a lookup failed.
  const lowerPriority = tree.write("project/review.team.json", validTeamText());
  const locked = join(tree.dir, "installed");
  mkdirSync(locked, { recursive: true });
  const beside = join(locked, "team.json");
  writeFileSync(beside, validTeamText());
  chmodSync(locked, 0o000);
  try {
    assert.deepEqual(
      resolveTeamTarget({ argv: [], env: {}, besideDir: locked, cwd, readFs: realReadFs }),
      { path: beside, origin: "beside" },
      "a beside name the plugin could not open is answered at that name, not walked past",
    );
  } finally {
    chmodSync(locked, 0o755);
  }

  // A link that circles is the same kind of failure: the lookup did not complete, and the name is
  // not free.
  const tangles = join(tree.dir, "tangled");
  mkdirSync(tangles, { recursive: true });
  const looped = join(tangles, "team.json");
  symlinkSync(looped, looped);
  assert.deepEqual(
    resolveTeamTarget({ argv: [], env: {}, besideDir: tangles, cwd, readFs: realReadFs }),
    { path: looped, origin: "beside" },
    "a beside name that circles back on itself is answered for as well",
  );

  // The two answers that really do mean nothing stands there still let the walk go on, which is
  // how a plugin installed without a team file keeps reading the owner's working directory.
  const neverInstalled = join(tree.dir, "never-installed");
  mkdirSync(neverInstalled, { recursive: true });
  assert.deepEqual(
    resolveTeamTarget({ argv: [], env: {}, besideDir: neverInstalled, cwd, readFs: realReadFs }),
    { path: lowerPriority, origin: "working directory" },
    "a beside folder holding no such name is absence, and the walk continues",
  );
  const fileAsDir = tree.write("a-file", "");
  assert.deepEqual(
    resolveTeamTarget({ argv: [], env: {}, besideDir: fileAsDir, cwd, readFs: realReadFs }),
    { path: lowerPriority, origin: "working directory" },
    "a name whose parent is not a directory is absence too, the same reading `isAbsenceError` gives a filesystem",
  );
  tree.remove();
});

/**
 * One blocked beside file, answered at its own path by the worker, the read-only server and the
 * command line. The block is whatever the filesystem's answer is, so the surfaces are held to the
 * same claim: the file the install named is the file they read, unreadable or not, and a lookup
 * that failed is never reported as a file that was never installed.
 */
async function assertBlockedBesideIsAnsweredAtItsOwnPath(cwd: string, besideDir: string, beside: string): Promise<void> {
  const worker = teamAnswer({ env: {}, cwd, selfDir: besideDir, readFs: realReadFs });
  assert.equal(worker.state, "unreadable", `the worker answers for the file it could not read: ${JSON.stringify(worker)}`);
  if (worker.state === "unreadable") {
    assert.equal(worker.path, beside, "and it names the beside file, not the working directory's");
    assert.equal(worker.origin, "beside", "and says where it came from");
    assert.equal(worker.cause, "not readable", "with the reason the filesystem gave, which is not `no file at this path`");
  }

  const server = resolveTeamSource({ argv: [], env: {}, serverDir: besideDir, cwd, readFs: realReadFs });
  assert.deepEqual(server, { path: beside, origin: "beside server" }, "the server hands back the beside file it chose, unreadable or not");
  // Choosing that file is half of the server's surface; the reply an agent actually reads comes
  // from reading it, so the refusal has to name this file rather than fall back to another.
  const asked = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_profiles", arguments: {} } });
  const said = JSON.stringify(handleLine(asked, server)?.result ?? {});
  assert.match(said, /could not be read/, `the server reads the beside file it chose and says it could not: ${said}`);
  assert.ok(said.includes(beside), `and the refusal names that file: ${said}`);
  assert.doesNotMatch(said, /review\.team\.json/, `it does not answer with the lower-priority team: ${said}`);

  const err: string[] = [];
  const code = await runCli(["validate"], {
    env: {},
    cwd,
    selfDir: besideDir,
    readFs: realReadFs,
    writeFs: recordingWriteFs(),
    out: () => undefined,
    err: (line) => void err.push(line),
    identity: () => ({ home: "/host/home", hostName: "sandbox-host", userName: "tester-one", unavailable: [] }),
    hostFacts: () => ({ reason: "this test asked no host" }),
    diff: () => ({ kind: "unavailable", reason: "this test supplies no git" }),
    now: () => new Date("2026-12-07T05:00:00.000Z"),
    presets: codePresetProvider(),
  });
  const printed = err.join("\n");
  assert.equal(code, 2, `the CLI refuses: ${code} ${printed}`);
  assert.ok(printed.includes(beside), `the CLI names the file it could not read: ${printed}`);
  assert.doesNotMatch(printed, /no team file/, `a file the plugin could not open is never reported as absent: ${printed}`);
  assert.doesNotMatch(printed, /review\.team\.json/, `and it does not answer the lower-priority file instead: ${printed}`);
}

test("a beside file nobody may read is refused at its own path by all three surfaces", async () => {
  const tree = tempTree("agent-profiles-beside-claims-");
  const cwd = join(tree.dir, "project");
  mkdirSync(cwd, { recursive: true });
  tree.write("project/review.team.json", validTeamText());
  const locked = join(tree.dir, "installed");
  mkdirSync(locked, { recursive: true });
  const beside = join(locked, "team.json");
  writeFileSync(beside, validTeamText());
  chmodSync(locked, 0o000);
  try {
    await assertBlockedBesideIsAnsweredAtItsOwnPath(cwd, locked, beside);
  } finally {
    chmodSync(locked, 0o755);
    tree.remove();
  }
});

test("a beside file that circles back on itself is refused at its own path by all three surfaces", async () => {
  const tree = tempTree("agent-profiles-beside-loop-");
  const cwd = join(tree.dir, "project");
  mkdirSync(cwd, { recursive: true });
  tree.write("project/review.team.json", validTeamText());
  const tangles = join(tree.dir, "tangled");
  mkdirSync(tangles, { recursive: true });
  // A name that is there and cannot be read for a second reason: the lookup does not complete
  // because the link leads back to itself, which is a failed lookup rather than an empty folder.
  const looped = join(tangles, "team.json");
  symlinkSync(looped, looped);
  try {
    await assertBlockedBesideIsAnsweredAtItsOwnPath(cwd, tangles, looped);
  } finally {
    tree.remove();
  }
});
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** Every `src` file, so a definition can be counted rather than assumed absent. */
function sourceFiles(dir = "src"): string[] {
  const full = join(repoRoot, dir);
  const found: string[] = [];
  for (const entry of readdirSync(full, { withFileTypes: true })) {
    const relative = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...sourceFiles(relative));
    else if (entry.name.endsWith(".ts")) found.push(relative);
  }
  return found;
}

/** The `src` files that define `declaration`, as `name`-matching function or type definitions. */
function definers(declaration: string): string[] {
  const pattern = new RegExp(`^(?:export\\s+)?(?:async\\s+)?(?:function|type|const)\\s+${declaration}\\b`, "m");
  return sourceFiles().filter((file) => pattern.test(readFileSync(join(repoRoot, file), "utf8")));
}

test("the team-file walk and the states it ends on are defined once, in the shared resolver", async () => {
  // One implementation of each, and it is the shared module's. A second `nearestTeamFile` is
  // how the panel and the server come to name different files for one folder, and a second
  // copy of the failure states is how the two sets start meaning different things.
  for (const name of ["nearestTeamFile", "listTeamFiles", "resolveTeamTarget", "NearestTeamFile", "LoadedTeamFile", "ReadableTeamFile"]) {
    assert.deepEqual(definers(name), ["src/shared/team-target.ts"], `${name} is defined in src/shared/team-target.ts and nowhere else`);
  }
});

test("the worker's team module hands out the shared walk instead of carrying its own", async () => {
  // `teams.ts` stays the module a caller imports for team files by re-exporting the resolver.
  // Its own walk is what these tests exist to keep out.
  const source = readFileSync(join(repoRoot, "src/worker/teams.ts"), "utf8");
  assert.ok(relativeImports(source).includes("../shared/team-target.ts"), "teams.ts imports the shared resolver");
  assert.match(source, /export \{[^}]*nearestTeamFile[^}]*\} from "\.\.\/shared\/team-target\.ts"/, "and re-exports the walk from it");
});

test("the two file-naming surfaces import the shared resolver directly", async () => {
  // The MCP server cannot reach `teams.ts` at all - it would drag the write APIs into a
  // bundle checked for their absence - so it resolves through the shared module, and the CLI
  // resolves through the same call rather than a second order.
  for (const file of ["mcp-server/server.ts", "cli/team-cli.ts"]) {
    const source = readFileSync(join(repoRoot, `src/${file}`), "utf8");
    assert.ok(relativeImports(source).includes("../shared/team-target.ts"), `src/${file} imports the shared resolver`);
  }
});

test("an unlistable directory is the same answer to the worker, the MCP server and the CLI", async () => {
  // The ending S8 added is the one a copied walk loses first: a directory the search could not
  // open says nothing about what it holds, so "no team file" would be a claim nobody checked.
  // All three surfaces must name the same folder rather than one of them reporting nothing.
  const tree = tempTree("agent-profiles-one-walk-");
  tree.write("project/locked/keep", "");
  const lockedDir = join(tree.dir, "project", "locked");
  const elsewhere = tree.write("stable/keep", "");
  // Enterable but not listable: 0o000 would stop the walk entering at all, which is a
  // different fact than the one this pins.
  chmodSync(lockedDir, 0o100);
  try {
    const walk = nearestTeamFile(lockedDir, realReadFs);
    assert.deepEqual(walk, { unlistableDir: lockedDir }, "the shared walk names the directory it could not list");

    const worker = teamAnswer({ env: {}, cwd: lockedDir, selfDir: join(elsewhere, ".."), readFs: realReadFs });
    assert.deepEqual(worker, { state: "unlistable", dir: lockedDir }, "the worker says so rather than saying none");

    const server = resolveTeamSource({ argv: [], env: {}, serverDir: join(elsewhere, ".."), cwd: lockedDir, readFs: realReadFs });
    assert.ok(!("path" in server), "the server refuses instead of answering a file");
    assert.ok(server.error.includes(lockedDir), `the server names the folder it could not list: ${server.error}`);

    const err: string[] = [];
    const code = await runCli(["validate"], {
      env: {},
      cwd: lockedDir,
      selfDir: join(elsewhere, ".."),
      readFs: realReadFs,
      writeFs: recordingWriteFs(),
      out: () => undefined,
      err: (line) => void err.push(line),
      identity: () => ({ home: "/host/home", hostName: "sandbox-host", userName: "tester-one", unavailable: [] }),
      hostFacts: () => ({ reason: "this test asked no host" }),
      diff: () => ({ kind: "unavailable", reason: "this test supplies no git" }),
      now: () => new Date("2026-12-07T05:00:00.000Z"),
      presets: codePresetProvider(),
    });
    assert.equal(code, 2, "the CLI refuses");
    assert.ok(err.join("\n").includes(lockedDir), `the CLI names the same folder: ${err.join("\n")}`);
  } finally {
    chmodSync(lockedDir, 0o755);
    tree.remove();
  }
});

/**
 * The unlistable refusal, held to the state table's vocabulary rather than to a string written
 * beside each surface.
 *
 * `CLAIMS` in `tests/state-table.ts` is what the panel is held to for this state, and it is the
 * one list of what an absence claim sounds like; the MCP server and the CLI are held to it here,
 * and the worker's own sentences in `tests/worker.test.ts`, because the claim a person reads does
 * not depend on which surface printed it. This is the state where it matters most: a directory the
 * search could not list is the one answer that cannot say anything about what the folder holds,
 * and it is the only refusal either file-naming surface writes by hand.
 */
test("the unlistable refusal makes no claim about what the folder holds, on either file-naming surface", async () => {
  const tree = tempTree("agent-profiles-unlistable-claims-");
  tree.write("project/locked/keep", "");
  const lockedDir = join(tree.dir, "project", "locked");
  const elsewhere = tree.write("stable/keep", "");
  // Enterable but not listable, so the refusal is a fact about a real directory rather than an
  // argument the test handed the surface.
  chmodSync(lockedDir, 0o100);
  try {
    const row = stateRow("S2-unlistable");

    const server = resolveTeamSource({ argv: [], env: {}, serverDir: join(elsewhere, ".."), cwd: lockedDir, readFs: realReadFs });
    const err: string[] = [];
    const code = await runCli(["validate"], {
      env: {},
      cwd: lockedDir,
      selfDir: join(elsewhere, ".."),
      readFs: realReadFs,
      writeFs: recordingWriteFs(),
      out: () => undefined,
      err: (line) => void err.push(line),
      identity: () => ({ home: "/host/home", hostName: "sandbox-host", userName: "tester-one", unavailable: [] }),
      hostFacts: () => ({ reason: "this test asked no host" }),
      diff: () => ({ kind: "unavailable", reason: "this test supplies no git" }),
      now: () => new Date("2026-12-07T05:00:00.000Z"),
      presets: codePresetProvider(),
    });

    // A refusal is the only answer either surface may give over a folder it could not list, and
    // naming that folder is the least it can do. Both are settled before the claim below, so a
    // surface that answered a file fails as itself rather than as a wording problem.
    assert.ok(!("path" in server), "the server refuses instead of answering a file");
    assert.equal(code, 2, "the CLI refuses");

    // Both surfaces are asked before either is judged, so one run says what each of them claims.
    const surfaces: readonly { readonly surface: string; readonly said: readonly string[] }[] = [
      { surface: "the MCP server's refusal for an unlistable directory", said: [server.error] },
      { surface: "the CLI's refusal for an unlistable directory", said: err },
    ];
    for (const each of surfaces) {
      const text = each.said.join("\n");
      assert.ok(text.includes(lockedDir), `${each.surface} names the folder it could not list: ${text}`);
      assertNoForbiddenClaims(row, each.surface, each.said);
      assertNoForbiddenWords(row, each.surface, each.said);
    }
  } finally {
    chmodSync(lockedDir, 0o755);
    tree.remove();
  }
});

test("the shared walk still answers the one file and the ambiguous directory", async () => {
  // The two endings the resolver already had are unchanged by the merge, and they are the ones
  // the CLI and the server answer from, so they are pinned where all three surfaces read.
  const tree = tempTree("agent-profiles-walk-");
  const deep = tree.write("project/a/b/c/keep", "");
  const deepDir = dirname(deep);
  tree.write("project/a/b/c/one.team.json", validTeamText());
  assert.deepEqual(
    nearestTeamFile(deepDir, realReadFs, tree.dir),
    { path: join(deepDir, "one.team.json") },
    "the nearest directory holding one file answers with it",
  );

  tree.write("project/a/b/c/two.team.json", validTeamText());
  assert.deepEqual(
    nearestTeamFile(deepDir, realReadFs, tree.dir),
    { dir: deepDir, names: ["one.team.json", "two.team.json"] },
    "two candidates are named rather than one being guessed at",
  );
  tree.remove();
});

// ------------------------------------------------------- why a path could not be read
test("only the filesystem's own no-such-name codes say a path holds nothing", async () => {
  const errorWith = (code: string | undefined): unknown => (code === undefined ? new Error("the filesystem said nothing") : Object.assign(new Error(code), { code }));
  for (const code of ["ENOENT", "ENOTDIR"]) {
    assert.equal(isAbsenceError(errorWith(code)), true, `${code} is the filesystem saying the name is not there`);
  }
  for (const code of ["EACCES", "ELOOP", "EIO", "ENAMETOOLONG", "EPERM", "EBUSY", "ENOTEMPTY"]) {
    assert.equal(isAbsenceError(errorWith(code)), false, `${code} is the lookup failing, which is not the file being absent`);
  }
  assert.equal(isAbsenceError(errorWith(undefined)), false, "an error carrying no code says nothing about the name");
  assert.equal(isAbsenceError("ENOENT"), false, "a bare string is not the filesystem's answer");
  assert.equal(isAbsenceError(undefined), false, "and neither is nothing at all");
});

test("the writer and the reader sort one filesystem answer one way", async () => {
  // Two surfaces ask the same question, one of an `lstat` and one of a `stat`: does this code
  // mean the name is free, or that the plugin could not look. One table decides both, so a code
  // cannot mean "absent" to the bar and "unreadable" to the worker.
  for (const code of ["ENOENT", "ENOTDIR", "EACCES", "ELOOP", "EIO", "ENAMETOOLONG", "EPERM"]) {
    const error = Object.assign(new Error(code), { code });
    assert.equal(
      entryKindOfLstatError(error) === "absent",
      isAbsenceError(error),
      `${code} is sorted differently by the writer's entryKindOfLstatError and the reader's isAbsenceError`,
    );
  }
});

test("a folder the owner cannot open is unreadable, and never reported as an empty path", async () => {
  const tree = tempTree("agent-profiles-target-");
  const barred = join(tree.dir, "barred");
  mkdirSync(barred);
  try {
    const named = join(barred, "review.team.json");
    chmodSync(barred, 0o000);
    // The person named a file inside a folder nobody may open. Told it does not exist they stop
    // looking for a file that may be there; the claim the plugin can support is that it could not look.
    assert.equal(readCause(named, nodeReadFs), "not readable", "the lookup itself was refused, so the answer says it could not read");
  } finally {
    chmodSync(barred, 0o755);
    tree.remove();
  }
});

test("a name below a plain file is absent, which is one of the filesystem's own no-such-name answers", async () => {
  const tree = tempTree("agent-profiles-target-");
  try {
    const file = join(tree.dir, "not-a-folder");
    writeFileSync(file, "a file, not a directory\n");
    assert.equal(
      readCause(join(file, "review.team.json"), nodeReadFs),
      "no file at this path",
      "the component above the name is not a directory, so there is nothing below it to find",
    );
  } finally {
    tree.remove();
  }
});
