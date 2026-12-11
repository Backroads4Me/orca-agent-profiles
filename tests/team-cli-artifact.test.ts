// The artifacts ship, or the build fails a test.
//
// The team CLI and the two shipped skills are not manifest entries: the worker installs the CLI
// into the stable copy directory and each skill into the shared skills root - the dispatch skill
// also into claude's own skills root, which a lead running on claude reads and `~/.agents` does not
// reach - and the editing
// skill's own text tells an agent to run the CLI by the path the install creates. All three of
// those -
// the build that emits them, the install that places them, and the text that names them - are
// separate files, so any one of them can drift alone and leave a plugin whose guidance points at
// nothing. This file is what stops that: it reads `build.mjs`, it reads `dist/`, it runs the
// worker's own check, and it requires the skill's stated path to be the path the code builds.
//
// Nothing here writes outside a temp tree. `dist/` is read, never produced: `npm run build`
// produces it, and a `dist/` left behind by an earlier build fails the freshness assertions the
// same way `tests/mcp-server.test.ts` fails one.

import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import { DISPATCH_SKILL_NAME, piSkillDir, SHIPPED_SKILL_NAMES, SKILL_FILE, SKILL_NAME, TEAM_CLI_FILE, TEAM_CLI_SEGMENTS, TEAM_LOOP_SKILL_NAME, teamCliPath } from "../src/shared/paths.ts";
import { resolveSkillPath } from "../src/shared/paths-node.ts";
import { VERBS } from "../src/cli/team-cli.ts";
import { PLUGIN_OWNERSHIP, productionDeps, runCheck, type WorkerDeps } from "../src/worker/main.ts";
import { skillBytesWithHeader } from "../src/worker/skill-copy.ts";
import { assertInstalledBundle } from "./install-invariants.ts";
import { realReadFs, recordingWriteFs } from "./team-fixtures.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const dist = join(repoRoot, "dist");
const BUILT_CLI = join(dist, TEAM_CLI_FILE);

/** The built copy of one shipped skill, where the worker reads it from. */
function builtSkill(name: string): string {
  return join(dist, "skills", name, SKILL_FILE);
}

/** The shipped text of one skill, as the repository holds it. */
function shippedSkill(name: string): string {
  return join(repoRoot, "skills", name, SKILL_FILE);
}


/** Every source file the bundles are built from, including the skill's own text. */
function sourcesUnder(dir: string, into: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sourcesUnder(path, into);
    else if (entry.isFile()) into.push(path);
  }
  return into;
}

function buildInputs(): string[] {
  return [
    ...sourcesUnder(join(repoRoot, "src")),
    ...sourcesUnder(join(repoRoot, "dev"), []),
    join(repoRoot, "build.mjs"),
    ...SHIPPED_SKILL_NAMES.map(shippedSkill),
  ];
}

function newestSource(): { at: number; file: string } {
  let newest = { at: 0, file: "" };
  for (const file of buildInputs()) {
    const at = statSync(file).mtimeMs;
    if (at > newest.at) newest = { at, file: file.slice(repoRoot.length) };
  }
  return newest;
}

// ------------------------------------------------------------- the build emits them

test("build.mjs imports the team build and awaits it", () => {
  // The pair lives in `dev/team-cli-build.ts` so the build step can be tested on its own, which
  // also means nothing imports it unless this file says so. A prose comment about where the call
  // belongs is not a call.
  const source = readFileSync(join(repoRoot, "build.mjs"), "utf8");
  assert.match(
    source,
    /import\s*\{[^}]*\bbuildTeamArtifacts\b[^}]*\}\s*from\s*["']\.\/dev\/team-cli-build\.ts["']/,
    "build.mjs imports buildTeamArtifacts from dev/team-cli-build.ts",
  );
  assert.match(source, /await\s+buildTeamArtifacts\s*\(\s*\)/, "build.mjs awaits the team build");
});

test("the build emits the CLI and the skill, as new as the sources they are built from", () => {
  const newest = newestSource();
  const artifacts: [string, string][] = [
    ["the team CLI", BUILT_CLI],
    ...SHIPPED_SKILL_NAMES.map((name) => [`the shipped ${name} skill`, builtSkill(name)] as [string, string]),
  ];
  for (const [label, artifact] of artifacts) {
    assert.ok(existsSync(artifact), `build before testing: ${label} is missing at ${artifact.slice(repoRoot.length)}`);
    assert.ok(
      statSync(artifact).mtimeMs >= newest.at,
      `${label} at ${artifact.slice(repoRoot.length)} is older than ${newest.file}: run \`npm run build\` before \`npm run test\``,
    );
  }
});

test("the built skill is the shipped skill, byte for byte", () => {
  // A skill is copied, not bundled, so "the plugin ships this guidance" has to be checkable
  // against the file in the repository rather than against whatever was last copied - and that is
  // true of every skill the install carries, not only the one a person is reading.
  for (const name of SHIPPED_SKILL_NAMES) {
    assert.deepEqual(
      new Uint8Array(readFileSync(builtSkill(name))),
      new Uint8Array(readFileSync(shippedSkill(name))),
      `${name} built is not the file the repository ships`,
    );
  }
});

test("the CLI bundle carries its own dependencies, because it runs where there is no node_modules", () => {
  // The installed CLI sits in `~/.orca/scripts/agent-profiles/`, beside the stable server copy
  // and above no package folder: a bare import there is a crash at launch, on the owner's
  // machine, in a command the skill tells an agent to run.
  const bundled = readFileSync(BUILT_CLI, "utf8");
  const specifiers = [
    ...[...bundled.matchAll(/(?:^|\n)\s*(?:import|export)\b[^;\n]*?\bfrom\s*["']([^"'\n]+)["']/g)].map((match) => match[1]),
    ...[...bundled.matchAll(/\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g)].map((match) => match[1]),
  ].filter((specifier): specifier is string => specifier !== undefined);
  // Only `node:` builtins may survive into the bundle. A relative specifier is not a
  // safe one either: `src/shared/schema.ts` reaches zod through `../../node_modules/`, so an
  // un-inlined dependency would arrive here as a relative path that resolves to nothing in the
  // stable copy directory.
  const outside = specifiers.filter((specifier) => !specifier.startsWith("node:"));
  assert.deepEqual(outside, [], "the bundle imports nothing it has to resolve at run time");
  assert.ok(
    specifiers.some((specifier) => specifier.startsWith("node:")),
    "and it still uses the Node builtins it needs",
  );
});

test("the CLI bundle is recognisably the agent-profiles CLI", () => {
  // What the panel asserts about its own entry (`agent-profiles.teamStatus`), this asserts about
  // the command an owner's agent runs: the message prefix and the verbs are in the bytes that
  // ship, so a bundle of something else cannot pass for it.
  const bundled = readFileSync(BUILT_CLI, "utf8");
  assert.match(bundled, /agent-profiles:/, "the report prefix is in the bundle");
  // Each verb is checked as the string that ships, not as one joined sentence the source happens
  // to contain: the refusal and the help text now build that sentence from VERBS, and a check on
  // the joined form would fail for a rewording rather than for the thing it means to catch.
  for (const verb of VERBS) {
    assert.ok(bundled.includes(`"${verb}"`), `the verb ${verb} is not in the bundle`);
  }
  assert.ok(bundled.includes('"help"'), "the help verb is not in the bundle");
  // Three sentences only this program says, so a bundle of the worker or the server cannot
  // satisfy the two checks above by coincidence.
  for (const said of ["create never overwrites", "holds more than one team file", "re-run with --yes"]) {
    assert.ok(bundled.includes(said), `the bundle does not contain the CLI's own wording: ${said}`);
  }
});

// --------------------------------------------------- the skill and the install agree

test("the skill names the CLI by the path the plugin installs it to", () => {
  // The invariant that cannot go stale on its own: the text an agent follows and the constant the
  // install builds from have to say the same path. Either side may change; this is the test that
  // makes the other follow.
  const text = readFileSync(shippedSkill(SKILL_NAME), "utf8");
  const named = [...text.matchAll(/\$HOME\/([^\s`"')]+\/team-cli\.mjs)/g)].map((match) => match[1]);
  assert.ok(named.length > 0, "the skill names the command it tells a person to run");
  for (const path of named) {
    assert.deepEqual(
      path.split("/"),
      [...TEAM_CLI_SEGMENTS],
      `the skill says $HOME/${path} but the install writes ${TEAM_CLI_SEGMENTS.join("/")}`,
    );
  }

  // And the built artifact is the file that path addresses: the same folder under the home
  // directory the install uses, with the same leaf name.
  const roots = { home: "/srv/owner", orcaRoot: "/srv/owner/.orca" };
  const installed = teamCliPath(roots);
  assert.equal(installed, join(roots.home, ...(named[0] ?? "").split("/")), `${installed} is not where the skill says to look`);
  assert.ok(existsSync(BUILT_CLI), `the artifact for ${installed} is not built: ${BUILT_CLI.slice(repoRoot.length)}`);
  assert.equal(TEAM_CLI_FILE, "team-cli.mjs", "the installed name is what the skill's copy of the command says");
});

test("the worker's check installs both shipped skills and the CLI the skill names, and antigravity's skills folder stays absent", async () => {
  // The install is neither the build's job nor the manifest's: the worker does it, the way it
  // installs the MCP server copy. Each of the four calls has to be noticed if it disappears, so
  // this runs the real check against a temp home and reads back everything it should have left -
  // the two guidance files and the command their text names.
  const tree = tempTree("agent-profiles-artifact-");
  const fs = recordingWriteFs();
  const roots = { home: tree.dir, orcaRoot: join(tree.dir, ".orca") };
  const shipped = readFileSync(shippedSkill(SKILL_NAME), "utf8");
  const builtCli = readFileSync(BUILT_CLI);
  const deps: WorkerDeps = {
    ...productionDeps(),
    env: { HOME: tree.dir },
    cwd: tree.dir,
    roots,
    readFs: realReadFs,
    writeFs: fs,
    serverBytes: () => new TextEncoder().encode("the server bytes\n"),
    skillBytes: (name) => new Uint8Array(readFileSync(shippedSkill(name))),
    teamCliBytes: () => builtCli,
    probe: async () => ({ ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" }),
    hostFacts: () => ({ home: tree.dir, hostName: "testbox", userName: "tester", unavailable: [] }),
  };
  try {
    const result = await runCheck(deps);
    assert.ok(["installed", "unchanged"].includes(result.install.status), `the stable copy said ${result.install.status}`);
    assert.deepEqual(result.status.problems, [], "the install reported nothing wrong");

    // Every shipped skill lands in the one root its readers read, as the shipped bytes plus this
    // plugin's ownership header and nothing else.
    for (const name of SHIPPED_SKILL_NAMES) {
      const path = resolveSkillPath(roots, name);
      assert.ok(existsSync(path), `the worker did not install ${name} at ${path}`);
      assert.deepEqual(
        new Uint8Array(readFileSync(path)),
        skillBytesWithHeader(readFileSync(shippedSkill(name), "utf8"), PLUGIN_OWNERSHIP),
        `${name} is the shipped text with this plugin's ownership header and nothing else`,
      );
      assert.ok(
        fs.writes().some((record) => record.path === path),
        `${name} landed through the one writer, not around it: ${fs.records.map((record) => record.op).join(",")}`,
      );
    }

    // The command the skill tells an agent to run: at the path that text names, executable, and
    // byte-for-byte the artifact `npm run build` emitted plus the ownership header.
    const cli = teamCliPath(roots);
    assert.ok(existsSync(cli), `the worker did not install the CLI at ${cli}`);
    // The bytes an agent's `node` reads are the build's plus this plugin's ownership header,
    // checked against the installer's own rule rather than a copy of it, because this test is
    // the only thing that notices the worker stopped installing what the skill names.
    assertInstalledBundle(cli, new TextDecoder().decode(builtCli), PLUGIN_OWNERSHIP);
    assert.equal(statSync(cli).mode & 0o111, 0o111, "the installed CLI is executable, because an agent runs it");
    const named = [...shipped.matchAll(/\$HOME\/([^\s`"')]+\/team-cli\.mjs)/g)].map((match) => match[1]);
    assert.ok(named.length > 0, "the shipped skill names the command");
    assert.equal(cli, join(roots.home, ...(named[0] ?? "").split("/")), `${cli} is not the path the installed skill tells an agent to run`);

    // The dispatch skill's readers are not all in the shared root: a lead whose agent is claude
    // never looks under `~/.agents/skills`, so the worker's check leaves a second copy of that one
    // skill in claude's own skills root, built from the same bytes as the shared one.
    const second = join(tree.dir, ".claude", "skills", DISPATCH_SKILL_NAME, SKILL_FILE);
    assert.ok(existsSync(second), `the worker did not install ${DISPATCH_SKILL_NAME} where a lead on claude reads it: ${second}`);
    assert.deepEqual(
      new Uint8Array(readFileSync(second)),
      skillBytesWithHeader(readFileSync(shippedSkill(DISPATCH_SKILL_NAME), "utf8"), PLUGIN_OWNERSHIP),
      "the second copy is the shipped text with this plugin's ownership header, exactly as the shared copy is",
    );
    assert.deepEqual(
      new Uint8Array(readFileSync(second)),
      new Uint8Array(readFileSync(resolveSkillPath(roots, DISPATCH_SKILL_NAME))),
      "the two copies hold the same bytes, so neither harness reads guidance the other does not",
    );
    assert.equal(lstatSync(second).isFile(), true, "and it is a real file, because a link is one copy wearing two names");
    assert.ok(
      fs.writes().some((record) => record.path === second),
      `the second copy landed through the one writer, not around it: ${fs.records.map((record) => record.op).join(",")}`,
    );
    // The team loop skill's reader is the same lead, so its second copy is installed the same way.
    const loopSecond = join(tree.dir, ".claude", "skills", TEAM_LOOP_SKILL_NAME, SKILL_FILE);
    assert.ok(existsSync(loopSecond), `the worker did not install ${TEAM_LOOP_SKILL_NAME} where a lead on claude reads it: ${loopSecond}`);
    assert.deepEqual(
      new Uint8Array(readFileSync(loopSecond)),
      skillBytesWithHeader(readFileSync(shippedSkill(TEAM_LOOP_SKILL_NAME), "utf8"), PLUGIN_OWNERSHIP),
      "the team loop skill's second copy is the shipped text with this plugin's ownership header",
    );
    assert.equal(lstatSync(loopSecond).isFile(), true, "and it is a real file, because a link is one copy wearing two names");
    assert.equal(existsSync(join(tree.dir, ".claude", "skills", SKILL_NAME)), false, "the editing skill was not mirrored into claude's root with them");
    // Antigravity reads `~/.gemini/config/skills`, which holds none of this plugin's guidance, so a
    // home that had no such folder still has none.
    assert.equal(existsSync(join(tree.dir, ".gemini")), false, ".gemini was not created by the install");
    // pi reads the shared root itself, and a folder of ours in pi's own root would shadow the
    // skill it is named for, so nothing belongs there - for any shipped skill.
    for (const name of SHIPPED_SKILL_NAMES) {
      assert.equal(existsSync(piSkillDir(roots, name)), false, `${name} left nothing in pi's own skills folder`);
    }
  } finally {
    tree.remove();
  }
});

test("a check under plugin check installs neither copy", async () => {
  // `plugin check` runs on machines that may have no Orca data and must not create any, so the
  // guard that stops the stable copy has to stop the skill too - otherwise the check that is
  // supposed to be read-only writes a skill into whatever `HOME` happens to name.
  const tree = tempTree("agent-profiles-artifact-");
  const fs = recordingWriteFs();
  const deps: WorkerDeps = {
    ...productionDeps(),
    env: { ORCA_PLUGIN_CHECK: "1", HOME: tree.dir },
    cwd: tree.dir,
    roots: { home: tree.dir, orcaRoot: join(tree.dir, ".orca") },
    readFs: realReadFs,
    writeFs: fs,
    serverBytes: () => new TextEncoder().encode("the server bytes\n"),
    skillBytes: () => new TextEncoder().encode("---\nname: agent-profiles-team\ndescription: How to edit a team.\n---\n"),
    teamCliBytes: () => new TextEncoder().encode("#!/usr/bin/env node\n"),
    probe: async () => ({ ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" }),
    hostFacts: () => ({ home: tree.dir, hostName: "testbox", userName: "tester", unavailable: [] }),
  };
  try {
    const result = await runCheck(deps);
    assert.equal(result.install.status, "skipped: plugin check");
    assert.deepEqual(fs.writes(), [], "nothing was written");
    assert.ok(!existsSync(resolveSkillPath(deps.roots)), "and the skill's folder was not created either");
    assert.ok(!existsSync(teamCliPath(deps.roots)), "nor was the command the skill names");
    assert.ok(!existsSync(join(tree.dir, ".claude", "skills")), "nor was claude's skills root, where the dispatch skill's second copy would go");
  } finally {
    tree.remove();
  }
});
