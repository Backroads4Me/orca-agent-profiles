// Path resolution, and the split that keeps it loadable.
//
// Two modules answer one question, and which one a caller may import is a build
// constraint rather than a style choice: `build.mjs` bundles the components panel and the
// custom editor for `platform: browser`, so a `node:` import in the shared module fails
// those bundles while the worker still builds. The tests below hold that line, because
// nothing else notices until a panel build breaks in a later slice.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { BROWSER_FILE_LIMIT_BYTES, EDITOR_ENTRY, EDITOR_OUT, editorBrowserOptions, panelBrowserOptions, sharedCommon } from "../dev/browser-targets.ts";

import { tempTree } from "../dev/fixtures.ts";
import {
  isRelativeFolderPath,
  fullPathRefusal,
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
    // `team-target.ts` belongs to the Node half: it is the resolver the worker, the CLI and
    // the MCP server share, and its default filesystem surface reads the disk. The panel and
    // the editor reach team files only through the worker, so it stays out of their bundles.
    .filter((name) => name.endsWith(".ts") && !["paths-node.ts", "cli.ts", "model-sources.ts", "team-target.ts"].includes(name))
    .sort();
}

/** One of the two browser bundles `build.mjs` produces. */
type BrowserShape = { label: string; options: Parameters<typeof buildSync>[0] };

// The options come from the same module `build.mjs` builds with, so the guard cannot drift
// from the build it guards. The panel is an ES module with `orca` external; the editor is an
// IIFE with nothing external, because a frame has no module loader to resolve anything.
//
// Each shape is measured over the whole of `src/shared`, never over a shipped artifact: the probe
// entry below exports every shared module and imports nothing from `src/editor`. So a label here
// names whose *build shape* is being tried, not how big a shipped file is - the bytes of
// `dist/team-editor.html` are printed by the frame's own test, which reads the emitted file.
const PANEL_SHAPE: BrowserShape = {
  label: "the whole of src/shared in the panel's build shape (esm, orca external)",
  options: { ...sharedCommon, ...panelBrowserOptions, logLevel: "silent" },
};
const EDITOR_SHAPE: BrowserShape = {
  label: "the whole of src/shared in the editor's build shape (iife, nothing external)",
  options: { ...sharedCommon, ...editorBrowserOptions, logLevel: "silent" },
};
const BROWSER_SHAPES: readonly BrowserShape[] = [PANEL_SHAPE, EDITOR_SHAPE];

/** The esbuild call `build.mjs` makes for one shape, run in memory over `contents`. */
function browserBundleOptions(shape: BrowserShape, contents: string): Parameters<typeof buildSync>[0] {
  return {
    ...shape.options,
    stdin: { contents, resolveDir: repoRoot, sourcefile: "browser-safety-probe.ts", loader: "ts" },
    write: false,
  };
}

/** The entry every shape is measured over: each browser-reachable shared module, exported. */
function sharedProbeEntry(): string {
  return browserReachableSharedModules().map((module) => `export * from "./src/shared/${module}";`).join("\n");
}

/** One shape's bundle of the probe entry, built in memory by the same call `build.mjs` makes. */
function shapeBundleText(shape: BrowserShape): string {
  const outputs = buildSync(browserBundleOptions(shape, sharedProbeEntry())).outputFiles ?? [];
  assert.equal(outputs.length, 1, `${shape.label}: the shared modules must bundle to one file`);
  return outputs[0]?.text ?? "";
}

/** The sha256 of built bytes, which is what a build's output is compared by. */
function digestOf(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * esbuild writes one path comment above each file it inlines - `// src/shared/paths.ts`,
 * `// node_modules/zod/v4/core/index.js` - and measures every one of those paths from
 * `absWorkingDir`, which is the process's own working directory unless the build names one. The
 * two figures D37 pins are exact, so a bundle whose paths are measured from the caller belongs to
 * the directory the suite was started in rather than to the sources, and a second checkout of the
 * same commit fails a test it did not change. `dev/browser-targets.ts` names the directory; this
 * is the property that makes the figures the build's own.
 */
test("the shape figures do not follow the directory the suite was started from", () => {
  const bytes = (): { panel: number; editor: number } => ({
    panel: Buffer.byteLength(shapeBundleText(PANEL_SHAPE), "utf8"),
    editor: Buffer.byteLength(shapeBundleText(EDITOR_SHAPE), "utf8"),
  });

  const atHome = bytes();
  const walkedFrom = process.cwd();
  let elsewhere: { panel: number; editor: number };
  try {
    process.chdir(tmpdir());
    elsewhere = bytes();
  } finally {
    process.chdir(walkedFrom);
  }

  assert.deepEqual(
    elsewhere,
    atHome,
    `starting the suite elsewhere moved a shape's byte count (${atHome.panel}/${atHome.editor} from the repo root, ${elsewhere.panel}/${elsewhere.editor} from ${tmpdir()}), so the figures D37 pins belong to a checkout rather than to the sources`,
  );

  // The reason a figure can move is a path comment measured from outside the tree: each `../` is
  // bytes of directory name repeated over every file a bundle inlines, which is the whole of the
  // drift this test exists to stop. Named here because the two figures above stay put for the same
  // reason, and a reader of a failure needs the comment, not just the number.
  for (const shape of BROWSER_SHAPES) {
    const bubbles = shapeBundleText(shape).split("\n").filter((line) => /^\s*\/\/\s\S+$/.test(line));
    assert.ok(bubbles.length > 0, `${shape.label}: the bundle carries no per-file path comments, so this check would pass on nothing`);
    const outside = bubbles.filter((line) => line.includes("../"));
    assert.deepEqual(outside, [], `${shape.label}: a path comment measured from outside the tree makes the bundle's size depend on where the checkout sits: ${outside.slice(0, 3).join(" | ")}`);
  }
});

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
    ["badges.ts", "defaults.ts", "flags.ts", "host-facts.ts", "locators.ts", "paths.ts", "preset-provider.ts", "presets.ts", "proposal.ts", "protocol.ts", "report.ts", "schema.ts", "scrubber.ts", "secret-rules.ts", "slots.ts"],
    "every module in src/shared except the Node half is browser-reachable; a new one belongs in this check",
  );
  const entry = shared.map((module) => `export * from "./src/shared/${module}";`).join("\n");

  // Both shapes, because `build.mjs` produces both and they refuse different things: a
  // shared module that imports `orca` bundles for the panel and breaks the editor build.
  for (const shape of BROWSER_SHAPES) {
    let bundle: string;
    try {
      const outputs = buildSync(browserBundleOptions(shape, entry)).outputFiles ?? [];
      assert.equal(outputs.length, 1, `${shape.label}: the shared modules must bundle to one file`);
      bundle = outputs[0]?.text ?? "";
    } catch (error) {
      const detail =
        error !== null && typeof error === "object" && "errors" in error
          ? JSON.stringify((error as { errors?: { text: string }[] }).errors)
          : String(error);
      assert.fail(`${shape.label}: the panel and the editor cannot bundle these modules: ${detail}`);
    }
    const bytes = Buffer.byteLength(bundle, "utf8");
    // The build did the work rather than returning an empty stub: the schema's zod is in there.
    assert.ok(bytes > 100_000, `${shape.label}: the bundle carries the schema and zod, not a stub (${bytes} bytes)`);
    // The budget asserted rather than cited, in both shapes. Orca's artifact validation gives a
    // panel entry and a custom editor entry 10 MiB; this 1 MiB is the plugin's own tighter
    // ceiling, and this schema with zod is the bulk of what a frame inlines.
    assert.ok(bytes <= BROWSER_FILE_LIMIT_BYTES, `${shape.label}: ${bytes} bytes is over the ${BROWSER_FILE_LIMIT_BYTES}-byte budget the plugin sets for a browser bundle (D37)`);
    assert.match(bundle, /unrecognized_keys/, `${shape.label}: the bundle really contains the shared schema`);
    // D37 quotes these two figures. Printed rather than hand-copied, so the record can be
    // checked against a run instead of trusted: `APS_SIZE_REPORT=1 npm test`.
    if (process.env.APS_SIZE_REPORT !== undefined) {
      console.log(`size ${shape.label}: ${bytes} bytes of the ${BROWSER_FILE_LIMIT_BYTES}-byte budget`);
    }
  }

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
  for (const shape of BROWSER_SHAPES) {
    for (const contents of mustNotBuild) {
      assert.throws(
        () => buildSync(browserBundleOptions(shape, contents)),
        `${shape.label}: a browser bundle must not resolve ${JSON.stringify(contents.slice(0, 40))}`,
      );
    }
    // And the ordinary case still builds, so `assert.throws` is not passing on a broken call.
    assert.doesNotThrow(() => buildSync(browserBundleOptions(shape, 'export const ok = 1;\n')), `${shape.label}: an ordinary module must build`);
  }
  // The two shapes really differ, which is why both are built. A frame has no module loader,
  // so `orca` resolves in the panel and nowhere in the editor: a shared module that imported
  // it would pass a panel-shaped guard alone and fail `npm run build`.
  const orcaImport = 'import { thing } from "orca";\nexport const t = thing;\n';
  assert.doesNotThrow(() => buildSync(browserBundleOptions(PANEL_SHAPE, orcaImport)), "the panel may import orca; the renderer supplies it");
  assert.throws(() => buildSync(browserBundleOptions(EDITOR_SHAPE, orcaImport)), "the editor frame may not; nothing resolves orca inside a frame");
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
  for (const outside of ["", "   ", ".", "./", ".\\", "./.", "././", ".//", "C:foo", "C:/foo", "/etc/passwd", "~/notes", "\\\\server\\share", "../outside", "src/../..", "D:\\Windows\\system32", "c:/windows"]) {
    assert.equal(isRelativeFolderPath(outside), false, `${JSON.stringify(outside)} leaves the repository`);
  }
});

// ---------------------------------------------------------------- the Node half

test("the default roots are the home directory and the Orca folder inside it", () => {
  const roots = defaultRoots();
  assert.equal(roots.home, homedir());
  assert.equal(roots.orcaRoot, join(homedir(), ORCA_ROOT_DIR_NAME));
});

test("the default roots ignore the Electron application profile even when its variable is set (amendment 25)", () => {
  // `$ORCA_USER_DATA_PATH` holds the Electron profile that disappears on update, and it is
  // set in a normal Orca session, so this is the case that matters: the stable copy has to
  // stay under the home Orca folder whatever that variable says.
  withTesting(() => {
    const previous = process.env.ORCA_USER_DATA_PATH;
    process.env.ORCA_USER_DATA_PATH = join(homedir(), ".config", "orca-runtime");
    try {
      const roots = defaultRoots();
      assert.equal(roots.home, homedir());
      assert.equal(roots.orcaRoot, join(homedir(), ORCA_ROOT_DIR_NAME), "the stable copy's root is the home Orca folder, not the profile");
      assert.ok(!roots.orcaRoot.includes("orca-runtime"), `the Electron profile never becomes the stable copy's home: ${roots.orcaRoot}`);
    } finally {
      if (previous === undefined) delete process.env.ORCA_USER_DATA_PATH;
      else process.env.ORCA_USER_DATA_PATH = previous;
    }
  });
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
    // The no-argument call is the one that exercises `defaultRoots()`; without the testing
    // guard the tripwire stands down, so the call answers instead of throwing when
    // `APS_TESTING` is set in the ambient environment.
    const stable = withoutTesting(() => resolveStableCopyDir());
    assert.ok(!stable.startsWith(tree.dir), `${stable} must not sit in the Electron profile`);
    assert.match(stable, /\.orca\/scripts\/agent-profiles$/);
  } finally {
    if (had) process.env["ORCA_USER_DATA_PATH"] = previous;
    else delete process.env["ORCA_USER_DATA_PATH"];
    tree.remove();
  }
});

// A create writes at the very file its path spells, so it accepts only text that names one file
// wherever the worker happens to be standing. The line under the screen's "New team" box asks
// this one rule too, which is what keeps a promise on the screen from outliving the press that
// would refuse it.
test("fullPathRefusal turns down a path that names no file, and only those", () => {
  for (const typed of ["/data/crews/alpha.team.json", "/x"]) {
    assert.equal(fullPathRefusal(typed), undefined, `"${typed}" is absolute and names the one file a create aims at`);
  }
  // The two hosts' own answers, asked of `node:path` so the test holds the authority and not a
  // copy of it: `posix` is the host these tests and this plugin's Linux boxes run on, and `win32`
  // is the one that has drives.
  const posixIsAbsolute = (typed: string): boolean => posix.isAbsolute(typed);
  const win32IsAbsolute = (typed: string): boolean => win32.isAbsolute(typed);
  // The Windows spellings name one file only on a host that has drives, and the two sides of the
  // screen ask that question differently on purpose. A panel is a browser sandbox with no host to
  // ask, so the host-blind rule it asks turns them down, and every worker accepts what the panel
  // promises. A worker hands the rule its host's own `isAbsolute`, the same `node:path` its
  // `resolve` writes by, which takes the spellings on where there are drives and turns them down
  // where there are not: there a backslash path is one ordinary file name, and a create that took
  // it would put it down inside the folder the worker happens to stand in.
  for (const typed of ["C:\\teams\\alpha.team.json", "\\\\server\\share\\alpha.team.json"]) {
    assert.ok(
      fullPathRefusal(typed) !== undefined,
      `"${typed}" is absolute only where the file system has drives, which a panel has no host to ask`,
    );
    assert.equal(
      fullPathRefusal(typed, win32IsAbsolute),
      undefined,
      `"${typed}" names the one file a create aims at on a host that has drives`,
    );
    assert.ok(
      fullPathRefusal(typed, posixIsAbsolute) !== undefined,
      `"${typed}" is an ordinary file name to a POSIX host, so its create must refuse it: ${fullPathRefusal(typed, posixIsAbsolute) ?? "accepted"}`,
    );
  }
  for (const typed of ["crews/alpha.team.json", "alpha.team.json", "./x", "~/teams/alpha.team.json"]) {
    const refusal = fullPathRefusal(typed);
    assert.ok(refusal !== undefined, `"${typed}" means a different file per working directory, so it is refused`);
    assert.ok(
      refusal.startsWith(`"${typed}" is not an absolute path`),
      `the refusal names the text it turns down and says why: ${refusal}`,
    );
  }
});

test("the hint and the create ask the shared rule rather than quoting its sentence themselves", () => {
  // One rule, asked by both sides of the screen: a second copy of the sentence would let the
  // hint keep promising a path the worker no longer accepts.
  for (const source of ["src/panel/new-team.tsx", "src/worker/main.ts"]) {
    const text = readFileSync(join(repoRoot, source), "utf8");
    assert.doesNotMatch(text, /is not an absolute path/, `${source} quotes the absolute-path refusal instead of asking fullPathRefusal`);
    // The suffix rule is shared the same way, so the line under the box cannot promise a path the
    // press refuses for its name.
    assert.doesNotMatch(text, /a team is created only at a name ending in/, `${source} quotes the create's suffix refusal instead of asking the shared rule`);
  }
});

// Whether a path is absolute belongs to the host the bytes land on, and the two sides of the
// screen hold different kinds of knowledge about it, so which side asks which half of the rule is
// what keeps a refused path from being written.
test("the create hands the absolute-path rule to its host, and the panel asks the host-blind half", () => {
  // The worker puts bytes down with `resolve` from `node:path`, so it has to accept a path on the
  // authority of that same module: a text the host does not read as absolute is anchored at `cwd`,
  // and the file lands in whichever folder that worker happens to stand in.
  const worker = readFileSync(join(repoRoot, "src/worker/main.ts"), "utf8");
  assert.match(
    worker,
    /import \{[^}]*\bisAbsolute\b[^}]*\} from "node:path";/,
    "the worker never imports the host's own `isAbsolute`, which is the authority on where its bytes land",
  );
  assert.match(
    worker,
    /fullPathRefusal\(\s*target\s*,\s*isAbsolute\s*\)/,
    "the create does not ask `fullPathRefusal` of the host's `isAbsolute`, so its answer could disagree with its own `resolve`",
  );
  // A panel is a browser sandbox: it has no host to ask and no node to ask it with, so the half it
  // asks is the one every host accepts, and it never promises a path a worker would refuse.
  const panel = readFileSync(join(repoRoot, "src/panel/new-team.tsx"), "utf8");
  assert.doesNotMatch(panel, /\bisAbsolute\b/, "the panel asks a host's half of the rule, but a panel has no host to ask");
});
