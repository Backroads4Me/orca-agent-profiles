// Bundles the four manifest entries into dist/: the worker, the MCP server, the
// components panel and the custom editor. dist/ is gitignored, so `plugin validate`
// and `plugin check` require `npm run build` first; the manifest names files under
// dist/ and the host checks every file it names.
//
// esbuild writes UTF-8 literally so non-ASCII text stays readable instead of being
// escaped into long \uXXXX runs, which read like an encoded payload to a scanner.

import { build } from "esbuild";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { EDITOR_ENTRY, EDITOR_OUT, EDITOR_STYLES, MCP_SERVER_OUT, WORKER_OUT, editorBrowserOptions, panelBrowserOptions, sharedCommon } from "./dev/browser-targets.ts";
import { assertPairCoverage, assertViewerCoverage, checkFileText, cleanStateTableRoot } from "./dev/check-scenarios.ts";
// The team CLI and the shipped editing skill, built by `dev/team-cli-build.ts`. The pair is
// deliberately one import and one call (at the foot of this file) so a branch that adds a build
// step merges beside it rather than rewriting it.
import { buildTeamArtifacts } from "./dev/team-cli-build.ts";

// The option sets come from `dev/browser-targets.ts`, which the browser-safety test builds
// with the same options: what the build does and what the guard checks cannot then differ.
const common = sharedCommon;

// The viewer's contract with the schema, checked before anything is bundled: a declared
// field with no row in `tests/state-table.ts` fails the build here rather than reaching a
// person as a field the frame quietly never prints.
assertViewerCoverage();
// The state table's other contract, checked in the same place: every answer the union can take,
// for every route the resolver can report, has the rows it owes. The two older gates hold from
// each side and miss the product, which is where eight rows could share a pair and any of them
// be deleted with the whole suite green.
assertPairCoverage();

// The manifest names the file Orca loads, so the manifest names the file this build writes.
// The panel's check fixture has to land beside that entry, because `orca plugin check` looks
// for `<entry>.check.ts` there; a destination spelled a second time here would survive an entry
// rename as a fixture beside nothing, and the check would report no scenarios at all.
const manifest = JSON.parse(readFileSync("orca-plugin.json", "utf8"));
const PANEL_ENTRY = manifest.contributes?.panels?.[0]?.entry;

/**
 * The file `orca plugin check` looks for beside a panel entry: the entry with its extension
 * stripped and `.check.ts` appended, which is what the host does (`plugin-panel-check.js`
 * takes `entry.replace(/\.[^./]+$/, '')`). Appending to the whole file name instead would put
 * the scenarios where nothing looks, and the check would report no scenarios at all.
 */
function checkFixtureFor(entry) {
  return `${entry.replace(/\.[^./]+$/, "")}.check.ts`;
}
if (typeof PANEL_ENTRY !== "string" || !PANEL_ENTRY.startsWith("dist/")) {
  throw new Error("build: orca-plugin.json declares no panel entry under dist/");
}

const targets = [
  {
    ...common,
    entryPoints: ["src/worker/main.ts"],
    outfile: WORKER_OUT,
    platform: "node",
    format: "esm",
    target: "node20",
  },
  {
    ...common,
    entryPoints: ["src/mcp-server/server.ts"],
    outfile: MCP_SERVER_OUT,
    platform: "node",
    format: "esm",
    target: "node20",
    external: [],
  },
  {
    ...common,
    entryPoints: ["src/panel/panel.tsx"],
    outfile: PANEL_ENTRY,
    ...panelBrowserOptions,
  },
];

// The editor is a frame: one HTML file with its script and stylesheet inlined, so
// Orca loads a single file and a browser client's sandboxed frame needs no network.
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

// `orca-ide plugin check` looks for `<entry>.check.ts` beside the panel's entry, so the scenarios
// travel with the bundle they describe. They are generated from `tests/state-table.ts` rather than
// written beside the panel: a hand-typed scenario is a screen whose payload somebody remembered,
// and a payload that drifts from the worker certifies a state the plugin never answers. Every
// scenario's `WorkerStatus` and `TeamAnswer` here is the real worker's own output for that row's
// fixture, and `tests/panel.test.ts` regenerates this file and diffs what is on disk against it.
// It is written out rather than bundled because the check child loads it as TypeScript, and a
// bundle would hide the scenario names the check lists.
mkdirSync("dist", { recursive: true });
try {
  writeFileSync(checkFixtureFor(PANEL_ENTRY), await checkFileText(), "utf8");
} finally {
  // One row makes a directory unreadable on purpose; the tree comes back before the build ends.
  cleanStateTableRoot();
}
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
