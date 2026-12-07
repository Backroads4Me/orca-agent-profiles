// Installing the shipped editing skill, and the CLI bundle it travels with.
//
// The skill is guidance an agent session reads, so the two things that matter are that what lands
// on disk says exactly what the plugin shipped, and that a file the plugin did not write is never
// replaced. Both are proven here against a temp tree; the shared skills root is never written,
// and `resolveSkillPath` refuses to name it while the test switch is on.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import { SKILL_FILE, SKILL_NAME, TEAM_CLI_FILE } from "../src/shared/paths.ts";
import { resolveSkillPath } from "../src/shared/paths-node.ts";
import {
  bundledSkillBytes,
  bundledTeamCliBytes,
  installSkill,
  readMarkdownOwnership,
  skillBytesWithHeader,
  skillOwnershipHeader,
} from "../src/worker/skill-copy.ts";
import { HEADER_END, HEADER_START, installStableCopy, ownershipHeader, type Ownership } from "../src/worker/mcp-copy.ts";
import { recordingWriteFs } from "./team-fixtures.ts";

// Where the repository is, so a runner that starts the tests from elsewhere still finds the
// shipped text: `npm test` goes through the Orca CLI, which does not promise this directory.
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

const OWNERSHIP: Ownership = { plugin: "agent-profiles", pluginName: "Agent Profiles", version: "0.1.0" };

/** Run the build the way its own entry does; the plugin test harness loads no bundler. */
function buildTeamArtifactsTo(outDir: string): void {
  const child = spawnSync(process.execPath, [join(repoRoot, "dev", "team-cli-build.ts"), "--out", outDir], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  assert.equal(child.status, 0, `the build failed:\n${child.stdout}\n${child.stderr}`);
}

/** The bytes of a built artifact. */
function distBytes(path: string): Uint8Array {
  return new Uint8Array(readFileSync(path));
}

/** The shipped skill's text, as the repository holds it. */
function shipped(): string {
  return readFileSync(join(repoRoot, "skills", SKILL_NAME, SKILL_FILE), "utf8");
}

function skillTarget(tree: ReturnType<typeof tempTree>): string {
  return join(tree.dir, "agents", "skills", SKILL_NAME, SKILL_FILE);
}

test("the installed skill says what the shipped skill says, with the ownership header added", () => {
  const tree = tempTree("agent-profiles-skill-");
  const path = skillTarget(tree);
  const outcome = installSkill({ skill: shipped(), ownership: OWNERSHIP, path, fs: recordingWriteFs() });
  assert.equal(outcome.status, "installed", JSON.stringify(outcome));
  assert.ok(existsSync(path), "the install created the folder and the file");

  const installed = readFileSync(path, "utf8");
  assert.ok(installed.startsWith("---\n"), "the YAML frontmatter stays the file's first lines");
  assert.ok(installed.includes(HEADER_START) && installed.includes(HEADER_END), "the header is present");
  assert.ok(installed.includes(`plugin: ${OWNERSHIP.plugin}`));

  // The part an agent reads is the shipped text, byte for byte: the header is inserted after the
  // frontmatter and adds nothing to the guidance.
  // The header block is the only difference. Strip it and what is left is the shipped file byte
  // for byte, which is the claim that matters: an agent reads the guidance the plugin shipped.
  const stripped = installed.replace(
    /<!--\s*>>>\s*agent-profiles-owned-file\s*>>>\s*-->\n[\s\S]*?<!--\s*<<<\s*agent-profiles-owned-file\s*<<<\s*-->\n+/,
    "",
  );
  assert.equal(stripped, shipped(), "installed guidance bytes equal the shipped skill's bytes");
  tree.remove();
});


test("the built skill and CLI install byte for byte", async () => {
  const tree = tempTree("agent-profiles-skill-");
  const dist = join(tree.dir, "dist");
  buildTeamArtifactsTo(dist);

  // The worker reads both artifacts beside its own bundle, so point at this dist the way the
  // worker points at its own.
  const workerUrl = pathToFileURL(join(dist, "worker.mjs")).href;
  const skillBytes = bundledSkillBytes(workerUrl);
  assert.deepEqual(new Uint8Array(skillBytes), distBytes(join(dist, "skills", SKILL_NAME, SKILL_FILE)), "the worker reads the built skill");
  assert.equal(new TextDecoder().decode(skillBytes), shipped(), "and the built skill is the shipped text");

  const cliBytes = bundledTeamCliBytes(workerUrl);
  assert.deepEqual(new Uint8Array(cliBytes), distBytes(join(dist, TEAM_CLI_FILE)), "the worker reads the built CLI");

  const skillPath = skillTarget(tree);
  const skill = installSkill({ skill: skillBytes, ownership: OWNERSHIP, path: skillPath, fs: recordingWriteFs() });
  assert.equal(skill.status, "installed");
  assert.ok(readFileSync(skillPath, "utf8").includes(new TextDecoder().decode(skillBytes).slice(0, 200)));

  const stable = join(tree.dir, "scripts", "agent-profiles");
  const cli = installStableCopy({ server: cliBytes, ownership: OWNERSHIP, path: join(stable, TEAM_CLI_FILE), fs: recordingWriteFs() });
  assert.equal(cli.status, "installed", JSON.stringify(cli));
  // The stable copy's contract is the shipped bytes with the ownership header in front and
  // nothing else changed, so that is the equality worth pinning.
  assert.deepEqual(
    new Uint8Array(readFileSync(join(stable, TEAM_CLI_FILE))),
    new TextEncoder().encode(ownershipHeader(OWNERSHIP) + new TextDecoder().decode(cliBytes)),
    "the installed CLI is the built CLI with only the ownership header added",
  );
  tree.remove();
});

test("installing the same bytes again writes nothing", () => {
  const tree = tempTree("agent-profiles-skill-");
  const path = skillTarget(tree);
  const fs = recordingWriteFs();
  installSkill({ skill: shipped(), ownership: OWNERSHIP, path, fs });
  const before = fs.records.length;
  const again = installSkill({ skill: shipped(), ownership: OWNERSHIP, path, fs });
  assert.equal(again.status, "unchanged", JSON.stringify(again));
  // `mkdir` of a folder that already exists is not a write; the claim is that no bytes landed.
  assert.deepEqual(
    fs.records.slice(before).filter((record) => record.op === "createExclusive" || record.op === "rename"),
    [],
    "a re-install that changes nothing touches no disk",
  );
  tree.remove();
});

test("the header is added once, however often the bytes pass through", () => {
  const once = skillBytesWithHeader(shipped(), OWNERSHIP);
  const text = new TextDecoder().decode(once);
  assert.equal(text.split(HEADER_START).length - 1, 1, "one header, not one per call");
  const twice = skillBytesWithHeader(once, OWNERSHIP);
  assert.deepEqual(twice, once, "the function is a fixed point on its own output");
});

test("a SKILL.md the plugin did not write is refused, and stays as it was", () => {
  const tree = tempTree("agent-profiles-skill-");
  const path = skillTarget(tree);
  const foreign = `---\nname: ${SKILL_NAME}\ndescription: Someone else's guidance.\n---\n\nDo it my way.\n`;
  tree.write(join("agents", "skills", SKILL_NAME, SKILL_FILE), foreign);

  const outcome = installSkill({ skill: shipped(), ownership: OWNERSHIP, path, fs: recordingWriteFs() });
  assert.equal(outcome.status, "refused");
  assert.match(outcome.reason ?? "", /carries no agent-profiles ownership header/);
  assert.equal(readFileSync(path, "utf8"), foreign, "the other skill is untouched");
  tree.remove();
});

test("a skill belonging to another plugin id is refused by name", () => {
  const tree = tempTree("agent-profiles-skill-");
  const path = skillTarget(tree);
  const other: Ownership = { plugin: "other-plugin", pluginName: "Other", version: "9.9.9" };
  tree.write(join("agents", "skills", SKILL_NAME, SKILL_FILE), skillBytesWithHeader(shipped(), other));

  const outcome = installSkill({ skill: shipped(), ownership: OWNERSHIP, path, fs: recordingWriteFs() });
  assert.equal(outcome.status, "refused");
  assert.match(outcome.reason ?? "", /belongs to plugin "other-plugin", not "agent-profiles"/);
  assert.equal(readMarkdownOwnership(readFileSync(path))?.plugin, "other-plugin");
  tree.remove();
});

test("a skill written by a newer version of this plugin is left alone", () => {
  const tree = tempTree("agent-profiles-skill-");
  const path = skillTarget(tree);
  const newer: Ownership = { ...OWNERSHIP, version: "9.9.9" };
  tree.write(join("agents", "skills", SKILL_NAME, SKILL_FILE), skillBytesWithHeader(shipped(), newer));

  const fs = recordingWriteFs();
  const outcome = installSkill({ skill: shipped(), ownership: OWNERSHIP, path, fs });
  assert.equal(outcome.status, "refused");
  assert.match(outcome.reason ?? "", /newer version \(9\.9\.9\) than this one \(0\.1\.0\)/);
  tree.remove();
});

test("a skill written by an older version of this plugin is replaced", () => {
  const tree = tempTree("agent-profiles-skill-");
  const path = skillTarget(tree);
  const older: Ownership = { ...OWNERSHIP, version: "0.0.1" };
  tree.write(join("agents", "skills", SKILL_NAME, SKILL_FILE), skillBytesWithHeader(shipped(), older));

  const outcome = installSkill({ skill: shipped(), ownership: OWNERSHIP, path, fs: recordingWriteFs() });
  assert.equal(outcome.status, "installed", JSON.stringify(outcome));
  assert.equal(readMarkdownOwnership(readFileSync(path))?.version, "0.1.0");
  tree.remove();
});

test("the header names the plugin that owns the file, in a form Markdown shows nobody", () => {
  const header = skillOwnershipHeader(OWNERSHIP);
  assert.match(header, /<!-- >>> agent-profiles-owned-file >>> -->/);
  assert.match(header, /<!-- plugin: agent-profiles -->/);
  assert.match(header, /<!-- plugin-version: 0\.1\.0 -->/);
  assert.ok(!header.includes("//"), "no line-comment form, which a rendered skill would show");
});

test("a test process cannot resolve the live host skill folder", () => {
  const tree = tempTree("agent-profiles-skill-");
  // The shared skills root is where every agent's skills live; a test that wrote there would
  // change a real session's guidance. The resolver refuses rather than guessing at a temp root.
  assert.throws(() => resolveSkillPath(), /live host skill folder/);
  assert.match(
    resolveSkillPath({ home: join(tree.dir, "home") }),
    new RegExp(`skills[/\\\\]${SKILL_NAME}[/\\\\]${SKILL_FILE}$`),
    "an injected root resolves the namespaced folder under it",
  );
  tree.remove();
});

test("the skill's own text carries no home folder, and the reader is told to name the file", () => {
  const text = shipped();
  assert.ok(!/\/home\/|\/Users\/|C:\\Users\\/.test(text), "the shipped skill names no home folder");
  // A path into one machine's Orca install would be a locator, and naming a bot there would name
  // a person's agent. Both are worded as the absence of the words, so this file does not itself
  // carry the locator the privacy gate reads for.
  assert.match(text, /--bot <bot name>/, "the lead's bot is named with a placeholder, never an actual one");
  assert.ok(!/\bbot: [^<]/.test(text), "and the skill never states some real agent as a fact");
  assert.match(text, /<agent id>[\s\S]*<model id>/, "the names it does use read as placeholders");
  assert.match(text, /--yes/, "the loop tells the reader how to make a write happen");
  assert.match(text, /\$HOME\/\.orca\/scripts\/agent-profiles\/team-cli\.mjs/, "and how to invoke it");
});
