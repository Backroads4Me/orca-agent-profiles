// The team CLI and the shipped skill, built into `dist/` beside the manifest entries.
//
// `build.mjs` builds the four files the manifest names. These two are not manifest entries: the
// worker installs the CLI into the stable copy directory and the skill into the shared skills
// root, so no manifest names them and Orca never asks for them by path. They are built here so
// that wiring them up is one added call rather than a second build system:
//
//   import { buildTeamArtifacts } from "./dev/team-cli-build.ts";
//   ...
//   await buildTeamArtifacts();
//
// Until that call exists, produce them with `node dev/team-cli-build.ts`, which is also what
// the tests do: they build the real artifacts and then install the bytes that build produced.
//
// The output paths are what the worker reads at run time - `bundledTeamCliBytes` and
// `bundledSkillBytes` resolve them beside the worker bundle - so the names here and the readers
// there are one contract, and `src/shared/paths.ts` supplies both names.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { build, type BuildOptions } from "esbuild";

import { SKILL_FILE, SKILL_NAME, TEAM_CLI_FILE } from "../src/shared/paths.ts";
import { sharedCommon } from "./browser-targets.ts";

/** The CLI's entry, bundled to the file the worker installs under its stable name. */
export const TEAM_CLI_ENTRY = "src/cli/team-cli.ts";

/** Where the shipped skill's text lives in the repository. */
export const SKILL_SOURCE_DIR = join("skills", SKILL_NAME);

/** The esbuild options for the team CLI: a Node program, not a browser bundle. */
export function teamCliTarget(options: { outDir?: string; entry?: string } = {}): BuildOptions {
  return {
    ...sharedCommon,
    entryPoints: [options.entry ?? TEAM_CLI_ENTRY],
    outfile: join(options.outDir ?? "dist", TEAM_CLI_FILE),
    platform: "node",
    format: "esm",
    target: "node20",
    // Nothing is external: the CLI runs from the stable copy directory, where no `node_modules`
    // sits beside it, so zod comes into the bundle the same way the MCP server's does.
    external: [],
  };
}

/** Where the built skill lands, beside the worker bundle the worker reads it from. */
export function skillDistPath(outDir = "dist"): string {
  return join(outDir, "skills", SKILL_NAME, SKILL_FILE);
}

/** The shipped skill's text in the repository, before any ownership header. */
export function skillSourcePath(sourceDir = SKILL_SOURCE_DIR): string {
  return join(sourceDir, SKILL_FILE);
}

/**
 * Build the CLI and copy the skill, returning the two paths that were written.
 *
 * The skill is copied rather than bundled - it is text an agent reads, not code - but it goes
 * through the same `dist/` step so "what ships" is one folder and one build, and a stale copy
 * cannot survive a build that renamed or deleted the source.
 */
export async function buildTeamArtifacts(
  options: { outDir?: string; entry?: string; skillSource?: string } = {},
): Promise<{ cli: string; skill: string }> {
  const outDir = options.outDir ?? "dist";
  await build(teamCliTarget({ outDir, ...(options.entry === undefined ? {} : { entry: options.entry }) }));

  const source = options.skillSource ?? skillSourcePath();
  if (!existsSync(source)) throw new Error(`team-cli build: ${source} is missing; the skill ships with the plugin`);
  const target = skillDistPath(outDir);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
  // esbuild prints every bundle it writes; the copied skill has to appear in the same list, or
  // `node build.mjs` reads as a build that emitted a CLI and no guidance to go with it.
  console.log(`  ${target}  ${(readFileSync(source).byteLength / 1024).toFixed(1)}kb`);
  return { cli: join(outDir, TEAM_CLI_FILE), skill: target };
}

/** The bytes of one built artifact, read from the repository root. */
export function distBytes(path: string): Uint8Array {
  return new Uint8Array(readFileSync(path));
}

// Run it directly to produce the artifacts without rebuilding the manifest entries:
// `node dev/team-cli-build.ts [--out <dir>]`. The tests run it this way, which is the way the
// plugin's own tests run their build: the harness that loads plugin code has no bundler, so a
// test may not import this module, only invoke it.
function argvOutDir(argv: readonly string[]): string | undefined {
  const at = argv.indexOf("--out");
  if (at === -1) return undefined;
  const value = argv[at + 1];
  if (value === undefined || value.trim() === "" || value.startsWith("--")) {
    throw new Error("team-cli build: --out names a directory");
  }
  return value;
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const outDir = argvOutDir(process.argv.slice(2));
    const built = await buildTeamArtifacts(outDir === undefined ? {} : { outDir });
    console.error(`built ${built.cli} and ${built.skill}`);
  } catch (error) {
    console.error(`team-cli build: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
