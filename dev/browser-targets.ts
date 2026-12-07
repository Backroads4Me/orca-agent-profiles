// The two browser bundles, defined once.
//
// `build.mjs` produces them and `tests/paths.test.ts` rebuilds them in memory to prove a
// shared module stays bundleable, so the option sets live here rather than in either
// caller: a guard that passed the panel's `esm` + `external` shape and not the editor's
// `iife` with nothing external would let a shared module import `orca` straight past it,
// because only the editor build would refuse to resolve it.
//
// Only erasable TypeScript appears here: `build.mjs` is plain JavaScript and imports this
// module, so Node strips the types rather than compiling them.
import type { BuildOptions } from "esbuild";

/** What every bundle in this plugin shares, from `build.mjs`. */
export const sharedCommon: Pick<BuildOptions, "bundle" | "logLevel" | "sourcemap" | "legalComments" | "charset"> = {
  bundle: true,
  logLevel: "info",
  sourcemap: false,
  legalComments: "none",
  charset: "utf8",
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
 * The editor frame's own budget, deliberately tighter than what Orca allows. Orca 1.4.286's
 * artifact validation measures a panel entry and a custom editor entry against `z = 10485760`,
 * 10 MiB, in `out/main/chunks/plugin-artifact-validation-CYBqOn6y.js`; the plugin holds this frame
 * to 1 MiB so the schema-and-zod payload is noticed the day it grows, not when it is huge. D37 in
 * `docs/decisions.md` carries that citation with its call sites.
 */
export const BROWSER_FILE_LIMIT_BYTES = 1024 * 1024;

/** The editor frame's entry, its stylesheet, and the one HTML file the manifest names. */
export const EDITOR_ENTRY = "src/editor/team-editor.ts";
export const EDITOR_STYLES = "src/editor/team-editor.css";
export const EDITOR_OUT = "dist/team-editor.html";
