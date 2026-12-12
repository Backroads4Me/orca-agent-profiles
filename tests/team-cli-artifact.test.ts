// The artifacts ship, or the build fails a test.
//
// The build ships the skills and CLI; the worker installs the CLI at a stable path.
//
// Nothing here writes outside a temp tree. `dist/` is read, never produced: `npm run build`
// produces it, and a `dist/` left behind by an earlier build fails the freshness assertions the
// same way `tests/mcp-server.test.ts` fails one.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import { SHIPPED_SKILL_NAMES, SKILL_FILE, SKILL_NAME, TEAM_CLI_FILE, TEAM_CLI_SEGMENTS, teamCliPath } from "../src/shared/paths.ts";
import { resolveSkillPath } from "../src/shared/paths-node.ts";
import { VERBS } from "../src/cli/team-cli.ts";
import { PLUGIN_OWNERSHIP, productionDeps, runCheck, type WorkerDeps } from "../src/worker/main.ts";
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

test("the worker's check installs the team CLI", async () => {
  const tree = tempTree("agent-profiles-artifact-");
  const fs = recordingWriteFs();
  const roots = { home: tree.dir, orcaRoot: join(tree.dir, ".orca") };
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

    // The command the skill tells an agent to run: at the path that text names, executable, and
    // byte-for-byte the artifact `npm run build` emitted plus the ownership header.
    const cli = teamCliPath(roots);
    assert.ok(existsSync(cli), `the worker did not install the CLI at ${cli}`);
    // The bytes an agent's `node` reads are the build's plus this plugin's ownership header,
    // checked against the installer's own rule rather than a copy of it, because this test is
    // the only thing that notices the worker stopped installing what the skill names.
    assertInstalledBundle(cli, new TextDecoder().decode(builtCli), PLUGIN_OWNERSHIP);
    assert.equal(statSync(cli).mode & 0o111, 0o111, "the installed CLI is executable, because an agent runs it");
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
