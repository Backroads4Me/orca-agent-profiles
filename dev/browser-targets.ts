// The option sets the build and the guards that measure what it emits are both written against.
//
// `build.mjs` produces them and `tests/paths.test.ts` rebuilds them in memory to prove a
// shared module stays bundleable, so the option sets live here rather than in either
// caller: a guard that passed the panel's `esm` + `external` shape and not the editor's
// `iife` with nothing external would let a shared module import `orca` straight past it,
// because only the editor build would refuse to resolve it.
//
// Only erasable TypeScript appears here: `build.mjs` is plain JavaScript and imports this
// module, so Node strips the types rather than compiling them.
import { readFileSync } from "node:fs";
import type { BuildOptions } from "esbuild";
import { fileURLToPath } from "node:url";
import { MCP_SERVER_FILE, TEAM_FILE_SUFFIX } from "../src/shared/paths.ts";

/** The repository root, which is the directory every bundle in this plugin is measured from. */
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** What every bundle in this plugin shares, from `build.mjs`. */
export const sharedCommon: Pick<
  BuildOptions,
  "bundle" | "logLevel" | "sourcemap" | "legalComments" | "charset" | "absWorkingDir" | "preserveSymlinks"
> = {
  bundle: true,
  logLevel: "info",
  sourcemap: false,
  legalComments: "none",
  charset: "utf8",
  // esbuild writes one `// src/shared/paths.ts` comment above each input file it inlines, and
  // measures each of those paths from `absWorkingDir`, which defaults to the process's own
  // working directory. Left to the default, the same commit bundles to different byte counts in
  // two checkouts, so a figure pinned to a build (D37's) fails in a clone nobody changed. Naming
  // the directory here makes the bytes a function of the sources alone, for the shipped files and
  // for the in-memory shapes `tests/paths.test.ts` measures. `preserveSymlinks` finishes the job:
  // a `node_modules` that links out of the tree otherwise puts the linked folder's real path, and
  // its `../../..`, into those same comments.
  absWorkingDir: repoRoot,
  preserveSymlinks: true,
};

/**
 * The components panel: an ES module the Orca renderer imports, so `orca` and its
 * subpaths stay external and the renderer supplies them at run time.
 */
export const panelBrowserOptions: Pick<
  BuildOptions,
  "platform" | "format" | "target" | "jsx" | "jsxImportSource" | "external" | "define"
> = {
  platform: "browser",
  format: "esm",
  target: "es2022",
  jsx: "automatic",
  jsxImportSource: "orca",
  external: ["orca", "orca/*"],
  define: { "process.env.NODE_ENV": '"production"' },
};

/**
 * The custom editor: a script inlined into one HTML frame. There is no module loader in a
 * frame, so nothing is external and an `orca` import here is a build failure rather than a
 * run-time resolution the renderer happens to satisfy.
 */
export const editorBrowserOptions: Pick<BuildOptions, "platform" | "format" | "target" | "define"> = {
  platform: "browser",
  format: "iife",
  target: "es2022",
  define: { "process.env.NODE_ENV": '"production"' },
};

/**
 * The MCP server: a Node program Orca starts as `node <file>`, and the file the worker copies to
 * the stable path under the home directory. `tests/mcp-copy.test.ts` builds the server with these
 * same options and installs the result, so the bytes that gate parses are the bytes this build
 * emits rather than a hand-written stand-in for them.
 */
export const mcpServerOptions: Pick<BuildOptions, "platform" | "format" | "target" | "external"> = {
  platform: "node",
  format: "esm",
  target: "node20",
  // Nothing is external: the stable copy runs from a folder with no `node_modules` beside it, so
  // zod comes into the bundle the same way the team CLI's does.
  external: [],
};

/**
 * The editor frame's own budget, deliberately tighter than what Orca allows. Orca 1.4.286's
 * artifact validation measures a panel entry and a custom editor entry against `z = 10485760`,
 * 10 MiB, in `out/main/chunks/plugin-artifact-validation-CYBqOn6y.js`; the plugin holds this frame
 * to 1 MiB so the schema-and-zod payload is noticed the day it grows, not when it is huge. D37 in
 * `dev-docs/decisions.md` carries that citation with its call sites.
 */
export const BROWSER_FILE_LIMIT_BYTES = 1024 * 1024;

/**
 * The names the build writes, read out of `orca-plugin.json` rather than spelled beside it. The
 * manifest is what Orca loads and what `plugin check` and `plugin validate` measure, so a name
 * written twice is one name that can be renamed on its own and still pass the build and every
 * test. The editor is found by the suffix it is contributed for, not by an id repeated here.
 */
const manifest = JSON.parse(readFileSync(new URL("../orca-plugin.json", import.meta.url), "utf8")) as {
  main?: unknown;
  contributes?: { customEditors?: { entry?: unknown; extensions?: unknown }[] };
};

function manifestEntry(what: string, value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("dist/")) {
    throw new Error(`dev/browser-targets.ts: orca-plugin.json does not name ${what} as a file under dist/`);
  }
  return value;
}

const editor = manifest.contributes?.customEditors?.find(
  (entry) => Array.isArray(entry.extensions) && entry.extensions.includes(TEAM_FILE_SUFFIX),
);
if (editor === undefined) {
  throw new Error(`dev/browser-targets.ts: orca-plugin.json contributes no custom editor for ${TEAM_FILE_SUFFIX}`);
}

/** The worker, the MCP server, and the one HTML file the manifest names as the editor's entry. */
export const WORKER_OUT = manifestEntry("the worker", manifest.main);
export const MCP_SERVER_OUT = `dist/${MCP_SERVER_FILE}`;
export const EDITOR_OUT = manifestEntry("the team editor's entry", editor.entry);

/** The editor frame's entry and its stylesheet, which are source paths, not manifest entries. */
export const EDITOR_ENTRY = "src/editor/team-editor.ts";
export const EDITOR_STYLES = "src/editor/team-editor.css";

/** The MCP server's entry: a source path, and the one the stable-copy gate builds and installs. */
export const MCP_SERVER_ENTRY = "src/mcp-server/server.ts";
