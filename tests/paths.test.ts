// Path resolution, and the split that keeps it loadable.
//
// Two modules answer one question, and which one a caller may import is a build
// constraint rather than a style choice: `build.mjs` bundles the components panel and the
// custom editor for `platform: browser`, so a `node:` import in the shared module fails
// those bundles while the worker still builds. The tests below hold that line, because
// nothing else notices until a panel build breaks in a later slice.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { buildSync } from "esbuild";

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

/**
 * The shared modules the panel and the custom editor can reach: everything in
 * `src/shared` but the Node half, read from the folder so a new module cannot land
 * there and quietly escape the browser check below.
 */
function browserReachableSharedModules(): string[] {
  return readdirSync(join(repoRoot, "src/shared"))
    .filter((name) => name.endsWith(".ts") && name !== "paths-node.ts")
    .sort();
}

/** The esbuild call `build.mjs` makes for the panel and the editor, run in memory. */
function browserBundleOptions(contents: string): Parameters<typeof buildSync>[0] {
  return {
    stdin: { contents, resolveDir: repoRoot, sourcefile: "browser-safety-probe.ts", loader: "ts" },
    bundle: true,
    platform: "browser",
    format: "esm",
    write: false,
    external: ["orca", "orca/*"],
    logLevel: "silent",
  };
}

test("the modules the panel and the editor reach build for the browser", () => {
  // `build.mjs` bundles the components panel and the custom editor for
  // `platform: browser`, so one Node import anywhere they can reach fails both bundles
  // while the worker build keeps passing and the break surfaces a slice late. This runs
  // that same build in memory, so the check is the build and not a regex about it: a
  // multiline `import { homedir } from "node:os"`, a bare `"fs"`, `"fs/promises"` and an
  // absolute specifier all fail here, which is what an import pattern cannot promise.
  const shared = browserReachableSharedModules();
  assert.deepEqual(
    shared,
    ["paths.ts", "presets.ts", "schema.ts"],
    "every module in src/shared except the Node half is browser-reachable; a new one belongs in this check",
  );
  const entry = shared.map((module) => `export * from "./src/shared/${module}";`).join("\n");

  let bundle: string;
  try {
    const outputs = buildSync(browserBundleOptions(entry)).outputFiles ?? [];
    assert.equal(outputs.length, 1, "the shared modules must bundle to one file");
    bundle = outputs[0]?.text ?? "";
  } catch (error) {
    const detail =
      error !== null && typeof error === "object" && "errors" in error
        ? JSON.stringify((error as { errors?: { text: string }[] }).errors)
        : String(error);
    assert.fail(`the panel and the editor cannot bundle these modules: ${detail}`);
  }
  // The build did the work rather than returning an empty stub: the schema's zod is in there.
  assert.ok(bundle.length > 100_000, `the bundle carries the schema and zod, not a stub (${bundle.length} bytes)`);
  assert.match(bundle, /unrecognized_keys/, "the bundle really contains the shared schema");

  // The Node half is excluded from the entry above, so the only thing stopping the
  // browser-reachable modules pulling it in is this: it is a relative import, which
  // esbuild would follow into `node:os`, so naming it here is the same ban stated once.
  for (const module of shared) {
    assert.doesNotMatch(
      readFileSync(join(repoRoot, "src/shared", module), "utf8"),
      /from\s+["']\.\/paths-node/,
      `${module} must not reach the Node half: it is inside the panel and editor bundles`,
    );
  }

  // The other half is the one allowed to import Node, and the ban above is only worth
  // running because it does: without this the split could be vacuous, with neither half
  // importing anything Node.
  const nodeSource = readFileSync(join(repoRoot, "src/shared/paths-node.ts"), "utf8");
  assert.match(nodeSource, /from "node:os"/, "the Node half is where os.homedir lives");
  assert.match(nodeSource, /from "node:path"/, "and where node:path lives");
});

test("the browser build this test relies on actually bites", () => {
  // Without this row the test above could pass because esbuild was never asked to fail.
  // Each form below is one the regex guard let through.
  const mustNotBuild = [
    'import {\n  homedir,\n} from "node:os";\nexport const h = homedir();\n',
    'import fs from "fs";\nexport const f = fs;\n',
    'import { readFile } from "fs/promises";\nexport const r = readFile;\n',
    'import { thing } from "/absolute/thing.js";\nexport const t = thing;\n',
  ];
  for (const contents of mustNotBuild) {
    assert.throws(
      () => buildSync(browserBundleOptions(contents)),
      `a browser bundle must not resolve ${JSON.stringify(contents.slice(0, 40))}`,
    );
  }
  // And the ordinary case still builds, so `assert.throws` is not passing on a broken call.
  assert.doesNotThrow(() => buildSync(browserBundleOptions('export const ok = 1;\n')));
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
  for (const outside of ["", "   ", ".", "./", ".\\", "C:foo", "C:/foo", "/etc/passwd", "~/notes", "\\\\server\\share", "../outside", "src/../..", "D:\\Windows\\system32", "c:/windows"]) {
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
