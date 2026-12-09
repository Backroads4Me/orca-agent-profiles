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
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import { main as runCli } from "../src/cli/team-cli.ts";
import { resolveTeamSource } from "../src/mcp-server/server.ts";
import { teamAnswer } from "../src/worker/main.ts";
import { isAbsenceError, nearestTeamFile, nodeReadFs, readCause } from "../src/shared/team-target.ts";
import { entryKindOfLstatError } from "../src/worker/fs-writer.ts";
import { relativeImports } from "./import-graph.ts";
import { realReadFs, recordingWriteFs, validTeamText } from "./team-fixtures.ts";
import { assertNoForbiddenClaims, assertNoForbiddenWords, stateRow } from "./state-table.ts";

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

test("the team-file walk and the states it ends on are defined once, in the shared resolver", () => {
  // One implementation of each, and it is the shared module's. A second `nearestTeamFile` is
  // how the panel and the server come to name different files for one folder, and a second
  // copy of the failure states is how the two sets start meaning different things.
  for (const name of ["nearestTeamFile", "listTeamFiles", "resolveTeamTarget", "NearestTeamFile", "LoadedTeamFile", "ReadableTeamFile"]) {
    assert.deepEqual(definers(name), ["src/shared/team-target.ts"], `${name} is defined in src/shared/team-target.ts and nowhere else`);
  }
});

test("the worker's team module hands out the shared walk instead of carrying its own", () => {
  // `teams.ts` stays the module a caller imports for team files by re-exporting the resolver.
  // Its own walk is what these tests exist to keep out.
  const source = readFileSync(join(repoRoot, "src/worker/teams.ts"), "utf8");
  assert.ok(relativeImports(source).includes("../shared/team-target.ts"), "teams.ts imports the shared resolver");
  assert.match(source, /export \{[^}]*nearestTeamFile[^}]*\} from "\.\.\/shared\/team-target\.ts"/, "and re-exports the walk from it");
});

test("the two file-naming surfaces import the shared resolver directly", () => {
  // The MCP server cannot reach `teams.ts` at all - it would drag the write APIs into a
  // bundle checked for their absence - so it resolves through the shared module, and the CLI
  // resolves through the same call rather than a second order.
  for (const file of ["mcp-server/server.ts", "cli/team-cli.ts"]) {
    const source = readFileSync(join(repoRoot, `src/${file}`), "utf8");
    assert.ok(relativeImports(source).includes("../shared/team-target.ts"), `src/${file} imports the shared resolver`);
  }
});

test("an unlistable directory is the same answer to the worker, the MCP server and the CLI", () => {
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
    const code = runCli(["validate"], {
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
test("the unlistable refusal makes no claim about what the folder holds, on either file-naming surface", () => {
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
    const code = runCli(["validate"], {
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

test("the shared walk still answers the one file and the ambiguous directory", () => {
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
test("only the filesystem's own no-such-name codes say a path holds nothing", () => {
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

test("the writer and the reader sort one filesystem answer one way", () => {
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

test("a folder the owner cannot open is unreadable, and never reported as an empty path", () => {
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

test("a name below a plain file is absent, which is one of the filesystem's own no-such-name answers", () => {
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
