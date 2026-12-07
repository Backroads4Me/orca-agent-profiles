// The editing skill the plugin installs into the shared skills root.
//
// A lead agent that can read a team file cannot tell its owner how to fix it, and an owner
// told to "edit the team" in a panel they have not opened has nothing to do. The shipped
// `skills/agent-profiles-team/SKILL.md` is the guidance that closes that gap, and this module
// installs it into the shared skills root, `~/.agents/skills/agent-profiles-team/`, which is the
// root Orca's own skill installer writes to and the one pi reads directly.
//
// The shared root alone does not reach every harness. claude reads `~/.claude/skills` and
// antigravity reads `~/.gemini/config/skills`, and neither looks under `~/.agents`: what those
// folders hold for every skill the owner shares between harnesses is a symlink into
// `~/.agents/skills/<name>`, so this module ensures that link wherever the harness is present.
// A symlink rather than a second copy is deliberate, and so is refusing a real directory of the
// same name: copies drift, and the drifted triples already on this machine are the evidence.
//
// It is not installed into a bot's folder. The reader is the owner's agent session, not the
// lead bot, and a bot-local skill would be invisible to the very session that opens the team
// file to fix it. The folder name carries the plugin's name for the opposite reason: the skills
// root is shared with every other skill on the host, so `team` would collide.
//
// The file carries an ownership header, in the comment form Markdown allows, and it decides
// the same three refusals the stable copy's header decides (`mcp-copy.ts`): a `SKILL.md` with
// no header is someone else's file, one belonging to another plugin id is not ours to replace,
// and one written by a newer version of this plugin is left alone so the later install cannot
// be downgraded by the earlier one. The header sits after the YAML frontmatter block because a
// skill's frontmatter must stay the file's first lines for the host to read it.
//
// Every write goes through `fs-writer.ts`, the single writer under `src/**`, so a byte-equal
// re-install really writes nothing.
// pi is the one harness that reads the shared root directly, and it reads `~/.pi/agent/skills`
// first: a same-named skill there wins with nothing but a startup warning, so `installSkillSet`
// refuses when anything stands at that path rather than installing guidance no session loads.
//
// The worker calls this module from its install step, beside the stable server copy:
// `installSkillSet` for the guidance and its per-harness entries, `installTeamCli` for the
// command that guidance names, written executable at the path the skill's own text gives.
import { readFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";

import { HARNESS_SKILL_ROOT_SEGMENTS, SKILL_FILE, SKILL_NAME, TEAM_CLI_FILE, type PathRoots } from "../shared/paths.ts";
import {
  defaultRoots,
  resolveHarnessSkillDir,
  resolveHarnessSkillsDir,
  resolvePiSkillDir,
  resolveSharedSkillDir,
  resolveSkillPath,
  resolveTeamCliPath,
} from "../shared/paths-node.ts";
import { nodeWriteFs, writeFileIfChanged, type WriteFs } from "./fs-writer.ts";
import { HEADER_END, HEADER_SCAN_BYTES, HEADER_START, compareVersions, ownershipHeader, readOwnership, type InstallOutcome, type Ownership } from "./mcp-copy.ts";

/** The line that opens and closes a skill's YAML frontmatter block. */
const FRONTMATTER_DELIMITER = "---";

/** One header line, in the comment form Markdown renders as nothing. */
function commentLine(text: string): string {
  return `<!-- ${text} -->`;
}

/**
 * The ownership header in Markdown's comment form.
 *
 * A `//` header would be readable text in a skill, and a skill's body is fed to an agent as
 * instructions, so the header has to be a form the host ignores.
 */
export function skillOwnershipHeader(ownership: Ownership): string {
  return [
    commentLine(HEADER_START),
    commentLine(`plugin: ${ownership.plugin}`),
    commentLine(`plugin-name: ${ownership.pluginName}`),
    commentLine(`plugin-version: ${ownership.version}`),
    commentLine("Do not edit: the Agent Profiles plugin installs and replaces this file."),
    commentLine(HEADER_END),
    "",
  ].join("\n");
}

/** The header's `key: value` lines, as far as the end marker, in either comment form. */
function headerLines(text: string): string[] | undefined {
  const start = text.indexOf(HEADER_START);
  const end = text.indexOf(HEADER_END);
  if (start < 0 || end < 0 || end < start) return undefined;
  return text.slice(start + HEADER_START.length, end).split("\n");
}

/**
 * The header this skill file was written with, or `undefined` when it carries none.
 *
 * A header that is present but unreadable counts as no header: the safe answer to "whose file
 * is this?" when the answer cannot be read is that it is not ours.
 */
export function readMarkdownOwnership(bytes: Uint8Array | string): Ownership | undefined {
  const text = typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes);
  const lines = headerLines(text.slice(0, HEADER_SCAN_BYTES));
  if (lines === undefined) return undefined;
  const fields = new Map<string, string>();
  for (const line of lines) {
    const match = /(?:\/\/|<!--)\s*([a-z-]+):\s*(.*?)\s*(?:-->)?\s*$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) fields.set(match[1], match[2]);
  }
  const plugin = fields.get("plugin");
  const version = fields.get("plugin-version");
  if (plugin === undefined || plugin === "" || version === undefined || version === "") return undefined;
  return { plugin, pluginName: fields.get("plugin-name") ?? plugin, version };
}

/** The file with any ownership header it carries removed, so installing twice is one header. */
function stripOwnershipHeader(text: string): string {
  const start = text.indexOf(`<!-- ${HEADER_START} -->`);
  if (start < 0) return text;
  const end = text.indexOf(`<!-- ${HEADER_END} -->`, start);
  if (end < 0) return text;
  const afterEnd = end + `<!-- ${HEADER_END} -->`.length;
  const before = text.slice(0, start);
  const after = text.slice(afterEnd).replace(/^\s*\n/, "");
  return `${before}${after}`;
}

/** Where a header belongs: after the frontmatter block, or at the top when there is none. */
function headerOffset(text: string): number {
  if (!text.startsWith(`${FRONTMATTER_DELIMITER}\n`)) return 0;
  const closing = text.indexOf(`\n${FRONTMATTER_DELIMITER}\n`, FRONTMATTER_DELIMITER.length);
  if (closing < 0) return 0;
  return closing + `\n${FRONTMATTER_DELIMITER}\n`.length;
}

/** The exact bytes an install of `skill` produces: the shipped text plus this header. */
export function skillBytesWithHeader(skill: Uint8Array | string, ownership: Ownership): Uint8Array {
  const text = typeof skill === "string" ? skill : new TextDecoder().decode(skill);
  const body = stripOwnershipHeader(text);
  const at = headerOffset(body);
  const head = body.slice(0, at);
  const rest = body.slice(at).replace(/^\n+/, "");
  const joined = rest === "" ? `${head}${skillOwnershipHeader(ownership)}` : `${head}\n${skillOwnershipHeader(ownership)}\n${rest}`;
  return new TextEncoder().encode(joined);
}

/**
 * Install the shipped skill at the shared skills root, or explain why it will not.
 *
 * The bytes written are the shipped file plus the ownership header, so the same input always
 * produces the same output and a re-install that changes nothing really writes nothing.
 */
export function installSkill(options: {
  /** The shipped skill's text, as `dist/skills/agent-profiles-team/SKILL.md` holds it. */
  skill: Uint8Array | string;
  /** Who is writing. */
  ownership: Ownership;
  /** Where it goes. Defaults to the real roots, guarded by the test tripwire. */
  path?: string;
  /** The filesystem to write through. */
  fs?: WriteFs;
}): InstallOutcome {
  const fs = options.fs ?? nodeWriteFs;
  const path = options.path ?? resolveSkillPath();
  const wanted = skillBytesWithHeader(options.skill, options.ownership);

  const current = fs.read(path);
  if (current !== undefined) {
    const refusal = foreignBytes(path, current, options.ownership, readMarkdownOwnership);
    if (refusal !== undefined) {
      return { path, status: "refused", reason: refusal.reason, ...(refusal.ownership === undefined ? {} : { ownership: refusal.ownership }) };
    }
  }

  const outcome = writeFileIfChanged(path, wanted, fs);
  return outcome.wrote
    ? { path, status: "installed", temp: outcome.temp, ownership: options.ownership }
    : { path, status: "unchanged", reason: outcome.reason, ownership: options.ownership };
}

/** The mode an installed command needs: runnable by its owner, readable by a harness. */
const EXECUTABLE_MODE = 0o755;

/** Why an existing file may not be replaced, or nothing when it may. */
function foreignBytes(
  path: string,
  current: Uint8Array,
  ownership: Ownership,
  read: (bytes: Uint8Array) => Ownership | undefined,
): { reason: string; ownership?: Ownership } | undefined {
  const owner = read(current);
  if (owner === undefined) {
    return { reason: `${path} carries no agent-profiles ownership header, so it is not this plugin's file to replace` };
  }
  if (owner.plugin !== ownership.plugin) {
    return { reason: `${path} belongs to plugin "${owner.plugin}", not "${ownership.plugin}"`, ownership: owner };
  }
  if (compareVersions(owner.version, ownership.version) > 0) {
    return { reason: `${path} was installed by a newer version (${owner.version}) than this one (${ownership.version})`, ownership: owner };
  }
  return undefined;
}

/**
 * Install the built team CLI at the path the skill names, or explain why it will not.
 *
 * The guidance tells an agent to run `~/.orca/scripts/agent-profiles/team-cli.mjs`, so the
 * command is only real once it is there: built, executable, and carrying the same ownership
 * header the server copy wears. The refusals are the same three for the same reason - that
 * directory is shared with the server copy, and a file this plugin cannot prove it owns is left
 * exactly as it was found.
 */
export function installTeamCli(options: {
  /** The built bundle, as `dist/team-cli.mjs` holds it. */
  teamCli: Uint8Array | string;
  /** Who is writing. */
  ownership: Ownership;
  /** Where it goes. Defaults to the real roots, guarded by the test tripwire. */
  path?: string;
  /** The roots to resolve that path under, when a caller has its own. */
  roots?: PathRoots;
  /** The filesystem to write through. */
  fs?: WriteFs;
}): InstallOutcome {
  const fs = options.fs ?? nodeWriteFs;
  const path = options.path ?? resolveTeamCliPath(options.roots);
  const bytes = typeof options.teamCli === "string" ? new TextEncoder().encode(options.teamCli) : options.teamCli;
  const wanted = new TextEncoder().encode(ownershipHeader(options.ownership) + new TextDecoder().decode(bytes));

  const current = fs.read(path);
  if (current !== undefined) {
    const refusal = foreignBytes(path, current, options.ownership, readOwnership);
    if (refusal !== undefined) {
      return { path, status: "refused", reason: refusal.reason, ...(refusal.ownership === undefined ? {} : { ownership: refusal.ownership }) };
    }
  }

  const outcome = writeFileIfChanged(path, wanted, fs);
  // A person, or a harness that execs the file rather than starting `node` on it, needs the
  // executable bit; the writer alone sets permission bits, so it is set here and nowhere else.
  if ((fs.mode(path) ?? 0) !== EXECUTABLE_MODE) fs.chmod(path, EXECUTABLE_MODE);
  return outcome.wrote
    ? { path, status: "installed", temp: outcome.temp, ownership: options.ownership }
    : { path, status: "unchanged", reason: outcome.reason, ownership: options.ownership };
}

/** What one harness root's entry for the skill did. */
export type HarnessLink = {
  path: string;
  /** The harness's skills root as its owner sees it, such as `.claude/skills`. */
  harness: string;
  status: "linked" | "unchanged" | "refused" | "skipped";
  reason?: string;
};

/** Everything one skill install did, across every root that has to agree. */
export type SkillInstall = {
  /** The shared copy, which is the source of truth each link points at. */
  skill: InstallOutcome;
  /** One entry per harness root, in the order `HARNESS_SKILL_ROOT_SEGMENTS` holds them. */
  links: HarnessLink[];
  /** Every refusal, worded for the worker's status line. Empty when nothing was refused. */
  problems: string[];
};

/**
 * Ensure one harness root reaches the shared skill, as a symlink into `~/.agents/skills/<name>`.
 *
 * Absent is the only state this creates. A link pointing elsewhere, a real directory holding its
 * own copy, and a plain file all belong to someone else, and a surface that cannot prove it owns
 * bytes does not touch them - the rule the file writer follows, applied to a folder. The drifted
 * copies already on this machine are what that rule is for.
 */
export function linkHarnessSkill(options: {
  harness: readonly string[];
  roots: PathRoots;
  fs?: WriteFs;
}): HarnessLink {
  const fs = options.fs ?? nodeWriteFs;
  const harness = options.harness.join("/");
  const root = resolveHarnessSkillsDir(options.harness, options.roots);
  const path = resolveHarnessSkillDir(options.harness, options.roots);
  const target = resolveSharedSkillDir(options.roots);
  if (!fs.exists(root)) {
    return { path, harness, status: "skipped", reason: `${root} is not there, so no harness on this machine reads it` };
  }

  const entry = fs.entry(path);
  if (entry.kind === "symlink") {
    const where = entry.target === undefined ? undefined : resolvePath(dirname(path), entry.target);
    if (where !== undefined && resolvePath(where) === resolvePath(target)) return { path, harness, status: "unchanged" };
    return {
      path,
      harness,
      status: "refused",
      reason: `${path} is a link to ${entry.target ?? "somewhere unreadable"}, not to ${target}, so it is not this plugin's to replace`,
    };
  }
  if (entry.kind !== "absent") {
    return {
      path,
      harness,
      status: "refused",
      reason: `${path} is a real ${entry.kind}, not a link into ${target}; its own copy is left exactly as it is`,
    };
  }

  try {
    fs.mkdir(dirname(path));
    fs.symlink(target, path);
  } catch (error) {
    // The writer refuses to replace an entry it did not create, and so does the filesystem when
    // something appeared between the look and the link. Either way the answer is a refusal.
    return { path, harness, status: "refused", reason: `${path} could not be linked to ${target}: ${error instanceof Error ? error.message : String(error)}` };
  }
  return { path, harness, status: "linked" };
}

/**
 * Install the skill where every harness can read it, or say what stands in the way.
 *
 * Three surfaces have to agree before the guidance is readable by the agent the owner actually
 * instructs, so all three are answered: pi's own skills root, which pi reads before the shared
 * one and where a same-named skill wins with nothing but a startup warning; the shared root,
 * which holds the bytes; and each harness root, which either links there or holds something this
 * plugin does not own. Nothing is written when the first of those is occupied, because guidance
 * no session can load is not a partial success - it is a silent failure with a file in it.
 */
export function installSkillSet(options: {
  skill: Uint8Array | string;
  ownership: Ownership;
  /** The roots to install under. Defaults to the real ones, guarded by the test tripwire. */
  roots?: PathRoots;
  fs?: WriteFs;
}): SkillInstall {
  const fs = options.fs ?? nodeWriteFs;
  const roots = options.roots ?? defaultRoots();
  const path = resolveSkillPath(roots);

  const shadow = resolvePiSkillDir(roots);
  const standing = fs.entry(shadow);
  if (standing.kind !== "absent") {
    const reason = `${shadow} already holds a ${standing.kind} named ${SKILL_NAME}, and pi reads its own skills folder before the shared one, so the installed skill would never be loaded. Nothing was written; move or rename that folder and run again.`;
    return { skill: { path, status: "refused", reason }, links: [], problems: [reason] };
  }

  const skill = installSkill({ skill: options.skill, ownership: options.ownership, path, fs });
  if (skill.status === "refused") {
    // Linking a harness at a file the plugin refused to write would hand another harness someone
    // else's guidance, so the links wait for the shared copy to be ours.
    const reason = skill.reason ?? "the shared skill could not be installed";
    return {
      skill,
      links: HARNESS_SKILL_ROOT_SEGMENTS.map((harness) => ({
        path: resolveHarnessSkillDir(harness, roots),
        harness: harness.join("/"),
        status: "skipped" as const,
        reason: `the shared skill was not installed, so nothing was linked to it: ${reason}`,
      })),
      problems: [`${path}: ${reason}`],
    };
  }

  const links = HARNESS_SKILL_ROOT_SEGMENTS.map((harness) => linkHarnessSkill({ harness, roots, fs }));
  const problems = links
    .filter((link) => link.status === "refused")
    .map((link) => `${link.path}: ${link.reason ?? "the skill could not be linked there"}`);
  return { skill, links, problems };
}

/** Where the shipped skill is read from, beside the worker bundle this module is bundled into. */
export function bundledSkillBytes(moduleUrl: string): Uint8Array {
  return readFileSync(new URL(`./skills/${SKILL_NAME}/${SKILL_FILE}`, moduleUrl));
}

/** Where the built team CLI is read from, beside the worker bundle. */
export function bundledTeamCliBytes(moduleUrl: string): Uint8Array {
  return readFileSync(new URL(`./${TEAM_CLI_FILE}`, moduleUrl));
}
