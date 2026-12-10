// Installing the shipped editing skill, and the CLI bundle it travels with.
//
// The skill is guidance an agent session reads, so the two things that matter are that what lands
// on disk says exactly what the plugin shipped, and that a file the plugin did not write is never
// replaced. Both are proven here against a temp tree; the shared skills root is never written,
// and `resolveSkillPath` refuses to name it while the test switch is on.

import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import { DISPATCH_SKILL_NAME, SHIPPED_SKILL_NAMES, SKILL_FILE, SKILL_NAME, TEAM_CLI_FILE, piSkillDir, sharedSkillDir, teamCliPath, type PathRoots } from "../src/shared/paths.ts";
import { resolveSecondSkillPath, resolveSkillPath } from "../src/shared/paths-node.ts";
import {
  bundledSkillBytes,
  bundledTeamCliBytes,
  installSkill,
  installSkillSet,
  installTeamCli,
  readMarkdownOwnership,
  skillBytesWithHeader,
  skillOwnershipHeader,
  type SkillInstall,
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

/** One shipped skill's text, as the repository holds it. */
function shipped(name: string = SKILL_NAME): string {
  return readFileSync(join(repoRoot, "skills", name, SKILL_FILE), "utf8");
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
  test(`a skill the path answers with ${answer} is unverified`, () => {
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

test("a skill set the path will not confirm stays unverified on the next install", () => {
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
    const first = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(first.skill.status, "unverified", JSON.stringify(first.skill));
    assert.equal(first.skill.wrote, true, "the first install renamed the skill into place");
    const again = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(again.skill.status, "unverified", `a skill nobody ever confirmed is not a success the next time it is checked: ${JSON.stringify(again.skill)}`);
    assert.equal(again.skill.wrote, false, "the second install wrote nothing, which is a different fact from the skill being usable");
    assert.ok(asked >= 2, `each install asks the path again rather than trusting the earlier answer: ${asked} no-follow reads`);
  } finally {
    tree.remove();
  }
});

test("a shared skill that is a link to identical bytes is unverified", () => {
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
  const fs = recordingWriteFs();
  try {
    const outcome = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(outcome.skill.status, "unverified", `a shared name that is a link is not a file this run can attest to: ${JSON.stringify(outcome.skill)}`);
    assert.equal(outcome.skill.wrote, false, "this run wrote nothing: the plain read saw matching bytes through the link");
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

test("an unverified shared skill reports one problem naming the file the owner has to look at", () => {
  const tree = tempTree("agent-profiles-set-");
  const roots = rootsFor(tree);
  const shared = join(sharedSkillDir(roots), SKILL_FILE);
  const fs = readBackFs(shared, "no bytes");
  try {
    const install = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(install.skill.status, "unverified", JSON.stringify(install.skill));
    assert.equal(install.problems.length, 1, JSON.stringify(install.problems));
    assert.match(install.problems[0] ?? "", /could not be read back/, "the problem line is the installer's own words about the path");
    assert.ok((install.problems[0] ?? "").includes(shared), `and it names the file the owner has to look at: ${install.problems[0]}`);
  } finally {
    tree.remove();
  }
});

test("a byte-equal shared skill at 0o666 whose bits this run never learned is unverified", () => {
  const tree = tempTree("agent-profiles-set-");
  const roots = rootsFor(tree);
  const shared = join(sharedSkillDir(roots), SKILL_FILE);
  // The plugin's own skill, byte for byte, standing world-readable, and an adapter that answers the
  // entry and the bytes and declines the bits question. The run confirms the bytes and knows nothing
  // about the bits, which is not an attestation this run can give.
  mkdirSync(dirname(shared), { recursive: true });
  writeFileSync(shared, skillBytesWithHeader(shipped(), OWNERSHIP));
  chmodSync(shared, 0o666);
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
    assert.equal(statSync(shared).mode & 0o777, 0o666, "and the shared copy stands at the bits it was left with");
  } finally {
    tree.remove();
  }
});

test("a shared skill that is gone after the rename is unverified too", () => {
  const tree = tempTree("agent-profiles-set-");
  const roots = rootsFor(tree);
  const shared = join(sharedSkillDir(roots), SKILL_FILE);
  // The name is simply not there when the install asks what stands where its bytes were renamed:
  // a read that returns nothing is the weakest possible answer, and it must not be called a success.
  const fs = readBackFs(shared, "nothing stands");
  try {
    const install = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(install.skill.status, "unverified", JSON.stringify(install.skill));
    assert.equal(install.skill.wrote, true, "the install did rename the skill into place before the name went away on it");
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
  // The dispatch skill's second home is a skills folder of the same kind: a test that forgot to
  // inject its roots would otherwise install guidance into the owner's own claude skills folder.
  assert.throws(() => resolveSecondSkillPath({}, DISPATCH_SKILL_NAME), /live host skills folder/);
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
// The command the skill names, and the one location the skill is installed at.
// ---------------------------------------------------------------------------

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

test("the whole install leaves one shared file and nothing in pi's own skills root", () => {
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    const install = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(install.skill.status, "installed", JSON.stringify(install.skill));
    assert.deepEqual(install.problems, [], "nothing was refused");
    assert.ok(existsSync(join(resolveSkillPath(roots))), "the shared file is the source of truth");
    assert.equal(existsSync(piSkillDir(roots)), false, "pi reads the shared root itself, so nothing of ours belongs in its folder");

    const again = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(again.skill.status, "unchanged", "a repeat install writes the guidance once");
  } finally {
    tree.remove();
  }
});

test("installing the editing skill creates nothing under .claude or .gemini", () => {
  // Every reader of the editing skill reads the shared root, so that one folder is its whole install
  // and a machine with claude and antigravity installed gains nothing in either of their folders.
  // The dispatch skill is the one exception, because a lead running on claude never reaches
  // `~/.agents/skills`; its second copy is certified by the tests below.
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  const harnessRoots = [join(roots.home, ".claude", "skills"), join(roots.home, ".gemini", "config", "skills")];
  try {
    // Both are present and hold nothing of ours, which is the state a per-harness link would
    // have improved on. The install has no business in either of them.
    for (const root of harnessRoots) mkdirSync(root, { recursive: true });
    const install = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(install.skill.status, "installed", JSON.stringify(install.skill));
    assert.deepEqual(install.problems, [], "nothing was refused");
    assert.ok(existsSync(resolveSkillPath(roots)), "the shared root holds the one copy");
    for (const root of harnessRoots) {
      assert.deepEqual(readdirSync(root), [], `${root} holds nothing the install made`);
    }
    assert.deepEqual(
      fs.records.filter((record) => record.op === "symlink"),
      [],
      "and no link was made anywhere on the way",
    );
  } finally {
    tree.remove();
  }
});

/**
 * The skills root a lead running on claude reads.
 *
 * claude does not look under `~/.agents/skills`, so the dispatch skill is installed here as well as
 * at the shared root; the editing skill is not. The segments are spelled out here rather than
 * imported so this file states the location the owner decided on, not just whatever the code answers.
 */
function claudeSkillDir(roots: PathRoots, name: string): string {
  return join(roots.home, ".claude", "skills", name);
}

/** The skills root a lead running on claude reads: `<home>/.claude/skills`. */
function claudeSkillsRootOf(roots: PathRoots): string {
  return dirname(claudeSkillDir(roots, DISPATCH_SKILL_NAME));
}

/** The dispatch skill's file under claude's own skills root. */
function claudeSkillFile(roots: PathRoots, name: string): string {
  return join(claudeSkillDir(roots, name), SKILL_FILE);
}

/** The worker's own shape: one install call per shipped name, each keeping its own problems. */
function installEveryShippedSkill(roots: PathRoots, fs: RecordingWriteFs): { byName: Map<string, SkillInstall>; problems: string[] } {
  const byName = new Map<string, SkillInstall>();
  const problems: string[] = [];
  for (const name of SHIPPED_SKILL_NAMES) {
    const install = installSkillSet({ name, skill: shipped(name), ownership: OWNERSHIP, roots, fs });
    byName.set(name, install);
    problems.push(...install.problems);
  }
  return { byName, problems };
}

test("installing the dispatch skill writes a second copy under .claude with the shared copy's bytes", () => {
  // A lead whose agent is claude never reads `~/.agents/skills`, so the guidance it follows has to
  // stand in claude's own skills root as well. Two files with the same bytes, not one file and a
  // link, is what the owner decided on 2026-12-10.
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    const install = installSkillSet({ name: DISPATCH_SKILL_NAME, skill: shipped(DISPATCH_SKILL_NAME), ownership: OWNERSHIP, roots, fs });
    assert.equal(install.skill.status, "installed", JSON.stringify(install.skill));
    assert.deepEqual(install.problems, [], "both copies took their bytes");

    const shared = resolveSkillPath(roots, DISPATCH_SKILL_NAME);
    const second = claudeSkillFile(roots, DISPATCH_SKILL_NAME);
    assert.ok(existsSync(shared), "the shared copy is where it always was");
    assert.ok(existsSync(second), `and the copy a claude session reads stands at ${second}`);
    assert.deepEqual(
      new Uint8Array(readFileSync(second)),
      new Uint8Array(readFileSync(shared)),
      "the two copies hold the same bytes, so neither harness reads guidance the other does not",
    );
    assert.deepEqual(
      new Uint8Array(readFileSync(second)),
      skillBytesWithHeader(shipped(DISPATCH_SKILL_NAME), OWNERSHIP),
      "the second copy is the shipped skill with this plugin's ownership header, exactly as the shared one is",
    );
    assert.equal(lstatSync(shared).isFile(), true, "the shared copy is a real file");
    assert.equal(lstatSync(second).isFile(), true, "and so is the second one: a link is not a second copy");
    assert.deepEqual(
      fs.records.filter((record) => record.op === "symlink"),
      [],
      "and no link was made anywhere on the way",
    );
  } finally {
    tree.remove();
  }
});

test("the dispatch skill's second home holds the dispatch skill and no other shipped skill", () => {
  // The owner's decision replaces the one-location rule for this one skill, so an install that
  // mirrored both shipped names into claude's root would put guidance there that no claude reader
  // was written for, and a later removal would have no clear owner.
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    const { byName, problems } = installEveryShippedSkill(roots, fs);
    assert.deepEqual(problems, [], "a healthy install reports nothing at either home");
    assert.equal(installOf(byName, SKILL_NAME).skill.status, "installed");
    assert.equal(installOf(byName, DISPATCH_SKILL_NAME).skill.status, "installed");

    assert.deepEqual(readdirSync(join(roots.home, ".claude", "skills")), [DISPATCH_SKILL_NAME], JSON.stringify(readdirSync(join(roots.home, ".claude", "skills"))));
    assert.equal(existsSync(join(claudeSkillDir(roots, SKILL_NAME))), false, "the editing skill is installed only under the shared root");
    assert.equal(existsSync(join(roots.home, ".gemini")), false, "antigravity reads none of this plugin's guidance");
    assert.deepEqual(readdirSync(dirname(sharedSkillDir(roots, SKILL_NAME))), [...SHIPPED_SKILL_NAMES].sort(), "the shared root still holds both");
  } finally {
    tree.remove();
  }
});

test("installing the dispatch skill again changes nothing at either copy", () => {
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    const first = installSkillSet({ name: DISPATCH_SKILL_NAME, skill: shipped(DISPATCH_SKILL_NAME), ownership: OWNERSHIP, roots, fs });
    assert.equal(first.skill.status, "installed", JSON.stringify(first.skill));

    const paths = [resolveSkillPath(roots, DISPATCH_SKILL_NAME), claudeSkillFile(roots, DISPATCH_SKILL_NAME)];
    const before = paths.map((path) => ({ text: readFileSync(path, "utf8"), mtime: statSync(path).mtimeMs }));
    fs.records.length = 0;

    const again = installSkillSet({ name: DISPATCH_SKILL_NAME, skill: shipped(DISPATCH_SKILL_NAME), ownership: OWNERSHIP, roots, fs });
    assert.equal(again.skill.status, "unchanged", JSON.stringify(again.skill));
    assert.deepEqual(again.problems, [], "and a run that changed nothing has nothing to report");
    assert.deepEqual(fs.writes(), [], "the second install put no bytes anywhere in the home");
    for (const [index, path] of paths.entries()) {
      const state = before[index];
      assert.ok(state !== undefined);
      assert.equal(readFileSync(path, "utf8"), state.text, `${path} holds the same bytes`);
      assert.equal(statSync(path).mtimeMs, state.mtime, `${path} was not rewritten in place`);
    }
  } finally {
    tree.remove();
  }
});

test("a SKILL.md at the dispatch skill's second home that the plugin did not write is left alone and reported", () => {
  // The second home is a folder the owner shares with every other skill they install for claude, so
  // it answers the same ownership question the shared root does: no header means not ours to replace.
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    const foreign = `---\nname: ${DISPATCH_SKILL_NAME}\ndescription: Someone else's guidance.\n---\n\nDo it my way.\n`;
    tree.write(join(".claude", "skills", DISPATCH_SKILL_NAME, SKILL_FILE), foreign);

    const install = installSkillSet({ name: DISPATCH_SKILL_NAME, skill: shipped(DISPATCH_SKILL_NAME), ownership: OWNERSHIP, roots, fs });
    const second = claudeSkillFile(roots, DISPATCH_SKILL_NAME);
    assert.equal(readFileSync(second, "utf8"), foreign, "the file the plugin cannot prove it owns stands byte for byte as it was found");
    assert.equal(install.skill.status, "installed", `the shared copy is a separate file and takes its bytes: ${JSON.stringify(install.skill)}`);
    assert.deepEqual(
      new Uint8Array(readFileSync(resolveSkillPath(roots, DISPATCH_SKILL_NAME))),
      skillBytesWithHeader(shipped(DISPATCH_SKILL_NAME), OWNERSHIP),
      "the shared copy holds this plugin's guidance",
    );
    assert.equal(install.problems.length, 1, `the refused copy is the one thing to report: ${install.problems.join(" | ")}`);
    assert.ok(
      (install.problems[0] ?? "").includes(second),
      `and the problem names the file the owner has to look at: ${install.problems[0]}`,
    );
  } finally {
    tree.remove();
  }
});

test("a SKILL.md at the dispatch skill's second home written by a newer version of this plugin is left alone", () => {
  // The second home answers the same three ownership questions the shared root asks, because the
  // owner shares it with every other skill they install for claude. A file a later install wrote is
  // one this run may read but must not downgrade.
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    const newer: Ownership = { ...OWNERSHIP, version: "9.9.9" };
    tree.write(join(".claude", "skills", DISPATCH_SKILL_NAME, SKILL_FILE), skillBytesWithHeader(shipped(DISPATCH_SKILL_NAME), newer));
    const second = claudeSkillFile(roots, DISPATCH_SKILL_NAME);

    const install = installSkillSet({ name: DISPATCH_SKILL_NAME, skill: shipped(DISPATCH_SKILL_NAME), ownership: OWNERSHIP, roots, fs });

    assert.equal(readMarkdownOwnership(readFileSync(second))?.version, "9.9.9", "the newer file stands, not downgraded to this run's version");
    assert.equal(install.skill.status, "installed", `the shared copy is a separate file and takes this run's bytes: ${JSON.stringify(install.skill)}`);
    assert.equal(install.problems.length, 1, `the refused copy is the one thing to report: ${install.problems.join(" | ")}`);
    assert.ok(
      (install.problems[0] ?? "").includes(second),
      `and the problem names the file the owner has to look at: ${install.problems[0]}`,
    );
  } finally {
    tree.remove();
  }
});

test("a link at the dispatch skill's second home that points elsewhere is never written through, and is reported", () => {
  // A link the owner made is their entry, and writing through it would scribble on a file this
  // install was never told about. The entry stays a link; the refusal is what the owner hears.
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    const foreign = "# Someone else's dispatch guidance\n\nWritten for a different skill.\n";
    const held = tree.write(join("owner-notes", SKILL_FILE), foreign);
    const second = claudeSkillFile(roots, DISPATCH_SKILL_NAME);
    mkdirSync(dirname(second), { recursive: true });
    symlinkSync(held, second);

    const install = installSkillSet({ name: DISPATCH_SKILL_NAME, skill: shipped(DISPATCH_SKILL_NAME), ownership: OWNERSHIP, roots, fs });
    assert.equal(readFileSync(held, "utf8"), foreign, "the file at the end of the owner's link keeps its bytes");
    assert.equal(lstatSync(second).isSymbolicLink(), true, "and the link itself is left exactly as the owner made it");
    assert.deepEqual(
      new Uint8Array(readFileSync(resolveSkillPath(roots, DISPATCH_SKILL_NAME))),
      skillBytesWithHeader(shipped(DISPATCH_SKILL_NAME), OWNERSHIP),
      "the shared copy still installs, because the two files are separate questions",
    );
    assert.ok(
      install.problems.some((problem) => problem.includes(second)),
      `a copy this plugin cannot attest to is reported, naming the path: ${install.problems.join(" | ")}`,
    );
    assert.deepEqual(
      fs.writes().filter((record) => record.path === held),
      [],
      "not one byte was written through the link",
    );
  } finally {
    tree.remove();
  }
});

test("a link at the dispatch skill's second home that points at the shared copy is left alone and is not reported", () => {
  // An owner who linked claude's entry at the shared file already gets the right bytes in both
  // harnesses. That is the outcome the install wanted, so it is left as the owner made it and said
  // nothing about; only a link reaching past the shared copy to someone else's file is a problem.
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    const first = installSkillSet({ name: DISPATCH_SKILL_NAME, skill: shipped(DISPATCH_SKILL_NAME), ownership: OWNERSHIP, roots, fs });
    assert.equal(first.skill.status, "installed", JSON.stringify(first.skill));

    const shared = resolveSkillPath(roots, DISPATCH_SKILL_NAME);
    const second = claudeSkillFile(roots, DISPATCH_SKILL_NAME);
    unlinkSync(second);
    symlinkSync(shared, second);
    fs.records.length = 0;

    const again = installSkillSet({ name: DISPATCH_SKILL_NAME, skill: shipped(DISPATCH_SKILL_NAME), ownership: OWNERSHIP, roots, fs });
    assert.deepEqual(again.problems, [], `the owner's own link to the shared copy is not a problem to report: ${again.problems.join(" | ")}`);
    assert.equal(lstatSync(second).isSymbolicLink(), true, "the link still stands: nothing replaced it and nothing was written through it");
    assert.equal(realpathSync(second), realpathSync(shared), "and it still points at the shared copy");
    assert.equal(lstatSync(shared).isFile(), true, "the shared copy is still the regular file the link ends at");
    assert.deepEqual(fs.writes(), [], "the run that changed nothing wrote no bytes anywhere in the home");
  } finally {
    tree.remove();
  }
});

test("a folder link at the dispatch skill's second home is never written through, and is reported", () => {
  // The owner's own machine already carries `<home>/.claude/skills/agent-profiles-team` as a link at
  // a folder, so a linked folder above the guidance file is a state this install has to answer, not
  // one it can walk past. `SKILL.md` written inside that folder is written through the owner's link.
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    const foreign = "# Someone else's dispatch guidance\n\nWritten for a different skill.\n";
    const held = tree.write(join("owner-notes", DISPATCH_SKILL_NAME, SKILL_FILE), foreign);
    const folder = claudeSkillDir(roots, DISPATCH_SKILL_NAME);
    mkdirSync(join(roots.home, ".claude", "skills"), { recursive: true });
    symlinkSync(dirname(held), folder);

    const install = installSkillSet({ name: DISPATCH_SKILL_NAME, skill: shipped(DISPATCH_SKILL_NAME), ownership: OWNERSHIP, roots, fs });

    assert.equal(readFileSync(held, "utf8"), foreign, "the folder the owner linked holds the file it was found with");
    assert.equal(lstatSync(folder).isSymbolicLink(), true, "and the folder stays the link the owner made");
    assert.deepEqual(
      new Uint8Array(readFileSync(resolveSkillPath(roots, DISPATCH_SKILL_NAME))),
      skillBytesWithHeader(shipped(DISPATCH_SKILL_NAME), OWNERSHIP),
      "the shared copy still installs, because the two files are separate questions",
    );
    assert.equal(install.secondHome?.status, "refused", JSON.stringify(install.secondHome));
    assert.ok(
      install.problems.some((problem) => problem.includes(folder)),
      `a second home this plugin cannot write to is reported, naming the path: ${install.problems.join(" | ")}`,
    );
    assert.deepEqual(
      fs.writes().filter((record) => record.path.startsWith(claudeSkillsRootOf(roots))),
      [],
      "no byte and no entry was created under the claude skills root, which is where the owner's link leads",
    );
  } finally {
    tree.remove();
  }
});

test("a folder link at the dispatch skill's second home that leads to the shared copy is left alone and is not reported", () => {
  // An owner who pointed claude's folder at the shared one already has this plugin's guidance where
  // both harnesses read it. That is the outcome the install wanted, so the link stands and the run
  // says nothing; a later install refreshes the one file both names reach.
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    const first = installSkillSet({ name: DISPATCH_SKILL_NAME, skill: shipped(DISPATCH_SKILL_NAME), ownership: OWNERSHIP, roots, fs });
    assert.equal(first.skill.status, "installed", JSON.stringify(first.skill));

    const folder = claudeSkillDir(roots, DISPATCH_SKILL_NAME);
    rmSync(folder, { recursive: true, force: true });
    symlinkSync(sharedSkillDir(roots, DISPATCH_SKILL_NAME), folder);
    fs.records.length = 0;

    const again = installSkillSet({ name: DISPATCH_SKILL_NAME, skill: shipped(DISPATCH_SKILL_NAME), ownership: OWNERSHIP, roots, fs });

    assert.deepEqual(again.problems, [], `the owner's own link at the shared copy is not a problem to report: ${again.problems.join(" | ")}`);
    assert.equal(again.secondHome?.status, "unchanged", JSON.stringify(again.secondHome));
    assert.equal(lstatSync(folder).isSymbolicLink(), true, "the folder is still the link the owner made");
    assert.equal(
      realpathSync(join(folder, SKILL_FILE)),
      realpathSync(resolveSkillPath(roots, DISPATCH_SKILL_NAME)),
      "and it leads at the shared copy",
    );
    assert.deepEqual(fs.writes(), [], "the run that changed nothing wrote no bytes anywhere in the home");
  } finally {
    tree.remove();
  }
});

test("a claude skills root the owner linked elsewhere is followed, and the dispatch skill's second copy lands inside it", () => {
  // `<home>/.claude` and `<home>/.claude/skills` are the owner's folders and their links are the
  // owner's doing, so the install follows them and writes where they lead rather than refusing.
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    const outside = join(tree.dir, "vault", "claude-skills");
    mkdirSync(outside, { recursive: true });
    mkdirSync(join(roots.home, ".claude"), { recursive: true });
    symlinkSync(outside, join(roots.home, ".claude", "skills"));

    const install = installSkillSet({ name: DISPATCH_SKILL_NAME, skill: shipped(DISPATCH_SKILL_NAME), ownership: OWNERSHIP, roots, fs });

    assert.equal(install.skill.status, "installed", JSON.stringify(install.skill));
    assert.deepEqual(install.problems, [], "following the owner's own link is not a refusal");
    assert.equal(install.secondHome?.status, "installed", JSON.stringify(install.secondHome));

    const landed = join(outside, DISPATCH_SKILL_NAME, SKILL_FILE);
    assert.ok(existsSync(landed), `the copy a claude session reads stands inside the folder the owner linked to: ${landed}`);
    assert.equal(lstatSync(landed).isFile(), true, "and it is a real file there, not a link the install made");
    assert.deepEqual(
      new Uint8Array(readFileSync(landed)),
      new Uint8Array(readFileSync(resolveSkillPath(roots, DISPATCH_SKILL_NAME))),
      "the two copies hold the same bytes",
    );
    assert.deepEqual(
      fs.records.filter((record) => record.op === "symlink"),
      [],
      "and no link was made anywhere on the way",
    );
  } finally {
    tree.remove();
  }
});

test("a claude skills root the owner linked at the shared skills root holds one file, and nothing is written or reported there", () => {
  // When the owner's links make the second home the shared copy itself, the install has already
  // written the file it came to write. It writes nothing a second time and reports nothing: there is
  // no second file to attest, and no entry of the owner's to name.
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    mkdirSync(join(roots.home, ".claude"), { recursive: true });
    symlinkSync(join(roots.home, ".agents", "skills"), join(roots.home, ".claude", "skills"));

    const install = installSkillSet({ name: DISPATCH_SKILL_NAME, skill: shipped(DISPATCH_SKILL_NAME), ownership: OWNERSHIP, roots, fs });

    assert.equal(install.skill.status, "installed", JSON.stringify(install.skill));
    assert.deepEqual(install.problems, [], "the second home is the shared copy under another name, so there is nothing to report");
    assert.equal(install.secondHome?.status, "unchanged", JSON.stringify(install.secondHome));

    const shared = resolveSkillPath(roots, DISPATCH_SKILL_NAME);
    assert.equal(lstatSync(shared).isFile(), true, "one regular file stands under both names");
    assert.equal(realpathSync(claudeSkillFile(roots, DISPATCH_SKILL_NAME)), realpathSync(shared), "the two names reach the one file");
    assert.deepEqual(
      fs.writes().filter((record) => !record.path.startsWith(join(roots.home, ".agents"))),
      [],
      "and the install reached it through the shared path alone, never a second time through the link",
    );
  } finally {
    tree.remove();
  }
});

test("a folder link at the dispatch skill's second home is refused even when the file at its end is this plugin's own", () => {
  // An owner who keeps a skill in a folder of their own and points claude's entry at it has a file
  // at the end of that link which can carry this plugin's header from an earlier install. That is
  // the file the ownership judgement alone would let this run replace, because an older version of
  // ours is a file this plugin may overwrite. The link above it is what stops the write.
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  const older: Ownership = { ...OWNERSHIP, version: "0.0.1" };
  try {
    const held = tree.write(
      join("skill-checkout", DISPATCH_SKILL_NAME, SKILL_FILE),
      skillBytesWithHeader(shipped(DISPATCH_SKILL_NAME), older),
    );
    const folder = claudeSkillDir(roots, DISPATCH_SKILL_NAME);
    mkdirSync(join(roots.home, ".claude", "skills"), { recursive: true });
    symlinkSync(dirname(held), folder);

    const install = installSkillSet({ name: DISPATCH_SKILL_NAME, skill: shipped(DISPATCH_SKILL_NAME), ownership: OWNERSHIP, roots, fs });

    assert.deepEqual(
      new Uint8Array(readFileSync(held)),
      skillBytesWithHeader(shipped(DISPATCH_SKILL_NAME), older),
      "the file at the end of the owner's link keeps the bytes it was found with, older header included",
    );
    assert.deepEqual(
      readdirSync(join(tree.dir, "skill-checkout", DISPATCH_SKILL_NAME)),
      [SKILL_FILE],
      "and the folder the link leads at gained no entry, not even a temp file beside the skill",
    );
    assert.equal(lstatSync(folder).isSymbolicLink(), true, "the folder stays the link the owner made");
    assert.equal(install.secondHome?.status, "refused", JSON.stringify(install.secondHome));
    assert.notEqual(install.secondHome?.wrote, true, "a copy refused at the link wrote nothing of its own");
    assert.ok(
      install.problems.some((problem) => problem.includes(folder)),
      `a second home behind a link this plugin did not make is reported, naming the link: ${install.problems.join(" | ")}`,
    );
    assert.deepEqual(
      new Uint8Array(readFileSync(resolveSkillPath(roots, DISPATCH_SKILL_NAME))),
      skillBytesWithHeader(shipped(DISPATCH_SKILL_NAME), OWNERSHIP),
      "the shared copy still installs, because the two files are separate questions",
    );
    assert.deepEqual(
      fs.writes().filter((record) => !record.path.startsWith(join(roots.home, ".agents"))),
      [],
      "no byte and no entry was created outside the shared root, neither under the claude skills root nor inside the owner's folder",
    );
  } finally {
    tree.remove();
  }
});

/**
 * A `.claude` area that cannot hold a folder, and how to put a fake home in that state.
 *
 * The writer makes the folder above the dispatch skill's second file only when it has bytes to put
 * in it, and the folders above that file are the owner's. Each row is a state where one of them
 * cannot take the folder at all, which the filesystem answers by throwing.
 */
const CLAUDE_FOLDER_STATES: { name: string; prepare: (roots: PathRoots) => void }[] = [
  {
    name: "a file stands where `.claude` belongs",
    prepare: (roots) => {
      writeFileSync(join(roots.home, ".claude"), "not a folder\n");
    },
  },
  {
    name: "a file stands where `.claude/skills` belongs",
    prepare: (roots) => {
      mkdirSync(join(roots.home, ".claude"), { recursive: true });
      writeFileSync(join(roots.home, ".claude", "skills"), "not a folder\n");
    },
  },
  {
    name: "a file stands where the dispatch skill's folder belongs",
    prepare: (roots) => {
      mkdirSync(join(roots.home, ".claude", "skills"), { recursive: true });
      writeFileSync(join(roots.home, ".claude", "skills", DISPATCH_SKILL_NAME), "not a folder\n");
    },
  },
  {
    name: "`.claude/skills` refuses a new entry",
    prepare: (roots) => {
      mkdirSync(join(roots.home, ".claude", "skills"), { recursive: true });
      chmodSync(join(roots.home, ".claude", "skills"), 0o500);
    },
  },
  {
    name: "`.claude/skills` is a link with nothing at the end of it",
    prepare: (roots) => {
      mkdirSync(join(roots.home, ".claude"), { recursive: true });
      symlinkSync(join(roots.home, "gone"), join(roots.home, ".claude", "skills"));
    },
  },
];

for (const state of CLAUDE_FOLDER_STATES) {
  test(`the dispatch skill's second copy is a refusal when ${state.name}`, () => {
    // The folder the second copy needs is the owner's to hold and the filesystem's to make, and a
    // refusal to make it is an answer about this one file. The shared copy was already written and
    // answered for, and a throw would throw that answer away with it.
    const tree = tempTree("agent-profiles-set-");
    const fs = recordingWriteFs();
    const roots = rootsFor(tree);
    state.prepare(roots);
    try {
      const install = installSkillSet({ name: DISPATCH_SKILL_NAME, skill: shipped(DISPATCH_SKILL_NAME), ownership: OWNERSHIP, roots, fs });

      assert.equal(install.skill.status, "installed", `the shared copy is a separate question, and it took its bytes: ${JSON.stringify(install.skill)}`);
      assert.deepEqual(
        new Uint8Array(readFileSync(resolveSkillPath(roots, DISPATCH_SKILL_NAME))),
        skillBytesWithHeader(shipped(DISPATCH_SKILL_NAME), OWNERSHIP),
        "the file the shared install wrote stands on the disk, reported or not",
      );
      assert.equal(install.secondHome?.status, "refused", JSON.stringify(install.secondHome));
      assert.notEqual(install.secondHome?.wrote, true, "a second copy the folder would not hold claims no bytes of its own");
      assert.ok(
        (install.secondHome?.reason ?? "").includes(claudeSkillDir(roots, DISPATCH_SKILL_NAME)),
        `the refusal names the folder that would not hold the copy: ${install.secondHome?.reason ?? ""}`,
      );
      assert.match(
        install.secondHome?.reason ?? "",
        /E(NOTDIR|EXIST|ACCES|NOENT)/,
        `and carries the filesystem's own words about it: ${install.secondHome?.reason ?? ""}`,
      );
      assert.equal(install.problems.length, 1, `one problem naming the one copy that was refused: ${install.problems.join(" | ")}`);
      assert.ok(
        install.problems[0]?.includes(claudeSkillFile(roots, DISPATCH_SKILL_NAME)) === true,
        `the problem names the file the owner has to look at: ${install.problems[0] ?? ""}`,
      );
      assert.equal(existsSync(claudeSkillFile(roots, DISPATCH_SKILL_NAME)), false, "nothing stands where the second copy would have gone");
      assert.deepEqual(
        fs.writes().filter((record) => !record.path.startsWith(join(roots.home, ".agents"))),
        [],
        "no byte and no entry was created outside the shared root",
      );
    } finally {
      tree.remove();
    }
  });
}

test("a second home that cannot hold the dispatch skill stops neither the other skill nor the team CLI", () => {
  // The three files of one install are three questions, and the answer to this one is a refusal of
  // the second copy alone: the shared copies and the command the guidance names are all still there.
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  mkdirSync(join(roots.home, ".claude"), { recursive: true });
  writeFileSync(join(roots.home, ".claude", "skills"), "not a folder\n");
  try {
    const { byName, problems } = installEveryShippedSkill(roots, fs);
    const cli = installTeamCli({ teamCli: BUILT_CLI, ownership: OWNERSHIP, roots, fs });

    assert.equal(installOf(byName, DISPATCH_SKILL_NAME).skill.status, "installed", "the dispatch skill's shared copy is installed");
    assert.equal(installOf(byName, DISPATCH_SKILL_NAME).secondHome?.status, "refused", "and only its second copy is refused");
    assert.equal(installOf(byName, SKILL_NAME).skill.status, "installed", "the editing skill installs at the shared root");
    assert.equal(installOf(byName, SKILL_NAME).secondHome, undefined, "and the editing skill has no second home to be refused");
    assert.equal(existsSync(join(sharedSkillDir(roots, SKILL_NAME), SKILL_FILE)), true, "the editing skill's file is on the disk");
    assert.equal(cli.status, "installed", JSON.stringify(cli));
    assert.equal(existsSync(teamCliPath(roots)), true, "the command the guidance tells an agent to run is there");
    assert.deepEqual(
      problems,
      [`${claudeSkillFile(roots, DISPATCH_SKILL_NAME)}: ${installOf(byName, DISPATCH_SKILL_NAME).secondHome?.reason ?? ""}`],
      "the install reports the second copy alone, at its own path",
    );
  } finally {
    tree.remove();
  }
});

test("a same-named skill in pi's own root stops the install before anything is written", () => {
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    // pi discovers its own skills folder first and keeps the first registration of a name, so
    // this copy would win with nothing but a startup warning. Installing anyway would leave a
    // file that looks shipped and is never read.
    const shadow = join(piSkillDir(roots), SKILL_FILE);
    mkdirSync(piSkillDir(roots), { recursive: true });
    writeFileSync(shadow, "---\nname: agent-profiles-team\ndescription: A copy pi reads first.\n---\n\nSomeone else's guidance.\n");

    const install = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(install.skill.status, "refused", JSON.stringify(install.skill));
    assert.match(install.problems[0] ?? "", /pi reads its own skills folder before the shared one/, "the refusal explains the precedence it refused on");
    assert.equal(existsSync(resolveSkillPath(roots)), false, "and nothing was written to the shared root either");
    assert.deepEqual(fs.writes(), [], "not one write was performed");
    assert.equal(readFileSync(shadow, "utf8"), "---\nname: agent-profiles-team\ndescription: A copy pi reads first.\n---\n\nSomeone else's guidance.\n", "the copy that shadowed us is untouched");
  } finally {
    tree.remove();
  }
});

/** One shipped name's install, from the loop that ran the worker's own calls. */
function installOf(byName: ReadonlyMap<string, SkillInstall>, name: string): SkillInstall {
  const install = byName.get(name);
  assert.ok(install !== undefined, `${name} is a shipped name, so the loop installed it`);
  return install;
}

test("a same-named dispatch skill in pi's own root refuses that skill alone, and the team skill still installs", () => {
  const tree = tempTree("agent-profiles-set-");
  const fs = recordingWriteFs();
  const roots = rootsFor(tree);
  try {
    // The guard is asked per name, so one shadowed name cannot speak for the other: pi keeps the
    // first registration of a name, and this folder is named for the dispatch skill alone, so the
    // team skill has nothing above it in pi's own root and stays installable.
    const shadowDir = piSkillDir(roots, DISPATCH_SKILL_NAME);
    const shadow = join(shadowDir, SKILL_FILE);
    mkdirSync(shadowDir, { recursive: true });
    writeFileSync(shadow, "---\nname: agent-profiles-dispatch\ndescription: A copy pi reads first.\n---\n\nSomeone else's guidance.\n");

    // The worker's own shape: one call per shipped name, each call keeping its own problems.
    const byName = new Map<string, SkillInstall>();
    const problems: string[] = [];
    for (const name of SHIPPED_SKILL_NAMES) {
      const install = installSkillSet({ name, skill: shipped(name), ownership: OWNERSHIP, roots, fs });
      byName.set(name, install);
      problems.push(...install.problems);
    }
    const team = installOf(byName, SKILL_NAME);
    const dispatch = installOf(byName, DISPATCH_SKILL_NAME);

    assert.equal(dispatch.skill.status, "refused", JSON.stringify(dispatch.skill));
    assert.equal(team.skill.status, "installed", `the refusal above the other skill is no business of its own: ${JSON.stringify(team.skill)}`);
    assert.equal(problems.length, 1, `only the shadowed name has anything to report: ${problems.join(" | ")}`);
    assert.match(problems[0] ?? "", /pi reads its own skills folder before the shared one/, "the refusal explains the precedence it refused on");
    assert.ok((problems[0] ?? "").includes(shadowDir), `and it names the folder the owner has to move or rename: ${problems[0]}`);

    assert.equal(existsSync(resolveSkillPath(roots, DISPATCH_SKILL_NAME)), false, "the refused name leaves nothing at the shared root");
    assert.deepEqual(readdirSync(dirname(sharedSkillDir(roots, SKILL_NAME))), [SKILL_NAME], "the shared root holds the one skill that could be installed");
    assert.deepEqual(
      fs.writes().filter((record) => record.path.includes(DISPATCH_SKILL_NAME)),
      [],
      "and not one write named the refused skill",
    );
    assert.equal(readFileSync(shadow, "utf8"), "---\nname: agent-profiles-dispatch\ndescription: A copy pi reads first.\n---\n\nSomeone else's guidance.\n", "the copy that shadowed the dispatch skill is untouched");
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


/**
 * The skill and the team CLI are asked the same question the stable copy is asked.
 *
 * All three installed files answer one pre-write question, so no installer can be the one that
 * renames over a file it never read. The skill's answer carries the most weight: a shared
 * `SKILL.md` that nobody could read would otherwise be replaced with guidance no session can
 * attribute to anyone, at the one path every reader of the skill goes to.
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

test("a skill whose bytes never come back is blocked", () => {
  const tree = tempTree("agent-profiles-skill-silent-");
  const roots: PathRoots = { home: tree.dir, orcaRoot: join(tree.dir, ".orca") };
  const path = join(sharedSkillDir(roots), SKILL_FILE);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "# Somebody else's guidance\n");
  const inner = recordingWriteFs();
  // `lstat` answers a file, the read answers nothing. The installer that treats those two answers
  // as one replaces a stranger's guidance and reports it as the plugin's own.
  const fs: RecordingWriteFs = { ...inner, read: (at) => (at === path ? undefined : inner.read(at)) };
  try {
    const install = installSkillSet({ skill: shipped(), ownership: OWNERSHIP, roots, fs });
    assert.equal(install.skill.status, "blocked", JSON.stringify(install.skill));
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
