// The team-file checker behind `npm run teams`.
//
// It runs as the command runs it, so what CI sees is what is tested: the two presets, plus
// whatever `*.team.json` sits in the folder it is pointed at. A structure issue is a
// failure; a host rule it cannot answer is a report and not one, which is the only way
// this check can pass on a machine that has nothing installed (amendment 2).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import { checkAll, parseArgs } from "../tools/check-teams.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const tool = fileURLToPath(new URL("../tools/check-teams.ts", import.meta.url));

type Run = { status: number | null; out: string; err: string };

function run(args: string[]): Run {
  const child = spawnSync(process.execPath, [tool, ...args], { cwd: repoRoot, encoding: "utf8" });
  return { status: child.status, out: child.stdout, err: child.stderr };
}

/** The line one subject was reported on. */
function lineFor(out: string, label: string): string {
  const line = out.split("\n").find((each) => each.includes(label));
  assert.ok(line, `no line for ${label} in:\n${out}`);
  return line;
}

test("both presets pass with no host facts, and their blanks are reported as unverified", () => {
  const each = run([]);
  assert.equal(each.status, 0, `${each.out}\n${each.err}`);
  assert.match(each.out, /starter-five \(Starter team\): structure clean/);
  assert.match(each.out, /reference-nine \(Reference team\): structure clean/);
  assert.match(lineFor(each.out, "starter-five"), /6 host rule\(s\) unverified/);
  assert.match(lineFor(each.out, "reference-nine"), /11 host rule\(s\) unverified/);
  assert.match(each.out, /teams: 2 team\(s\) structure-clean/);
  assert.ok(!each.out.includes("FAIL"), `nothing fails over a host it never asked about:\n${each.out}`);
});

test("the unverified entries are listed by path, separately from any failure", () => {
  const each = run([]);
  assert.match(each.out, /^\s+\?\s+members\.0\.agent: could not check on this host: no host facts were supplied/m, "a chosen agent the checker never asked about is named with its reason");
  assert.match(each.out, /^\s+\?\s+lead\.agent: no agent is set/m, "and so is a blank one, in its own words");
  assert.match(each.out, /no host rule failed/, "and the checker says plainly that no host rule failed");
});

test("a broken file in the folder is reported at its dotted path and fails the run", () => {
  const tree = tempTree("agent-profiles-check-teams-");
  try {
    tree.write(
      "good.team.json",
      `${JSON.stringify({
        schemaVersion: 1,
        team: { name: "Good team" },
        lead: { name: "Lead", bot: "lead", agent: "pi" },
        members: [{ name: "Engineer", whenToUse: "Writes the change and reports what it touched.", agent: "pi", writes: true }],
      })}\n`,
    );
    tree.write(
      "bad.team.json",
      `${JSON.stringify({
        schemaVersion: 1,
        team: { name: "Bad team" },
        lead: { name: "Lead", bot: "lead", agent: "pi" },
        members: [
          { name: "Engineer", whenToUse: "Writes the change and reports what it touched.", agent: "pi", writes: true },
          { name: "Ghost", whenToUse: "tbd", agent: "pi", writes: false },
        ],
      })}\n`,
    );
    const each = run(["--local", tree.dir]);
    assert.equal(each.status, 1, each.out);
    assert.match(each.out, /local\/bad\.team\.json: 1 structure issue/);
    assert.match(each.out, /members\.1\.whenToUse: whenToUse is the placeholder/);
    assert.match(each.out, /local\/good\.team\.json: structure clean/);
    assert.match(each.out, /1 of 4 team\(s\) have structure issues/);
  } finally {
    tree.remove();
  }
});

test("a file that is not JSON fails the run instead of stopping the checker", () => {
  const tree = tempTree("agent-profiles-check-teams-");
  try {
    tree.write("broken.team.json", "{ not json\n");
    const each = run(["--local", tree.dir]);
    assert.equal(each.status, 1, each.out);
    const lines = each.out.split("\n");
    const reported = lines.filter((line) => line.includes("broken.team.json"));
    assert.equal(reported.length, 1, `one line says the whole thing:\n${each.out}`);
    assert.match(reported[0] ?? "", /^FAIL local\/broken\.team\.json: .*is not valid JSON$/);
    // The file is not handed to the validator dressed up as a team, so no rule gets to
    // invent a report about an object nobody wrote.
    const at = lines.findIndex((line) => line.includes("broken.team.json"));
    const under = lines[at + 1] ?? "";
    assert.ok(!under.startsWith("     "), `nothing is reported underneath it: ${under}`);
    assert.match(each.out, /starter-five \(Starter team\): structure clean/, "the presets are still checked beside a broken local file");
  } finally {
    tree.remove();
  }
});

test("files without the team suffix are ignored, and a missing folder is not a failure", () => {
  const tree = tempTree("agent-profiles-check-teams-");
  try {
    tree.write("notes.json", '{"not":"a team"}\n');
    const each = run(["--local", tree.dir]);
    assert.equal(each.status, 0, each.out);
    assert.match(each.out, /read 0 team file\(s\)/);

    const missing = run(["--local", `${tree.dir}/does-not-exist`]);
    assert.equal(missing.status, 0, missing.out);
    assert.match(missing.out, /no .*does-not-exist folder, skipped/);
  } finally {
    tree.remove();
  }
});

test("an unknown argument is a usage error, not a silent pass", () => {
  const each = run(["--nonsense"]);
  assert.equal(each.status, 2, each.out + each.err);
  assert.match(each.err, /unknown argument "--nonsense"/);

  const noValue = run(["--local"]);
  assert.equal(noValue.status, 2);
  assert.match(noValue.err, /--local needs a directory/);
});

test("the tool is what `npm run teams` runs", () => {
  const manifest = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { scripts?: Record<string, string> };
  assert.equal(manifest.scripts?.teams, "node tools/check-teams.ts");
});

test("checkAll and parseArgs are importable without printing, for a caller that wants the code", () => {
  assert.equal(parseArgs([]).localDir.includes("local"), true);
  assert.equal(parseArgs(["--local", "/tmp/teams"]).localDir, "/tmp/teams");
  assert.throws(() => parseArgs(["--local"]), /needs a directory/);
  assert.equal(checkAll({ localDir: `${repoRoot}/no-such-folder` }), 0, "the presets alone are enough to pass");
});



