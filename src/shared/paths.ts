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

/** The folder claude keeps the skills it loads in, under the home directory. */
export const CLAUDE_SKILLS_DIR_NAME = ".claude";

/** The shared skills root under the home directory. */
export const SHARED_SKILLS_DIR_NAME = ".agents";

/** The editing skill's artifact and bot folder name. */
export const SKILL_NAME = "agent-profiles-team";

/** The dispatch skill's artifact name. */
export const DISPATCH_SKILL_NAME = "agent-profiles-dispatch";

/** The team loop skill's artifact and bot folder name. */
export const TEAM_LOOP_SKILL_NAME = "agent-profiles-team-loop";

/**
 * Every skill folder the plugin ships, in the order the build copies them into `dist/skills`.
 *
 * One list means one build: every shipped skill is copied beside the worker bundle, so a build
 * that forgets one leaves an agent reading guidance whose next step points at a file nobody
 * wrote. The bot installer selects the skills for each team.
 */
export const SHIPPED_SKILL_NAMES: readonly string[] = [
  SKILL_NAME,
  DISPATCH_SKILL_NAME,
  TEAM_LOOP_SKILL_NAME,
];

/** The names handled by the legacy home-skill installer. */
export const HOME_SKILL_NAMES: readonly string[] = [SKILL_NAME, DISPATCH_SKILL_NAME];
/** The names with a second path in the legacy home-skill installer. */
export const SECOND_HOME_SKILL_NAMES: readonly string[] = [DISPATCH_SKILL_NAME];
/** The one file a skill folder's guidance lives in. */
export const SKILL_FILE = "SKILL.md";

/** The skill's path segments under the home directory. */
export const SKILL_SEGMENTS = [SHARED_SKILLS_DIR_NAME, "skills", SKILL_NAME, SKILL_FILE] as const;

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
/** The file name a team of this name is stored and installed as. */
export function teamFileName(name: string): string {
  const slug = slugSegment(name);
  return slug === "" ? "" : `${slug}${TEAM_FILE_SUFFIX}`;
}

/** The folder for named teams, under Orca's state root. */
export const TEAMS_DIR_SEGMENTS = ["teams"] as const;

/**
 * The folder a team name stands in: `<orcaRoot>/teams`.
 *
 * A person starting a team types the name and nothing else, so this is where the plugin puts the
 * file the name stands for, named by `teamFileName`.
 */
export function teamsDir(roots: PathRoots): string {
  return append(roots.orcaRoot, TEAMS_DIR_SEGMENTS);
}

/** What the text in a surface's box asks the plugin to act on. */
export type TypedTeamFile =
  /** An empty box: nobody asked for a file, which is the worker's own search. */
  | { kind: "search" }
  /**
   * The one file to act on. `name` is the team to write into a new file when the text was a name,
   * and `undefined` when the person spelled a path, which asks for no name of its own.
   */
  | { kind: "file"; path: string; name: string | undefined }
  /** A name with nothing a file can be named from: it stands for no file at all. */
  | { kind: "empty"; typed: string };

/**
 * Whether typed text is a team name rather than a path.
 *
 * The slash and the suffix are the two spellings that decide it: `crew.team.json` names the file
 * beside wherever the person is standing, and `teams/crew.team.json` names one by its whole path,
 * so both stay paths and nothing is derived behind them.
 */
function isTeamNameText(typed: string): boolean {
  return !typed.includes("/") && !typed.endsWith(TEAM_FILE_SUFFIX);
}

/**
 * The file `typed` asks for, with the team name to write into it when the text was a name.
 *
 * `typed` arrives trimmed, because a field the person cleared is them asking for the plugin's own
 * search and not a file whose name is spaces. A path comes back as it was spelled: resolving one
 * is the resolver's job, and it has to resolve it the one way every surface uses.
 *
 * This is the one rule that turns a box's text into a file. Every request the worker answers goes
 * through it before a byte is touched, and the panel's "New team" hint asks it so the line under
 * the box names the file the create will really put down. A surface that built its own path would
 * be a second rule, and the screen and the disk would come to name two files.
 */
export function typedTeamFile(roots: PathRoots, typed: string): TypedTeamFile {
  if (typed === "") return { kind: "search" };
  if (!isTeamNameText(typed)) return { kind: "file", path: typed, name: undefined };
  const fileName = teamFileName(typed);
  if (fileName === "") return { kind: "empty", typed };
  return { kind: "file", path: append(teamsDir(roots), [fileName]), name: typed };
}

/**
 * What the plugin says when a typed name holds nothing a file can be named from.
 *
 * One sentence for both sides of the panel: the read says the name stands for no file, and the
 * write refuses before it asks for a byte. Naming the folder is what makes the sentence actable,
 * because the owner sees where a team file belongs and what its name has to end in.
 */
export function emptyNameRefusal(roots: PathRoots): string {
  const dir = teamsDir(roots);
  return `the name typed holds nothing a team file can be named from: a team file is named <name>${TEAM_FILE_SUFFIX} inside ${dir}`;
}

/** A host's own answer to "does this text name a file from the root of its file system". */
export type HostIsAbsolute = (typed: string) => boolean;

/**
 * Whether typed path text spells one file wherever the plugin happens to be standing.
 *
 * A leading `/` is the one spelling that does, because it names the same file on every host the
 * plugin runs on. A drive letter and a separator (`C:\teams`) and two leading backslashes
 * (`\\server\share`) name a file only on a host whose file system has drives; on any other host
 * such a text is one ordinary file name, and a resolution anchors it at the working directory.
 * Nothing else is absolute either: a relative path means a different file per working directory,
 * and a leading `~` is the shell's spelling of a home that no shell has expanded for the plugin.
 */
function isAbsolutePathText(typed: string): boolean {
  return typed.startsWith("/");
}

/**
 * What the plugin says when typed full-path text names no file a create could put a team at.
 *
 * A create writes at the very file its path spells, so it accepts only an absolute path: guessing
 * a folder around a relative path would write into wherever the worker happens to be standing, and
 * `~` asks it to guess a home no shell expanded. Whether a text is absolute belongs to the host the
 * bytes land on, which is why the rule takes the host's own answer. A worker passes `isAbsolute`
 * from `node:path`, the same module its `resolve` writes by, so the half that refuses a path and
 * the half that puts bytes down cannot disagree about where they land. A panel is a browser sandbox
 * with no host to ask and passes nothing, which leaves it the host-blind half: the subset every
 * host accepts, so a screen never promises a path a worker would refuse.
 *
 * This is the one sentence for both sides of that rule. The create refuses by it, and the panel's
 * "New team" hint asks it, so the line under the box never promises a path the press would refuse;
 * a surface quoting its own copy would be a second rule the other side could drift from.
 */
export function fullPathRefusal(typed: string, isAbsoluteOnHost: HostIsAbsolute = isAbsolutePathText): string | undefined {
  return isAbsoluteOnHost(typed)
    ? undefined
    : `"${typed}" is not an absolute path, so this request does not name one file to create`;
}

/**
 * Whether a path names a team file the way the plugin names them: `<name>.team.json` (brief 122).
 *
 * The rule sits beside the suffix it reads, in the module both sides of the screen can load: a
 * screen that asks whether a name is a team file's must not pull `node:fs` into its bundle to learn
 * it. The surfaces that filter a listing of team files and the surfaces that refuse to *write* one
 * are answering the same question, and two spellings of it drift.
 */
export function isTeamFileName(path: string): boolean {
  return path.endsWith(TEAM_FILE_SUFFIX);
}

/**
 * What the plugin says when a create's path does not carry the team file suffix.
 *
 * A team written under any other name is a team no team tool will ever open, so the suffix is a
 * write gate and not a convention. This is the one sentence for both sides of that gate: the create
 * refuses by it, and the panel's "New team" hint asks it, so the line under the box never promises
 * a file the press would turn down for its name. A surface that worded it its own way would leave a
 * person with two descriptions of one refusal.
 */
export function teamFileSuffixRefusal(target: string): string | undefined {
  return isTeamFileName(target)
    ? undefined
    : `${target} is not a team file name: a team is created only at a name ending in ${TEAM_FILE_SUFFIX}`;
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

/** The shared skills root: `<home>/.agents/skills`. */
export function sharedSkillsDir(roots: PathRoots): string {
  return append(roots.home, [SHARED_SKILLS_DIR_NAME, "skills"]);
}

/** One shipped skill's folder under the shared root: `<shared>/<name>`. */
export function sharedSkillDir(roots: PathRoots, name: string = SKILL_NAME): string {
  return append(sharedSkillsDir(roots), [name]);
}

/** A skill file under the shared root: `<home>/.agents/skills/<name>/SKILL.md`. */
export function skillPath(roots: PathRoots, name: string = SKILL_NAME): string {
  return append(sharedSkillDir(roots, name), [SKILL_FILE]);
}

/** The Claude skills root: `<home>/.claude/skills`. */
export function claudeSkillsDir(roots: PathRoots): string {
  return append(roots.home, [CLAUDE_SKILLS_DIR_NAME, "skills"]);
}

/** The second path used by the legacy home-skill installer, if the name has one. */
export function secondSkillPath(roots: PathRoots, name: string): string | undefined {
  if (!SECOND_HOME_SKILL_NAMES.includes(name)) return undefined;
  return append(claudeSkillsDir(roots), [name, SKILL_FILE]);
}

/** pi's own skills root, which pi discovers before the shared one. */
export function piSkillsDir(roots: PathRoots): string {
  return append(roots.home, PI_SKILL_ROOT_SEGMENTS);
}

/** The path whose occupant would shadow one installed skill in pi: `<home>/.pi/agent/skills/<name>`. */
export function piSkillDir(roots: PathRoots, name: string = SKILL_NAME): string {
  return append(piSkillsDir(roots), [name]);
}
