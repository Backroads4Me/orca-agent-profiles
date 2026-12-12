// Worker checks run against a temporary home and built-artifact layout.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { MCP_SERVER_FILE, SHARED_SKILLS_DIR_NAME, SKILL_FILE, SKILL_NAME, TEAM_CLI_FILE } from "../src/shared/paths.ts";
import { productionDeps, runCheck, type WorkerDeps } from "../src/worker/main.ts";
import { realReadFs, recordingWriteFs, validTeamText, type RecordingWriteFs } from "./team-fixtures.ts";

/** The shipped skill the lead reads. Its folder name is the plugin's name plus its own. */
const DISPATCH_SKILL_NAME = "agent-profiles-dispatch";

/** The skill names formerly installed under shared roots. */
const PLUGIN_SKILLS = [DISPATCH_SKILL_NAME, SKILL_NAME];

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** The shipped text of one skill, as the repository holds it. */
function shippedText(name: string): string {
  return readFileSync(join(repoRoot, "skills", name, SKILL_FILE), "utf8");
}

/** A skill file under `<home>/.agents/skills`. */
function skillFile(home: TempTree, name: string): string {
  return join(home.dir, SHARED_SKILLS_DIR_NAME, "skills", name, SKILL_FILE);
}

/** The Claude skills root. */
function claudeSkillsRoot(home: TempTree): string {
  return join(home.dir, ".claude", "skills");
}

/** One skill's file under claude's own skills root: `<home>/.claude/skills/<name>/SKILL.md`. */
function claudeSkillFile(home: TempTree, name: string): string {
  return join(claudeSkillsRoot(home), name, SKILL_FILE);
}

/**
 * The built bundle the worker reads its copies from, laid out the way `build.mjs` lays out
 * `dist/`: the worker bundle, the two commands beside it, and every shipped skill under
 * `skills/`. `productionDeps` reads its bytes from beside the bundle it is handed, so the
 * check uses the worker's own artifact lookup.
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

test("a plugin check installs no skill at either location and writes nothing", async () => {
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    const check = await runCheck(depsFor(home, fs, { env: { ORCA_PLUGIN_CHECK: "1" } }));

    assert.equal(check.install.status, "skipped: plugin check", JSON.stringify(check.install));
    assert.deepEqual(fs.writes(), [], "not one byte or folder came from the check");
    for (const name of PLUGIN_SKILLS) {
      assert.equal(existsSync(skillFile(home, name)), false, `${name} was not installed under the check`);
      assert.equal(existsSync(claudeSkillFile(home, name)), false, `${name} was not installed under claude's skills root either`);
    }
    assert.equal(existsSync(join(home.dir, ".claude")), false, "and the check created no .claude folder for a machine that had none");
  } finally {
    home.remove();
  }
});

test("worker checks never create or change shared skills", async () => {
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    const deps = depsFor(home, fs);
    const first = await runCheck(deps);
    assert.equal(first.install.status, "installed");
    const paths = [
      skillFile(home, SKILL_NAME),
      skillFile(home, DISPATCH_SKILL_NAME),
      claudeSkillFile(home, DISPATCH_SKILL_NAME),
    ];
    for (const path of paths) assert.equal(existsSync(path), false);
    for (const path of paths) home.write(path.slice(home.dir.length + 1), "Existing skill\n");
    fs.records.length = 0;
    const second = await runCheck(deps);
    assert.equal(second.install.status, "unchanged", JSON.stringify(second.install));
    assert.deepEqual(fs.writes(), []);
    for (const path of paths) assert.equal(readFileSync(path, "utf8"), "Existing skill\n");
  } finally {
    home.remove();
  }
});
