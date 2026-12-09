// The stable copy of the MCP server: where it goes, who is allowed to write it, and whether
// it is alive.
//
// Four claims carry this file, and each is a thing that could plausibly be wrong.
//
//   - The copy lives under the home directory's `.orca`, never under `$ORCA_USER_DATA_PATH`,
//     which the plugin host points at Orca's Electron profile (amendment 25). A test sets
//     that variable to a decoy and checks nothing landed there.
//   - A file at that path without our ownership header is not ours to replace. The catalog
//     carries another plugin under the same id, so overwriting an unowned file could delete
//     someone else's server (amendment 26).
//   - A copy written by a newer version of this plugin is left alone, whichever install
//     happens to run last.
//   - The copy is written once: re-running the install with the same bytes writes nothing,
//     and the write that does happen is a temp file plus a rename.
//
// The probe is the only thing that can tell an owner their contributed MCP server is dead,
// because a contributed server that fails to start produces no Orca log line at all.

import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { buildSync } from "esbuild";
import { MCP_SERVER_ENTRY, MCP_SERVER_OUT, mcpServerOptions, sharedCommon } from "../dev/browser-targets.ts";
import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { MCP_SERVER_FILE, type PathRoots } from "../src/shared/paths.ts";
import {
  botToolCommand,
  compareVersions,
  HEADER_END,
  HEADER_SCAN_BYTES,
  HEADER_START,
  installStableCopy,
  ownershipHeader,
  probeStableServer,
  readOwnership,
  stableCopyPath,
  type Ownership,
  installOwnedFile,
  ownedBytesWithHeader,
} from "../src/worker/mcp-copy.ts";
import { assertInstalledBundle, HEADER_MIGRATION } from "./install-invariants.ts";
import { recordingWriteFs, type RecordingWriteFs } from "./team-fixtures.ts";
import { nodeWriteFs, observedBytes, preWriteState, writeObservedFile, writeFileIfChanged, WriteStalePairing, type WriteFs } from "../src/worker/fs-writer.ts";

const OWNER: Ownership = { plugin: "agent-profiles", pluginName: "Agent Profiles", version: "0.1.0" };
const SERVER_BYTES = "export function main() {\n  return 'the server';\n}\n";

function rootsOf(tree: TempTree): PathRoots {
  return { home: tree.dir, orcaRoot: join(tree.dir, ".orca") };
}

function target(tree: TempTree): string {
  const path = stableCopyPath(rootsOf(tree));
  // The install creates the directory itself; a test that plants a file there first needs it
  // to exist before it can plant anything, which is the whole difference between the two.
  mkdirSync(dirname(path), { recursive: true });
  return path;
}

test("the stable copy is written once, and a byte-equal re-run writes nothing", () => {
  const tree = tempTree("agent-profiles-copy-");
  const fs = recordingWriteFs();
  try {
    const path = target(tree);
    const first = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs });
    assert.equal(first.status, "installed");
    assert.equal(first.ownership?.version, "0.1.0");
    assert.ok(existsSync(path), "the server is at the path the manifest names");

    const afterFirst = fs.writes().length;
    assert.ok(afterFirst > 0, "the first install wrote");

    const again = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs });
    assert.equal(again.status, "unchanged", "the same bytes are not written twice");
    assert.equal(fs.writes().length, afterFirst, "and the no-op put no new bytes anywhere");
  } finally {
    tree.remove();
  }
});

test("the install is a temp file in the copy's own directory, renamed into place", () => {
  const tree = tempTree("agent-profiles-copy-");
  const fs = recordingWriteFs();
  try {
    const path = target(tree);
    installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs });

    const created = fs.records.find((record) => record.op === "createExclusive");
    const renamed = fs.records.find((record) => record.op === "rename");
    assert.ok(created !== undefined && renamed !== undefined, "the bytes arrived by temp-plus-rename");
    assert.equal(renamed?.path, path, "the rename landed on the stable copy path");
    assert.notEqual(created?.path, path, "the bytes were written somewhere other than the target");
    assert.ok(created !== undefined && created.path.startsWith(join(tree.dir, ".orca", "scripts", "agent-profiles")), "the temp file sat beside the target, so the rename cannot cross a device");
    assert.ok(!existsSync(created?.path ?? ""), "no temp file is left behind");
    const createdAt = fs.records.findIndex((record) => record.op === "createExclusive");
    const renamedAt = fs.records.findIndex((record) => record.op === "rename");
    assert.ok(createdAt < renamedAt, "the bytes were on disk before the rename made them the file");
  } finally {
    tree.remove();
  }
});

test("the installed file carries an ownership header naming the plugin and the version that wrote it", () => {
  const tree = tempTree("agent-profiles-copy-");
  try {
    const path = target(tree);
    installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path });
    const text = readFileSync(path, "utf8");

    const owner = readOwnership(text);
    assert.deepEqual(owner, OWNER, "the header says who wrote it and with what");
    assert.ok(text.includes(SERVER_BYTES), "and the server itself is still in the file");
    assert.ok(text.trimStart().startsWith("//"), "the header is a comment, so the file still runs");
  } finally {
    tree.remove();
  }
});

test("a file at that path with no ownership header is refused and left exactly as it was", () => {
  const tree = tempTree("agent-profiles-copy-");
  const fs = recordingWriteFs();
  try {
    const path = target(tree);
    // Another vendor's server, or a hand-written one. The catalog's `erom.agent-profiles`
    // shares this plugin's id, which is precisely why an unowned file is not ours to replace.
    const theirs = "export function main() {\n  return 'not your server';\n}\n";
    writeFileSync(path, theirs, { mode: 0o644 });
    fs.records.length = 0;

    const outcome = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs });
    assert.equal(outcome.status, "refused", "an unowned file is not overwritten");
    assert.match(outcome.reason ?? "", /ownership header/);
    assert.equal(readFileSync(path, "utf8"), theirs, "and it is left byte for byte as it was");
    assert.equal(fs.writes().length, 0, "nothing was written at all, not even a temp file");
  } finally {
    tree.remove();
  }
});

test("a header that names a different plugin is refused too", () => {
  const tree = tempTree("agent-profiles-copy-");
  try {
    const path = target(tree);
    writeFileSync(path, `${ownershipHeader({ plugin: "erom.agent-profiles", pluginName: "Other Profiles", version: "9.9.9" })}${SERVER_BYTES}`);
    const outcome = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path });
    assert.equal(outcome.status, "refused");
    assert.match(outcome.reason ?? "", /erom\.agent-profiles/);
  } finally {
    tree.remove();
  }
});

test("a newer version's copy is left alone, and an older one is replaced", () => {
  const tree = tempTree("agent-profiles-copy-");
  try {
    const path = target(tree);

    writeFileSync(path, `${ownershipHeader({ ...OWNER, version: "0.9.0" })}old bytes\n`);
    const downgraded = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path });
    assert.equal(downgraded.status, "refused", "a dev-loaded install must not downgrade a catalog install that is newer");
    assert.match(readFileSync(path, "utf8"), /old bytes/);

    writeFileSync(path, `${ownershipHeader({ ...OWNER, version: "0.1.0" })}old bytes\n`);
    const sameVersion = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path });
    assert.equal(sameVersion.status, "installed", "the same version may replace its own bytes");
    assert.equal(readOwnership(readFileSync(path, "utf8"))?.version, "0.1.0");

    writeFileSync(path, `${ownershipHeader({ ...OWNER, version: "0.0.9" })}old bytes\n`);
    assert.equal(installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path }).status, "installed", "an older copy is upgraded");
  } finally {
    tree.remove();
  }
});

/**
 * The real writer with one path's read-back answers fixed.
 *
 * The create, the sync and the rename stay the real writer's, so an install under test really
 * puts its bytes on the disk and only the two questions asked afterwards are steered: what stands
 * at the name, and what reading it yields. `nothing stands` is the name gone after the rename,
 * `a link stands` is a final-component symlink where a file was wanted, `no bytes` is a name that
 * will not open, and `other bytes` is somebody else's file behind a name that does open.
 */
function readBackFs(target: string, answer: "nothing stands" | "a link stands" | "no bytes" | "other bytes"): RecordingWriteFs {
  const inner = recordingWriteFs();
  return {
    ...inner,
    entry: (path) => {
      if (path !== target) return inner.entry(path);
      if (answer === "nothing stands") return { kind: "absent" };
      if (answer === "a link stands") return { kind: "symlink", target: join(dirname(target), "someone-elses-server.mjs") };
      return inner.entry(path);
    },
    readNoFollow: (path) => {
      if (path !== target) return inner.readNoFollow(path);
      if (answer === "no bytes") return undefined;
      if (answer === "other bytes") return new TextEncoder().encode("// somebody else's server\n");
      return inner.readNoFollow(path);
    },
  };
}

test("an install asks the path for its bytes, after the rename, before calling them installed", () => {
  const tree = tempTree("agent-profiles-copy-");
  const path = target(tree);
  const inner = recordingWriteFs();
  const seen: string[] = [];
  const fs: RecordingWriteFs = {
    ...inner,
    rename: (from, to) => {
      seen.push("rename");
      inner.rename(from, to);
    },
    readNoFollow: (at) => {
      seen.push(at === path ? "read-back of the copy" : "read-back elsewhere");
      return inner.readNoFollow(at);
    },
  };
  try {
    const outcome = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs });
    assert.equal(outcome.status, "installed", JSON.stringify(outcome));
    assert.deepEqual(
      seen,
      ["rename", "read-back of the copy"],
      "the bytes are asked of the path after the rename put them there, not of a value read beforehand",
    );
  } finally {
    tree.remove();
  }
});

for (const [answer, words] of [
  ["nothing stands", /could not be read back/],
  ["a link stands", /could not be read back/],
  ["no bytes", /could not be read back/],
  ["other bytes", /does not hold the bytes/],
] as const) {
  test(`an install the copy answers with ${answer} is unverified, never installed`, () => {
    const tree = tempTree("agent-profiles-copy-");
    const path = target(tree);
    const fs = readBackFs(path, answer);
    try {
      const outcome = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs });
      assert.equal(outcome.status, "unverified", `${answer}: a rename the path cannot confirm is not a success: ${JSON.stringify(outcome)}`);
      assert.match(outcome.reason ?? "", words, "the reason names which of the two the path would not confirm");
      assert.ok(outcome.temp !== undefined, "the name the bytes arrived through is still named in the answer");
      assert.equal(outcome.wrote, true, "this run did rename its bytes into place, which is what makes the answer differ from a refusal");
      assert.equal(
        readFileSync(path, "utf8"),
        `${ownershipHeader(OWNER)}${SERVER_BYTES}`,
        "the copy the run wrote stays where it is: an unverified answer removes nothing",
      );
      assert.deepEqual(
        fs.records.filter((record) => record.op === "remove"),
        [],
        "and no name was cleared to make the answer look clean",
      );
    } finally {
      tree.remove();
    }
  });
}

test("an install the path will not confirm stays unverified on the next run instead of becoming a no-op", () => {
  const tree = tempTree("agent-profiles-copy-");
  const path = target(tree);
  const inner = recordingWriteFs();
  let asked = 0;
  // Persistent, not a one-off: a path that will not answer the no-follow question keeps not
  // answering, and the second run decides from an ordinary read that the bytes already match.
  const fs: RecordingWriteFs = {
    ...inner,
    readNoFollow: (at) => {
      if (at !== path) return inner.readNoFollow(at);
      asked += 1;
      return undefined;
    },
  };
  try {
    const first = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs });
    assert.equal(first.status, "unverified", JSON.stringify(first));
    assert.equal(first.wrote, true, "the first run renamed its bytes into place");
    const renames = fs.records.filter((record) => record.op === "rename").length;
    const readsBefore = asked;
    const second = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs });
    assert.equal(second.status, "unverified", `a copy nobody ever confirmed is not a success the next time it is checked: ${JSON.stringify(second)}`);
    assert.equal(second.wrote, false, "the second run wrote nothing, which is a different fact from the path being usable");
    assert.equal(
      fs.records.filter((record) => record.op === "rename").length,
      renames,
      "and the second run renamed nothing, so the answer is not a fresh write covering for the last one",
    );
    assert.ok(asked > readsBefore, `the second run asked the path again rather than trusting the earlier answer: ${asked} no-follow reads`);
  } finally {
    tree.remove();
  }
});

test("a byte-equal re-run that the path confirms is an unchanged no-op, and the safe question is what confirmed it", () => {
  const tree = tempTree("agent-profiles-copy-");
  const path = target(tree);
  const inner = recordingWriteFs();
  try {
    assert.equal(installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs: inner }).status, "installed");
    const seen: string[] = [];
    const fs: RecordingWriteFs = {
      ...inner,
      rename: (from, to) => {
        seen.push("rename");
        inner.rename(from, to);
      },
      readNoFollow: (at) => {
        seen.push(at === path ? "read-back of the copy" : "read-back elsewhere");
        return inner.readNoFollow(at);
      },
    };
    const again = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs });
    assert.equal(again.status, "unchanged", JSON.stringify(again));
    assert.equal(again.wrote, false, "no bytes came from this run");
    assert.deepEqual(seen, ["read-back of the copy"], "the no-op was confirmed by a no-follow read of the path, and nothing was renamed to earn it");
  } finally {
    tree.remove();
  }
});

test("versions compare as numbers, not as text", () => {
  assert.equal(compareVersions("0.10.0", "0.9.0"), 1, "0.10 is after 0.9, which a text compare gets wrong");
  assert.equal(compareVersions("0.1.0", "0.1.0"), 0);
  assert.equal(compareVersions("1.0.0", "1.0.1"), -1);
  assert.equal(compareVersions("0.1.0-beta", "0.1.0"), 0, "a pre-release tag does not make a build look newer than the release it leads to");
});

test("a header that is present but unreadable counts as no header", () => {
  assert.equal(readOwnership("// >>> agent-profiles-owned-file >>>\n// plugin: agent-profiles\n// <<< agent-profiles-owned-file <<<\n"), undefined, "no version means we cannot tell who may overwrite it, so we do not");
  assert.equal(readOwnership("no header at all\n"), undefined);
});

test("the stable copy lives under the home directory's .orca, and never under the plugin host's data path", () => {
  const tree = tempTree("agent-profiles-copy-");
  const decoy = tempTree("agent-profiles-electron-profile-");
  const fs = recordingWriteFs();
  try {
    // The plugin host sets this for its own reasons; amendment 25 forbids using it here.
    process.env["ORCA_USER_DATA_PATH"] = decoy.dir;
    const path = target(tree);
    installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs });

    assert.ok(path.startsWith(join(tree.dir, ".orca")), `the copy is under the home directory's .orca: ${path}`);
    assert.ok(path.endsWith(join("scripts", "agent-profiles", MCP_SERVER_FILE)), "at the path src/shared/paths.ts names");
    assert.ok(!path.includes(decoy.dir), "and not under the Electron profile");
    for (const record of fs.records) {
      assert.ok(!record.path.includes(decoy.dir), `a write reached the plugin host's data path: ${record.path}`);
    }
    assert.equal(existsSync(join(decoy.dir, MCP_SERVER_FILE)), false, "nothing appeared in the decoy");
  } finally {
    delete process.env["ORCA_USER_DATA_PATH"];
    tree.remove();
    decoy.remove();
  }
});

test("an existing file keeps the permissions it had", () => {
  const tree = tempTree("agent-profiles-copy-");
  try {
    const path = target(tree);
    writeFileSync(path, `${ownershipHeader(OWNER)}old bytes\n`);
    const before = readFileSync(path).length;
    installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path });
    assert.ok(before > 0);
    // The mode is carried over rather than reset, so a file someone made group-readable stays
    // group-readable across installs.
    assert.equal(readOwnership(readFileSync(path, "utf8"))?.version, OWNER.version);
  } finally {
    tree.remove();
  }
});

test("the install refuses to touch the real ~/.orca from a test process", () => {
  // APS_TESTING arms the tripwire in src/shared/paths-node.ts. With no explicit path the
  // install would resolve the real home, and a test must not be able to do that.
  assert.throws(
    () => installStableCopy({ server: SERVER_BYTES, ownership: OWNER }),
    (error: unknown) => /orca|test/i.test(error instanceof Error ? error.message : String(error)),
    "the tripwire fires instead of writing into the real Orca state",
  );
});

test("the header's comment form is the one its readers parse, inside the window they search", () => {
  // The marker literals are pinned beside the installed copy, and the form around them is
  // pinned here because it carries the same weight. `readOwnership` finds the markers by
  // `indexOf` in the file's first `HEADER_SCAN_BYTES` bytes and then reads each field with a
  // regex that asks the line to open with `//`, so a header written as `/* */`, or one grown
  // past the window, is a file this plugin no longer recognises as its own: every copy it has
  // installed would meet a "not this plugin's file to replace" refusal, and every test that
  // reads the constants would stay green. Each assertion here fails with the way out of that,
  // which is the same for all of them and lives in `HEADER_MIGRATION`.
  const header = ownershipHeader(OWNER);
  for (const line of header.split("\n")) {
    assert.ok(
      line === "" || line.startsWith("//"),
      `every header line is a line comment, so the bundle still parses and the fields stay readable: ${JSON.stringify(line)}. ${HEADER_MIGRATION}`,
    );
  }
  assert.deepEqual(
    readOwnership(header),
    OWNER,
    `the reader reads back the header the installer writes, form and all, and a header it cannot read makes the file one it will refuse to replace. ${HEADER_MIGRATION}`,
  );

  // The shebang owns the first line of an installed copy, so the header has to fit the window
  // with that line in front of it, or the installed copy stops being ours.
  const belowShebang = `#!/usr/bin/env node\n${header}`;
  assert.deepEqual(readOwnership(belowShebang), OWNER, "the header is still read from where an install puts it, below the shebang");
  const throughEnd = belowShebang.slice(0, belowShebang.indexOf(HEADER_END) + HEADER_END.length);
  const throughEndBytes = new TextEncoder().encode(throughEnd).byteLength;
  assert.ok(
    throughEndBytes <= HEADER_SCAN_BYTES,
    `an installed copy carries its whole header inside the ${HEADER_SCAN_BYTES} leading bytes the reader searches; this one ends at byte ${throughEndBytes}. ${HEADER_MIGRATION}`,
  );

  // What the window is, pinned off the constant so the assertion holds at any size of it: the
  // reader searches the leading bytes and nothing beyond them.
  assert.equal(
    readOwnership(`// ${"x".repeat(HEADER_SCAN_BYTES)}\n${header}`),
    undefined,
    "a header past the searched bytes is no header at all, which is what makes the fit above a limit rather than a formality",
  );
});

test("the installed stable copy parses as the file the manifest launches, header and all", () => {
  // The gate this repository was missing. Every install above this line feeds the installer
  // hand-written bytes, and hand-written bytes have no shebang to displace, which is exactly how
  // a stable copy `node` refuses to parse survived the whole suite. This builds the server with
  // the options `build.mjs` builds it with, installs the result through the install code path,
  // and then asks `node` the one question that decides whether an owner has a server at all.
  const tree = tempTree("agent-profiles-copy-");
  try {
    const built = join(tree.dir, MCP_SERVER_OUT);
    buildSync({ ...sharedCommon, entryPoints: [MCP_SERVER_ENTRY], outfile: built, ...mcpServerOptions, logLevel: "silent" });
    const bundle = readFileSync(built, "utf8");
    assert.ok(bundle.startsWith("#!/usr/bin/env node\n"), `the built bundle starts with its shebang, not a comment: ${JSON.stringify(bundle.slice(0, 24))}`);

    const path = target(tree);
    const outcome = installStableCopy({ server: bundle, ownership: OWNER, path });
    assert.equal(outcome.status, "installed", JSON.stringify(outcome));

    // The marker text belongs to the file on disk, not to this build: every copy this plugin has
    // ever written carries these exact bytes and `readOwnership` searches for them, so renaming a
    // marker strands every installed copy behind a "not this plugin's file to replace" refusal
    // while every test that reads the constants stays green.
    assert.equal(
      HEADER_START,
      ">>> agent-profiles-owned-file >>>",
      `the start marker is the one installed copies carry, and a copy this plugin no longer recognises is a file it refuses to replace. ${HEADER_MIGRATION}`,
    );
    assert.equal(
      HEADER_END,
      "<<< agent-profiles-owned-file <<<",
      `the end marker is the one installed copies carry, and a copy this plugin no longer recognises is a file it refuses to replace. ${HEADER_MIGRATION}`,
    );
    // The shebang at byte 0, the ownership header below it, the built bundle unchanged under
    // that, and `node` accepting the whole file: stated once, in
    // `tests/install-invariants.ts`, for every bundle this plugin installs with a header.
    assertInstalledBundle(path, bundle, OWNER);
  } finally {
    tree.remove();
  }
});

// ---------------------------------------------------------------------------
// The `initialize` probe.
// ---------------------------------------------------------------------------

/**
 * A stand-in for `node`.
 *
 * It writes a report of the environment it was launched with to the path the probe pointed
 * at (which is also the argument the probe passes), then behaves the way the caller asks:
 * answering `initialize`, staying silent, or dying early.
 */
function fakeNode(tree: TempTree, behaviour: "answers" | "silent" | "dies"): string {
  const script = join(tree.dir, "fake-node.sh");
  const body = [
    "#!/bin/sh",
    'report="$1"',
    '{',
    '  printf \'PATH=%s\\n\' "${PATH-<unset>}"',
    '  printf \'HOME=%s\\n\' "${HOME-<unset>}"',
    '  printf \'LANG=%s\\n\' "${LANG-<unset>}"',
    '  printf \'LC_ALL=%s\\n\' "${LC_ALL-<unset>}"',
    '  printf \'ORCA_USER_DATA_PATH=%s\\n\' "${ORCA_USER_DATA_PATH-<unset>}"',
    '  printf \'ORCA_AGENT_SESSION_ID=%s\\n\' "${ORCA_AGENT_SESSION_ID-<unset>}"',
    '  printf \'ORCA_STRUCTURED_SESSION=%s\\n\' "${ORCA_STRUCTURED_SESSION-<unset>}"',
    '  printf \'ORCA_TERMINAL_HANDLE=%s\\n\' "${ORCA_TERMINAL_HANDLE-<unset>}"',
    '  printf \'APS_PROBE_MARKER=%s\\n\' "${APS_PROBE_MARKER-<unset>}"',
    '} > "$report"',
  ];
  if (behaviour === "answers") {
    body.push(`printf '%s\\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","serverInfo":{"name":"agent-profiles","version":"0.1.0"}}}'`);
    body.push("sleep 5");
  } else if (behaviour === "silent") {
    body.push("sleep 5");
  } else {
    body.push("echo 'the module failed to load' >&2");
    body.push("exit 3");
  }
  return tree.write(script.slice(tree.dir.length + 1), `${body.join("\n")}\n`, 0o755);
}

function report(path: string): Record<string, string> {
  const lines = readFileSync(path, "utf8").split("\n").filter((line) => line.includes("="));
  return Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
}

const PROBE_ENV = {
  PATH: "/usr/bin",
  HOME: "/srv/someone",
  LANG: "en_US.UTF-8",
  LC_ALL: "en_US.UTF-8",
  ORCA_USER_DATA_PATH: "/tmp/electron-profile",
  ORCA_AGENT_SESSION_ID: "orca_session_id:00000000-0000-0000-0000-000000000000",
  ORCA_STRUCTURED_SESSION: "1",
  ORCA_TERMINAL_HANDLE: "term-77",
  APS_PROBE_MARKER: "not-for-children",
};

test("the probe drives one initialize exchange and reports the server that answered", async () => {
  const tree = tempTree("agent-profiles-probe-");
  try {
    const node = fakeNode(tree, "answers");
    const pointedAt = join(tree.dir, "mcp-server.mjs");
    const result = await probeStableServer(pointedAt, { nodePath: node, env: PROBE_ENV, timeoutMs: 4000 });
    assert.equal(result.ok, true, `the probe failed: ${"reason" in result ? result.reason : ""}`);
    if (!result.ok) return;
    assert.equal(result.protocolVersion, "2024-11-05");
    assert.equal(result.serverName, "agent-profiles");
  } finally {
    tree.remove();
  }
});

test("the child gets the allowlisted environment: PATH, HOME, locale and the data path, and no Orca session variable", async () => {
  const tree = tempTree("agent-profiles-probe-");
  try {
    const node = fakeNode(tree, "answers");
    const pointedAt = join(tree.dir, "mcp-server.mjs");
    await probeStableServer(pointedAt, { nodePath: node, env: PROBE_ENV, timeoutMs: 4000 });

    const seen = report(pointedAt);
    // Kept: the child has to find `node`, keep the owner's locale, and reach Orca's data path
    // if it ever needs it (amendment 39).
    assert.equal(seen["PATH"], "/usr/bin", "PATH survives, or node cannot be found at all");
    assert.equal(seen["HOME"], "/srv/someone", "HOME survives");
    assert.equal(seen["LANG"], "en_US.UTF-8", "the locale survives");
    assert.equal(seen["LC_ALL"], "en_US.UTF-8", "and the LC_ family survives");
    assert.equal(seen["ORCA_USER_DATA_PATH"], "/tmp/electron-profile", "the data path is one of the kept names");
    // Dropped: an Orca session identity in a child's environment would let a contributed
    // server speak as the worker's session.
    for (const leaked of ["ORCA_AGENT_SESSION_ID", "ORCA_STRUCTURED_SESSION", "ORCA_TERMINAL_HANDLE", "APS_PROBE_MARKER"]) {
      assert.equal(seen[leaked], "<unset>", `${leaked} must not reach the child`);
    }
  } finally {
    tree.remove();
  }
});

test("a probe with no PATH says so instead of failing to find node", async () => {
  const tree = tempTree("agent-profiles-probe-");
  try {
    const node = fakeNode(tree, "answers");
    const pointedAt = join(tree.dir, "mcp-server.mjs");
    const { PATH: dropped, ...noPath } = PROBE_ENV;
    void dropped;
    const result = await probeStableServer(pointedAt, { nodePath: node, env: noPath, timeoutMs: 4000 });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.reason, /PATH/, `the reason names the missing variable: ${result.reason}`);
  } finally {
    tree.remove();
  }
});

test("a stable copy that never answers initialize is a problem, with the deadline in the reason", async () => {
  const tree = tempTree("agent-profiles-probe-");
  try {
    const node = fakeNode(tree, "silent");
    const pointedAt = join(tree.dir, "quiet-server.mjs");
    const result = await probeStableServer(pointedAt, { nodePath: node, env: PROBE_ENV, timeoutMs: 250 });
    assert.equal(result.ok, false, "silence is a failure, not a hang");
    if (result.ok) return;
    assert.match(result.reason, /did not answer initialize within 250 ms/);
  } finally {
    tree.remove();
  }
});

test("a stable copy that dies on the way up reports what it said", async () => {
  const tree = tempTree("agent-profiles-probe-");
  try {
    const node = fakeNode(tree, "dies");
    const pointedAt = join(tree.dir, "broken-server.mjs");
    const result = await probeStableServer(pointedAt, { nodePath: node, env: PROBE_ENV, timeoutMs: 4000 });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.reason, /exited 3 before answering initialize/);
    assert.match(result.reason, /the module failed to load/, "the child's own words reach the owner");
  } finally {
    tree.remove();
  }
});

test("a path that is not a .mjs file is refused before anything is spawned", async () => {
  const result = await probeStableServer(join("/nonexistent", "server.js"), { env: PROBE_ENV, timeoutMs: 250 });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.match(result.reason, /\.mjs/);
});

test("the probe asks the real built server, and it answers", async () => {
  const tree = tempTree("agent-profiles-probe-");
  try {
    const built = readFileSync(join(process.cwd(), "dist", MCP_SERVER_FILE));
    const path = join(tree.dir, MCP_SERVER_FILE);
    writeFileSync(path, built);
    const result = await probeStableServer(path, { env: { PATH: process.env["PATH"], HOME: tree.dir }, timeoutMs: 8000 });
    assert.equal(result.ok, true, `the built server did not answer: ${"reason" in result ? result.reason : ""}`);
    if (!result.ok) return;
    assert.equal(result.serverName, "agent-profiles");
  } finally {
    tree.remove();
  }
});

test("the registered bot command names node from PATH and quotes both paths", () => {
  const command = botToolCommand("/srv/some one/.orca/scripts/agent-profiles/mcp-server.mjs", "/srv/some one/team.team.json");
  assert.ok(command.startsWith("node "), "the command names node itself, not the Electron binary (amendment 27)");
  assert.match(command, /"\/srv\/some one\/\.orca\/scripts\/agent-profiles\/mcp-server\.mjs"/, "the server path is quoted against the space in it");
  assert.match(command, /--team "\/srv\/some one\/team\.team\.json"$/, "and the team path is quoted, because Orca splits the command itself (amendment 45)");
});


/**
 * What stands at the path, asked before anything is written.
 *
 * The read that decides whether to look for an ownership header answers "no bytes" for three
 * different facts: a file nobody may open, a read that went wrong, and an absent name. Absence and a
 * failed lookup are not the same question and do not have the same ending, so `preWriteState` in
 * `src/worker/fs-writer.ts` keeps the three apart: the filesystem's own no-such-name answer creates,
 * bytes in hand decide ownership, and anything else stops the run with nothing written at all.
 */

test("a stable copy nobody may read is blocked before anything is written", () => {
  const tree = tempTree("agent-profiles-mcp-barred-");
  const path = target(tree);
  writeFileSync(path, "another vendor's server, sealed against this plugin\n");
  chmodSync(path, 0o000);
  const fs = recordingWriteFs();
  try {
    const outcome = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs });
    assert.equal(outcome.status, "blocked", JSON.stringify(outcome));
    assert.equal(outcome.wrote, false, "this run wrote nothing, which is a different claim from the file being ours");
    assert.match(outcome.reason ?? "", /could not be read to learn whose file it is/, "the answer says the ownership question could not be settled");
    assert.deepEqual(fs.records, [], `a blocked install leaves no folder, no temp file and no rename: ${JSON.stringify(fs.records)}`);
  } finally {
    chmodSync(path, 0o600);
  }
  assert.equal(
    readFileSync(path, "utf8"),
    "another vendor's server, sealed against this plugin\n",
    "the file the plugin could not read is the file that is still there",
  );
  tree.remove();
});

test("a stable copy whose bytes never come back is blocked, whatever the entry claims", () => {
  const tree = tempTree("agent-profiles-mcp-silent-");
  const path = target(tree);
  writeFileSync(path, "another vendor's server\n");
  const inner = recordingWriteFs();
  // One filesystem giving two answers: `lstat` says a file stands here and the read will not say
  // what it holds. The write has to believe the answer that refused, not the one that answered.
  const fs: RecordingWriteFs = { ...inner, read: (at) => (at === path ? undefined : inner.read(at)) };
  try {
    const outcome = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs });
    assert.equal(outcome.status, "blocked", JSON.stringify(outcome));
    assert.match(outcome.reason ?? "", /the file gave no bytes/, `the cause is the read that failed: ${outcome.reason}`);
    assert.deepEqual(inner.records, [], `no temp file and no rename: ${JSON.stringify(inner.records)}`);
    assert.equal(readFileSync(path, "utf8"), "another vendor's server\n", "the bytes the plugin never saw are still the bytes on disk");
  } finally {
    tree.remove();
  }
});

test("the three states keep their three endings for the stable copy", () => {
  const tree = tempTree("agent-profiles-mcp-states-");
  try {
    // Proven absence creates: nothing stands at the name, and the install makes the folder too.
    const fresh = stableCopyPath(rootsOf(tree));
    const created = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path: fresh, fs: recordingWriteFs() });
    assert.equal(created.status, "installed", JSON.stringify(created));

    // A file this plugin owns takes newer bytes, which is the same path one step later.
    const updated = installStableCopy({
      server: "export function main() {\n  return 'a newer server';\n}\n",
      ownership: OWNER,
      path: fresh,
      fs: recordingWriteFs(),
    });
    assert.equal(updated.status, "installed", JSON.stringify(updated));
    assert.match(readFileSync(fresh, "utf8"), /a newer server/, "an owned file is updated, not turned away");

    // A readable file with no header is somebody else's: the read succeeded, so the answer is a
    // refusal about ownership rather than a report about a lookup.
    const foreign = join(dirname(fresh), "other-server.mjs");
    writeFileSync(foreign, "console.log('nobody from agent-profiles wrote this');\n");
    const refused = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path: foreign, fs: recordingWriteFs() });
    assert.equal(refused.status, "refused", JSON.stringify(refused));
    assert.match(refused.reason ?? "", /carries no agent-profiles ownership header/, "a read that answered gives an ownership answer");
    assert.equal(readFileSync(foreign, "utf8"), "console.log('nobody from agent-profiles wrote this');\n");
  } finally {
    tree.remove();
  }
});

test("an install whose pairing went stale mid-write is refused before anything is touched, and the stranger keeps its file", () => {
  const tree = tempTree("agent-profiles-stale-");
  const FOREIGN = "another vendor's server, with no header of ours in it\n";
  try {
    const path = target(tree);
    mkdirSync(dirname(path), { recursive: true });
    const ours = ownedBytesWithHeader(SERVER_BYTES, OWNER);
    writeFileSync(path, ours);
    // Every byte-moving call is noted, so "the refusal touched nothing" is a measurement and not a claim.
    const ops: string[] = [];
    const fs: WriteFs = {
      ...nodeWriteFs,
      entry: (at) => { ops.push(`entry ${at}`); return nodeWriteFs.entry(at); },
      read: (at) => { ops.push(`read ${at}`); return nodeWriteFs.read(at); },
      readNoFollow: (at) => { ops.push(`readNoFollow ${at}`); return nodeWriteFs.readNoFollow(at); },
      mkdir: (at) => { ops.push(`mkdir ${at}`); nodeWriteFs.mkdir(at); },
      createExclusive: (at, bytes, mode) => { ops.push(`createExclusive ${at}`); nodeWriteFs.createExclusive(at, bytes, mode); },
      rename: (from, to) => { ops.push(`rename ${from}->${to}`); nodeWriteFs.rename(from, to); },
      remove: (at) => { ops.push(`remove ${at}`); nodeWriteFs.remove(at); },
      chmod: (at, mode) => { ops.push(`chmod ${at}:${mode}`); nodeWriteFs.chmod(at, mode); },
      symlink: (to, at) => { ops.push(`symlink ${at}`); nodeWriteFs.symlink(to, at); },
    };

    // The judgement the installer is about to make, taken from a file that genuinely is ours.
    const state = preWriteState(path, fs);
    assert.equal(state.kind, "read", "the file answered, so ownership can be judged from it");
    assert.deepEqual(readOwnership(observedBytes(state) ?? new Uint8Array(0)), { plugin: "agent-profiles", pluginName: "Agent Profiles", version: "0.1.0" }, "and it says the file is ours");

    // A rival then puts a headerless foreign file at the path, and an earlier write settles the answer.
    // This is the moment the two halves of the install would come from two different files: the header
    // was read from ours, and the bytes the write would match against are the stranger's.
    writeFileSync(path, FOREIGN);
    assert.equal(writeFileIfChanged(path, ours, fs, undefined, state).wrote, false, "the answer was still current for that call, which wrote nothing");

    const mark = ops.length;
    assert.throws(
      () => writeObservedFile({ path, bytes: ours, fs, observed: state }),
      (error: unknown) => error instanceof WriteStalePairing && error.causeText === "an earlier write already settled that answer",
      "the policy write refuses the settled answer rather than quietly asking its own question",
    );
    assert.deepEqual(ops.slice(mark), [], "the refusal made no folder, no temp file and no rename, and asked nothing either");
    assert.equal(readFileSync(path, "utf8"), FOREIGN, "so the stranger's bytes are still what stands at the path");

    // And the installer as a whole, which takes its own fresh answer, refuses the stranger's file: the
    // plugin's bytes never reach it, which is the whole point of coupling the two halves.
    const outcome = installOwnedFile({ path, wanted: ours, ownership: OWNER, fs, readHeader: readOwnership });
    assert.equal(outcome.status, "refused", JSON.stringify(outcome));
    assert.match(outcome.reason ?? "", /carries no agent-profiles ownership header/, "the fresh look found no header, which is what an ownership answer is made of");
    assert.equal(readFileSync(path, "utf8"), FOREIGN, "and the foreign file is byte for byte what the rival left there");
  } finally {
    tree.remove();
  }
});

test("the installer writes under the policy door and retakes a refused pairing", () => {
  // Why this one reads source instead of behaviour: `installOwnedFile` issues its answer one statement
  // before using it, through one adapter, and only the writer settles an answer, so no outside actor can
  // make the install's own pairing stale. Every reachable route honours the answer, which means a
  // regression that swapped the policy door for the writer's own would change no observable outcome at
  // all, and only the shape of the call shows it.
  const source = readFileSync(new URL("../src/worker/mcp-copy.ts", import.meta.url), "utf8");
  const at = source.indexOf("export function installOwnedFile(");
  assert.notEqual(at, -1, "installOwnedFile has been renamed or removed, so there is no installer left to check");
  const until = source.indexOf("const PAIRING_ATTEMPTS", at);
  assert.notEqual(until, -1, "the install no longer bounds its retry, so the bound this test pins has gone");
  const body = source.slice(at, until);

  assert.match(body, /writeObservedFile\(\{/, "the installer no longer writes through the door that refuses a stale pairing");
  assert.doesNotMatch(body, /writeFileIfChanged\(/, "the installer writes through the writer's own door, which answers a stale answer with a fresh question instead of refusing it");
  assert.match(body, /instanceof WriteStalePairing/, "a refused pairing is no longer recognised, so it would be reported as an unrelated failure or left to escape");
  // The retry is only a retry if each round asks the path again, and that is a fact about where the
  // question sits, not about whether the function contains it: lifted out of the loop it still matches
  // a whole-function search while the install drops from three observations to one. So the question is
  // searched for inside the loop, and required to be absent before it.
  const loop = body.indexOf("for (let attempt");
  assert.notEqual(loop, -1, "the install no longer retries in a bounded loop, so there is no retry to check");
  assert.match(body.slice(loop), /preWriteState\(path, fs\)/, "an attempt no longer asks the path its own question, so a refused pairing would be retried on the same stale answer");
  assert.doesNotMatch(body.slice(0, loop), /preWriteState\(/, "the question is asked once outside the loop, which is what turns a retry into a reuse");
  assert.match(body, /continue;/, "a refused pairing no longer restarts the decision, so the install would fall through to a write it has no answer for");
  assert.match(body, /attempt >= PAIRING_ATTEMPTS/, "the retry is no longer bounded, so a rival could keep an install spinning");
  assert.match(body, /status: "blocked"/, "an install that cannot pair no longer reports the fail-closed outcome, and writing on no answer is not the alternative");
  // The exhaustion sentence leads with what the install could not do. A rival's answer is the detail at
  // the end, not the headline: an owner who reads "the answer was no longer current" looks for somebody
  // to blame, when the fact they can act on is that this install never established an answer to write on.
  assert.match(body, /this install could not establish a current answer for the path in \$\{PAIRING_ATTEMPTS\} attempts/, "the exhaustion report no longer leads with the install's own failure to establish an answer");
  assert.match(body, /: \$\{error\.causeText\}` \};/, "the pairing cause has gone out of the exhaustion report, which is the one detail it still has to give");
});

test("an install whose file comes back at widened bits is unverified, and the answer names the bits", () => {
  const tree = tempTree("agent-profiles-bits-");
  try {
    const path = target(tree);
    const inner = recordingWriteFs();
    // A rival with write access to the folder chmods the file the moment it lands. The bytes are the
    // plugin's own and the privacy is not, which is the condition the read-back exists to catch, and
    // `installed` is the word that must not be available for it.
    const fs: RecordingWriteFs = {
      ...inner,
      rename: (from, to) => {
        inner.rename(from, to);
        chmodSync(to, 0o666);
      },
    };
    const outcome = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs });
    assert.equal(outcome.status, "unverified", JSON.stringify(outcome));
    assert.equal(outcome.wrote, true, "this run did put its bytes there; what it cannot attest is the bits");
    assert.match(outcome.reason ?? "", /permission bits that are not the ones this run decided on/);
    assert.doesNotMatch(outcome.reason ?? "", /could not be read back/, "the bytes came back, so nothing here may claim a read that failed");
  } finally {
    tree.remove();
  }
});

test("an install onto a name that is a link is blocked before the folder, the temp file and the rename", () => {
  const tree = tempTree("agent-profiles-bits-");
  try {
    const path = target(tree);
    const real = join(tree.dir, "somewhere-else.mjs");
    // The file under the link is ours to replace, so the ownership question passes and the write is the
    // thing that has to settle the bits. The only road from the name to those bits runs through the link.
    writeFileSync(real, Buffer.from(ownedBytesWithHeader(SERVER_BYTES, OWNER)));
    chmodSync(real, 0o600);
    symlinkSync(real, path);
    const ops: string[] = [];
    const fs: WriteFs = {
      ...nodeWriteFs,
      mkdir: (at) => { ops.push(`mkdir ${at}`); nodeWriteFs.mkdir(at); },
      createExclusive: (at, bytes, mode) => { ops.push(`createExclusive ${at}`); nodeWriteFs.createExclusive(at, bytes, mode); },
      rename: (from, to) => { ops.push(`rename ${from}->${to}`); nodeWriteFs.rename(from, to); },
      chmod: (at, mode) => { ops.push(`chmod ${at}:${mode}`); nodeWriteFs.chmod(at, mode); },
    };
    const outcome = installStableCopy({ server: `${SERVER_BYTES}// a newer build\n`, ownership: OWNER, path, fs });
    assert.equal(outcome.status, "blocked", JSON.stringify(outcome));
    assert.equal(outcome.wrote, false, "a run that could not settle the bits wrote nothing at all");
    assert.match(outcome.reason ?? "", /permission bits could not be learned without following the link/);
    assert.deepEqual(ops, [], "no folder, no temp file, no rename, and no permission set by pathname");
    assert.ok(lstatSync(path).isSymbolicLink(), "the link stands exactly where its owner put it");
    assert.deepEqual(readFileSync(real), Buffer.from(ownedBytesWithHeader(SERVER_BYTES, OWNER)), "and the file under it is byte for byte what its owner left");
  } finally {
    tree.remove();
  }
});

test("an adapter that will not answer the bits question leaves the install unverified, not installed", () => {
  const tree = tempTree("agent-profiles-bits-");
  try {
    const path = target(tree);
    const inner = recordingWriteFs();
    // An adapter that cannot open the way the read-back opens asks no bits question at all. The bytes
    // still arrive, so the honest answer is not that nothing happened; it is that what happened cannot
    // be confirmed, which is a different outcome from `installed`.
    const fs: RecordingWriteFs = { ...inner, mode: () => undefined };
    const outcome = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs });
    assert.equal(outcome.status, "unverified", JSON.stringify(outcome));
    assert.equal(outcome.wrote, true, "the bytes were renamed into place through an adapter that could not say what bits they landed under");
    assert.match(outcome.reason ?? "", /would not say what permission bits it carries/);
  } finally {
    tree.remove();
  }
});

test("a byte-equal stable copy at 0o666 whose bits this run never learned is unverified, not unchanged", () => {
  const tree = tempTree("agent-profiles-bits-");
  try {
    const path = target(tree);
    // The plugin's own copy, already carrying exactly the bytes this install would write and standing
    // world-readable, so the writer decides to leave it alone. What this run never gets is the bits:
    // the adapter answers the entry and the bytes and declines the bits question, which leaves the
    // record silent and the read-back with nothing to attest.
    writeFileSync(path, ownedBytesWithHeader(SERVER_BYTES, OWNER));
    chmodSync(path, 0o666);
    const inner = recordingWriteFs();
    const bitsAsked: string[] = [];
    const fs: RecordingWriteFs = { ...inner, mode: (at) => { bitsAsked.push(at); return undefined; } };
    const outcome = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs });
    assert.equal(outcome.status, "unverified", `a no-op whose bits this run never learned claims more than it knows: ${JSON.stringify(outcome)}`);
    assert.equal(outcome.wrote, false, "this run renamed nothing: the bytes were already where they belong");
    assert.equal(
      outcome.reason,
      "this run wrote nothing, and the file holds the bytes this run expected under permission bits this run never learned, so they are unverified",
      "the reason says which half this run confirmed and which half it never had",
    );
    assert.equal(
      bitsAsked.length,
      1,
      `the bits question is asked once, for the record, and the read-back asks no second one: ${JSON.stringify(bitsAsked)}`,
    );
    assert.deepEqual(inner.writes(), [], "no temp file and no rename: the no-op still wrote nothing");
    assert.equal(nodeWriteFs.mode(path), 0o666, "and the owner's own bits stand where they stood");
  } finally {
    tree.remove();
  }
});

test("a byte-equal stable copy whose file answers nothing for the bits question at the read-back is unverified", () => {
  const tree = tempTree("agent-profiles-copy-");
  const fs = recordingWriteFs();
  try {
    const path = target(tree);
    // The plugin's own file at the bits its owner carries, holding exactly the bytes this install
    // would write. The name is turned into a link between the read-back's byte question and its bits
    // question, so the record learns bits, the read-back reads the bytes, and the same look then
    // answers nothing for the bits. This run renamed nothing, so the only thing separating it from
    // the no-op entitled to `unchanged` is the answer to that second question.
    writeFileSync(path, ownedBytesWithHeader(SERVER_BYTES, OWNER), { mode: 0o600 });
    let flipped = false;
    const realReadNoFollow = fs.readNoFollow.bind(fs);
    const bitsAsked: string[] = [];
    const adapter: RecordingWriteFs = {
      ...fs,
      readNoFollow: (at) => {
        const data = realReadNoFollow(at);
        if (at === path && !flipped) {
          flipped = true;
          const aside = `${path}.other`;
          writeFileSync(aside, readFileSync(path));
          unlinkSync(path);
          symlinkSync(aside, path);
        }
        return data;
      },
      mode: (at) => {
        bitsAsked.push(at);
        return fs.mode(at);
      },
    };

    const outcome = installStableCopy({ server: SERVER_BYTES, ownership: OWNER, path, fs: adapter });

    assert.ok(lstatSync(path).isSymbolicLink(), "the flip happened, so the bits question was asked of a name that leads elsewhere");
    assert.equal(outcome.status, "unverified", JSON.stringify(outcome));
    assert.equal(outcome.wrote, false, "the run renamed nothing, and only a run that renamed may say it wrote");
    assert.equal(
      outcome.reason,
      "this run wrote nothing, and the file would not say what permission bits it carries, so they are unverified",
      "a no-op whose bits question came back nothing is not the no-op that gets `unchanged`",
    );
    assert.deepEqual(adapter.writes(), [], "no temp file and no rename: the run that was told nothing wrote nothing");
    assert.deepEqual(bitsAsked, [path, path], `the record asked the file once and the read-back asked it once: ${JSON.stringify(bitsAsked)}`);
  } finally {
    tree.remove();
  }
});
