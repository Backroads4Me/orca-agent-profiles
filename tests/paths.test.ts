// Path resolution, and the split that keeps it loadable.
//
// Two modules answer one question, and which one a caller may import is a build
// constraint rather than a style choice: `build.mjs` bundles the components panel and the
// custom editor for `platform: browser`, so a `node:` import in the shared module fails
// those bundles while the worker still builds. The tests below hold that line, because
// nothing else notices until a panel build breaks in a later slice.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import {
  isRelativeFolderPath,
  MCP_SERVER_FILE,
  MCP_SERVER_MAIN_EXPORT,
  MCP_SERVER_SEGMENTS,
  ORCA_ROOT_DIR_NAME,
  slugSegment,
  STABLE_COPY_DIR_SEGMENTS,
  STABLE_COPY_SEGMENTS,
  stableCopyDir,
  stableServerPath,
  teamFileName,
  TEAM_FILE_SUFFIX,
  type PathRoots,
} from "../src/shared/paths.ts";
import {
  assertTestSafePath,
  defaultRoots,
  protectedRoots,
  resolveStableCopyDir,
  resolveStableServerPath,
  TESTING_ENVIRONMENT_VARIABLE,
} from "../src/shared/paths-node.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** Run a function with the testing tripwire switched on, then put the environment back. */
function withTesting<T>(body: () => T): T {
  const had = Object.hasOwn(process.env, TESTING_ENVIRONMENT_VARIABLE);
  const previous = process.env[TESTING_ENVIRONMENT_VARIABLE];
  process.env[TESTING_ENVIRONMENT_VARIABLE] = "1";
  try {
    return body();
  } finally {
    if (had) process.env[TESTING_ENVIRONMENT_VARIABLE] = previous;
    else delete process.env[TESTING_ENVIRONMENT_VARIABLE];
  }
}

/** The same, with the tripwire switched off. */
function withoutTesting<T>(body: () => T): T {
  const had = Object.hasOwn(process.env, TESTING_ENVIRONMENT_VARIABLE);
  const previous = process.env[TESTING_ENVIRONMENT_VARIABLE];
  delete process.env[TESTING_ENVIRONMENT_VARIABLE];
  try {
    return body();
  } finally {
    if (had) process.env[TESTING_ENVIRONMENT_VARIABLE] = previous;
  }
}

// ---------------------------------------------------------------- the browser-safe half

test("the modules the panel and the editor import name no Node built-in", () => {
  // The panel and the custom editor are bundled for `platform: browser`; a `node:` import
  // in anything they can reach fails those builds, and the worker build never notices.
  for (const file of ["src/shared/paths.ts", "src/shared/schema.ts", "src/shared/presets.ts"]) {
    const source = readFileSync(join(repoRoot, file), "utf8");
    // Only an import counts: the header comment names the built-ins it is forbidden to use.
    assert.ok(!/(?:^|[^A-Za-z])(?:import|export)\b[^;\n]*["']node:[^"']*["']/.test(source), `${file} must not import a Node built-in: it is reachable from a browser bundle`);
    assert.ok(!/^\s*(?:import|export)[^\n]*from\s+["'][a-z]["']?\//m.test(source), `${file} must not reach for an absolute module`);
    assert.ok(!/\brequire\(/.test(source), `${file} must not use require`);
  }
  // The other half is the one allowed to, and the scan above is only worth running because it does.
  const nodeSource = readFileSync(join(repoRoot, "src/shared/paths-node.ts"), "utf8");
  assert.match(nodeSource, /from "node:os"/, "the Node half is where os.homedir lives");
  assert.match(nodeSource, /from "node:path"/, "and where node:path lives");
});

test("the stable copy's location is one set of segments, spelled the same two ways", () => {
  assert.deepEqual([...STABLE_COPY_DIR_SEGMENTS], [ORCA_ROOT_DIR_NAME, ...STABLE_COPY_SEGMENTS]);
  assert.deepEqual([...MCP_SERVER_SEGMENTS], [ORCA_ROOT_DIR_NAME, ...STABLE_COPY_SEGMENTS, MCP_SERVER_FILE]);
  assert.equal(MCP_SERVER_MAIN_EXPORT, "main");
});

test("the stable copy resolves under the Orca root it is handed", () => {
  const roots: PathRoots = { home: "/tmp/home", orcaRoot: "/tmp/home/.orca" };
  assert.equal(stableCopyDir(roots), "/tmp/home/.orca/scripts/agent-profiles");
  assert.equal(stableServerPath(roots), "/tmp/home/.orca/scripts/agent-profiles/mcp-server.mjs");
  assert.ok(stableServerPath(roots).startsWith(stableCopyDir(roots)), "the server lives inside the stable copy folder");
});

test("a root already carrying a trailing separator does not double it", () => {
  assert.equal(stableCopyDir({ home: "/tmp/home", orcaRoot: "/tmp/home/.orca/" }), "/tmp/home/.orca/scripts/agent-profiles");
});

// ---------------------------------------------------------------- names from data

test("a team name becomes one safe file-name segment (amendment 7)", () => {
  assert.equal(slugSegment("Local-first Dev Team"), "local-first-dev-team");
  assert.equal(slugSegment("  Spaces  Everywhere  "), "spaces-everywhere");
  assert.equal(slugSegment("Mixed Case & Symbols!"), "mixed-case-symbols");
  assert.equal(slugSegment("...leading dots stripped..."), "leading-dots-stripped");
  assert.equal(slugSegment("a".repeat(80)).length, 64, "a segment stays short enough for a folder name");
  for (const unusable of ["", "   ", "!!!", "???", "###", "-"]) {
    assert.equal(slugSegment(unusable), "", `${JSON.stringify(unusable)} carries nothing usable`);
  }
});

test("a team file name is the slug with the suffix the custom editor opens on", () => {
  assert.equal(teamFileName("Local first team"), `local-first-team${TEAM_FILE_SUFFIX}`);
  assert.equal(TEAM_FILE_SUFFIX, ".team.json");
  assert.equal(teamFileName("!!!"), "", "a name with nothing to slug names no file");
});

test("only a path inside the repository is a folder a member may change", () => {
  for (const relative of ["src/", "docs", "a/b", "./src", "src/deep/nested", "a-b_c.d"]) {
    assert.equal(isRelativeFolderPath(relative), true, `${relative} is inside the repository`);
  }
  for (const outside of ["", "   ", ".", "./", "/etc/passwd", "~/notes", "\\\\server\\share", "../outside", "src/../..", "D:\\Windows\\system32", "c:/windows"]) {
    assert.equal(isRelativeFolderPath(outside), false, `${JSON.stringify(outside)} leaves the repository`);
  }
});

// ---------------------------------------------------------------- the Node half

test("the default roots are the home directory and the Orca folder inside it", () => {
  const roots = defaultRoots();
  assert.equal(roots.home, homedir());
  assert.equal(roots.orcaRoot, join(homedir(), ORCA_ROOT_DIR_NAME));
});

test("an injected root resolves the stable copy inside the caller's own directory", () => {
  const tree = tempTree("agent-profiles-roots-");
  try {
    const orcaRoot = join(tree.dir, "orca-state");
    assert.equal(resolveStableCopyDir({ orcaRoot }), join(orcaRoot, "scripts", "agent-profiles").replace(/\\/g, "/"));
    assert.equal(resolveStableServerPath({ orcaRoot }), join(orcaRoot, "scripts", "agent-profiles", MCP_SERVER_FILE).replace(/\\/g, "/"));
  } finally {
    tree.remove();
  }
});

test("with the tripwire up, resolving the real stable copy is refused and a temp one is not", () => {
  withTesting(() => {
    assert.throws(() => resolveStableCopyDir(), /APS_TESTING is set.*live host folder/s, "a test that forgot to inject roots is stopped at the resolution");
    assert.throws(() => resolveStableServerPath(), /APS_TESTING is set/);

    const tree = tempTree("agent-profiles-tripwire-");
    try {
      const orcaRoot = join(tree.dir, "orca-state");
      assert.equal(resolveStableCopyDir({ orcaRoot, home: tree.dir }).length > 0, true, "an injected temp root is fine");
      assert.ok(!existsSync(orcaRoot), "resolving names a folder without creating anything");
    } finally {
      tree.remove();
    }
  });
});

test("with the tripwire down, the same resolution answers normally", () => {
  withoutTesting(() => {
    assert.equal(resolveStableCopyDir(), join(homedir(), ORCA_ROOT_DIR_NAME, "scripts", "agent-profiles").replace(/\\/g, "/"));
  });
});

test("the tripwire guards Orca's state, the appimage install and the Electron profile", () => {
  const home = homedir();
  const roots = protectedRoots();
  for (const expected of [join(home, ".orca"), join(home, ".cache", "orca"), join(home, ".config", "orca")]) {
    assert.ok(roots.includes(expected), `${expected} is protected: ${JSON.stringify(roots)}`);
  }

  withTesting(() => {
    assert.throws(() => assertTestSafePath(join(home, ".orca", "bots", "someone", "SOUL.md")), /live host folder/, "a bot folder is off limits");
    assert.throws(() => assertTestSafePath(join(home, ".cache", "orca", "appimage", "abc", "resources")), /live host folder/, "the running install is off limits");
    assert.doesNotThrow(() => assertTestSafePath(join(home, ".cache", "orca-other", "file")), "a folder that merely shares a prefix is not protected");
    assert.doesNotThrow(() => assertTestSafePath(join(home, ".orcafiles")), "nor is a name that starts with the protected one");
  });
  withoutTesting(() => {
    assert.equal(assertTestSafePath(join(home, ".orca", "scripts")), join(home, ".orca", "scripts"), "outside a test the guard stands down");
  });
});

test("ORCA_USER_DATA_PATH is protected too, and is never where the stable copy goes (amendment 25)", () => {
  const tree = tempTree("agent-profiles-userdata-");
  const had = Object.hasOwn(process.env, "ORCA_USER_DATA_PATH");
  const previous = process.env["ORCA_USER_DATA_PATH"];
  process.env["ORCA_USER_DATA_PATH"] = tree.dir;
  try {
    assert.ok(protectedRoots().includes(tree.dir), "the Electron profile directory is protected while it is named");
    withTesting(() => assert.throws(() => assertTestSafePath(join(tree.dir, "plugin-data")), /live host folder/));
    // The stable copy never follows that variable, which is the mistake amendment 25 forbids.
    const stable = resolveStableCopyDir({ orcaRoot: join(homedir(), ORCA_ROOT_DIR_NAME) });
    assert.ok(!stable.startsWith(tree.dir), `${stable} must not sit in the Electron profile`);
    assert.match(stable, /\.orca\/scripts\/agent-profiles$/);
  } finally {
    if (had) process.env["ORCA_USER_DATA_PATH"] = previous;
    else delete process.env["ORCA_USER_DATA_PATH"];
    tree.remove();
  }
});
