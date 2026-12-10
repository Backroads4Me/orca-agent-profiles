// What the plugin says about a file a person named, when it is not a team file they can use.
//
// A path typed into the Team file box, or handed to the team CLI with `--file`, is a question about
// one thing. The filesystem can answer four different things - there is nothing there, there is
// something and you may not read it, it is a directory, it is not a file at all - and for a while
// every one of them came back as `there is no readable file at <path>`, which is a verdict about a
// search that did not run. The rows below are the four answers, one per value of `READ_CAUSES`, and
// each row pins three things: the sentence the worker gives, that no other sentence appears, and
// what the path went on to be listed as.
//
// The listing rows enumerate `AIMED_PATH_REFUSALS` rather than a hand-picked few, because the union
// is the whole set of reasons the worker is allowed to give, and a value with no row is a value
// nobody has read the card for.
//
// The write rows cover two rules that refuse different things. The naming rule is about the
// name: a file whose name is not a team file's name is read freely - refusing to look would
// hide it from the person who typed it - and is never written, with the rule named in the
// refusal and the bytes shown not to have moved. The save gate is about the team a save would
// leave behind: a change it permits is written to a correctly named file, and a change that
// would leave the lead with no one to send work to is refused in the gate's own words.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { tempTree, type TempTree } from "../dev/fixtures.ts";
import {
  AIMED_PATH_REFUSALS,
  READ_CAUSES,
  isAimedPathRefusal,
  isTeamFileName,
  listTeamFiles,
  nodeReadFs,
  notATeamFileName,
  type ReadFs,
} from "../src/shared/team-target.ts";
import { FILE_LEFT_AS_IT_IS, STATUS_REQUEST, type SetMemberResult, type WorkerStatus } from "../src/shared/protocol.ts";
import { readFailureLines, saveDocument, teamAnswer, teamList, type WorkerDeps } from "../src/worker/main.ts";
import { realReadFs, recordingWriteFs, validTeam, validTeamText, type RecordingWriteFs } from "./team-fixtures.ts";
import { fileHash } from "../src/worker/save-team.ts";
import { EXIT_OK, EXIT_REFUSED, main, type CliDeps } from "../src/cli/team-cli.ts";
import { codePresetProvider } from "../src/shared/preset-provider.ts";

/**
 * The disk, with the answer `read` could not give. The shared test fs is a faithful reader and no
 * more, so it is asked the second question the way the worker's own fs is: without it every failed
 * read falls back to what a listing and an existence check can say, which cannot tell a barred
 * directory from a barred file.
 */
const diskFs: ReadFs = { ...realReadFs, cause: (path) => nodeReadFs.cause?.(path) };
import { askWorker } from "./worker-host.ts";
import { teamStatus } from "../src/editor/team-status.ts";

/** A tree with one of each thing a person can point the box at. */
type AimTree = {
  tree: TempTree;
  deps: (overrides?: Partial<WorkerDeps>) => WorkerDeps;
  /** The path a person would type, for each thing the filesystem can say about a path. */
  paths: Record<"sealed" | "nolook" | "absent" | "notAFile" | "wrongName" | "good" | "broken", string>;
};

async function aimTree(): Promise<AimTree> {
  const tree = tempTree("agent-profiles-aim-");
  // A file that exists and may not be opened.
  const sealed = tree.write("sealed/hidden.team.json", validTeamText(), 0o000);
  // A directory nobody may look inside, holding a file that would otherwise be listed.
  const nolook = join(tree.dir, "nolook");
  mkdirSync(nolook);
  writeFileSync(join(nolook, "inside.team.json"), validTeamText());
  chmodSync(nolook, 0o000);
  // A name that was never created.
  const absent = join(tree.dir, "nowhere.team.json");
  // Something on the disk that is neither a file nor a directory. A socket is the one the read
  // refuses rather than answers, so it cannot stall the suite the way a fifo would.
  const notAFile = join(tree.dir, "socket.team.json");
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(notAFile, () => resolve());
  });
  // Left bound and off the event loop: closing the server unlinks the socket, and what is being
  // asked about is the thing that is sitting in the directory.
  server.unref();
  // Bytes that are not a team, under the name a team file wears.
  const broken = tree.write("broken.team.json", "{ not a team yet");
  // A real team, under a name no team tool will open.
  const wrongName = tree.write("plain.json", validTeamText());
  // The same team under the name it should have had.
  const good = tree.write("good.team.json", validTeamText());
  // A directory wearing a team file's name, which the listing must not offer.
  mkdirSync(join(tree.dir, "folder.team.json"));

  return {
    tree,
    deps: (overrides = {}) => ({
      env: {},
      cwd: tree.dir,
      selfDir: join(tree.dir, "plugin-self"),
      roots: { home: tree.dir, orcaRoot: join(tree.dir, ".orca") },
      readFs: diskFs,
      writeFs: recordingWriteFs(),
      serverBytes: () => new TextEncoder().encode("the server bytes\n"),
      skillBytes: () => new TextEncoder().encode("the skill text\n"),
      teamCliBytes: () => new TextEncoder().encode("#!/usr/bin/env node\n"),
      probe: async () => ({ ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" }),
      hostFacts: () => ({ home: tree.dir, hostName: "testbox", userName: "tester", unavailable: [] }),
      ...overrides,
    }),
    paths: { sealed, nolook, absent, notAFile, wrongName, good, broken },
  };
}

/** What the worker may never say about a path somebody named. */
const SEARCH_ABSENCE = [
  "no team file was found",
  "no team file could be resolved",
  "no *.team.json",
  "the plugin's own resolution",
];

function assertNoSearchVerdict(text: string, what: string): void {
  for (const phrase of SEARCH_ABSENCE) {
    assert.ok(
      !text.toLowerCase().includes(phrase),
      `${what} says "${phrase}", which is a verdict about a search that did not run: ${text}`,
    );
  }
}

/** The four things a filesystem can say about a path, in the order the union lists them. */
function causeRows(paths: AimTree["paths"]) {
  return [
    { path: paths.absent, cause: "no file at this path", says: "there is no readable file at" },
    { path: paths.sealed, cause: "not readable", says: "could not be read" },
    { path: paths.nolook, cause: "a directory", says: "is a directory, not a file" },
    { path: paths.notAFile, cause: "not a file", says: "is not a file" },
  ] as const;
}

test("the filesystem's four answers are four answers, and the worker keeps them apart", async () => {
  const { deps, paths } = await aimTree();
  const rows = causeRows(paths);

  // Every value the union can hold is exercised by a row, so a fifth answer cannot arrive with no
  // sentence and no test of its own.
  assert.deepEqual([...READ_CAUSES].sort(), rows.map((row) => row.cause).sort());

  const sentences = new Set<string>();
  for (const row of rows) {
    assert.equal(nodeReadFs.cause?.(row.path), row.cause, `${row.path} is not what stat and the read said`);
    const answer = teamAnswer(deps(), row.path);
    assert.equal(answer.state, "unreadable", `${row.path} answered ${answer.state}, not unreadable`);
    if (answer.state !== "unreadable") continue;
    assert.equal(answer.cause, row.cause, `${row.path} carried the wrong cause onto the answer`);
    assert.match(answer.failure, new RegExp(row.says), `${row.path} did not say "${row.says}"`);
    assert.ok(answer.failure.includes(row.path), `${row.path} is not named in its own failure: ${answer.failure}`);
    // The path is named once. A sentence that names it twice reads as two different files.
    assert.equal(answer.failure.split(row.path).length - 1, 1, `the path is doubled in ${answer.failure}`);
    assertNoSearchVerdict(answer.failure, row.cause);
    sentences.add(answer.failure);
  }
  assert.equal(sentences.size, rows.length, "four different facts have to be four different sentences");
});

test("a problem line names its path once, whatever shape the sentence is in", async () => {
  const { deps, paths } = await aimTree();
  for (const path of [paths.sealed, paths.nolook, paths.absent, paths.notAFile, paths.broken]) {
    const status = await askWorker<WorkerStatus>(deps(), STATUS_REQUEST, { target: { path } });
    assert.ok(status.problems.length > 0, `${path} was answered with no line at all`);
    for (const line of status.problems) {
      assert.equal(line.split(path).length - 1, 1, `the path is doubled in the line "${line}"`);
    }
  }
});

test("a failed read claims only what the filesystem answered", async () => {
  const { tree, deps } = await aimTree();
  const path = tree.write("quiet.team.json", validTeamText());
  const absence = /no readable file|is not there|does not exist|no such file/i;

  const rows: { fs: ReadFs; says: RegExp; maySayAbsence: boolean; what: string }[] = [
    // The listing opens the path: it is a directory, and that is the whole claim.
    { fs: { read: () => undefined, exists: () => true, list: () => [] }, says: /is a directory, not a file/, maySayAbsence: false, what: "a path the fs can list" },
    // Nothing opens it and the fs says it is there: unreadable, and not absent.
    { fs: { read: () => undefined, exists: () => true, list: () => undefined }, says: /is there and could not be read/, maySayAbsence: false, what: "a path the fs says is there" },
    // The fs says there is nothing there, which is the one case absence may be said.
    { fs: { read: () => undefined, exists: () => false, list: () => undefined }, says: /there is no readable file at/, maySayAbsence: true, what: "a path the fs says is not there" },
  ];

  for (const row of rows) {
    const status = await askWorker<WorkerStatus>(deps({ readFs: row.fs }), STATUS_REQUEST, { target: { path } });
    assert.equal(status.team.state, "unreadable", `${row.what} was not answered as an unreadable path`);
    assert.equal(status.problems.length, 1, `${row.what} contributed ${String(status.problems.length)} lines: ${status.problems.join(" | ")}`);
    const line = status.problems[0] ?? "";
    assert.match(line, row.says, `${row.what} said something else: ${line}`);
    assert.equal(line.split(path).length - 1, 1, `the path is doubled in "${line}"`);
    if (!row.maySayAbsence) {
      assert.ok(!absence.test(line), `${row.what} was called absent on evidence that did not say so: ${line}`);
    }
    assert.doesNotMatch(status.bar.text, /no problems/i, `${row.what} let the bar call an unread file clean`);
  }

  // The guard behind those rows: a line is earned by a cause. An answer whose read never
  // established anything - which `loadTeamFile` cannot produce, because the filesystem is always
  // asked, but a boundary can carry - contributes nothing to the count rather than a guess.
  const unestablished = { state: "unreadable", path, origin: "panel", failure: `${path} could not be read` } as const;
  assert.deepEqual(readFailureLines(unestablished), [], "an answer with no cause wrote a verdict about the file");
  assert.equal(readFailureLines({ ...unestablished, cause: "not readable" }).length, 1, "an answer with a cause lost its line");
});

test("a path that is not a team file is refused by name, and the reason is the worker's", async () => {
  const { deps, paths, tree } = await aimTree();
  const rows = [
    { path: paths.nolook, reason: "a directory", listed: false },
    { path: paths.sealed, reason: "not readable", listed: false },
    { path: paths.absent, reason: "no file at this path", listed: false },
    { path: paths.notAFile, reason: "not a file", listed: false },
    { path: paths.wrongName, reason: "not a team file name", listed: false },
    { path: paths.good, reason: undefined, listed: true },
  ] as const;

  // The union is enumerated, not sampled: every reason the worker may give has a row here.
  const given = [...new Set(rows.map((row) => row.reason).filter((each) => each !== undefined))];
  assert.deepEqual([...AIMED_PATH_REFUSALS].sort(), given.sort(), "the rows do not cover every reason the worker can give");

  for (const row of rows) {
    const known = teamList(deps(), row.path);
    assert.equal(known.aimed?.path, row.path, `${row.path} was not reported as the aimed path`);
    assert.equal(known.aimed?.listed, row.listed, `${row.path} listed=${String(known.aimed?.listed)}, expected ${String(row.listed)}`);
    assert.equal(known.aimed?.reason, row.reason, `${row.path} gave reason ${String(known.aimed?.reason)}`);

    if (row.reason === "not a team file name") {
      // The file is readable, so the directory's team files are still the directory's own answer -
      // but the mis-named file is not one of them.
      assert.ok(known.files.includes(paths.good), `${row.path} took the directory's team files away with it`);
      assert.ok(!known.files.includes(row.path), `${row.path} was listed as a team file`);
      continue;
    }
    if (row.listed) {
      assert.ok(known.files.includes(row.path), "a real team file is one of the team files");
      continue;
    }
    // A path that is not a readable file at all refuses the listing with it: what the directory
    // above holds is not an answer about the path somebody named.
    assert.deepEqual(known.files, [], `${row.path} was answered with the directory's files: ${known.files.join(", ")}`);
  }

  // A directory wearing a team file's name is not offered as a team file either.
  assert.ok(!listTeamFiles(tree.dir).includes("folder.team.json"), "a directory named like a team file was listed as one");
  assert.ok(listTeamFiles(tree.dir).includes("good.team.json"), "and the real team file is still there");
});

test("a reason the worker never measured is refused rather than drawn", async () => {
  for (const reason of AIMED_PATH_REFUSALS) {
    assert.ok(isAimedPathRefusal(reason), `${reason} is a reason the worker can give and the guard refused it`);
  }
  for (const forged of ["definitely a directory", "no team file was found", "", "A DIRECTORY", "not-there"]) {
    assert.equal(isAimedPathRefusal(forged), false, `${JSON.stringify(forged)} is not a measured reason`);
  }
});

test("a mis-named file is read, and never written", async () => {
  const { deps, paths, tree } = await aimTree();
  const before = readFileSync(paths.wrongName, "utf8");
  const writes = recordingWriteFs();
  const result = saveDocument(deps({ writeFs: writes }), { baseHash: fileHash(before), doc: validTeam(), target: { path: paths.wrongName } });

  // The read stayed open: the person who typed the path is entitled to see what is in it.
  assert.equal(result.team.state, "team", "a mis-named file was hidden from the screen that refuses to write it");

  assert.equal(result.status, "refused");
  const reason = result.reason ?? "";
  assert.equal(reason, `${notATeamFileName(paths.wrongName)}. ${FILE_LEFT_AS_IT_IS}`);
  assert.match(reason, /\.team\.json/, "the refusal did not name the rule that refused it");
  assert.equal(readFileSync(paths.wrongName, "utf8"), before, "the bytes moved anyway");
  assert.deepEqual(writes.records, [], `a refusal reached the write path: ${JSON.stringify(writes.records)}`);

  // The naming rule is about the name, not the file. The same bytes, put under the name a team
  // file wears, are written, so long as the change itself is one the save gate permits.
  // Reviewer is the fixture's non-writer, so switching it off leaves Engineer: a member the
  // lead can still send work to, and a save the gate lets through.
  const named = tree.write("renamed.team.json", before);
  const namedWrites = recordingWriteFs();
  const doc = JSON.parse(before) as Record<string, unknown>;
  const hidden = (doc["members"] as Record<string, unknown>[]).find((member) => member["name"] === "Reviewer");
  assert.ok(hidden !== undefined, "the fixture lost the member this save switches off");
  hidden["enabled"] = false;
  const saved = saveDocument(deps({ writeFs: namedWrites }), { baseHash: fileHash(before), doc, target: { path: named } });
  assert.equal(saved.status, "saved", `the naming rule refused a file whose name it should have accepted: ${saved.reason ?? saved.status}`);
  const after = readFileSync(named, "utf8");
  assert.notEqual(after, before, "the save did not land");
  const roster = JSON.parse(after) as { members: { name: string; enabled?: boolean; writes?: boolean }[] };
  assert.equal(roster.members.find((member) => member.name === "Reviewer")?.enabled, false, `the change that landed is not Reviewer's: ${after}`);
  assert.ok(
    roster.members.some((member) => member.writes === true && member.enabled !== false),
    `the bytes that landed left the team with no member the lead can send work to: ${after}`,
  );
  assert.ok(
    namedWrites.writes().some((record) => record.path === named),
    `the save never reached the writer for ${named}: ${JSON.stringify(namedWrites.records)}`,
  );
});

test("the save gate refuses to switch off the last member the lead can send work to", async () => {
  const { deps, tree } = await aimTree();
  // A file the naming rule is content with, so a refusal here can only come from the other
  // rule the write rows check. Engineer is the fixture's only member with `writes: true` and
  // the default auto selection: switching it off would leave a team with no one to send to.
  const path = tree.write("writable.team.json", validTeamText());
  const before = readFileSync(path);
  const writes = recordingWriteFs();
  const doc = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  const writer = (doc["members"] as Record<string, unknown>[]).find((member) => member["name"] === "Engineer");
  assert.ok(writer !== undefined, "the fixture lost the member this save switches off");
  writer["enabled"] = false;
  const result = saveDocument(deps({ writeFs: writes }), { baseHash: fileHash(readFileSync(path, "utf8")), doc, target: { path } });

  assert.equal(result.status, "refused", "the switch left the team with no member the lead can send work to");
  const reason = result.reason ?? "";
  assert.match(
    reason,
    /at least one enabled member with selection auto and writes: true/,
    `the refusal did not name the enabled-member rule: ${reason}`,
  );
  assert.ok(reason.endsWith(`. ${FILE_LEFT_AS_IT_IS}`), `the refusal did not say what became of the file: ${reason}`);
  assert.deepEqual(writes.records, [], `a refusal reached the write path: ${JSON.stringify(writes.records)}`);
  assert.deepEqual(readFileSync(path), before, "the refused save rewrote the file's bytes");
});

test("every refusal that names a file says the file is left as it is, and the one that names none does not", async () => {
  const { deps, paths, tree } = await aimTree();
  const nowhere = join(tree.dir, "empty", "nothing-here.team.json");
  const cases = [
    { path: paths.sealed, what: "a file that could not be read" },
    { path: paths.nolook, what: "a directory" },
    { path: paths.broken, what: "bytes that are not JSON" },
    { path: paths.wrongName, what: "a name no team tool will open" },
  ] as const;

  for (const each of cases) {
    const writes = recordingWriteFs();
    // Every refusal here is raised before the document is judged, so the hash and the document
    // carried with the request stand for any save: the rows are about the file, not its bytes.
    const result: SetMemberResult = saveDocument(deps({ writeFs: writes }), { baseHash: "a".repeat(64), doc: validTeam(), target: { path: each.path } });
    assert.equal(result.status, "refused", `${each.what} was not refused`);
    assert.ok((result.reason ?? "").endsWith(FILE_LEFT_AS_IT_IS), `${each.what}: the refusal did not say what it did to the file: ${result.reason}`);
    assert.deepEqual(writes.records, [], `${each.what}: a refusal wrote`);
  }

  // A refusal that resolved to no file at all has no file to talk about, and saying otherwise
  // would invent one.
  for (const [path, what] of [
    [nowhere, "a path in a directory that does not exist"],
    [paths.absent, "a path the person named that is simply not there"],
  ] as const) {
    const missing = saveDocument(deps(), { baseHash: "a".repeat(64), doc: validTeam(), target: { path } });
    assert.equal(missing.status, "refused", `${what} was not refused`);
    assert.ok(!(missing.reason ?? "").includes(FILE_LEFT_AS_IT_IS), `${what}: a refusal about nothing promised something about a file: ${missing.reason}`);
  }
});

test("a file the shape rules refuse is refused the same way by the worker and by the viewer", async () => {
  const { deps, tree } = await aimTree();
  // One file, three things wrong: an agent the rules cannot use, a `writes` that is not a boolean,
  // and no member left who can be sent work. The validator raises an entry for each.
  const path = tree.write(
    "three-ways-wrong.team.json",
    JSON.stringify(
      {
        schemaVersion: 1,
        team: { name: "Three ways wrong" },
        lead: { name: "Lead", bot: "orca/lead", agent: "" },
        members: [{ name: "Writer", whenToUse: "Writes it.", agent: "pi", writes: "yes" }],
      },
      null,
      2,
    ),
  );

  const status = await askWorker<WorkerStatus>(deps(), STATUS_REQUEST, { target: { path } });
  assert.equal(status.team.state, "refused", `the file was not refused: ${status.team.state}`);

  // The viewer's own count over the same bytes, through the frame's own status function.
  const frame = teamStatus(JSON.parse(readFileSync(path, "utf8")) as never);
  const fromFrame = frame.problems.map((issue) => `${issue.path}: ${issue.message}`);

  assert.ok(fromFrame.length >= 2, `the fixture stopped being a fixture: the frame found ${String(fromFrame.length)} problems`);
  assert.deepEqual(
    [...status.problems].sort(),
    [...fromFrame].sort(),
    `the worker and the viewer counted different things over one file - worker: ${status.problems.join(" | ")} / viewer: ${fromFrame.join(" | ")}`,
  );
  assert.equal(status.problems.length, fromFrame.length, "the two counts disagreed");
  assert.equal(
    status.bar.text.includes(String(fromFrame.length)),
    true,
    `the bar's digit is not the count the file carries: ${status.bar.text} against ${String(fromFrame.length)}`,
  );
});


test("the naming rule is one rule with one sentence, and reads are not its business", async () => {
  assert.equal(isTeamFileName("a/team.team.json"), true);
  assert.equal(isTeamFileName("a/notteam.json"), false);
  assert.equal(isTeamFileName("a/team.json"), false);
  assert.equal(isTeamFileName("a/x.team.jsonY"), false);
  // The sentence both write surfaces use, stated once.
  assert.equal(
    notATeamFileName("/tmp/plain.json"),
    "/tmp/plain.json is not a team file name: a change is written only to a file whose name ends in .team.json",
  );
});

/**
 * The command line's write verbs, driven the way `tools/check-teams.ts` is driven: a temp tree for
 * the files, a recording writer for the bytes, no home directory and no Orca install.
 */
function cliHarness(): {
  tree: TempTree;
  writes: RecordingWriteFs;
  run(argv: string[]): Promise<{ code: number; out: string; err: string }>;
} {
  const tree = tempTree("agent-profiles-walkthrough-cli-");
  const writes = recordingWriteFs();

  const deps: CliDeps = {
    env: {},
    cwd: tree.dir,
    selfDir: join(tree.dir, "stable"),
    readFs: realReadFs,
    writeFs: writes,
    out: (line) => void out.push(line),
    err: (line) => void err.push(line),
    identity: () => ({ home: "/host/home", hostName: "sandbox-host", userName: "tester-one", unavailable: [] }),
    hostFacts: () => ({ reason: "this test asked no host" }),
    diff: () => ({ kind: "unavailable", reason: "this test supplies no git" }),
    now: () => new Date("2026-12-07T05:00:00.000Z"),
    presets: codePresetProvider(),
  };
  const out: string[] = [];
  const err: string[] = [];
  return {
    tree,
    writes,
    async run(argv) {
      out.length = 0;
      err.length = 0;
      return { code: await main(argv, deps), out: out.join("\n"), err: err.join("\n") };
    },
  };
}

test("the command line refuses to write a name no team tool will open, and writes nothing", async () => {
  const teamText = validTeamText();
  const member = "Engineer";
  const harness = cliHarness();
  const wrong = harness.tree.write("plain.json", teamText);
  const right = harness.tree.write("good.team.json", teamText);
  const before = readFileSync(wrong, "utf8");

  // Every verb that puts bytes down refuses the mis-named target, in the shared words, and the
  // refusal goes down the CLI's existing refusal path: exit 2, the `agent-profiles:` prefix.
  const verbs: { argv: string[]; what: string }[] = [
    { argv: ["create", "--file", join(harness.tree.dir, "brand-new.json"), "--from", join(harness.tree.dir, "seed.json"), "--yes"], what: "create" },
    { argv: ["member", "disable", member, "--file", wrong, "--yes"], what: "member" },
    { argv: ["lead", "set", "--agent", "pi", "--file", wrong, "--yes"], what: "lead" },
  ];
  for (const verb of verbs) {
    const run = await harness.run(verb.argv);
    assert.equal(run.code, EXIT_REFUSED, `${verb.what} accepted a name the rules refuse: ${run.out}`);
    assert.match(run.err, /^agent-profiles: /, `${verb.what} did not refuse the way the CLI refuses`);
    assert.match(
      run.err,
      /is not a team file name: a change is written only to a file whose name ends in \.team\.json; nothing was written/,
      `${verb.what} refused in other words: ${run.err}`,
    );
  }

  // Nothing was written, to the named file or anywhere else.
  assert.equal(readFileSync(wrong, "utf8"), before, "a refused write changed the file's bytes");
  assert.deepEqual(harness.writes.records, [], `a refused write reached the write path: ${JSON.stringify(harness.writes.records)}`);
  assert.equal(existsSync(join(harness.tree.dir, "brand-new.json")), false, "create built the file it had refused");

  // The same verb at a correctly named file still writes: the guard is the name, not the verb.
  const saved = await harness.run(["member", "set", member, "--model", "another-model", "--file", right, "--yes"]);
  assert.equal(saved.code, EXIT_OK, `a team file under the right name was refused: ${saved.err}`);
  assert.equal(harness.writes.records.length > 0, true, "the write that was allowed never reached the writer");

  // And a read at the mis-named path is no one's business but the reader's.
  const read = await harness.run(["validate", "--file", wrong]);
  assert.equal(read.code, EXIT_OK, `a read refused the file: ${read.err}`);
});
