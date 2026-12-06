// The fixture tree every test builds its files in, and the switch that puts a test
// process in test mode.
//
// Each tree is one fresh `mkdtempSync(tmpdir())` directory, so nothing a test writes
// reaches a home directory, a bot folder or the Orca install. A test that needs a working
// tree with tracked, untracked, ignored and binary files builds one here.
//
// This is not the only module that writes. The one-fs-writer rule is over `src/**`, the
// code Orca loads into the plugin host, where exactly one module may import the fs write
// APIs so a test's fs spy means something (amendment 50). `dev/**`, `tests/**` and
// `tools/**` are never loaded by the host and write freely: `dev/fake-cli.ts` writes the
// stand-in executables, `tests/mcp-server.test.ts` writes an installed server, and
// `tools/check-teams.ts` reads the team files it checks.

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { TESTING_ENVIRONMENT_VARIABLE } from "../src/shared/paths-node.ts";

/**
 * Put this process in test mode. Every test builds on this module or on
 * `dev/fake-cli.ts`, which imports it, so loading either arms the live-host tripwires:
 * `src/shared/paths-node.ts` refuses a path under Orca's own state and
 * `src/shared/cli.ts` refuses to resolve or run a program outside the temp directory.
 * `tests/cli.test.ts` asserts the switch is on in every test file, and that the
 * tripwire fires.
 */
export function enterTestMode(): void {
  process.env[TESTING_ENVIRONMENT_VARIABLE] = "1";
}
enterTestMode();

export type TempTree = {
  /** The temp directory holding the tree. */
  dir: string;
  /** Write one file inside the tree, creating its parent directories; `mode` sets its permissions. */
  write(path: string, content: string | Uint8Array, mode?: number): string;
  /** Run a command with the tree as its working directory. */
  run(command: string, args: string[]): string;
  /** Delete the tree. */
  remove(): void;
};

/** A fresh temp directory to build fixtures in. */
export function tempTree(prefix = "agent-profiles-"): TempTree {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    write(path, content, mode) {
      const target = join(dir, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
      if (mode !== undefined) chmodSync(target, mode);
      return target;
    },
    run(command, args) {
      return execFileSync(command, args, { cwd: dir, encoding: "utf8" });
    },
    remove() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
