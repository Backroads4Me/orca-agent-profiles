// Where the plugin's files live, and the path rules that follow from that.
//
// This module is the single source of the stable copy's location (D14, D28). The
// manifest's `contributes.mcpServers` bootstrap spells the same segments out, because a
// manifest cannot import code; `tests/mcp-server.test.ts` fails when the two disagree,
// and the launch tests install the server at the path built from these segments.
//
// It imports nothing, not even a Node built-in, because `build.mjs` bundles the panel and
// the custom editor for `platform: browser`: one `node:` import here breaks both builds.
// Everything here is a constant or a pure function over the roots it is handed. What
// needs `node:os` and `node:path` - the real home directory, the default roots and the
// testing tripwire - lives beside it in `paths-node.ts`.

/** The stable copy's directory under the home directory: `.orca/scripts/agent-profiles`. */
export const STABLE_COPY_DIR_SEGMENTS = [".orca", "scripts", "agent-profiles"] as const;

/** The folder Orca keeps its own state in, under the home directory. */
export const ORCA_ROOT_DIR_NAME = ".orca";

/** The stable copy's directory inside the Orca root, which is what the plugin writes into. */
export const STABLE_COPY_SEGMENTS = ["scripts", "agent-profiles"] as const;

/** The bundled MCP server's file name inside the stable copy directory. */
export const MCP_SERVER_FILE = "mcp-server.mjs";

/** The stable copy of the MCP server, as segments under the home directory. */
export const MCP_SERVER_SEGMENTS = [...STABLE_COPY_DIR_SEGMENTS, MCP_SERVER_FILE] as const;

/**
 * The export the manifest's bootstrap calls on the imported stable copy. The server
 * module exports it and runs it itself only when it is the process entry.
 */
export const MCP_SERVER_MAIN_EXPORT = "main";

/** A team file is any file named `<team>.team.json` (brief 122). */
export const TEAM_FILE_SUFFIX = ".team.json";

/** The stable copy of the owner-side team CLI's file name inside it. */
export const TEAM_CLI_FILE = "team-cli.mjs";

/** The stable copy of the team CLI, as segments under the home directory. */
export const TEAM_CLI_SEGMENTS = [...STABLE_COPY_DIR_SEGMENTS, TEAM_CLI_FILE] as const;

/** The skills root every agent on the host reads, under the home directory. */
export const SHARED_SKILLS_DIR_NAME = ".agents";

/**
 * The folder the editing skill is installed under.
 *
 * It carries the plugin's name because `~/.agents/skills` is shared with every other
 * agent's skills on the host, so a name as short as `team` would collide.
 */
export const SKILL_NAME = "agent-profiles-team";

/** The one file a skill folder's guidance lives in. */
export const SKILL_FILE = "SKILL.md";

/** The skill's path segments under the home directory. */
export const SKILL_SEGMENTS = [SHARED_SKILLS_DIR_NAME, "skills", SKILL_NAME, SKILL_FILE] as const;

/**
 * The skills root each other harness reads, under the home directory.
 *
 * pi reads the shared root above directly. claude reads its own folder and antigravity reads
 * `~/.gemini/config/skills`, and neither looks under `~/.agents`, so a skill that lands only in
 * the shared root is invisible to the harness the owner actually instructs. What those folders
 * hold for every skill the owner shares between harnesses is a symlink into
 * `~/.agents/skills/<name>`, not a copy, so that is what the installer creates: a second copy is
 * how drifted duplicates appear.
 */
export const HARNESS_SKILL_ROOT_SEGMENTS: readonly (readonly string[])[] = [
  [".claude", "skills"],
  [".gemini", "config", "skills"],
];

/**
 * pi's own skills root, under the home directory.
 *
 * pi discovers this folder before the shared one and keeps the first registration of a name,
 * warning rather than failing on a collision, so a same-named skill here shadows the installed
 * one with nothing but a startup line. The installer refuses when anything stands at `piSkillDir`
 * instead of writing guidance no session will read.
 */
export const PI_SKILL_ROOT_SEGMENTS = [".pi", "agent", "skills"] as const;
/** The two roots every path in the plugin is resolved against. */
export type PathRoots = {
  /** The user's home directory. */
  home: string;
  /** Orca's own state folder, normally `<home>/.orca`. */
  orcaRoot: string;
};

/**
 * Append segments to an absolute root with a forward slash.
 *
 * Deliberately not `node:path`: this module is browser-safe. Every root the plugin
 * resolves is absolute, and a forward slash addresses a path on every platform Orca runs
 * the plugin host on.
 */
function append(base: string, segments: readonly string[]): string {
  const trimmed = base.endsWith("/") ? base.slice(0, -1) : base;
  return [trimmed, ...segments].join("/");
}

/**
 * The one segment of a path a team or a bot chooses: lowercase ASCII, hyphens between
 * words, and short enough for a folder name.
 *
 * An imported file names `lead.bot` and `team.name`, and both end up as a path segment,
 * so whatever arrives is reduced to this before it reaches the disk (amendment 7). An
 * empty result says the value carries nothing usable, which is what the schema reports.
 */
export function slugSegment(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  // Every character outside the alphabet already became a hyphen above and leading hyphens
  // were dropped, so what is left either starts with a letter or a digit or is empty.
  return slug;
}

/** The file name a team of this name is stored and installed as. */
export function teamFileName(name: string): string {
  const slug = slugSegment(name);
  return slug === "" ? "" : `${slug}${TEAM_FILE_SUFFIX}`;
}

/**
 * Whether a `folders` entry names a path inside the repository (brief 338).
 *
 * A leading `/`, `~` or `\`, a drive-absolute or drive-relative path, an empty entry and
 * an interior `..` all leave it, as does any spelling of the repository itself: `.`, `./`,
 * `.\`, `./.` and `././` are all just the checkout, and name no path inside it. One
 * trailing separator is otherwise tolerated, since `docs/` means `docs`.
 */
export function isRelativeFolderPath(entry: string): boolean {
  const value = entry.trim();
  if (value === "") return false;
  if (value.startsWith("/") || value.startsWith("~") || value.startsWith("\\")) return false;
  // "C:foo" is Windows drive-relative: it resolves under whatever that drive's current
  // directory happens to be, which is outside the repository as often as not.
  if (/^[A-Za-z]:/.test(value)) return false;
  const body = value.endsWith("/") || value.endsWith("\\") ? value.slice(0, -1) : value;
  const segments = body.split(/[\\/]/);
  // Every spelling of "the repository itself" ends up here: `.`, `./`, `.\`, `./.` and
  // `././`. None names a path inside it, and a member allowed to change the whole checkout
  // is not what a `folders` entry is for.
  if (segments.every((segment) => segment === ".")) return false;
  return segments.every((segment) => segment !== "" && segment !== "..");
}

/** The directory the plugin's stable copy lives in, under an Orca root. */
export function stableCopyDir(roots: PathRoots): string {
  return append(roots.orcaRoot, STABLE_COPY_SEGMENTS);
}

/** The stable copy of the MCP server itself. */
export function stableServerPath(roots: PathRoots): string {
  return append(stableCopyDir(roots), [MCP_SERVER_FILE]);
}

/** The stable copy of the team CLI itself. */
export function teamCliPath(roots: PathRoots): string {
  return append(stableCopyDir(roots), [TEAM_CLI_FILE]);
}

/**
 * The shared skills root: `<home>/.agents/skills`.
 *
 * This is the root Orca's own installer writes to and the one pi reads directly, so it is the
 * single source of truth for the plugin's skill.
 */
export function sharedSkillsDir(roots: PathRoots): string {
  return append(roots.home, [SHARED_SKILLS_DIR_NAME, "skills"]);
}

/** The skill's own folder, which is what a harness root links to: `<shared>/<name>`. */
export function sharedSkillDir(roots: PathRoots): string {
  return append(sharedSkillsDir(roots), [SKILL_NAME]);
}

/** The skill's installed file: `<home>/.agents/skills/agent-profiles-team/SKILL.md`. */
export function skillPath(roots: PathRoots): string {
  return append(sharedSkillDir(roots), [SKILL_FILE]);
}

/** One harness's skills root, `<home>/.claude/skills` or `<home>/.gemini/config/skills`. */
export function harnessSkillsDir(roots: PathRoots, harness: readonly string[]): string {
  return append(roots.home, harness);
}

/** Where a harness looks for this skill: its own root, plus the plugin's folder name. */
export function harnessSkillDir(roots: PathRoots, harness: readonly string[]): string {
  return append(harnessSkillsDir(roots, harness), [SKILL_NAME]);
}

/** pi's own skills root, which pi discovers before the shared one. */
export function piSkillsDir(roots: PathRoots): string {
  return append(roots.home, PI_SKILL_ROOT_SEGMENTS);
}

/** The path that would shadow the installed skill in pi: `<home>/.pi/agent/skills/<name>`. */
export function piSkillDir(roots: PathRoots): string {
  return append(piSkillsDir(roots), [SKILL_NAME]);
}
