// The npm scripts reach the Orca CLI through dev/orca-cli.sh, which resolves it as
// D19 and AGENTS.md say: `$ORCA_CLI_COMMAND`, then `~/.local/bin/orca-ide`, then
// `orca-ide` on PATH, and never a bare `orca`. Each step is run here against fake
// executables in a temp tree, with PATH holding only that tree, so no case can reach
// the real CLI.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { tempTree, type TempTree } from "../dev/fixtures.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const RESOLVER = join(repoRoot, "dev", "orca-cli.sh");
const ARGS = ["plugin", "test", "."];

/** A stand-in that prints which one it is and the arguments it was given. */
function shim(tree: TempTree, path: string, label: string): string {
  return tree.write(path, `#!/bin/sh\nprintf '${label}'; printf ' %s' "$@"\n`, 0o755);
}

function resolve(tree: TempTree, env: Record<string, string>): { status: number | null; stdout: string } {
  const out = spawnSync("/bin/sh", [RESOLVER, ...ARGS], {
    env: { HOME: join(tree.dir, "home"), PATH: join(tree.dir, "bin"), ...env },
    encoding: "utf8",
  });
  return { status: out.status, stdout: out.stdout };
}

test("the resolver runs $ORCA_CLI_COMMAND first", () => {
  const tree = tempTree("agent-profiles-cli-env-");
  try {
    const command = shim(tree, "elsewhere/cli", "env");
    shim(tree, "home/.local/bin/orca-ide", "home");
    shim(tree, "bin/orca-ide", "path");
    assert.deepEqual(resolve(tree, { ORCA_CLI_COMMAND: command }), { status: 0, stdout: "env plugin test ." });
  } finally {
    tree.remove();
  }
});

test("the resolver runs ~/.local/bin/orca-ide when $ORCA_CLI_COMMAND is unset or empty, ahead of PATH", () => {
  const tree = tempTree("agent-profiles-cli-home-");
  try {
    shim(tree, "home/.local/bin/orca-ide", "home");
    shim(tree, "bin/orca-ide", "path");
    assert.deepEqual(resolve(tree, {}), { status: 0, stdout: "home plugin test ." });
    assert.deepEqual(resolve(tree, { ORCA_CLI_COMMAND: "" }), { status: 0, stdout: "home plugin test ." });
  } finally {
    tree.remove();
  }
});

test("the resolver falls back to orca-ide on PATH", () => {
  const tree = tempTree("agent-profiles-cli-path-");
  try {
    shim(tree, "bin/orca-ide", "path");
    assert.deepEqual(resolve(tree, {}), { status: 0, stdout: "path plugin test ." });
  } finally {
    tree.remove();
  }
});

test("the resolver never runs a bare orca", () => {
  const tree = tempTree("agent-profiles-cli-bare-");
  try {
    shim(tree, "bin/orca", "bare");
    const out = resolve(tree, {});
    assert.equal(out.stdout, "", "the screen reader's name must never be run");
    assert.equal(out.status, 127, "with no orca-ide anywhere the resolver reports a missing command");
  } finally {
    tree.remove();
  }
});

test("every npm script that runs the Orca CLI goes through the resolver", () => {
  const scripts = (JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
  for (const name of ["setup", "test", "validate"]) {
    assert.match(scripts[name] ?? "", /^sh dev\/orca-cli\.sh plugin /, `npm run ${name} must resolve the CLI through dev/orca-cli.sh`);
  }
  for (const [name, script] of Object.entries(scripts)) {
    assert.ok(!/ORCA_CLI_COMMAND|orca-ide/.test(script), `npm run ${name} resolves the CLI itself instead of using dev/orca-cli.sh`);
  }
});
