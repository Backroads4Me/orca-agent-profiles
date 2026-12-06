// The only test-side module that writes to disk.
//
// Every fixture a test needs lands inside one fresh `mkdtempSync(tmpdir())`
// directory, and nothing else does. A test that needs a working tree with tracked,
// untracked, ignored and binary files builds one here, so the fs write APIs live in
// one dev module and a later slice can assert the same thing about the plugin's own.

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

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
