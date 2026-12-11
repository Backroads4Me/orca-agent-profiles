// The install of the plugin's skills, driven the way the worker drives it.
//
// The plugin ships three skills. `agent-profiles-team` tells an owner's agent how to read and edit
// a team file; `agent-profiles-dispatch` tells a lead how to choose a member and launch it; and
// `agent-profiles-team-loop` tells the same lead how to name, split, verify and report the work
// between those two. Two of them have a reader in a home folder, and they are only real once they
// sit in the shared skills root, where every harness the owner actually uses can read them. The
// dispatch skill has a second home, because a lead running on claude never reads
// `~/.agents/skills`: the install writes it at the shared root and again under
// `<home>/.claude/skills`, as two real files carrying the same bytes. The editing skill keeps one
// home, the shared root, and antigravity's folder under `<home>/.gemini` is left as it was found,
// whether it is there at all or sitting empty. The team loop skill has no home folder at all: its
// only reader is the lead bot, and Orca loads a bot's skills from that bot's own folder, which is
// where the bot install writes it (`tests/worker-bot-install.test.ts`), so the cases here pin that
// an activation puts it under neither home skills root.
//
// Every case runs the worker's own install step - `runCheck` with the guard off - so the test
// certifies the path the host takes rather than a helper the host does not call. The deps come
// from `productionDeps` pointed at a built bundle inside the temp tree, which is how the worker
// reaches its artifacts in production: beside its own file. The home and the Orca root are then
// replaced with the temp tree's, so nothing here can reach the real home, the real `~/.orca` or
// the live skills folders; `dev/fixtures.ts` arms those tripwires and the guard above the install
// is driven with an empty environment, the way a session the owner is using has one.

import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { MCP_SERVER_FILE, SHARED_SKILLS_DIR_NAME, SKILL_FILE, SKILL_NAME, TEAM_CLI_FILE } from "../src/shared/paths.ts";
import { HEADER_END, HEADER_START } from "../src/worker/mcp-copy.ts";
import { PLUGIN_OWNERSHIP, productionDeps, runCheck, type WorkerDeps } from "../src/worker/main.ts";
import { realReadFs, recordingWriteFs, validTeamText, type RecordingWriteFs } from "./team-fixtures.ts";

/** The shipped skill the lead reads. Its folder name is the plugin's name plus its own. */
const DISPATCH_SKILL_NAME = "agent-profiles-dispatch";

/** The shipped skill the lead follows to run the work itself. */
const TEAM_LOOP_SKILL_NAME = "agent-profiles-team-loop";

/** The skill folders the worker's install owns under the shared skills root. */
const PLUGIN_SKILLS = [DISPATCH_SKILL_NAME, SKILL_NAME];

/** The one of those a lead reads, and that therefore also stands under claude's skills root. */
const LEAD_SKILLS = [DISPATCH_SKILL_NAME];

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
 * The skills root a lead running on claude reads.
 *
 * claude does not look under `~/.agents/skills`, so the dispatch skill is installed here as well as
 * at the shared root, and the editing skill is not. The owner decided this on 2026-12-10, for this
 * one skill; the segments are spelled out here so the suite states the location, not only the code.
 */
function claudeSkillsRoot(home: TempTree): string {
  return join(home.dir, ".claude", "skills");
}

/** One skill's file under claude's own skills root: `<home>/.claude/skills/<name>/SKILL.md`. */
function claudeSkillFile(home: TempTree, name: string): string {
  return join(claudeSkillsRoot(home), name, SKILL_FILE);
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

test("the install puts the two home skills in the shared root, each carrying the plugin's header", async () => {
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

test("the install writes the dispatch skill at the shared root and again under .claude, as two real files with the same bytes", async () => {
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    const check = await runCheck(depsFor(home, fs));

    const shared = skillFile(home, DISPATCH_SKILL_NAME);
    const second = claudeSkillFile(home, DISPATCH_SKILL_NAME);
    assert.ok(existsSync(shared), `the shared copy stands at ${shared}`);
    assert.ok(existsSync(second), `the copy a lead on claude reads stands at ${second}`);
    assert.deepEqual(
      new Uint8Array(readFileSync(second)),
      new Uint8Array(readFileSync(shared)),
      "the two copies hold the same bytes, so neither harness reads guidance the other does not",
    );
    assertOwnershipHeader(readFileSync(second, "utf8"), second);
    assert.equal(
      withoutOwnership(readFileSync(second, "utf8")),
      shippedText(DISPATCH_SKILL_NAME),
      "what an agent reads there is the shipped guidance, the header being the only addition",
    );
    assert.equal(lstatSync(shared).isFile(), true, "the shared copy is a real file");
    assert.equal(lstatSync(second).isFile(), true, "and so is the second one: a link would be one copy, not two");
    assert.deepEqual(fs.records.filter((record) => record.op === "symlink"), [], "no link was made anywhere on the way");
    assert.deepEqual(check.status.problems, [], "a healthy install reports nothing");
  } finally {
    home.remove();
  }
});

test("activation installs no team loop skill under the shared skills root or under claude's skills root", async () => {
  // The team loop skill's only reader is the lead bot, and Orca loads a bot's skills from that bot's
  // own folder, so the bot install is the only writer this plugin has for that file. An activation
  // that also copied it into a home would leave guidance where no lead reads it, and a second copy
  // the plugin then has to keep honest.
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    const check = await runCheck(depsFor(home, fs));
    const shared = skillFile(home, TEAM_LOOP_SKILL_NAME);
    const second = claudeSkillFile(home, TEAM_LOOP_SKILL_NAME);
    assert.equal(existsSync(shared), false, `the shared skills root holds no team loop skill at ${shared}`);
    assert.equal(existsSync(second), false, `claude's skills root holds no team loop skill at ${second}`);
    assert.equal(existsSync(join(skillsRoot(home), TEAM_LOOP_SKILL_NAME)), false, "not even a folder is left for it in the shared root");
    assert.equal(existsSync(join(claudeSkillsRoot(home), TEAM_LOOP_SKILL_NAME)), false, "nor in claude's root");
    assert.deepEqual(readdirSync(skillsRoot(home)).sort(), [...PLUGIN_SKILLS].sort(), "the two home skills are the whole shared root");
    assert.deepEqual(readdirSync(claudeSkillsRoot(home)).sort(), [...LEAD_SKILLS].sort(), "and the dispatch skill is the whole claude root");
    assert.deepEqual(
      fs.writes().filter((record) => record.path.includes(TEAM_LOOP_SKILL_NAME)),
      [],
      "the activation wrote no byte of the team loop skill anywhere in the home",
    );
    assert.deepEqual(check.status.problems, [], "and a healthy install still reports nothing");
  } finally {
    home.remove();
  }
});

test("the editing skill is installed only under the shared skills root", async () => {
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    const check = await runCheck(depsFor(home, fs));

    assert.ok(existsSync(skillFile(home, SKILL_NAME)), "the editing skill sits at the shared root, where every reader of it looks");
    assert.deepEqual(readdirSync(skillsRoot(home)).sort(), [...PLUGIN_SKILLS].sort(), "and it is one of exactly two folders there");
    assert.deepEqual(
      readdirSync(claudeSkillsRoot(home)).sort(),
      [...LEAD_SKILLS].sort(),
      JSON.stringify(readdirSync(claudeSkillsRoot(home))),
    );
    assert.equal(existsSync(join(claudeSkillsRoot(home), SKILL_NAME)), false, "claude's root was not given a copy of the editing skill");
    assert.equal(existsSync(join(home.dir, ".gemini")), false, "antigravity's folder is not made at all, because nothing of ours belongs in it");
    assert.deepEqual(check.status.problems, [], "a healthy install reports nothing");
  } finally {
    home.remove();
  }
});

test("a claude skills root that is already there gains the skill a lead reads, and antigravity's gains nothing", async () => {
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    // Both roots as a machine with claude and antigravity has them, each already holding another
    // author's skill. The install adds its one folder to claude's root and leaves everything else
    // in both roots exactly as it found it.
    const foreignText = "# Someone else's skill\n\nNothing to do with this plugin.\n";
    home.write(join(".claude", "skills", "someone-elses-skill", SKILL_FILE), foreignText);
    home.write(join(".gemini", "config", "skills", "someone-elses-skill", SKILL_FILE), foreignText);

    const check = await runCheck(depsFor(home, fs));

    assert.deepEqual(
      readdirSync(claudeSkillsRoot(home)).sort(),
      ["someone-elses-skill", ...LEAD_SKILLS].sort(),
      JSON.stringify(readdirSync(claudeSkillsRoot(home))),
    );
    assert.equal(
      readFileSync(join(claudeSkillsRoot(home), "someone-elses-skill", SKILL_FILE), "utf8"),
      foreignText,
      "the other author's skill beside ours under .claude is untouched",
    );
    assert.equal(existsSync(join(claudeSkillsRoot(home), SKILL_NAME)), false, "and only the dispatch skill was added");
    assert.deepEqual(
      readdirSync(join(home.dir, ".gemini", "config", "skills")),
      ["someone-elses-skill"],
      "antigravity's root gains no entry, because its reader never reaches our guidance",
    );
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

test("a SKILL.md at the claude dispatch path that the plugin did not write is left alone and reported", async () => {
  // The second home is a folder the owner shares with every other skill they install for claude, so
  // it answers the same ownership question the shared root answers: a file with no header of ours in
  // it is somebody else's file, and it is left as it was found and named in the report.
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    const path = claudeSkillFile(home, DISPATCH_SKILL_NAME);
    const foreign = "# Someone else's dispatch skill\n\nNothing to do with this plugin.\n";
    home.write(join(".claude", "skills", DISPATCH_SKILL_NAME, SKILL_FILE), foreign);

    const check = await runCheck(depsFor(home, fs));

    assert.equal(readFileSync(path, "utf8"), foreign, "the file the plugin cannot prove it owns stands byte for byte as it was found");
    assert.ok(existsSync(skillFile(home, DISPATCH_SKILL_NAME)), "the shared copy of the same skill is a separate file, and it is installed");
    assert.ok(
      check.status.problems.some((problem) => problem.includes(path)),
      JSON.stringify(check.status.problems),
    );
  } finally {
    home.remove();
  }
});

test("a refusal at the claude dispatch copy does not hold back the server copy, the shared skills or the team CLI", async () => {
  // One refused file is no reason to withhold the three the owner still needs: the manifest launches
  // the stable server, the shared guidance is what every other harness reads, and the guidance tells
  // an agent to run the CLI.
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    const blocked = claudeSkillFile(home, DISPATCH_SKILL_NAME);
    home.write(join(".claude", "skills", DISPATCH_SKILL_NAME, SKILL_FILE), "# Someone else's dispatch skill\n\nNothing to do with this plugin.\n");

    const check = await runCheck(depsFor(home, fs));

    const stable = join(home.dir, ".orca", "scripts", "agent-profiles", MCP_SERVER_FILE);
    const cli = join(home.dir, ".orca", "scripts", "agent-profiles", TEAM_CLI_FILE);
    assert.ok(existsSync(stable), `the stable MCP server stands at ${stable}`);
    for (const name of PLUGIN_SKILLS) {
      assert.ok(existsSync(skillFile(home, name)), `${name} is installed at the shared root`);
    }
    assert.ok(existsSync(cli), `the team CLI stands at ${cli}`);
    assert.equal(statSync(cli).mode & 0o111, 0o111, "and an agent can run it");
    assert.equal(check.install.status, "installed", JSON.stringify(check.install));
    assert.ok(
      check.status.problems.some((problem) => problem.includes(blocked)),
      `the refused copy is still reported: ${JSON.stringify(check.status.problems)}`,
    );
  } finally {
    home.remove();
  }
});

test("a link at the claude dispatch path that points elsewhere is never written through, and is reported", async () => {
  // A link the owner made is their entry, and its target is a file this install was never told about.
  // The writer's own rule for a shared path applies here too: leave the link, leave what it points at,
  // and say so.
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    const foreign = "# Someone else's dispatch guidance\n\nWritten for a different skill.\n";
    const held = home.write(join("owner-notes", SKILL_FILE), foreign);
    const path = claudeSkillFile(home, DISPATCH_SKILL_NAME);
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(held, path);

    const check = await runCheck(depsFor(home, fs));

    assert.equal(readFileSync(held, "utf8"), foreign, "the file at the end of the owner's link keeps its bytes");
    assert.equal(lstatSync(path).isSymbolicLink(), true, "and the link itself is left as the owner made it");
    assert.ok(existsSync(skillFile(home, DISPATCH_SKILL_NAME)), "the shared copy still installs, because the two files are separate questions");
    assert.deepEqual(
      fs.writes().filter((record) => record.path === held),
      [],
      "not one byte was written through the link",
    );
    assert.ok(
      check.status.problems.some((problem) => problem.includes(path)),
      `a copy this plugin cannot attest to is reported, naming the path: ${JSON.stringify(check.status.problems)}`,
    );
  } finally {
    home.remove();
  }
});

test("a link at the claude dispatch path that points at the shared copy is left alone and is not reported", async () => {
  // An owner who linked claude's entry at the shared file already has the right guidance in both
  // harnesses, which is the outcome the install wanted. It stays as they made it and is not a
  // problem; only a link reaching past the shared copy to someone else's file is one.
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    const deps = depsFor(home, fs);
    await runCheck(deps);

    const shared = skillFile(home, DISPATCH_SKILL_NAME);
    const path = claudeSkillFile(home, DISPATCH_SKILL_NAME);
    unlinkSync(path);
    symlinkSync(shared, path);
    fs.records.length = 0;

    const second = await runCheck(deps);

    assert.deepEqual(
      second.status.problems,
      [],
      `the owner's own link to the shared copy is not a problem to report: ${JSON.stringify(second.status.problems)}`,
    );
    assert.equal(lstatSync(path).isSymbolicLink(), true, "the link still stands: nothing replaced it, and nothing was written through it");
    assert.equal(realpathSync(path), realpathSync(shared), "and it still points at the shared copy");
    assert.equal(lstatSync(shared).isFile(), true, "the shared copy is still the regular file the link ends at");
    assert.deepEqual(fs.writes(), [], "the run that changed nothing wrote no bytes anywhere in the home");
  } finally {
    home.remove();
  }
});

test("a folder link at the claude dispatch path is never written through, and is reported", async () => {
  // The owner's own machine carries `<home>/.claude/skills/agent-profiles-team` as a link at a
  // folder, so the folder above the guidance file is as much the owner's entry as the file inside it.
  // Bytes written there are written through the owner's link.
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    const foreign = "# Someone else's dispatch guidance\n\nWritten for a different skill.\n";
    const held = home.write(join("owner-notes", DISPATCH_SKILL_NAME, SKILL_FILE), foreign);
    const path = claudeSkillFile(home, DISPATCH_SKILL_NAME);
    mkdirSync(claudeSkillsRoot(home), { recursive: true });
    symlinkSync(dirname(held), dirname(path));

    const check = await runCheck(depsFor(home, fs));

    assert.equal(readFileSync(held, "utf8"), foreign, "the file inside the owner's linked folder keeps its bytes");
    assert.equal(lstatSync(dirname(path)).isSymbolicLink(), true, "and the folder stays the link the owner made");
    assert.ok(existsSync(skillFile(home, DISPATCH_SKILL_NAME)), "the shared copy still installs, because the two files are separate questions");
    assert.deepEqual(
      fs.writes().filter((record) => record.path.startsWith(dirname(path))),
      [],
      "no byte and no entry was created under the owner's link, which is where that link leads",
    );
    assert.ok(
      check.status.problems.some((problem) => problem.includes(dirname(path))),
      `a second home this plugin cannot write to is reported, naming the path: ${JSON.stringify(check.status.problems)}`,
    );
  } finally {
    home.remove();
  }
});

test("a claude skills root the owner linked elsewhere is followed, and the dispatch skill's second copy lands inside it", async () => {
  // `<home>/.claude` and `<home>/.claude/skills` are the owner's folders, and a link the owner made
  // is followed rather than refused: the guidance belongs where that link leads.
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    const outside = join(home.dir, "vault", "claude-skills");
    mkdirSync(outside, { recursive: true });
    mkdirSync(join(home.dir, ".claude"), { recursive: true });
    symlinkSync(outside, claudeSkillsRoot(home));

    const check = await runCheck(depsFor(home, fs));

    assert.deepEqual(check.status.problems, [], "following the owner's own link is not a refusal");
    const landed = join(outside, DISPATCH_SKILL_NAME, SKILL_FILE);
    assert.ok(existsSync(landed), `the copy a lead on claude reads stands inside the folder the owner linked to: ${landed}`);
    assert.equal(lstatSync(landed).isFile(), true, "and it is a real file there, not a link the install made");
    assert.deepEqual(
      new Uint8Array(readFileSync(landed)),
      new Uint8Array(readFileSync(skillFile(home, DISPATCH_SKILL_NAME))),
      "the two copies hold the same bytes, so neither harness reads guidance the other does not",
    );
    assert.deepEqual(
      fs.records.filter((record) => record.op === "symlink"),
      [],
      "and no link was made anywhere on the way",
    );
  } finally {
    home.remove();
  }
});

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

test("running the install again changes nothing at any copy of the skills it installs", async () => {
  const home = tempTree("agent-profiles-install-skills-");
  const fs = recordingWriteFs();
  try {
    cleanTeam(home);
    const deps = depsFor(home, fs);
    await runCheck(deps);
    // Every guidance file the home install owns: the editing skill and the dispatch skill at the
    // shared root, and the dispatch skill's second copy under claude's skills root. The team loop
    // skill belongs to none of these paths: the bot install writes it into the bot's own folder.
    const installed = [
      skillFile(home, SKILL_NAME),
      skillFile(home, DISPATCH_SKILL_NAME),
      claudeSkillFile(home, DISPATCH_SKILL_NAME),
    ];
    const before = new Map<string, { text: string; mtime: number }>();
    for (const path of installed) {
      assert.ok(existsSync(path), `${path} was installed by the first run`);
      before.set(path, { text: readFileSync(path, "utf8"), mtime: statSync(path).mtimeMs });
    }
    fs.records.length = 0;

    const second = await runCheck(deps);

    assert.deepEqual(fs.writes(), [], "the second install wrote nothing anywhere in the home");
    assert.equal(second.install.status, "unchanged", JSON.stringify(second.install));
    for (const path of installed) {
      const state = before.get(path);
      assert.ok(state !== undefined);
      assert.equal(readFileSync(path, "utf8"), state.text, `${path} holds the same bytes`);
      assert.equal(statSync(path).mtimeMs, state.mtime, `${path} was not rewritten in place`);
    }
  } finally {
    home.remove();
  }
});
