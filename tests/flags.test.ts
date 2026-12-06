// The launch-flag table's tests: every agent row that launches, the hard error for
// an agent the table has no row for, and the two-word rule that keeps `--flag=value`
// out of every emitted token.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AGENT_LAUNCH_FLAGS,
  flagValue,
  launchArgv,
  launchFlags,
  UnknownAgentError,
  workerStartArgv,
} from "../src/shared/flags.ts";

test("the table has one row for each of the three agents, with the executables they answer to", () => {
  assert.deepEqual(
    AGENT_LAUNCH_FLAGS.map((row) => [row.agent, row.command]),
    [
      ["pi", "pi"],
      ["antigravity", "agy"],
      ["claude", "claude"],
    ],
  );
});

test("pi takes the model on --model and the effort on --thinking; the others on --effort", () => {
  assert.equal(launchFlags("pi").modelFlag, "--model");
  assert.equal(launchFlags("pi").effortFlag, "--thinking");
  assert.equal(launchFlags("antigravity").modelFlag, "--model");
  assert.equal(launchFlags("antigravity").effortFlag, "--effort");
  assert.equal(launchFlags("claude").modelFlag, "--model");
  assert.equal(launchFlags("claude").effortFlag, "--effort");
});

test("an unknown agent is a hard error, never an empty launch", () => {
  assert.throws(() => launchFlags("ghost"), UnknownAgentError);
  assert.throws(() => launchArgv("ghost", { model: "any", effort: "high" }), UnknownAgentError);
  assert.throws(() => workerStartArgv("ghost", {}), UnknownAgentError);
  // The error names the agent it was asked for and the ones it knows.
  let message = "";
  try {
    launchFlags("ghost");
  } catch (error) {
    message = String((error as Error).message);
  }
  assert.match(message, /ghost[\s\S]*pi[\s\S]*antigravity[\s\S]*claude/);
});

test("launch argv is two-word tokens: flag and value are separate entries, never joined", () => {
  assert.deepEqual(launchArgv("pi", { model: "local/one", effort: "high" }), [
    "--model",
    "local/one",
    "--thinking",
    "high",
  ]);
  assert.deepEqual(launchArgv("antigravity", { model: "hosted/one", effort: "xhigh" }), [
    "--model",
    "hosted/one",
    "--effort",
    "xhigh",
  ]);
  // No token joined a flag to a value with `=`, in any row.
  for (const agent of ["pi", "antigravity", "claude"]) {
    const argv = launchArgv(agent, { model: "p/m", effort: "high" });
    for (const token of argv) {
      assert.ok(
        !token.startsWith("--") || !token.includes("="),
        `${agent} emitted a joined token: ${token}`,
      );
    }
  }
});

test("an unset or blank model or effort emits nothing, so an empty model is the agent default", () => {
  assert.deepEqual(launchArgv("pi", {}), []);
  assert.deepEqual(launchArgv("pi", { model: "  ", effort: "  " }), [], "whitespace is unset, not a value");
  assert.deepEqual(launchArgv("claude", { model: "some-free-form-name" }), ["--model", "some-free-form-name"]);
});

test("an effort without a model is refused, as the schema refuses it", () => {
  assert.throws(() => launchArgv("pi", { effort: "high" }), /effort is only meaningful together with a model/);
  assert.throws(() => workerStartArgv("pi", { effort: "high" }), /effort is only meaningful together with a model/);
});

test("a value prefix glues to the value, never to the flag", () => {
  assert.deepEqual(flagValue("--model", "pfx-", "one"), ["--model", "pfx-one"]);
  assert.deepEqual(flagValue("--model", undefined, "one"), ["--model", "one"]);
});

test("agent lookup trims and case-folds, because team-file strings arrive untrimmed (amendment 58)", () => {
  assert.equal(launchFlags(" Pi ").agent, "pi");
  assert.equal(launchFlags("AntiGravity").agent, "antigravity");
  assert.deepEqual(launchArgv(" CLAUDE ", { model: " m " }), ["--model", "m"], "values are trimmed of author spacing too");
});

test("worker-start argv carries agent, model and effort as separate two-word tokens", () => {
  assert.deepEqual(workerStartArgv("pi", { model: "local/one", effort: "high" }), [
    "orchestration",
    "worker-start",
    "--agent",
    "pi",
    "--model",
    "local/one",
    "--effort",
    "high",
  ]);
  // No model: no --model, and the effort gate already refused --effort alone.
  assert.deepEqual(workerStartArgv("claude", {}), ["orchestration", "worker-start", "--agent", "claude"]);
  // Trailing pairs the caller supplies ride through untouched, one entry each.
  assert.deepEqual(workerStartArgv("pi", {}, ["--worktree", "path:repo", "--spec-file", "-"]), [
    "orchestration",
    "worker-start",
    "--agent",
    "pi",
    "--worktree",
    "path:repo",
    "--spec-file",
    "-",
  ]);
});
