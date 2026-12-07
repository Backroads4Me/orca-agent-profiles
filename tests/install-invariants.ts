// The installed layout of a header-owned bundle, stated once.
//
// `installStableCopy` and `installTeamCli` both hand their bytes to `ownedBytesWithHeader`,
// and the file it writes is the one Orca launches as the contributed MCP server and an
// owner's agent runs as the team CLI. So the layout is a promise to two programs outside
// this suite: a `#!` line is a shebang only at byte 0, where the kernel stops reading and
// Node starts, and the ownership header below it is what makes the file ours to replace.
//
// Each gate below calls the production installer's own function when it wants the bytes.
// Expectations assembled here by slicing the bundle would be a second copy of that rule,
// and a gate built on one asserts this file's opinion of the layout rather than the layout
// the installer produced, which is how a gate goes on passing after the rule it guards
// changed. What this file states instead is the properties the rule exists to deliver, in
// terms a changed rule can fail.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { ownedBytesWithHeader, ownershipHeader, readOwnership, type Ownership } from "../src/worker/mcp-copy.ts";

/** The shebang line the entry of every header-installed bundle carries. */
const SHEBANG = "#!/usr/bin/env node";

/**
 * The way out, in the words every pin about the ownership header fails with.
 *
 * A pin that names only the hazard leaves the next person to invent the migration, and the
 * migration is what makes a pin survivable: these headers are read by rule rather than by a
 * parser, so a change made to the writer alone orphans every copy already installed.
 * Recognising both sides at once is how this plugin has changed the header before, when the
 * header moved below the shebang and the copies that carry it above went on being read as
 * this plugin's own, and were then rewritten in the current layout.
 */
export const HEADER_MIGRATION =
  "a deliberate change is a migration, not an edit: the readers take the old form and the new while installs write only the new, so a copy already on disk is still recognised as this plugin's and the next install puts it in the current layout";

/**
 * The file at `path` is `bundle` with this plugin's ownership header added after its
 * shebang and nothing else changed, and `node` accepts it.
 *
 * `bundle` is the built artifact's own text, so the caller hands over what the build
 * emitted and this decides what an install owes it.
 */
export function assertInstalledBundle(path: string, bundle: string, ownership: Ownership): void {
  // A bundle with no shebang has nothing to displace, and an assertion about where the
  // header sits relative to it would then be true of any ordering, so the premise is
  // checked rather than assumed.
  assert.ok(
    bundle.startsWith(`${SHEBANG}\n`),
    `the bundle this gate is about starts with its shebang: ${JSON.stringify(bundle.slice(0, SHEBANG.length + 3))}`,
  );
  const head = `${SHEBANG}\n`;
  const header = ownershipHeader(ownership);
  const installed = readFileSync(path, "utf8");

  // Both halves matter together, and neither alone is the fix: the shebang at byte 0 is what
  // makes the file runnable, and the header directly below it is what makes the file ours.
  assert.equal(
    installed.split("\n")[0],
    SHEBANG,
    "the shebang is the installed file's first line, the only place it is read as a shebang",
  );
  assert.ok(
    installed.startsWith(`${head}${header}`),
    `the ownership header sits directly below the shebang, so a parseable file is not bought by deleting it: ${JSON.stringify(installed.slice(0, head.length + 30))}`,
  );
  assert.deepEqual(
    readOwnership(installed),
    ownership,
    "ownership is readable from the header below the shebang, which is what lets a later install of this plugin replace the file",
  );
  assert.equal(
    installed.slice(head.length + header.length),
    bundle.slice(head.length),
    "everything below the header is the built bundle's own bytes, in order and unchanged",
  );
  assert.deepEqual(
    new Uint8Array(readFileSync(path)),
    ownedBytesWithHeader(bundle, ownership),
    "the installed bytes are exactly the bytes the production installer makes for this bundle, and nothing else",
  );

  // `node <this file>` is how the manifest launches the contributed server and how an owner's
  // agent runs the CLI, so a file node will not parse is a dead artifact, and the only thing
  // that says so is this check.
  const check = spawnSync(process.execPath, ["--check", path], { encoding: "utf8" });
  assert.equal(check.status, 0, `node refuses to parse the installed copy:\n${check.stderr}`);
}
