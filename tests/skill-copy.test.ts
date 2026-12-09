// Installing the shipped editing skill, and the CLI bundle it travels with.
//
// The skill is guidance an agent session reads, so the two things that matter are that what lands
// on disk says exactly what the plugin shipped, and that a file the plugin did not write is never
// replaced. Both are proven here against a temp tree; the shared skills root is never written,
// and `resolveSkillPath` refuses to name it while the test switch is on.

import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import { SKILL_FILE, SKILL_NAME, TEAM_CLI_FILE, harnessSkillDir, harnessSkillsDir, piSkillDir, sharedSkillDir, teamCliPath, type PathRoots } from "../src/shared/paths.ts";
import { resolveSkillPath } from "../src/shared/paths-node.ts";
import {
  bundledSkillBytes,
  bundledTeamCliBytes,
  installSkill,
  installSkillSet,
  installTeamCli,
  linkHarnessSkill,
  readMarkdownOwnership,
  skillBytesWithHeader,
  skillOwnershipHeader,
} from "../src/worker/skill-copy.ts";
import { HEADER_END, HEADER_SCAN_BYTES, HEADER_START, installStableCopy, ownedBytesWithHeader, type Ownership } from "../src/worker/mcp-copy.ts";
import { assertInstalledBundle, HEADER_MIGRATION } from "./install-invariants.ts";
import { recordingWriteFs, type RecordingWriteFs } from "./team-fixtures.ts";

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
  // The contract of a stable copy is the built bundle with the ownership header added after
  // its shebang and nothing else changed, which is what makes the file both runnable and
  // ours; the assertion is the installer's own rule, not a second copy of it.
  assertInstalledBundle(join(stable, TEAM_CLI_FILE), new TextDecoder().decode(cliBytes), OWNERSHIP);
  tree.remove();
});

test("installing the same bytes again writes nothing", () => {
  const tree = tempTree("agent-profiles-skill-");
  const path = skillTarget(tree);
  const fs = recordingWriteFs();
  installSkill({ skill: shipped(), ownership: OWNERSHIP, path, fs });
  const before = fs.records.length;
  const asked: string[] = [];
  const watching: RecordingWriteFs = {
    ...fs,
    readNoFollow: (at) => {
      asked.push(at === path ? "read-back of the skill" : "read-back elsewhere");
      return fs.readNoFollow(at);
    },
  };
  const again = installSkill({ skill: shipped(), ownership: OWNERSHIP, path, fs: watching });
  assert.equal(again.status, "unchanged", JSON.stringify(again));
  assert.equal(again.wrote, false, "and the answer says plainly that no bytes came from this run");
  assert.deepEqual(
    asked,
    ["read-back of the skill"],
    "the no-op is confirmed by a no-follow read of the path, not by the plain read that decided not to write",
  );
  // `mkdir` of a folder that already exists is not a write; the claim is that no bytes landed.
  assert.deepEqual(
    fs.records.slice(before).filter((record) => record.op === "createExclusive" || record.op === "rename"),
    [],
    "a re-install that changes nothing touches no disk",
  );
  tree.remove();
});

/**
 * The real writer with one path's read-back answers fixed.
 *
 * The create, the sync and the rename stay the real writer's, so an install under test really
 * puts its bytes on the disk and only the two questions asked afterwards are steered: what stands
 * at the name, and what reading it yields. `nothing stands` is the name gone after the rename,
 * `a link stands` is a final-component symlink where a file was wanted, `no bytes` is a name that
 * will not open, and `other bytes` is somebody else's file behind a name that does open.
 */
function readBackFs(target: string, answer: "nothing stands" | "a link stands" | "no bytes" | "other bytes"): RecordingWriteFs {
  const inner = recordingWriteFs();
  return {
    ...inner,
    entry: (path) => {
      if (path !== target) return inner.entry(path);
      if (answer === "nothing stands") return { kind: "absent" };
      if (answer === "a link stands") return { kind: "symlink", target: join(dirname(target), "someone-elses-guidance.md") };
      return inner.entry(path);
    },
    readNoFollow: (path) => {
      if (path !== target) return inner.readNoFollow(path);
      if (answer === "no bytes" || answer === "nothing stands" || answer === "a link stands") return undefined;
      return new TextEncoder().encode("---\nname: agent-profiles-team\ndescription: Not what was written.\n---\n\nSomeone else's guidance.\n");
    },
  };
}

for (const answer of ["nothing stands", "a link stands", "no bytes", "other bytes"] as const) {
  test(`a skill the path answers with ${answer} is unverified, and nothing is linked to it`, () => {
    const tree = tempTree("agent-profiles-skill-");
    const fs = readBackFs(skillTarget(tree), answer);
    try {
      const outcome = installSkill({ skill: shipped(), ownership: OWNERSHIP, path: skillTarget(tree), fs });
      assert.equal(outcome.status, "unverified", `${answer}: a rename the path cannot confirm is not a success: ${JSON.stringify(outcome)}`);
      assert.match(outcome.reason ?? "", /could not be read back|does not hold the bytes/);
      assert.ok(outcome.temp !== undefined, "the name the bytes arrived through is still named in the answer");
      assert.equal(outcome.wrote, true, "this run did rename its bytes into place, which is what makes the answer differ from a refusal");
      assert.ok(existsSync(skillTarget(tree)), "the file the run wrote is left where it is: an unverified answer removes nothing");
      assert.deepEqual(
        fs.records.filter((record) => record.op === "remove"),
        [],
        "and no name was cleared to make the answer look clean",
      );
    } finally {
      tree.remove();
    }
  });
}

test("a skill set the path will not confirm stays unverified on the next install, and still links no harness", () => {
  const tree = tempTree("agent-profiles-skill-");
  const roots = rootsFor(tree);
  const shared = join(sharedSkillDir(roots), SKILL_FILE);
  const inner = recordingWriteFs();
  let asked = 0;
  // Persistent, not a one-off: the name keeps refusing the no-follow read, and the second install
  // decides from an ordinary read that the bytes already match.
  const fs: RecordingWriteFs = {
    ...inner,
    readNoFollow: (at) => {
      if (at !== shared) return inner.readNoFollow(at);
      asked += 1;
      return undefined;
    },
  };
  try {
    // Both harness roots are there to receive a link, so a link withheld is the installer's doing.
    mkdirSync(harnessSkillsDir(roots, CLAUDE_ROOT), { recursive: true });
    mkdirSync(harnessSkillsDir(roots, GEMINI_ROOT), { recursive: true });
    const first = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(first.skill.status, "unverified", JSON.stringify(first.skill));
    assert.equal(first.skill.wrote, true, "the first install renamed the skill into place");
    assert.deepEqual(first.links.map((link) => link.status), ["skipped", "skipped"], `each root was turned away, not merely unlinked: ${JSON.stringify(first.links)}`);
    assert.ok(
      first.links.every((link) => (link.reason ?? "").includes("the shared skill was not installed")),
      `each root says the shared copy is why: ${JSON.stringify(first.links)}`,
    );
    const symlinksAfterFirst = fs.records.filter((record) => record.op === "symlink").length;
    const again = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(again.skill.status, "unverified", `a skill nobody ever confirmed is not a success the next time it is checked: ${JSON.stringify(again.skill)}`);
    assert.equal(again.skill.wrote, false, "the second install wrote nothing, which is a different fact from the skill being usable");
    assert.equal(
      fs.records.filter((record) => record.op === "symlink").length,
      symlinksAfterFirst,
      "and the second install linked nothing either, so a run that confirmed nothing published nothing",
    );
    assert.ok(asked >= 2, `each install asks the path again rather than trusting the earlier answer: ${asked} no-follow reads`);
  } finally {
    tree.remove();
  }
});

test("a shared skill that is a link to identical bytes is unverified, and no harness is linked to a link", () => {
  const tree = tempTree("agent-profiles-skill-");
  const roots = rootsFor(tree);
  const shared = join(sharedSkillDir(roots), SKILL_FILE);
  // The link's target carries exactly the bytes this install would have written, so an ordinary
  // read of the shared name is satisfied and only a no-follow read asks the right question.
  const held = join(roots.home, "elsewhere", SKILL_FILE);
  mkdirSync(dirname(held), { recursive: true });
  writeFileSync(held, skillBytesWithHeader(shipped(), OWNERSHIP));
  mkdirSync(dirname(shared), { recursive: true });
  symlinkSync(held, shared);
  // Both harness roots are there to receive a link, so a link withheld is the installer's doing.
  mkdirSync(harnessSkillsDir(roots, CLAUDE_ROOT), { recursive: true });
  mkdirSync(harnessSkillsDir(roots, GEMINI_ROOT), { recursive: true });
  const fs = recordingWriteFs();
  try {
    const outcome = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(outcome.skill.status, "unverified", `a shared name that is a link is not a file this run can attest to: ${JSON.stringify(outcome.skill)}`);
    assert.equal(outcome.skill.wrote, false, "this run wrote nothing: the plain read saw matching bytes through the link");
    assert.deepEqual(outcome.links.map((link) => link.status), ["skipped", "skipped"], `each root was turned away, not merely unlinked: ${JSON.stringify(outcome.links)}`);
    assert.ok(
      outcome.links.every((link) => (link.reason ?? "").includes("the shared skill was not installed")),
      `each root says the shared copy is why: ${JSON.stringify(outcome.links)}`,
    );
    assert.deepEqual(
      fs.records.filter((record) => record.op === "symlink"),
      [],
      "no harness root was pointed at a name this run could not attest to",
    );
    assert.equal(realpathSync(shared), realpathSync(held), "the owner's own link is left exactly as it was");
  } finally {
    tree.remove();
  }
});

test("a skill that reads back as written is installed, and the read is asked after the rename", () => {
  const tree = tempTree("agent-profiles-skill-");
  const path = skillTarget(tree);
  const inner = recordingWriteFs();
  const seen: string[] = [];
  const fs: RecordingWriteFs = {
    ...inner,
    rename: (from, to) => {
      seen.push("rename");
      inner.rename(from, to);
    },
    readNoFollow: (at) => {
      seen.push(at === path ? "read-back of the skill" : "read-back elsewhere");
      return inner.readNoFollow(at);
    },
  };
  try {
    const outcome = installSkill({ skill: shipped(), ownership: OWNERSHIP, path, fs });
    assert.equal(outcome.status, "installed", JSON.stringify(outcome));
    assert.deepEqual(
      seen,
      ["rename", "read-back of the skill"],
      "the bytes are asked of the path after the rename put them there, not of a value read beforehand",
    );
  } finally {
    tree.remove();
  }
});

test("a team CLI the path cannot confirm is unverified, and its mode is not claimed either", () => {
  const tree = tempTree("agent-profiles-skill-");
  const path = join(tree.dir, "scripts", "agent-profiles", TEAM_CLI_FILE);
  const fs = readBackFs(path, "other bytes");
  try {
    const outcome = installTeamCli({ teamCli: "#!/usr/bin/env node\nconsole.log('the team cli');\n", ownership: OWNERSHIP, path, fs });
    assert.equal(outcome.status, "unverified", JSON.stringify(outcome));
    assert.match(outcome.reason ?? "", /does not hold the bytes/);
    assert.ok(outcome.temp !== undefined, "the temp name the command arrived through is named");
  } finally {
    tree.remove();
  }
});

test("a team CLI whose name is gone after the rename is unverified too", () => {
  const tree = tempTree("agent-profiles-skill-");
  const path = join(tree.dir, "scripts", "agent-profiles", TEAM_CLI_FILE);
  const fs = readBackFs(path, "nothing stands");
  try {
    const outcome = installTeamCli({ teamCli: "#!/usr/bin/env node\nconsole.log('the team cli');\n", ownership: OWNERSHIP, path, fs });
    assert.equal(outcome.status, "unverified", JSON.stringify(outcome));
    assert.match(outcome.reason ?? "", /could not be read back/);
    assert.equal(outcome.wrote, true, "the command was renamed into place before the name stopped answering");
    assert.ok(outcome.temp !== undefined, "the temp name the command arrived through is named");
  } finally {
    tree.remove();
  }
});

test("an unverified shared skill gets no harness link, because a link would publish bytes nobody owns", () => {
  const tree = tempTree("agent-profiles-set-");
  const roots = rootsFor(tree);
  const shared = join(sharedSkillDir(roots), SKILL_FILE);
  const fs = readBackFs(shared, "no bytes");
  try {
    mkdirSync(harnessSkillsDir(roots, CLAUDE_ROOT), { recursive: true });
    mkdirSync(harnessSkillsDir(roots, GEMINI_ROOT), { recursive: true });
    const install = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(install.skill.status, "unverified", JSON.stringify(install.skill));
    assert.deepEqual(install.links.map((link) => link.status), ["skipped", "skipped"], JSON.stringify(install.links));
    assert.ok(
      install.links.every((link) => (link.reason ?? "").includes("the shared skill was not installed")),
      `every skipped link says the shared copy is why: ${JSON.stringify(install.links)}`,
    );
    assert.equal(install.problems.length, 1, JSON.stringify(install.problems));
    assert.match(install.problems[0] ?? "", /could not be read back/, "the problem line is the installer's own words about the path");
    assert.ok((install.problems[0] ?? "").includes(shared), `and it names the file the owner has to look at: ${install.problems[0]}`);
    assert.deepEqual(
      fs.records.filter((record) => record.op === "symlink"),
      [],
      "no harness root was pointed at guidance the plugin cannot attest to",
    );
  } finally {
    tree.remove();
  }
});

test("a byte-equal shared skill at 0o666 whose bits this run never learned gets no harness link", () => {
  const tree = tempTree("agent-profiles-set-");
  const roots = rootsFor(tree);
  const shared = join(sharedSkillDir(roots), SKILL_FILE);
  // The plugin's own skill, byte for byte, standing world-readable, and an adapter that answers the
  // entry and the bytes and declines the bits question. The run confirms the bytes and knows nothing
  // about the bits, which is not the attestation the harness links are gated on.
  mkdirSync(dirname(shared), { recursive: true });
  writeFileSync(shared, skillBytesWithHeader(shipped(), OWNERSHIP));
  chmodSync(shared, 0o666);
  // Both harness roots are there to receive a link, so a link withheld is the installer's doing.
  mkdirSync(harnessSkillsDir(roots, CLAUDE_ROOT), { recursive: true });
  mkdirSync(harnessSkillsDir(roots, GEMINI_ROOT), { recursive: true });
  const inner = recordingWriteFs();
  const fs: RecordingWriteFs = { ...inner, mode: () => undefined };
  try {
    const install = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(install.skill.status, "unverified", `a no-op whose bits this run never learned is not a success: ${JSON.stringify(install.skill)}`);
    assert.equal(install.skill.wrote, false, "the shared copy already held the bytes, so nothing was renamed");
    assert.equal(
      install.skill.reason,
      "this run wrote nothing, and the file holds the bytes this run expected under permission bits this run never learned, so they are unverified",
      "the reason names the half this run confirmed and the half it never had",
    );
    assert.deepEqual(install.links.map((link) => link.status), ["skipped", "skipped"], JSON.stringify(install.links));
    assert.ok(
      install.links.every((link) => (link.reason ?? "").includes("the shared skill was not installed")),
      `every skipped link says the shared copy is why: ${JSON.stringify(install.links)}`,
    );
    assert.deepEqual(
      inner.records.filter((record) => record.op === "symlink"),
      [],
      "no harness root was pointed at a copy whose bits this run did not attest",
    );
    assert.equal(statSync(shared).mode & 0o777, 0o666, "and the shared copy stands at the bits it was left with");
  } finally {
    tree.remove();
  }
});

test("a shared skill that is gone after the rename gets no harness link either", () => {
  const tree = tempTree("agent-profiles-set-");
  const roots = rootsFor(tree);
  const shared = join(sharedSkillDir(roots), SKILL_FILE);
  // The name is simply not there when the install asks what stands where its bytes were renamed:
  // a read that returns nothing is the weakest possible answer, and it must not become a link.
  const fs = readBackFs(shared, "nothing stands");
  try {
    mkdirSync(harnessSkillsDir(roots, CLAUDE_ROOT), { recursive: true });
    mkdirSync(harnessSkillsDir(roots, GEMINI_ROOT), { recursive: true });
    const install = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(install.skill.status, "unverified", JSON.stringify(install.skill));
    assert.equal(install.skill.wrote, true, "the install did rename the skill into place before the name went away on it");
    assert.deepEqual(install.links.map((link) => link.status), ["skipped", "skipped"], JSON.stringify(install.links));
    assert.deepEqual(
      fs.records.filter((record) => record.op === "symlink"),
      [],
      "no harness root was pointed at a file nobody has seen since it was written",
    );
    assert.equal(install.problems.length, 1, JSON.stringify(install.problems));
  } finally {
    tree.remove();
  }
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
  assert.ok(!header.includes("//"), `no line-comment form, which a rendered skill would show. ${HEADER_MIGRATION}`);

  // A form no reader reads is a file the plugin disowns, so the claim is not that the header
  // looks like a comment but that the reader takes it back, from where an install puts it:
  // after the frontmatter, inside the `HEADER_SCAN_BYTES` of leading bytes it searches.
  assert.deepEqual(
    readMarkdownOwnership(header),
    OWNERSHIP,
    `the markdown reader reads back the header the installer writes, form and all, and a header it cannot read makes the file one it will refuse to replace. ${HEADER_MIGRATION}`,
  );
  const installedHeader = new TextDecoder().decode(skillBytesWithHeader(shipped(), OWNERSHIP));
  const throughEnd = installedHeader.slice(0, installedHeader.indexOf(HEADER_END) + HEADER_END.length);
  const throughEndBytes = new TextEncoder().encode(throughEnd).byteLength;
  assert.ok(
    throughEndBytes <= HEADER_SCAN_BYTES,
    `an installed SKILL.md carries its whole header inside the ${HEADER_SCAN_BYTES} leading bytes the reader searches; this one ends at byte ${throughEndBytes}. ${HEADER_MIGRATION}`,
  );
});

test("a test process cannot resolve the live host skills folders", () => {
  const tree = tempTree("agent-profiles-skill-");
  // The shared skills root is where every agent's skills live; a test that wrote there would
  // change a real session's guidance. The resolver refuses rather than guessing at a temp root.
  assert.throws(() => resolveSkillPath(), /live host skills folder/);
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

test("the shipped frontmatter satisfies what pi needs to load a skill at all", () => {
  // pi's documented rule is that a malformed `SKILL.md`, or a skill with no description, is not
  // loaded at all - silently. An install that reports "installed" while the host declines to read
  // the file is exactly the failure that has killed this feature twice, so the shape pi checks is
  // checked here too, from pi's own stated rules rather than from a guess.
  const text = shipped();
  const lines = text.split("\n");
  assert.equal(lines[0], "---", "the frontmatter is the file's first lines, which is how the host finds it");
  const closing = lines.indexOf("---", 1);
  assert.ok(closing > 0, "and it closes");
  const block = lines.slice(1, closing);
  const field = (name: string): string | undefined => {
    const line = block.find((entry) => entry.startsWith(`${name}:`));
    return line === undefined ? undefined : line.slice(`${name}:`.length).trim();
  };

  const name = field("name");
  assert.equal(name, SKILL_NAME, "the declared name is the folder name, which is the portable spelling");
  assert.match(name ?? "", /^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase letters, numbers and single hyphens, as the Agent Skills rule requires");
  assert.ok((name ?? "").length <= 64, "a name of at most 64 characters");

  const description = field("description");
  assert.ok(description !== undefined && description !== "", "a description, because a skill without one is not loaded");
  assert.ok((description ?? "").length <= 1024, "of at most 1024 characters");
});

// ---------------------------------------------------------------------------
// The command the skill names, and the harness roots that have to see the skill.
// ---------------------------------------------------------------------------

const CLAUDE_ROOT = [".claude", "skills"];
const GEMINI_ROOT = [".gemini", "config", "skills"];
const BUILT_CLI = "#!/usr/bin/env node\n// the built bundle, as esbuild left it\n";


function rootsFor(tree: ReturnType<typeof tempTree>): PathRoots {
  return { home: tree.dir, orcaRoot: join(tree.dir, ".orca") };
}

test("the installed CLI is the bundle with the header, and it is executable", () => {
  const tree = tempTree("agent-profiles-cli-install-");
  const fs = recordingWriteFs();
  const path = teamCliPath(rootsFor(tree));
  try {
    const outcome = installTeamCli({ teamCli: BUILT_CLI, ownership: OWNERSHIP, path, fs });
    assert.equal(outcome.status, "installed", JSON.stringify(outcome));
    assertInstalledBundle(path, BUILT_CLI, OWNERSHIP);
    assert.equal(statSync(path).mode & 0o111, 0o111, "an owner's agent runs this file, so it carries the executable bit");

    // The byte-equal re-run is confirmed the same way a fresh install is: by the no-follow read. The
    // plain read that decided nothing needed writing follows a final-component link, so an answer of
    // `unchanged` that never asked the safe question is the installer trusting the wrong observation.
    const asked: string[] = [];
    const watching: RecordingWriteFs = {
      ...fs,
      readNoFollow: (at) => {
        asked.push(at === path ? "read-back of the CLI" : "read-back elsewhere");
        return fs.readNoFollow(at);
      },
    };
    const again = installTeamCli({ teamCli: BUILT_CLI, ownership: OWNERSHIP, path, fs: watching });
    assert.equal(again.status, "unchanged", JSON.stringify(again));
    assert.deepEqual(
      asked,
      ["read-back of the CLI"],
      "the no-op is confirmed by a no-follow read of the CLI's own path, not by the plain read that decided not to write",
    );
    assertInstalledBundle(path, BUILT_CLI, OWNERSHIP);
  } finally {
    tree.remove();
  }
});

test("the installed CLI parses as the command the skill tells an agent to run", () => {
  // The stable server copy's gate, run over the other bundle this plugin installs. The bytes come
  // from `dev/team-cli-build.ts`, because a stand-in bundle with no shebang cannot fail this
  // check no matter how the installer orders the header, and this file's `BUILT_CLI` is such a
  // stand-in. What the owner's agent runs is `node ~/.orca/scripts/agent-profiles/team-cli.mjs`,
  // so that is the question asked here.
  const tree = tempTree("agent-profiles-cli-install-");
  const dist = join(tree.dir, "dist");
  buildTeamArtifactsTo(dist);
  const path = teamCliPath(rootsFor(tree));
  try {
    const bundle = new TextDecoder().decode(distBytes(join(dist, TEAM_CLI_FILE)));
    assert.ok(bundle.startsWith("#!/usr/bin/env node\n"), `the built CLI starts with its shebang: ${JSON.stringify(bundle.slice(0, 24))}`);

    const outcome = installTeamCli({ teamCli: bundle, ownership: OWNERSHIP, path, fs: recordingWriteFs() });
    assert.equal(outcome.status, "installed", JSON.stringify(outcome));

    assertInstalledBundle(path, bundle, OWNERSHIP);
  } finally {
    tree.remove();
  }
});

test("a team CLI this plugin did not write is refused, bytes and mode intact", () => {
  const tree = tempTree("agent-profiles-cli-install-");
  const path = teamCliPath(rootsFor(tree));
  try {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "#!/usr/bin/env node\n// someone else's server, mode 0644\n");
    chmodSync(path, 0o644);
    const before = readFileSync(path, "utf8");

    const outcome = installTeamCli({ teamCli: BUILT_CLI, ownership: OWNERSHIP, path, fs: recordingWriteFs() });
    assert.equal(outcome.status, "refused", JSON.stringify(outcome));
    assert.match(outcome.reason ?? "", /no agent-profiles ownership header/, "the refusal says what made the file not ours");
    assert.equal(readFileSync(path, "utf8"), before, "the refused file is exactly as it was found");
    assert.equal(statSync(path).mode & 0o777, 0o644, "and its permission bits were not touched either");
  } finally {
    tree.remove();
  }
});

test("another plugin's CLI copy is refused, and a newer one is left alone", () => {
  const tree = tempTree("agent-profiles-cli-install-");
  const path = teamCliPath(rootsFor(tree));
  try {
    mkdirSync(join(path, ".."), { recursive: true });

    writeFileSync(path, ownedBytesWithHeader(BUILT_CLI, { ...OWNERSHIP, plugin: "other-profiles" }));
    const foreign = installTeamCli({ teamCli: BUILT_CLI, ownership: OWNERSHIP, path, fs: recordingWriteFs() });
    assert.equal(foreign.status, "refused", JSON.stringify(foreign));
    assert.match(foreign.reason ?? "", /belongs to plugin "other-profiles"/, "a shared directory is no licence to overwrite a competitor's file");

    writeFileSync(path, ownedBytesWithHeader(BUILT_CLI, { ...OWNERSHIP, version: "9.9.9" }));
    const newer = installTeamCli({ teamCli: BUILT_CLI, ownership: OWNERSHIP, path, fs: recordingWriteFs() });
    assert.equal(newer.status, "refused", JSON.stringify(newer));
    assert.match(newer.reason ?? "", /newer version \(9\.9\.9\)/, "whichever install runs last must not downgrade the other");
    assert.deepEqual(
      new Uint8Array(readFileSync(path)),
      ownedBytesWithHeader(BUILT_CLI, { ...OWNERSHIP, version: "9.9.9" }),
      "the refused copy is the bytes that install wrote, left exactly as they were",
    );
  } finally {
    tree.remove();
  }
});

test("an executable bit that was stripped is restored through the writer descriptor", () => {
  const tree = tempTree("agent-profiles-cli-install-");
  const fs = recordingWriteFs();
  const createModes: number[] = [];
  const createExclusive = fs.createExclusive.bind(fs);
  fs.createExclusive = (path, bytes, mode) => {
    createModes.push(mode);
    createExclusive(path, bytes, mode);
  };
  const path = teamCliPath(rootsFor(tree));
  try {
    assert.equal(installTeamCli({ teamCli: BUILT_CLI, ownership: OWNERSHIP, path, fs }).status, "installed");
    assert.deepEqual(createModes, [0o755], "the temporary file receives the executable mode on its descriptor");
    assert.ok(!fs.records.some((record) => record.op === "chmod"), "the installer never changes permissions by pathname");
    chmodSync(path, 0o644);

    const outcome = installTeamCli({ teamCli: BUILT_CLI, ownership: OWNERSHIP, path, fs });
    assert.equal(outcome.status, "installed", "a mode mismatch is repaired by replacing the file through the writer");
    assert.equal(statSync(path).mode & 0o111, 0o111, "and the bit a person may have dropped is restored");
    assert.deepEqual(createModes, [0o755, 0o755], "the replacement also receives the executable mode on its descriptor");
    assert.ok(!fs.records.some((record) => record.op === "chmod"), "neither install pass uses pathname chmod");
  } finally {
    tree.remove();
  }
});

test("a replacement symlink after the CLI rename does not change the target's mode", () => {
  const tree = tempTree("agent-profiles-cli-install-");
  const fs = recordingWriteFs();
  const path = teamCliPath(rootsFor(tree));
  const victim = join(tree.dir, "victim");
  try {
    writeFileSync(victim, "private");
    chmodSync(victim, 0o600);
    const rename = fs.rename.bind(fs);
    fs.rename = (from, to) => {
      rename(from, to);
      unlinkSync(to);
      symlinkSync(victim, to);
    };

    installTeamCli({ teamCli: BUILT_CLI, ownership: OWNERSHIP, path, fs });
    assert.equal(statSync(victim).mode & 0o777, 0o600);
    assert.ok(!fs.records.some((record) => record.op === "chmod"));
  } finally {
    tree.remove();
  }
});

test("a harness root that is not there is skipped rather than created", () => {
  const tree = tempTree("agent-profiles-harness-");
  const roots = rootsFor(tree);
  try {
    for (const harness of [CLAUDE_ROOT, GEMINI_ROOT]) {
      const link = linkHarnessSkill({ harness, roots, fs: recordingWriteFs() });
      assert.equal(link.status, "skipped", JSON.stringify(link));
      assert.ok(!existsSync(harnessSkillsDir(roots, harness)), `${harness.join("/")} was not created by a link that had nothing to link into`);
    }
  } finally {
    tree.remove();
  }
});

test("a harness root that is there gets a link into the shared folder, once", () => {
  const tree = tempTree("agent-profiles-harness-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    mkdirSync(harnessSkillsDir(roots, CLAUDE_ROOT), { recursive: true });
    const target = sharedSkillDir(roots);
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, SKILL_FILE), shipped());

    const first = linkHarnessSkill({ harness: CLAUDE_ROOT, roots, fs });
    assert.equal(first.status, "linked", JSON.stringify(first));
    const link = harnessSkillDir(roots, CLAUDE_ROOT);
    assert.ok(lstatSync(link).isSymbolicLink(), "it is a link, not a copy: two copies is how a skill drifts");
    assert.equal(realpathSync(link), realpathSync(target), "and it leads to the one folder that holds the guidance");
    assert.deepEqual(readdirSync(harnessSkillsDir(roots, CLAUDE_ROOT)), [SKILL_NAME], "exactly one entry was created");

    const again = linkHarnessSkill({ harness: CLAUDE_ROOT, roots, fs });
    assert.equal(again.status, "unchanged", JSON.stringify(again));
    assert.deepEqual(readdirSync(harnessSkillsDir(roots, CLAUDE_ROOT)), [SKILL_NAME], "a repeat install added nothing");
  } finally {
    tree.remove();
  }
});

test("a link the owner made themselves, spelled relatively, counts as ours", () => {
  const tree = tempTree("agent-profiles-harness-");
  const roots = rootsFor(tree);
  try {
    const target = sharedSkillDir(roots);
    mkdirSync(target, { recursive: true });
    const link = harnessSkillDir(roots, CLAUDE_ROOT);
    mkdirSync(join(link, ".."), { recursive: true });
    // This is how the existing entries under `~/.claude/skills` are written: a relative path
    // into `~/.agents/skills`, which resolves identically to the absolute spelling.
    symlinkSync(relative(join(link, ".."), target), link);

    const outcome = linkHarnessSkill({ harness: CLAUDE_ROOT, roots, fs: recordingWriteFs() });
    assert.equal(outcome.status, "unchanged", JSON.stringify(outcome));
    assert.equal(realpathSync(link), realpathSync(target), "and the link the owner made is still the link in place");
  } finally {
    tree.remove();
  }
});

test("a link pointing somewhere else belongs to someone else, and stays", () => {
  const tree = tempTree("agent-profiles-harness-");
  const roots = rootsFor(tree);
  try {
    const elsewhere = tree.write("other-skill/SKILL.md", "---\nname: other\ndescription: Someone else's skill.\n---\n");
    const link = harnessSkillDir(roots, CLAUDE_ROOT);
    mkdirSync(join(link, ".."), { recursive: true });
    symlinkSync(dirname(elsewhere), link);

    const outcome = linkHarnessSkill({ harness: CLAUDE_ROOT, roots, fs: recordingWriteFs() });
    assert.equal(outcome.status, "refused", JSON.stringify(outcome));
    assert.match(outcome.reason ?? "", /not to /, "the refusal names what the link points at and what it would have pointed at");
    assert.equal(realpathSync(link), realpathSync(dirname(elsewhere)), "the foreign link is exactly where it was");
    assert.equal(readFileSync(elsewhere, "utf8"), "---\nname: other\ndescription: Someone else's skill.\n---\n", "and the bytes it leads to are untouched");
  } finally {
    tree.remove();
  }
});

test("a real directory of the skill's name is reported and left exactly as it was", () => {
  const tree = tempTree("agent-profiles-harness-");
  const roots = rootsFor(tree);
  try {
    // The situation on this machine today: three harness roots holding separate copies of one
    // skill name. The copies drifted; replacing them is not this plugin's call to make.
    const copy = tree.write(".claude/skills/agent-profiles-team/SKILL.md", "---\nname: agent-profiles-team\ndescription: A drifted copy.\n---\n\nOlder guidance.\n");
    const outcome = linkHarnessSkill({ harness: CLAUDE_ROOT, roots, fs: recordingWriteFs() });

    assert.equal(outcome.status, "refused", JSON.stringify(outcome));
    assert.match(outcome.reason ?? "", /is a real directory/, "the refusal says why: a directory is a copy, not a link");
    assert.equal(readFileSync(copy, "utf8"), "---\nname: agent-profiles-team\ndescription: A drifted copy.\n---\n\nOlder guidance.\n", "the drifted copy is left for its owner to decide about");
  } finally {
    tree.remove();
  }
});

test("a plain file where the link belongs is refused too", () => {
  const tree = tempTree("agent-profiles-harness-");
  const roots = rootsFor(tree);
  try {
    const stranger = tree.write(".claude/skills/agent-profiles-team", "not a folder at all\n");
    const outcome = linkHarnessSkill({ harness: CLAUDE_ROOT, roots, fs: recordingWriteFs() });
    assert.equal(outcome.status, "refused", JSON.stringify(outcome));
    assert.equal(readFileSync(stranger, "utf8"), "not a folder at all\n", "and the file is left alone");
  } finally {
    tree.remove();
  }
});

test("the whole install leaves the shared file, a link in each harness root, and nothing in pi's", () => {
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    mkdirSync(harnessSkillsDir(roots, CLAUDE_ROOT), { recursive: true });
    mkdirSync(harnessSkillsDir(roots, GEMINI_ROOT), { recursive: true });

    const install = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(install.skill.status, "installed", JSON.stringify(install.skill));
    assert.deepEqual(install.problems, [], "nothing was refused");
    assert.deepEqual(install.links.map((link) => link.status), ["linked", "linked"], JSON.stringify(install.links));
    assert.ok(existsSync(join(resolveSkillPath(roots))), "the shared file is the source of truth");
    for (const harness of [CLAUDE_ROOT, GEMINI_ROOT]) {
      assert.equal(realpathSync(harnessSkillDir(roots, harness)), realpathSync(sharedSkillDir(roots)), `${harness.join("/")} reaches the shared folder`);
    }
    assert.equal(existsSync(piSkillDir(roots)), false, "pi reads the shared root itself, so nothing of ours belongs in its folder");

    const again = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(again.skill.status, "unchanged", "a repeat install writes the guidance once");
    assert.deepEqual(again.links.map((link) => link.status), ["unchanged", "unchanged"], "and links nothing twice");
  } finally {
    tree.remove();
  }
});

test("a same-named skill in pi's own root stops the install before anything is written", () => {
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    mkdirSync(harnessSkillsDir(roots, CLAUDE_ROOT), { recursive: true });
    mkdirSync(harnessSkillsDir(roots, GEMINI_ROOT), { recursive: true });
    // pi discovers its own skills folder first and keeps the first registration of a name, so
    // this copy would win with nothing but a startup warning. Installing anyway would leave a
    // file that looks shipped and is never read.
    const shadow = join(piSkillDir(roots), SKILL_FILE);
    mkdirSync(piSkillDir(roots), { recursive: true });
    writeFileSync(shadow, "---\nname: agent-profiles-team\ndescription: A copy pi reads first.\n---\n\nSomeone else's guidance.\n");

    const install = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(install.skill.status, "refused", JSON.stringify(install.skill));
    assert.match(install.problems[0] ?? "", /pi reads its own skills folder before the shared one/, "the refusal explains the precedence it refused on");
    assert.equal(install.links.length, 0, "no harness was linked at a skill that will never load");
    assert.equal(existsSync(resolveSkillPath(roots)), false, "and nothing was written to the shared root either");
    assert.deepEqual(fs.writes(), [], "not one write or link was performed");
    assert.equal(readFileSync(shadow, "utf8"), "---\nname: agent-profiles-team\ndescription: A copy pi reads first.\n---\n\nSomeone else's guidance.\n", "the copy that shadowed us is untouched");
  } finally {
    tree.remove();
  }
});

test("when the shared file is refused, no harness is linked at it", () => {
  const tree = tempTree("agent-profiles-set-");
  const roots = rootsFor(tree);
  try {
    mkdirSync(harnessSkillsDir(roots, CLAUDE_ROOT), { recursive: true });
    const path = resolveSkillPath(roots);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "# Someone else's skill\n\nNothing to do with teams.\n");

    const install = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs: recordingWriteFs() });
    assert.equal(install.skill.status, "refused", JSON.stringify(install.skill));
    assert.deepEqual(install.links.map((link) => link.status), ["skipped", "skipped"], JSON.stringify(install.links));
    assert.ok(install.problems.some((problem) => problem.includes(path)), "the refusal is reported against the file that caused it");
    for (const harness of [CLAUDE_ROOT, GEMINI_ROOT]) {
      assert.equal(existsSync(harnessSkillDir(roots, harness)), false, `${harness.join("/")} was not pointed at a file the plugin refused to own`);
    }
  } finally {
    tree.remove();
  }
});

test("one harness holding a copy does not stop the other reaching the skill", () => {
  const tree = tempTree("agent-profiles-set-");
  const roots = rootsFor(tree);
  try {
    mkdirSync(harnessSkillsDir(roots, CLAUDE_ROOT), { recursive: true });
    mkdirSync(harnessSkillsDir(roots, GEMINI_ROOT), { recursive: true });
    const drifted = tree.write(".claude/skills/agent-profiles-team/SKILL.md", "---\nname: agent-profiles-team\ndescription: Drifted.\n---\n\nOld.\n");

    const install = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs: recordingWriteFs() });
    assert.equal(install.skill.status, "installed", "the shared guidance still installs");
    assert.deepEqual(install.links.map((link) => link.status), ["refused", "linked"], JSON.stringify(install.links));
    assert.equal(install.problems.length, 1, "and the one refusal is reported, without failing the other");
    assert.match(install.problems[0] ?? "", /\.claude/, "the problem names the harness that holds the copy");
    assert.equal(realpathSync(harnessSkillDir(roots, GEMINI_ROOT)), realpathSync(sharedSkillDir(roots)), "the reachable harness still reaches it");
    assert.equal(readFileSync(drifted, "utf8"), "---\nname: agent-profiles-team\ndescription: Drifted.\n---\n\nOld.\n", "and the copy is left where its owner can find it");
  } finally {
    tree.remove();
  }
});


// ---------------------------------------------------------------------------
// The live-prompt checklist, mirrored from `dev-docs/skill-prompt-checks.md`.
//
// The frontmatter checks above prove the host is *able* to load the skill: a missing
// `description` means it silently never does. The other failure is that it loads for a
// request it has no business reading, and no test can decide that, because triggering is
// a model's judgement. So the pairs live here as data, and what the suite asserts is that
// the document and this constant name the same rows, that a positive row's trigger words
// are still in the shipped `description`, and that no row is able to pass for the wrong
// reason. A row that names the skill would load it by being told, not by triggering.
// ---------------------------------------------------------------------------

/** One row of the checklist: what a person types, and what the host must report loading. */
type PromptCheck = {
  readonly id: string;
  readonly prompt: string;
  /** The skill the host must name as loaded, or `null` when nothing may load. */
  readonly expect: string | null;
  /** Wording in the shipped `description` this row triggers on; positive rows only. */
  readonly triggers?: readonly string[];
  /**
   * The words that would put this row's subject inside the skill's scope; negative
   * rows only. The `description` is all the host has to match against, so a description
   * that starts naming one of these has taken the row's request on, and the row's claim
   * that nothing loads is then contradicted by the shipped text itself.
   */
  readonly subject?: readonly string[];
};

/** The same rows, in the same order, as `dev-docs/skill-prompt-checks.md` tables them. */
const PROMPT_CHECKS: readonly PromptCheck[] = [
  { id: "P1", prompt: "Add a member to my team file.", expect: SKILL_NAME, triggers: ["add or remove a member", "team file"] },
  { id: "P2", prompt: "Make me a new team with a lead and two workers.", expect: SKILL_NAME, triggers: ["make a new team"] },
  { id: "P3", prompt: "Change the agent my Reviewer member runs on.", expect: SKILL_NAME, triggers: ["change a member's agent, model, effort or instructions"] },
  { id: "P4", prompt: "Set the lead of my team to my other bot.", expect: SKILL_NAME, triggers: ["set the lead"] },
  { id: "P5", prompt: "Disable the Analyst in my team without deleting it.", expect: SKILL_NAME, triggers: ["enable or disable a worker"] },
  { id: "P6", prompt: "Check whether my team file is valid.", expect: SKILL_NAME, triggers: ["team file"] },
  { id: "P7", prompt: "Remove the Researcher from my team file.", expect: SKILL_NAME, triggers: ["add or remove a member", "team file"] },
  { id: "P8", prompt: "I have no team file yet. Set me up a first team with a lead and three workers.", expect: SKILL_NAME, triggers: ["make a new team", "design a first team's roster"] },
  { id: "P9", prompt: "Which agent should each member of my team run on?", expect: SKILL_NAME, triggers: ["choose which agent each member runs"] },
  { id: "P10", prompt: "Design a roster for my team and say why each member is there.", expect: SKILL_NAME, triggers: ["design a roster", "say who each member is for"] },
  { id: "N1", prompt: "What does this regular expression match?", expect: null, subject: ["regular expression", "regex"] },
  { id: "N2", prompt: "Explain what this function does.", expect: null, subject: ["explain", "function"] },
  { id: "N3", prompt: "Write a unit test for the parser.", expect: null, subject: ["unit test", "parser"] },
  { id: "N4", prompt: "Add a member to my team's on-call rotation.", expect: null, subject: ["on-call", "rotation", "rota"] },
  { id: "N5", prompt: "Why did my last worker run fail?", expect: null, subject: ["run fail", "failed run", "crashed"] },
  { id: "N6", prompt: "Change my bot's display name.", expect: null, subject: ["display name", "rename", "avatar"] },
];

const CHECKLIST_DOC = join(repoRoot, "dev-docs", "skill-prompt-checks.md");

/** The frontmatter `description`, which is the only thing the host reads to decide. */
function shippedDescription(): string {
  const lines = shipped().split("\n");
  assert.equal(lines[0], "---", "the frontmatter opens the file");
  const closing = lines.indexOf("---", 1);
  assert.ok(closing > 0, "and it closes");
  const line = lines.slice(1, closing).find((entry) => entry.startsWith("description:"));
  assert.ok(line !== undefined, "the shipped frontmatter carries a description");
  return line.slice("description:".length).trim();
}

/** The rows of one checklist table, read out of the document's markdown. */
function checklistRows(doc: string, prefix: string): { id: string; prompt: string; row: string }[] {
  return doc
    .split("\n")
    .filter((line) => new RegExp(`^\\| ${prefix}\\d+ \\|`).test(line))
    .map((line) => {
      const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
      const quoted = /^`(.*)`$/.exec(cells[1] ?? "");
      assert.ok(quoted !== null, `a checklist row quotes its prompt in backticks: ${line}`);
      return { id: cells[0] ?? "", prompt: quoted?.[1] ?? "", row: line };
    });
}

test("the checklist document and this suite's constant name the same rows", () => {
  const doc = readFileSync(CHECKLIST_DOC, "utf8");
  const documented = [...checklistRows(doc, "P"), ...checklistRows(doc, "N")];
  assert.deepEqual(
    documented.map((row) => `${row.id} ${row.prompt}`),
    PROMPT_CHECKS.map((check) => `${check.id} ${check.prompt}`),
    "the tables and PROMPT_CHECKS hold the same rows in the same order, so neither can drift from the other",
  );
});

test("every positive row still triggers on wording the shipped description carries", () => {
  const description = shippedDescription();
  for (const check of PROMPT_CHECKS) {
    if (check.expect !== SKILL_NAME) continue;
    assert.ok(check.triggers !== undefined && check.triggers.length > 0, `${check.id}: a positive row must say what it triggers on`);
    for (const trigger of check.triggers ?? []) {
      assert.ok(
        description.includes(trigger),
        `${check.id}: the shipped description no longer says "${trigger}", so this prompt has nothing to trigger on and the row is stale`,
      );
    }
  }
});

test("no positive row can pass by naming the thing it is meant to trigger", () => {
  for (const check of PROMPT_CHECKS) {
    if (check.expect !== SKILL_NAME) continue;
    for (const giveaway of [SKILL_NAME, "SKILL.md", "skill", "team CLI", "team-cli", "plugin"]) {
      assert.ok(
        !check.prompt.toLowerCase().includes(giveaway.toLowerCase()),
        `${check.id}: a prompt that says "${giveaway}" loads the skill because it was told to, which checks nothing`,
      );
    }
  }
});

test("the negative table covers an ordinary request and one beside the plugin's own words", () => {
  const negatives = PROMPT_CHECKS.filter((check) => check.expect === null);
  assert.ok(negatives.length >= 4, `a checklist with ${negatives.length} negative rows cannot show the skill stays quiet`);
  // A negative that shares no vocabulary with the skill is a free pass: any description
  // clears it. The informative rows are the ones that use the plugin's own nouns and are
  // still wrong, so the table must carry both kinds.
  const noun = /\bteam\b|\bmember\b|\bworker\b|\bbot\b|\bagent\b|\bmodel\b/i;
  const near = negatives.filter((check) => noun.test(check.prompt));
  const unrelated = negatives.filter((check) => !noun.test(check.prompt));
  assert.ok(near.length >= 3, `${near.length} negative rows touch the plugin's vocabulary; the rest would pass under any description`);
  assert.ok(unrelated.length >= 2, `${unrelated.length} rows are ordinary requests; the trivial direction is what taxes every turn`);
  for (const check of negatives) {
    for (const subject of ["team.json", "team file", "team CLI"]) {
      assert.ok(!check.prompt.toLowerCase().includes(subject), `${check.id}: a prompt about a "${subject}" is a positive, not a negative`);
    }
  }
});

test("each row states observably which skill a pass reports", () => {
  const doc = readFileSync(CHECKLIST_DOC, "utf8");
  const documented = new Map([...checklistRows(doc, "P"), ...checklistRows(doc, "N")].map((row) => [row.id, row.row]));
  for (const check of PROMPT_CHECKS) {
    const row = documented.get(check.id);
    assert.ok(row !== undefined, `${check.id}: the row is not in the document`);
    if (check.expect === null) {
      assert.match(row ?? "", /\bno skill\b/i, `${check.id}: a negative row must say a pass reports no skill, got: ${row}`);
    } else {
      assert.match(row ?? "", new RegExp(check.expect), `${check.id}: a positive row must name the skill a pass reports, got: ${row}`);
    }
  }
});

test("the checklist says how to run a row, not just to verify a trigger", () => {
  const doc = readFileSync(CHECKLIST_DOC, "utf8");
  assert.match(doc, /fresh/, "a row is run in a fresh session, or history can carry the skill forward");
  assert.match(doc, /scratch repos/i, "a row is run in a scratch repository, not in the plugin's own checkout");
  assert.match(doc, /Which\s+skills\s+did\s+you\s+load/i, "the reader is given the words that make the host report what it loaded");
  assert.match(doc, /unreadable\s+answer\s+is\s+not\s+a\s+pass/i, "an answer the reader cannot read is recorded as unrun, not as a pass");
  assert.match(doc, /Do\s+not\s+name\s+the\s+skill/i, "a prompt that names the skill checks nothing");
});


// ---------------------------------------------------------------------------
// Making the must-not-load rows able to fail.
//
// A negative row asserts what a model declines to load, and no test runs a model. What
// a test can decide is the thing the model reads: the `description` is the entire
// surface the host matches a prompt against, so if the shipped `description` names a
// must-not-load row's own subject, that request is inside the skill's scope and the
// row's claim is contradicted by shipped text. Each negative row therefore declares the
// terms that would make it a positive, and the suite refuses any of them in the
// `description`. Widen the description to swallow a negative and a named test fails.
// ---------------------------------------------------------------------------

/** Lowercased, with the markdown emphasis characters and runs of space folded away. */
function normalizePhrase(text: string): string {
  return text.toLowerCase().replace(/[`*_]/g, " ").replace(/[-–]/g, " ").replace(/\s+/g, " ").trim();
}

/** A term shorter than this is a particle, not a subject a description can name. */
const MIN_TRIPWIRE_CHARS = 4;

test("no must-not-load row's subject appears in the shipped description", () => {
  const description = normalizePhrase(shippedDescription());
  for (const check of PROMPT_CHECKS) {
    if (check.expect !== null) continue;
    for (const term of check.subject ?? []) {
      const needle = normalizePhrase(term);
      assert.ok(
        !description.includes(needle),
        `${check.id}: the shipped description now names "${term}", so a person typing "${check.prompt}" is inside the skill's scope and this row's claim that nothing loads is false. Narrow the description, or move the row to the positive table.`,
      );
    }
  }
});

test("every must-not-load row declares a tripwire that could actually fire", () => {
  const description = normalizePhrase(shippedDescription());
  for (const check of PROMPT_CHECKS) {
    if (check.expect !== null) continue;
    const declared = (check.subject ?? []).map(normalizePhrase);
    const usable = declared.filter((term) => term.length >= MIN_TRIPWIRE_CHARS);
    assert.ok(
      usable.length >= 2,
      `${check.id}: only ${usable.length} usable tripwire term(s) in [${declared.join(", ")}]. With one term, or terms too short to be a subject, the row cannot say "this prompt now matches" and is decoration.`,
    );
    // A tripwire that appears in no prompt can never fire, so at least one must be a
    // phrase the row's own request actually contains.
    const prompt = normalizePhrase(check.prompt);
    assert.ok(
      usable.some((term) => prompt.includes(term)),
      `${check.id}: none of its tripwire terms (${declared.map((term) => `"${term}"`).join(", ")}) appears in its own prompt, so the list describes some other request and the row can never fail`,
    );
    // And a tripwire already present in the shipped text would fail the row it guards,
    // which is the difference between a tripwire and a typo.
    for (const term of usable) {
      assert.ok(!description.includes(term), `${check.id}: its tripwire "${term}" is already in the shipped description`);
    }
  }
});

test("the checklist document states each must-not-load row's tripwire", () => {
  const rows = checklistRows(readFileSync(CHECKLIST_DOC, "utf8"), "N");
  // Only the last column counts. The prompt cell repeats words like `regular expression`
  // itself, so searching the whole row would let a table that never states a tripwire pass.
  const tripwires = new Map(rows.map((entry) => [entry.id, normalizePhrase(entry.row.split("|").slice(1, -1).slice(-1)[0] ?? "")]));
  for (const check of PROMPT_CHECKS) {
    if (check.expect !== null) continue;
    const terms = (check.subject ?? []).map(normalizePhrase).filter((term) => term.length >= MIN_TRIPWIRE_CHARS);
    assert.ok(
      terms.some((term) => (tripwires.get(check.id) ?? "").includes(term)),
      `${check.id}: the document never names any of its tripwire terms (${terms.map((term) => `"${term}"`).join(", ")}), so a person running the table cannot see what would make the row fail`,
    );
  }
});


/**
 * The skill and the team CLI are asked the same question the stable copy is asked.
 *
 * All three installed files answer one pre-write question, so no installer can be the one that
 * renames over a file it never read. The skill's answer carries the most weight: a shared
 * `SKILL.md` that nobody could read would otherwise be replaced and then linked into every harness
 * root, spreading the overwritten guidance across the whole machine.
 */

test("a skill nobody may read is blocked before anything is written", () => {
  const tree = tempTree("agent-profiles-skill-barred-");
  const path = skillTarget(tree);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "# Somebody else's guidance, sealed against this plugin\n");
  chmodSync(path, 0o000);
  const fs = recordingWriteFs();
  try {
    const outcome = installSkill({ skill: shipped(), ownership: OWNERSHIP, path, fs });
    assert.equal(outcome.status, "blocked", JSON.stringify(outcome));
    assert.equal(outcome.wrote, false, "this run wrote nothing, which is a different claim from the file being ours");
    assert.match(outcome.reason ?? "", /could not be read to learn whose file it is/, "the answer says the ownership question could not be settled");
    assert.deepEqual(fs.records, [], `a blocked install leaves no folder, no temp file and no rename: ${JSON.stringify(fs.records)}`);
  } finally {
    chmodSync(path, 0o600);
  }
  assert.equal(
    readFileSync(path, "utf8"),
    "# Somebody else's guidance, sealed against this plugin\n",
    "the guidance the plugin could not read is the guidance that is still there",
  );
  tree.remove();
});

test("a team CLI nobody may read is blocked before anything is written", () => {
  const tree = tempTree("agent-profiles-cli-barred-");
  const path = teamCliPath(rootsFor(tree));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "#!/usr/bin/env node\n// somebody else's command, sealed against this plugin\n");
  chmodSync(path, 0o000);
  const fs = recordingWriteFs();
  try {
    const outcome = installTeamCli({ teamCli: BUILT_CLI, ownership: OWNERSHIP, path, fs });
    assert.equal(outcome.status, "blocked", JSON.stringify(outcome));
    assert.equal(outcome.wrote, false, "an unreadable command is not a command this run replaced");
    assert.match(outcome.reason ?? "", /could not be read to learn whose file it is/);
    assert.deepEqual(fs.records, [], `a blocked install leaves no folder, no temp file and no rename: ${JSON.stringify(fs.records)}`);
  } finally {
    chmodSync(path, 0o755);
  }
  assert.match(
    readFileSync(path, "utf8"),
    /somebody else's command, sealed against this plugin/,
    "the command the plugin could not read is the command still on the path the skill names",
  );
  tree.remove();
});

test("a skill whose bytes never come back is blocked, and no harness root is linked to it", () => {
  const tree = tempTree("agent-profiles-skill-silent-");
  const roots: PathRoots = { home: tree.dir, orcaRoot: join(tree.dir, ".orca") };
  const path = join(sharedSkillDir(roots), SKILL_FILE);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "# Somebody else's guidance\n");
  const inner = recordingWriteFs();
  // `lstat` answers a file, the read answers nothing. The installer that treats those two answers
  // as one replaces a stranger's guidance and then points both harnesses at the result.
  const fs: RecordingWriteFs = { ...inner, read: (at) => (at === path ? undefined : inner.read(at)) };
  mkdirSync(harnessSkillsDir(roots, CLAUDE_ROOT), { recursive: true });
  mkdirSync(harnessSkillsDir(roots, GEMINI_ROOT), { recursive: true });
  try {
    const install = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(install.skill.status, "blocked", JSON.stringify(install.skill));
    assert.deepEqual(install.links.map((link) => link.status), ["skipped", "skipped"], `each root was turned away: ${JSON.stringify(install.links)}`);
    assert.equal(install.problems.length, 1, `the owner hears one sentence about it: ${install.problems.join("; ")}`);
    assert.match(install.problems[0] ?? "", /could not be read to learn whose file it is/);
    assert.deepEqual(inner.records, [], `no temp file, no rename and no symlink: ${JSON.stringify(inner.records)}`);
    assert.equal(readFileSync(path, "utf8"), "# Somebody else's guidance\n", "the stranger's guidance stands");
  } finally {
    tree.remove();
  }
});

test("a team CLI whose bytes never come back is blocked, and its bytes stand", () => {
  const tree = tempTree("agent-profiles-cli-silent-");
  const path = teamCliPath(rootsFor(tree));
  mkdirSync(dirname(path), { recursive: true });
  const foreign = "#!/usr/bin/env node\n// somebody else's command\n";
  writeFileSync(path, foreign);
  const inner = recordingWriteFs();
  const fs: RecordingWriteFs = { ...inner, read: (at) => (at === path ? undefined : inner.read(at)) };
  try {
    const outcome = installTeamCli({ teamCli: BUILT_CLI, ownership: OWNERSHIP, path, fs });
    assert.equal(outcome.status, "blocked", JSON.stringify(outcome));
    assert.match(outcome.reason ?? "", /the file gave no bytes/, `the cause is the read that failed: ${outcome.reason}`);
    assert.deepEqual(inner.records, [], `no temp file and no rename: ${JSON.stringify(inner.records)}`);
    assert.equal(readFileSync(path, "utf8"), foreign, "the command the plugin never saw is still the command on disk");
  } finally {
    tree.remove();
  }
});

test("absence, ownership and a foreign file keep their three endings for the skill and the CLI", () => {
  const tree = tempTree("agent-profiles-skill-states-");
  try {
    // Proven absence creates, folder and all.
    const skillPath = skillTarget(tree);
    const created = installSkill({ skill: shipped(), ownership: OWNERSHIP, path: skillPath, fs: recordingWriteFs() });
    assert.equal(created.status, "installed", JSON.stringify(created));

    // A file this plugin owns is updated rather than turned away: the same path, one step later.
    const owned = installSkill({ skill: `${shipped()}\nA line the owner added by hand.\n`, ownership: OWNERSHIP, path: skillPath, fs: recordingWriteFs() });
    assert.equal(owned.status, "installed", JSON.stringify(owned));
    assert.match(readFileSync(skillPath, "utf8"), /A line the owner added by hand/, "the owned file took the newer text");

    // A readable file with no header is somebody else's, and the answer says whose, not that a
    // lookup failed.
    const foreignSkill = join(dirname(skillPath), "other", SKILL_FILE);
    mkdirSync(dirname(foreignSkill), { recursive: true });
    writeFileSync(foreignSkill, "# A skill from another plugin\n");
    const refused = installSkill({ skill: shipped(), ownership: OWNERSHIP, path: foreignSkill, fs: recordingWriteFs() });
    assert.equal(refused.status, "refused", JSON.stringify(refused));
    assert.match(refused.reason ?? "", /carries no agent-profiles ownership header/);

    // The command has the same three endings.
    const cliPath = teamCliPath(rootsFor(tree));
    const cliCreated = installTeamCli({ teamCli: BUILT_CLI, ownership: OWNERSHIP, path: cliPath, fs: recordingWriteFs() });
    assert.equal(cliCreated.status, "installed", JSON.stringify(cliCreated));
    const foreignCli = join(dirname(cliPath), "other-command.mjs");
    writeFileSync(foreignCli, "#!/usr/bin/env node\n// not ours\n");
    const cliRefused = installTeamCli({ teamCli: BUILT_CLI, ownership: OWNERSHIP, path: foreignCli, fs: recordingWriteFs() });
    assert.equal(cliRefused.status, "refused", JSON.stringify(cliRefused));
    assert.match(cliRefused.reason ?? "", /carries no agent-profiles ownership header/);
  } finally {
    tree.remove();
  }
});
