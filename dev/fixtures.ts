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

// ---------------------------------------------------------------------------
// The team files the panel check draws its screens from.
//
// `dev/panel.check.ts` prints the panel against the answers the worker gives for these bytes, so
// a printed screen can only say what a file like this one earns. Each fixture is spelled as the
// bytes the file holds rather than as an answer, because the answer is the worker's to write.
// ---------------------------------------------------------------------------

/** The directory the printed screens name. The real tree is a fresh temp directory, and its own
 * path is rewritten to this one on the way into the check, so no screen carries a real home. */
export const PANEL_CHECK_DIR = "/project/work";

/** The one file the screens are drawn from, reached by the worker's own search from the tree. */
export const PANEL_CHECK_TEAM_FILE = "team.team.json";

/**
 * The team a healthy screen draws: a lead with a bot to bind, and two members. Two is the floor,
 * not a flourish - the Members tab picks a member out of a list, and a list of one shows nothing
 * about picking. The second member is off and writes nothing, so the roster also has a row whose
 * state differs from the first.
 */
export function panelCheckTeamText(): string {
  return `${JSON.stringify(
    {
      schemaVersion: 1,
      team: { name: "Test team", description: "The team the panel check prints." },
      lead: { name: "Lead", bot: "lead-bot", agent: "pi" },
      members: [
        { name: "Engineer", whenToUse: "Writes the change and pushes the branch.", agent: "pi", writes: true },
        { name: "Reviewer", whenToUse: "Reads the whole diff and reports what it finds.", agent: "pi", writes: false, enabled: false },
      ],
    },
    null,
    2,
  )}\n`;
}

/**
 * The same team with two keys this version does not know: one the lead carries and one the second
 * member carries. Each is an entry the structure rules raise over its own path, so the screen
 * earns the count its name claims, and the two lines the worker lists are the validator's own.
 */
export function panelCheckTwoProblemsText(): string {
  const file = JSON.parse(panelCheckTeamText()) as { lead: Record<string, unknown>; members: Record<string, unknown>[] };
  const second = file.members[1];
  if (second === undefined) throw new Error("the check's team has no second member to carry the second key");
  file.lead["futureField"] = "a key this version does not know";
  second["anotherField"] = true;
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * The same team again, with one byte no UTF-8 text may hold, dropped inside the description. The
 * file still reads as a team, and no text of it is the file a save would write back, which is the
 * one thing that makes the worker turn a screen away from its fields.
 */
export function panelCheckNonUtf8Bytes(): Uint8Array {
  const marker = "The team the panel check prints";
  const text = panelCheckTeamText();
  const at = text.indexOf(marker);
  if (at < 0) throw new Error("the fixture's description is not the sentence the bad byte is placed in");
  const bytes = new TextEncoder().encode(text);
  // The byte offset is the character offset because every character before it is ASCII.
  bytes[at] = 0xff;
  return bytes;
}

/**
 * The one held edit the after-save screen reports: the field the person changed, as the form
 * names it, and what they typed. The save the screen reports is this edit put to the worker's own
 * save handler, so the bytes on disk and every answer that follows are the ones that write made.
 */
export const PANEL_CHECK_SAVE_EDIT = {
  path: "members.1.whenToUse",
  value: "Reads the whole diff and reports what it finds, then approves the branch.",
} as const;
