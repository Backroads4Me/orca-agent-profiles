// Bundles the four manifest entries into dist/: the worker, the MCP server, the
// components panel and the custom editor. dist/ is gitignored, so `plugin validate`
// and `plugin check` require `npm run build` first; the manifest names files under
// dist/ and the host checks every file it names.
//
// esbuild writes UTF-8 literally so non-ASCII text stays readable instead of being
// escaped into long \uXXXX runs, which read like an encoded payload to a scanner.

import { build } from "esbuild";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { editorBrowserOptions, panelBrowserOptions, sharedCommon } from "./dev/browser-targets.ts";
// The team CLI and the shipped editing skill, built by `dev/team-cli-build.ts`. The pair is
// deliberately one import and one call (at the foot of this file) so a branch that adds a build
// step merges beside it rather than rewriting it.
import { buildTeamArtifacts } from "./dev/team-cli-build.ts";

// The option sets come from `dev/browser-targets.ts`, which the browser-safety test builds
// with the same options: what the build does and what the guard checks cannot then differ.
const common = sharedCommon;

const targets = [
  {
    ...common,
    entryPoints: ["src/worker/main.ts"],
    outfile: "dist/worker.mjs",
    platform: "node",
    format: "esm",
    target: "node20",
  },
  {
    ...common,
    entryPoints: ["src/mcp-server/server.ts"],
    outfile: "dist/mcp-server.mjs",
    platform: "node",
    format: "esm",
    target: "node20",
    external: [],
  },
  {
    ...common,
    entryPoints: ["src/panel/panel.tsx"],
    outfile: "dist/panel.mjs",
    ...panelBrowserOptions,
  },
];

// The editor is a frame: one HTML file with its script and stylesheet inlined, so
// Orca loads a single file and a browser client's sandboxed frame needs no network.
const EDITOR_ENTRY = "src/editor/team-editor.ts";
const EDITOR_STYLES = "src/editor/team-editor.css";
const EDITOR_OUT = "dist/team-editor.html";

const editorTarget = {
  ...common,
  entryPoints: [EDITOR_ENTRY],
  // Named for the frame it fills; write: false below keeps this build from writing it.
  outfile: EDITOR_OUT,
  ...editorBrowserOptions,
};

/** The inlined script must not close its own <script> element. */
function escapeScript(js) {
  return js.replace(/<\/script/gi, "<\\/script");
}

function writeEditorFrame(js) {
  // A frame without its stylesheet would still build and look unstyled in Orca, so
  // the stylesheet is part of the entry and its absence is a build failure.
  if (!existsSync(EDITOR_STYLES)) {
    throw new Error(`build: ${EDITOR_STYLES} is missing; the editor frame inlines it`);
  }
  const css = readFileSync(EDITOR_STYLES, "utf8");
  mkdirSync("dist", { recursive: true });
  writeFileSync(
    EDITOR_OUT,
    `<!doctype html>\n<html><head><meta charset="utf-8"><title>Team</title><style>${css}</style></head>` +
      `<body><div id="root"></div><script>${escapeScript(js)}</script></body></html>\n`,
  );
}

await Promise.all(targets.map((options) => build(options)));
// The frame's script comes from the build result rather than from disk, so no
// intermediate bundle is ever left in dist/ beside the four entries. An unexpected
// second output means the entry grew a split, which the frame cannot inline.
const editorResult = await build({ ...editorTarget, write: false });
if (editorResult.outputFiles?.length !== 1) {
  throw new Error(`build: expected one editor bundle, got ${editorResult.outputFiles?.length ?? 0}`);
}
writeEditorFrame(editorResult.outputFiles[0].text);

// --- team artifacts: the owner-side CLI and the shipped editing skill --------
// Neither is a manifest entry, so nothing else builds them: the worker installs the CLI into the
// stable copy directory and the skill into the shared skills root, and the skill's own text names
// the CLI's path. Both must therefore exist by the time the plugin is installed, which is what
// `tests/team-cli-artifact.test.ts` pins against this file and `dist/`.
await buildTeamArtifacts();
