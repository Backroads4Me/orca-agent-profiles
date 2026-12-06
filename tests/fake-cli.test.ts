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
