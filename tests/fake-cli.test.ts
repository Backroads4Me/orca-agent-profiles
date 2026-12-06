// The fake-CLI harness's own tests.
//
// Every later slice drives the plugin's CLI calls through these stand-ins, so the
// matching and queue semantics are pinned here, each with a case that fails if the
// semantics break: argv beyond the ninth argument, a queue of one, a bare answer, and
// a table rewritten between calls.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";

import { fakeCli, type FakeCli, type FakeCommand } from "../dev/fake-cli.ts";

function run(cli: FakeCli, command: FakeCommand, args: string[]): { status: number | null; stdout: string } {
  const out = spawnSync(join(cli.dir, command), args, { env: cli.env, encoding: "utf8" });
  return { status: out.status, stdout: out.stdout };
}

// The shape of an `orchestration send`: fourteen arguments, one empty and one holding
// a space, so the tenth and later positions carry text that must be compared whole.
const LONG_CALL = [
  "orchestration",
  "send",
  "--from",
  "orca_session_id:worker",
  "--type",
  "worker_done",
  "--subject",
  "two words",
  "--body",
  "",
  "--task-id",
  "task_one",
  "--dispatch-id",
  "dispatch_one",
];

test("a call with more than nine arguments, an empty one and a spaced one, matches its answer", () => {
  const cli = fakeCli({ "orca-ide": { [JSON.stringify(LONG_CALL)]: { stdout: "sent\n" } } });
  try {
    assert.ok(LONG_CALL.length >= 12);
    assert.deepEqual(run(cli, "orca-ide", LONG_CALL), { status: 0, stdout: "sent\n" });
    assert.deepEqual(cli.calls(), [{ command: "orca-ide", args: LONG_CALL }]);
  } finally {
    cli.dispose();
  }
});

test("a call that differs only after the ninth argument does not match", () => {
  const cli = fakeCli({ "orca-ide": { [JSON.stringify(LONG_CALL)]: { stdout: "sent\n" } } });
  try {
    for (const at of [9, 11, 13]) {
      const changed = LONG_CALL.map((arg, index) => (index === at ? `${arg}x` : arg));
      assert.equal(run(cli, "orca-ide", changed).status, 127, `argument ${at + 1} must be compared`);
    }
  } finally {
    cli.dispose();
  }
});

test("a queue of one answer answers once, then exits 127", () => {
  const cli = fakeCli({ pi: { [JSON.stringify(["--list-models"])]: [{ stdout: "once\n" }] } });
  try {
    assert.deepEqual(run(cli, "pi", ["--list-models"]), { status: 0, stdout: "once\n" });
    assert.deepEqual(run(cli, "pi", ["--list-models"]), { status: 127, stdout: "" });
  } finally {
    cli.dispose();
  }
});

test("a queue answers in order and exhausts to 127", () => {
  const cli = fakeCli({ agy: { [JSON.stringify(["models"])]: [{ stdout: "first\n" }, { stdout: "second\n", exit: 3 }] } });
  try {
    assert.deepEqual(run(cli, "agy", ["models"]), { status: 0, stdout: "first\n" });
    assert.deepEqual(run(cli, "agy", ["models"]), { status: 3, stdout: "second\n" });
    assert.deepEqual(run(cli, "agy", ["models"]), { status: 127, stdout: "" });
  } finally {
    cli.dispose();
  }
});

test("a bare answer repeats on every matching call", () => {
  const cli = fakeCli({ pi: { [JSON.stringify(["--version"])]: { stdout: "again\n" } } });
  try {
    for (let call = 0; call < 3; call += 1) {
      assert.deepEqual(run(cli, "pi", ["--version"]), { status: 0, stdout: "again\n" });
    }
  } finally {
    cli.dispose();
  }
});

test("setAnswers starts the new table's queue from its first answer", () => {
  const key = JSON.stringify(["agent", "installed", "--json"]);
  const cli = fakeCli({ "orca-ide": { [key]: [{ stdout: "A\n" }] } });
  try {
    assert.deepEqual(run(cli, "orca-ide", ["agent", "installed", "--json"]), { status: 0, stdout: "A\n" });

    cli.setAnswers("orca-ide", { [key]: [{ stdout: "B1\n" }, { stdout: "B2\n" }] });
    assert.deepEqual(run(cli, "orca-ide", ["agent", "installed", "--json"]), { status: 0, stdout: "B1\n" });
    assert.deepEqual(run(cli, "orca-ide", ["agent", "installed", "--json"]), { status: 0, stdout: "B2\n" });
    assert.deepEqual(run(cli, "orca-ide", ["agent", "installed", "--json"]), { status: 127, stdout: "" });
  } finally {
    cli.dispose();
  }
});

test("setAnswers leaves another command's queue where it was", () => {
  const key = JSON.stringify(["models"]);
  const cli = fakeCli({ agy: { [key]: [{ stdout: "one\n" }, { stdout: "two\n" }] } });
  try {
    assert.deepEqual(run(cli, "agy", ["models"]), { status: 0, stdout: "one\n" });
    cli.setAnswers("pi", { [key]: { stdout: "pi\n" } });
    assert.deepEqual(run(cli, "agy", ["models"]), { status: 0, stdout: "two\n" });
  } finally {
    cli.dispose();
  }
});

// ------------------------------------------------- reset, responder, stderr, calls, env
// Each harness half the earlier slices depend on gets a case that fails when the
// half breaks: forgetting calls, installing and removing a responder, carrying
// stderr, parsing several logged calls, and stripping the plugin's own variables.

test("reset forgets the recorded calls and restarts a queue from its first answer", () => {
  const key = JSON.stringify(["models"]);
  const cli = fakeCli({ agy: { [key]: [{ stdout: "first\n" }, { stdout: "second\n" }] } });
  try {
    assert.deepEqual(run(cli, "agy", ["models"]), { status: 0, stdout: "first\n" });
    assert.deepEqual(cli.calls(), [{ command: "agy", args: ["models"] }]);

    cli.reset();
    assert.deepEqual(cli.calls(), [], "reset must empty the call log");

    // The counter lives beside the log: if reset left it behind, this call would
    // be answered "second" and the queue would exhaust a call early.
    assert.deepEqual(run(cli, "agy", ["models"]), { status: 0, stdout: "first\n" }, "reset must rewind queue counters");
    assert.deepEqual(run(cli, "agy", ["models"]), { status: 0, stdout: "second\n" });
    assert.deepEqual(run(cli, "agy", ["models"]), { status: 127, stdout: "" });
  } finally {
    cli.dispose();
  }
});

test("a responder decides at call time, owns stdout and the exit code, and comes off again", () => {
  const cli = fakeCli({ pi: { [JSON.stringify(["--plan"])]: { stdout: "from the table\n" } } });
  try {
    cli.responder("pi", `printf 'decided:%s\\n' "$1"; exit 5`);
    const answered = spawnSync(join(cli.dir, "pi"), ["--plan"], { env: cli.env, encoding: "utf8" });
    assert.equal(answered.status, 5, "the responder's exit code is the stand-in's");
    assert.equal(answered.stdout, "decided:--plan\n", "the responder receives the argv and owns stdout");
    assert.deepEqual(cli.calls(), [{ command: "pi", args: ["--plan"] }], "a call answered by a responder is still logged");

    cli.responder("pi", null);
    assert.deepEqual(run(cli, "pi", ["--plan"]), { status: 0, stdout: "from the table\n" }, "taking the responder off restores the table");
  } finally {
    cli.dispose();
  }
});

test("an answer's stderr reaches the child's stderr channel, kept apart from stdout", () => {
  const cli = fakeCli({
    pi: { [JSON.stringify(["--both"])]: { stdout: "out\n", stderr: "err\n", exit: 4 } },
  });
  try {
    const out = spawnSync(join(cli.dir, "pi"), ["--both"], { env: cli.env, encoding: "utf8" });
    assert.equal(out.status, 4);
    assert.equal(out.stdout, "out\n");
    assert.equal(out.stderr, "err\n", "a plugin that reads only stdout must still see the failure text");
  } finally {
    cli.dispose();
  }
});

test("calls parses several logged calls, in order, with empty and spaced arguments apart", () => {
  const cli = fakeCli({
    "orca-ide": {
      [JSON.stringify(["a"])]: { stdout: "1\n" },
      [JSON.stringify(["b", "", "two words"])]: { stdout: "2\n" },
    },
    pi: { [JSON.stringify(["--m"])]: { stdout: "3\n" } },
  });
  try {
    assert.equal(run(cli, "orca-ide", ["a"]).status, 0);
    assert.equal(run(cli, "pi", ["--m"]).status, 0);
    assert.equal(run(cli, "orca-ide", ["b", "", "two words"]).status, 0);
    assert.deepEqual(cli.calls(), [
      { command: "orca-ide", args: ["a"] },
      { command: "pi", args: ["--m"] },
      { command: "orca-ide", args: ["b", "", "two words"] },
    ]);
  } finally {
    cli.dispose();
  }
});

test("the child env carries no APS_*, ORCA_* or FAKE_* variable, whatever the parent has", () => {
  // The variables are set on this process before the harness snapshots it, which
  // is exactly how a real worker's environment would carry them.
  const names = ["APS_TESTING", "APS_STUFF", "ORCA_SESSION_ID", "ORCA_USER_DATA_PATH", "FAKE_LEAK"];
  for (const name of names) process.env[name] = "should-not-travel";
  const cli = fakeCli();
  try {
    for (const name of names) {
      assert.ok(!(name in cli.env), `${name} reached the stand-in env`);
    }
    // And a stand-in asked about its own environment says the same: the strip is
    // in the env the child runs with, not only in the object the test can inspect.
    cli.responder("pi", "env | sed -n '/^\\(APS\\|ORCA\\|FAKE\\)_/p'");
    const out = spawnSync(join(cli.dir, "pi"), ["check"], { env: cli.env, encoding: "utf8" });
    assert.equal(out.status, 0);
    assert.equal(out.stdout, "", `the child saw: ${out.stdout}`);
  } finally {
    for (const name of names) delete process.env[name];
    cli.dispose();
  }
});
