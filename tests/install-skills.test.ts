// The install of the plugin's two skills, driven the way the worker drives it.
//
// The plugin ships two skills. `agent-profiles-team` tells an owner's agent how to read and edit
// a team file; `agent-profiles-dispatch` tells a lead how to choose a member and launch it. The
// lead's copy is the half the dispatch path reads, and it is only real once it sits in the shared
// skills root beside the authoring one, where every harness the owner actually uses can read it.
//
// One location, no symlink farm: the install's footprint in the home is `<home>/.agents/skills`.
// The folders the other harnesses keep their skills in are left as they were, whether they are
// there at all or sitting empty waiting for a link.
//
// Every case runs the worker's own install step - `runCheck` with the guard off - so the test
// certifies the path the host takes rather than a helper the host does not call. The deps come
// from `productionDeps` pointed at a built bundle inside the temp tree, which is how the worker
// reaches its artifacts in production: beside its own file. The home and the Orca root are then
// replaced with the temp tree's, so nothing here can reach the real home, the real `~/.orca` or
// the live skills folders; `dev/fixtures.ts` arms those tripwires and the guard above the install
// is driven with an empty environment, the way a session the owner is using has one.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { MCP_SERVER_FILE, SHARED_SKILLS_DIR_NAME, SKILL_FILE, SKILL_NAME, TEAM_CLI_FILE } from "../src/shared/paths.ts";
import { HEADER_END, HEADER_START } from "../src/worker/mcp-copy.ts";
import { PLUGIN_OWNERSHIP, productionDeps, runCheck, type WorkerDeps } from "../src/worker/main.ts";
import { realReadFs, recordingWriteFs, validTeamText, type RecordingWriteFs } from "./team-fixtures.ts";

/** The shipped skill the lead reads. Its folder name is the plugin's name plus its own. */
const DISPATCH_SKILL_NAME = "agent-profiles-dispatch";

/** The two skill folders the plugin's install owns. */
const PLUGIN_SKILLS = [DISPATCH_SKILL_NAME, SKILL_NAME];

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** The shipped text of one skill, as the repository holds it. */
function shippedText(name: string): string {
  return readFileSync(join(repoRoot, "skills", name, SKILL_FILE), "utf8");
}

/** Where the plugin installs one skill: `<home>/.agents/skills/<name>/SKILL.md`. */
function skillFile(home: TempTree, name: string): string {
  return join(home.dir, SHARED_SKILLS_DIR_NAME, "skills", name, SKILL_FILE);
}

/** The skills root the install owns. */
function skillsRoot(home: TempTree): string {
  return join(home.dir, SHARED_SKILLS_DIR_NAME, "skills");
}

/**
 * The ownership block, as `skill-copy.ts` writes it into a skill: Markdown comments, so the host
 * reads the guidance and an agent is told the file is the plugin's.
 */
const ownershipBlock = new RegExp(`<!--\\s*${HEADER_START}\\s*-->[\\s\\S]*?<!--\\s*${HEADER_END}\\s*-->\\n*`);

/** The file with the ownership block taken back out, which is what an agent of the harness reads. */
function withoutOwnership(text: string): string {
  return text.replace(ownershipBlock, "");
}

/** Assert the file carries the plugin's header, naming the plugin that wrote it and when. */
function assertOwnershipHeader(text: string, path: string): void {
  const start = text.indexOf(HEADER_START);
  const end = text.indexOf(HEADER_END);
  assert.ok(start >= 0 && end > start, `${path} carries the plugin's ownership header`);
  const header = text.slice(start, end);
  for (const line of [
    `plugin: ${PLUGIN_OWNERSHIP.plugin}`,
    `plugin-name: ${PLUGIN_OWNERSHIP.pluginName}`,
    `plugin-version: ${PLUGIN_OWNERSHIP.version}`,
  ]) {
    assert.ok(header.includes(line), `${path}'s header carries ${line}`);
  }
}

/**
 * The built bundle the worker reads its copies from, laid out the way `build.mjs` lays out
 * `dist/`: the worker bundle, the two commands beside it, and every shipped skill under
 * `skills/`. `productionDeps` reads its bytes from beside the bundle it is handed, so the
 * install runs on the worker's own artifact lookup instead of on bytes a test invented, and
 * what lands in the home is the shipped file.
 */
function fakeDist(home: TempTree): string {
  const worker = join("dist", "worker.mjs");
  home.write(worker, "#!/usr/bin/env node\n");
  home.write(join("dist", MCP_SERVER_FILE), "console.log('the mcp server');\n");
  home.write(join("dist", TEAM_CLI_FILE), "#!/usr/bin/env node\nconsole.log('the team cli');\n");
  for (const name of PLUGIN_SKILLS) {
    home.write(join("dist", "skills", name, SKILL_FILE), shippedText(name));
  }
  return join(home.dir, "dist", "worker.mjs");
}

/** The worker's deps, with the real home swapped for the temp tree and the guard taken off. */
function depsFor(home: TempTree, fs: RecordingWriteFs, overrides: Partial<WorkerDeps> = {}): WorkerDeps {
  return {
    ...productionDeps(pathToFileURL(fakeDist(home)).href),
    env: {},
    cwd: home.dir,
    // A directory of the plugin's own that no test writes into, so the `team.json` beside the
    // running file stays inert and this file's rows answer from the fixtures they actually set.
    selfDir: join(home.dir, "plugin-self"),
    roots: { home: home.dir, orcaRoot: join(home.dir, ".orca") },
    readFs: realReadFs,
    writeFs: fs,
    probe: async () => ({ ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" }),
    hostFacts: () => ({ home: home.dir, hostName: "testbox", userName: "tester", unavailable: [] }),
    ...overrides,
  };
}

/** A team with nothing to report, so a problem line can only come from the install. */
function cleanTeam(home: TempTree): void {
  home.write("work.team.json", validTeamText({ lead: { name: "Lead", bot: "lead-bot", agent: "pi" } }));
}

test("the install puts both shipped skills in the shared root, each carrying the plugin's header", async () => {
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    const check = await runCheck(depsFor(home, fs));

    for (const name of PLUGIN_SKILLS) {
      const path = skillFile(home, name);
      assert.ok(existsSync(path), `${name} is installed at ${path}`);
      const installed = readFileSync(path, "utf8");
      assert.ok(installed.startsWith("---\n"), `${name} keeps its YAML frontmatter as its first lines`);
      assert.ok(installed.includes(`name: ${name}`), `${name} carries its own frontmatter name, not another skill's`);
      assertOwnershipHeader(installed, path);
      // What the agent reads is the shipped guidance: the header is the only difference.
      assert.equal(withoutOwnership(installed), shippedText(name), `${name}'s installed bytes are the shipped skill's bytes`);
    }

    // One location: the plugin's two skill folders, and nothing else in the root it owns.
    assert.deepEqual(readdirSync(skillsRoot(home)).sort(), [...PLUGIN_SKILLS].sort(), JSON.stringify(readdirSync(skillsRoot(home))));
    assert.deepEqual(check.status.problems, [], "a healthy install reports nothing");
    assert.equal(check.install.status, "installed", JSON.stringify(check.install));
  } finally {
    home.remove();
  }
});

test("the install creates nothing under .claude or .gemini", async () => {
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    await runCheck(depsFor(home, fs));

    for (const harness of [".claude", ".gemini"]) {
      assert.equal(existsSync(join(home.dir, harness)), false, `${harness} is not there because the install did not make it`);
    }
  } finally {
    home.remove();
  }
});

test("harness roots that are already there gain no entry from the install", async () => {
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    // The folders claude and antigravity keep their own skills in, present the way they are on a
    // machine that has those harnesses. The install reaches an agent in front of them through the
    // shared root alone, so it leaves an entry in neither, and no link into `~/.agents` either.
    const harnessRoots = [join(home.dir, ".claude", "skills"), join(home.dir, ".gemini", "config", "skills")];
    for (const root of harnessRoots) {
      mkdirSync(root, { recursive: true });
    }

    const check = await runCheck(depsFor(home, fs));

    for (const root of harnessRoots) {
      assert.deepEqual(readdirSync(root), [], `${root} holds nothing the install put there`);
    }
    assert.deepEqual(check.status.problems, [], "a healthy install reports nothing");
    for (const name of PLUGIN_SKILLS) {
      assert.ok(existsSync(skillFile(home, name)), `${name} still installs in the shared root`);
    }
  } finally {
    home.remove();
  }
});

test("a SKILL.md at the dispatch path that the plugin did not write is left alone and reported", async () => {
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    const path = skillFile(home, DISPATCH_SKILL_NAME);
    const foreign = "# Someone else's dispatch skill\n\nNothing to do with this plugin.\n";
    home.write(join(SHARED_SKILLS_DIR_NAME, "skills", DISPATCH_SKILL_NAME, SKILL_FILE), foreign);

    const check = await runCheck(depsFor(home, fs));

    assert.equal(readFileSync(path, "utf8"), foreign, "the file the plugin cannot prove it owns stands byte for byte as it was found");
    assert.ok(
      check.status.problems.some((problem) => problem.includes(path)),
      JSON.stringify(check.status.problems),
    );
  } finally {
    home.remove();
  }
});

test("a plugin check installs no skill and writes nothing", async () => {
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    const check = await runCheck(depsFor(home, fs, { env: { ORCA_PLUGIN_CHECK: "1" } }));

    assert.equal(check.install.status, "skipped: plugin check", JSON.stringify(check.install));
    assert.deepEqual(fs.writes(), [], "not one byte or folder came from the check");
    for (const name of PLUGIN_SKILLS) {
      assert.equal(existsSync(skillFile(home, name)), false, `${name} was not installed under the check`);
    }
  } finally {
    home.remove();
  }
});

test("running the install again changes nothing", async () => {
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    const deps = depsFor(home, fs);
    await runCheck(deps);

    const before = new Map<string, { text: string; mtime: number }>();
    for (const name of PLUGIN_SKILLS) {
      const installed = skillFile(home, name);
      assert.ok(existsSync(installed), `${name} was installed by the first run`);
      before.set(name, { text: readFileSync(installed, "utf8"), mtime: statSync(installed).mtimeMs });
    }
    fs.records.length = 0;

    const second = await runCheck(deps);

    assert.deepEqual(fs.writes(), [], "the second install wrote nothing anywhere in the home");
    assert.equal(second.install.status, "unchanged", JSON.stringify(second.install));
    for (const name of PLUGIN_SKILLS) {
      const path = skillFile(home, name);
      const state = before.get(name);
      assert.ok(state !== undefined);
      assert.equal(readFileSync(path, "utf8"), state.text, `${name} holds the same bytes`);
      assert.equal(statSync(path).mtimeMs, state.mtime, `${name} was not rewritten in place`);
    }
  } finally {
    home.remove();
  }
});
